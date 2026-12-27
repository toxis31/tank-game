// Version réaliste, affichage 3D. Les fichiers 1 à 6 de ce dossier sont assemblés dans
// l'ordre par construire.py en un seul module. Comme l'original (src/view3d.js), il ne
// fait que lire l'état de `game` : règles, bots et IA viennent de src, inchangés.
import * as THREE from "./vendor/three.module.min.js";

const EYE = 25;          // hauteur de l'œil : sous le haut des murs
const GUN_HEIGHT = 19;
const WALL_HEIGHT = { "#": 48, b: 40 };
const SUN = new THREE.Vector3(-0.62, 0.5, -0.6).normalize();
const HAZE = new THREE.Color(0.62, 0.5, 0.37);

// ---------- Hasard reproductible : le décor est le même à chaque partie ----------
let seedState = 7;
function rnd() {
  seedState = (seedState + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seedState ^ (seedState >>> 15), 1 | seedState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (a, b) => a + rnd() * (b - a);
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---------- Bruit raccordable, ramené entre 0 et 1 ----------
function fbm(size, cells, octaves) {
  const out = new Float32Array(size * size);
  for (let o = 0, n = cells, gain = 1; o < octaves; o++, n *= 2, gain *= 0.5) {
    const grid = Float32Array.from({ length: n * n }, rnd);
    for (let y = 0; y < size; y++) {
      const v = y / size * n, y0 = Math.floor(v), fy = v - y0, sy = fy * fy * (3 - 2 * fy);
      const a = y0 % n * n, b = (y0 + 1) % n * n;
      for (let x = 0; x < size; x++) {
        const u = x / size * n, x0 = Math.floor(u), fx = u - x0, sx = fx * fx * (3 - 2 * fx), x1 = (x0 + 1) % n;
        const top = grid[a + x0] + (grid[a + x1] - grid[a + x0]) * sx;
        const low = grid[b + x0] + (grid[b + x1] - grid[b + x0]) * sx;
        out[y * size + x] += (top + (low - top) * sy) * gain;
      }
    }
  }
  let lo = Infinity, hi = -Infinity;
  for (const v of out) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return out.map(v => (v - lo) / (hi - lo));
}

function dataTexture(data, size, color) {
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  if (color) texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

// Une matière complète à partir d'un relief : paint(i, x, y, out) remplit
// out = [rouge, vert, bleu (0 à 255), rugosité, métal], height donne les creux et bosses.
function surface(size, height, relief, paint) {
  const color = new Uint8Array(size * size * 4), normal = new Uint8Array(size * size * 4), rough = new Uint8Array(size * size * 4);
  const out = [0, 0, 0, 1, 0], wrap = size - 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x, k = i * 4;
      paint(i, x, y, out);
      color[k] = clamp(out[0], 0, 255); color[k + 1] = clamp(out[1], 0, 255); color[k + 2] = clamp(out[2], 0, 255); color[k + 3] = 255;
      rough[k + 1] = clamp(out[3], 0, 1) * 255; rough[k + 2] = clamp(out[4], 0, 1) * 255; rough[k + 3] = 255;
      const dx = (height[y * size + (x + 1 & wrap)] - height[y * size + (x - 1 & wrap)]) * relief;
      const dy = (height[(y + 1 & wrap) * size + x] - height[(y - 1 & wrap) * size + x]) * relief;
      const l = 127 / Math.sqrt(dx * dx + dy * dy + 1);
      normal[k] = 128 - dx * l; normal[k + 1] = 128 - dy * l; normal[k + 2] = 128 + l; normal[k + 3] = 255;
    }
  }
  const mr = dataTexture(rough, size);
  return { map: dataTexture(color, size, true), normalMap: dataTexture(normal, size), roughnessMap: mr, metalnessMap: mr, roughness: 1, metalness: 1 };
}

// Cailloux, boulons, rivets : des dômes posés sur le relief. Renvoie où ils sont.
function domes(height, size, list, lift) {
  const mask = new Float32Array(size * size), wrap = size - 1;
  for (const [cx, cy, r, tone = 1] of list) {
    const R = Math.ceil(r);
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
      const d = (x * x + y * y) / (r * r);
      if (d >= 1) continue;
      const i = (Math.round(cy) + y & wrap) * size + (Math.round(cx) + x & wrap);
      height[i] += Math.sqrt(1 - d) * lift * r;
      mask[i] = tone;
    }
  }
  return mask;
}

