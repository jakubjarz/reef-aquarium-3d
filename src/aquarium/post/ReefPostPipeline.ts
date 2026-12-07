import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

/**
 * iOS Safari / Apple A16 TBDR GPU Optimized HDR Post-Processing Pipeline:
 * 1. HalfFloatType (FP16) MSAA RenderTarget (zero dark-blue color banding on iPhone 15 OLED)
 * 2. Selective Mipmap UnrealBloomPass (450nm Actinic coral fluorescence & LED water glints)
 * 3. Single-Pass Final Optical Shader combining:
 *    - 12-tap Golden-Angle HDR Macro Bokeh Depth-of-Field
 *    - Subtle underwater peripheral optical dispersion & lens vignette
 *    - ACES Filmic Tone Mapping + Linear-to-sRGB + Interleaved Gradient Dithering
 */
export class ReefPostPipeline {
  public readonly composer: EffectComposer;
  public readonly bloomPass: UnrealBloomPass;
  public readonly finalPass: ShaderPass;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number,
    msaaSamples = 2
  ) {
    const dpr = renderer.getPixelRatio();
    const rtWidth = Math.max(1, Math.floor(width * dpr));
    const rtHeight = Math.max(1, Math.floor(height * dpr));

    const hdrRenderTarget = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
      type: THREE.HalfFloatType,
      samples: msaaSamples,
      depthBuffer: true,
      stencilBuffer: false,
    });

    this.composer = new EffectComposer(renderer, hdrRenderTarget);

    const renderPass = new RenderPass(scene, camera);
    this.composer.addPass(renderPass);

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(width * 0.5)), Math.max(1, Math.floor(height * 0.5))),
      0.32,
      0.58,
      0.86
    );
    this.composer.addPass(this.bloomPass);

    const finalOpticalShader = {
      uniforms: {
        tDiffuse: { value: null },
        uResolution: { value: new THREE.Vector2(rtWidth, rtHeight) },
        uMacroBokeh: { value: 0.0 },
        uSubmerged: { value: 0.0 },
        uExposure: { value: 1.08 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform vec2 uResolution;
        uniform float uMacroBokeh;
        uniform float uSubmerged;
        uniform float uExposure;
        varying vec2 vUv;

        // Narkowicz / Stephen Hill fit of ACES Filmic RRT+ODT in linear HDR space
        vec3 acesFilmic(vec3 x) {
          const float a = 2.51;
          const float b = 0.03;
          const float c = 2.43;
          const float d = 0.59;
          const float e = 0.14;
          return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
        }

        vec3 linearToSRGB(vec3 lin) {
          vec3 lo = lin * 12.92;
          vec3 hi = 1.055 * pow(max(lin, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
          return mix(lo, hi, step(vec3(0.0031308), lin));
        }

        void main() {
          vec2 centered = vUv - 0.5;
          float aspect = uResolution.x / max(uResolution.y, 1.0);
          vec2 aspectVec = vec2(centered.x * min(aspect, 1.35), centered.y);
          float radialDist = length(aspectVec);

          // Subtle peripheral chromatic dispersion when submerged inside water
          float caAmount = (0.0004 + uSubmerged * 0.0014) * smoothstep(0.15, 0.75, radialDist);
          vec2 caOffset = centered * caAmount;

          // Macro lens Depth-of-Field circle-of-confusion: central macro specimen stays tack-sharp,
          // outer periphery melts into creamy 12-tap Golden-Angle HDR bokeh!
          float coc = smoothstep(0.19, 0.72, radialDist) * uMacroBokeh;

          vec3 hdrColor;
          if (coc > 0.0005) {
            vec2 texel = 1.0 / uResolution;
            float maxRadiusPx = coc * min(uResolution.x, uResolution.y) * 0.018;
            vec3 acc = texture2D(tDiffuse, vUv).rgb * 1.25;
            float weightSum = 1.25;

            // 12-tap Vogel Golden-Angle spiral disk in linear HDR (highlights bloom into true bokeh discs!)
            for (int i = 0; i < 12; i++) {
              float fi = float(i) + 0.5;
              float r = sqrt(fi / 12.0) * maxRadiusPx;
              float theta = fi * 2.39996323;
              vec2 sampleUv = clamp(vUv + vec2(cos(theta), sin(theta)) * r * texel, 0.001, 0.999);
              vec3 s = texture2D(tDiffuse, sampleUv).rgb;
              // Slight HDR highlight bokeh boost
              float luma = dot(s, vec3(0.2126, 0.7152, 0.0722));
              float w = 1.0 + clamp(luma - 0.8, 0.0, 2.5) * 0.45;
              acc += s * w;
              weightSum += w;
            }
            hdrColor = acc / weightSum;
          } else {
            float r = texture2D(tDiffuse, clamp(vUv + caOffset, 0.001, 0.999)).r;
            float g = texture2D(tDiffuse, vUv).g;
            float b = texture2D(tDiffuse, clamp(vUv - caOffset, 0.001, 0.999)).b;
            hdrColor = vec3(r, g, b);
          }

          // Subtle optical lens vignette enhancing infinite OLED black frame
          float vignette = 1.0 - smoothstep(0.42, 0.96, radialDist) * (0.16 + uSubmerged * 0.12);
          hdrColor *= vignette * uExposure;

          vec3 mapped = acesFilmic(hdrColor);
          vec3 srgb = linearToSRGB(mapped);

          // Jimenez Interleaved Gradient Noise dithering (eliminates dark blue OLED banding completely)
          float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          srgb += (ign - 0.5) / 255.0;

          gl_FragColor = vec4(clamp(srgb, 0.0, 1.0), 1.0);
        }
      `,
    };

    this.finalPass = new ShaderPass(finalOpticalShader);
    this.finalPass.renderToScreen = true;
    this.composer.addPass(this.finalPass);
  }

  public setSize(width: number, height: number, dpr: number): void {
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(width, height);
    this.finalPass.uniforms.uResolution.value.set(Math.floor(width * dpr), Math.floor(height * dpr));
  }

  public updateUniforms(
    macroBlurFactor: number,
    macroDofSetting: number,
    isSubmerged: boolean,
    actinicLevel: number,
    whiteLevel: number
  ): void {
    this.finalPass.uniforms.uMacroBokeh.value = macroBlurFactor * macroDofSetting;
    this.finalPass.uniforms.uSubmerged.value = isSubmerged ? 1.0 : 0.0;
    // Boost selective bloom slightly during pure 450nm Actinic mode for magical coral GFP pop!
    const actinicDominance = actinicLevel * (1.0 - whiteLevel * 0.65);
    this.bloomPass.strength = 0.24 + actinicDominance * 0.34;
    this.bloomPass.threshold = 0.88 - actinicDominance * 0.22;
    this.finalPass.uniforms.uExposure.value = 1.06 + (1.0 - whiteLevel) * 0.14;
  }

  public render(): void {
    this.composer.render();
  }
}
