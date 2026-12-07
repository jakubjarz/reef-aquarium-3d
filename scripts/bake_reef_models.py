#!/usr/bin/env python3
"""
Offline PBR glTF 2.0 (.glb) Asset Baker & PWA Icon Processor
Generates anatomically sculpted reef fish and morphogenesis-based stony corals
with embedded high-resolution Albedo, Normal, Roughness/Metallic, and Actinic Fluorescence maps.
All fish are standardized: Nose = +Z, Tail = -Z, Dorsal = +Y, Length = 1.0.
"""

import io
import json
import math
import os
import struct
import numpy as np
from PIL import Image, ImageFilter

PROJECT_ROOT = "/home/antigravity/reef-aquarium-3d"
PUBLIC_DIR = os.path.join(PROJECT_ROOT, "public")
MODELS_DIR = os.path.join(PUBLIC_DIR, "models")
ICON_SRC = "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/18a584a6-5dac-4452-bc6d-348a9e6d5a42/reef_pwa_icon_1796679279578.jpg"


def process_pwa_icons() -> None:
    os.makedirs(PUBLIC_DIR, exist_ok=True)
    if not os.path.exists(ICON_SRC):
        return
    img = Image.open(ICON_SRC).convert("RGB")
    w, h = img.size
    # Crop 9% inward to eliminate any rounded white corner border from generation,
    # keeping pure pitch-black #000000 OLED background to the edges.
    margin_x = int(w * 0.09)
    margin_y = int(h * 0.09)
    cropped = img.crop((margin_x, margin_y, w - margin_x, h - margin_y))

    for filename, size in [
        ("apple-touch-icon.png", 180),
        ("icon-192.png", 192),
        ("icon-512.png", 512),
        ("favicon.png", 64),
    ]:
        resized = cropped.resize((size, size), Image.Resampling.LANCZOS)
        resized.save(os.path.join(PUBLIC_DIR, filename), format="PNG", optimize=True)
    print("Generated iPhone PWA icons.")


def image_to_png_bytes(arr: np.ndarray) -> bytes:
    arr_u8 = np.clip(arr, 0, 255).astype(np.uint8)
    img = Image.fromarray(arr_u8)
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def height_to_normal_map(height: np.ndarray, strength: float = 2.5) -> np.ndarray:
    """Convert float heightfield [0..1] into tangent-space RGB normal map [0..255]."""
    dy, dx = np.gradient(height.astype(np.float32))
    nx = -dx * strength
    ny = -dy * strength
    nz = np.ones_like(nx)
    length = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-8
    nx /= length
    ny /= length
    nz /= length
    rgb = np.stack([(nx * 0.5 + 0.5) * 255.0, (ny * 0.5 + 0.5) * 255.0, (nz * 0.5 + 0.5) * 255.0], axis=-1)
    return rgb


def compute_vertex_normals(positions: np.ndarray, indices: np.ndarray) -> np.ndarray:
    normals = np.zeros_like(positions, dtype=np.float32)
    tris = indices.reshape(-1, 3)
    v0 = positions[tris[:, 0]]
    v1 = positions[tris[:, 1]]
    v2 = positions[tris[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    np.add.at(normals, tris[:, 0], fn)
    np.add.at(normals, tris[:, 1], fn)
    np.add.at(normals, tris[:, 2], fn)
    lens = np.linalg.norm(normals, axis=1, keepdims=True)
    normals = np.where(lens > 1e-8, normals / np.maximum(lens, 1e-8), np.array([0.0, 1.0, 0.0], dtype=np.float32))
    return normals.astype(np.float32)


def export_glb(
    filepath: str,
    positions: np.ndarray,
    normals: np.ndarray,
    uvs: np.ndarray,
    indices: np.ndarray,
    albedo_png: bytes,
    normal_png: bytes,
    orm_png: bytes,
    emissive_png: bytes | None = None,
    alpha_mode: str = "OPAQUE",
    double_sided: bool = False,
) -> None:
    """Write a self-contained binary glTF 2.0 (.glb) file with embedded PBR PNG textures."""
    pos_f32 = positions.astype(np.float32)
    norm_f32 = normals.astype(np.float32)
    uv_f32 = uvs.astype(np.float32)
    use_u32 = len(pos_f32) > 65535
    idx_arr = indices.astype(np.uint32 if use_u32 else np.uint16).ravel()

    chunks: list[bytes] = []
    buffer_views = []

    def add_view(raw: bytes, target: int | None = None) -> int:
        offset = sum(len(c) for c in chunks)
        pad = (4 - (len(raw) % 4)) % 4
        chunks.append(raw + (b"\x00" * pad))
        view = {"buffer": 0, "byteOffset": offset, "byteLength": len(raw)}
        if target is not None:
            view["target"] = target
        buffer_views.append(view)
        return len(buffer_views) - 1

    pos_view = add_view(pos_f32.tobytes(), 34962)
    norm_view = add_view(norm_f32.tobytes(), 34962)
    uv_view = add_view(uv_f32.tobytes(), 34962)
    idx_view = add_view(idx_arr.tobytes(), 34963)

    images_png = [albedo_png, normal_png, orm_png]
    if emissive_png is not None:
        images_png.append(emissive_png)

    img_views = [add_view(png) for png in images_png]
    bin_blob = b"".join(chunks)

    pos_min = pos_f32.min(axis=0).tolist()
    pos_max = pos_f32.max(axis=0).tolist()

    material: dict = {
        "name": "ReefPBRMaterial",
        "doubleSided": double_sided,
        "alphaMode": alpha_mode,
        "pbrMetallicRoughness": {
            "baseColorTexture": {"index": 0},
            "metallicRoughnessTexture": {"index": 2},
            "metallicFactor": 1.0,
            "roughnessFactor": 1.0,
        },
        "normalTexture": {"index": 1, "scale": 1.0},
    }
    if alpha_mode == "MASK":
        material["alphaCutoff"] = 0.35
    if emissive_png is not None:
        material["emissiveTexture"] = {"index": 3}
        material["emissiveFactor"] = [1.0, 1.0, 1.0]

    gltf = {
        "asset": {"version": "2.0", "generator": "ReefAquarium3D-PBR-Baker"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": os.path.splitext(os.path.basename(filepath))[0]}],
        "meshes": [
            {
                "primitives": [
                    {
                        "attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2},
                        "indices": 3,
                        "material": 0,
                    }
                ]
            }
        ],
        "materials": [material],
        "textures": [{"sampler": 0, "source": i} for i in range(len(images_png))],
        "images": [{"bufferView": v, "mimeType": "image/png"} for v in img_views],
        "samplers": [
            {
                "magFilter": 9729,
                "minFilter": 9987,
                "wrapS": 10497,
                "wrapT": 10497,
            }
        ],
        "accessors": [
            {
                "bufferView": pos_view,
                "componentType": 5126,
                "count": len(pos_f32),
                "type": "VEC3",
                "min": pos_min,
                "max": pos_max,
            },
            {
                "bufferView": norm_view,
                "componentType": 5126,
                "count": len(norm_f32),
                "type": "VEC3",
            },
            {
                "bufferView": uv_view,
                "componentType": 5126,
                "count": len(uv_f32),
                "type": "VEC2",
            },
            {
                "bufferView": idx_view,
                "componentType": 5125 if use_u32 else 5123,
                "count": len(idx_arr),
                "type": "SCALAR",
            },
        ],
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_blob)}],
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_pad = (4 - (len(json_bytes) % 4)) % 4
    json_chunk = json_bytes + (b" " * json_pad)

    total_len = 12 + 8 + len(json_chunk) + 8 + len(bin_blob)
    with open(filepath, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_len))
        f.write(struct.pack("<II", len(json_chunk), 0x4E4F534A))
        f.write(json_chunk)
        f.write(struct.pack("<II", len(bin_blob), 0x004E4942))
        f.write(bin_blob)

    size_kb = os.path.getsize(filepath) / 1024.0
    print(f"Exported {os.path.basename(filepath)}: {len(pos_f32)} verts, {len(idx_arr)//3} tris, {size_kb:.1f} KB")


