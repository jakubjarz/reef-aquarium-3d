import * as THREE from 'three';
import { MarchingCubes } from 'three/examples/jsm/objects/MarchingCubes.js';
import { enhanceUnderwaterPBRMaterial } from '../shaders/underwaterGLSL';
import { TANK, type ReefSharedUniforms } from '../types';
import {
  evalReefAmbientOcclusion,
  evalReefRockSDF,
  evalReefSDFGradient,
  evalSandHeight,
} from './ReefSDF';

export interface HardscapeHandles {
  group: THREE.Group;
  liveRockMesh: THREE.Mesh;
  sandMesh: THREE.Mesh;
}

export function buildReefHardscape(shared: ReefSharedUniforms): HardscapeHandles {
  const group = new THREE.Group();
  group.name = 'ReefHardscape';

  // --- 1. MARCHING CUBES POROUS CALCAREOUS LIVE ROCK ---
  const res = 54;
  const dummyMat = new THREE.MeshBasicMaterial();
  const mc = new MarchingCubes(res, dummyMat, false, false, 65000);
  mc.isolation = 0.0;

  const centerX = 0.0;
  const centerY = -0.15;
  const centerZ = 0.0;
  const scaleX = 1.08;
  const scaleY = 0.44;
  const scaleZ = 0.48;
  const half = res / 2.0;

  mc.reset();
  for (let z = 0; z < res; z++) {
    const fz = (z - half) / half;
    const wz = centerZ + fz * scaleZ;
    const edgeZ = z <= 1 || z >= res - 3;

    for (let y = 0; y < res; y++) {
      const fy = (y - half) / half;
      const wy = centerY + fy * scaleY;
      const edgeY = y <= 1 || y >= res - 3;

      for (let x = 0; x < res; x++) {
        if (edgeZ || edgeY || x <= 1 || x >= res - 3) {
          mc.setCell(x, y, z, -1.0);
          continue;
        }
        const fx = (x - half) / half;
        const wx = centerX + fx * scaleX;
        mc.setCell(x, y, z, -evalReefRockSDF(wx, wy, wz));
      }
    }
  }

  mc.update();

  const vertCount = mc.count;
  const srcPos = mc.geometry.getAttribute('position').array as Float32Array;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);

  const tmpN = new THREE.Vector3();
  for (let i = 0; i < vertCount; i++) {
    const i3 = i * 3;
    const wx = centerX + srcPos[i3] * scaleX;
    const wy = centerY + srcPos[i3 + 1] * scaleY;
    const wz = centerZ + srcPos[i3 + 2] * scaleZ;

    positions[i3] = wx;
    positions[i3 + 1] = wy;
    positions[i3 + 2] = wz;

    evalReefSDFGradient(wx, wy, wz, tmpN);
    normals[i3] = tmpN.x;
    normals[i3 + 1] = tmpN.y;
    normals[i3 + 2] = tmpN.z;

    const ao = evalReefAmbientOcclusion(wx, wy, wz, tmpN);
    const lightExposure = THREE.MathUtils.clamp(tmpN.y * 0.65 + 0.35, 0.0, 1.0) * ao;
    const patchNoise =
      Math.sin(wx * 9.5 + wz * 8.2) * 0.5 +
      Math.cos(wy * 14.0 - wx * 6.8) * 0.4 +
      0.18;
    const coralline = THREE.MathUtils.clamp(lightExposure * patchNoise, 0.0, 1.0);

    colors[i3] = ao;
    colors[i3 + 1] = coralline;
    colors[i3 + 2] = THREE.MathUtils.clamp((wy + 0.45) / 0.65, 0.0, 1.0);
  }

  mc.geometry.dispose();
  dummyMat.dispose();

  const rockGeo = new THREE.BufferGeometry();
  rockGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  rockGeo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  rockGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  rockGeo.computeBoundingSphere();

  const rockMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.86,
    metalness: 0.02,
    vertexColors: true,
  });

  enhanceUnderwaterPBRMaterial(rockMat, shared, {
    causticsMultiplier: 1.15,
    fluorescenceStrength: 0.08,
    fluorescenceTint: new THREE.Color(0xb83280),
    customFragmentHeader: /* glsl */ `
      float rockGyroid(vec3 p) {
        return dot(sin(p), cos(p.yzx)) * 0.3333 + 0.5;
      }
    `,
    customFragmentMap: /* glsl */ `
      float sdfAO = diffuseColor.r;
      float corallinePot = diffuseColor.g;
      float heightRatio = diffuseColor.b;

      // Multi-scale porous calcareous Marco Rock pits, ledges & fossilized coral craters
      vec3 pRock = vReefWorldPos * 22.0;
      float n1 = rockGyroid(pRock);
      float n2 = rockGyroid(pRock * 2.9 + 1.7);
      float n3 = rockGyroid(pRock * 7.2 - 0.9);
      float strata = sin(vReefWorldPos.y * 58.0 + n1 * 3.5) * 0.14;

      float relief = n1 * 0.46 + n2 * 0.34 + n3 * 0.20 + strata;
      float pitCraters = smoothstep(0.41, 0.22, n2 * 0.58 + n3 * 0.42);
      reefMicroHeight = relief - pitCraters * 0.55;

      // Natural mature Marco Rock palette: ~72% warm grey-buff calcareous limestone, ~28% crustose coralline patches
      vec3 dryLimestone = vec3(0.66, 0.62, 0.54);
      vec3 wetShadowRock = vec3(0.34, 0.33, 0.29);
      vec3 oliveCrevice = vec3(0.18, 0.20, 0.15);

      // Subtle, authentic crustose coralline algae (dusty burgundy-plum & muted rose, never neon purple)
      vec3 corallineBurgundy = vec3(0.33, 0.12, 0.24);
      vec3 corallineRose = vec3(0.48, 0.20, 0.34);

      float algaeMask = smoothstep(0.28, 0.62, corallinePot * (0.62 + 0.58 * n1) - pitCraters * 0.28);
      vec3 corallineCol = mix(corallineBurgundy, corallineRose, smoothstep(0.32, 0.78, n2));

      vec3 rockAlb = mix(wetShadowRock, dryLimestone, smoothstep(0.26, 0.72, relief));
      rockAlb = mix(oliveCrevice, rockAlb, smoothstep(0.18, 0.56, sdfAO));
      rockAlb = mix(rockAlb, corallineCol, algaeMask * (0.38 + 0.45 * heightRatio));
      rockAlb *= (1.0 - pitCraters * 0.46) * (0.32 + 0.68 * sdfAO);

      diffuseColor.rgb = rockAlb;
    `,
    customNormalPerturb: /* glsl */ `
      // Screen-space derivative bump mapping turns smooth Marching Cubes faces into craggy pitted reef limestone!
      vec2 rockBumpGrad = vec2(dFdx(reefMicroHeight), dFdy(reefMicroHeight));
      normal = normalize(normal - vec3(rockBumpGrad.x, rockBumpGrad.y, 0.0) * 2.35);
    `,
  });

  const liveRockMesh = new THREE.Mesh(rockGeo, rockMat);
  liveRockMesh.name = 'PorousLiveRock';
  liveRockMesh.castShadow = true;
  liveRockMesh.receiveShadow = true;
  group.add(liveRockMesh);

  // --- 2. ARAGONITE REEF SANDBED WITH CURRENT RIPPLES & CONTACT AO ---
  const sandW = TANK.width - 0.004;
  const sandD = TANK.depth - 0.004;
  const segX = 104;
  const segZ = 56;
  const sandGeo = new THREE.PlaneGeometry(sandW, sandD, segX, segZ);
  sandGeo.rotateX(-Math.PI * 0.5);

  const sandPos = sandGeo.getAttribute('position') as THREE.BufferAttribute;
  const sandColors = new Float32Array(sandPos.count * 3);

  for (let i = 0; i < sandPos.count; i++) {
    const x = sandPos.getX(i);
    const z = sandPos.getZ(i);
    const y = evalSandHeight(x, z);
    sandPos.setY(i, y);

    const dNear = evalReefRockSDF(x, y + 0.035, z);
    const dMid = evalReefRockSDF(x, y + 0.11, z);
    const aoNear = THREE.MathUtils.smoothstep(dNear, -0.02, 0.14);
    const aoMid = THREE.MathUtils.smoothstep(dMid, -0.04, 0.24);
    const sandAO = 0.34 + 0.66 * (aoNear * 0.55 + aoMid * 0.45);

    sandColors[i * 3] = sandAO;
    sandColors[i * 3 + 1] = sandAO;
    sandColors[i * 3 + 2] = sandAO;
  }
  sandGeo.setAttribute('color', new THREE.BufferAttribute(sandColors, 3));
  sandGeo.computeVertexNormals();

  const sandMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.76,
    metalness: 0.02,
    vertexColors: true,
  });

  enhanceUnderwaterPBRMaterial(sandMat, shared, {
    causticsMultiplier: 1.45,
    customFragmentHeader: /* glsl */ `
      float sandHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
    `,
    customFragmentMap: /* glsl */ `
      float contactAO = diffuseColor.r;
      vec2 gp = vReefWorldPos.xz * 175.0;
      float g1 = sandHash(floor(gp));
      float g2 = sandHash(floor(gp * 2.1 + 7.3));

      // Subtle micro-ripple wave relief across the aragonite floor
      float microRipple = sin(vReefWorldPos.x * 34.0 + sin(vReefWorldPos.z * 8.0) * 2.2) * 0.5 + 0.5;
      reefMicroHeight = microRipple * 0.35 + g1 * 0.22;

      vec3 fineSand = mix(vec3(0.75, 0.73, 0.67), vec3(0.93, 0.91, 0.86), g1 * 0.6 + microRipple * 0.4);
      float pinkSpeck = step(0.968, g2);
      fineSand = mix(fineSand, vec3(0.78, 0.50, 0.55), pinkSpeck * 0.45);

      diffuseColor.rgb = fineSand * contactAO;
    `,
    customNormalPerturb: /* glsl */ `
      vec2 sandGrad = vec2(dFdx(reefMicroHeight), dFdy(reefMicroHeight));
      normal = normalize(normal - vec3(sandGrad.x, sandGrad.y, 0.0) * 0.85);
    `,
  });

  const sandMesh = new THREE.Mesh(sandGeo, sandMat);
  sandMesh.name = 'AragoniteSandbed';
  sandMesh.receiveShadow = true;
  group.add(sandMesh);

  // Perimeter-only sandbed cross-section strips right against the 4 outer glass walls (never poking into central canyon!)
  const bedRimMat = new THREE.MeshStandardMaterial({
    color: 0x8d897c,
    roughness: 0.90,
    metalness: 0.0,
  });
  enhanceUnderwaterPBRMaterial(bedRimMat, shared, { causticsMultiplier: 0.35 });

  const makeSandPerimeterStrip = (w: number, x: number, z: number, rotY: number) => {
    const stripH = 0.082;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, stripH), bedRimMat);
    m.position.set(x, TANK.bottomY + stripH * 0.5, z);
    m.rotation.y = rotY;
    group.add(m);
  };
  makeSandPerimeterStrip(sandW, 0, TANK.halfD - 0.002, 0);
  makeSandPerimeterStrip(sandW, 0, -TANK.halfD + 0.002, Math.PI);
  makeSandPerimeterStrip(sandD, -TANK.halfW + 0.002, 0, -Math.PI * 0.5);
  makeSandPerimeterStrip(sandD, TANK.halfW - 0.002, 0, Math.PI * 0.5);

  // --- 3. SCATTERED REEF RUBBLE & SHELL FRAGMENTS AROUND ROCK BASE ---
  const rubbleGeo = new THREE.DodecahedronGeometry(0.020, 1);
  const rubbleCount = 56;
  const rubbleInst = new THREE.InstancedMesh(rubbleGeo, rockMat, rubbleCount);
  rubbleInst.receiveShadow = true;

  const rVerts = rubbleGeo.getAttribute('position').count;
  const rCols = new Float32Array(rVerts * 3);
  for (let i = 0; i < rVerts; i++) {
    rCols[i * 3] = 0.84;
    rCols[i * 3 + 1] = 0.32;
    rCols[i * 3 + 2] = 0.15;
  }
  rubbleGeo.setAttribute('color', new THREE.BufferAttribute(rCols, 3));

  const dummy = new THREE.Object3D();
  let placed = 0;
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let attempt = 0; attempt < 360 && placed < rubbleCount; attempt++) {
    const rx = (rand() - 0.5) * 2.05;
    const rz = (rand() - 0.5) * 0.92;
    const ry = evalSandHeight(rx, rz);
    const rockDist = evalReefRockSDF(rx, ry + 0.02, rz);
    if (rockDist > 0.015 && rockDist < 0.20) {
      dummy.position.set(rx, ry - 0.004, rz);
      dummy.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
      const s = 0.55 + rand() * 1.05;
      dummy.scale.set(s * (0.8 + rand() * 0.5), s * 0.55, s * (0.8 + rand() * 0.5));
      dummy.updateMatrix();
      rubbleInst.setMatrixAt(placed, dummy.matrix);
      placed++;
    }
  }
  rubbleInst.count = placed;
  rubbleInst.instanceMatrix.needsUpdate = true;
  group.add(rubbleInst);

  return {
    group,
    liveRockMesh,
    sandMesh,
  };
}
