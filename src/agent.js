"use strict";

// Le pilote « réseau de neurones » : ce qu'il voit, ce qu'il peut faire.
// Comme les bots, il ne fait qu'appuyer sur des touches.

const DECISION = 12;                 // pas de simulation par décision : 0,1 s
const MAP_SIZE = 11, MAP_SPACING = 44; // carte de 11 x 11 points autour du tank
const MAP_CHANNELS = ["acier", "brique", "danger", "bonus", "adversaire"];
const MAP_LENGTH = MAP_SIZE * MAP_SIZE * MAP_CHANNELS.length;
const MEASURES = 36;

// Rotation : durée d'appui sur gauche/droite, en pas de simulation.
const TURNS = [-12, -4, -1, 0, 1, 4, 12];
const HEADS = [TURNS.length, 3, 2];  // rotation, déplacement, tir
const LOGITS = HEADS.reduce((a, b) => a + b);
const NET_OUTPUTS = LOGITS + 1;      // + estimation de la récompense à venir

const newNet = config => new Net(config, MAP_SIZE, MAP_CHANNELS.length, MEASURES, NET_OUTPUTS);

// Touches pressées au pas k (0 à 11) d'une décision [rotation, déplacement, tir].
function actionInput(action, k) {
  const turn = TURNS[action[0]], length = Math.abs(turn);
  return {
    turn: k < length ? Math.sign(turn) : 0,
    drive: action[1] - 1,
    fire: action[2] === 1 && k >= Math.min(length, DECISION - 1), // tire une fois tourné
  };
}

