"use strict";

// Générateur de QR codes : qrModules(texte) rend la grille, drawQr(canvas, texte) la dessine.
// Mode octet (UTF-8), correction moyenne (niveau M, 15 % d'erreurs), versions 1 à 10 (213 octets).
const QR_TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346]; // octets par version
const QR_CHECK = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];        // octets de correction par bloc
const QR_BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const QR_QUIET = 4;          // marge blanche obligatoire, en modules
const QR_CSS_SIZE = 220;     // côté visé, en pixels CSS
const QR_MASKS = [           // vrai = module à inverser (x : colonne, y : ligne)
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => x * y % 2 + x * y % 3 === 0,
  (x, y) => (x * y % 2 + x * y % 3) % 2 === 0,
  (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0,
];

// Produit dans le corps à 256 éléments (polynôme 0x11D).
function qrMultiply(a, b) {
  let r = 0;
  for (; b; b >>= 1) {
    if (b & 1) r ^= a;
    a = a << 1 ^ (a & 128 ? 0x11D : 0);
  }
  return r;
}

// Octets de correction de Reed-Solomon d'un bloc.
function qrCheckBytes(data, count) {
  let generator = [1], root = 1; // produit des (x - 2^i)
  for (let i = 0; i < count; i++) {
    const shifted = [...generator, 0];
    generator.forEach((g, k) => { shifted[k + 1] ^= qrMultiply(g, root); });
    generator = shifted;
    root = qrMultiply(root, 2);
  }
  const rest = [...data, ...Array(count).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const factor = rest[i];
    generator.forEach((g, k) => { rest[i + k] ^= qrMultiply(g, factor); });
  }
  return rest.slice(data.length);
}

// Texte -> version et suite de bits, blocs entrelacés.
function qrEncode(text) {
  const bytes = [...new TextEncoder().encode(text)];
  const room = v => QR_TOTAL[v - 1] - QR_CHECK[v - 1] * QR_BLOCKS[v - 1];
  const header = v => 4 + (v < 10 ? 8 : 16); // mode, puis longueur
  let version = 1;
  while (version <= 10 && header(version) + bytes.length * 8 > room(version) * 8) version++;
  if (version > 10) throw new Error("Texte trop long pour un QR code");

  const toBits = (value, length) => value.toString(2).padStart(length, "0");
  let bits = "0100" + toBits(bytes.length, header(version) - 4) + bytes.map(b => toBits(b, 8)).join("");
  bits += "0".repeat(Math.min(4, room(version) * 8 - bits.length)); // fin du message
  bits += "0".repeat(-bits.length & 7);
  const data = bits.match(/.{8}/g).map(b => parseInt(b, 2));
  for (let pad = 0xEC; data.length < room(version); pad ^= 0xEC ^ 0x11) data.push(pad);

  const count = QR_BLOCKS[version - 1], blocks = [];
  for (let i = 0, start = 0; i < count; i++) { // les derniers blocs ont parfois un octet de plus
    const end = start + Math.floor((data.length + i) / count);
    blocks.push(data.slice(start, end));
    start = end;
  }
  const checks = blocks.map(b => qrCheckBytes(b, QR_CHECK[version - 1]));
  const weave = lists => lists[lists.length - 1].flatMap((_, i) => lists.filter(l => i < l.length).map(l => l[i]));
  return { version, bits: [...weave(blocks), ...weave(checks)].map(b => toBits(b, 8)).join("") };
}

// Ajoute à une valeur ses bits de contrôle (code BCH).
function qrProtect(value, polynomial, extra) {
  let rest = value << extra;
  for (let bit = 31 - Math.clz32(polynomial); rest >> extra;) {
    rest ^= polynomial << 31 - Math.clz32(rest) - bit;
  }
  return value << extra | rest;
}

// Note de lisibilité du standard : plus elle est basse, mieux c'est.
function qrPenalty(grid) {
  const size = grid.length, line = cells => cells.map(Number).join("");
  let score = 0, dark = 0;
  for (const text of [...grid.map(line), ...grid.map((_, x) => line(grid.map(row => row[x])))]) {
    for (const run of text.match(/0{5,}|1{5,}/g) || []) score += run.length - 2;
    // Faux repères de coin, bordés de blanc d'un côté (la marge autour du code compte).
    score += 40 * [...`0000${text}0000`.matchAll(/(?=00001011101|10111010000)/g)].length;
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const c = grid[y][x];
    if (c) dark++;
    if (x && y && c === grid[y - 1][x] && c === grid[y][x - 1] && c === grid[y - 1][x - 1]) score += 3;
  }
  return score + 10 * Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size));
}

