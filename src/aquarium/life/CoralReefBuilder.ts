import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { snapToRockSurface } from '../hardscape/ReefSDF';
import { enhanceUnderwaterPBRMaterial } from '../shaders/underwaterGLSL';
import type { FocusTarget, ReefSharedUniforms } from '../types';

export interface CoralReefHandles {
  group: THREE.Group;
  anemoneHomeWorld: THREE.Vector3;
  focusTargets: FocusTarget[];
  pickables: THREE.Object3D[];
}

function buildBubbleTipTentacleGeometry(): THREE.BufferGeometry {
  // Sculpted anemone/torch tentacle along +Y with natural organic outward S-curve & Entacmaea bulbous tip!
  const rings = 12;
  const segs = 8;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const profileRadius = (t: number) => {
    const baseTaper = 0.0165 * (1.0 - 0.48 * t);
    const bulb = 0.0105 * Math.exp(-Math.pow((t - 0.80) / 0.115, 2));
    const domeCap = t > 0.89 ? Math.sqrt(Math.max(1.0 - Math.pow((t - 0.89) / 0.11, 2), 0.03)) : 1.0;
    return (baseTaper + bulb) * domeCap;
  };

  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const r = profileRadius(t);
    const y = t * 0.142;
    // Built-in graceful outward organic arch so tentacles never look like stiff straight cones!
    const curveX = Math.sin(t * 2.15) * 0.018 * t;
    const curveZ = (1.0 - Math.cos(t * 1.85)) * 0.016;

    for (let j = 0; j <= segs; j++) {
      const th = (j / segs) * Math.PI * 2.0;
      const cs = Math.cos(th);
      const sn = Math.sin(th);
      positions.push(curveX + cs * r, y, curveZ + sn * r);
      normals.push(cs, 0.18, sn);
      uvs.push(j / segs, t);
    }
  }

  const stride = segs + 1;
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * stride + j;
      const b = a + stride;
      const c = b + 1;
      const d = a + 1;
      indices.push(a, d, b, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildZoanthusPolypGeometry(): THREE.BufferGeometry {
  // Short stalk + flared oral button disc + fringed marginal tentacles
  const rings = 12;
  const segs = 18;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    let y = 0;
    let r = 0.01;
    if (t < 0.45) {
      // Stalk
      const st = t / 0.45;
      y = st * 0.022;
      r = 0.0085 + 0.003 * st;
    } else if (t < 0.80) {
      // Oral disc cup
      const dt = (t - 0.45) / 0.35;
      y = 0.022 + Math.sin(dt * Math.PI * 0.5) * 0.004;
      r = 0.0115 * (1.0 - dt) + 0.022 * dt;
    } else {
      // Fringed marginal skirt lashes
      const ft = (t - 0.80) / 0.20;
      y = 0.026 + ft * 0.004;
      r = 0.022 + ft * 0.008;
    }

    for (let j = 0; j <= segs; j++) {
      const th = (j / segs) * Math.PI * 2.0;
      const lash = t > 0.78 ? 1.0 + 0.16 * Math.sin(th * 16.0) * ((t - 0.78) / 0.22) : 1.0;
      positions.push(Math.cos(th) * r * lash, y, Math.sin(th) * r * lash);
      uvs.push(j / segs, t);
    }
  }

  const stride = segs + 1;
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * stride + j;
      const b = a + stride;
      const c = b + 1;
      const d = a + 1;
      indices.push(a, d, b, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export async function buildCoralReef(
  shared: ReefSharedUniforms,
  onProgress?: (fraction: number, label: string) => void
): Promise<CoralReefHandles> {
  const group = new THREE.Group();
  group.name = 'LivingCoralReef';

  const focusTargets: FocusTarget[] = [];
  const pickables: THREE.Object3D[] = [];
  const loader = new GLTFLoader();

  const registerPickSphere = (id: string, label: string, worldPos: THREE.Vector3, radius: number, dist: number) => {
    const posCopy = worldPos.clone();
    const target: FocusTarget = {
      id,
      label,
      getWorldPosition: (out) => out.copy(posCopy),
      preferredDistance: dist,
    };
    focusTargets.push(target);

    const collider = new THREE.Mesh(
      new THREE.SphereGeometry(radius, 8, 8),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    collider.position.copy(posCopy);
    collider.userData.focusTarget = target;
    group.add(collider);
    pickables.push(collider);
  };

  // --- 1. LOAD BAKED PBR STONY CORALS (.GLB) ---
  onProgress?.(0.25, 'Ładowanie kolonii koralowców SPS i LPS…');
  const [acroporaGltf, montiporaGltf, brainGltf] = await Promise.all([
    loader.loadAsync('./models/acropora.glb'),
    loader.loadAsync('./models/montipora.glb'),
    loader.loadAsync('./models/brain_coral.glb'),
  ]);

  const extractFirstMesh = (sceneRoot: THREE.Group): THREE.Mesh => {
    let found: THREE.Mesh | null = null;
    sceneRoot.traverse((obj) => {
      if (!found && (obj as THREE.Mesh).isMesh) {
        found = obj as THREE.Mesh;
      }
    });
    if (!found) throw new Error('Missing mesh in coral GLB');
    return found;
  };

  const baseAcropora = extractFirstMesh(acroporaGltf.scene);
  const baseMontipora = extractFirstMesh(montiporaGltf.scene);
  const baseBrain = extractFirstMesh(brainGltf.scene);

  const cloneCoralVariant = (
    srcMesh: THREE.Mesh,
    tint: THREE.Color,
    fluorTint: THREE.Color,
    sssColor: THREE.Color,
    fluorBoost: number
  ): THREE.MeshStandardMaterial => {
    const srcMat = srcMesh.material as THREE.MeshStandardMaterial;
    const mat = srcMat.clone();
    mat.color.copy(tint);
    mat.roughness = 0.42;
    mat.metalness = 0.04;
    mat.emissive = fluorTint.clone();
    mat.emissiveIntensity = 0.22;
    enhanceUnderwaterPBRMaterial(mat, shared, {
      sssStrength: 0.62,
      sssColor,
      fluorescenceStrength: fluorBoost,
      fluorescenceTint: fluorTint,
      causticsMultiplier: 1.05,
    });
    return mat;
  };

  // A. 5 Sunlit Acropora Staghorn Colonies on Upper Reef Terraces & Arch
  const acroporaSpecs = [
    {
      seed: new THREE.Vector3(-0.62, 0.10, -0.08),
      scale: 0.56,
      rotY: 0.3,
      tint: new THREE.Color(0xffd6f0),
      fluor: new THREE.Color(0x38f8ff),
      sss: new THREE.Color(0xff6eb4),
      label: 'Acropora millepora · Różowo-cyjanowa',
    },
    {
      seed: new THREE.Vector3(-0.34, 0.06, -0.05),
      scale: 0.44,
      rotY: 1.8,
      tint: new THREE.Color(0xb7ffca),
      fluor: new THREE.Color(0x3bff7a),
      sss: new THREE.Color(0x52ff9a),
      label: 'Acropora Bali Green Slimer',
    },
    {
      seed: new THREE.Vector3(0.68, 0.11, -0.09),
      scale: 0.54,
      rotY: -0.7,
      tint: new THREE.Color(0xbcebff),
      fluor: new THREE.Color(0x28e8ff),
      sss: new THREE.Color(0x4fc3ff),
      label: 'Acropora tortuosa · Błękit rafowy',
    },
    {
      seed: new THREE.Vector3(0.45, 0.01, 0.02),
      scale: 0.40,
      rotY: 2.5,
      tint: new THREE.Color(0xffe0c2),
      fluor: new THREE.Color(0xff7d4d),
      sss: new THREE.Color(0xff925c),
      label: 'Acropora słoneczna SPS',
    },
    {
      seed: new THREE.Vector3(-0.76, 0.02, 0.09),
      scale: 0.42,
      rotY: -1.4,
      tint: new THREE.Color(0xd2f8ff),
      fluor: new THREE.Color(0x5effd8),
      sss: new THREE.Color(0x42e3c4),
      label: 'Acropora turkusowa',
    },
  ];

  acroporaSpecs.forEach((sp, i) => {
    const { position, normal } = snapToRockSurface(sp.seed, 0.015);
    const mat = cloneCoralVariant(baseAcropora, sp.tint, sp.fluor, sp.sss, 1.95);
    const mesh = new THREE.Mesh(baseAcropora.geometry, mat);
    mesh.position.copy(position);
    // Align mostly upright toward LED light with slight natural rock-normal lean
    const upMix = normal.clone().multiplyScalar(0.28).add(new THREE.Vector3(0, 0.85, 0)).normalize();
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), upMix);
    mesh.rotateY(sp.rotY);
    mesh.scale.setScalar(sp.scale);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    registerPickSphere(
      `acropora-${i}`,
      sp.label,
      position.clone().add(new THREE.Vector3(0, sp.scale * 0.24, 0)),
      sp.scale * 0.26,
      0.34
    );
  });

  // B. 4 Montipora Capricornis Scrolling Foliose Plates on Mid-Reef Overhangs
  const montiporaSpecs = [
    {
      seed: new THREE.Vector3(0.32, -0.10, 0.10),
      scale: 0.44,
      rotY: -0.6,
      tint: new THREE.Color(0xffb5a6),
      fluor: new THREE.Color(0xff5b2e),
      sss: new THREE.Color(0xff6242),
      label: 'Montipora talerzowa · Koralowa czerwień',
    },
    {
      seed: new THREE.Vector3(-0.14, -0.11, 0.08),
      scale: 0.38,
      rotY: 0.85,
      tint: new THREE.Color(0x9effc6),
      fluor: new THREE.Color(0x1fff8f),
      sss: new THREE.Color(0x36e89b),
      label: 'Montipora capricornis · Szmaragdowa',
    },
    {
      seed: new THREE.Vector3(0.58, -0.16, 0.18),
      scale: 0.36,
      rotY: 2.1,
      tint: new THREE.Color(0xffcfa0),
      fluor: new THREE.Color(0xff9429),
      sss: new THREE.Color(0xffa64c),
      label: 'Montipora · Złoty kielich',
    },
    {
      seed: new THREE.Vector3(-0.78, -0.17, 0.16),
      scale: 0.35,
      rotY: 0.2,
      tint: new THREE.Color(0xffa8b8),
      fluor: new THREE.Color(0xff477e),
      sss: new THREE.Color(0xff5c8a),
      label: 'Montipora różowa',
    },
  ];

  montiporaSpecs.forEach((sp, i) => {
    const { position } = snapToRockSurface(sp.seed, 0.025);
    const mat = cloneCoralVariant(baseMontipora, sp.tint, sp.fluor, sp.sss, 1.75);
    const mesh = new THREE.Mesh(baseMontipora.geometry, mat);
    mesh.position.copy(position);
    mesh.rotation.set(0.08, sp.rotY, -0.06);
    mesh.scale.setScalar(sp.scale);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    registerPickSphere(
      `montipora-${i}`,
      sp.label,
      position.clone().add(new THREE.Vector3(0, 0.06, 0)),
      sp.scale * 0.34,
      0.32
    );
  });

  // C. 3 Diploria Labyrinthiformis Grooved Brain Corals Seated Proudly on Foreground Boulders & Sand Margin
  const brainSpecs = [
    {
      seed: new THREE.Vector3(-0.18, -0.34, 0.28),
      scale: 0.27,
      rotY: 0.4,
      tint: new THREE.Color(0xfff4d8),
      fluor: new THREE.Color(0x19ffd1),
      sss: new THREE.Color(0x4fffe0),
      label: 'Koral mózgowy Diploria · Turkusowy',
    },
    {
      seed: new THREE.Vector3(0.82, -0.35, 0.28),
      scale: 0.28,
      rotY: -1.1,
      tint: new THREE.Color(0xd9fff0),
      fluor: new THREE.Color(0x2bff88),
      sss: new THREE.Color(0x5effa8),
      label: 'Koral mózgowy Diploria · Neon Green',
    },
    {
      seed: new THREE.Vector3(0.22, -0.43, 0.27),
      scale: 0.24,
      rotY: 1.9,
      tint: new THREE.Color(0xffdfca),
      fluor: new THREE.Color(0xff7738),
      sss: new THREE.Color(0xff8c42),
      label: 'Koral mózgowy Lobophyllia · Bursztynowy',
    },
  ];

  brainSpecs.forEach((sp, i) => {
    const { position, normal } =
      i === 2
        ? { position: sp.seed.clone().setY(-0.455), normal: new THREE.Vector3(0, 1, 0) }
        : snapToRockSurface(sp.seed, 0.014);
    const mat = cloneCoralVariant(baseBrain, sp.tint, sp.fluor, sp.sss, 2.25);
    const mesh = new THREE.Mesh(baseBrain.geometry, mat);
    mesh.position.copy(position);
    const orient = normal.clone().multiplyScalar(0.45).add(new THREE.Vector3(0, 0.75, 0)).normalize();
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), orient);
    mesh.rotateY(sp.rotY);
    mesh.scale.setScalar(sp.scale);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    registerPickSphere(
      `brain-${i}`,
      sp.label,
      position.clone().add(new THREE.Vector3(0, sp.scale * 0.22, 0)),
      sp.scale * 0.48,
      0.28
    );
  });

  // --- 2. GPU VERTEX-ANIMATED BUBBLE-TIP ANEMONES & EUPHYLLIA TORCH CORALS ---
  onProgress?.(0.55, 'Generowanie falujących ukwiałów i polipów…');
  const tentacleGeo = buildBubbleTipTentacleGeometry();

  const createSwayingTentacleMaterial = (
    baseHex: number,
    midHex: number,
    tipHex: number,
    fluorTipHex: number
  ) => {
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.24,
      metalness: 0.02,
      clearcoat: 0.55,
      clearcoatRoughness: 0.16,
    });
    mat.defines = { USE_UV: '' };

    const cBase = new THREE.Color(baseHex);
    const cMid = new THREE.Color(midHex);
    const cTip = new THREE.Color(tipHex);
    const cFluor = new THREE.Color(fluorTipHex);

    enhanceUnderwaterPBRMaterial(mat, shared, {
      sssStrength: 1.05,
      sssColor: cTip,
      fluorescenceStrength: 2.35,
      fluorescenceTint: cFluor,
      causticsMultiplier: 0.95,
      extraUniforms: {
        uColBase: { value: cBase },
        uColMid: { value: cMid },
        uColTip: { value: cTip },
        uColFluor: { value: cFluor },
      },
      customVertexHeader: /* glsl */ `
        attribute float aPhase;
        varying float vTentacleT;
        varying float vTentacleU;
        varying float vPhase;
      `,
      customVertexTransform: /* glsl */ `
        float tNorm = clamp(uv.y, 0.0, 1.0);
        vTentacleT = tNorm;
        vTentacleU = uv.x;
        vPhase = aPhase;

        // Nocturnal contraction shortens and thickens polyp gently
        float contract = 1.0 - uNightContraction * 0.42;
        transformed.y *= contract;
        transformed.xz *= (1.0 + uNightContraction * 0.15);

        // Multi-harmonic wavemaker surge + local organic curl sway
        float bend = tNorm * tNorm;
        float surgeX = sin(uFlowPhase * 1.45 + aPhase * 0.7) * 0.036 * uFlowStrength;
        float surgeZ = cos(uFlowPhase * 1.18 + aPhase * 0.9) * 0.024 * uFlowStrength;
        float microX = sin(uFlowPhase * 3.1 + aPhase * 3.7 - tNorm * 4.2) * 0.011 * (0.4 + uFlowStrength * 0.6);
        float microZ = cos(uFlowPhase * 2.7 + aPhase * 2.9 - tNorm * 3.8) * 0.010 * (0.4 + uFlowStrength * 0.6);

        transformed.x += (surgeX + microX) * bend;
        transformed.z += (surgeZ + microZ) * bend;
        // Slight arc droop so tentacles don't stretch unnaturally when bending
        transformed.y -= (abs(surgeX) + abs(surgeZ)) * bend * 0.25;
      `,
      customFragmentHeader: /* glsl */ `
        varying float vTentacleT;
        varying float vTentacleU;
        varying float vPhase;
        uniform vec3 uColBase;
        uniform vec3 uColMid;
        uniform vec3 uColTip;
        uniform vec3 uColFluor;
      `,
      customFragmentMap: /* glsl */ `
        float t = vTentacleT;
        // Subtle longitudinal striation lines along anemone tentacle
        float stria = 0.92 + 0.08 * sin(vTentacleU * 37.699 + vPhase);
        vec3 stemToMid = mix(uColBase, uColMid, smoothstep(0.08, 0.62, t));
        float bulbZone = smoothstep(0.64, 0.88, t);
        diffuseColor.rgb = mix(stemToMid, uColTip, bulbZone) * stria;

        // Concentrated GFP/RFP fluorescent pigment ring in bulbous tip (kept subdued in daylight, blazing in 450nm Actinic!)
        float tipGlow = smoothstep(0.62, 0.92, t);
        totalEmissiveRadiance += uColFluor * (0.06 + 0.48 * tipGlow);
      `,
    });

    return mat;
  };

  const spawnTentacleColony = (
    seedPos: THREE.Vector3,
    count: number,
    discRadius: number,
    tentacleScale: number,
    mat: THREE.Material,
    footHex: number
  ): THREE.Vector3 => {
    const { position, normal } = snapToRockSurface(seedPos, 0.014);
    const upDir = normal.clone().multiplyScalar(0.45).add(new THREE.Vector3(0, 0.78, 0)).normalize();

    const footMat = new THREE.MeshStandardMaterial({
      color: footHex,
      roughness: 0.48,
      metalness: 0.02,
    });
    enhanceUnderwaterPBRMaterial(footMat, shared, {
      sssStrength: 0.55,
      sssColor: new THREE.Color(footHex),
      causticsMultiplier: 0.85,
    });
    const foot = new THREE.Mesh(new THREE.SphereGeometry(discRadius * 0.96, 18, 12), footMat);
    foot.position.copy(position);
    foot.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), upDir);
    foot.scale.set(1.0, 0.45, 1.0);
    foot.castShadow = true;
    foot.receiveShadow = true;
    group.add(foot);

    const instGeo = tentacleGeo.clone();
    const phases = new Float32Array(count);
    const inst = new THREE.InstancedMesh(instGeo, mat, count);
    inst.receiveShadow = true;

    const dummy = new THREE.Object3D();
    const colonyQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), upDir);
    const localQuat = new THREE.Quaternion();
    const spinQuat = new THREE.Quaternion();
    const localPos = new THREE.Vector3();

    const goldenAngle = Math.PI * (3.0 - Math.sqrt(5.0));
    for (let i = 0; i < count; i++) {
      const frac = (i + 0.5) / count;
      const rNorm = Math.sqrt(frac);
      const theta = i * goldenAngle;

      const rad = rNorm * discRadius * 0.82;
      localPos.set(Math.cos(theta) * rad, 0.012 * (1.0 - rNorm * 0.5), Math.sin(theta) * rad);
      localPos.applyQuaternion(colonyQuat).add(position);

      const splay = rNorm * 0.68 + ((i % 5) - 2) * 0.05;
      const tiltAxis = new THREE.Vector3(-Math.sin(theta), 0, Math.cos(theta));
      localQuat.setFromAxisAngle(tiltAxis, -splay);
      // Orient built-in tentacle arch radially outward with natural twist
      spinQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), theta + ((i % 3) - 1) * 0.35);
      dummy.quaternion.copy(colonyQuat).multiply(localQuat).multiply(spinQuat);

      dummy.position.copy(localPos);
      const lenVar = tentacleScale * (0.76 + 0.38 * (1.0 - rNorm * 0.32) + ((i * 17) % 7) * 0.03);
      const thickVar = tentacleScale * (0.88 + ((i * 13) % 5) * 0.06);
      dummy.scale.set(thickVar, lenVar, thickVar);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);

      phases[i] = theta * 1.3 + rNorm * 3.8 + i * 0.19;
    }

    instGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);

    return position.clone().addScaledVector(upDir, 0.085 * tentacleScale);
  };

  // Hero Rainbow Sunset-Rose Bubble-Tip Anemone (deep teal-burgundy base -> rich coral-crimson -> glowing tangerine-rose tips!)
  const roseBtaMat = createSwayingTentacleMaterial(0x164a48, 0xb82946, 0xf25c3d, 0xff2e74);
  const anemoneHomeWorld = spawnTentacleColony(
    new THREE.Vector3(-0.46, -0.08, 0.17),
    112,
    0.132,
    1.15,
    roseBtaMat,
    0x5e1f2e
  );
  registerPickSphere('rose-anemone', 'Ukwiał Entacmaea · Dom błazenków', anemoneHomeWorld, 0.16, 0.32);

  // Deep Emerald-Jade Bubble-Tip Anemone on Right Reef Terrace (saturated forest-teal -> emerald -> chartreuse bulb!)
  const greenBtaMat = createSwayingTentacleMaterial(0x0c383d, 0x118a58, 0x54db78, 0x1aff88);
  const greenBtaPos = spawnTentacleColony(
    new THREE.Vector3(0.50, -0.05, 0.06),
    84,
    0.098,
    0.92,
    greenBtaMat,
    0x164538
  );
  registerPickSphere('green-anemone', 'Ukwiał Entacmaea · Szmaragdowy', greenBtaPos, 0.13, 0.28);

  // Euphyllia Glabrescens "Dragon Soul Gold & Teal-Tip Torch Corals" (deep plum-amber stems -> rich gold -> cyan tips!)
  const goldTorchMat = createSwayingTentacleMaterial(0x2e1728, 0xb87314, 0x22d8c8, 0x1effe4);
  const torch1Pos = spawnTentacleColony(
    new THREE.Vector3(-0.02, -0.14, 0.06),
    68,
    0.070,
    1.08,
    goldTorchMat,
    0x3d2c1e
  );
  registerPickSphere('torch-gold', 'Euphyllia Dragon Soul Torch', torch1Pos, 0.11, 0.26);

  const royalTorchMat = createSwayingTentacleMaterial(0x1e243d, 0x1a8f6a, 0xe3b82b, 0x42ff9a);
  spawnTentacleColony(new THREE.Vector3(0.36, -0.20, 0.17), 58, 0.062, 0.92, royalTorchMat, 0x2b3830);

  // --- 3. CONTIGUOUS ROCK-ANCHORED ZOANTHUS POLYP CUSHIONS ---
  const zoaGeo = buildZoanthusPolypGeometry();
  const zoaClusters = [
    { center: new THREE.Vector3(-0.56, -0.21, 0.21), ringCol: 0xe85a12, coreCol: 0x1cd47e }, // Sunny-D Zoas
    { center: new THREE.Vector3(-0.34, -0.22, 0.18), ringCol: 0xd92678, coreCol: 0xebb828 }, // Utter Chaos Zoas
    { center: new THREE.Vector3(0.58, -0.22, 0.18), ringCol: 0x18b8d9, coreCol: 0xe64528 },  // Fire & Ice Zoas
  ];

  const polypsPerCluster = 24;
  const maxZoas = zoaClusters.length * polypsPerCluster;

  const zoaMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.42,
    metalness: 0.02,
  });
  zoaMat.defines = { USE_UV: '' };

  enhanceUnderwaterPBRMaterial(zoaMat, shared, {
    sssStrength: 0.55,
    sssColor: new THREE.Color(0xd96846),
    fluorescenceStrength: 2.25,
    causticsMultiplier: 1.0,
    customVertexHeader: /* glsl */ `
      attribute vec3 aRingColor;
      attribute vec3 aCoreColor;
      attribute float aZoaPhase;
      varying vec3 vRingColor;
      varying vec3 vCoreColor;
      varying float vZoaT;
    `,
    customVertexTransform: /* glsl */ `
      vRingColor = aRingColor;
      vCoreColor = aCoreColor;
      vZoaT = uv.y;
      float skirt = smoothstep(0.65, 1.0, uv.y);
      transformed.x += sin(uFlowPhase * 2.8 + aZoaPhase) * 0.0024 * skirt * uFlowStrength;
      transformed.z += cos(uFlowPhase * 2.4 + aZoaPhase * 1.3) * 0.0024 * skirt * uFlowStrength;
      transformed.xz *= (1.0 - uNightContraction * 0.35 * smoothstep(0.4, 1.0, uv.y));
    `,
    customFragmentHeader: /* glsl */ `
      varying vec3 vRingColor;
      varying vec3 vCoreColor;
      varying float vZoaT;
    `,
    customFragmentMap: /* glsl */ `
      float t = vZoaT;
      // Warm fleshy coenenchyme tissue stalk blending naturally with reef rock
      vec3 stalkCol = vec3(0.36, 0.28, 0.26);
      float mouth = smoothstep(0.55, 0.45, t) * step(0.42, t);
      float ring = smoothstep(0.50, 0.74, t) * smoothstep(0.92, 0.76, t);
      float lashes = smoothstep(0.76, 0.96, t);

      vec3 disc = mix(vCoreColor, vRingColor, smoothstep(0.54, 0.78, t));
      disc = mix(disc, vec3(0.88, 0.94, 0.96), mouth * 0.5);
      diffuseColor.rgb = mix(stalkCol, disc, smoothstep(0.38, 0.50, t));

      totalEmissiveRadiance += (vCoreColor * (1.0 - lashes) + vRingColor * (ring + lashes))
        * smoothstep(0.46, 0.58, t) * 0.55;
    `,
  });

  const zoaInst = new THREE.InstancedMesh(zoaGeo, zoaMat, maxZoas);
  zoaInst.receiveShadow = true;

  const ringCols = new Float32Array(maxZoas * 3);
  const coreCols = new Float32Array(maxZoas * 3);
  const zoaPhases = new Float32Array(maxZoas);

  const zDummy = new THREE.Object3D();
  const cRing = new THREE.Color();
  const cCore = new THREE.Color();
  let zIdx = 0;

  zoaClusters.forEach((cl, ci) => {
    cRing.setHex(cl.ringCol);
    cCore.setHex(cl.coreCol);
    const anchor = snapToRockSurface(cl.center, 0.006);

    for (let k = 0; k < polypsPerCluster; k++) {
      const ang = k * 2.39996;
      const rad = Math.sqrt((k + 0.35) / polypsPerCluster) * 0.052;
      const seed = anchor.position.clone().add(new THREE.Vector3(Math.cos(ang) * rad, 0.015, Math.sin(ang) * rad));
      const { position, normal } = snapToRockSurface(seed, 0.005);
      // Skip any outlier that slipped onto steep vertical underside so colony stays a tight contiguous cushion
      if (normal.y < 0.22 || position.distanceTo(anchor.position) > 0.075) continue;

      const upMix = normal.clone().multiplyScalar(0.55).add(new THREE.Vector3(0, 0.65, 0)).normalize();
      zDummy.position.copy(position);
      zDummy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), upMix);
      zDummy.rotateY(ang);
      const sc = 0.84 + ((k * 7) % 5) * 0.08;
      zDummy.scale.setScalar(sc);
      zDummy.updateMatrix();
      zoaInst.setMatrixAt(zIdx, zDummy.matrix);

      ringCols[zIdx * 3] = cRing.r;
      ringCols[zIdx * 3 + 1] = cRing.g;
      ringCols[zIdx * 3 + 2] = cRing.b;
      coreCols[zIdx * 3] = cCore.r;
      coreCols[zIdx * 3 + 1] = cCore.g;
      coreCols[zIdx * 3 + 2] = cCore.b;
      zoaPhases[zIdx] = zIdx * 0.73;
      zIdx++;
    }

    if (ci === 0) {
      registerPickSphere(
        `zoanthus-${ci}`,
        'Ogród Zoanthus · Sunny-D',
        anchor.position.clone().add(new THREE.Vector3(0, 0.02, 0)),
        0.08,
        0.24
      );
    }
  });

  zoaInst.count = zIdx;
  zoaGeo.setAttribute('aRingColor', new THREE.InstancedBufferAttribute(ringCols, 3));
  zoaGeo.setAttribute('aCoreColor', new THREE.InstancedBufferAttribute(coreCols, 3));
  zoaGeo.setAttribute('aZoaPhase', new THREE.InstancedBufferAttribute(zoaPhases, 1));
  zoaInst.instanceMatrix.needsUpdate = true;
  group.add(zoaInst);

  return {
    group,
    anemoneHomeWorld,
    focusTargets,
    pickables,
  };
}