// ---------- Observation ----------
// Tout est exprimé par rapport au tank : devant = haut de la carte.
// memo garde la position précédente de l'adversaire, pour estimer sa vitesse.
function observe(me, foe, memo, map, mapAt, out, at) {
  const cos = Math.cos(me.angle), sin = Math.sin(me.angle);
  const toLocal = (dx, dy) => [dx * cos + dy * sin, dy * cos - dx * sin]; // [devant, droite]
  const channels = MAP_CHANNELS.length, half = MAP_SIZE >> 1;

  // --- Carte (entrée des convolutions) ---
  map.fill(0, mapAt, mapAt + MAP_LENGTH);
  for (let row = 0; row < MAP_SIZE; row++) {
    const ahead = (half - row) * MAP_SPACING;
    for (let col = 0; col < MAP_SIZE; col++) {
      const side = (col - half) * MAP_SPACING;
      const tile = tileAt(me.x + ahead * cos - side * sin, me.y + ahead * sin + side * cos);
      if (tile !== ".") map[mapAt + (row * MAP_SIZE + col) * channels + (tile === "#" ? 0 : 1)] = 1;
    }
  }
  const plot = (x, y, channel, value) => {
    const [ahead, side] = toLocal(x - me.x, y - me.y);
    const row = half - Math.round(ahead / MAP_SPACING), col = half + Math.round(side / MAP_SPACING);
    if (row < 0 || col < 0 || row >= MAP_SIZE || col >= MAP_SIZE) return;
    const i = mapAt + (row * MAP_SIZE + col) * channels + channel;
    map[i] = Math.max(map[i], value);
  };
  for (const b of game.bonuses) plot(b.x, b.y, 3, 1);
  plot(foe.x, foe.y, 4, 1);

  // Obus : trajectoires prévues, et premier impact si l'on ne bouge pas.
  let threat = null, impact = DODGE_STEPS;
  for (const s of game.shells) {
    const path = forecastShell(s, me.id);
    for (let i = 0; i < path.length; i += 6) if (path[i].harmful) plot(path[i].x, path[i].y, 2, 1 - i / 60);
    for (let i = 0; i < impact && i < path.length; i++) {
      if (path[i].harmful && dist(path[i], me) < TANK.radius + SHELL.radius + 6) { impact = i; threat = s; }
    }
  }

  // --- Mesures ---
  const gap = dist(me, foe), delay = gap / SHELL.speed;
  const vx = memo.x === undefined ? 0 : (foe.x - memo.x) / (DECISION * STEP);
  const vy = memo.x === undefined ? 0 : (foe.y - memo.y) / (DECISION * STEP);
  memo.x = foe.x;
  memo.y = foe.y;
  const aim = {
    x: clamp(foe.x + vx * delay, TANK.radius, W - TANK.radius),
    y: clamp(foe.y + vy * delay, TANK.radius, H - TANK.radius),
  };
  const bearing = Math.atan2(aim.y - me.y, aim.x - me.x), off = angleDiff(bearing, me.angle);
  const clear = traceShot(me, bearing, aim) === "foe";
  const shot = traceShot(me, me.angle, aim);
  const foeAim = angleDiff(Math.atan2(me.y - foe.y, me.x - foe.x), gunAngle(foe));
  const route = Bot.prototype.navigate(me, foe), way = angleDiff(route.angle, me.angle);
  const [foeAhead, foeSide] = toLocal(vx, vy);
  const unit = v => clamp(v, -1, 1);
  let bonus = null;
  for (const b of game.bonuses) if (!bonus || dist(b, me) < dist(bonus, me)) bonus = b;
  const toBonus = bonus ? angleDiff(Math.atan2(bonus.y - me.y, bonus.x - me.x), me.angle) : 0;
  let ownShells = 0;
  for (const s of game.shells) if (s.owner === me.id) ownShells++;
  const threatWay = threat ? toLocal(threat.vx / SHELL.speed, threat.vy / SHELL.speed) : [0, 0];
  const threatAt = threat ? toLocal(threat.x - me.x, threat.y - me.y) : [0, 0];

  out.set([
    // où est l'adversaire, à plusieurs échelles pour viser finement
    Math.min(1.9, gap / 600), Math.cos(off), Math.sin(off), unit(off * 30), unit(off * 8), unit(off * 2),
    clear ? 1 : 0, shot === "foe" ? 1 : 0, shot === "self" ? 1 : 0,
    unit(foeAhead / TANK.forward), unit(foeSide / TANK.forward), Math.cos(foeAim), Math.sin(foeAim),
    // état des deux tanks
    me.hp / MAX_HP, foe.hp / MAX_HP, me.shield ? 1 : 0, foe.shield ? 1 : 0, me.rapid > 0 ? 1 : 0,
    me.cooldown <= 0 ? 1 : 0, clamp(me.cooldown / SHELL.cooldown, 0, 1), ownShells / SHELL.maxAlive,
    // obus menaçant
    threat ? 1 : 0, 1 - impact / DODGE_STEPS, threatWay[0], threatWay[1],
    unit(threatAt[0] / 250), unit(threatAt[1] / 250),
    // chemin vers l'adversaire
    Math.cos(way), Math.sin(way), route.fire ? 1 : 0,
    // bonus le plus proche
    bonus ? 1 : 0, bonus ? Math.cos(toBonus) : 0, bonus ? Math.sin(toBonus) : 0,
    bonus ? Math.min(1, dist(bonus, me) / 500) : 0,
    foe.safe > 0 ? 1 : 0, foe.rapid > 0 ? 1 : 0,
  ], at);
  return { clear, off, route: route.angle };
}

// ---------- Choix d'une action ----------
// Tire au sort chaque commande selon les probabilités du réseau.
// Renvoie le logarithme de la probabilité de l'ensemble.
function chooseAction(out, at, action) {
  let logp = 0, from = at;
  for (let h = 0; h < HEADS.length; h++) {
    const probs = softmax(out, from, HEADS[h]);
    let pick = 0, left = Math.random();
    while (pick < HEADS[h] - 1 && (left -= probs[pick]) > 0) pick++;
    action[h] = pick;
    logp += Math.log(probs[pick] + 1e-9);
    from += HEADS[h];
  }
  return logp;
}

// Pour jouer sans apprendre. heat : part de hasard, de 1 (comme à l'entraînement) à 0
// (toujours la commande la plus probable).
function playAction(out, at, action, heat) {
  if (heat === 1) { chooseAction(out, at, action); return; }
  for (let h = 0, from = at; h < HEADS.length; from += HEADS[h++]) {
    let best = 0;
    for (let j = 1; j < HEADS[h]; j++) if (out[from + j] > out[from + best]) best = j;
    if (heat > 0) {
      let sum = 0;
      const weight = j => Math.exp((out[from + j] - out[from + best]) / heat);
      for (let j = 0; j < HEADS[h]; j++) sum += weight(j);
      let pick = 0, left = Math.random() * sum;
      while (pick < HEADS[h] - 1 && (left -= weight(pick)) > 0) pick++;
      best = pick;
    }
    action[h] = best;
  }
}

