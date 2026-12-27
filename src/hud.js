"use strict";

// Affichage tête haute, dessiné par-dessus la 3D : viseur, radar, messages.
const hudCanvas = document.getElementById("canvas");
const ctx = hudCanvas.getContext("2d");
const HUD_FONT = 'Bahnschrift, "Arial Narrow", "Segoe UI", sans-serif';

// Vrai quand on joue au doigt (voir touch.js) : les commandes occupent le bas de l'écran.
const isTouch = () => document.body.classList.contains("touch");

// Vue choisie, gardée d'une partie à l'autre : dans la tourelle, ou derrière le tank.
let thirdPerson = localStorage.getItem("tank-view") === "3";
function setThirdPerson(on) {
  thirdPerson = on;
  localStorage.setItem("tank-view", on ? "3" : "1");
}

// Direction du regard. En conduite réaliste, la tourelle la rattrape avec du retard.
const viewAngle = t => t.look === undefined ? gunAngle(t) : t.look + t.glance;

// Point que suit la caméra extérieure : un peu en retard sur un char lourd.
const anchors = [{}, {}];
function cameraAnchor(t) {
  const a = anchors[t.id], now = performance.now(), dt = Math.min(0.1, (now - (a.time || 0)) / 1000);
  a.time = now;
  const snap = t.look === undefined || calmMotion || !(span(t.x - a.x, t.y - a.y) < 80);
  const k = snap ? 1 : 1 - Math.exp(-dt * 9);
  a.x = snap ? t.x : a.x + (t.x - a.x) * k;
  a.y = snap ? t.y : a.y + (t.y - a.y) * k;
  return a;
}

// Point que l'on vise : en ligne droite (le regard) ou en suivant la chute de l'obus.
function aimPoint(t, gaze, lift, falls) {
  const foe = game.tanks[1 - t.id], c = Math.cos(gaze), s = Math.sin(gaze), rise = Math.tan(lift);
  const sag = falls ? GRAVITY / (2 * (SHELL.speed * Math.cos(lift)) ** 2) : 0;
  for (let d = 20, left = false; ; d += 6) {
    const x = t.x + c * d, y = t.y + s * d, z = GUN_HEIGHT + d * rise - sag * d * d, out = outside(x, y);
    const wall = !(left && out) && z < wallTop(x, y), hit = foe.hp > 0 && z < TANK_TOP && span(foe.x - x, foe.y - y) < TANK.radius;
    if (wall || hit || z <= 0 || d > 3000) return { x, y, z: Math.max(0, z), d };
    left = out;
  }
}

// Lève le canon du modèle 3D autour de son axe, à l'entrée de la tourelle.
function poseBarrel(barrel, t) {
  const a = t.lift || 0, c = Math.cos(a), s = Math.sin(a), back = 5 * t.recoil;
  barrel.rotation.z = a;
  barrel.position.set(8 - 8 * c + GUN_HEIGHT * s - back * c, GUN_HEIGHT - 8 * s - GUN_HEIGHT * c - back * s, 0);
}

// Zone couverte par les ombres : tout le terrain, ou les environs du tank s'il est trop grand.
function shadowSpot(views) {
  const whole = span(W, H) / 2 + 68, tank = views.length === 1 && views[0].tank;
  if (whole <= 800 || !tank) return { x: W / 2, y: H / 2, r: whole };
  return { x: Math.round(tank.x / CELL) * CELL, y: Math.round(tank.y / CELL) * CELL, r: 800 };
}

// Une vue plein écran contre le bot, deux vues superposées à deux joueurs.
function layoutViews(w, h) {
  if (game.state === "menu") return [{ x: 0, y: 0, w, h, tank: null }];
  if (game.bots[1]) return [{ x: 0, y: 0, w, h, tank: game.tanks[0] }];
  const half = Math.floor((h - 4) / 2);
  return [
    { x: 0, y: 0, w, h: half, tank: game.tanks[0] },
    { x: 0, y: h - half, w, h: half, tank: game.tanks[1] },
  ];
}

function draw() {
  const w = hudCanvas.clientWidth, h = hudCanvas.clientHeight;
  if (!w || !h) return;
  const ratio = Math.min(2, devicePixelRatio);
  const pw = Math.round(w * ratio), ph = Math.round(h * ratio);
  if (hudCanvas.width !== pw || hudCanvas.height !== ph) {
    hudCanvas.width = pw;
    hudCanvas.height = ph;
  }
  const views = layoutViews(w, h);
  if (window.view3d) window.view3d.render(views, w, h);

  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (views.length > 1) {
    ctx.fillStyle = "#23261f";
    ctx.fillRect(0, views[0].h, w, views[1].y - views[0].h);
  }
  for (const v of views) {
    if (!v.tank) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(v.x, v.y, v.w, v.h);
    ctx.clip();
    ctx.translate(v.x, v.y);
    drawHud(v, views.length > 1);
    ctx.restore();
  }
}

