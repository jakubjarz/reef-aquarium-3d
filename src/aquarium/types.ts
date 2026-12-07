import * as THREE from 'three';

export const TANK = {
  width: 2.40,
  height: 1.06,
  depth: 1.16,
  halfW: 1.20,
  halfH: 0.53,
  halfD: 0.58,
  glassThickness: 0.022,
  bottomY: -0.53,
  sandMeanY: -0.44,
  waterLevel: 0.46,
  rimY: 0.53,
} as const;

export type LightingPresetId = 'daylight' | 'sunset' | 'actinic' | 'moonlight' | 'custom';

export type CameraModeId = 'orbit' | 'submerged' | 'macro' | 'director';

export type QualityProfileId = 'retina' | 'ultra' | 'eco';

export interface AquariumSettings {
  preset: LightingPresetId;
  timeOfDay: number;       // 0..24 hours
  syncSystemClock: boolean;
  whiteChannel: number;    // 0..1 Daylight 14000K LED intensity
  actinicChannel: number;  // 0..1 Royal Blue 450nm + UV fluorescence excitation
  causticsStrength: number;// 0..1.4
  flowStrength: number;    // 0.1..1.5 Wavemaker surge speed & amplitude
  turbidity: number;       // 0.05..1.0 Mie scattering & plankton density
  cameraMode: CameraModeId;
  macroDof: number;        // 0..1 Bokeh intensity in macro mode
  quality: QualityProfileId;
  wakeLockEnabled: boolean;
}

export interface ReefSharedUniforms {
  [uniform: string]: THREE.IUniform;
  uTime: THREE.IUniform<number>;
  uFlowPhase: THREE.IUniform<number>;
  uFlowStrength: THREE.IUniform<number>;
  uCausticsStrength: THREE.IUniform<number>;
  uTurbidity: THREE.IUniform<number>;
  uWhiteLevel: THREE.IUniform<number>;
  uActinicLevel: THREE.IUniform<number>;
  uLightDir: THREE.IUniform<THREE.Vector3>;
  uLightColor: THREE.IUniform<THREE.Color>;
  uWaterScatterColor: THREE.IUniform<THREE.Color>;
  uAbsorptionSigma: THREE.IUniform<THREE.Vector3>;
  uTankMin: THREE.IUniform<THREE.Vector3>;
  uTankMax: THREE.IUniform<THREE.Vector3>;
  uCameraSubmerged: THREE.IUniform<number>;
  uNightContraction: THREE.IUniform<number>;
}

export interface FocusTarget {
  id: string;
  label: string;
  getWorldPosition: (out: THREE.Vector3) => THREE.Vector3;
  preferredDistance: number;
  verticalOffset?: number;
}
