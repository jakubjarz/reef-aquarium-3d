import * as THREE from 'three';
import {
  TANK,
  type AquariumSettings,
  type LightingPresetId,
  type ReefSharedUniforms,
} from '../types';

export interface SpectrumReadout {
  kelvinLabel: string;
  dotColorHex: string;
}

export class EnvironmentController {
  public readonly sunLight: THREE.DirectionalLight;
  public readonly actinicLight: THREE.DirectionalLight;
  public readonly bounceLight: THREE.HemisphereLight;
  private readonly shared: ReefSharedUniforms;
  private readonly ledPuckMat: THREE.MeshBasicMaterial;
  private flowPhase = 0;

  constructor(
    scene: THREE.Scene,
    shared: ReefSharedUniforms,
    ledPuckMat: THREE.MeshBasicMaterial
  ) {
    this.shared = shared;
    this.ledPuckMat = ledPuckMat;
    // Primary overhead Reef LED directional light casting soft overhang & coral shadows
    this.sunLight = new THREE.DirectionalLight(0xe4f5ff, 3.2);
    this.sunLight.position.set(0.42, 2.35, 0.52);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 0.5;
    this.sunLight.shadow.camera.far = 4.5;
    this.sunLight.shadow.camera.left = -TANK.halfW - 0.15;
    this.sunLight.shadow.camera.right = TANK.halfW + 0.15;
    this.sunLight.shadow.camera.top = TANK.halfD + 0.25;
    this.sunLight.shadow.camera.bottom = -TANK.halfD - 0.25;
    this.sunLight.shadow.bias = -0.0006;
    this.sunLight.shadow.normalBias = 0.018;
    scene.add(this.sunLight);

    // Secondary angled Royal-Blue 450nm Actinic fill light
    this.actinicLight = new THREE.DirectionalLight(0x1f5cff, 1.35);
    this.actinicLight.position.set(-0.65, 1.95, 0.45);
    scene.add(this.actinicLight);

    // Aragonite white-sand upward bounce + royal-blue top fill
    this.bounceLight = new THREE.HemisphereLight(0x5ec4ff, 0x3b6e8c, 0.85);
    scene.add(this.bounceLight);
  }

  public applyPresetValues(preset: LightingPresetId, settings: AquariumSettings): void {
    settings.preset = preset;
    if (preset === 'daylight') {
      settings.timeOfDay = 13.5;
      settings.whiteChannel = 0.90;
      settings.actinicChannel = 0.42;
    } else if (preset === 'sunset') {
      settings.timeOfDay = 18.75;
      settings.whiteChannel = 0.34;
      settings.actinicChannel = 0.78;
    } else if (preset === 'actinic') {
      settings.timeOfDay = 20.5;
      settings.whiteChannel = 0.07;
      settings.actinicChannel = 1.0;
    } else if (preset === 'moonlight') {
      settings.timeOfDay = 23.2;
      settings.whiteChannel = 0.015;
      settings.actinicChannel = 0.24;
    }
  }

  public applyTimeOfDayCurve(hour: number, settings: AquariumSettings): void {
    settings.timeOfDay = ((hour % 24) + 24) % 24;
    // Realistic Reef LED Schedule (e.g. Radion AB+ photoperiod):
    // 07:30-09:30 Actinic ramp up -> 10:00-17:00 14000K Peak -> 17:30-21:30 Royal Blue Actinic -> 22:00-07:00 Moonlight
    const h = settings.timeOfDay;
    let white = 0.015;
    let actinic = 0.20;

    if (h >= 7.5 && h < 10.5) {
      const t = (h - 7.5) / 3.0;
      white = 0.02 + 0.88 * Math.pow(t, 1.5);
      actinic = 0.22 + 0.65 * Math.sin(t * Math.PI * 0.65);
    } else if (h >= 10.5 && h < 16.5) {
      white = 0.90;
      actinic = 0.44;
    } else if (h >= 16.5 && h < 19.5) {
      const t = (h - 16.5) / 3.0;
      white = 0.90 * (1.0 - Math.pow(t, 1.15)) + 0.08 * t;
      actinic = 0.44 + 0.54 * Math.sin(t * Math.PI * 0.55);
    } else if (h >= 19.5 && h < 22.2) {
      const t = (h - 19.5) / 2.7;
      white = 0.08 * (1.0 - t) + 0.015;
      actinic = 0.98 * (1.0 - Math.pow(t, 1.6)) + 0.22 * Math.pow(t, 1.6);
    } else {
      white = 0.015;
      actinic = 0.20;
    }

    settings.whiteChannel = Number(white.toFixed(2));
    settings.actinicChannel = Number(actinic.toFixed(2));
  }

