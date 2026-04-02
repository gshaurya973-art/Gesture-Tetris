/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Trophy, Skull, Play, RotateCcw, Pause, Volume2, VolumeX, ArrowLeft, ArrowRight, ArrowDown, RotateCw, Camera, CameraOff, Hand } from 'lucide-react';
import Webcam from 'react-webcam';
import { Hands, Results, HAND_CONNECTIONS } from '@mediapipe/hands';
import { drawConnectors, drawLandmarks } from '@mediapipe/drawing_utils';

// --- Constants ---
const COLS = 10;
const ROWS = 20;
const SOFT_DROP_SPEED = 150;

type Difficulty = 'EASY' | 'MEDIUM' | 'HARD';

const DIFFICULTY_SETTINGS: Record<Difficulty, { initialSpeed: number; speedIncrement: number; minSpeed: number }> = {
  EASY: { initialSpeed: 1000, speedIncrement: 30, minSpeed: 200 },
  MEDIUM: { initialSpeed: 800, speedIncrement: 50, minSpeed: 100 },
  HARD: { initialSpeed: 500, speedIncrement: 70, minSpeed: 50 },
};

const SHAPES = {
  I: [[1, 1, 1, 1]],
  J: [[1, 0, 0], [1, 1, 1]],
  L: [[0, 0, 1], [1, 1, 1]],
  O: [[1, 1], [1, 1]],
  S: [[0, 1, 1], [1, 1, 0]],
  T: [[0, 1, 0], [1, 1, 1]],
  Z: [[1, 1, 0], [0, 1, 1]],
};

type ShapeKey = keyof typeof SHAPES;

interface Piece {
  pos: { x: number; y: number };
  shape: number[][];
  type: ShapeKey;
}

// --- Utils ---
const createEmptyGrid = () => Array.from({ length: ROWS }, () => Array(COLS).fill(0));

const getRandomPiece = (): Piece => {
  const keys = Object.keys(SHAPES) as ShapeKey[];
  const type = keys[Math.floor(Math.random() * keys.length)];
  const shape = SHAPES[type];
  return {
    pos: { x: Math.floor(COLS / 2) - Math.floor(shape[0].length / 2), y: 0 },
    shape,
    type,
  };
};

