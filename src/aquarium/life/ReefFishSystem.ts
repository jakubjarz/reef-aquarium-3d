import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { evalReefRockSDF, evalReefSDFGradient, evalSandHeight } from '../hardscape/ReefSDF';
import { enhanceUnderwaterPBRMaterial } from '../shaders/underwaterGLSL';
import { TANK, type FocusTarget, type ReefSharedUniforms } from '../types';

type FishBehaviorRole = 'clownfish' | 'cruiser' | 'grazer' | 'chromis';

interface FishAgent {
  id: string;
  label: string;
  role: FishBehaviorRole;
  mesh: THREE.Mesh;
  collider: THREE.Mesh;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  forward: THREE.Vector3;
  waypoint: THREE.Vector3;
  waypointTimer: number;
  baseSpeed: number;
  bodyLength: number;
  swimPhase: THREE.IUniform<number>;
  swimAmp: THREE.IUniform<number>;
  turnBend: THREE.IUniform<number>;
  smoothedTurn: number;
}

export interface ReefFishHandles {
  group: THREE.Group;
  focusTargets: FocusTarget[];
  pickables: THREE.Object3D[];
  update: (dt: number, elapsed: number) => void;
}

export async function buildReefFishSystem(
  shared: ReefSharedUniforms,
  anemoneHome: THREE.Vector3,
  onProgress?: (fraction: number, label: string) => void
): Promise<ReefFishHandles> {
  const group = new THREE.Group();
  group.name = 'ReefFishPopulation';

  const loader = new GLTFLoader();
  onProgress?.(0.75, 'Wpuszczanie błazenków, pokolców i ławicy chromisów…');

  const [clownGltf, blueTangGltf, yellowTangGltf, chromisGltf] = await Promise.all([
    loader.loadAsync('./models/clownfish.glb'),
    loader.loadAsync('./models/blue_tang.glb'),
    loader.loadAsync('./models/yellow_tang.glb'),
    loader.loadAsync('./models/chromis.glb'),
  ]);

  const extractTemplate = (sceneRoot: THREE.Group): THREE.Mesh => {
    let found: THREE.Mesh | null = null;
    sceneRoot.traverse((obj) => {
      if (!found && (obj as THREE.Mesh).isMesh) found = obj as THREE.Mesh;
    });
    if (!found) throw new Error('Fish GLB missing mesh');
    return found;
  };

  const tplClown = extractTemplate(clownGltf.scene);
  const tplBlueTang = extractTemplate(blueTangGltf.scene);
  const tplYellowTang = extractTemplate(yellowTangGltf.scene);
  const tplChromis = extractTemplate(chromisGltf.scene);

  const agents: FishAgent[] = [];
  const focusTargets: FocusTarget[] = [];
  const pickables: THREE.Object3D[] = [];

  const createAnimatedFishMesh = (
    template: THREE.Mesh,
    scaleLength: number,
    iridescenceAmount: number
  ): {
    mesh: THREE.Mesh;
    swimPhase: THREE.IUniform<number>;
    swimAmp: THREE.IUniform<number>;
    turnBend: THREE.IUniform<number>;
  } => {
    const srcMat = template.material as THREE.MeshStandardMaterial;
    const swimPhase: THREE.IUniform<number> = { value: Math.random() * Math.PI * 2 };
    const swimAmp: THREE.IUniform<number> = { value: 0.055 };
    const turnBend: THREE.IUniform<number> = { value: 0.0 };

    const fishMat = new THREE.MeshPhysicalMaterial({
      map: srcMat.map,
      normalMap: srcMat.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: srcMat.roughnessMap,
      metalnessMap: srcMat.metalnessMap,
      roughness: 0.22,
      metalness: 0.18,
      clearcoat: 0.68,
      clearcoatRoughness: 0.12,
      iridescence: iridescenceAmount,
      iridescenceIOR: 1.38,
      side: THREE.DoubleSide,
    });

    enhanceUnderwaterPBRMaterial(fishMat, shared, {
      sssStrength: 0.42,
      sssColor: new THREE.Color(0xff9d5c),
      causticsMultiplier: 1.15,
      extraUniforms: {
        uSwimPhase: swimPhase,
        uSwimAmp: swimAmp,
        uTurnBend: turnBend,
      },
      customVertexHeader: /* glsl */ `
        uniform float uSwimPhase;
        uniform float uSwimAmp;
        uniform float uTurnBend;
      `,
      customVertexTransform: /* glsl */ `
        // Standardized fish coordinates: Nose = +0.48 (+Z), Caudal tip = -0.50 (-Z)
        float bodyT = clamp((0.44 - position.z) / 0.94, 0.0, 1.0);
        float tailEnvelope = bodyT * bodyT;

        // Travelling carangiform / subcarangiform propulsion wave increasing toward caudal fin
        float wave = sin(uSwimPhase - bodyT * 5.6) * tailEnvelope * uSwimAmp;
        // Smooth spine curvature when banking into turns
        float turnOffset = uTurnBend * tailEnvelope * 0.22;

        transformed.x += wave + turnOffset;

        // Articulated pectoral fin flutter (lateral x > 0.045 near anterior torso)
        float isPectoral = step(0.052, abs(position.x)) * step(-0.02, position.z) * step(position.z, 0.30);
        if (isPectoral > 0.5) {
          float pecDist = clamp((abs(position.x) - 0.052) / 0.12, 0.0, 1.0);
          float sideSign = sign(position.x);
          float flap = sin(uSwimPhase * 1.35 + sideSign * 0.6) * 0.032 * pecDist;
          transformed.z += flap;
          transformed.y += flap * 0.45;
        }
      `,
    });

    const mesh = new THREE.Mesh(template.geometry, fishMat);
    mesh.scale.setScalar(scaleLength);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    return { mesh, swimPhase, swimAmp, turnBend };
  };

  const spawnFish = (
    id: string,
    label: string,
    role: FishBehaviorRole,
    template: THREE.Mesh,
    bodyLength: number,
    startPos: THREE.Vector3,
    baseSpeed: number,
    iridescence: number,
    registerMacro: boolean
  ) => {
    const { mesh, swimPhase, swimAmp, turnBend } = createAnimatedFishMesh(template, bodyLength, iridescence);
    mesh.position.copy(startPos);
    group.add(mesh);

    const collider = new THREE.Mesh(
      new THREE.SphereGeometry(Math.max(bodyLength * 0.62, 0.055), 8, 8),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    collider.position.copy(startPos);
    group.add(collider);

    const agent: FishAgent = {
      id,
      label,
      role,
      mesh,
      collider,
      position: startPos.clone(),
      velocity: new THREE.Vector3((Math.random() - 0.5) * 0.2, 0, (Math.random() - 0.5) * 0.1),
      forward: new THREE.Vector3(1, 0, 0),
      waypoint: startPos.clone(),
      waypointTimer: Math.random() * 1.5,
      baseSpeed,
      bodyLength,
      swimPhase,
      swimAmp,
      turnBend,
      smoothedTurn: 0,
    };
    agents.push(agent);

    if (registerMacro) {
      const target: FocusTarget = {
        id,
        label,
        getWorldPosition: (out) => out.copy(agent.position),
        preferredDistance: Math.max(bodyLength * 2.35, 0.22),
      };
      focusTargets.push(target);
      collider.userData.focusTarget = target;
      pickables.push(collider);
    }
  };

  // 1. Symbiotic Clownfish Pair (Female + Male nestled at the Rose Bubble-Tip Anemone!)
  spawnFish(
    'clownfish-female',
    'Błazenek okoniowy · Amphiprion ocellaris',
    'clownfish',
    tplClown,
    0.115,
    anemoneHome.clone().add(new THREE.Vector3(0.03, 0.05, 0.06)),
    0.13,
    0.35,
    true
  );
  spawnFish(
    'clownfish-male',
    'Błazenek okoniowy (para)',
    'clownfish',
    tplClown,
    0.088,
    anemoneHome.clone().add(new THREE.Vector3(-0.05, 0.06, 0.05)),
    0.145,
    0.35,
    true
  );

  // 2. Regal Blue Tang (Paracanthurus hepatus — active reef cruiser)
  spawnFish(
    'blue-tang',
    'Pokolec królewski · Paracanthurus hepatus',
    'cruiser',
    tplBlueTang,
    0.175,
    new THREE.Vector3(0.18, 0.08, 0.22),
    0.26,
    0.48,
    true
  );

  // 3. Hawaiian Yellow Tang (Zebrasoma flavescens — graceful reef rock grazer)
  spawnFish(
    'yellow-tang',
    'Pokolec żółty · Zebrasoma flavescens',
    'grazer',
    tplYellowTang,
    0.155,
    new THREE.Vector3(0.42, -0.02, 0.25),
    0.20,
    0.32,
    true
  );

  // 4. Shimmering Shoal of 9 Blue-Green Chromis (Chromis viridis)
  for (let i = 0; i < 9; i++) {
    const start = new THREE.Vector3(
      -0.15 + (Math.random() - 0.5) * 0.45,
      0.18 + (Math.random() - 0.5) * 0.14,
      0.08 + (Math.random() - 0.5) * 0.25
    );
    spawnFish(
      `chromis-${i}`,
      'Chromis błękitny · Ławica rafowa',
      'chromis',
      tplChromis,
      0.068 + (i % 3) * 0.006,
      start,
      0.24,
      0.78,
      i === 0
    );
  }

  // Scratch vectors to prevent GC allocations during 60 FPS loop on iPhone 15
  const steer = new THREE.Vector3();
  const toGoal = new THREE.Vector3();
  const sdfGrad = new THREE.Vector3();
  const sepForce = new THREE.Vector3();
  const alignForce = new THREE.Vector3();
  const cohCenter = new THREE.Vector3();
  const diff = new THREE.Vector3();
  const lookMat = new THREE.Matrix4();
  const targetQuat = new THREE.Quaternion();
  const upVec = new THREE.Vector3(0, 1, 0);
  const shoalAttractor = new THREE.Vector3(0, 0.20, 0.10);

  const pickNextWaypoint = (agent: FishAgent, elapsed: number) => {
    if (agent.role === 'clownfish') {
      // Hover & weave affectionately within 18 cm of their host Bubble-Tip Anemone!
      const angle = Math.random() * Math.PI * 2;
      const rad = 0.04 + Math.random() * 0.13;
      agent.waypoint.set(
        anemoneHome.x + Math.cos(angle) * rad,
        anemoneHome.y + 0.03 + Math.random() * 0.11,
        anemoneHome.z + 0.02 + Math.sin(angle) * rad * 0.85
      );
      agent.waypointTimer = 1.6 + Math.random() * 2.2;
    } else if (agent.role === 'cruiser') {
      // Cruise across full aquarium width, including threading the central canyon & arch!
      const lanes = [
        new THREE.Vector3(-0.78, 0.12, 0.26),
        new THREE.Vector3(-0.20, -0.22, 0.02), // right through the grand reef arch!
        new THREE.Vector3(0.24, -0.05, 0.24),
        new THREE.Vector3(0.82, 0.10, 0.20),
        new THREE.Vector3(0.15, 0.18, -0.24),
        new THREE.Vector3(-0.55, 0.20, -0.22),
      ];
      const pick = lanes[Math.floor(Math.random() * lanes.length)];
      agent.waypoint.copy(pick).add(
        new THREE.Vector3((Math.random() - 0.5) * 0.18, (Math.random() - 0.5) * 0.08, (Math.random() - 0.5) * 0.12)
      );
      agent.waypointTimer = 3.2 + Math.random() * 2.8;
    } else if (agent.role === 'grazer') {
      agent.waypoint.set(
        (Math.random() - 0.5) * 1.75,
        -0.18 + Math.random() * 0.34,
        -0.25 + Math.random() * 0.58
      );
      agent.waypointTimer = 3.5 + Math.random() * 3.0;
    } else {
      agent.waypoint.copy(shoalAttractor);
      agent.waypointTimer = 1.2 + (elapsed % 0.7);
    }
  };

  const update = (dt: number, elapsed: number) => {
    const clampedDt = Math.min(dt, 0.05);

    // Slowly meandering figure-8 attractor for the upper-reef Chromis school
    shoalAttractor.set(
      Math.sin(elapsed * 0.26) * 0.72,
      0.16 + Math.sin(elapsed * 0.43) * 0.09,
      0.06 + Math.sin(elapsed * 0.52) * 0.24
    );

    // Slow down fish metabolism slightly during deep moonlight
    const lightActivity = 0.58 + 0.42 * Math.min(1.0, shared.uWhiteLevel.value + shared.uActinicLevel.value * 0.8);

    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      a.waypointTimer -= clampedDt;
      if (a.waypointTimer <= 0 || a.position.distanceToSquared(a.waypoint) < 0.014) {
        pickNextWaypoint(a, elapsed);
      }

      steer.set(0, 0, 0);

      if (a.role === 'chromis') {
        // Boids schooling forces among Chromis peers
        sepForce.set(0, 0, 0);
        alignForce.set(0, 0, 0);
        cohCenter.set(0, 0, 0);
        let neighbors = 0;

        for (let j = 0; j < agents.length; j++) {
          if (i === j || agents[j].role !== 'chromis') continue;
          const b = agents[j];
          diff.subVectors(a.position, b.position);
          const dSq = diff.lengthSq();
          if (dSq < 0.14 && dSq > 1e-6) {
            const d = Math.sqrt(dSq);
            if (d < 0.125) {
              sepForce.addScaledVector(diff, (0.125 - d) / (d * 0.125));
            }
            alignForce.add(b.velocity);
            cohCenter.add(b.position);
            neighbors++;
          }
        }

        if (neighbors > 0) {
          alignForce.divideScalar(neighbors);
          cohCenter.divideScalar(neighbors).sub(a.position);
          steer.addScaledVector(sepForce, 1.35);
          steer.addScaledVector(alignForce, 0.75);
          steer.addScaledVector(cohCenter, 0.95);
        }
        toGoal.subVectors(shoalAttractor, a.position);
        steer.addScaledVector(toGoal, 0.85);
      } else {
        toGoal.subVectors(a.waypoint, a.position);
        const dist = toGoal.length();
        if (dist > 1e-4) {
          toGoal.divideScalar(dist);
          steer.addScaledVector(toGoal, a.role === 'clownfish' ? 1.15 : 0.95);
        }

        // Gentle peer personal space so big tangs don't overlap
        for (let j = 0; j < agents.length; j++) {
          if (i === j) continue;
          diff.subVectors(a.position, agents[j].position);
          const d = diff.length();
          const minSep = (a.bodyLength + agents[j].bodyLength) * 0.65;
          if (d < minSep && d > 1e-5) {
            steer.addScaledVector(diff, ((minSep - d) / d) * 1.8);
          }
        }
      }

      // Subtle wavemaker surge drift
      steer.x += Math.sin(shared.uFlowPhase.value * 1.1 + i) * 0.06 * shared.uFlowStrength.value;

      // O(1) Live-Rock SDF Obstacle Avoidance (Clownfish are immune closer to their host anemone!)
      const rockClearance = a.role === 'clownfish' ? 0.055 : a.bodyLength * 0.58 + 0.065;
      const sdf = evalReefRockSDF(a.position.x, a.position.y, a.position.z);
      if (sdf < rockClearance) {
        evalReefSDFGradient(a.position.x, a.position.y, a.position.z, sdfGrad);
        const urgency = (rockClearance - sdf) / rockClearance;
        steer.addScaledVector(sdfGrad, urgency * urgency * 5.2 + 0.8);
      }

      // Look-ahead SDF probe along forward vector to steer around arches gracefully
      const probeDist = a.bodyLength * 0.75;
      const sdfAhead = evalReefRockSDF(
        a.position.x + a.forward.x * probeDist,
        a.position.y + a.forward.y * probeDist,
        a.position.z + a.forward.z * probeDist
      );
      if (sdfAhead < rockClearance * 0.85) {
        evalReefSDFGradient(
          a.position.x + a.forward.x * probeDist,
          a.position.y + a.forward.y * probeDist,
          a.position.z + a.forward.z * probeDist,
          sdfGrad
        );
        steer.addScaledVector(sdfGrad, 2.4);
      }

      // Soft repulsion from OptiWhite tank walls, water surface, and aragonite sandbed
      const marginX = TANK.halfW - a.bodyLength * 0.65 - 0.06;
      const marginZ = TANK.halfD - a.bodyLength * 0.65 - 0.06;
      const topLimit = TANK.waterLevel - 0.075;
      const floorLimit = evalSandHeight(a.position.x, a.position.z) + a.bodyLength * 0.34 + 0.03;

      if (a.position.x > marginX) steer.x -= (a.position.x - marginX) * 14.0;
      if (a.position.x < -marginX) steer.x -= (a.position.x + marginX) * 14.0;
      if (a.position.z > marginZ) steer.z -= (a.position.z - marginZ) * 14.0;
      if (a.position.z < -marginZ) steer.z -= (a.position.z + marginZ) * 14.0;
      if (a.position.y > topLimit) steer.y -= (a.position.y - topLimit) * 16.0;
      if (a.position.y < floorLimit) steer.y += (floorLimit - a.position.y) * 16.0;

      // Keep vertical pitch natural (fish swim mostly horizontally, not vertically)
      steer.y *= 0.62;

      a.velocity.addScaledVector(steer, clampedDt * 1.9);
      const targetSpeed = a.baseSpeed * lightActivity;
      const curSpeed = a.velocity.length();
      const maxSpeed = targetSpeed * 1.45;
      const minSpeed = targetSpeed * 0.45;
      if (curSpeed > maxSpeed) {
        a.velocity.multiplyScalar(maxSpeed / curSpeed);
      } else if (curSpeed < minSpeed && curSpeed > 1e-5) {
        a.velocity.multiplyScalar(THREE.MathUtils.lerp(curSpeed, minSpeed, clampedDt * 3.0) / curSpeed);
      }

      a.position.addScaledVector(a.velocity, clampedDt);

      // Clamp strictly inside tank glass & above sandbed
      a.position.x = THREE.MathUtils.clamp(a.position.x, -TANK.halfW + 0.07, TANK.halfW - 0.07);
      a.position.z = THREE.MathUtils.clamp(a.position.z, -TANK.halfD + 0.07, TANK.halfD - 0.07);
      a.position.y = THREE.MathUtils.clamp(a.position.y, floorLimit - 0.015, TANK.waterLevel - 0.05);

      // Smooth orientation (+Z of fish mesh points forward!)
      if (a.velocity.lengthSq() > 1e-5) {
        const prevFwdX = a.forward.x;
        const prevFwdZ = a.forward.z;
        toGoal.copy(a.velocity).normalize();
        toGoal.y = THREE.MathUtils.clamp(toGoal.y, -0.38, 0.38);
        toGoal.normalize();
        a.forward.lerp(toGoal, 1.0 - Math.exp(-clampedDt * 6.5)).normalize();

        // Signed lateral yaw rate drives organic spine bend into the turn
        const crossY = prevFwdX * a.forward.z - prevFwdZ * a.forward.x;
        const rawTurn = THREE.MathUtils.clamp(crossY / Math.max(clampedDt, 0.008) * 0.22, -1.0, 1.0);
        a.smoothedTurn = THREE.MathUtils.lerp(a.smoothedTurn, rawTurn, 1.0 - Math.exp(-clampedDt * 8.0));
        a.turnBend.value = a.smoothedTurn;

        // Object3D lookAt aligns +Z toward target when looking from origin to +forward!
        lookMat.lookAt(a.forward, new THREE.Vector3(0, 0, 0), upVec);
        targetQuat.setFromRotationMatrix(lookMat);
        a.mesh.quaternion.slerp(targetQuat, 1.0 - Math.exp(-clampedDt * 9.0));
      }

      a.mesh.position.copy(a.position);
      a.collider.position.copy(a.position);

      // Advance tail propulsion wave proportional to real swimming velocity
      const speedNorm = a.velocity.length() / Math.max(a.baseSpeed, 0.05);
      const freq = a.role === 'clownfish' ? 11.5 : a.role === 'chromis' ? 14.0 : 9.2;
      a.swimPhase.value += clampedDt * freq * (0.48 + 0.72 * speedNorm);
      a.swimAmp.value = (a.role === 'clownfish' ? 0.072 : 0.052) * (0.65 + 0.45 * Math.min(speedNorm, 1.5));
    }
  };

  return {
    group,
    focusTargets,
    pickables,
    update,
  };
}
