import * as THREE from 'three';
import { TANK } from '../types';

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0.0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

function sdEllipsoidApprox(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number
): number {
  const dx = (px - cx) / rx;
  const dy = (py - cy) / ry;
  const dz = (pz - cz) / rz;
  const k0 = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (k0 < 1e-6) return -Math.min(rx, ry, rz);
  const dx2 = dx / rx;
  const dy2 = dy / ry;
  const dz2 = dz / rz;
  const k1 = Math.sqrt(dx2 * dx2 + dy2 * dy2 + dz2 * dz2);
  return (k0 * (k0 - 1.0)) / Math.max(k1, 1e-5);
}

function sdCapsule(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  r: number
): number {
  const pax = px - ax;
  const pay = py - ay;
  const paz = pz - az;
  const bax = bx - ax;
  const bay = by - ay;
  const baz = bz - az;
  const denom = bax * bax + bay * bay + baz * baz;
  const h = Math.max(0.0, Math.min(1.0, (pax * bax + pay * bay + paz * baz) / Math.max(denom, 1e-6)));
  const dx = pax - bax * h;
  const dy = pay - bay * h;
  const dz = paz - baz * h;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
}

/** Fast deterministic 3D calcareous gyroid + FBM porosity noise */
function calcareousPorosity(x: number, y: number, z: number): number {
  // Macro rock strata & shelves (stronger horizontal layering typical of reef limestone!)
  const strata = Math.sin(y * 19.5 + Math.sin(x * 5.2 + z * 4.7) * 1.4) * 0.017;
  // Medium gyroidal reef rock pockets & overhangs
  const gx = x * 7.8;
  const gy = y * 9.2;
  const gz = z * 7.8;
  const gyroid1 = (Math.sin(gx) * Math.cos(gy) + Math.sin(gy) * Math.cos(gz) + Math.sin(gz) * Math.cos(gx)) * 0.023;
  // Finer porous reef erosion
  const fx = x * 17.5 + 1.3;
  const fy = y * 19.0 - 0.7;
  const fz = z * 17.5 + 2.1;
  const gyroid2 = (Math.sin(fx) * Math.cos(fy) + Math.sin(fy) * Math.cos(fz) + Math.sin(fz) * Math.cos(fx)) * 0.010;
  return strata + gyroid1 + gyroid2;
}

/**
 * Signed Distance Field of the Two-Island Reef Aquascape (< 0 inside solid live rock, > 0 in water).
 * Shared by Marching Cubes rock builder, coral surface root snapping, and O(1) fish obstacle avoidance.
 */
export function evalReefRockSDF(x: number, y: number, z: number): number {
  // --- ISLAND 1 (Left-Center Main Reef Bommi + Grand Swim-Through Arch) ---
  let d = sdEllipsoidApprox(x, y, z, -0.62, -0.25, -0.06, 0.36, 0.24, 0.28);
  // Upper sunlit Acropora plateau on left island
  d = smin(d, sdEllipsoidApprox(x, y, z, -0.58, -0.02, -0.10, 0.24, 0.13, 0.20), 0.11);
  // Forward anemone cradle terrace at (-0.48, -0.16, 0.17)
  d = smin(d, sdEllipsoidApprox(x, y, z, -0.47, -0.24, 0.17, 0.22, 0.15, 0.18), 0.09);
  // Sweeping reef arch bridge reaching toward center-left
  d = smin(d, sdCapsule(x, y, z, -0.46, -0.05, -0.06, 0.04, -0.14, -0.03, 0.135), 0.10);
  // Central-left anchor pillar supporting the arch
  d = smin(d, sdEllipsoidApprox(x, y, z, 0.07, -0.30, -0.02, 0.19, 0.19, 0.20), 0.09);

  // Carve genuine swim-through tunnel beneath the arch!
  const archTunnel = sdCapsule(x, y, z, -0.21, -0.29, -0.38, -0.19, -0.27, 0.36, 0.145);
  d = smax(d, -archTunnel, 0.065);

  // Carve subtle concave bowl pocket for Bubble-Tip Anemone foot
  const anemonePocket = sdEllipsoidApprox(x, y, z, -0.46, -0.09, 0.17, 0.095, 0.07, 0.095);
  d = smax(d, -anemonePocket, 0.04);

  // --- ISLAND 2 (Right Pinnacle & Cantilevered Montipora Shelves across the Sand Canyon) ---
  let dRight = sdEllipsoidApprox(x, y, z, 0.62, -0.27, 0.02, 0.31, 0.22, 0.25);
  // Cantilevered horizontal coral shelf jutting toward the central canyon
  dRight = smin(dRight, sdEllipsoidApprox(x, y, z, 0.46, -0.09, 0.04, 0.24, 0.085, 0.18), 0.085);
  // Back-right tall SPS pinnacle
  dRight = smin(dRight, sdEllipsoidApprox(x, y, z, 0.70, -0.05, -0.10, 0.18, 0.19, 0.17), 0.09);
  // Fore-right low Zoanthus / Brain-coral boulder
  dRight = smin(dRight, sdEllipsoidApprox(x, y, z, 0.76, -0.35, 0.22, 0.16, 0.12, 0.14), 0.07);

  // Carve overhang grotto under the right shelf
  const rightGrotto = sdCapsule(x, y, z, 0.48, -0.28, -0.25, 0.48, -0.28, 0.32, 0.105);
  dRight = smax(dRight, -rightGrotto, 0.055);

  d = Math.min(d, dRight);

  // Fore-left isolated small rubble/brain-coral outcrop
  const outcrop = sdEllipsoidApprox(x, y, z, -0.18, -0.39, 0.26, 0.13, 0.085, 0.11);
  d = smin(d, outcrop, 0.05);

  // Apply porous calcareous erosion when reasonably near the surface
  if (d < 0.18) {
    d += calcareousPorosity(x, y, z);
  }

  // Keep strictly inside safe tank margins and buried cleanly below sandbed floor
  const bottomCut = TANK.bottomY + 0.04 - y;
  d = smax(d, bottomCut, 0.03);

  return d;
}

