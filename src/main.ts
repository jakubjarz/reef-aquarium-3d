import './style.css';
import * as THREE from 'three';
import { TouchCameraRig } from './aquarium/camera/TouchCameraRig';
import { EnvironmentController } from './aquarium/environment/EnvironmentController';
import { createReefStudioEnvironment } from './aquarium/environment/StudioHDRI';
import { buildTankOptics } from './aquarium/environment/TankOptics';
import { buildReefHardscape } from './aquarium/hardscape/HardscapeBuilder';
import { buildCoralReef } from './aquarium/life/CoralReefBuilder';
import { buildMarineSnowSystem } from './aquarium/life/MarineSnowSystem';
import { buildReefFishSystem } from './aquarium/life/ReefFishSystem';
import { ReefPostPipeline } from './aquarium/post/ReefPostPipeline';
import { createReefSharedUniforms } from './aquarium/shaders/underwaterGLSL';
import type { AquariumSettings, QualityProfileId } from './aquarium/types';
import { ReefHUD } from './aquarium/ui/ReefHUD';

async function bootstrapReefAquarium(): Promise<void> {
  const canvas = document.getElementById('reef-canvas') as HTMLCanvasElement;
  const loadingOverlay = document.getElementById('loading-overlay')!;
  const loadingStatus = document.getElementById('loading-status')!;
  const loadingBarFill = document.getElementById('loading-bar-fill')!;

  const setProgress = (fraction: number, label: string) => {
    loadingBarFill.style.width = `${Math.round(THREE.MathUtils.clamp(fraction, 0.05, 1.0) * 100)}%`;
    loadingStatus.textContent = label;
  };

  setProgress(0.10, 'Konfiguracja potoku HDR WebGL 2 dla iPhone 15…');

  const settings: AquariumSettings = {
    preset: 'daylight',
    timeOfDay: 13.5,
    syncSystemClock: false,
    whiteChannel: 0.88,
    actinicChannel: 0.42,
    causticsStrength: 0.78,
    flowStrength: 0.65,
    turbidity: 0.28,
    cameraMode: 'orbit',
    macroDof: 0.55,
    quality: 'retina',
    wakeLockEnabled: true,
  };

  // Initialize WebGL 2 Renderer tuned for Apple A16 Bionic Super Retina XDR OLED
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false, // Handled by 4x MSAA HalfFloatType RenderTarget inside ReefPostPipeline
    powerPreference: 'high-performance',
    stencil: false,
    depth: true,
  });
  // Detect unaccelerated software WebGL fallback (e.g. laptops without GPU / headless SwiftShader)
  // so iPhone 15 Apple GPU gets full 2x/3x Retina + Shadows + MSAA while unaccelerated browsers stay fluid.
  const gl = renderer.getContext();
  const dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const gpuRendererStr = dbgInfo ? String(gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL)) : '';
  const isSoftwareRasterizer = /SwiftShader|llvmpipe|Software/i.test(gpuRendererStr);

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = isSoftwareRasterizer ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = !isSoftwareRasterizer;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(0x000000, 1.0);

  const computeTargetDpr = (profile: QualityProfileId): number => {
    if (isSoftwareRasterizer) return 1.0;
    const nativeDpr = window.devicePixelRatio || 1;
    if (profile === 'ultra') return Math.min(nativeDpr, 3.0);
    if (profile === 'eco') return Math.min(nativeDpr, 1.45);
    return Math.min(nativeDpr, 2.0); // Razor-sharp Retina 2x at rock-solid 60 FPS on iPhone 15
  };

  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setPixelRatio(computeTargetDpr(settings.quality));
  renderer.setSize(width, height);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  scene.environment = createReefStudioEnvironment(renderer);

  const camera = new THREE.PerspectiveCamera(45, width / Math.max(height, 1), 0.04, 18.0);

  const sharedUniforms = createReefSharedUniforms();

  // Phase 0: OptiWhite Glass Tank, Snell's Window Water Surface, Volumetric Rays & LED Pendant
  const tankOptics = buildTankOptics(sharedUniforms);
  scene.add(tankOptics.group);

  const envController = new EnvironmentController(
    scene,
    sharedUniforms,
    tankOptics.ledPucksMaterial
  );

  // Phase 1: Marching Cubes Porous Live Rock & Current-Rippled Aragonite Sandbed
  setProgress(0.18, 'Rzeźbienie porowatej żywej skały i dna aragonitowego…');
  await new Promise((r) => requestAnimationFrame(r));
  const hardscape = buildReefHardscape(sharedUniforms);
  scene.add(hardscape.group);

  // Phase 2 & 3: PBR Stony Corals, Vertex-Animated Anemones, Reef Fish & Marine Snow
  const coralReef = await buildCoralReef(sharedUniforms, setProgress);
  scene.add(coralReef.group);

  const reefFish = await buildReefFishSystem(
    sharedUniforms,
    coralReef.anemoneHomeWorld,
    setProgress
  );
  scene.add(reefFish.group);

  const marineSnow = buildMarineSnowSystem(sharedUniforms);
  scene.add(marineSnow);

  setProgress(0.92, 'Inicjalizacja optyki kaustyki i fluorescencji…');

  const allPickables = [...coralReef.pickables, ...reefFish.pickables];
  const allFocusTargets = [...coralReef.focusTargets, ...reefFish.focusTargets];

  // Phase 5: Multi-Touch iPhone 15 Camera Rig & HDR Post-Processing
  const cameraRig = new TouchCameraRig(camera, canvas, allPickables, allFocusTargets);
  const postPipeline = new ReefPostPipeline(
    renderer,
    scene,
    camera,
    width,
    height,
    isSoftwareRasterizer ? 0 : 2
  );
  if (isSoftwareRasterizer) {
    postPipeline.bloomPass.enabled = false;
  }

  // Screen Wake Lock API (keeps iPhone 15 screen awake while admiring the reef)
  let wakeLockSentinel: WakeLockSentinel | null = null;
  const wakeLockSupported = 'wakeLock' in navigator;

  const updateWakeLock = async (wantActive: boolean) => {
    if (!wakeLockSupported) {
      hud?.setWakeLockStatus(false, false);
      return;
    }
    try {
      if (wantActive && document.visibilityState === 'visible') {
        if (!wakeLockSentinel) {
          wakeLockSentinel = await navigator.wakeLock.request('screen');
          wakeLockSentinel.addEventListener('release', () => {
            wakeLockSentinel = null;
            hud?.setWakeLockStatus(false, true);
          });
        }
        hud?.setWakeLockStatus(true, true);
      } else if (!wantActive && wakeLockSentinel) {
        await wakeLockSentinel.release();
        wakeLockSentinel = null;
        hud?.setWakeLockStatus(false, true);
      }
    } catch {
      hud?.setWakeLockStatus(false, true);
    }
  };

  const applyQualityProfile = (profile: QualityProfileId) => {
    const dpr = computeTargetDpr(profile);
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h);
    postPipeline.setSize(w, h, dpr);
  };

  const hud = new ReefHUD(settings, {
    onPresetSelect: (preset) => {
      envController.applyPresetValues(preset, settings);
    },
    onTimeOfDayChange: (hr) => {
      envController.applyTimeOfDayCurve(hr, settings);
    },
    onSpectrumManualChange: () => {
      // Handled continuously in envController.update
    },
    onCameraAction: (action) => {
      if (action === 'macro-anemone') {
        settings.cameraMode = 'macro';
        cameraRig.setCameraMode('macro', 'rose-anemone');
      } else if (action === 'orbit' || action === 'submerged' || action === 'director') {
        settings.cameraMode = action;
        cameraRig.setCameraMode(action);
      }
    },
    onQualityChange: (q) => {
      applyQualityProfile(q);
    },
    onWakeLockToggle: (enabled) => {
      void updateWakeLock(enabled);
    },
  });

  applyQualityProfile(settings.quality);

  cameraRig.onUserInteract = () => {
    hud.notifyUserActivity();
    if (settings.wakeLockEnabled && !wakeLockSentinel) {
      void updateWakeLock(true);
    }
  };

  cameraRig.onModeChanged = (mode) => {
    settings.cameraMode = mode;
    const actionId = mode === 'macro' ? 'macro-anemone' : mode;
    hud.syncCameraButtons(actionId);
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && settings.wakeLockEnabled) {
      void updateWakeLock(true);
    }
  });

  const handleResize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
    cameraRig.fitDefaultDistanceForAspect();

    const dpr = computeTargetDpr(settings.quality);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h);
    postPipeline.setSize(w, h, dpr);
  };
  window.addEventListener('resize', handleResize);

  if (!isSoftwareRasterizer) {
    renderer.compile(scene, camera);
  }
  setProgress(1.0, 'Gotowe');
  window.setTimeout(() => {
    loadingOverlay.classList.add('loaded');
  }, 150);

  void updateWakeLock(settings.wakeLockEnabled);

  // Main render loop with adaptive frame-pacing (guarantees UI responsiveness on all devices)
  let prevTime = performance.now();
  let elapsed = 0;
  let ecoAccumulator = 0;
  let prevSubmerged = false;

  const scheduleNextFrame = (frameCostMs: number) => {
    if (isSoftwareRasterizer || frameCostMs > 40) {
      const pauseMs = Math.max(90, Math.min(Math.round(frameCostMs * 1.15), 360));
      window.setTimeout(() => requestAnimationFrame(animate), pauseMs);
    } else {
      requestAnimationFrame(animate);
    }
  };

  const animate = (now: number) => {
    const frameStart = performance.now();
    const rawDt = Math.min((now - prevTime) * 0.001, 0.1);
    prevTime = now;

    if (settings.quality === 'eco' && !isSoftwareRasterizer) {
      ecoAccumulator += rawDt;
      if (ecoAccumulator < 1 / 31) {
        requestAnimationFrame(animate);
        return;
      }
    }
    const dt = settings.quality === 'eco' && !isSoftwareRasterizer ? Math.min(ecoAccumulator, 0.05) : rawDt;
    ecoAccumulator = 0;
    elapsed += dt;

    reefFish.update(dt, elapsed);
    const camState = cameraRig.update(dt, elapsed);

    if (camState.isSubmerged !== prevSubmerged) {
      prevSubmerged = camState.isSubmerged;
      tankOptics.setSubmergedState(camState.isSubmerged);
    }

    const readout = envController.update(dt, elapsed, settings, camState.isSubmerged);
    hud.updateReadout(readout.kelvinLabel, readout.dotColorHex, camState.activeLabel, camState.mode);

    if (isSoftwareRasterizer) {
      renderer.toneMappingExposure = 1.06 + (1.0 - settings.whiteChannel) * 0.14;
      renderer.render(scene, camera);
    } else {
      postPipeline.updateUniforms(
        camState.macroBlurFactor,
        settings.macroDof,
        camState.isSubmerged,
        settings.actinicChannel,
        settings.whiteChannel
      );
      postPipeline.render();
    }

    const frameCostMs = performance.now() - frameStart;
    scheduleNextFrame(frameCostMs);
  };

  requestAnimationFrame(animate);
}

void bootstrapReefAquarium();
