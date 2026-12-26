import React, { useRef, useState, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Alert,
  AsyncStorage,
  AppState,
  StatusBar,
  PixelRatio,
} from 'react-native';
import {
  Canvas,
  useThree,
  useFrame,
  useLoader,
  Raycaster,
  usePointerEvents,
} from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { TextureLoader } from 'three';
import { Audio } from 'expo-av';

// === GAME CONSTANTS ===
const GRAVITY = 25;
const JUMP_FORCE = 18;
const FRICTION = 0.1;
const GROUND_Y = -2;
const MAX_DISTANCE = 500;
const SPAWN_INTERVAL = 2.5;
const CRYSTAL_POINTS = 100;

// Ball states
const BallState = { FALLING: 'falling', GROUNDED: 'grounded', JUMPING: 'jumping' };

// Save data structure
const DEFAULT_SAVE = {
  highScore: 0,
  bestDistance: 0,
  totalCrystals: 0,
  unlockedBalls: ['default'],
  unlockedTrails: [],
  unlockedEnvironments: ['sky_islands'],
  selectedBall: 'default',
  selectedTrail: '',
  currentMode: 'endless',
  currentEnvironment: 'sky_islands',
  settings: { soundVolume: 0.7, musicVolume: 0.7, vibration: true },
  achievements: [],
};

// === PERSISTENCE ===
async function loadSave() {
  try {
    const saved = await AsyncStorage.getItem('bounce_theory_save');
    return saved ? JSON.parse(saved) : null;
  } catch (e) {
    console.warn('Failed to load save', e);
    return null;
  }
}

async function saveGame(data) {
  try {
    await AsyncStorage.setItem('bounce_theory_save', JSON.stringify(data));
  } catch (e) {
    console.warn('Failed to save', e);
  }
}

// === AUDIO MANAGER ===
class AudioManager {
  constructor() {
    this.sounds = new Map();
    this.music = null;
    this.musicPlaying = false;
    this.soundVolume = 0.7;
    this.musicVolume = 0.7;
  }

  async loadSound(name, url) {
    const sound = new Audio.Sound();
    await sound.loadAsync(url);
    this.sounds.set(name, sound);
    return sound;
  }

  async playSound(name, loop = false) {
    const sound = this.sounds.get(name);
    if (sound) {
      await sound.playAsync();
    }
  }

  async playMusic(url, loop = true) {
    if (this.music) {
      await this.music.unloadAsync();
    }
    this.music = new Audio.Sound();
    await this.music.loadAsync(url, { isLooping: loop });
    await this.music.playAsync();
    this.musicPlaying = true;
  }

  stopMusic() {
    if (this.music) {
      this.music.stopAsync();
      this.musicPlaying = false;
    }
  }

  setVolume(volume) {
    this.soundVolume = volume;
    this.musicVolume = volume;
    // Apply to all sounds - simplified
  }

  stopAllSounds() {
    this.sounds.forEach((sound) => {
      sound.stopAsync();
    });
  }
}

// === INPUT MANAGER ===
class InputManager {
  constructor() {
    this.touchStartX = 0;
    this.touchStartY = 0;
    this.isTapping = false;
    this.swipeThreshold = 30;
    this.doubleTapTime = 300;
  }

  handleStart(e) {
    this.touchStartX = e.nativeEvent.locationX;
    this.touchStartY = e.nativeEvent.locationY;
    this.isTapping = true;
    this.tapStart = Date.now();
  }

  handleMove(e) {
    if (!this.isTapping) return;
    const dx = e.nativeEvent.locationX - this.touchStartX;
    const dy = e.nativeEvent.locationY - this.touchStartY;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    // Swipe left/right for horizontal movement
    if (absDx > absDy && absDx > this.swipeThreshold) {
      this.isTapping = false;
      return { direction: dx > 0 ? 'right' : 'left', type: 'swipe' };
    }
    // Swipe forward/backward for depth (simplified)
    if (absDy > absDx && absDy > this.swipeThreshold) {
      this.isTapping = false;
      return { direction: dy > 0 ? 'forward' : 'back', type: 'swipe' };
    }
    return null;
  }