const SIZE = 512;
const coarse = fbm(SIZE, 4, 6), fine = fbm(SIZE, 32, 4), grit = fbm(SIZE, 128, 2);

// ---------- Matières ----------
const matter = {};

{ // terre sèche et cailloux
  const h = coarse.map((v, i) => v * 0.5 + fine[i] * 0.25 + grit[i] * 0.07);
  const stones = domes(h, SIZE, Array.from({ length: 420 }, () => [rnd() * SIZE, rnd() * SIZE, 1.5 + rnd() ** 4 * 8, between(0.6, 1.15)]), 0.022);
  matter.dirt = surface(SIZE, h, 9, (i, x, y, o) => {
    const damp = smooth(0.35, 0.75, coarse[i]), g = 0.82 + grit[i] * 0.3, s = stones[i];
    if (s) { const t = (112 + fine[i] * 42) * s; o[0] = t * 1.04; o[1] = t * 0.97; o[2] = t * 0.86; o[3] = 0.82; }
    else { o[0] = mix(151, 122, damp) * g; o[1] = mix(122, 96, damp) * g; o[2] = mix(86, 67, damp) * g; o[3] = 0.95; }
    o[4] = 0;
  });
}

{ // briques, 8 rangs de 3, avec joints creusés, éclats et suie
  const h = new Float32Array(SIZE * SIZE), tone = new Float32Array(SIZE * SIZE), joint = new Float32Array(SIZE * SIZE);
  const shades = Array.from({ length: 64 }, () => rnd()), rows = 8, cols = 3;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = y * SIZE + x, v = y / SIZE * rows, row = Math.floor(v), u = x / SIZE * cols + (row % 2) * 0.5, col = Math.floor(u);
    const wobble = (fine[i] - 0.5) * 3, bh = SIZE / rows, bw = SIZE / cols;
    const edge = Math.min((u - col) * bw, (col + 1 - u) * bw, (v - row) * bh, (row + 1 - v) * bh) + wobble;
    const body = smooth(2.5, 6.5, edge), n = shades[(row * 7 + col % cols * 13) % 64];
    joint[i] = 1 - body;
    tone[i] = n;
    h[i] = body * (0.5 + n * 0.12 - smooth(0.68, 0.85, coarse[(i * 3 + 977) % h.length]) * 0.35) + fine[i] * 0.12 + grit[i] * 0.06;
  }
  matter.brick = surface(SIZE, h, 7, (i, x, y, o) => {
    const g = 0.72 + fine[i] * 0.4 + grit[i] * 0.12, soot = 1 - 0.2 * smooth(0.5, 1, coarse[i]);
    const n = tone[i], j = joint[i];
    o[0] = mix(mix(142, 104, n), 134, j) * g * soot; o[1] = mix(mix(98, 74, n), 125, j) * g * soot; o[2] = mix(mix(80, 64, n), 112, j) * g * soot;
    o[3] = 0.93; o[4] = 0;
  });
}

{ // plaque de blindage : peinture usée, rouille aux bords, soudures et boulons
  const h = new Float32Array(SIZE * SIZE), bolts = [];
  for (const a of [40, 148, 256, 364, 472]) for (const b of [40, 472]) bolts.push([a, b, 9], [b, a, 9]);
  const seam = (x, y) => Math.min(x, y, SIZE - 1 - x, SIZE - 1 - y);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = y * SIZE + x, e = seam(x, y), weld = Math.abs(y - 256 + (fine[i] - 0.5) * 6);
    h[i] = smooth(4, 12, e) * 0.5 + (weld < 7 ? (1 - weld / 7) * 0.2 : 0) + fine[i] * 0.06 + grit[i] * 0.04;
  }
  const bolt = domes(h, SIZE, bolts, 0.05);
  matter.steel = surface(SIZE, h, 6, (i, x, y, o) => {
    const e = seam(x, y), streak = fine[(y >> 3) * SIZE + x];
    const rust = smooth(0.5, 0.74, coarse[i] * 0.62 + fine[i] * 0.25 + (1 - smooth(0, 60, e)) * 0.24 + (bolt[i] ? 0.14 : 0) + streak * 0.1);
    const g = 0.82 + fine[i] * 0.25 + grit[i] * 0.1;
    o[0] = mix(96, 104, rust) * g; o[1] = mix(99, 74, rust) * g; o[2] = mix(92, 56, rust) * g;
    o[3] = mix(0.52, 0.93, rust) + grit[i] * 0.1; o[4] = mix(0.55, 0.12, rust);
  });
}

