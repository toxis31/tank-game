"use strict";

// Dessins 2D partagés par le jeu, l'entraînement et le cours.

function fitCanvas(canvas) {
  const ratio = Math.min(2, devicePixelRatio), w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
  }
  const g = canvas.getContext("2d");
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, w, h);
  return { g, w, h };
}

// Châssis vu de dessus, avant vers +x.
function drawMiniTank(g, t, scale) {
  g.save();
  g.scale(scale, scale);
  g.fillStyle = "#11130f";
  g.fillRect(-17, -16, 34, 8);
  g.fillRect(-17, 8, 34, 8);
  g.fillStyle = COLORS[t.id].body;
  g.fillRect(-15, -10, 30, 20);
  g.fillStyle = COLORS[t.id].light;
  g.fillRect(10, -10, 5, 20);
  g.restore();
}

// arena : { grid (texte de COLS x ROWS cases), tanks, shells, bonuses }
function paintArena(g, arena) {
  const disc = (x, y, r, color) => {
    g.fillStyle = color;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  };
  g.fillStyle = "#cdbd92";
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < arena.grid.length; i++) {
    if (arena.grid[i] === ".") continue;
    g.fillStyle = arena.grid[i] === "#" ? "#4b5257" : "#b0613f";
    g.fillRect(i % COLS * CELL, Math.floor(i / COLS) * CELL, CELL, CELL);
  }
  for (const b of arena.bonuses) disc(b.x, b.y, 14, BONUS_COLORS[b.kind]);
  for (const t of arena.tanks) {
    if (t.hp <= 0) { disc(t.x, t.y, 20, "rgb(35 38 31 / 0.55)"); continue; }
    g.save();
    g.translate(t.x, t.y);
    if (t.shield) {
      g.strokeStyle = BONUS_COLORS.shield;
      g.lineWidth = 5;
      g.beginPath();
      g.arc(0, 0, 29, 0, Math.PI * 2);
      g.stroke();
    }
    g.rotate(t.angle);
    drawMiniTank(g, t, 1.25);
    g.rotate(t.turret);
    g.fillStyle = "#11130f";
    g.fillRect(0, -4, 34, 8);
    g.restore();
    for (let n = 0; n < MAX_HP; n++) { // points de vie
      g.fillStyle = n < t.hp ? COLORS[t.id].body : "rgb(35 38 31 / 0.25)";
      g.fillRect(t.x - 25 + n * 18, t.y - 40, 14, 8);
    }
  }
  for (const s of arena.shells) disc(s.x, s.y, 8, "#23261f");
}

// ---------- Ce que voit le réseau ----------
// d : { map, probabilities: [rotation, déplacement, tir], filters: { size, count, data } ou null }
const MAP_COLORS = ["#4b5257", "#b0613f", "#e0a526", "#4f9a4a", "#23261f"]; // ordre de MAP_CHANNELS
function drawMind(canvas, d) {
  const { g, w, h } = fitCanvas(canvas);
  if (!d) return;
  const LABEL = 15, side = Math.min(h - LABEL, w * 0.45);
  const label = (text, x) => {
    g.font = '12px "Segoe UI", system-ui, sans-serif';
    g.textAlign = "left";
    g.textBaseline = "alphabetic";
    g.fillStyle = "#6a6b5c";
    g.fillText(text, x, h - 2);
  };

  // 1. Carte d'entrée, le tank au centre et tourné vers le haut
  const cell = side / MAP_SIZE, channels = d.map.length / MAP_SIZE ** 2;
  g.fillStyle = "#ddd2b2";
  g.fillRect(0, 0, side, side);
  for (let i = 0; i < MAP_SIZE * MAP_SIZE; i++) {
    for (let c = 0; c < MAP_COLORS.length; c++) {
      const v = d.map[i * channels + c];
      if (!v) continue;
      g.globalAlpha = 0.25 + 0.75 * v;
      g.fillStyle = MAP_COLORS[c];
      g.fillRect(i % MAP_SIZE * cell, Math.floor(i / MAP_SIZE) * cell, cell, cell);
    }
  }
  g.globalAlpha = 1;
  g.fillStyle = COLORS[0].body;
  const mid = side / 2;
  g.beginPath();
  g.moveTo(mid, mid - cell * 0.7);
  g.lineTo(mid + cell * 0.5, mid + cell * 0.5);
  g.lineTo(mid - cell * 0.5, mid + cell * 0.5);
  g.fill();
  label("Carte (obus en jaune)", 0);

  // 3. Décision, à droite
  const barsW = Math.min(130, w * 0.3), barsX = w - barsW;
  drawDecision(g, d.probabilities, barsX, barsW, side);
  label("Décision", barsX);

  // 2. Première couche de convolution, entre les deux
  const x0 = side + 16, space = barsX - 16 - x0;
  if (!d.filters) {
    label("Sans convolution", x0);
    return;
  }
  const { size, count, data } = d.filters;
  let fit = null;
  for (let cols = 1; cols <= count; cols++) {
    const s = Math.min((space + 4) / cols, (side + 4) / Math.ceil(count / cols)) - 4;
    if (!fit || s > fit.s) fit = { cols, s };
  }
  let max = 1e-6;
  for (let i = 0; i < size * size * count; i++) max = Math.max(max, data[i]);
  for (let f = 0; f < count; f++) {
    const x = x0 + (f % fit.cols) * (fit.s + 4), y = Math.floor(f / fit.cols) * (fit.s + 4), c = fit.s / size;
    g.fillStyle = "#e4dabd";
    g.fillRect(x, y, fit.s, fit.s);
    g.fillStyle = "#14504f";
    for (let i = 0; i < size * size; i++) {
      const v = data[i * count + f];
      if (v <= 0) continue;
      g.globalAlpha = v / max;
      g.fillRect(x + i % size * c, y + Math.floor(i / size) * c, c + 0.3, c + 0.3);
    }
    g.globalAlpha = 1;
  }
  label(space < 130 ? "Filtres" : d.filters.label || `${count} filtres de convolution`, x0);
}

function drawDecision(g, [turn, drive, fire], x, w, h) {
  const sum = (list, from, to) => list.slice(from, to).reduce((a, b) => a + b, 0);
  const rows = [
    ["Gauche", sum(turn, 0, 3)], ["Droite", sum(turn, 4, 7)],
    ["Avancer", drive[2]], ["Reculer", drive[0]], ["Tirer", fire[1]],
  ];
  const step = h / rows.length, thick = Math.min(10, step * 0.5), bar = x + 56;
  g.font = '12px "Segoe UI", system-ui, sans-serif';
  g.textAlign = "left";
  g.textBaseline = "middle";
  rows.forEach(([name, p], i) => {
    const y = step * (i + 0.5);
    g.fillStyle = "#23261f";
    g.fillText(name, x, y);
    g.fillStyle = "#ddd2b2";
    g.fillRect(bar, y - thick / 2, w - 56, thick);
    g.fillStyle = "#1f7a78";
    g.fillRect(bar, y - thick / 2, (w - 56) * p, thick);
  });
}