const softmaxBuffers = {};
function softmax(values, at, length) {
  const probs = softmaxBuffers[length] || (softmaxBuffers[length] = new Float64Array(length));
  let max = -Infinity, sum = 0;
  for (let i = 0; i < length; i++) max = Math.max(max, values[at + i]);
  for (let i = 0; i < length; i++) sum += probs[i] = Math.exp(values[at + i] - max);
  for (let i = 0; i < length; i++) probs[i] /= sum;
  return probs;
}

// ---------- Pilote utilisable dans le jeu, à la place d'un Bot ----------
class NeuralBot {
  constructor(id, net, label = "Votre IA", heat = 1) {
    this.id = id;
    this.net = net;
    this.heat = heat;
    this.level = { label };
    this.map = new Float32Array(MAP_LENGTH);
    this.measures = new Float32Array(MEASURES);
    this.action = [3, 1, 0];
    this.reset();
  }

  reset() {
    this.memo = {};
    this.tick = 0;
  }

  control(me, foe) {
    if (this.tick === 0) {
      observe(me, foe, this.memo, this.map, 0, this.measures, 0);
      playAction(this.net.forward(this.map, this.measures, 1), 0, this.action, this.heat);
    }
    const input = actionInput(this.action, this.tick);
    this.tick = (this.tick + 1) % DECISION;
    return input;
  }
}

// ---------- Élève de la page « Cours » ----------
// Il prend toujours la commande la plus probable (argmax). delay : nombre de décisions
// entre ce qu'il voit et ce qu'il fait, pour imiter une puce trop lente.
class Student extends NeuralBot {
  constructor(id, net, delay = 0, label = "Votre réseau") {
    super(id, net, label);
    this.delay = delay;
  }

  reset() {
    super.reset();
    this.queue = [];
  }

  control(me, foe) {
    if (this.tick === 0) {
      observe(me, foe, this.memo, this.map, 0, this.measures, 0);
      const out = this.out = this.net.forward(this.map, this.measures, 1);
      let at = 0;
      this.queue.push(HEADS.map(size => {
        const probs = softmax(out, at, size);
        at += size;
        return probs.indexOf(Math.max(...probs));
      }));
      if (this.queue.length <= this.delay) this.action = [3, 1, 0]; // rien n'est encore arrivé
      while (this.queue.length > this.delay) this.action = this.queue.shift();
    }
    const input = actionInput(this.action, this.tick);
    this.tick = (this.tick + 1) % DECISION;
    return input;
  }
}

// ---------- Professeur (mode imitation) ----------
// Le bot expert, sans erreur de visée ni ricochets : ces derniers dépendent d'un
// calcul que le réseau ne peut pas deviner à partir de ce qu'il voit.
class Teacher extends Bot {
  constructor(id) {
    super(id, "expert");
    this.level = { ...LEVELS.expert, error: 0, reaction: 0, bankShots: false };
    this.reset();
  }

  // Action qu'il ferait dans cette situation, traduite en décision de 0,1 s.
  advise(me, foe, action) {
    this.time += DECISION * STEP;
    this.fireWait = 0;
    const plan = this.decide(me, foe);
    if (plan.input) {
      action[0] = [0, 3, 6][plan.input.turn + 1];
      action[1] = plan.input.drive + 1;
      action[2] = plan.input.fire && me.cooldown <= 0 ? 1 : 0;
      return;
    }
    const pace = (game.heavy ? HEAVY.turn : TANK.turn) * STEP; // rotation en un pas
    const diff = angleDiff(plan.angle, me.angle), wanted = diff / pace;
    let best = 3;
    TURNS.forEach((t, i) => { if (Math.abs(t - wanted) < Math.abs(TURNS[best] - wanted)) best = i; });
    const turned = TURNS[best] * pace;
    const ghost = { ...me, angle: me.angle + turned, cooldown: me.cooldown - DECISION * STEP };
    action[0] = best;
    action[1] = plan.advance && Math.abs(diff) < 0.5 ? 2 : 1;
    action[2] = plan.fire && Math.abs(diff - turned) < 0.045 && this.canFire(ghost, foe) ? 1 : 0;
  }
}
