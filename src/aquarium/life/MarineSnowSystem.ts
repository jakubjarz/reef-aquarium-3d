import * as THREE from 'three';
import { TANK, type ReefSharedUniforms } from '../types';

/**
 * GPU-driven suspended organic Marine Snow (plankton / reef detritus) and fine oxygen micro-bubbles.
 * Zero CPU particle loop per frame — animated entirely on Apple GPU in Vertex GLSL!
 */
export function buildMarineSnowSystem(shared: ReefSharedUniforms): THREE.Points {
  const planktonCount = 380;
  const bubbleCount = 85;
  const total = planktonCount + bubbleCount;

  const positions = new Float32Array(total * 3);
  const seeds = new Float32Array(total * 3); // x: phase, y: size, z: 0=plankton, 1=microbubble

  for (let i = 0; i < total; i++) {
    const isBubble = i >= planktonCount;
    positions[i * 3] = (Math.random() - 0.5) * (TANK.width - 0.12);
    positions[i * 3 + 1] = TANK.sandMeanY + 0.05 + Math.random() * (TANK.waterLevel - TANK.sandMeanY - 0.08);
    positions[i * 3 + 2] = (Math.random() - 0.5) * (TANK.depth - 0.12);

    seeds[i * 3] = Math.random() * 100.0;
    seeds[i * 3 + 1] = isBubble ? 0.65 + Math.random() * 0.75 : 0.45 + Math.random() * 1.15;
    seeds[i * 3 + 2] = isBubble ? 1.0 : 0.0;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
    },
    vertexShader: /* glsl */ `
      attribute vec3 aSeed;
      uniform float uTime;
      uniform float uFlowPhase;
      uniform float uFlowStrength;
      uniform float uTurbidity;
      uniform vec3 uTankMin;
      uniform vec3 uTankMax;
      varying float vIsBubble;
      varying float vAlpha;

      void main() {
        float phase = aSeed.x;
        float sizeMult = aSeed.y;
        vIsBubble = aSeed.z;

        vec3 p = position;
        vec3 span = (uTankMax - uTankMin) - vec3(0.10, 0.12, 0.10);
        vec3 boxMin = uTankMin + vec3(0.05, 0.10, 0.05);

        if (vIsBubble > 0.5) {
          // Fine skimmer/wavemaker micro-bubbles drifting upward in upper third of tank
          float rise = mod(p.y - boxMin.y + uTime * (0.08 + 0.07 * uFlowStrength) + phase, span.y);
          p.y = boxMin.y + rise;
          p.x += sin(uFlowPhase * 1.9 + phase) * 0.07 * uFlowStrength;
          p.z += cos(uFlowPhase * 1.6 + phase * 1.3) * 0.05 * uFlowStrength;
          // Concentrate micro-bubbles naturally in upper water column
          vAlpha = smoothstep(0.0, 0.55, p.y) * (0.28 + 0.35 * uFlowStrength);
        } else {
          // Suspended organic marine snow gently swirling in the wavemaker gyre
          p.x = boxMin.x + mod(p.x - boxMin.x + sin(uFlowPhase * 0.45 + phase) * 0.22 + uTime * 0.018 * uFlowStrength, span.x);
          p.y = boxMin.y + mod(p.y - boxMin.y + cos(uFlowPhase * 0.38 + phase * 1.4) * 0.08 - uTime * 0.005, span.y);
          p.z = boxMin.z + mod(p.z - boxMin.z + sin(uFlowPhase * 0.52 + phase * 0.8) * 0.14, span.z);
          vAlpha = (0.14 + 0.72 * uTurbidity);
        }

        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        float dist = max(-mvPos.z, 0.08);
        // Subtle macro bokeh expansion when particles drift very close to camera lens!
        float nearBokeh = 1.0 + smoothstep(0.35, 0.08, dist) * 2.2;
        gl_PointSize = clamp((5.5 * sizeMult * nearBokeh) / dist, 1.2, 22.0);
        vAlpha *= smoothstep(0.06, 0.18, dist) * smoothstep(4.2, 1.2, dist);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vIsBubble;
      varying float vAlpha;
      uniform float uWhiteLevel;
      uniform float uActinicLevel;
      uniform vec3 uLightColor;

      void main() {
        vec2 uv = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(uv, uv);
        if (r2 > 1.0) discard;

        float lightDrive = uWhiteLevel * 0.9 + uActinicLevel * 0.65 + 0.08;
        if (vIsBubble > 0.5) {
          // Crisp refractive micro-bubble ring + tiny top-left specular highlight
          float rim = smoothstep(0.35, 0.92, r2) * smoothstep(1.0, 0.82, r2);
          float spec = exp(-dot(uv - vec2(-0.32, -0.32), uv - vec2(-0.32, -0.32)) * 18.0);
          vec3 col = uLightColor * (0.75 + spec * 1.8) * lightDrive;
          gl_FragColor = vec4(col, (rim * 0.65 + spec * 0.85) * vAlpha);
        } else {
          // Soft out-of-focus organic plankton bokeh mote
          float soft = pow(1.0 - r2, 1.85);
          vec3 col = mix(vec3(0.45, 0.75, 0.92), uLightColor, 0.65) * lightDrive;
          gl_FragColor = vec4(col, soft * vAlpha * 0.55);
        }
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'MarineSnowAndMicroBubbles';
  points.renderOrder = 7;
  return points;
}