  public update(dt: number, elapsed: number, settings: AquariumSettings, isSubmerged: boolean): SpectrumReadout {
    if (settings.syncSystemClock) {
      const now = new Date();
      const liveHour = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
      this.applyTimeOfDayCurve(liveHour, settings);
    }

    this.flowPhase += dt * (0.55 + settings.flowStrength * 0.95);

    const w = settings.whiteChannel;
    const a = settings.actinicChannel;

    // Subtle sunset warm tint when time is around dawn (7..9) or dusk (17.5..19.5)
    const h = settings.timeOfDay;
    const goldenWindow =
      Math.exp(-Math.pow((h - 18.5) / 1.1, 2)) + Math.exp(-Math.pow((h - 8.3) / 0.9, 2));

    const daylightCol = new THREE.Color(0xeaf7ff).lerp(new THREE.Color(0xffb98a), goldenWindow * 0.52);
    const royalBlueCol = new THREE.Color(0x1b56ff);

    const mixedLightCol = daylightCol
      .clone()
      .multiplyScalar(w * 1.05 + 0.03)
      .add(royalBlueCol.clone().multiplyScalar(a * 0.82));
    const maxCh = Math.max(mixedLightCol.r, mixedLightCol.g, mixedLightCol.b, 0.08);
    const normalizedCol = mixedLightCol.clone().multiplyScalar(1.0 / maxCh);

    // Move LED sun angle subtly across the day for dynamic reef shadow progression
    const dayAngle = ((h - 13.5) / 12.0) * 0.52;
    this.sunLight.position.set(Math.sin(dayAngle) * 0.95, 2.35, 0.44 + Math.cos(dayAngle) * 0.14);
    this.sunLight.color.copy(normalizedCol);
    this.sunLight.intensity = 0.22 + w * 3.15 + a * 0.92;

    this.actinicLight.intensity = 0.12 + a * 2.05;
    this.bounceLight.intensity = 0.18 + w * 0.72 + a * 0.48;
    this.bounceLight.color.copy(normalizedCol);
    this.bounceLight.groundColor.setRGB(
      0.10 + w * 0.26,
      0.22 + w * 0.34 + a * 0.16,
      0.35 + w * 0.36 + a * 0.38
    );

    // Update overhead LED puck visual color
    this.ledPuckMat.color.setRGB(
      Math.min(1, 0.15 + w * 0.95),
      Math.min(1, 0.25 + w * 0.92 + a * 0.35),
      Math.min(1, 0.45 + w * 0.85 + a * 0.85)
    );

    // Water volumetric scatter color shifts from deep sapphire-cobalt in actinic to crisp tropical cyan in daylight
    const scatterCol = new THREE.Color().setRGB(
      0.012 + w * 0.048 + goldenWindow * w * 0.04,
      0.055 + w * 0.235 + a * 0.085,
      0.145 + w * 0.340 + a * 0.320
    );

    // Night polyp contraction when total PAR is very low
    const totalPar = w + a * 0.65;
    const nightContract = THREE.MathUtils.clamp(1.0 - totalPar / 0.32, 0.0, 0.55);

    this.shared.uTime.value = elapsed;
    this.shared.uFlowPhase.value = this.flowPhase;
    this.shared.uFlowStrength.value = settings.flowStrength;
    this.shared.uCausticsStrength.value = settings.causticsStrength;
    this.shared.uTurbidity.value = settings.turbidity;
    this.shared.uWhiteLevel.value = w;
    this.shared.uActinicLevel.value = a;
    this.shared.uLightDir.value.copy(this.sunLight.position).normalize();
    this.shared.uLightColor.value.copy(normalizedCol);
    this.shared.uWaterScatterColor.value.copy(scatterCol);
    this.shared.uCameraSubmerged.value = isSubmerged ? 1.0 : 0.0;
    this.shared.uNightContraction.value = nightContract;

    // Human-readable optical spectrum readout for HUD
    const ratioBlue = a / Math.max(w + a, 0.01);
    const approxKelvin = Math.round(10000 + ratioBlue * 12000);
    let modeName = 'Pełnia dnia';
    let dotHex = '#38bdf8';
    if (w < 0.05 && a < 0.35) {
      modeName = 'Noc księżycowa';
      dotHex = '#3b82f6';
    } else if (w < 0.16 && a >= 0.6) {
      modeName = 'Aktynika 450 nm';
      dotHex = '#00e5ff';
    } else if (goldenWindow > 0.45 && w < 0.6) {
      modeName = 'Zachód rafowy';
      dotHex = '#f59e0b';
    }

    return {
      kelvinLabel: `${approxKelvin.toLocaleString('pl-PL')} K · ${modeName}`,
      dotColorHex: dotHex,
    };
  }
}