  handleEnd(e) {
    if (!this.isTapping) return;
    this.isTapping = false;
    const tapDuration = Date.now() - this.tapStart;

    // Tap to activate ability (short press)
    if (tapDuration < this.doubleTapTime) {
      return { type: 'tap', ability: true };
    }
    return { type: 'long_press' };
  }
}

// === ENVIRONMENT MAP ===
const ENVIRONMENTS = {
  sky_islands: {
    name: 'Sky Islands',
    skyColor: '#87CEEB',
    groundColor: '#E0F7FA',
    platformColor: '#FFFFFF',
    platformStyles: ['organic', 'crystalline'],
    obstacleStyles: ['organic'],
    ambientColor: '#a0c0e0',
    hazardColor: '#ff6b6b',
  },
  neon_circuit: {
    name: 'Neon Circuit',
    skyColor: '#1a0a2e',
    groundColor: '#16213e',
    platformColor: '#0f3460',
    platformStyles: ['geometric', 'circuit'],
    obstacleStyles: ['circuit'],
    ambientColor: '#0f0f23',
    hazardColor: '#00ff88',
  },
  crystal_caverns: {
    name: 'Crystal Caverns',
    skyColor: '#2c3e50',
    groundColor: '#34495e',
    platformColor: '#ecf0f1',
    platformStyles: ['reflective', 'crystal'],
    obstacleStyles: ['crystal'],
    ambientColor: '#5d6d7e',
    hazardColor: '#b3cde0',
  },
  volcanic_run: {
    name: 'Volcanic Run',
    skyColor: '#2c3e50',
    groundColor: '#5d6d7e',
    platformColor: '#e74c3c',
    platformStyles: ['lava', 'rock'],
    obstacleStyles: ['lava', 'rock'],
    ambientColor: '#7f8c8d',
    hazardColor: '#f1948a',
  },
  frozen_heights: {
    name: 'Frozen Heights',
    skyColor: '#8e44ad',
    groundColor: '#2c3e50',
    platformColor: '#ecf0f1',
    platformStyles: ['ice', 'snow'],
    obstacleStyles: ['ice'],
    ambientColor: '#2c3e50',
    hazardColor: '#95a5a6',
  },
};

