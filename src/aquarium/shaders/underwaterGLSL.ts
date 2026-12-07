import * as THREE from 'three';
import { TANK, type ReefSharedUniforms } from '../types';

export function createReefSharedUniforms(): ReefSharedUniforms {
  return {
    uTime: { value: 0 },
    uFlowPhase: { value: 0 },
    uFlowStrength: { value: 0.65 },
    uCausticsStrength: { value: 0.78 },
    uTurbidity: { value: 0.28 },
    uWhiteLevel: { value: 0.88 },
    uActinicLevel: { value: 0.42 },
    uLightDir: { value: new THREE.Vector3(0.14, 0.97, 0.19).normalize() },
    uLightColor: { value: new THREE.Color(0xdff4ff) },
    uWaterScatterColor: { value: new THREE.Color(0x0b5280) },
    uAbsorptionSigma: { value: new THREE.Vector3(0.42, 0.15, 0.065) },
    uTankMin: { value: new THREE.Vector3(-TANK.halfW, TANK.bottomY, -TANK.halfD) },
    uTankMax: { value: new THREE.Vector3(TANK.halfW, TANK.waterLevel, TANK.halfD) },
    uCameraSubmerged: { value: 0 },
    uNightContraction: { value: 0 },
  };
}

export const REEF_OPTICS_GLSL = /* glsl */ `
uniform float uTime;
uniform float uFlowPhase;
uniform float uFlowStrength;
uniform float uCausticsStrength;
uniform float uTurbidity;
uniform float uWhiteLevel;
uniform float uActinicLevel;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uWaterScatterColor;
uniform vec3 uAbsorptionSigma;
uniform vec3 uTankMin;
uniform vec3 uTankMax;
uniform float uCameraSubmerged;
uniform float uNightContraction;

// Sharp Voronoi-wave cellular caustic network characteristic of point-source Reef LED lenses
float reefCausticLayer(vec2 uv, float phase) {
  vec2 p = uv;
  vec2 w1 = sin(p.yx * 2.15 + vec2(phase, -phase * 0.85)) * 0.52;
  p += w1;
  vec2 cell1 = abs(fract(p * 0.42 + vec2(phase * 0.08, -phase * 0.06)) - 0.5);
  float d1 = min(cell1.x + cell1.y * 0.65, cell1.y + cell1.x * 0.65);

  vec2 p2 = uv * 1.38 - w1 * 0.75;
  vec2 cell2 = abs(fract(p2 * 0.42 - vec2(phase * 0.07, phase * 0.09)) - 0.5);
  float d2 = min(cell2.x + cell2.y * 0.65, cell2.y + cell2.x * 0.65);

  float web1 = exp(-d1 * 9.5);
  float web2 = exp(-d2 * 9.5);
  float combined = pow(clamp((web1 + web2) * 0.78, 0.0, 1.6), 2.1) * 2.4;
  return combined;
}

vec3 evalReefCausticsRGB(vec3 worldPos, vec3 worldNormal) {
  float upFacing = smoothstep(-0.12, 0.58, dot(worldNormal, uLightDir));
  if (upFacing <= 0.002 || uCausticsStrength <= 0.002) return vec3(0.0);

  float depth = max(uTankMax.y - worldPos.y, 0.0);
  vec2 proj = (worldPos.xz - uLightDir.xz * (depth / max(uLightDir.y, 0.35))) * 3.6;
  float phase = uFlowPhase * 1.15;

  // Chromatic RGB dispersion split along refracted LED ray
  vec2 disp = vec2(0.045, 0.028) * (0.6 + depth);
  float cR = reefCausticLayer(proj + disp, phase);
  float cB = reefCausticLayer(proj - disp, phase * 1.015);
  float cG = (cR + cB) * 0.53;

  float clarity = mix(1.0, 0.45, uTurbidity);
  float depthFade = exp(-depth * 0.35);
  vec2 wallDist = min(worldPos.xz - uTankMin.xz, uTankMax.xz - worldPos.xz);
  float insideMask = smoothstep(-0.02, 0.06, min(wallDist.x, wallDist.y)) * step(worldPos.y, uTankMax.y + 0.02);

  float ledPower = (uWhiteLevel * 1.1 + uActinicLevel * 0.65) * uCausticsStrength * clarity;
  return vec3(cR, cG, cB) * (upFacing * depthFade * insideMask * ledPower);
}

float computeWaterRayDistance(vec3 camPos, vec3 fragPos) {
  vec3 dir = fragPos - camPos;
  float segLen = length(dir);
  if (segLen < 0.0001) return 0.0;
  vec3 rd = dir / segLen;
  vec3 safeRd = vec3(
    abs(rd.x) < 1e-5 ? 1e-5 : rd.x,
    abs(rd.y) < 1e-5 ? 1e-5 : rd.y,
    abs(rd.z) < 1e-5 ? 1e-5 : rd.z
  );
  vec3 invDir = 1.0 / safeRd;

  vec3 t0 = (uTankMin - camPos) * invDir;
  vec3 t1 = (uTankMax - camPos) * invDir;
  vec3 tSmaller = min(t0, t1);
  vec3 tBigger = max(t0, t1);

  float tEnter = max(max(tSmaller.x, tSmaller.y), max(tSmaller.z, 0.0));
  float tExit = min(min(tBigger.x, tBigger.y), min(tBigger.z, segLen));
  return max(tExit - tEnter, 0.0);
}

vec3 applyUnderwaterOptics(vec3 radiance, vec3 worldPos, vec3 camPos) {
  float dWater = computeWaterRayDistance(camPos, worldPos);
  if (dWater <= 0.0001) return radiance;

  vec3 sigma = uAbsorptionSigma * (0.72 + uTurbidity * 1.35) + vec3(uTurbidity * 0.20);
  vec3 transmittance = exp(-sigma * dWater);

  float depthFactor = clamp(1.0 - (uTankMax.y - worldPos.y) * 0.38, 0.38, 1.0);
  float scatterAmount = 1.0 - exp(-dWater * (0.12 + uTurbidity * 0.55));
  vec3 inScatter = uWaterScatterColor * (scatterAmount * depthFactor);

  return radiance * transmittance + inScatter;
}
`;