# ============================================================================
# 1. ANATOMICAL REEF FISH SCULPTOR & PBR TEXTURE BAKER
# ============================================================================

def build_fish_mesh(
    body_height_fn,
    body_width_fn,
    dorsal_fn,
    anal_fn,
    caudal_profile_fn,
    pectoral_size=(0.14, 0.085),
    eye_pos=(0.33, 0.055),
    eye_radius=0.036,
):
    """
    Build a high-resolution anatomical reef fish mesh with UV atlas:
    - UV region [0.0..1.0, 0.0..0.68]: Lateral body map (u = nose->tail [0..1], v = belly->dorsal [0..0.68])
    - UV region [0.0..0.5, 0.70..0.98]: Dorsal / Anal / Caudal rayed fins
    - UV region [0.52..0.82, 0.70..0.98]: Pectoral fins
    - UV region [0.84..0.99, 0.70..0.98]: Glossy 3D hemispherical eyeballs
    Orientation: Nose = +Z (+0.5), Tail tip = -Z (-0.5), Dorsal = +Y.
    """
    pos_list = []
    uv_list = []
    idx_list = []

    # --- A. Smooth Body Loft (Nose z=+0.50 to Caudal Peduncle z=-0.28) ---
    n_len = 56
    n_ring = 36
    z_body = np.linspace(0.48, -0.28, n_len)
    base_idx = 0

    for i, z in enumerate(z_body):
        # s = 0 at nose (+0.48), s = 1 at peduncle (-0.28)
        s = i / (n_len - 1)
        h_top, h_bot = body_height_fn(s)
        w_half = body_width_fn(s)

        for j in range(n_ring + 1):
            theta = (j / n_ring) * 2.0 * math.pi  # 0 = top dorsal, pi = bottom belly
            cy = math.cos(theta)
            sx = math.sin(theta)
            y = cy * (h_top if cy >= 0 else h_bot)
            # Subtle anatomical lateral flattening near dorsal/ventral ridges
            pinch = 0.84 + 0.16 * (1.0 - abs(cy) ** 2.2)
            x = sx * w_half * pinch

            # Subtle gill operculum indentation around s ~ 0.24
            gill_dist = abs(s - 0.24)
            if gill_dist < 0.035 and abs(cy) < 0.68:
                x *= 0.94 + 0.06 * (gill_dist / 0.035)

            pos_list.append([x, y, z])
            # Lateral projection UV so markings match cleanly on left & right flanks
            u_tex = np.clip((0.48 - z) / 0.98, 0.01, 0.99)
            v_norm = (cy * 0.5 + 0.5)  # 0 belly -> 1 dorsal
            v_tex = 0.02 + v_norm * 0.64
            uv_list.append([u_tex, v_tex])

    stride = n_ring + 1
    for i in range(n_len - 1):
        for j in range(n_ring):
            a = base_idx + i * stride + j
            b = a + stride
            c = b + 1
            d = a + 1
            idx_list.extend([a, b, d, b, c, d])

    def append_double_sided_fin(grid_pts: np.ndarray, uv_box: tuple[float, float, float, float], thickness: float = 0.0035):
        """Create thin 2-sided volumetric fin ribbon so lighting & normals work accurately on both sides."""
        rows, cols, _ = grid_pts.shape
        u0, v0, u1, v1 = uv_box
        for side in (1.0, -1.0):
            start = len(pos_list)
            for r in range(rows):
                vr = r / max(rows - 1, 1)
                for c in range(cols):
                    uc = c / max(cols - 1, 1)
                    pt = grid_pts[r, c].copy()
                    # Taper thickness to razor-thin margin at vr=1
                    pt[0] += side * thickness * (1.0 - vr * 0.85)
                    pos_list.append(pt.tolist())
                    uv_list.append([u0 + uc * (u1 - u0), v0 + vr * (v1 - v0)])
            for r in range(rows - 1):
                for c in range(cols - 1):
                    a = start + r * cols + c
                    b = a + cols
                    c_idx = b + 1
                    d = a + 1
                    if side > 0:
                        idx_list.extend([a, d, b, b, d, c_idx])
                    else:
                        idx_list.extend([a, b, d, b, c_idx, d])

    # --- B. Dorsal Fin ---
    d_cols, d_rows = 32, 8
    d_grid = np.zeros((d_rows, d_cols, 3), dtype=np.float32)
    s_vals = np.linspace(0.18, 0.93, d_cols)
    for c, s in enumerate(s_vals):
        z = 0.48 - s * (0.48 - (-0.28))
        h_top, _ = body_height_fn(s)
        fin_h, sweep_z = dorsal_fn(s)
        for r in range(d_rows):
            t = r / (d_rows - 1)
            d_grid[r, c] = [0.0, h_top * 0.94 + fin_h * t, z - sweep_z * (t ** 1.3)]
    append_double_sided_fin(d_grid, (0.02, 0.72, 0.48, 0.84), thickness=0.003)

    # --- C. Anal Fin ---
    a_cols, a_rows = 22, 7
    a_grid = np.zeros((a_rows, a_cols, 3), dtype=np.float32)
    sa_vals = np.linspace(0.50, 0.94, a_cols)
    for c, s in enumerate(sa_vals):
        z = 0.48 - s * (0.48 - (-0.28))
        _, h_bot = body_height_fn(s)
        fin_h, sweep_z = anal_fn(s)
        for r in range(a_rows):
            t = r / (a_rows - 1)
            a_grid[r, c] = [0.0, -(h_bot * 0.93 + fin_h * t), z - sweep_z * (t ** 1.3)]
    append_double_sided_fin(a_grid, (0.02, 0.72, 0.48, 0.84), thickness=0.0028)

    # --- D. Caudal (Tail) Fin (z from -0.27 to -0.50) ---
    c_rows, c_cols = 14, 18  # r = base->tip, c = ventral->dorsal
    c_grid = np.zeros((c_rows, c_cols, 3), dtype=np.float32)
    h_ped_top, h_ped_bot = body_height_fn(0.98)
    for c in range(c_cols):
        v = (c / (c_cols - 1)) * 2.0 - 1.0  # -1 ventral to +1 dorsal
        base_y = v * (h_ped_top if v >= 0 else h_ped_bot) * 0.92
        tip_y, tip_z = caudal_profile_fn(v)
        for r in range(c_rows):
            t = r / (c_rows - 1)
            y = base_y * (1.0 - t) + tip_y * t
            z = -0.265 * (1.0 - t) + tip_z * t
            c_grid[r, c] = [0.0, y, z]
    append_double_sided_fin(c_grid, (0.02, 0.86, 0.48, 0.98), thickness=0.003)

    # --- E. Left & Right Articulated Pectoral Fins ---
    p_len, p_wid = pectoral_size
    s_pec = 0.28
    z_pec = 0.48 - s_pec * 0.76
    w_pec = body_width_fn(s_pec) * 0.92
    y_pec = -body_height_fn(s_pec)[1] * 0.18
    for side in (1.0, -1.0):
        p_rows, p_cols = 8, 10
        p_grid = np.zeros((p_rows, p_cols, 3), dtype=np.float32)
        for c in range(p_cols):
            u = c / (p_cols - 1)  # upper ray to lower ray
            for r in range(p_rows):
                t = r / (p_rows - 1)
                fan = math.sin(u * math.pi) * 0.35 + (0.5 - u) * 0.75
                px = side * (w_pec + t * p_len * 0.62 * math.sin(0.42 + t * 0.35))
                py = y_pec + t * p_wid * fan
                pz = z_pec - t * p_len * (0.72 + 0.28 * u)
                p_grid[r, c] = [px, py, pz]
        append_double_sided_fin(p_grid, (0.54, 0.72, 0.80, 0.96), thickness=0.0018)

    # --- F. Glossy 3D Hemispherical Eyes ---
    s_eye = (0.48 - eye_pos[0]) / 0.76
    w_eye = body_width_fn(np.clip(s_eye, 0.0, 1.0)) * 0.86
    for side in (1.0, -1.0):
        e_rings, e_segs = 8, 14
        start = len(pos_list)
        for r in range(e_rings + 1):
            phi = (r / e_rings) * (math.pi * 0.52)
            for sg in range(e_segs + 1):
                th = (sg / e_segs) * 2.0 * math.pi
                ex = side * (w_eye + math.cos(phi) * eye_radius * 0.58)
                ey = eye_pos[1] + math.sin(phi) * math.cos(th) * eye_radius
                ez = eye_pos[0] + math.sin(phi) * math.sin(th) * eye_radius
                pos_list.append([ex, ey, ez])
                # Radial UV centered at (0.915, 0.84)
                rad = (r / e_rings) * 0.068
                uv_list.append([0.915 + math.cos(th) * rad, 0.84 + math.sin(th) * rad])
        for r in range(e_rings):
            for sg in range(e_segs):
                a = start + r * (e_segs + 1) + sg
                b = a + (e_segs + 1)
                c_idx = b + 1
                d = a + 1
                if side > 0:
                    idx_list.extend([a, b, d, b, c_idx, d])
                else:
                    idx_list.extend([a, d, b, b, d, c_idx])

    positions = np.array(pos_list, dtype=np.float32)
    uvs = np.array(uv_list, dtype=np.float32)
    indices = np.array(idx_list, dtype=np.uint32)
    normals = compute_vertex_normals(positions, indices)
    return positions, normals, uvs, indices