function drawHud(v, split) {
  const t = v.tank;
  if (t.hurt > 0) drawHurt(v, t.hurt / HURT_TIME);
  if (t.hp > 0) {
    const aim = v.aim || { x: v.w / 2, y: v.h / 2 };
    if (v.look) { // croix : le regard ; cercle : là où pointe vraiment le canon
      drawCrosshair(v.look.x, v.look.y, t);
      drawGunCircle(aim, t);
    } else drawCrosshair(aim.x, aim.y, t);
    if (t.look !== undefined) {
      const speed = `${Math.round(span(t.vx, t.vy) * 0.35)} km/h`;
      if (isTouch()) drawText(speed, v.w / 2, 24, 14, "#f1ead6", "center");
      else drawText(speed, thirdPerson ? 16 : 112, v.h - 22, 18, "#f1ead6", "left");
    }
    if (thirdPerson) { /* le châssis se voit directement */ }
    else if (isTouch()) drawHullGauge(v.w / 2, v.h - 38, t, 0.7);
    else drawHullGauge(58, v.h - 58, t);
  }
  drawRadar(v);
  if (prefs.fps && t.id === 0) drawText(`${shownFps} images/s`, 16, isTouch() ? 74 : split ? 50 : 24, 14, "#f1ead6", "left");
  if (split) drawText(`Joueur ${t.id + 1}`, 16, 24, 18, COLORS[t.id].light, "left");
  if (game.state === "countdown") drawBanner(v, `Manche ${game.round}`);
  if (game.state === "roundEnd") drawBanner(v, game.banner);

  const canAim = game.state === "countdown" || game.state === "play";
  if (t.id === 0 && canAim && !game.paused && !document.pointerLockElement && !isTouch()) {
    drawText("Cliquez pour viser à la souris", v.w / 2, v.h * (thirdPerson ? 0.52 : 0.68), 17, "#f1ead6", "center");
  }
}

function drawText(text, x, y, size, color, align) {
  ctx.font = `700 ${size}px ${HUD_FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgb(35 38 31 / 0.8)";
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function drawBanner(v, text) {
  const size = Math.min(40, v.h * 0.12), y = v.h * 0.24;
  ctx.fillStyle = "rgb(35 38 31 / 0.8)";
  ctx.fillRect(0, y - size, v.w, size * 2);
  ctx.fillStyle = "#f1ead6";
  ctx.font = `700 ${size}px ${HUD_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, v.w / 2, y + 2);
}

function drawCrosshair(x, y, t) {
  const ready = t.cooldown <= 0;
  const strokeCross = (inner, outer, diagonal) => {
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + (diagonal ? Math.PI / 4 : 0);
      ctx.moveTo(x + Math.cos(a) * inner, y + Math.sin(a) * inner);
      ctx.lineTo(x + Math.cos(a) * outer, y + Math.sin(a) * outer);
    }
    ctx.stroke();
  };
  const gap = ready ? 7 : 11; // s'écarte pendant le rechargement
  ctx.strokeStyle = "rgb(35 38 31 / 0.75)";
  ctx.lineWidth = 5;
  strokeCross(gap, gap + 11, false);
  ctx.strokeStyle = ready ? "#fffbe9" : "#c9c3ae";
  ctx.lineWidth = 2;
  strokeCross(gap, gap + 11, false);
  if (t.hitMark > 0) { // votre tir a touché
    ctx.strokeStyle = "#e0442a";
    ctx.lineWidth = 3;
    strokeCross(9, 21, true);
  }
}

// Cercle : là où l'obus va vraiment tomber, avec la distance.
function drawGunCircle({ x, y, spot }, t) {
  const aligned = Math.abs(angleDiff(gunAngle(t), t.look)) < 0.02 && Math.abs(t.lift - t.liftGoal) < 0.01;
  for (const [color, width] of [["rgb(35 38 31 / 0.75)", 5], [aligned ? "#8fe07a" : "#ffb347", 2]]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.stroke();
  }
  const left = clamp(t.cooldown / (t.rapid > 0 ? SHELL.rapidCooldown : SHELL.cooldown), 0, 1);
  if (left > 0) { // rechargement : l'anneau se remplit
    ctx.strokeStyle = "#fffbe9";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, 19, -Math.PI / 2, -Math.PI / 2 + (1 - left) * Math.PI * 2);
    ctx.stroke();
  }
  if (spot) drawText(`${Math.round(spot.d * METERS)} m`, x + 27, y + 1, 14, "#f1ead6", "left");
  if (t.deflected > 0) drawText("Ricochet", x, y + 40, 16, "#ffcf7a", "center");
}

