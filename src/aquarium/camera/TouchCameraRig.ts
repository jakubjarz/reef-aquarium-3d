import * as THREE from 'three';
import { evalReefRockSDF, evalReefSDFGradient } from '../hardscape/ReefSDF';
import { TANK, type CameraModeId, type FocusTarget } from '../types';

export interface CameraUpdateState {
  mode: CameraModeId;
  isSubmerged: boolean;
  macroBlurFactor: number;
  activeLabel: string;
}

/**
 * Multi-touch iOS Safari & Desktop 3D Camera Controller:
 * - 1-finger drag: damped spherical orbit (or submerged look-around)
 * - 2-finger pinch / mouse wheel: smooth optical zoom that crosses seamlessly through the glass into Submerged mode
 * - 2-finger pan / right-drag: lateral framing pan along the reef
 * - Double-tap (touch < 300ms) / double-click: raycasts corals, anemones & swimming fish for Macro Bokeh tracking
 * - Auto-Director mode: curated slow cinematic reef & macro shots
 */
export class TouchCameraRig {
  public mode: CameraModeId = 'orbit';
  private activeFocus: FocusTarget | null = null;

  // Spherical coordinates around target
  private yaw = 0.08;
  private pitch = 0.11;
  private distance = 2.25;

  private targetYaw = 0.08;
  private targetPitch = 0.11;
  private targetDistance = 2.25;

  private pivot = new THREE.Vector3(0, -0.09, 0.02);
  private targetPivot = new THREE.Vector3(0, -0.09, 0.02);

  private currentFov = 45;
  private targetFov = 45;
  private macroBlend = 0;

  // Pointer & multi-touch gesture tracking
  private activePointers = new Map<number, { x: number; y: number }>();
  private prevPinchDist = 0;
  private prevMidX = 0;
  private prevMidY = 0;
  private lastTapTime = 0;
  private lastTapX = 0;
  private lastTapY = 0;
  private pointerDownPos = { x: 0, y: 0 };
  private pointerMoved = false;

  // Auto-director state
  private directorIndex = 0;
  private directorTimer = 0;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly tmpVec = new THREE.Vector3();
  private readonly sdfGrad = new THREE.Vector3();

  public onUserInteract?: () => void;
  public onModeChanged?: (mode: CameraModeId, label: string) => void;

  public readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;
  private pickables: THREE.Object3D[];
  private allTargets: FocusTarget[];

  constructor(
    camera: THREE.PerspectiveCamera,
    domElement: HTMLElement,
    pickables: THREE.Object3D[],
    allTargets: FocusTarget[]
  ) {
    this.camera = camera;
    this.domElement = domElement;
    this.pickables = pickables;
    this.allTargets = allTargets;
    this.fitDefaultDistanceForAspect();
    this.distance = this.targetDistance;
    this.bindEvents();
  }

  public setTargets(pickables: THREE.Object3D[], allTargets: FocusTarget[]): void {
    this.pickables = pickables;
    this.allTargets = allTargets;
  }

  private computeOrbitFraming(): { fov: number; dist: number; pivotY: number } {
    const aspect = Math.max(this.camera.aspect, 0.38);
    const fov = aspect < 0.75 ? 52 : 45;
    const vHalfRad = THREE.MathUtils.degToRad(fov * 0.5);
    const tanH = Math.tan(vHalfRad) * aspect;
    // Fit entire 2.44m wide rimless glass tank with subtle breathing margin in both Portrait & Landscape!
    const distForWidth = (TANK.halfW + 0.14) / Math.max(tanH, 0.18);
    const dist = THREE.MathUtils.clamp(Math.max(2.12, distForWidth), 2.12, 5.45);
    const pivotY = aspect < 0.75 ? -0.05 : -0.08;
    return { fov, dist, pivotY };
  }

  public fitDefaultDistanceForAspect(): void {
    const { fov, dist, pivotY } = this.computeOrbitFraming();
    if (this.mode === 'orbit' && this.targetDistance > 1.35) {
      this.targetFov = fov;
      this.targetDistance = dist;
      this.targetPivot.y = pivotY;
    }
  }