def make_scale_and_fin_relief(w: int, h: int) -> tuple[np.ndarray, np.ndarray]:
    """Generate overlapping fish micro-scale heightfield + rayed fin striations matching the UV layout."""
    uu, vv = np.meshgrid(np.linspace(0.0, 1.0, w, dtype=np.float32), np.linspace(0.0, 1.0, h, dtype=np.float32))
    # Note: glTF UV origin (0,0) is top-left of PNG image! So image row y corresponds to glTF v directly!
    height = np.zeros((h, w), dtype=np.float32)
    fin_ray_mask = np.zeros((h, w), dtype=np.float32)

    # Body region: v in [0.0..0.68]
    body_mask = (vv <= 0.69).astype(np.float32)
    sx = uu * 54.0
    sy = vv * 38.0
    row_shift = (np.floor(sy) % 2.0) * 0.5
    fx = (sx + row_shift) - np.floor(sx + row_shift) - 0.5
    fy = sy - np.floor(sy) - 0.5
    scale_cell = np.clip(1.0 - np.sqrt(fx * fx * 1.4 + fy * fy * 1.1) * 1.65, 0.0, 1.0)
    # Fade scales smoothly near nose (uu < 0.16)
    head_fade = np.clip((uu - 0.14) / 0.10, 0.0, 1.0)
    # Subtle lateral sensory line curving along upper flank
    lat_v = 0.44 + 0.06 * np.sin(uu * 3.0)
    lat_line = np.exp(-(((vv - lat_v) / 0.008) ** 2)) * head_fade * 0.35
    height += body_mask * (scale_cell * 0.55 * head_fade - lat_line)

    # Dorsal & Anal fins: u in [0.02..0.48], v in [0.72..0.84]
    da_mask = ((uu >= 0.01) & (uu <= 0.49) & (vv >= 0.71) & (vv <= 0.845)).astype(np.float32)
    rays_da = 0.5 + 0.5 * np.sin(uu * 240.0)
    height += da_mask * rays_da * 0.75
    fin_ray_mask += da_mask * rays_da

    # Caudal fin: u in [0.02..0.48], v in [0.85..0.99]
    c_mask = ((uu >= 0.01) & (uu <= 0.49) & (vv >= 0.85) & (vv <= 0.995)).astype(np.float32)
    rays_c = 0.5 + 0.5 * np.sin(uu * 195.0)
    height += c_mask * rays_c * 0.78
    fin_ray_mask += c_mask * rays_c

    # Pectoral fins: u in [0.53..0.81], v in [0.71..0.97]
    p_mask = ((uu >= 0.52) & (uu <= 0.82) & (vv >= 0.71) & (vv <= 0.975)).astype(np.float32)
    rays_p = 0.5 + 0.5 * np.sin(uu * 210.0)
    height += p_mask * rays_p * 0.65
    fin_ray_mask += p_mask * rays_p

    return height, fin_ray_mask


def paint_eye_on_maps(albedo: np.ndarray, orm: np.ndarray, uu: np.ndarray, vv: np.ndarray, iris_rgb: tuple[float, float, float]):
    dist = np.sqrt((uu - 0.915) ** 2 + (vv - 0.84) ** 2)
    eye_zone = dist <= 0.072
    pupil = dist <= 0.031
    iris = (dist > 0.031) & (dist <= 0.056)
    rim = (dist > 0.056) & eye_zone

    albedo[rim] = [24, 22, 20]
    # Radial iris fibers
    angle = np.arctan2(vv - 0.84, uu - 0.915)
    fiber = 0.82 + 0.18 * np.sin(angle * 24.0)
    for ch in range(3):
        albedo[..., ch] = np.where(iris, iris_rgb[ch] * fiber, albedo[..., ch])
    albedo[pupil] = [6, 8, 12]
    # Specular wet cornea (G = Roughness very low 0.05, B = Metallic 0.35 on iris)
    orm[..., 1] = np.where(eye_zone, 0.05 * 255.0, orm[..., 1])
    orm[..., 2] = np.where(iris, 0.55 * 255.0, orm[..., 2])