{ // béton coulé : pores, coulures, fissures
  const h = coarse.map((v, i) => v * 0.12 + fine[i] * 0.1 + grit[i] * 0.05), crack = new Float32Array(SIZE * SIZE);
  domes(h, SIZE, Array.from({ length: 260 }, () => [rnd() * SIZE, rnd() * SIZE, 1.2 + rnd() * 2]), -0.05);
  for (let n = 0; n < 9; n++) {
    let x = rnd() * SIZE, y = rnd() * SIZE, a = rnd() * 6.3;
    for (let s = 0; s < 260; s++) {
      a += (rnd() - 0.5) * 0.7; x += Math.cos(a); y += Math.sin(a);
      const i = (Math.floor(y) & SIZE - 1) * SIZE + (Math.floor(x) & SIZE - 1);
      crack[i] = 1; h[i] -= 0.25;
    }
  }
  matter.concrete = surface(SIZE, h, 7, (i, x, y, o) => {
    const drip = fine[(y >> 4) * SIZE + x], g = 0.72 + coarse[i] * 0.3 + drip * 0.14 + grit[i] * 0.08 - crack[i] * 0.35;
    o[0] = 150 * g; o[1] = 143 * g; o[2] = 129 * g; o[3] = 0.9; o[4] = 0;
  });
}

{ // peinture de char : camouflage à trois tons (multiplie la couleur du camp), éraflures, poussière
  const camo = fbm(SIZE, 3, 3), h = fine.map((v, i) => v * 0.1 + grit[i] * 0.05);
  matter.paint = surface(SIZE, h, 3, (i, x, y, o) => {
    const patch = camo[i] > 0.56 ? 0.52 : camo[i] < 0.4 ? 1.12 : 0.82;
    const worn = smooth(0.74, 0.86, coarse[i] * 0.5 + fine[i] * 0.5), g = patch * (0.85 + grit[i] * 0.18) * 200;
    o[0] = mix(g, 150, worn); o[1] = mix(g, 128, worn); o[2] = mix(g, 98, worn);
    o[3] = 0.62 + worn * 0.3 + fine[i] * 0.12; o[4] = 0.25;
  });
}

// Façade d'immeuble en ruine : une fenêtre par module
{
  const h = new Float32Array(SIZE * SIZE), hole = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = y * SIZE + x, w = (fine[i] - 0.5) * 12, dx = Math.abs((x & 255) - 128) + w, dy = Math.abs(y - 270) + w;
    hole[i] = dx < 46 && dy < 105 ? 1 : 0; // deux fenêtres par module
    h[i] = (hole[i] ? 0 : 0.6) + coarse[i] * 0.2 + fine[i] * 0.1;
  }
  matter.facade = surface(SIZE, h, 5, (i, x, y, o) => {
    const bare = smooth(0.7, 0.9, coarse[i]) * 0.6, g = 0.7 + fine[i] * 0.35, soot = hole[Math.max(0, i - SIZE * 60)] && !hole[i] ? 0.6 : 1;
    const dark = hole[i] ? 0.12 : 1;
    o[0] = mix(138, 112, bare) * g * dark * soot; o[1] = mix(129, 98, bare) * g * dark * soot; o[2] = mix(115, 86, bare) * g * dark * soot;
    o[3] = 0.95; o[4] = 0;
  });
}

const cloudTexture = dataTexture(Uint8Array.from({ length: SIZE * SIZE * 4 }, (_, k) => k % 4 === 3 ? 255 : coarse[k >> 2] * 255), SIZE);
const standard = (surfaceMaps, extra = {}) => new THREE.MeshStandardMaterial({ ...surfaceMaps, ...extra });