function drawHurt(v, strength) {
  const g = ctx.createRadialGradient(v.w / 2, v.h / 2, v.h * 0.35, v.w / 2, v.h / 2, v.w * 0.62);
  g.addColorStop(0, "rgb(190 40 20 / 0)");
  g.addColorStop(1, `rgb(190 40 20 / ${0.75 * strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, v.w, v.h);
}

// Orientation du châssis par rapport au regard (le haut = là où l'on vise).
function drawHullGauge(x, y, t, scale = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.fillStyle = "rgb(35 38 31 / 0.7)";
  ctx.beginPath();
  ctx.arc(0, 0, 42, 0, Math.PI * 2);
  ctx.fill();
  ctx.rotate(-Math.PI / 2);
  ctx.save();
  ctx.rotate(t.angle - viewAngle(t));
  drawMiniTank(ctx, t, 1.15);
  ctx.restore();
  ctx.rotate(gunAngle(t) - viewAngle(t));
  ctx.fillStyle = "#fffbe9";
  ctx.fillRect(0, -2, 34, 4);
  ctx.beginPath();
  ctx.arc(0, 0, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawRadar(v) {
  const touch = isTouch(), share = touch && v.w < v.h * 1.3 ? 0.36 : 0.26;
  const w = Math.min(240, v.w * share, v.h * 0.42 * COLS / ROWS), k = w / W, h = H * k;
  ctx.save();
  ctx.translate(v.w - w - 16, touch ? 16 : v.h - h - 16);
  ctx.fillStyle = "rgb(35 38 31 / 0.82)";
  ctx.fillRect(-5, -5, w + 10, h + 10);
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
  ctx.scale(k, k);
  ctx.fillStyle = "#cdbd92";
  ctx.fillRect(0, 0, W, H);
  game.grid.forEach((row, y) => row.forEach((tile, x) => {
    if (tile === ".") return;
    ctx.fillStyle = tile === "#" ? "#4b5257" : "#b0613f";
    ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
  }));
  for (const b of game.bonuses) dot(b.x, b.y, 16 * W / 960, BONUS_COLORS[b.kind]);

  if (v.tank.hp > 0) { // champ de vision
    const a = viewAngle(v.tank);
    ctx.fillStyle = "rgb(255 251 233 / 0.4)";
    ctx.beginPath();
    ctx.moveTo(v.tank.x, v.tank.y);
    ctx.arc(v.tank.x, v.tank.y, 170 * W / 960, a - Math.PI / 4, a + Math.PI / 4);
    ctx.fill();
  }
  const big = W / 960; // les repères gardent leur taille à l'écran sur une grande carte
  if (v.look && v.aim && v.aim.spot) { // point de chute
    ctx.strokeStyle = "#23261f";
    ctx.lineWidth = 4 * big;
    ctx.beginPath();
    ctx.arc(v.aim.spot.x, v.aim.spot.y, 13 * big, 0, Math.PI * 2);
    ctx.stroke();
  }
  for (const t of game.tanks) {
    if (t.hp <= 0) continue;
    ctx.save();
    ctx.translate(t.x, t.y);
    ctx.rotate(t.angle);
    ctx.scale(big, big);
    drawMiniTank(ctx, t, 1.35);
    ctx.rotate(t.turret);
    ctx.fillStyle = "#11130f";
    ctx.fillRect(0, -4, 38, 8);
    ctx.restore();
  }
  for (const s of game.shells) dot(s.x, s.y, 9 * big, "#23261f");
  ctx.restore();
}

function dot(x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

// Pastille d'un bonus, centrée en 0,0 (sert aussi de texture à la 3D).
function paintBonus(g, kind) {
  const disc = (r, color) => {
    g.fillStyle = color;
    g.beginPath();
    g.arc(0, 0, r, 0, Math.PI * 2);
    g.fill();
  };
  disc(16, "#f8f3e3");
  disc(13, BONUS_COLORS[kind]);
  g.fillStyle = "#fff";
  g.beginPath();
  if (kind === "repair") {
    g.rect(-7, -2, 14, 4);
    g.rect(-2, -7, 4, 14);
  } else if (kind === "rapid") {
    for (const [x, y] of [[2, -8], [-5, 1], [-1, 1], [-2, 8], [5, -2], [1, -2]]) g.lineTo(x, y);
  } else {
    for (const [x, y] of [[0, -8], [6, -5], [5, 3], [0, 8], [-5, 3], [-6, -5]]) g.lineTo(x, y);
  }
  g.fill();
}