def bake_clownfish() -> None:
    """Amphiprion ocellaris — Photorealistic Clownfish .glb"""
    def body_h(s):
        env = math.sin(math.pi * (0.07 + 0.86 * s)) ** 0.82
        ped = 0.055 if s > 0.82 else 0.0
        top = 0.175 * env + ped * ((s - 0.82) / 0.18)
        bot = 0.165 * env + ped * ((s - 0.82) / 0.18)
        return max(top, 0.052), max(bot, 0.050)

    def body_w(s):
        return max(0.095 * (math.sin(math.pi * (0.08 + 0.86 * s)) ** 0.78), 0.020)

    def dorsal(s):
        # Classic two-lobed ocellaris dorsal profile!
        t = (s - 0.18) / 0.75
        lobe1 = math.exp(-(((t - 0.24) / 0.19) ** 2)) * 0.082
        lobe2 = math.exp(-(((t - 0.76) / 0.20) ** 2)) * 0.095
        return max(lobe1, lobe2) * math.sin(t * math.pi) ** 0.35, 0.045

    def anal(s):
        t = (s - 0.50) / 0.44
        return 0.082 * math.sin(t * math.pi) ** 0.65, 0.045

    def caudal(v):
        # Rounded paddle tail characteristic of Amphiprion ocellaris
        arch = math.cos(v * 1.15)
        return v * 0.155, -0.43 - 0.075 * arch

    pos, norm, uv, idx = build_fish_mesh(body_h, body_w, dorsal, anal, caudal, pectoral_size=(0.16, 0.105), eye_pos=(0.355, 0.048), eye_radius=0.036)

    w, h = 1024, 512
    uu, vv = np.meshgrid(np.linspace(0.0, 1.0, w, dtype=np.float32), np.linspace(0.0, 1.0, h, dtype=np.float32))
    relief, fin_rays = make_scale_and_fin_relief(w, h)

    albedo = np.zeros((h, w, 3), dtype=np.float32)
    # Rich tangerine orange base with darker burnt-amber dorsal saddle
    dorsal_grad = np.clip((vv - 0.25) / 0.42, 0.0, 1.0)
    albedo[..., 0] = 246.0 - 48.0 * (dorsal_grad ** 1.5)
    albedo[..., 1] = 102.0 - 52.0 * (dorsal_grad ** 1.4) + 18.0 * (1.0 - np.clip(vv / 0.3, 0.0, 1.0))
    albedo[..., 2] = 14.0 + 8.0 * relief

    # Subtle scale modulation
    albedo *= (0.93 + 0.11 * relief[..., None])

    # Three iconic undulating white bars with crisp black melanophore borders!
    wiggle1 = 0.022 * np.sin((vv / 0.68) * math.pi * 1.4)
    wiggle2 = -0.042 * np.exp(-(((vv - 0.34) / 0.18) ** 2))  # forward-bulging middle saddle bar!
    wiggle3 = 0.012 * np.cos((vv / 0.68) * math.pi)
    micro = 0.0035 * np.sin(vv * 95.0) * np.cos(uu * 80.0)

    d1 = np.abs(uu - (0.245 + wiggle1 + micro)) / 0.046
    d2 = np.abs(uu - (0.515 + wiggle2 + micro)) / 0.052
    d3 = np.abs(uu - (0.765 + wiggle3 + micro)) / 0.038
    bar_dist = np.minimum(np.minimum(d1, d2), d3)

    body_zone = vv <= 0.685
    black_edge = body_zone & (bar_dist < 1.30) & (bar_dist >= 0.92)
    white_core = body_zone & (bar_dist < 0.92)

    # Smooth anti-aliased white & black borders
    black_w = np.clip(1.0 - np.abs(bar_dist - 1.11) / 0.21, 0.0, 1.0) * body_zone
    white_w = np.clip((0.96 - bar_dist) / 0.10, 0.0, 1.0) * body_zone

    albedo = albedo * (1.0 - black_w[..., None] * 0.92) + np.array([12.0, 10.0, 12.0]) * (black_w[..., None] * 0.92)
    pearl = np.stack([244.0 + 8.0 * relief, 247.0 + 6.0 * relief, 252.0 + 3.0 * relief], axis=-1)
    albedo = albedo * (1.0 - white_w[..., None]) + pearl * white_w[..., None]

    # Fins: luminous orange with fine ray lines + jet-black outer margin & crisp white picot edge!
    fin_zone = (vv >= 0.70) & (uu <= 0.83)
    # Normalized distance from fin base to outer margin in each UV sub-box
    margin_t = np.zeros_like(vv)
    da_z = (uu <= 0.49) & (vv >= 0.71) & (vv <= 0.845)
    c_z = (uu <= 0.49) & (vv >= 0.85)
    p_z = (uu >= 0.52) & (uu <= 0.82) & (vv >= 0.71)
    margin_t = np.where(da_z, (vv - 0.72) / 0.12, margin_t)
    margin_t = np.where(c_z, (vv - 0.86) / 0.12, margin_t)
    margin_t = np.where(p_z, (vv - 0.72) / 0.24, margin_t)
    margin_t = np.clip(margin_t, 0.0, 1.0)

    fin_orange = np.stack([245.0 * (0.85 + 0.15 * fin_rays), 108.0 * (0.82 + 0.18 * fin_rays), 18.0 + 14.0 * fin_rays], axis=-1)
    blk_band = np.clip(1.0 - np.abs(margin_t - 0.84) / 0.11, 0.0, 1.0)
    wht_tip = np.clip((margin_t - 0.91) / 0.07, 0.0, 1.0)
    fin_col = fin_orange * (1.0 - blk_band[..., None] * 0.93) + np.array([235.0, 242.0, 248.0]) * wht_tip[..., None]
    albedo = np.where(fin_zone[..., None], fin_col, albedo)

    orm = np.zeros((h, w, 3), dtype=np.float32)
    orm[..., 0] = 255.0  # AO
    orm[..., 1] = (0.16 + 0.10 * (1.0 - relief)) * 255.0  # Wet mucus low roughness
    orm[..., 2] = (0.10 + 0.18 * white_w) * 255.0  # Pearlescent sheen on white bars

    paint_eye_on_maps(albedo, orm, uu, vv, (215.0, 115.0, 22.0))
    normal_rgb = height_to_normal_map(relief, strength=2.6)

    export_glb(
        os.path.join(MODELS_DIR, "clownfish.glb"),
        pos, norm, uv, idx,
        image_to_png_bytes(albedo),
        image_to_png_bytes(normal_rgb),
        image_to_png_bytes(orm),
    )