// === MAIN GAME COMPONENT ===
export default function App() {
  const canvasRef = useRef(null);
  const [showMenu, setShowMenu] = useState(true);
  const [isPaused, setIsPaused] = useState(false);
  const [vibrationEnabled, setVibrationEnabled] = useState(
    game?.settings?.vibration !== false
  );
  const [soundVolume, setSoundVolume] = useState(
    game?.settings?.soundVolume ?? 0.7
  );
  const [currentMode, setCurrentMode] = useState('endless');
  const [currentEnvironment, setCurrentEnvironment] = useState(
    game?.currentEnvironment ?? 'sky_islands'
  );
  const [score, setScore] = useState(0);
  const [distance, setDistance] = useState(0);
  const [crystals, setCrystals] = useState(0);
  const [gameOver, setGameOver] = useState(false);
  const [showResults, setShowResults] = useState(false);

  useEffect(() => {
    if (game) {
      setVibrationEnabled(game.settings.vibration !== false);
      setSoundVolume(game.settings.soundVolume ?? 0.7);
      setCurrentMode(game.currentMode ?? 'endless');
      setCurrentEnvironment(game.currentEnvironment ?? 'sky_islands');
    }
  }, [game]);

  // Initialize audio
  useEffect(() => {
    // Audio initialized lazily
  }, []);

  // Handle app state transitions
  useEffect(() => {
    const handleAppState = (nextAppState) => {
      if (nextAppState === 'active' && isPaused && !gameOver) {
        setIsPaused(false);
      }
    };
    const subscription = AppState.addEventListener('change', handleAppState);
    return () => subscription.remove();
  }, [isPaused, gameOver]);

  // Handle pause
  const togglePause = useCallback(() => {
    setIsPaused(!isPaused);
    playSound('menu_click');
  }, [isPaused]);

  // Restart game
  const restartGame = useCallback(() => {
    setScore(0);
    setDistance(0);
    setCrystals(0);
    setGameOver(false);
    setShowResults(false);
    // Reset player position, platforms, etc.
    playSound('restart');
    setIsPaused(false);
  }, []);

  // Return to main menu
  const returnToMenu = useCallback(() => {
    setShowMenu(true);
    setIsPaused(false);
    setGameOver(false);
    setShowResults(false);
    playSound('menu_click');
  }, []);

  // Vibrate briefly
  const vibrate = useCallback((duration = 50) => {
    if (vibrationEnabled) {
      // Use NativeEventEmitter or just log
      console.log(`Vibrating for ${duration}ms`);
    }
  }, [vibrationEnabled]);

  // Initialize game state
  useEffect(() => {
    (async () => {
      game = await loadSave();
      if (!game) {
        game = { ...DEFAULT_SAVE };
        await saveGame(game);
      }
      setVibrationEnabled(game.settings.vibration !== false);
      setSoundVolume(game.settings.soundVolume ?? 0.7);
      setCurrentMode(game.currentMode ?? 'endless');
      setCurrentEnvironment(game.currentEnvironment ?? 'sky_islands');
    })();
  }, []);

  if (showMenu) {
    return (
      <View style={styles.container}>
        <StatusBar barStyle="dark-content" />
        <View style={styles.logoContainer}>
          <Text style={styles.logo}>Bounce Theory</Text>
        </View>
        <View style={styles.menuButtons}>
          <TouchableOpacity
            style={styles.button}
            onPress={() => {
              setShowMenu(false);
              playSound('menu_click');
            }}
          >
            <Text style={styles.buttonText}>PLAY</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.button}
            onPress={() => alert('Game Modes')}
          >
            <Text style={styles.buttonText}>MODES</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.button}
            onPress={() => alert('Customization')}
          >
            <Text style={styles.buttonText}>CUSTOMIZE</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.button}
            onPress={() => alert('Achievements')}
          >
            <Text style={styles.buttonText}>ACHIEVEMENTS</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.button}
            onPress={() => alert('Settings')}
          >
            <Text style={styles.buttonText}>SETTINGS</TEXT>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // Gameplay canvas
  return (
    <View style={styles.gameContainer}>
      <StatusBar barStyle="dark-content" />
      {/* HUD */}
      <View style={styles.hud}>
        <View style={styles.hudItem} onPress={togglePause}>
          <Text style={styles.hudTitle}>SCORE: {score}</Text>
          <Text style={styles.hudValue}>{Math.floor(distance)}m</Text>
        </View>
        <View style={styles.hudItem}>
          <Text style={styles.hudTitle}>CRYSTALS: {crystals}</Text>
        </View>
        {currentMode !== 'practice' && (
          <View style={styles.hudItem}>
            <Text style={styles.hudTitle}>BEST: {game.highScore}</Text>
          </View>
        )}
      </View>

      {/* 3D Canvas */}
      <Canvas
        ref={canvasRef}
        camera={{ position: [0, 5, 15], fov: 60 }}
        style={styles.canvas}
        onPointerDown={(e) => input.handleStart(e)}
        onPointerMove={(e) => input.handleMove(e)}
        onPointerUp={(e} => input.handleEnd(e)}
      >
        <ambientLight intensity={0.5} color={0x606080} />
        <directionalLight
          position={[5, 10, 7]}
          intensity={1.2}
          castShadow
        />
        <hemiLight
          color={ENVIRONMENTS[currentEnvironment].ambientColor}
          skyColor={ENVIRONMENTS[currentEnvironment].skyColor}
          groundColor={ENVIRONMENTS[currentEnvironment].groundColor}
        />

        {/* Sky */}
        <sky
          skyColor={ENVIRONMENTS[currentEnvironment].skyColor}
          groundColor={ENVIRONMENTS[currentEnvironment].groundColor}
          sunPosition={[100, 200, 300]}
        />

        {/* Player ball - simplified physics for now */}
        <group
          position={[0, 3, 0]}
          ref={ballRef}
        >
          <sphere
            position={[0, 3, 0]}
            radius {0.5}
            material={{
              color: '#e74c3c',
              roughness: 0.3,
              metalness: 0.1,
            }}
          />
        </group>

        {/* Ground plane */}
        <mesh
          position={[0, GROUND_Y, 0]}
          rotation={[-Math.PI / 2, 0, 0]}
        >
          <planeGeometry width={200} height={200} />
          <meshStandardMaterial
            color={ENVIRONMENTS[currentEnvironment].groundColor}
            opacity={0.3}
            transparent
          />
        </mesh>

        {/* Platforms - placeholder */}
        <group position={[-5, 0, -5]}>
          <box position={[-2, 1, 0]} width={4} height={0.5} depth={4} />
          <box position={[2, 2, 0]} width={4} height={0.5} depth={4} />
        </group>

        {/* UI Overlay elements would go here */}
      </Canvas>

      {/* Pause overlay */}
      {isPaused && !gameOver && (
        <View style={styles.pauseOverlay}>
          <Text style={styles.pauseText}>PAUSED</Text>
          <TouchableOpacity style={styles.button} onPress={togglePause}>
            <Text style={styles.buttonText}>Resume</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={returnToMenu}>
            <Text style={styles.buttonText}>Main Menu</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Game over */}
      {gameOver && (
        <View style={styles.gameOverOverlay}>
          <Text style={styles.gameOverText}>GAME OVER</Text>
          <Text style={styles finalScore}>Final Score: {score}</Text>
          <Text style={styles finalScore}>Distance: {Math.floor(distance)}m</Text>
          <Text style={styles finalScore}>Best: {game.highScore}</Text>
          <TouchableOpacity style={styles.button} onPress={restartGame}>
            <Text style={styles.buttonText}>Restart</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={returnToMenu}>
            <Text style={styles.buttonText}>Main Menu</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Results screen */}
      {showResults && !gameOver && (
        <View style={styles.resultsOverlay}>
          <Text style={styles.resultsTitle}>YOU REACHED {Math.floor(distance)}m</Text>
          <Text style={styles.resultsScore}>Score: {score}</Text>
          <Text style={styles.resultsBest}>Best: {game.highScore}</Text>
          <TouchableOpacity style={styles.button} onPress={restartGame}>
            <Text style={styles.buttonText}>Play Again</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={returnToMenu}>
            <Text style={styles.buttonText}>Main Menu</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0a0a0f',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gameContainer: {
    flex: 1,
    backgroundColor: '#0a0a0f',
  },
  canvas: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  hud: {
    position: 'absolute',
    top: 20,
    width: '100%',
    paddingHorizontal: 16,
    pointerEvents: 'none',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  hudItem: {
    flexDirection: 'column',
    alignItems: 'flex-start',
  },
  hudTitle: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 4,
  },
  hudValue: {
    color: '#e74c3c',
    fontSize: 24,
    fontWeight: 'bold',
  },
  pauseOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  pauseText: {
    color: '#fff',
    fontSize: 48,
    fontWeight: 'bold',
    marginBottom: 32,
  },
  gameOverOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.8)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  gameOverText: {
    color: '#e74c3c',
    fontSize: 48,
    fontWeight: 'bold',
    marginBottom: 32,
  },
  resultsOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.8)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  resultsTitle: {
    color: '#fff',
    fontSize: 32,
    fontWeight: 'bold',
    marginBottom: 16,
  },
  resultsScore: {
    color: '#e74c3c',
    fontSize: 24,
    marginBottom: 8,
  },
  resultsBest: {
    color: '#fff',
    fontSize: 18,
    marginBottom: 24,
  },
  button: {
    backgroundColor: '#e74c3c',
    padding: 16,
    borderRadius: 12,
    elevation: 4,
    width: '80%',
    maxWidth: 300,
    alignItems: 'center',
  },
  buttonText: {
    color: 'white',
    fontSize: 18,
    fontWeight: '600',
  },
  logo: {
    fontSize: 48,
    fontWeight: 'bold',
    letterSpacing: 4,
    color: '#e94a4a',
    marginBottom: 32,
  },
  logoContainer: {
    marginBottom: 64,
  },
});