export default function App() {
  const [grid, setGrid] = useState<number[][]>(createEmptyGrid());
  const [activePiece, setActivePiece] = useState<Piece | null>(null);
  const [nextPiece, setNextPiece] = useState<Piece>(getRandomPiece());
  const [score, setScore] = useState(0);
  const [level, setLevel] = useState(1);
  const [lines, setLines] = useState(0);
  const [gameOver, setGameOver] = useState(false);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [highScore, setHighScore] = useState(0);
  const [difficulty, setDifficulty] = useState<Difficulty>('MEDIUM');
  const [gameStarted, setGameStarted] = useState(false);
  
  // Sound Engine
  const audioCtxRef = useRef<AudioContext | null>(null);

  const initAudio = () => {
    if (!audioCtxRef.current) {
      audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume();
    }
  };

  const playSound = (type: 'rotate' | 'gameover') => {
    if (muted) return;
    initAudio();
    const ctx = audioCtxRef.current!;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.connect(gain);
    gain.connect(ctx.destination);

    const now = ctx.currentTime;

    switch (type) {
      case 'rotate':
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(300, now);
        osc.frequency.exponentialRampToValueAtTime(600, now + 0.1);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
        osc.start(now);
        osc.stop(now + 0.1);
        break;
      case 'gameover':
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(200, now);
        osc.frequency.linearRampToValueAtTime(50, now + 0.5);
        gain.gain.setValueAtTime(0.1, now);
        gain.gain.linearRampToValueAtTime(0, now + 0.5);
        osc.start(now);
        osc.stop(now + 0.5);
        break;
    }
  };
  
  // Hand Tracking State
  const [useCamera, setUseCamera] = useState(false);
  const [isHandTrackingReady, setIsHandTrackingReady] = useState(false);
  const [handX, setHandX] = useState<number | null>(null);
  const [handY, setHandY] = useState<number | null>(null);
  const [isPinching, setIsPinching] = useState(false);

  const gameLoopRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number>(0);
  const dropCounterRef = useRef<number>(0);
  const webcamRef = useRef<Webcam>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handsRef = useRef<Hands | null>(null);
  const lastPinchTimeRef = useRef<number>(0);
  const lastMoveTimeRef = useRef<number>(0);
  const lastHandDropTimeRef = useRef<number>(0);
  const lastKeyDownDropTimeRef = useRef<number>(0);
  const inputBufferRef = useRef<string[]>([]);

  // Load high score
  useEffect(() => {
    const saved = localStorage.getItem('tetris-high-score');
    if (saved) setHighScore(parseInt(saved, 10));
  }, []);

  // Save high score
  useEffect(() => {
    if (score > highScore) {
      setHighScore(score);
      localStorage.setItem('tetris-high-score', score.toString());
    }
  }, [score, highScore]);

  const collision = (piece: Piece, newGrid: number[][] = grid) => {
    for (let y = 0; y < piece.shape.length; y++) {
      for (let x = 0; x < piece.shape[y].length; x++) {
        if (piece.shape[y][x] !== 0) {
          const newX = piece.pos.x + x;
          const newY = piece.pos.y + y;
          if (
            newX < 0 ||
            newX >= COLS ||
            newY >= ROWS ||
            (newY >= 0 && newGrid[newY][newX] !== 0)
          ) {
            return true;
          }
        }
      }
    }
    return false;
  };

  const merge = (piece: Piece) => {
    const newGrid = grid.map(row => [...row]);
    piece.shape.forEach((row, y) => {
      row.forEach((value, x) => {
        if (value !== 0) {
          const gridY = piece.pos.y + y;
          const gridX = piece.pos.x + x;
          if (gridY >= 0) {
            newGrid[gridY][gridX] = 1;
          }
        }
      });
    });
    return newGrid;
  };

  const clearLines = (newGrid: number[][]) => {
    let linesCleared = 0;
    const filteredGrid = newGrid.filter(row => {
      const isFull = row.every(cell => cell !== 0);
      if (isFull) linesCleared++;
      return !isFull;
    });

    while (filteredGrid.length < ROWS) {
      filteredGrid.unshift(Array(COLS).fill(0));
    }

    if (linesCleared > 0) {
      const points = [0, 100, 300, 500, 800][linesCleared] * level;
      setScore(prev => prev + points);
      setLines(prev => {
        const newLines = prev + linesCleared;
        if (Math.floor(newLines / 10) > Math.floor(prev / 10)) {
          setLevel(l => l + 1);
        }
        return newLines;
      });
    }
    return filteredGrid;
  };

  const drop = useCallback(() => {
    if (!activePiece || gameOver || paused) return;

    const movedPiece = { ...activePiece, pos: { ...activePiece.pos, y: activePiece.pos.y + 1 } };
    if (collision(movedPiece)) {
      const newGrid = merge(activePiece);
      const clearedGrid = clearLines(newGrid);
      setGrid(clearedGrid);
      
      const next = nextPiece;
      if (collision(next, clearedGrid)) {
        setGameOver(true);
        playSound('gameover');
      } else {
        setActivePiece(next);
        setNextPiece(getRandomPiece());
      }
    } else {
      setActivePiece(movedPiece);
    }
    dropCounterRef.current = 0;
  }, [activePiece, grid, nextPiece, gameOver, paused, level]);

  const move = useCallback((dir: number) => {
    if (!activePiece || gameOver || paused) return;
    const movedPiece = { ...activePiece, pos: { ...activePiece.pos, x: activePiece.pos.x + dir } };
    if (!collision(movedPiece)) {
      setActivePiece(movedPiece);
    }
  }, [activePiece, gameOver, paused, grid]);

  const rotate = useCallback(() => {
    if (!activePiece || gameOver || paused) return;
    const rotatedShape = activePiece.shape[0].map((_, index) =>
      activePiece.shape.map(col => col[index]).reverse()
    );
    const rotatedPiece = { ...activePiece, shape: rotatedShape };
    
    let offset = 1;
    const originalX = rotatedPiece.pos.x;
    while (collision(rotatedPiece)) {
      rotatedPiece.pos.x += offset;
      offset = -(offset + (offset > 0 ? 1 : -1));
      if (Math.abs(offset) > rotatedPiece.shape[0].length) {
        rotatedPiece.pos.x = originalX;
        return;
      }
    }
    setActivePiece(rotatedPiece);
    playSound('rotate');
  }, [activePiece, gameOver, paused, grid]);

  // Hand Tracking Setup
  const rotateRef = useRef(rotate);
  const moveRef = useRef(move);
  const dropRef = useRef(drop);
  const activePieceRef = useRef(activePiece);

  useEffect(() => { rotateRef.current = rotate; }, [rotate]);
  useEffect(() => { moveRef.current = move; }, [move]);
  useEffect(() => { dropRef.current = drop; }, [drop]);
  useEffect(() => { activePieceRef.current = activePiece; }, [activePiece]);

  useEffect(() => {
    if (!useCamera) {
      if (handsRef.current) {
        handsRef.current.close();
        handsRef.current = null;
      }
      setIsHandTrackingReady(false);
      return;
    }

    // Use a specific version to avoid drift and potential aborts
    const hands = new Hands({
      locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`,
    });

    hands.setOptions({
      maxNumHands: 1,
      modelComplexity: 0, // Lower complexity to prevent aborts/memory issues
      minDetectionConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

    hands.onResults((results: Results) => {
      if (!canvasRef.current || !webcamRef.current?.video) return;
      
      const canvasCtx = canvasRef.current.getContext('2d');
      if (!canvasCtx) return;

      canvasCtx.save();
      canvasCtx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
      
      if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
        const landmarks = results.multiHandLandmarks[0];
        if (!landmarks) return;
        
        const wrist = landmarks[0];
        const indexFingerTip = landmarks[8];
        const thumbTip = landmarks[4];

        if (!wrist || !indexFingerTip || !thumbTip) return;

        const mappedX = 1 - wrist.x;
        setHandX(mappedX);
        setHandY(wrist.y);

        const distance = Math.sqrt(
          Math.pow(indexFingerTip.x - thumbTip.x, 2) + 
          Math.pow(indexFingerTip.y - thumbTip.y, 2)
        );
        
        const isPinchingNow = distance < 0.05;
        const isDroppingNow = wrist.y > 0.8;
        setIsPinching(isPinchingNow);

        // Visual Feedback: Highlight hand when gesture is active
        const activeColor = isPinchingNow ? '#8b0000' : isDroppingNow ? '#1a4a1a' : '#2d3322';
        const glowColor = isPinchingNow ? 'rgba(139, 0, 0, 0.5)' : isDroppingNow ? 'rgba(26, 74, 26, 0.5)' : 'transparent';
        
        // Pulse effect for active gestures
        const pulse = (Math.sin(Date.now() / 150) + 1) / 2; // 0 to 1
        const activeRadius = (isPinchingNow || isDroppingNow) ? 3 + (pulse * 4) : 2;
        const activeShadowBlur = (isPinchingNow || isDroppingNow) ? 10 + (pulse * 15) : 0;
        const activeLineWidth = (isPinchingNow || isDroppingNow) ? 3 + (pulse * 2) : 2;

        // Mirror for drawing landmarks to match mirrored webcam
        canvasCtx.save();
        canvasCtx.translate(canvasRef.current.width, 0);
        canvasCtx.scale(-1, 1);

        canvasCtx.shadowBlur = activeShadowBlur;
        canvasCtx.shadowColor = glowColor;

        drawConnectors(canvasCtx, landmarks, HAND_CONNECTIONS, { 
          color: activeColor, 
          lineWidth: activeLineWidth 
        });
        drawLandmarks(canvasCtx, landmarks, { 
          color: activeColor, 
          lineWidth: 1, 
          radius: activeRadius 
        });
        
        canvasCtx.restore();

        // Add On-Canvas Text Feedback
        canvasCtx.shadowBlur = 0;
        canvasCtx.font = 'bold 24px "JetBrains Mono", monospace';
        canvasCtx.fillStyle = activeColor;
        canvasCtx.textAlign = 'center';
        
        if (isPinchingNow) {
          canvasCtx.fillText('ROTATE', canvasRef.current.width / 2, 40);
        } else if (isDroppingNow) {
          canvasCtx.fillText('DROP', canvasRef.current.width / 2, 40);
        }

        if (isPinchingNow && Date.now() - lastPinchTimeRef.current > 500) {
          inputBufferRef.current.push('ROTATE');
          lastPinchTimeRef.current = Date.now();
        }

        const targetCol = Math.floor(mappedX * COLS);
        if (activePieceRef.current && Date.now() - lastMoveTimeRef.current > 100) {
          const currentCol = activePieceRef.current.pos.x;
          if (targetCol > currentCol) inputBufferRef.current.push('RIGHT');
          else if (targetCol < currentCol) inputBufferRef.current.push('LEFT');
          lastMoveTimeRef.current = Date.now();
        }

        if (isDroppingNow && Date.now() - lastHandDropTimeRef.current > SOFT_DROP_SPEED) {
          inputBufferRef.current.push('DROP');
          lastHandDropTimeRef.current = Date.now();
        }
      } else {
        setHandX(null);
        setHandY(null);
        setIsPinching(false);
      }
      canvasCtx.restore();
    });

    handsRef.current = hands;
    setIsHandTrackingReady(true);

    return () => {
      if (handsRef.current) {
        handsRef.current.close();
        handsRef.current = null;
      }
    };
  }, [useCamera]); // Only re-run when camera toggle changes

  const isProcessingRef = useRef(false);

  // Process webcam frames
  useEffect(() => {
    let animationFrameId: number;
    let isMounted = true;
    
    const processFrame = async () => {
      if (!isMounted) return;

      const video = webcamRef.current?.video;
      if (useCamera && video && video.readyState === 4 && video.videoWidth > 0 && handsRef.current && !isProcessingRef.current) {
        try {
          isProcessingRef.current = true;
          await handsRef.current.send({ image: video });
        } catch (error) {
          console.error("MediaPipe error:", error);
          // If it aborts, we might need to reset the hands instance, but for now just log
        } finally {
          isProcessingRef.current = false;
        }
      }
      
      if (useCamera) {
        animationFrameId = requestAnimationFrame(processFrame);
      }
    };

    if (useCamera) {
      processFrame();
    }

    return () => {
      isMounted = false;
      cancelAnimationFrame(animationFrameId);
    };
  }, [useCamera]);

  const gameLoop = useCallback((time: number = 0) => {
    const deltaTime = time - lastTimeRef.current;
    lastTimeRef.current = time;

    if (!paused && !gameOver && gameStarted) {
      // Process one input from buffer per frame
      if (inputBufferRef.current.length > 0) {
        const action = inputBufferRef.current.shift();
        if (action === 'LEFT') move(-1);
        else if (action === 'RIGHT') move(1);
        else if (action === 'ROTATE') rotate();
        else if (action === 'DROP') drop();
      }

      dropCounterRef.current += deltaTime;
      const settings = DIFFICULTY_SETTINGS[difficulty];
      const speed = Math.max(settings.minSpeed, settings.initialSpeed - (level - 1) * settings.speedIncrement);
      if (dropCounterRef.current > speed) {
        drop();
      }
    }

    gameLoopRef.current = requestAnimationFrame(gameLoop);
  }, [drop, move, rotate, paused, gameOver, gameStarted, level, difficulty]);

  useEffect(() => {
    gameLoopRef.current = requestAnimationFrame(gameLoop);
    return () => {
      if (gameLoopRef.current) cancelAnimationFrame(gameLoopRef.current);
    };
  }, [gameLoop]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (gameOver) return;
      switch (e.key) {
        case 'ArrowLeft': inputBufferRef.current.push('LEFT'); break;
        case 'ArrowRight': inputBufferRef.current.push('RIGHT'); break;
        case 'ArrowDown': 
          if (Date.now() - lastKeyDownDropTimeRef.current > SOFT_DROP_SPEED) {
            inputBufferRef.current.push('DROP');
            lastKeyDownDropTimeRef.current = Date.now();
          }
          break;
        case 'ArrowUp': inputBufferRef.current.push('ROTATE'); break;
        case 'p': setPaused(p => !p); break;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [move, drop, rotate, gameOver, paused]);

  const startGame = (selectedDifficulty?: Difficulty) => {
    if (selectedDifficulty && typeof selectedDifficulty === 'string') setDifficulty(selectedDifficulty);
    setGrid(createEmptyGrid());
    setActivePiece(getRandomPiece());
    setNextPiece(getRandomPiece());
    setScore(0);
    setLevel(1);
    setLines(0);
    setGameOver(false);
    setPaused(false);
    setGameStarted(true);
    dropCounterRef.current = 0;
  };

  // Calculate Ghost Piece
  const getGhostPos = () => {
    if (!activePiece) return null;
    let ghostY = activePiece.pos.y;
    while (!collision({ ...activePiece, pos: { ...activePiece.pos, y: ghostY + 1 } })) {
      ghostY++;
    }
    return { ...activePiece.pos, y: ghostY };
  };

  const ghostPos = getGhostPos();

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="retro-screen pixel-border p-6 rounded-xl max-w-2xl w-full flex flex-col gap-6 relative overflow-hidden">
        {/* Header */}
        <AnimatePresence>
          {!gameOver && (
            <motion.div 
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className="flex justify-between items-start"
            >
              <div className="flex flex-col">
                <span className="text-xs uppercase tracking-widest opacity-60 font-bold">Score</span>
                <span className="text-3xl font-black leading-none tracking-tighter">{score.toString().padStart(6, '0')}</span>
              </div>
              <div className="flex gap-4">
                <div className="flex flex-col items-end">
                  <span className="text-xs uppercase tracking-widest opacity-60 font-bold">Level</span>
                  <span className="text-xl font-black leading-none tracking-tighter">{level}</span>
                </div>
                <button 
                  onClick={() => startGame()}
                  className="p-2 hover:bg-black/10 rounded-full transition-colors"
                  title="Reset Game"
                >
                  <RotateCcw size={20} />
                </button>
                <button 
                  onClick={() => setPaused(!paused)}
                  className="p-2 hover:bg-black/10 rounded-full transition-colors"
                  title={paused ? "Resume Game" : "Pause Game"}
                >
                  {paused ? <Play size={20} /> : <Pause size={20} />}
                </button>
                <button 
                  onClick={() => setMuted(!muted)}
                  className="p-2 hover:bg-black/10 rounded-full transition-colors"
                >
                  {muted ? <VolumeX size={20} /> : <Volume2 size={20} />}
                </button>
                <button 
                  onClick={() => setUseCamera(!useCamera)}
                  className={`p-2 rounded-full transition-colors ${useCamera ? 'bg-ink-retro text-bg-retro' : 'hover:bg-black/10'}`}
                  title="Toggle Hand Tracking"
                >
                  {useCamera ? <Camera size={20} /> : <CameraOff size={20} />}
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className={`flex flex-col md:flex-row gap-6 ${gameOver ? 'justify-center' : ''}`}>
          {/* Left Side: Webcam (if enabled) */}
          <AnimatePresence>
            {(useCamera && !gameOver) && (
              <motion.div 
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                className="w-full md:w-64 flex flex-col gap-2"
              >
                <span className="text-xs uppercase tracking-widest opacity-60 flex items-center gap-2">
                  <Hand size={12} /> Hand Tracking
                </span>
                <div className="relative aspect-video md:aspect-square bg-black/10 pixel-border overflow-hidden rounded-lg">
                  <Webcam
                    ref={webcamRef}
                    mirrored
                    audio={false}
                    screenshotFormat="image/jpeg"
                    disablePictureInPicture={true}
                    forceScreenshotSourceSize={false}
                    imageSmoothing={true}
                    onUserMedia={() => {}}
                    onUserMediaError={() => {}}
                    screenshotQuality={0.92}
                    className="absolute inset-0 w-full h-full object-cover opacity-40 grayscale"
                    videoConstraints={{ width: 480, height: 480, facingMode: 'user' }}
                  />
                  <canvas
                    ref={canvasRef}
                    className="absolute inset-0 w-full h-full pointer-events-none object-cover"
                    width={480}
                    height={480}
                  />
                  {!isHandTrackingReady && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/20">
                      <span className="text-xs font-bold animate-pulse">LOADING TRACKER...</span>
                    </div>
                  )}
                  {handX !== null && (
                    <div className="absolute bottom-2 left-2 right-2 flex flex-col gap-1">
                      <div className="h-1 bg-black/20 rounded-full overflow-hidden">
                        <div 
                          className="h-full bg-ink-retro transition-all duration-100" 
                          style={{ width: `${handX * 100}%` }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] font-bold opacity-60">
                        <span>MOVE LEFT</span>
                        <span className={isPinching ? 'text-red-800' : ''}>{isPinching ? 'PINCHING (ROTATE)' : 'PINCH TO ROTATE'}</span>
                        <span>MOVE RIGHT</span>
                      </div>
                    </div>
                  )}
                </div>
                <div className="text-[11px] opacity-60 leading-tight">
                  <p>• Move hand left/right to move piece</p>
                  <p>• Pinch thumb & index to rotate</p>
                  <p>• Move hand to bottom to drop</p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Center: Grid */}
          <div className="relative flex-1 aspect-[1/2] bg-black/5 pixel-border overflow-hidden">
            {/* Background Grid Lines */}
            <div className="grid grid-cols-10 grid-rows-20 h-full w-full absolute inset-0 pointer-events-none">
              {Array.from({ length: ROWS * COLS }).map((_, i) => (
                <div key={i} className="border-[0.5px] border-grid-retro/20" />
              ))}
            </div>

            {/* Static Placed Blocks */}
            <div className="grid grid-cols-10 grid-rows-20 h-full w-full absolute inset-0">
              {grid.map((row, y) => 
                row.map((cell, x) => (
                  <div 
                    key={`${y}-${x}`} 
                    className={`cell ${cell === 1 ? 'cell-filled' : ''}`}
                  />
                ))
              )}
            </div>

            {/* Ghost Piece Layer */}
            {activePiece && ghostPos && (
              <div className="absolute inset-0 pointer-events-none">
                {activePiece.shape.map((row, py) => 
                  row.map((cell, px) => {
                    if (cell === 0) return null;
                    return (
                      <motion.div
                        key={`ghost-${py}-${px}`}
                        initial={false}
                        animate={{ 
                          left: `${(ghostPos.x + px) * 10}%`, 
                          top: `${(ghostPos.y + py) * 5}%` 
                        }}
                        transition={{ 
                          type: "spring", 
                          stiffness: 500, 
                          damping: 30, 
                          mass: 0.5 
                        }}
                        className="absolute w-[10%] h-[5%] cell-filled opacity-10"
                      />
                    );
                  })
                )}
              </div>
            )}

            {/* Active Piece Layer */}
            {activePiece && (
              <div className="absolute inset-0 pointer-events-none">
                {activePiece.shape.map((row, py) => 
                  row.map((cell, px) => {
                    if (cell === 0) return null;
                    return (
                      <motion.div
                        key={`active-${py}-${px}`}
                        initial={false}
                        animate={{ 
                          left: `${(activePiece.pos.x + px) * 10}%`, 
                          top: `${(activePiece.pos.y + py) * 5}%` 
                        }}
                        transition={{ 
                          type: "spring", 
                          stiffness: 800, 
                          damping: 35, 
                          mass: 0.4 
                        }}
                        className="absolute w-[10%] h-[5%] cell-filled opacity-90 shadow-lg"
                      />
                    );
                  })
                )}
              </div>
            )}

            <AnimatePresence>
              {(!gameStarted && !gameOver) && (
                <motion.div 
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="absolute inset-0 flex flex-col items-center justify-center bg-black/20 backdrop-blur-sm p-6 z-10"
                >
                  <h1 className="text-2xl font-retro mb-8 tracking-tighter text-center leading-relaxed">RETRO<br/>TETRIS</h1>
                  <div className="flex flex-col gap-3 w-full max-w-[160px]">
                    {(['EASY', 'MEDIUM', 'HARD'] as Difficulty[]).map((diff) => (
                      <button 
                        key={diff}
                        onClick={() => startGame(diff)}
                        className="px-4 py-2 rounded font-bold text-sm transition-all bg-black/10 hover:bg-black/20 active:scale-95"
                      >
                        {diff}
                      </button>
                    ))}
                  </div>
                  <p className="mt-8 text-xs opacity-60 uppercase font-bold tracking-widest text-center">
                    Select Difficulty to Start
                  </p>
                </motion.div>
              )}

              {paused && !gameOver && (
                <motion.div 
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="absolute inset-0 flex items-center justify-center bg-black/40 backdrop-blur-sm z-10"
                >
                  <div className="text-center text-ink-retro bg-bg-retro p-6 pixel-border rounded-lg shadow-2xl">
                    <Pause size={48} className="mx-auto mb-4" />
                    <h2 className="text-xl font-retro mb-6">PAUSED</h2>
                    <div className="flex flex-col gap-2">
                      <button 
                        onClick={() => setPaused(false)}
                        className="bg-ink-retro text-bg-retro px-4 py-2 rounded text-sm font-bold w-full hover:scale-105 transition-transform"
                      >
                        RESUME
                      </button>
                      <button 
                        onClick={() => startGame()}
                        className="bg-black/10 text-ink-retro px-4 py-2 rounded text-sm font-bold w-full hover:bg-black/20 transition-colors"
                      >
                        RESET
                      </button>
                    </div>
                  </div>
                </motion.div>
              )}

              {gameOver && (
                <motion.div 
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="absolute inset-0 flex items-center justify-center bg-black/70 backdrop-blur-md z-20 p-4"
                >
                  <motion.div 
                    initial={{ scale: 0.8, opacity: 0, y: 20 }}
                    animate={{ scale: 1, opacity: 1, y: 0 }}
                    transition={{ type: "spring", damping: 15 }}
                    className="text-center p-5 bg-bg-retro text-ink-retro pixel-border rounded-lg shadow-2xl w-full max-w-[280px] relative overflow-hidden flex flex-col gap-4"
                  >
                    {/* Subtle scanline effect */}
                    <motion.div 
                      animate={{ y: ['-100%', '200%'] }}
                      transition={{ duration: 4, repeat: Infinity, ease: "linear" }}
                      className="absolute inset-0 pointer-events-none bg-gradient-to-b from-transparent via-white/5 to-transparent h-16 w-full"
                    />

                    <div className="flex flex-col items-center gap-2">
                      <motion.div
                        animate={{ 
                          scale: [1, 1.1, 1],
                          rotate: [0, 3, -3, 0]
                        }}
                        transition={{ 
                          duration: 3, 
                          repeat: Infinity,
                          ease: "easeInOut"
                        }}
                      >
                        {score > 0 && score >= highScore ? (
                          <Trophy size={48} className="text-ink-retro/80" />
                        ) : (
                          <Skull size={48} className="text-ink-retro/80" />
                        )}
                      </motion.div>

                      <motion.h2 
                        initial={{ opacity: 0, scale: 1.5 }}
                        animate={{ opacity: 1, scale: 1 }}
                        transition={{ delay: 0.2, type: "spring", stiffness: 400 }}
                        className="text-lg font-retro tracking-tighter leading-relaxed"
                      >
                        {score > 0 && score >= highScore ? "NEW HIGH SCORE!" : "GAME OVER"}
                      </motion.h2>
                    </div>

                    <motion.div 
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ delay: 0.5 }}
                      className="flex flex-col gap-2 py-2 border-y border-ink-retro/10"
                    >
                      <div className="flex flex-col">
                        <span className="text-xs uppercase font-bold opacity-50">Final Score</span>
                        <p className="text-xl font-black leading-none tracking-tighter">{score.toLocaleString()}</p>
                      </div>
                      <div className="flex justify-center gap-6 text-xs uppercase font-bold opacity-70">
                        <div className="flex flex-col">
                          <span className="opacity-50">Level</span>
                          <span className="font-black tracking-tighter">{level}</span>
                        </div>
                        <div className="flex flex-col">
                          <span className="opacity-50">Lines</span>
                          <span className="font-black tracking-tighter">{lines}</span>
                        </div>
                      </div>
                    </motion.div>
                    
                    <div className="flex flex-col gap-2">
                       <span className="text-[11px] uppercase font-bold opacity-40">Difficulty</span>
                       <div className="flex gap-1 justify-center">
                         {(['EASY', 'MEDIUM', 'HARD'] as Difficulty[]).map((diff) => (
                           <button 
                             key={diff}
                             onClick={() => setDifficulty(diff)}
                             className={`px-2 py-1 rounded text-[11px] font-bold transition-all ${
                               difficulty === diff 
                                 ? 'bg-ink-retro text-bg-retro scale-105 shadow-sm' 
                                 : 'bg-black/5 hover:bg-black/10'
                             }`}
                           >
                             {diff}
                           </button>
                         ))}
                       </div>
                    </div>

                    <div className="flex flex-col gap-2 pt-2">
                      <button 
                        onClick={() => startGame()}
                        className="bg-ink-retro text-bg-retro px-4 py-2.5 rounded font-bold flex items-center justify-center gap-2 hover:bg-ink-retro/90 active:scale-95 transition-all w-full text-sm"
                      >
                        <RotateCcw size={16} /> TRY AGAIN
                      </button>
                      <button 
                        onClick={() => {
                          setGameOver(false);
                          setGameStarted(false);
                        }}
                        className="bg-black/10 text-ink-retro px-4 py-2 rounded font-bold text-xs hover:bg-black/20 active:scale-95 transition-all w-full"
                      >
                        MAIN MENU
                      </button>
                    </div>
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Right Side: Sidebar */}
          <AnimatePresence>
            {!gameOver && (
              <motion.div 
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 20 }}
                className="w-24 flex flex-col gap-6"
              >
                <div className="flex flex-col gap-2">
                  <span className="text-xs uppercase tracking-widest opacity-60 font-bold">Next</span>
                  <div className="aspect-square bg-black/5 pixel-border p-2 flex items-center justify-center">
                    <div 
                      className="grid gap-1"
                      style={{ 
                        gridTemplateColumns: `repeat(${nextPiece.shape[0].length}, 1fr)`,
                        width: `${nextPiece.shape[0].length * 12}px`
                      }}
                    >
                      {nextPiece.shape.flat().map((cell, i) => (
                        <div 
                          key={i} 
                          className={`w-3 h-3 ${cell ? 'cell-filled' : ''}`}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex flex-col gap-4">
                  <div className="flex flex-col">
                    <span className="text-xs uppercase tracking-widest opacity-60 font-bold">Difficulty</span>
                    <span className="text-xs font-black text-ink-retro tracking-tighter">{difficulty}</span>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-xs uppercase tracking-widest opacity-60 font-bold">Lines</span>
                    <span className="text-lg font-black tracking-tighter">{lines.toString().padStart(3, '0')}</span>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-xs uppercase tracking-widest opacity-60 font-bold">Best</span>
                    <span className="text-lg font-black tracking-tighter">{highScore.toString().padStart(6, '0')}</span>
                  </div>
                </div>

                <div className="mt-auto flex flex-col gap-1 opacity-40 text-[11px] uppercase font-bold">
                  <div className="flex justify-between"><span>Left/Right</span><span>Move</span></div>
                  <div className="flex justify-between"><span>Up</span><span>Rotate</span></div>
                  <div className="flex justify-between"><span>Down</span><span>Drop</span></div>
                  <div className="flex justify-between"><span>P</span><span>Pause</span></div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Mobile Controls */}
        <AnimatePresence>
          {!gameOver && (
            <motion.div 
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 20 }}
              className="grid grid-cols-3 gap-2 md:hidden"
            >
              <button onClick={() => setPaused(!paused)} className="bg-black/10 p-4 rounded-lg flex items-center justify-center active:bg-black/20">
                {paused ? <Play /> : <Pause />}
              </button>
              <button onClick={rotate} className="bg-black/10 p-4 rounded-lg flex items-center justify-center active:bg-black/20"><RotateCw /></button>
              <div />
              <button onClick={() => move(-1)} className="bg-black/10 p-4 rounded-lg flex items-center justify-center active:bg-black/20"><ArrowLeft /></button>
              <button onClick={drop} className="bg-black/10 p-4 rounded-lg flex items-center justify-center active:bg-black/20"><ArrowDown /></button>
              <button onClick={() => move(1)} className="bg-black/10 p-4 rounded-lg flex items-center justify-center active:bg-black/20"><ArrowRight /></button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Footer Text */}
        <div className="text-center mt-2">
          <p className="text-xs uppercase tracking-[0.2em] font-bold opacity-40">
            Hand tracking enabled • Retro Tetris
          </p>
        </div>
      </div>
    </div>
  );
}