def bake_blue_tang() -> None:
    """Paracanthurus hepatus — Regal Blue Tang .glb"""
    def body_h(s):
        env = math.sin(math.pi * (0.06 + 0.88 * s)) ** 0.72
        return max(0.225 * env, 0.048), max(0.215 * env, 0.046)

    def body_w(s):
        # Laterally compressed oval reef surgeonfish
        return max(0.068 * (math.sin(math.pi * (0.07 + 0.87 * s)) ** 0.75), 0.016)

    def dorsal(s):
        t = (s - 0.18) / 0.75
        return 0.078 * (math.sin(t * math.pi) ** 0.45), 0.04

    def anal(s):
        t = (s - 0.50) / 0.44
        return 0.074 * (math.sin(t * math.pi) ** 0.50), 0.04

    def caudal(v):
        # Emarginate / crescent tail with pointed lobes
        lobe = abs(v) ** 1.6
        return v * 0.165, -0.43 - 0.075 * lobe

    pos, norm, uv, idx = build_fish_mesh(body_h, body_w, dorsal, anal, caudal, pectoral_size=(0.15, 0.085), eye_pos=(0.35, 0.068), eye_radius=0.032)

    w, h = 1024, 512
    uu, vv = np.meshgrid(np.linspace(0.0, 1.0, w, dtype=np.float32), np.linspace(0.0, 1.0, h, dtype=np.float32))
    relief, fin_rays = make_scale_and_fin_relief(w, h)

    # Brilliant ultramarine / royal cobalt blue
    albedo = np.zeros((h, w, 3), dtype=np.float32)
    albedo[..., 0] = 16.0 + 18.0 * (1.0 - vv)
    albedo[..., 1] = 88.0 + 55.0 * (1.0 - np.abs(vv - 0.32)) + 16.0 * relief
    albedo[..., 2] = 238.0 + 15.0 * relief

    # Iconic black "painter's palette" marking sweeping from eye across dorsal flank to caudal peduncle!
    body_zone = vv <= 0.685
    upper_arc = np.exp(-(((vv - (0.50 - 0.10 * np.sin(uu * 3.5))) / 0.065) ** 2)) * ((uu > 0.14) & (uu < 0.88))
    lower_loop = np.exp(-(((vv - (0.34 + 0.08 * np.cos((uu - 0.52) * 5.0))) / 0.055) ** 2)) * ((uu > 0.36) & (uu < 0.88))
    tail_bars = np.exp(-(((np.abs(vv - 0.34) - 0.13) / 0.035) ** 2)) * (uu >= 0.78)
    palette_mask = np.clip(np.maximum(np.maximum(upper_arc, lower_loop), tail_bars), 0.0, 1.0) * body_zone

    albedo = albedo * (1.0 - palette_mask[..., None] * 0.90) + np.array([10.0, 13.0, 24.0]) * (palette_mask[..., None] * 0.90)

    # Yellow caudal peduncle wedge extending into bright lemon-yellow caudal fin!
    ped_wedge = np.clip((uu - 0.79) / 0.08, 0.0, 1.0) * np.clip(1.0 - np.abs(vv - 0.34) / (0.04 + (uu - 0.78) * 0.85), 0.0, 1.0) * body_zone
    yellow_rgb = np.stack([250.0 + 4.0 * fin_rays, 218.0 + 14.0 * fin_rays, 18.0 + 10.0 * fin_rays], axis=-1)
    albedo = albedo * (1.0 - ped_wedge[..., None]) + yellow_rgb * ped_wedge[..., None]

    # Dorsal & Anal fins: cobalt blue with black outer rim and electric-blue edge
    da_z = (uu <= 0.49) & (vv >= 0.71) & (vv <= 0.845)
    mt_da = np.clip((vv - 0.72) / 0.12, 0.0, 1.0)
    da_col = np.stack([18.0 + 14.0 * fin_rays, 95.0 + 45.0 * fin_rays, 240.0 + 12.0 * fin_rays], axis=-1)
    da_blk = np.clip((mt_da - 0.74) / 0.12, 0.0, 1.0) * (1.0 - np.clip((mt_da - 0.92) / 0.07, 0.0, 1.0))
    da_col = da_col * (1.0 - da_blk[..., None] * 0.88)
    albedo = np.where(da_z[..., None], da_col, albedo)

    # Caudal fin: vivid lemon yellow wedge with black upper & lower outer rails!
    c_z = (uu <= 0.49) & (vv >= 0.85)
    cu = np.clip((uu - 0.02) / 0.46, 0.0, 1.0)  # 0 ventral -> 1 dorsal across caudal fin!
    rail = np.clip((np.abs(cu - 0.5) - 0.34) / 0.08, 0.0, 1.0)
    c_col = yellow_rgb * (1.0 - rail[..., None] * 0.92) + np.array([12.0, 14.0, 22.0]) * (rail[..., None] * 0.92)
    albedo = np.where(c_z[..., None], c_col, albedo)

    # Pectoral fins: translucent blue base transitioning to bright yellow tip
    p_z = (uu >= 0.52) & (uu <= 0.82) & (vv >= 0.71)
    pt = np.clip((vv - 0.72) / 0.24, 0.0, 1.0)
    p_col = yellow_rgb * pt[..., None] + np.array([40.0, 115.0, 220.0]) * (1.0 - pt[..., None])
    albedo = np.where(p_z[..., None], p_col, albedo)

    orm = np.zeros((h, w, 3), dtype=np.float32)
    orm[..., 0] = 255.0
    orm[..., 1] = (0.15 + 0.09 * (1.0 - relief)) * 255.0
    orm[..., 2] = 0.22 * 255.0

    paint_eye_on_maps(albedo, orm, uu, vv, (215.0, 195.0, 55.0))
    export_glb(
        os.path.join(MODELS_DIR, "blue_tang.glb"),
        pos, norm, uv, idx,
        image_to_png_bytes(albedo),
        image_to_png_bytes(height_to_normal_map(relief, 2.4)),
        image_to_png_bytes(orm),
    )


def bake_yellow_tang() -> None:
    """Zebrasoma flavescens — Hawaiian Yellow Tang .glb"""
    def body_h(s):
        # Characteristic pointed snout + tall discoid sail-like body!
        snout_pinch = 0.32 + 0.68 * (1.0 / (1.0 + math.exp(-(s - 0.16) * 22.0)))
        env = math.sin(math.pi * (0.05 + 0.89 * s)) ** 0.68
        return max(0.255 * env * snout_pinch, 0.042), max(0.235 * env * snout_pinch, 0.042)

    def body_w(s):
        return max(0.056 * (math.sin(math.pi * (0.07 + 0.87 * s)) ** 0.76), 0.014)

    def dorsal(s):
        t = (s - 0.18) / 0.75
        sail = (1.0 - 0.35 * t) * (math.sin(t * math.pi) ** 0.38)
        return 0.135 * sail, 0.055

    def anal(s):
        t = (s - 0.50) / 0.44
        return 0.115 * (math.sin(t * math.pi) ** 0.45), 0.05

    def caudal(v):
        return v * 0.155, -0.45 - 0.045 * (abs(v) ** 1.4)

    pos, norm, uv, idx = build_fish_mesh(body_h, body_w, dorsal, anal, caudal, pectoral_size=(0.15, 0.08), eye_pos=(0.33, 0.072), eye_radius=0.030)

    w, h = 1024, 512
    uu, vv = np.meshgrid(np.linspace(0.0, 1.0, w, dtype=np.float32), np.linspace(0.0, 1.0, h, dtype=np.float32))
    relief, fin_rays = make_scale_and_fin_relief(w, h)

    albedo = np.zeros((h, w, 3), dtype=np.float32)
    albedo[..., 0] = 252.0
    albedo[..., 1] = 212.0 - 20.0 * np.clip((vv - 0.35) / 0.33, 0.0, 1.0) + 14.0 * relief
    albedo[..., 2] = 12.0 + 14.0 * fin_rays

    # Subtle internal horizontal light band + bright white surgeonfish scalpel spine at tail base!
    lat_glow = np.exp(-(((vv - 0.36) / 0.06) ** 2)) * ((uu > 0.26) & (uu < 0.78))
    albedo[..., 1] += 18.0 * lat_glow
    albedo[..., 2] += 22.0 * lat_glow

    scalpel = np.exp(-(((uu - 0.83) / 0.025) ** 2)) * np.exp(-(((vv - 0.34) / 0.020) ** 2))
    albedo = albedo * (1.0 - scalpel[..., None]) + np.array([250.0, 252.0, 255.0]) * scalpel[..., None]

    orm = np.zeros((h, w, 3), dtype=np.float32)
    orm[..., 0] = 255.0
    orm[..., 1] = (0.17 + 0.08 * (1.0 - relief)) * 255.0
    orm[..., 2] = 0.16 * 255.0

    paint_eye_on_maps(albedo, orm, uu, vv, (235.0, 185.0, 25.0))
    export_glb(
        os.path.join(MODELS_DIR, "yellow_tang.glb"),
        pos, norm, uv, idx,
        image_to_png_bytes(albedo),
        image_to_png_bytes(height_to_normal_map(relief, 2.2)),
        image_to_png_bytes(orm),
    )