export function evalReefSDFGradient(x: number, y: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
  const e = 0.008;
  const dx = evalReefRockSDF(x + e, y, z) - evalReefRockSDF(x - e, y, z);
  const dy = evalReefRockSDF(x, y + e, z) - evalReefRockSDF(x, y - e, z);
  const dz = evalReefRockSDF(x, y, z + e) - evalReefRockSDF(x, y, z - e);
  out.set(dx, dy, dz);
  const len = out.length();
  if (len > 1e-7) {
    out.divideScalar(len);
  } else {
    out.set(0, 1, 0);
  }
  return out;
}

export function evalReefAmbientOcclusion(x: number, y: number, z: number, normal: THREE.Vector3): number {
  let occ = 0.0;
  let weight = 1.0;
  const steps = [0.025, 0.06, 0.11, 0.18];
  for (const dist of steps) {
    const sdf = evalReefRockSDF(x + normal.x * dist, y + normal.y * dist, z + normal.z * dist);
    occ += Math.max(0.0, dist - sdf) * weight;
    weight *= 0.65;
  }
  return THREE.MathUtils.clamp(1.0 - occ * 3.4, 0.18, 1.0);
}

/** Current-sculpted Aragonite sandbed elevation */
export function evalSandHeight(x: number, z: number): number {
  // Gentle current ripples + subtle banking up around the two rock islands
  const ripples =
    Math.sin(x * 11.5 + z * 4.2) * 0.007 +
    Math.cos(z * 16.0 - x * 3.5) * 0.0045 +
    Math.sin((x - z) * 26.0) * 0.0018;
  const leftMound = Math.exp(-((x + 0.52) ** 2 / 0.35 + z ** 2 / 0.20)) * 0.042;
  const rightMound = Math.exp(-((x - 0.60) ** 2 / 0.28 + z ** 2 / 0.18)) * 0.038;
  const canyonDip = -Math.exp(-((x - 0.22) ** 2 / 0.045)) * 0.018;
  return TANK.sandMeanY + ripples + leftMound + rightMound + canyonDip;
}

/**
 * Projects an approximate 3D seed point onto the exact SDF=0 live-rock surface
 * and returns both the anchored position (slightly embedded by `embedDepth`) and surface normal.
 */
export function snapToRockSurface(
  seed: THREE.Vector3,
  embedDepth = 0.008
): { position: THREE.Vector3; normal: THREE.Vector3 } {
  const p = seed.clone();
  const grad = new THREE.Vector3();
  for (let i = 0; i < 14; i++) {
    const d = evalReefRockSDF(p.x, p.y, p.z);
    evalReefSDFGradient(p.x, p.y, p.z, grad);
    if (Math.abs(d) < 0.0015) break;
    p.addScaledVector(grad, -d * 0.85);
  }
  evalReefSDFGradient(p.x, p.y, p.z, grad);
  p.addScaledVector(grad, -embedDepth);
  return { position: p, normal: grad };
}