  public setCameraMode(newMode: CameraModeId, focusTargetId?: string): void {
    this.mode = newMode;

    if (newMode === 'orbit') {
      this.activeFocus = null;
      const { fov, dist, pivotY } = this.computeOrbitFraming();
      this.targetDistance = dist;
      this.targetPivot.set(0, pivotY, 0.02);
      this.targetYaw = 0.06;
      this.targetPitch = 0.09;
      this.targetFov = fov;
      this.onModeChanged?.('orbit', 'Orbita');
    } else if (newMode === 'submerged') {
      this.activeFocus = null;
      this.targetPivot.set(-0.04, -0.08, -0.04);
      this.targetDistance = 0.42; // camZ ~ +0.38, firmly inside front glass (0.58)!
      this.targetYaw = 0.16;
      this.targetPitch = 0.04;
      this.targetFov = 52;
      this.onModeChanged?.('submerged', 'Wnętrze rafy');
    } else if (newMode === 'macro') {
      const found =
        (focusTargetId ? this.allTargets.find((t) => t.id === focusTargetId) : null) ??
        this.allTargets.find((t) => t.id === 'rose-anemone') ??
        this.allTargets[0] ??
        null;
      if (found) {
        this.focusOnTarget(found);
      }
    } else if (newMode === 'director') {
      this.directorTimer = 0;
      this.directorIndex = 0;
      this.advanceDirectorShot();
      this.onModeChanged?.('director', 'Auto-Reżyser');
    }
  }

  public focusOnTarget(target: FocusTarget): void {
    this.mode = 'macro';
    this.activeFocus = target;
    target.getWorldPosition(this.tmpVec);
    this.targetPivot.copy(this.tmpVec);
    this.targetDistance = target.preferredDistance;
    this.targetPitch = THREE.MathUtils.clamp(this.targetPitch, -0.08, 0.32);
    this.targetYaw = THREE.MathUtils.clamp(this.targetYaw, -0.75, 0.75);
    this.targetFov = 37;
    this.onModeChanged?.('macro', `Makro · ${target.label.split('·')[0].trim()}`);
  }

  private advanceDirectorShot(): void {
    const shots: Array<() => void> = [
      // Shot 1: Symbiotic Clownfish nestled in glowing Rose Bubble-Tip Anemone
      () => {
        const anemone = this.allTargets.find((t) => t.id === 'rose-anemone');
        if (anemone) {
          this.activeFocus = anemone;
          this.targetDistance = 0.32;
          this.targetYaw = 0.24;
          this.targetPitch = 0.12;
          this.targetFov = 38;
        }
      },
      // Shot 2: Wide cinematic exterior slider panorama
      () => {
        this.activeFocus = null;
        this.targetPivot.set(0.0, -0.08, 0.02);
        this.targetDistance = this.camera.aspect < 1.0 ? 3.55 : 2.08;
        this.targetYaw = -0.22;
        this.targetPitch = 0.10;
        this.targetFov = 44;
      },
      // Shot 3: Submerged canyon view looking slightly upward toward Acropora & Snell's Window!
      () => {
        this.activeFocus = null;
        this.targetPivot.set(0.05, 0.02, -0.04);
        this.targetDistance = 0.56;
        this.targetYaw = -0.18;
        this.targetPitch = -0.16;
        this.targetFov = 52;
      },
      // Shot 4: Macro on Gray-Scott Labyrinth Brain Coral or Regal Blue Tang
      () => {
        const pick =
          this.allTargets.find((t) => t.id === 'brain-0') ??
          this.allTargets.find((t) => t.id === 'blue-tang');
        if (pick) {
          this.activeFocus = pick;
          this.targetDistance = pick.preferredDistance * 1.05;
          this.targetYaw = -0.25;
          this.targetPitch = 0.22;
          this.targetFov = 37;
        }
      },
      // Shot 5: Macro tracking the swimming Regal Blue Tang
      () => {
        const tang = this.allTargets.find((t) => t.id === 'blue-tang');
        if (tang) {
          this.activeFocus = tang;
          this.targetDistance = 0.44;
          this.targetYaw = 0.12;
          this.targetPitch = 0.06;
          this.targetFov = 40;
        }
      },
    ];

    shots[this.directorIndex % shots.length]();
    this.directorIndex++;
    this.directorTimer = 10.5;
  }

  private tryPickMacroAtClientPos(clientX: number, clientY: number): boolean {
    const rect = this.domElement.getBoundingClientRect();
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);