def bake_chromis() -> None:
    """Chromis viridis — Blue-Green Reef Chromis (Schooling Fish) .glb"""
    def body_h(s):
        env = math.sin(math.pi * (0.07 + 0.87 * s)) ** 0.80
        return max(0.145 * env, 0.036), max(0.135 * env, 0.034)

    def body_w(s):
        return max(0.065 * (math.sin(math.pi * (0.08 + 0.86 * s)) ** 0.78), 0.015)

    def dorsal(s):
        t = (s - 0.18) / 0.75
        return 0.062 * (math.sin(t * math.pi) ** 0.55), 0.038

    def anal(s):
        t = (s - 0.50) / 0.44
        return 0.055 * (math.sin(t * math.pi) ** 0.6), 0.035

    def caudal(v):
        # Deeply forked swallowtail caudal fin!
        fork = abs(v) ** 1.35
        return v * 0.15, -0.37 - 0.13 * fork

    pos, norm, uv, idx = build_fish_mesh(body_h, body_w, dorsal, anal, caudal, pectoral_size=(0.12, 0.065), eye_pos=(0.36, 0.038), eye_radius=0.032)

    w, h = 512, 256
    uu, vv = np.meshgrid(np.linspace(0.0, 1.0, w, dtype=np.float32), np.linspace(0.0, 1.0, h, dtype=np.float32))
    relief, fin_rays = make_scale_and_fin_relief(w, h)

    # Iridescent turquoise-emerald dorsal grading into shimmering silver-aqua belly
    d_grad = np.clip(vv / 0.66, 0.0, 1.0)
    albedo = np.zeros((h, w, 3), dtype=np.float32)
    albedo[..., 0] = 185.0 * (1.0 - d_grad) + 26.0 * d_grad + 22.0 * relief
    albedo[..., 1] = 232.0 * (1.0 - d_grad * 0.14) + 18.0 * relief
    albedo[..., 2] = 240.0 * (1.0 - d_grad * 0.10) + 15.0 * fin_rays

    orm = np.zeros((h, w, 3), dtype=np.float32)
    orm[..., 0] = 255.0
    orm[..., 1] = (0.12 + 0.08 * (1.0 - relief)) * 255.0
    # High metallic iridescence on scales so Chromis school flashes silver-cyan under caustics!
    orm[..., 2] = (0.52 + 0.25 * relief) * 255.0 * (vv <= 0.69)

    paint_eye_on_maps(albedo, orm, uu, vv, (165.0, 230.0, 235.0))
    export_glb(
        os.path.join(MODELS_DIR, "chromis.glb"),
        pos, norm, uv, idx,
        image_to_png_bytes(albedo),
        image_to_png_bytes(height_to_normal_map(relief, 2.5)),
        image_to_png_bytes(orm),
    )


# ============================================================================
# 2. BIOLOGICAL MORPHOGENESIS STONY CORALS (.GLB + ACTINIC FLUORESCENCE)
# ============================================================================

def bake_brain_coral() -> None:
    """
    Diploria labyrinthiformis — grooved brain coral sculpted via 2D Gray-Scott
    reaction-diffusion Turing morphogenesis mapped seamlessly onto an organic reef dome!
    """
    n_tex = 256
    rng = np.random.default_rng(42)
    U = np.ones((n_tex, n_tex), dtype=np.float32)
    V = np.zeros((n_tex, n_tex), dtype=np.float32)

    # Seed dense organic nucleation sites
    for _ in range(95):
        cx, cy = rng.integers(0, n_tex, size=2)
        U[cx - 3:cx + 3, cy - 3:cy + 3] = 0.50
        V[cx - 3:cx + 3, cy - 3:cy + 3] = 0.25
    U += rng.uniform(-0.03, 0.03, (n_tex, n_tex)).astype(np.float32)

    # Coral-labyrinth stripe parameters (f=0.037, k=0.060)
    Du, Dv = 0.16, 0.08
    f, k = 0.037, 0.060
    for _ in range(720):
        lap_U = (
            np.roll(U, 1, 0) + np.roll(U, -1, 0) + np.roll(U, 1, 1) + np.roll(U, -1, 1) - 4.0 * U
        )
        lap_V = (
            np.roll(V, 1, 0) + np.roll(V, -1, 0) + np.roll(V, 1, 1) + np.roll(V, -1, 1) - 4.0 * V
        )
        uvv = U * V * V
        U += Du * lap_U - uvv + f * (1.0 - U)
        V += Dv * lap_V + uvv - (f + k) * V

    # V forms meandroid labyrinth grooves; normalize [0..1] where 1 = ridge, 0 = oral valley
    v_min, v_max = float(V.min()), float(V.max())
    ridge = 1.0 - (V - v_min) / max(v_max - v_min, 1e-6)
    ridge = np.clip((ridge - 0.18) / 0.72, 0.0, 1.0)

    # Upsample to 512x512 and add transverse corallite septa teeth perpendicular to ridges!
    ridge_img = Image.fromarray((ridge * 255.0).astype(np.uint8)).resize((512, 512), Image.Resampling.BICUBIC)
    ridge_hi = np.asarray(ridge_img, dtype=np.float32) / 255.0
    gy, gx = np.gradient(ridge_hi)
    # Septa teeth run parallel to gradient (across ridge flanks)
    tangent_angle = np.arctan2(gy, gx + 1e-7)
    uu, vv = np.meshgrid(np.linspace(0.0, 1.0, 512, dtype=np.float32), np.linspace(0.0, 1.0, 512, dtype=np.float32))
    septa = 0.5 + 0.5 * np.sin((np.cos(tangent_angle) * vv - np.sin(tangent_angle) * uu) * 420.0)
    flank_mask = 4.0 * ridge_hi * (1.0 - ridge_hi)
    micro_height = ridge_hi * 0.85 + septa * flank_mask * 0.22

    # Build 3D displaced hemisphere mesh (72 rings x 128 segments)
    rings, segs = 72, 128
    pos_list, uv_list, idx_list = [], [], []
    for r in range(rings + 1):
        phi = (r / rings) * (math.pi * 0.54)  # slightly past equator for snug rock seating
        sin_p, cos_p = math.sin(phi), math.cos(phi)
        for s in range(segs + 1):
            th = (s / segs) * 2.0 * math.pi
            # Organic lumpy boulder silhouette
            lump = 1.0 + 0.09 * math.sin(th * 3.0 + 0.6) * sin_p + 0.06 * math.cos(th * 5.0 - phi * 2.0) * sin_p
            # Planar radial UV from dome apex so labyrinth ridges have uniform spacing everywhere!
            rad_uv = (r / rings) * 0.46
            u = 0.5 + math.cos(th) * rad_uv
            v = 0.5 + math.sin(th) * rad_uv
            px = int(np.clip(u * 511, 0, 511))
            py = int(np.clip(v * 511, 0, 511))
            disp = ridge_hi[py, px] * 0.065 * (1.0 - 0.45 * (r / rings) ** 3)
            rad = 0.50 * lump + disp
            pos_list.append([sin_p * math.cos(th) * rad, cos_p * rad * 0.86, sin_p * math.sin(th) * rad])
            uv_list.append([u, v])

    # Add closed calcareous base center vertex at bottom so dome is 100% solid watertight
    bottom_y = float(min(p[1] for p in pos_list))
    center_idx = len(pos_list)
    pos_list.append([0.0, bottom_y, 0.0])
    uv_list.append([0.5, 0.5])

    stride = segs + 1
    for r in range(rings):
        for s in range(segs):
            a = r * stride + s
            b = a + stride
            c = b + 1
            d = a + 1
            idx_list.extend([a, d, b, b, d, c])

    last_ring = rings * stride
    for s in range(segs):
        idx_list.extend([last_ring + s, center_idx, last_ring + s + 1])

    pos = np.array(pos_list, dtype=np.float32)
    uv_arr = np.array(uv_list, dtype=np.float32)
    idx = np.array(idx_list, dtype=np.uint32)
    norm = compute_vertex_normals(pos, idx)

    # Albedo: warm golden-amber / honey-olive ridges + vibrant emerald-turquoise oral valleys!
    valley = 1.0 - ridge_hi
    albedo = np.zeros((512, 512, 3), dtype=np.float32)
    albedo[..., 0] = 196.0 * ridge_hi + 22.0 * valley + 22.0 * septa * flank_mask
    albedo[..., 1] = 148.0 * ridge_hi + 215.0 * (valley ** 1.2) + 18.0 * septa * flank_mask
    albedo[..., 2] = 74.0 * ridge_hi + 168.0 * (valley ** 1.3)

    # Emissive map = 450nm Actinic GFP Fluorescence concentrated inside the oral valleys!
    fluor = np.zeros((512, 512, 3), dtype=np.float32)
    glow = (valley ** 1.65)
    fluor[..., 0] = 14.0 * glow
    fluor[..., 1] = 248.0 * glow
    fluor[..., 2] = 185.0 * glow

    orm = np.zeros((512, 512, 3), dtype=np.float32)
    orm[..., 0] = (0.38 + 0.62 * ridge_hi) * 255.0  # Deep AO inside coral valleys!
    orm[..., 1] = (0.32 + 0.18 * flank_mask) * 255.0
    orm[..., 2] = 0.04 * 255.0

    export_glb(
        os.path.join(MODELS_DIR, "brain_coral.glb"),
        pos, norm, uv_arr, idx,
        image_to_png_bytes(albedo),
        image_to_png_bytes(height_to_normal_map(micro_height, 3.4)),
        image_to_png_bytes(orm),
        emissive_png=image_to_png_bytes(fluor),
    )