export interface UnderwaterMaterialOptions {
  sssStrength?: number;
  sssColor?: THREE.Color;
  fluorescenceStrength?: number;
  fluorescenceTint?: THREE.Color;
  causticsMultiplier?: number;
  customVertexHeader?: string;
  customVertexTransform?: string;
  customFragmentHeader?: string;
  customFragmentMap?: string;
  customNormalPerturb?: string;
  extraUniforms?: Record<string, THREE.IUniform>;
}

export function enhanceUnderwaterPBRMaterial<T extends THREE.MeshStandardMaterial>(
  material: T,
  shared: ReefSharedUniforms,
  opts: UnderwaterMaterialOptions = {}
): T {
  const sssStrength = opts.sssStrength ?? 0.0;
  const sssColor = opts.sssColor ?? new THREE.Color(0xff8c69);
  const fluorStrength = opts.fluorescenceStrength ?? 0.0;
  const fluorTint = opts.fluorescenceTint ?? new THREE.Color(0x3affc8);
  const causticsMult = opts.causticsMultiplier ?? 1.0;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    shader.uniforms.uSssStrength = { value: sssStrength };
    shader.uniforms.uSssColor = { value: sssColor };
    shader.uniforms.uFluorStrength = { value: fluorStrength };
    shader.uniforms.uFluorTint = { value: fluorTint };
    shader.uniforms.uCausticsMult = { value: causticsMult };

    if (opts.extraUniforms) {
      Object.assign(shader.uniforms, opts.extraUniforms);
    }

    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      /* glsl */ `
      #include <common>
      varying vec3 vReefWorldPos;
      varying vec3 vReefWorldNormal;
      uniform float uTime;
      uniform float uFlowPhase;
      uniform float uFlowStrength;
      uniform float uNightContraction;
      ${opts.customVertexHeader ?? ''}
      `
    );

    if (opts.customVertexTransform) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        ${opts.customVertexTransform}
        `
      );
    }

    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      /* glsl */ `
      #include <project_vertex>
      vec4 reefWP = vec4(transformed, 1.0);
      vec3 reefWN = objectNormal;
      #ifdef USE_INSTANCING
        reefWP = instanceMatrix * reefWP;
        reefWN = mat3(instanceMatrix) * reefWN;
      #endif
      reefWP = modelMatrix * reefWP;
      vReefWorldPos = reefWP.xyz;
      vReefWorldNormal = normalize(mat3(modelMatrix) * reefWN);
      `
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      /* glsl */ `
      #include <common>
      varying vec3 vReefWorldPos;
      varying vec3 vReefWorldNormal;
      uniform float uSssStrength;
      uniform vec3 uSssColor;
      uniform float uFluorStrength;
      uniform vec3 uFluorTint;
      uniform float uCausticsMult;
      float reefMicroHeight = 0.0;
      ${REEF_OPTICS_GLSL}
      ${opts.customFragmentHeader ?? ''}
      `
    );

    if (opts.customFragmentMap) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        ${opts.customFragmentMap}
        `
      );
    }

    if (opts.customNormalPerturb) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
        #include <normal_fragment_maps>
        ${opts.customNormalPerturb}
        `
      );
    }

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      /* glsl */ `
      vec3 reefN = normalize(vReefWorldNormal);
      vec3 reefV = normalize(cameraPosition - vReefWorldPos);

      // 1. High-Contrast Chromatic RGB Reef Caustics:
      // Slightly cool-shade the inter-caustic troughs so bright caustic webs dance vividly across white sand & rock!
      vec3 causticsRGB = evalReefCausticsRGB(vReefWorldPos, reefN) * uCausticsMult;
      float troughShade = mix(1.0, 0.70, clamp(uCausticsStrength * 0.7, 0.0, 0.55) * smoothstep(-0.1, 0.5, reefN.y));
      outgoingLight = outgoingLight * troughShade + diffuseColor.rgb * causticsRGB * uLightColor * 1.35;

      // 2. Balanced Analytical Opaque Subsurface Scattering (preserves rich jewel-tone saturation)
      if (uSssStrength > 0.001) {
        float wrapNdotL = clamp((dot(reefN, uLightDir) + 0.50) / 1.50, 0.0, 1.0);
        float backScatter = pow(clamp(dot(reefV, -uLightDir + reefN * 0.42), 0.0, 1.0), 3.4);
        float rimTrans = pow(1.0 - abs(dot(reefN, reefV)), 2.4);
        vec3 sssContrib = mix(diffuseColor.rgb, uSssColor, 0.55)
          * (wrapNdotL * 0.24 + backScatter * 0.58 + rimTrans * 0.22)
          * (uWhiteLevel * 0.65 + uActinicLevel * 0.55 + 0.06);
        outgoingLight += sssContrib * uSssStrength;
      }

      // 3. 450nm Royal Blue / UV Actinic GFP/RFP Fluorescence Excitation
      if (uFluorStrength > 0.001) {
        float actinicDrive = uActinicLevel * (1.35 - 0.55 * uWhiteLevel);
        vec3 fluorBase = totalEmissiveRadiance + diffuseColor.rgb * uFluorTint * 0.26;
        outgoingLight += fluorBase * (actinicDrive * uFluorStrength);
      }

      // 4. Continuous Ray-Box Beer-Lambert Spectral Water Absorption & Mie Scattering
      outgoingLight = applyUnderwaterOptics(outgoingLight, vReefWorldPos, cameraPosition);

      #include <opaque_fragment>
      `
    );
  };

  const cacheKey = `reef2_${sssStrength.toFixed(2)}_${fluorStrength.toFixed(2)}_${causticsMult.toFixed(2)}_${Boolean(
    opts.customVertexTransform
  )}_${Boolean(opts.customFragmentMap)}_${Boolean(opts.customNormalPerturb)}`;
  material.customProgramCacheKey = () => cacheKey;

  return material;
}