    const hits = this.raycaster.intersectObjects(this.pickables, false);
    if (hits.length > 0) {
      const target = hits[0].object.userData.focusTarget as FocusTarget | undefined;
      if (target) {
        this.focusOnTarget(target);
        return true;
      }
    }
    return false;
  }

  private breakDirectorOnManualInput(): void {
    this.onUserInteract?.();
    if (this.mode === 'director') {
      this.mode = this.activeFocus ? 'macro' : this.isPointInsideTank(this.camera.position) ? 'submerged' : 'orbit';
      this.onModeChanged?.(this.mode, this.mode === 'macro' ? 'Makro' : this.mode === 'submerged' ? 'Wnętrze rafy' : 'Orbita');
    }
  }

  private bindEvents(): void {
    const el = this.domElement;

    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.onUserInteract?.();

      if (this.activePointers.size === 1) {
        this.pointerDownPos = { x: e.clientX, y: e.clientY };
        this.pointerMoved = false;
      } else if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        this.prevPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        this.prevMidX = (pts[0].x + pts[1].x) * 0.5;
        this.prevMidY = (pts[0].y + pts[1].y) * 0.5;
      }
    });

    el.addEventListener('pointermove', (e) => {
      if (!this.activePointers.has(e.pointerId)) return;
      const prev = this.activePointers.get(e.pointerId)!;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      prev.x = e.clientX;
      prev.y = e.clientY;

      if (Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y) > 7) {
        this.pointerMoved = true;
      }

      if (this.activePointers.size === 1) {
        this.breakDirectorOnManualInput();
        if (e.buttons === 2 || e.shiftKey) {
          this.panByPixels(dx, dy);
        } else {
          const rotScale = 0.0052;
          this.targetYaw -= dx * rotScale;
          this.targetPitch = THREE.MathUtils.clamp(this.targetPitch + dy * rotScale, -0.46, 0.85);
        }
      } else if (this.activePointers.size === 2) {
        this.breakDirectorOnManualInput();
        const pts = Array.from(this.activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) * 0.5;
        const midY = (pts[0].y + pts[1].y) * 0.5;

        if (this.prevPinchDist > 8) {
          const ratio = this.prevPinchDist / Math.max(dist, 8);
          this.targetDistance = THREE.MathUtils.clamp(this.targetDistance * ratio, 0.18, 4.8);
          this.syncModeFromZoom();
        }

        const panDx = midX - this.prevMidX;
        const panDy = midY - this.prevMidY;
        this.panByPixels(panDx, panDy);

        this.prevPinchDist = dist;
        this.prevMidX = midX;
        this.prevMidY = midY;
      }
    });

    const onPointerUp = (e: PointerEvent) => {
      const wasSingleTap = this.activePointers.size === 1 && !this.pointerMoved;
      this.activePointers.delete(e.pointerId);

      if (wasSingleTap) {
        const now = performance.now();
        const dtTap = now - this.lastTapTime;
        const tapDist = Math.hypot(e.clientX - this.lastTapX, e.clientY - this.lastTapY);

        if (dtTap < 320 && tapDist < 34) {
          // iPhone Double-Tap Macro Focus!
          const picked = this.tryPickMacroAtClientPos(e.clientX, e.clientY);
          if (!picked && this.mode === 'macro') {
            // Double-tapping empty water while in macro smoothly exits back to orbit/submerged!
            this.setCameraMode('orbit');
          }
          this.lastTapTime = 0;
        } else {
          this.lastTapTime = now;
          this.lastTapX = e.clientX;
          this.lastTapY = e.clientY;
        }
      }
    };

    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', (e) => {
      this.activePointers.delete(e.pointerId);
    });

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.breakDirectorOnManualInput();
        const zoomFactor = Math.exp(e.deltaY * 0.0011);
        this.targetDistance = THREE.MathUtils.clamp(this.targetDistance * zoomFactor, 0.18, 5.8);
        this.syncModeFromZoom();
      },
      { passive: false }
    );

    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private panByPixels(dx: number, dy: number): void {
    if (this.mode === 'macro') {
      this.activeFocus = null;
      this.mode = this.isPointInsideTank(this.camera.position) ? 'submerged' : 'orbit';
      this.targetFov = 46;
    }
    const panScale = this.targetDistance * 0.0012;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    this.targetPivot.addScaledVector(right, -dx * panScale);
    this.targetPivot.addScaledVector(up, dy * panScale);

    this.targetPivot.x = THREE.MathUtils.clamp(this.targetPivot.x, -0.95, 0.95);
    this.targetPivot.y = THREE.MathUtils.clamp(this.targetPivot.y, -0.38, 0.28);
    this.targetPivot.z = THREE.MathUtils.clamp(this.targetPivot.z, -0.38, 0.38);
  }

  private syncModeFromZoom(): void {
    if (this.mode === 'macro' && this.targetDistance > 0.78) {
      this.activeFocus = null;
      this.targetFov = 45;
      this.mode = this.targetDistance < 1.05 ? 'submerged' : 'orbit';
      this.onModeChanged?.(this.mode, this.mode === 'submerged' ? 'Wnętrze rafy' : 'Orbita');
    } else if (this.mode === 'orbit' && this.targetDistance < 0.72) {
      this.mode = 'submerged';
      this.targetFov = 50;
      this.onModeChanged?.('submerged', 'Wnętrze rafy');
    } else if (this.mode === 'submerged' && this.targetDistance > 1.25) {
      this.mode = 'orbit';
      this.targetFov = 45;
      this.onModeChanged?.('orbit', 'Orbita');
    }
  }

  private isPointInsideTank(p: THREE.Vector3): boolean {
    return (
      Math.abs(p.x) < TANK.halfW + 0.01 &&
      p.y > TANK.bottomY &&
      p.y < TANK.waterLevel - 0.005 &&
      Math.abs(p.z) < TANK.halfD + 0.01
    );
  }

  public update(dt: number, elapsed: number): CameraUpdateState {
    const clampedDt = Math.min(dt, 0.05);

    if (this.mode === 'director') {
      this.directorTimer -= clampedDt;
      if (this.directorTimer <= 0) {
        this.advanceDirectorShot();
      }
      // Gentle slow cinematic drift during each director take
      this.targetYaw += clampedDt * 0.042;
    }

    // Track live organism position if locked onto a swimming fish or swaying anemone
    if (this.activeFocus) {
      this.activeFocus.getWorldPosition(this.tmpVec);
      this.targetPivot.copy(this.tmpVec);
    }

    const damp = 1.0 - Math.exp(-clampedDt * (this.mode === 'director' ? 2.4 : 7.5));
    this.yaw = THREE.MathUtils.lerp(this.yaw, this.targetYaw, damp);
    this.pitch = THREE.MathUtils.lerp(this.pitch, this.targetPitch, damp);
    this.distance = THREE.MathUtils.lerp(this.distance, this.targetDistance, damp);
    this.pivot.lerp(this.targetPivot, damp);
    this.currentFov = THREE.MathUtils.lerp(this.currentFov, this.targetFov, damp);

    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    const cosP = Math.cos(this.pitch);
    const camX = this.pivot.x + Math.sin(this.yaw) * cosP * this.distance;
    const camY = this.pivot.y + Math.sin(this.pitch) * this.distance;
    const camZ = this.pivot.z + Math.cos(this.yaw) * cosP * this.distance;

    this.camera.position.set(camX, camY, camZ);

    // Prevent camera from going below the aquarium cabinet floor
    if (this.camera.position.y < TANK.bottomY + 0.04) {
      this.camera.position.y = TANK.bottomY + 0.04;
    }

    const submerged = this.isPointInsideTank(this.camera.position);

    if (submerged) {
      // Keep submerged camera lens safely inside inner glass margin & out of porous live rock
      this.camera.position.x = THREE.MathUtils.clamp(this.camera.position.x, -TANK.halfW + 0.06, TANK.halfW - 0.06);
      this.camera.position.z = THREE.MathUtils.clamp(this.camera.position.z, -TANK.halfD + 0.06, TANK.halfD - 0.06);
      this.camera.position.y = THREE.MathUtils.clamp(this.camera.position.y, TANK.sandMeanY + 0.06, TANK.waterLevel - 0.035);

      const sdf = evalReefRockSDF(this.camera.position.x, this.camera.position.y, this.camera.position.z);
      if (sdf < 0.075) {
        evalReefSDFGradient(this.camera.position.x, this.camera.position.y, this.camera.position.z, this.sdfGrad);
        this.camera.position.addScaledVector(this.sdfGrad, 0.075 - sdf);
      }

      // Subtle underwater diver-camera micro-buoyancy breathing
      this.camera.position.y += Math.sin(elapsed * 0.95) * 0.0028;
    } else {
      // Smoothly avoid hovering inside the 2.2cm glass pane thickness zone
      const nearWallZ = Math.abs(Math.abs(this.camera.position.z) - TANK.halfD);
      if (nearWallZ < 0.045 && Math.abs(this.camera.position.x) < TANK.halfW + 0.05 && this.camera.position.y < TANK.rimY) {
        const signZ = Math.sign(this.camera.position.z) || 1;
        this.camera.position.z = signZ * (TANK.halfD + 0.048);
      }
    }

    this.camera.lookAt(this.pivot);

    const wantsMacroDof = this.activeFocus !== null || this.distance < 0.48;
    this.macroBlend = THREE.MathUtils.lerp(this.macroBlend, wantsMacroDof ? 1.0 : 0.0, damp);

    let activeLabel = 'Orbita';
    if (this.mode === 'director') {
      activeLabel = this.activeFocus
        ? `Auto · ${this.activeFocus.label.split('·')[0].trim()}`
        : 'Auto-Reżyser';
    } else if (this.mode === 'macro' && this.activeFocus) {
      activeLabel = `Makro · ${this.activeFocus.label.split('·')[0].trim()}`;
    } else if (submerged) {
      activeLabel = 'Wnętrze rafy';
    }

    return {
      mode: this.mode,
      isSubmerged: submerged,
      macroBlurFactor: this.macroBlend,
      activeLabel,
    };
  }
}