def bake_acropora() -> None:
    """
    Acropora millepora / cervicornis — Staghorn branching SPS coral colony
    with tubular radial corallites and fluorescent axial growth tips!
    """
    rng = np.random.default_rng(108)
    pos_list, uv_list, idx_list = [], [], []

    def add_branch(p0: np.ndarray, p1: np.ndarray, r0: float, r1: float, tip_factor0: float, tip_factor1: float, depth: int):
        axis = p1 - p0
        length = float(np.linalg.norm(axis))
        if length < 1e-4:
            return
        fwd = axis / length
        up_ref = np.array([0.0, 0.0, 1.0]) if abs(fwd[1]) > 0.9 else np.array([0.0, 1.0, 0.0])
        right = np.cross(up_ref, fwd)
        right /= np.linalg.norm(right)
        up = np.cross(fwd, right)

        rings, segs = 14, 14
        start = len(pos_list)
        for i in range(rings + 1):
            t = i / rings
            # Rounded dome cap at terminal axial corallite tip!
            if depth == 0 and t > 0.84:
                cap_t = (t - 0.84) / 0.16
                rad = r1 * math.sqrt(max(1.0 - cap_t * cap_t, 0.02))
            else:
                rad = r0 * (1.0 - t) + r1 * t

            center = p0 + axis * t
            tf = tip_factor0 * (1.0 - t) + tip_factor1 * t
            for j in range(segs + 1):
                th = (j / segs) * 2.0 * math.pi
                # Radial corallite cup protrusions along the branch!
                cup = 0.0
                if t < 0.85:
                    cup = max(0.0, math.sin(t * length * 46.0 + (j % 2) * 1.57) * math.cos(th * 6.0)) * (rad * 0.24)
                rr = rad + cup
                pt = center + (right * math.cos(th) + up * math.sin(th)) * rr
                pos_list.append(pt.tolist())
                uv_list.append([j / segs, np.clip(tf, 0.02, 0.98)])

        stride = segs + 1
        for i in range(rings):
            for j in range(segs):
                a = start + i * stride + j
                b = a + stride
                c = b + 1
                d = a + 1
                idx_list.extend([a, d, b, b, d, c])

    # Recursive arborescent staghorn colony
    def grow(origin: np.ndarray, direction: np.ndarray, length: float, radius: float, depth: int, progress: float):
        end = origin + direction * length
        next_prog = min(1.0, progress + (0.42 if depth > 0 else 0.48))
        add_branch(origin, end, radius, radius * (0.64 if depth > 0 else 0.52), progress, 1.0 if depth == 0 else next_prog, depth)
        if depth <= 0:
            return
        n_child = 3 if depth == 2 else 2
        for k in range(n_child):
            az = (k / n_child) * 2.0 * math.pi + rng.uniform(-0.4, 0.4)
            spread = rng.uniform(0.38, 0.62)
            # Bias growth upward toward the reef LED lights!
            up_ref = np.array([0.0, 0.0, 1.0]) if abs(direction[1]) > 0.9 else np.array([0.0, 1.0, 0.0])
            rt = np.cross(up_ref, direction)
            rt /= np.linalg.norm(rt)
            up = np.cross(direction, rt)
            child_dir = direction * math.cos(spread) + (rt * math.cos(az) + up * math.sin(az)) * math.sin(spread)
            child_dir[1] = abs(child_dir[1]) + 0.32
            child_dir /= np.linalg.norm(child_dir)
            spawn_t = rng.uniform(0.62, 0.96)
            spawn_pt = origin + (end - origin) * spawn_t
            grow(spawn_pt, child_dir, length * rng.uniform(0.68, 0.84), radius * 0.68, depth - 1, progress + 0.28 * spawn_t)

    # 5 primary trunks forming a lush table/staghorn bouquet
    for m in range(5):
        ang = (m / 5.0) * 2.0 * math.pi + 0.2
        tilt = 0.25 if m == 0 else 0.52
        d = np.array([math.cos(ang) * math.sin(tilt), math.cos(tilt), math.sin(ang) * math.sin(tilt)], dtype=np.float32)
        d /= np.linalg.norm(d)
        base = np.array([math.cos(ang) * 0.04, 0.0, math.sin(ang) * 0.04], dtype=np.float32)
        grow(base, d, 0.30, 0.046, 2, 0.05)

    pos = np.array(pos_list, dtype=np.float32)
    uv_arr = np.array(uv_list, dtype=np.float32)
    idx = np.array(idx_list, dtype=np.uint32)
    norm = compute_vertex_normals(pos, idx)

    # 512x512 PBR textures: v = 0 (encrusting base) -> v = 1 (glowing axial corallite tip!)
    w, h = 512, 512
    uu, vv = np.meshgrid(np.linspace(0.0, 1.0, w, dtype=np.float32), np.linspace(0.0, 1.0, h, dtype=np.float32))
    # Porous corallite cup normal map
    px = uu * 22.0
    py = vv * 34.0
    fx = px - np.floor(px) - 0.5
    fy = py - np.floor(py) - 0.5
    r_cup = np.sqrt(fx * fx + fy * fy)
    corallite_h = np.exp(-((r_cup - 0.24) / 0.09) ** 2) * 0.8 - np.exp(-(r_cup / 0.12) ** 2) * 0.6

    tip = np.clip((vv - 0.66) / 0.32, 0.0, 1.0)
    polyp_ring = np.exp(-((r_cup - 0.16) / 0.08) ** 2)

    albedo = np.zeros((h, w, 3), dtype=np.float32)
    # Warm rose-magenta & cream coenosarc transitioning to electric cyan-lavender axial growth tips!
    albedo[..., 0] = 212.0 * (1.0 - tip * 0.55) + 125.0 * tip + 18.0 * polyp_ring
    albedo[..., 1] = 88.0 * (1.0 - tip) + 225.0 * tip + 38.0 * polyp_ring
    albedo[..., 2] = 148.0 * (1.0 - tip) + 252.0 * tip + 25.0 * polyp_ring

    fluor = np.zeros((h, w, 3), dtype=np.float32)
    fluor[..., 0] = 195.0 * polyp_ring * (1.0 - tip) + 45.0 * (tip ** 1.5)
    fluor[..., 1] = 65.0 * polyp_ring + 235.0 * (tip ** 1.4)
    fluor[..., 2] = 165.0 * polyp_ring + 255.0 * (tip ** 1.3)

    orm = np.zeros((h, w, 3), dtype=np.float32)
    orm[..., 0] = (0.65 + 0.35 * np.clip(corallite_h + 0.5, 0.0, 1.0)) * 255.0
    orm[..., 1] = 0.34 * 255.0
    orm[..., 2] = 0.05 * 255.0

    export_glb(
        os.path.join(MODELS_DIR, "acropora.glb"),
        pos, norm, uv_arr, idx,
        image_to_png_bytes(albedo),
        image_to_png_bytes(height_to_normal_map(corallite_h, 2.8)),
        image_to_png_bytes(orm),
        emissive_png=image_to_png_bytes(fluor),
    )


