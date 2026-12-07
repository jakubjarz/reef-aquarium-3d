import * as THREE from 'three';
import { TANK, type ReefSharedUniforms } from '../types';

export interface TankOpticsHandles {
  group: THREE.Group;
  glassPanels: THREE.Mesh[];
  waterSurface: THREE.Mesh;
  ledPucksMaterial: THREE.MeshBasicMaterial;
  setSubmergedState: (submerged: boolean) => void;
}

/**
 * Builds the physical Rimless OptiWhite Aquarium Tank:
 * - Native-Retina clear Fresnel OptiWhite Glass Shader (zero blurry offscreen transmission pass!)
 * - Luminous emerald-tinted 12mm polished glass edges & clear silicone corner seams
 * - Dynamic multi-octave water surface with per-pixel normals, Snell's Window & TIR from below
 * - Inner side/back water-boundary TIR & capillary waterline meniscus
 * - Subtle volumetric crepuscular LED shimmer rays
 * - Sleek suspended anodized-aluminum Reef LED light fixture
 */
export function buildTankOptics(shared: ReefSharedUniforms): TankOpticsHandles {
  const group = new THREE.Group();
  group.name = 'TankOpticsGroup';

  const W = TANK.width;
  const H = TANK.height;
  const D = TANK.depth;
  const t = TANK.glassThickness;

  // 1. Custom Physical Fresnel OptiWhite Glass Shader
  // Preserves 100% native Retina sharpness of the reef inside while rendering authentic
  // Schlick IOR=1.52 studio reflections and low-iron glass edge tint at grazing angles.
  const glassMat = new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vGlassUv;
      void main() {
        vGlassUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vGlassUv;
      uniform float uWhiteLevel;
      uniform float uActinicLevel;
      uniform vec3 uLightColor;

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);

        // Schlick Fresnel for OptiWhite glass (IOR = 1.52 => F0 = 0.0426)
        float f0 = 0.0426;
        float fresnel = f0 + (1.0 - f0) * pow(1.0 - ndotv, 5.0);

        // Reflected ray for subtle dark-room studio window & overhead LED specular sheen
        vec3 R = reflect(-V, N);
        float overheadGlow = pow(max(R.y, 0.0), 6.0) * (0.28 + 0.45 * uWhiteLevel + 0.35 * uActinicLevel);
        float roomSoftbox = exp(-pow((R.x - 0.35) / 0.42, 2.0)) * exp(-pow((R.y - 0.18) / 0.28, 2.0)) * max(R.z, 0.0);

        // Subtle emerald-aqua low-iron OptiWhite tint concentrated right near panel borders
        vec2 borderDist = min(vGlassUv, 1.0 - vGlassUv);
        float edgeGlow = smoothstep(0.035, 0.0, min(borderDist.x, borderDist.y));

        vec3 reflCol = uLightColor * overheadGlow + vec3(0.75, 0.88, 0.98) * roomSoftbox * 0.26;
        vec3 optiEdgeCol = vec3(0.52, 0.92, 0.94) * (0.35 + 0.55 * (uWhiteLevel + uActinicLevel));

        vec3 col = reflCol + optiEdgeCol * edgeGlow * 0.45;
        float alpha = clamp(fresnel * 0.62 + roomSoftbox * 0.06 + edgeGlow * 0.26, 0.02, 0.58);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });

  // Polished 12mm chamfered emerald-tinted OptiWhite glass rims & vertical corner edges
  const polishedEdgeMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0x88eef2),
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
  });

  const glassPanels: THREE.Mesh[] = [];
  const edgeMeshes: THREE.Mesh[] = [];

  const addGlassFace = (w: number, h: number, pos: THREE.Vector3, rotY: number, name: string) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), glassMat);
    mesh.position.copy(pos);
    mesh.rotation.y = rotY;
    mesh.name = name;
    mesh.renderOrder = 12;
    group.add(mesh);
    glassPanels.push(mesh);
  };

  // Exterior front, back, left, right OptiWhite glass faces
  addGlassFace(W + t * 2, H, new THREE.Vector3(0, 0, TANK.halfD + t), 0, 'GlassFront');
  addGlassFace(W + t * 2, H, new THREE.Vector3(0, 0, -TANK.halfD - t), Math.PI, 'GlassBack');
  addGlassFace(D + t * 2, H, new THREE.Vector3(-TANK.halfW - t, 0, 0), -Math.PI * 0.5, 'GlassLeft');
  addGlassFace(D + t * 2, H, new THREE.Vector3(TANK.halfW + t, 0, 0), Math.PI * 0.5, 'GlassRight');

  const addPolishedStrip = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), polishedEdgeMat);
    m.position.set(x, y, z);
    m.renderOrder = 13;
    group.add(m);
    edgeMeshes.push(m);
  };

  // 4 Top rim polished glass bevels + 4 vertical corner thickness bevels
  addPolishedStrip(W + t * 2, 0.006, t, 0, TANK.rimY, TANK.halfD + t * 0.5);
  addPolishedStrip(W + t * 2, 0.006, t, 0, TANK.rimY, -TANK.halfD - t * 0.5);
  addPolishedStrip(t, 0.006, D, -TANK.halfW - t * 0.5, TANK.rimY, 0);
  addPolishedStrip(t, 0.006, D, TANK.halfW + t * 0.5, TANK.rimY, 0);

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addPolishedStrip(t, H, t, sx * (TANK.halfW + t * 0.5), 0, sz * (TANK.halfD + t * 0.5));
    }
  }

  // Dark matte leveling mat & minimalist cabinet stand plinth fading seamlessly into OLED black
  const standMat = new THREE.MeshStandardMaterial({
    color: 0x070a0f,
    roughness: 0.88,
    metalness: 0.08,
  });
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(W + t * 2 + 0.008, 0.24, D + t * 2 + 0.008), standMat);
  plinth.position.set(0, TANK.bottomY - 0.122, 0);
  plinth.receiveShadow = true;
  group.add(plinth);

  // 2. Inner Water-Glass Interface (Total Internal Reflection at grazing angles + Capillary Meniscus)
  const innerWallMat = new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      uniform float uFlowPhase;
      uniform float uFlowStrength;
      uniform float uWhiteLevel;
      uniform float uActinicLevel;
      uniform float uCameraSubmerged;
      uniform vec3 uWaterScatterColor;
      uniform vec3 uTankMax;

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotv = dot(N, V);
        if (ndotv <= 0.0) discard;

        float waveLine = uTankMax.y + (
          sin(vWorldPos.x * 5.2 + uFlowPhase * 2.4) * 0.008 +
          cos(vWorldPos.z * 6.4 - uFlowPhase * 1.9) * 0.006
        ) * uFlowStrength;
        if (vWorldPos.y > waveLine + 0.012) discard;

        // Vertical marine water column depth gradient: glowing tropical cerulean near LED surface -> deep sapphire-navy at bottom
        float vertGrad = clamp((vWorldPos.y + 0.53) / 1.0, 0.0, 1.0);
        float lightPower = uWhiteLevel * 0.92 + uActinicLevel * 0.68 + 0.06;

        // Subtle shimmering LED light curtains & water caustics in the deep background water column
        float shimmer1 = sin(vWorldPos.x * 8.5 + uFlowPhase * 1.7 + vWorldPos.y * 2.5) * 0.5 + 0.5;
        float shimmer2 = cos(vWorldPos.x * 14.0 - uFlowPhase * 2.1 - vWorldPos.y * 3.2) * 0.5 + 0.5;
        float curtain = pow(shimmer1 * shimmer2, 1.8) * pow(vertGrad, 1.4);

        vec3 deepNavy = vec3(0.012, 0.055, 0.125) * (0.4 + lightPower) + vec3(0.01, 0.03, 0.18) * uActinicLevel;
        vec3 topCerulean = vec3(0.045, 0.26, 0.46) * uWhiteLevel + vec3(0.035, 0.14, 0.58) * uActinicLevel + uWaterScatterColor * 0.55;
        vec3 pelagicBackdrop = mix(deepNavy, topCerulean, pow(vertGrad, 1.15));
        pelagicBackdrop += vec3(0.08, 0.34, 0.56) * curtain * lightPower * 0.55;

        float isBackWall = step(0.5, N.z);
        float isFrontWall = step(0.5, -N.z);
        float grazing = 1.0 - ndotv;
        float tirFactor = smoothstep(0.18, 0.74, grazing);
        // Side walls (left/right) enclose 2.4m of illuminated water volume even before full TIR critical angle
        float sideVolume = (1.0 - isBackWall) * (1.0 - isFrontWall) * mix(0.46, 0.88, tirFactor);

        float meniscus = exp(-pow((vWorldPos.y - waveLine) / 0.007, 2.0));
        vec3 meniscusCol = vec3(0.58, 0.88, 1.0) * meniscus * (0.42 + 0.48 * uWhiteLevel);

        float wallPresence = max(isBackWall, max(sideVolume, tirFactor * 0.85));
        vec3 wallCol = pelagicBackdrop * wallPresence + meniscusCol;
        float baseAlpha = mix(max(sideVolume, tirFactor * 0.55), 0.96, max(isBackWall, uCameraSubmerged * 0.88));
        float alpha = clamp(baseAlpha + meniscus * 0.65, 0.0, 0.97);
        gl_FragColor = vec4(wallCol, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });

  const waterH = TANK.waterLevel - TANK.bottomY + 0.02;
  const waterCenterY = (TANK.waterLevel + TANK.bottomY) * 0.5 + 0.01;

  const makeInnerWall = (w: number, h: number, pos: THREE.Vector3, rotY: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h, 1, 1), innerWallMat);
    m.position.copy(pos);
    m.rotation.y = rotY;
    m.renderOrder = 9;
    group.add(m);
  };
  makeInnerWall(W - 0.004, waterH, new THREE.Vector3(0, waterCenterY, -TANK.halfD + 0.002), 0);
  makeInnerWall(D - 0.004, waterH, new THREE.Vector3(-TANK.halfW + 0.002, waterCenterY, 0), Math.PI * 0.5);
  makeInnerWall(D - 0.004, waterH, new THREE.Vector3(TANK.halfW - 0.002, waterCenterY, 0), -Math.PI * 0.5);
  makeInnerWall(W - 0.004, waterH, new THREE.Vector3(0, waterCenterY, TANK.halfD - 0.002), Math.PI);

  // 3. Dynamic Water Surface with Per-Pixel Capillary Normals & Snell's Window
  const surfaceGeo = new THREE.PlaneGeometry(W - 0.006, D - 0.006, 84, 42);
  surfaceGeo.rotateX(-Math.PI * 0.5);

  const waterSurfaceMat = new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
    },
    vertexShader: /* glsl */ `
      uniform float uFlowPhase;
      uniform float uFlowStrength;
      varying vec3 vWorldPos;

      void main() {
        vec3 pos = position;
        float h = (
          sin(pos.x * 4.4 + uFlowPhase * 2.35 + pos.z * 0.8) * 0.010 +
          cos(pos.z * 5.8 - uFlowPhase * 1.95 + pos.x * 1.3) * 0.007
        ) * uFlowStrength;
        pos.y += h;
        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vWorldPos;
      uniform float uFlowPhase;
      uniform float uFlowStrength;
      uniform float uWhiteLevel;
      uniform float uActinicLevel;
      uniform vec3 uLightDir;
      uniform vec3 uLightColor;
      uniform vec3 uWaterScatterColor;

      vec3 evalCapillaryNormal(vec2 p) {
        float ph = uFlowPhase;
        float dx = (
          4.4 * cos(p.x * 4.4 + ph * 2.35 + p.y * 0.8) * 0.010 -
          1.3 * sin(p.y * 5.8 - ph * 1.95 + p.x * 1.3) * 0.007 +
          11.0 * cos((p.x + p.y) * 11.0 + ph * 3.4) * 0.0028 -
          18.0 * sin(p.x * 18.0 - p.y * 14.0 - ph * 4.3) * 0.0012
        ) * uFlowStrength;

        float dz = (
          0.8 * cos(p.x * 4.4 + ph * 2.35 + p.y * 0.8) * 0.010 -
          5.8 * sin(p.y * 5.8 - ph * 1.95 + p.x * 1.3) * 0.007 +
          11.0 * cos((p.x + p.y) * 11.0 + ph * 3.4) * 0.0028 +
          14.0 * sin(p.x * 18.0 - p.y * 14.0 - ph * 4.3) * 0.0012
        ) * uFlowStrength;

        return normalize(vec3(-dx, 1.0, -dz));
      }

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 N = evalCapillaryNormal(vWorldPos.xz);

        if (gl_FrontFacing) {
          float fresnel = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
          vec3 H = normalize(uLightDir + V);
          float spec = pow(max(dot(N, H), 0.0), 130.0) * 2.6 + pow(max(dot(N, H), 0.0), 26.0) * 0.32;

          vec3 baseTint = mix(vec3(0.03, 0.18, 0.32), vec3(0.08, 0.42, 0.68), uWhiteLevel * 0.7 + 0.2);
          baseTint += vec3(0.04, 0.12, 0.52) * uActinicLevel;
          vec3 specCol = uLightColor * spec * (uWhiteLevel + uActinicLevel * 0.75 + 0.06);

          vec3 col = mix(baseTint, vec3(0.55, 0.82, 1.0), fresnel * 0.65) + specCol;
          float alpha = clamp(0.24 + fresnel * 0.58 + spec * 0.25, 0.20, 0.90);
          gl_FragColor = vec4(col, alpha);
        } else {
          // Underside of water surface from INSIDE: Snell's Window & Liquid Mirror TIR
          vec3 Ndown = -N;
          float cosTheta = clamp(dot(Ndown, V), 0.0, 1.0);
          float snellWindow = smoothstep(0.56, 0.73, cosTheta);

          vec2 lampDist1 = vWorldPos.xz - vec2(-0.48, 0.0);
          vec2 lampDist2 = vWorldPos.xz - vec2(0.48, 0.0);
          float lampGlow = exp(-dot(lampDist1, lampDist1) * 3.0) + exp(-dot(lampDist2, lampDist2) * 3.0);
          vec3 windowSky = vec3(0.04, 0.09, 0.18) + uLightColor * lampGlow * (1.7 * uWhiteLevel + 1.2 * uActinicLevel + 0.12);

          float ripple = dot(N.xz, vec2(0.7, 0.7)) * 0.5 + 0.5;
          vec3 tirMirror = mix(
            uWaterScatterColor * 1.15,
            vec3(0.18, 0.68, 0.95) * uWhiteLevel + vec3(0.12, 0.34, 1.1) * uActinicLevel,
            0.35 + 0.45 * ripple
          );

          float snellRim = exp(-pow((cosTheta - 0.65) / 0.045, 2.0));
          vec3 rimPrism = vec3(0.18, 0.72, 1.0) * snellRim * (uWhiteLevel + uActinicLevel) * 0.52;

          vec3 col = mix(tirMirror, windowSky, snellWindow) + rimPrism;
          float alpha = mix(0.84, 0.36, snellWindow);
          gl_FragColor = vec4(col, alpha);
        }
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const waterSurface = new THREE.Mesh(surfaceGeo, waterSurfaceMat);
  waterSurface.position.set(0, TANK.waterLevel, 0);
  waterSurface.renderOrder = 10;
  waterSurface.name = 'WaterSurface';
  group.add(waterSurface);

  // 4. Subtle Volumetric Crepuscular LED Shimmer Shafts (God Rays)
  const rayMat = new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      uniform float uFlowPhase;
      uniform float uCausticsStrength;
      uniform float uTurbidity;
      uniform float uWhiteLevel;
      uniform float uActinicLevel;
      uniform vec3 uLightColor;

      void main() {
        float edgeX = sin(vUv.x * 3.14159265);
        float topBottom = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.12, vUv.y);

        float s1 = sin(vUv.x * 26.0 + uFlowPhase * 1.4 + vUv.y * 3.2) * 0.5 + 0.5;
        float s2 = sin(vUv.x * 43.0 - uFlowPhase * 1.9 - vUv.y * 4.5) * 0.5 + 0.5;
        float shafts = pow(s1 * s2, 2.2);

        float camDist = length(cameraPosition - vWorldPos);
        float nearFade = smoothstep(0.22, 0.68, camDist);

        float power = (uWhiteLevel * 0.85 + uActinicLevel * 0.55)
          * (0.35 + uTurbidity * 0.95)
          * uCausticsStrength;

        float alpha = shafts * edgeX * edgeX * topBottom * nearFade * power * 0.08;
        gl_FragColor = vec4(uLightColor * 1.15, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });

  for (let i = 0; i < 2; i++) {
    const rayPlane = new THREE.Mesh(new THREE.PlaneGeometry(2.05, 0.94, 1, 1), rayMat);
    rayPlane.position.set((i - 0.5) * 0.14, -0.02, (i - 0.5) * 0.28);
    rayPlane.rotation.y = (i - 0.5) * 0.16;
    rayPlane.rotation.z = -0.11;
    rayPlane.renderOrder = 8;
    group.add(rayPlane);
  }

  // 5. Minimalist Suspended Anodized-Black Reef LED Pendant
  const fixtureGroup = new THREE.Group();
  fixtureGroup.position.set(0, 0.77, 0);
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x0d1117,
    roughness: 0.35,
    metalness: 0.82,
  });
  const housing = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.026, 0.22), bodyMat);
  fixtureGroup.add(housing);

  const ledPucksMaterial = new THREE.MeshBasicMaterial({
    color: 0xdff6ff,
  });
  for (const px of [-0.54, -0.18, 0.18, 0.54]) {
    const puck = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.006, 20), ledPucksMaterial);
    puck.position.set(px, -0.014, 0);
    fixtureGroup.add(puck);
  }

  const wireMat = new THREE.MeshBasicMaterial({ color: 0x26303d });
  for (const wx of [-0.66, 0.66]) {
    const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.002, 1.4, 6), wireMat);
    wire.position.set(wx, 0.7, 0);
    fixtureGroup.add(wire);
  }
  group.add(fixtureGroup);

  const setSubmergedState = (submerged: boolean) => {
    for (const p of glassPanels) p.visible = !submerged;
    for (const e of edgeMeshes) e.visible = !submerged;
  };

  return {
    group,
    glassPanels,
    waterSurface,
    ledPucksMaterial,
    setSubmergedState,
  };
}
