"use strict";

// Conduite réaliste, utilisée quand game.heavy est vrai : le char a du poids, et la tourelle
// suit le regard à sa propre vitesse. sim.js l'appelle à la place de la conduite d'origine ;
// l'entraînement des IA ne la connaît pas et garde les règles de base.
// Vitesses en unités par seconde, angles en radians.
const HEAVY = {
  forward: 130, reverse: 70, // vitesses maximales
  power: 150, brake: 280, roll: 150, // accélération, freinage, ralentissement sans accélérer
  turn: 2.1, spin: 8,        // rotation du châssis, et sa mise en route
  turret: 1.9, turretSpin: 14, // rotation de la tourelle, et sa mise en route
  grip: 7,                   // plus petit : le char dérape davantage
  spring: 90, damping: 8,    // suspension
};

// Obus réalistes : rapides, longs à recharger, et qui ne ricochent qu'en frôlant l'acier.
const ARCADE_SHELL = { ...SHELL };
const HEAVY_SHELL = { speed: 820, cooldown: 1.7, rapidCooldown: 0.75, graze: 0.45 };
const GLANCE = 0.4; // blindage : dévie un obus arrivant à plus de 66° de la perpendiculaire

const approach = (value, goal, step) => value + clamp(goal - value, -step, step);

function startHeavy(t) {
  Object.assign(t, { look: gunAngle(t), glance: 0, vx: 0, vy: 0, spin: 0, sway: 0, pitch: 0, pitchV: 0, roll: 0, rollV: 0 });
}

function setHeavy(on) {
  game.heavy = on;
  Object.assign(SHELL, on ? HEAVY_SHELL : ARCADE_SHELL);
  if (!on) for (const t of game.tanks) delete t.look;
}

// Le joueur tourne son regard (souris ou doigt).
function aimBy(t, angle) {
  if (!game.heavy) { t.turret += angle; return; }
  if (t.look === undefined) startHeavy(t);
  if (glancing) t.glance += angle;
  else t.look += angle;
}

// Regarder autour de soi sans bouger la tourelle (touche C maintenue).
let glancing = false;
function setGlancing(on) {
  glancing = on;
  if (!on && game.tanks[0]) game.tanks[0].glance = 0;
}

function driveHeavy(t, input, dt) {
  if (t.look === undefined) startHeavy(t);
  const bot = !!game.bots[t.id];
  t.deflected = Math.max(0, (t.deflected || 0) - dt);

  // Châssis. Les bots visent avec lui : leur rotation démarre plus vite.
  t.spin = approach(t.spin, input.turn * HEAVY.turn, (bot ? 40 : HEAVY.spin) * dt);
  t.angle += t.spin * dt;
  const c = Math.cos(t.angle), s = Math.sin(t.angle);
  const ahead = t.vx * c + t.vy * s, side = (t.vy * c - t.vx * s) * Math.exp(-HEAVY.grip * dt);
  const top = input.drive < 0 ? HEAVY.reverse : HEAVY.forward;
  const wish = input.drive * top * (1 - 0.3 * Math.abs(input.turn)); // tourner freine
  let rate = HEAVY.roll;
  if (input.drive && ahead * input.drive < 0) rate = HEAVY.brake;
  else if (Math.abs(ahead) < Math.abs(wish)) rate = HEAVY.power * (1.3 - Math.abs(ahead) / top); // le moteur s'essouffle
  const speed = approach(ahead, wish, rate * dt);

  const oldX = t.x, oldY = t.y;
  t.x += (speed * c - side * s) * dt;
  t.y += (speed * s + side * c) * dt;
  keepOutOfWalls(t);
  t.vx = (t.x - oldX) / dt; // un mur arrête vraiment le char
  t.vy = (t.y - oldY) / dt;
  const moved = t.vx * c + t.vy * s;
  if (Math.abs(speed - moved) > 45) t.pitchV -= Math.sign(speed) * 0.8; // choc
  t.trail += span(t.vx, t.vy) * dt;
  if (t.trail > 7) { t.trail = 0; stampTracks(t); }

  // Tourelle : elle rattrape le regard, en compensant la rotation du châssis.
  if (bot) t.look = gunAngle(t);
  else {
    t.look += (input.aim || 0) * TANK.aimTurn * dt;
    const gap = angleDiff(t.look, gunAngle(t));
    t.sway = approach(t.sway, clamp(gap * 10 - t.spin, -HEAVY.turret, HEAVY.turret), HEAVY.turretSpin * dt);
    t.turret += t.sway * dt;
  }

  // Suspension : la caisse se cabre, pique et penche. Seulement visuel.
  const push = clamp((moved - ahead) / dt, -400, 400);
  t.pitchV += ((push * 0.00032 - t.pitch) * HEAVY.spring - t.pitchV * HEAVY.damping) * dt;
  t.rollV += ((-moved * t.spin * 0.0002 - t.roll) * HEAVY.spring - t.rollV * HEAVY.damping) * dt;
  t.pitch = clamp(t.pitch + t.pitchV * dt, -0.12, 0.12);
  t.roll = clamp(t.roll + t.rollV * dt, -0.1, 0.1);
}

// L'obus glisse-t-il sur le blindage ? On cherche la plaque touchée (avant, arrière ou flanc)
// et l'angle d'arrivée. Un coup trop rasant est dévié sans dégât.
function glanceOff(t, s) {
  if (t.shield || t.safe > 0) return false;
  const c = Math.cos(t.angle), n = Math.sin(t.angle), dx = s.x - t.x, dy = s.y - t.y;
  const ahead = (dx * c + dy * n) / 19, side = (dy * c - dx * n) / 14;
  const [nx, ny] = Math.abs(ahead) > Math.abs(side) ? [c * Math.sign(ahead), n * Math.sign(ahead)] : [-n * Math.sign(side), c * Math.sign(side)];
  const into = -(s.vx * nx + s.vy * ny);
  if (into > GLANCE * SHELL.speed) return false;
  if (into > 0) { s.vx += 2 * into * nx; s.vy += 2 * into * ny; }
  s.glanced = t.id;
  s.bounced = true;
  s.bounces = 0;
  if (s.owner !== t.id) game.tanks[s.owner].deflected = 1; // message à l'écran
  burst(s.x, s.y, ["#fff3c4", "#e0a526"], 6, 110);
  sound("bounce");
  return true;
}

// Recul : le tir repousse le char et secoue la caisse.
function kickHeavy(t) {
  const gun = gunAngle(t);
  if (!game.bots[t.id]) game.shake = Math.max(game.shake, 7);
  t.vx -= Math.cos(gun) * 22;
  t.vy -= Math.sin(gun) * 22;
  t.pitchV += Math.cos(t.turret) * 0.75;
  t.rollV -= Math.sin(t.turret) * 0.75;
}