def bake_montipora() -> None:
    """
    Montipora capricornis — Scrolling laminar foliose coral plates
    with ruffled undulating whorls and glowing bioluminescent growth margins!
    """
    pos_list, uv_list, idx_list = [], [], []
    # Spiral whorl parameter theta from 0 to 3.4*pi (1.7 overlapping tiers!)
    n_th, n_rad = 150, 28
    max_th = 3.35 * math.pi

    def plate_point(th: float, r_norm: float) -> np.ndarray:
        r_inner = 0.03 + 0.045 * (th / max_th)
        r_outer = 0.18 + 0.34 * (th / max_th) + 0.035 * math.sin(th * 5.0) + 0.02 * math.cos(th * 9.0)
        rad = r_inner + r_norm * (r_outer - r_inner)
        # Cup-like upward flare + organic edge ruffles
        ruffle = 0.026 * (r_norm ** 1.8) * math.sin(th * 11.0 + r_norm * 2.0)
        y = 0.04 + 0.22 * (th / max_th) + 0.11 * (r_norm ** 1.5) + ruffle
        return np.array([math.cos(th) * rad, y, math.sin(th) * rad], dtype=np.float32)

    # Top and bottom surfaces stitched along outer & inner edges for realistic 6mm calcareous plate thickness!
    half_thick = 0.008
    top_start = 0
    for i in range(n_th + 1):
        th = (i / n_th) * max_th
        for j in range(n_rad + 1):
            rn = j / n_rad
            pt = plate_point(th, rn)
            taper = math.sqrt(max(1.0 - (rn ** 4), 0.08))
            pos_list.append([pt[0], pt[1] + half_thick * taper, pt[2]])
            uv_list.append([(i / n_th) * 2.0, rn])

    bot_start = len(pos_list)
    for i in range(n_th + 1):
        th = (i / n_th) * max_th
        for j in range(n_rad + 1):
            rn = j / n_rad
            pt = plate_point(th, rn)
            taper = math.sqrt(max(1.0 - (rn ** 4), 0.08))
            pos_list.append([pt[0], pt[1] - half_thick * taper, pt[2]])
            uv_list.append([(i / n_th) * 2.0, rn * 0.92])

    stride = n_rad + 1
    for i in range(n_th):
        for j in range(n_rad):
            # Top face
            a = top_start + i * stride + j
            b = a + stride
            c = b + 1
            d = a + 1
            idx_list.extend([a, d, b, b, d, c])
            # Bottom face
            ab = bot_start + i * stride + j
            bb = ab + stride
            cb = bb + 1
            db = ab + 1
            idx_list.extend([ab, bb, db, bb, cb, db])

    # Stitch outer growth rim
    for i in range(n_th):
        t0 = top_start + i * stride + n_rad
        t1 = t0 + stride
        b0 = bot_start + i * stride + n_rad
        b1 = b0 + stride
        idx_list.extend([t0, b0, t1, t1, b0, b1])

    pos = np.array(pos_list, dtype=np.float32)
    uv_arr = np.array(uv_list, dtype=np.float32)
    idx = np.array(idx_list, dtype=np.uint32)
    norm = compute_vertex_normals(pos, idx)

    w, h = 512, 512
    uu, vv = np.meshgrid(np.linspace(0.0, 1.0, w, dtype=np.float32), np.linspace(0.0, 1.0, h, dtype=np.float32))
    # Radial tuberculate ridges & concentric growth rings
    ridges = 0.55 * np.sin(uu * 240.0 + 2.2 * np.sin(vv * 16.0)) + 0.35 * np.sin(vv * 95.0)
    dots = np.clip(np.sin(uu * 190.0) * np.sin(vv * 190.0), 0.0, 1.0)
    h_map = ridges * 0.45 + dots * 0.55

    rim = np.clip((vv - 0.88) / 0.11, 0.0, 1.0)
    albedo = np.zeros((h, w, 3), dtype=np.float32)
    # Deep crimson-terracotta Montipora plate with pale coral-gold growing margin and neon micro-polyps!
    albedo[..., 0] = 198.0 * (1.0 - rim) + 252.0 * rim + 22.0 * dots
    albedo[..., 1] = 48.0 * (1.0 - rim) + 195.0 * rim + 42.0 * dots
    albedo[..., 2] = 36.0 * (1.0 - rim) + 145.0 * rim + 18.0 * dots

    fluor = np.zeros((h, w, 3), dtype=np.float32)
    fluor[..., 0] = 252.0 * (rim * 0.75 + dots * 0.55)
    fluor[..., 1] = 92.0 * (rim * 0.85 + dots * 0.45)
    fluor[..., 2] = 35.0 * rim

    orm = np.zeros((h, w, 3), dtype=np.float32)
    orm[..., 0] = (0.58 + 0.42 * np.clip(h_map * 0.5 + 0.5, 0.0, 1.0)) * 255.0
    orm[..., 1] = 0.36 * 255.0
    orm[..., 2] = 0.04 * 255.0

    export_glb(
        os.path.join(MODELS_DIR, "montipora.glb"),
        pos, norm, uv_arr, idx,
        image_to_png_bytes(albedo),
        image_to_png_bytes(height_to_normal_map(h_map, 2.6)),
        image_to_png_bytes(orm),
        emissive_png=image_to_png_bytes(fluor),
        double_sided=True,
    )


def main() -> None:
    os.makedirs(MODELS_DIR, exist_ok=True)
    process_pwa_icons()
    bake_clownfish()
    bake_blue_tang()
    bake_yellow_tang()
    bake_chromis()
    bake_brain_coral()
    bake_acropora()
    bake_montipora()
    print("All PBR .glb reef assets baked successfully!")


if __name__ == "__main__":
    main()