function qrModules(text) {
  const { version, bits } = qrEncode(text), size = version * 4 + 17;
  const base = Array.from({ length: size }, () => Array(size).fill(null)); // null = libre pour les données
  const set = (grid, x, y, dark) => { if (x >= 0 && y >= 0 && x < size && y < size) grid[y][x] = Boolean(dark); };
  // Carrés concentriques : anneaux sombres sauf ceux de la liste light.
  const target = (cx, cy, radius, light) => {
    for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) {
      set(base, cx + x, cy + y, !light.includes(Math.max(Math.abs(x), Math.abs(y))));
    }
  };

  for (let i = 0; i < size; i++) { // pointillés
    set(base, i, 6, i % 2 === 0);
    set(base, 6, i, i % 2 === 0);
  }
  const last = size - 7, places = version < 2 ? [] : version < 7 ? [6, last] : [6, (6 + last) / 2, last];
  for (const y of places) for (const x of places) { // petits repères, sauf sous les coins
    if (Math.abs(x - y) !== last - 6) target(x, y, 2, [1]);
  }
  for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4]]) target(x, y, 4, [2, 4]);
  if (version >= 7) {
    const info = qrProtect(version, 0x1F25, 12);
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3), b = size - 11 + i % 3;
      set(base, a, b, info >> i & 1);
      set(base, b, a, info >> i & 1);
    }
  }
  const drawFormat = (grid, mask) => { // niveau M = 00, suivi du masque ; écrit deux fois
    const info = qrProtect(mask, 0x537, 10) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const dark = info >> i & 1;
      set(grid, 8, i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, dark);
      set(grid, i < 8 ? size - 1 - i : i < 9 ? 7 : 14 - i, 8, dark);
    }
    set(grid, 8, size - 8, true);
  };
  drawFormat(base, 0); // réserve la place

  // Les données montent et descendent par bandes de deux colonnes, en partant de la droite.
  const free = [];
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--; // colonne des pointillés
    for (let i = 0; i < size; i++) for (const x of [right, right - 1]) {
      const y = up ? size - 1 - i : i;
      if (base[y][x] === null) free.push([x, y]);
    }
  }
  let best = null, bestScore = Infinity;
  QR_MASKS.forEach((flip, mask) => {
    const grid = base.map(row => [...row]);
    free.forEach(([x, y], i) => { grid[y][x] = (bits[i] === "1") !== flip(x, y); });
    drawFormat(grid, mask);
    const score = qrPenalty(grid);
    if (score < bestScore) { best = grid; bestScore = score; }
  });
  return best;
}

// Un module = un nombre entier de vrais pixels, pour des bords nets sur tous les écrans.
function drawQr(canvas, text) {
  const grid = qrModules(text), side = grid.length + 2 * QR_QUIET, ratio = window.devicePixelRatio || 1;
  const scale = Math.max(1, Math.round(QR_CSS_SIZE * ratio / side));
  // La marge grandit un peu jusqu'à un côté entier aussi en pixels CSS, sinon le navigateur floute.
  let css = Math.ceil(side * scale / ratio);
  for (let i = 0; i < 10 && Math.abs(css * ratio - Math.round(css * ratio)) > 0.001; i++) css++;
  canvas.width = canvas.height = Math.round(css * ratio);
  canvas.style.width = canvas.style.height = `${css}px`;
  canvas.style.imageRendering = "pixelated";
  const margin = Math.floor((canvas.width - grid.length * scale) / 2);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000";
  grid.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) ctx.fillRect(margin + x * scale, margin + y * scale, scale, scale);
  }));
}
