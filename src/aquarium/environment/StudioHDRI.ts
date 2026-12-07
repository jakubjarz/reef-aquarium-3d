import * as THREE from 'three';

/**
 * Generates a high-dynamic-range (Float32) procedural studio + overhead Reef LED
 * environment map via PMREMGenerator so OptiWhite glass edges, wet fish mucus,
 * and water ripples exhibit realistic crisp specular highlights against an OLED-black room.
 */
export function createReefStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const width = 256;
  const height = 128;
  const data = new Float32Array(width * height * 4);

  for (let y = 0; y < height; y++) {
    const v = y / (height - 1); // 0 = top zenith (+Y), 1 = bottom nadir (-Y)
    const theta = v * Math.PI;
    const sinTheta = Math.sin(theta);
    const cosTheta = Math.cos(theta);

    for (let x = 0; x < width; x++) {
      const u = x / width;
      const phi = u * Math.PI * 2.0;

      const dx = -sinTheta * Math.sin(phi);
      const dy = cosTheta;
      const dz = -sinTheta * Math.cos(phi);

      // Base pitch-dark modern room ambient
      let r = 0.012;
      let g = 0.018;
      let b = 0.030;

      // Overhead twin-puck Reef LED light fixture (zenith dy > 0.78)
      if (dy > 0.65) {
        const puck1 = Math.exp(-((dx - 0.24) ** 2 + (dz - 0.06) ** 2) / 0.022);
        const puck2 = Math.exp(-((dx + 0.24) ** 2 + (dz - 0.06) ** 2) / 0.022);
        const strip = Math.exp(-(dx * dx) / 0.22) * Math.exp(-(dz * dz) / 0.045) * Math.pow(Math.max(dy, 0), 4.0);
        const ledPower = (puck1 + puck2) * 11.5 + strip * 3.2;
        r += ledPower * 0.78;
        g += ledPower * 0.94;
        b += ledPower * 1.25;
      }

      // Subtle architectural room window reflection far in front (+Z) for authentic glass Fresnel cue
      const frontWindow =
        Math.exp(-((dx - 0.38) ** 2) / 0.12) *
        Math.exp(-((dy - 0.12) ** 2) / 0.06) *
        Math.max(dz, 0.0);
      r += frontWindow * 0.14;
      g += frontWindow * 0.17;
      b += frontWindow * 0.22;

      // Soft turquoise bounce from illuminated sandbed below
      if (dy < 0.0) {
        const bounce = Math.pow(-dy, 1.5) * 0.22;
        r += bounce * 0.25;
        g += bounce * 0.68;
        b += bounce * 0.92;
      }

      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 1.0;
    }
  }

  const equirect = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  equirect.mapping = THREE.EquirectangularReflectionMapping;
  equirect.needsUpdate = true;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envRT = pmrem.fromEquirectangular(equirect);

  equirect.dispose();
  pmrem.dispose();

  return envRT.texture;
}
