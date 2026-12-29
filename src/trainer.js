"use strict";

// Entraînement, dans un « worker » : il tourne à fond sans bloquer la page.
// Plusieurs arènes jouent en parallèle avec le même réseau, puis celui-ci est
// corrigé à partir de ce qu'elles ont vécu, et ainsi de suite.
importScripts("sim.js", "cartes.js", "bot.js", "nn-wasm.js", "noyau.js", "layers.js", "net.js", "agent.js", "conduite.js", "auto.js");

// La simulation se passe ici d'affichage et de son.
self.sound = self.updateHud = self.stampTracks = self.clearTracks = () => {};
self.burst = self.updateParticles = self.endMatch = () => {};
self.playerName = () => "";

const ROLLOUT = 32;           // décisions par arène entre deux apprentissages
const ROUND_LIMIT = 450;      // décisions : une manche trop longue est nulle (45 s)
const MEMORY = 12000;         // exemples gardés en mode imitation
const CLIP_LENGTH = 5;        // tours de jeu filmés à chaque demande de la page (16 s)
const LAMBDA = 0.95, CLIP = 0.2;
const LADDER = ["immobile", "facile", "moyen", "difficile", "expert"];
const PROMOTE_ROUNDS = 60, PROMOTE_RATE = 0.75;

let settings = null;          // réglages reçus de la page
let net = null, rival = null; // rival : copie figée du réseau, pour jouer contre soi-même
let senses = SENSES.arcade;   // ce que ce réseau perçoit
let arenas = [];
let running = false, generation = 0, focus = 0, step = 0;
let progress = null;
let memory = null;
let wake = () => {};
let auto = null;              // mode automatique en cours, voir auto.js
let heat = 1, rules = "arcade"; // comment ce réseau joue le mieux, et avec quelles règles il a appris
// L'IA joue bien plus vite que ce qu'on peut suivre : on n'envoie que des extraits.
let filmWanted = true, clipLeft = 0, clip = 0;

const IDLE = { control: () => NOTHING, reset() {}, level: { label: "" } };

function newProgress() {
  return { decisions: 0, rounds: 0, updates: 0, level: 0, results: [], rewards: [] };
}

// ---------- Arènes ----------
function makeArena(index) {
  const arena = {
    index, game: newGame(), side: 0, memo: {}, action: [3, 1, 0], tick: 0,
    advice: [3, 1, 0], teacher: new Teacher(0, senses), taught: false,
    age: 0, wins: 0, losses: 0, total: 0, seen: null, serial: 0, ids: new WeakMap(), nextId: 1,
  };
  arena.pilot = {
    level: { label: "" }, reset() {},
    control: me => actionInput(arena.action, arena.tick, senses, me),
  };
  newRound(arena);
  return arena;
}

function opponentName() {
  return settings.opponent === "progressif" ? LADDER[progress.level] : settings.opponent;
}

function makeOpponent(name, id) {
  if (name === "immobile") return IDLE;
  if (name === "melange") { // surtout l'expert ; le reste évite qu'elle n'apprenne qu'un seul style
    const draw = Math.random();
    // En réaliste, un adversaire qui ne bouge pas la laissait plantée devant lui : elle doit en rencontrer.
    if (settings.heavy && draw > 0.9) return IDLE;
    name = draw < 0.6 ? "expert" : draw < 0.85 ? "copie" : draw < 0.95 ? "difficile" : "moyen";
  }
  if (name === "copie") return new NeuralBot(id, rival);
  return new Bot(id, name);
}

function newRound(arena) {
  game = arena.game;
  prepareGame();
  arena.opponent = opponentName();
  // Le réseau joue des deux côtés du terrain, comme dans le vrai jeu.
  arena.side = arena.teacher.id = Math.random() < 0.5 ? 0 : 1;
  const opponent = makeOpponent(arena.opponent, 1 - arena.side);
  game.bots = arena.side ? [opponent, arena.pilot] : [arena.pilot, opponent];
  game.round = Math.floor(Math.random() * game.maps.length);
  startRound();
  game.state = "play";
  // Une manche sur deux garde le départ normal : c'est celui des vraies parties.
  if (settings.randomStart && Math.random() < 0.5) scatterTanks();
  arena.memo = {};
  arena.teacher.reset();
  arena.age = arena.total = 0;
  arena.serial++;
  // En imitation, le professeur conduit un tiers des arènes : le réseau voit
  // ainsi de belles manches, mais aussi les situations où ses erreurs le mènent.
  arena.taught = settings.method === "imitation" && arena.index % 3 === 0;
}

// Règles et terrains de la partie en cours, selon les réglages.
function prepareGame() {
  if (!!settings.heavy !== (SHELL.speed === HEAVY_SHELL.speed)) setHeavy(!!settings.heavy);
  game.heavy = !!settings.heavy;
  game.maps = settings.field && settings.field in FIELDS ? FIELDS[settings.field].maps : MAPS;
}

// Sur un grand terrain, avec un canon lent à recharger, une manche dure plus longtemps.
const roundLimit = () => settings.heavy ? 2 * ROUND_LIMIT : ROUND_LIMIT;

function scatterTanks() {
  const [a, b] = game.tanks;
  for (let tries = 0; tries < 200; tries++) {
    for (const t of game.tanks) {
      t.x = (Math.floor(Math.random() * COLS) + 0.5) * CELL;
      t.y = (Math.floor(Math.random() * ROWS) + 0.5) * CELL;
      t.angle = Math.random() * Math.PI * 2;
    }
    if (tileAt(a.x, a.y) === "." && tileAt(b.x, b.y) === "." && dist(a, b) > 170) return;
  }
}

// Tank du réseau, puis celui de l'adversaire.
const duo = arena => [arena.game.tanks[arena.side], arena.game.tanks[1 - arena.side]];

// Joue une décision et renvoie sa récompense.
function playDecision(arena) {
  enterGame(arena.game);
  const [me, foe] = duo(arena), reward = settings.rewards;
  const before = { x: me.x, y: me.y, hits: me.hits, taken: me.taken, shots: me.shots, pickups: me.pickups };
  const { clear, off, route } = arena.seen;

  for (arena.tick = 0; arena.tick < DECISION && game.state === "play"; arena.tick++) update(STEP);
  arena.age++;

  let gain = -0.002; // le temps presse un peu
  gain += reward.hit * (me.hits - before.hits);
  gain -= reward.hurt * (me.taken - before.taken);
  gain -= reward.waste * 0.04 * (me.shots - before.shots);
  gain += reward.bonus * (me.pickups - before.pickups);
  if (clear) gain += reward.aim * 0.03 * Math.max(0, 1 - Math.abs(off) * 3);
  else {
    const forward = (me.x - before.x) * Math.cos(route) + (me.y - before.y) * Math.sin(route);
    gain += reward.approach * 0.03 * forward / (TANK.forward * DECISION * STEP);
  }

  arena.result = null;
  if (game.state !== "play") arena.result = me.hp > 0 ? "win" : foe.hp > 0 ? "loss" : "draw";
  else if (arena.age >= roundLimit()) arena.result = "draw";
  if (arena.result === "win") gain += reward.win;
  if (arena.result === "loss") gain -= reward.win;
  arena.total += gain;
  return gain;
}

function finishRound(arena) {
  if (arena.result === "win") arena.wins++;
  if (arena.result === "loss") arena.losses++;
  progress.rounds++;
  if (!arena.taught && arena.opponent === opponentName()) {
    progress.results.push(arena.result === "win" ? 1 : 0);
    progress.rewards.push(arena.total);
    if (progress.results.length > 100) { progress.results.shift(); progress.rewards.shift(); }
    if (settings.opponent === "progressif" && progress.level < LADDER.length - 1 &&
        progress.results.length >= PROMOTE_ROUNDS && average(progress.results) >= PROMOTE_RATE) {
      progress.level++;
      progress.results = [];
      progress.rewards = [];
      postMessage({ type: "promotion", opponent: opponentName() });
    }
  }
  newRound(arena);
}

const average = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;

// Image d'une arène pour la page.
function snapshot(arena) {
  const { grid, shells, bonuses } = arena.game;
  return {
    cols: grid[0].length,
    serial: `${clip}/${arena.serial}`, result: arena.result, taught: arena.taught, wins: arena.wins, losses: arena.losses,
    grid: grid.map(row => row.join("")).join(""),
    // À l'écran, le réseau est toujours le tank bleu-vert (numéro 0).
    tanks: duo(arena).map(({ x, y, angle, turret, hp, shield, recoil, cooldown, rapid, safe, hurt, hitMark }, id) =>
      ({ id, x, y, angle, turret, hp, shield, recoil, cooldown, rapid, safe, hurt, hitMark })),
    shells: shells.map(s => {
      if (!arena.ids.has(s)) arena.ids.set(s, arena.nextId++);
      return { id: arena.ids.get(s), owner: s.owner === arena.side ? 0 : 1, x: s.x, y: s.y, z: s.z, vx: s.vx, vy: s.vy, bounced: s.bounced };
    }),
    bonuses: bonuses.map(b => ({ ...b })),
  };
}

// ---------- Une itération : jouer, puis apprendre ----------
let batchData = null;
function makeData(count) {
  const n = count * ROLLOUT;
  return {
    count,
    map: new Float32Array(n * senses.map), measures: new Float32Array(n * senses.measures),
    actions: new Uint8Array(n * HEADS.length), advice: new Uint8Array(n * HEADS.length),
    logp: new Float32Array(n), value: new Float32Array(n + count),
    reward: new Float32Array(n), done: new Uint8Array(n),
    advantage: new Float32Array(n), returns: new Float32Array(n),
  };
}

function lookAround(data, t) {
  const count = arenas.length;
  arenas.forEach((arena, i) => {
    enterGame(arena.game);
    const n = t * count + i;
    arena.seen = observe(...duo(arena), arena.memo,
      data.map, n * senses.map, data.measures, n * senses.measures, senses);
  });
  const from = t * count;
  return net.forward(
    data.map.subarray(from * senses.map, (from + count) * senses.map),
    data.measures.subarray(from * senses.measures, (from + count) * senses.measures), count);
}

async function iterate() {
  const mine = generation, started = performance.now();
  if (!auto) { heat = 1; rules = "arcade"; }
  const imitation = settings.method === "imitation";
  while (arenas.length < settings.arenas) arenas.push(makeArena(arenas.length));
  arenas.length = settings.arenas;
  const count = arenas.length;
  // Une observation de plus : l'état final, pour estimer la suite.
  if (!batchData || batchData.count !== count) {
    batchData = makeData(count);
    batchData.after = makeData(count);
  }
  const data = batchData;
  if (filmWanted) {
    if (!clipLeft) clip++;
    clipLeft = CLIP_LENGTH;
    filmWanted = false;
  }
  const filming = settings.speed === "reel" || clipLeft > 0;
  if (clipLeft) clipLeft--;

  for (let t = 0; t < ROLLOUT; t++) {
    const tickStart = performance.now();
    const out = lookAround(data, t);
    const details = filming ? focusDetails(data, t, out) : null;
    const frames = [];
    arenas.forEach((arena, i) => {
      const n = t * count + i;
      data.logp[n] = chooseAction(out, i * NET_OUTPUTS, arena.action);
      data.value[n] = out[i * NET_OUTPUTS + LOGITS];
      if (imitation) {
        enterGame(arena.game);
        arena.teacher.advise(...duo(arena), arena.advice);
        data.advice.set(arena.advice, n * HEADS.length);
        if (arena.taught) arena.action = [...arena.advice];
      }
      data.actions.set(arena.action, n * HEADS.length);
      data.reward[n] = playDecision(arena);
      data.done[n] = arena.result ? 1 : 0;
      if (filming) frames.push(snapshot(arena));
      if (arena.result) finishRound(arena);
    });
    progress.decisions += count;
    if (filming) postMessage({ type: "frame", arenas: frames, details });
    await breathe(settings.speed === "reel" ? 100 - (performance.now() - tickStart) : 0);
    if (mine !== generation) return;
  }

  // Récompenses à venir, calculées à rebours (GAE)
  const last = lookAround(data.after, 0);
  for (let i = 0; i < count; i++) {
    let next = last[i * NET_OUTPUTS + LOGITS], sum = 0;
    for (let t = ROLLOUT - 1; t >= 0; t--) {
      const n = t * count + i, alive = data.done[n] ? 0 : 1;
      const surprise = data.reward[n] + settings.gamma * next * alive - data.value[n];
      sum = surprise + settings.gamma * LAMBDA * alive * sum;
      data.advantage[n] = sum;
      data.returns[n] = sum + data.value[n];
      next = data.value[n];
    }
  }

  const lesson = imitation ? await learnFromTeacher(data, mine) : await learnFromRewards(data, mine);
  if (!lesson) return;
  progress.updates++;
  if (progress.updates % 15 === 0) rival.copyFrom(net);
  const seconds = (performance.now() - started) / 1000;
  postMessage({
    type: "stats", ...lesson, method: settings.method, opponent: opponentName(),
    decisions: progress.decisions, rounds: progress.rounds, updates: progress.updates,
    level: progress.level, measured: progress.results.length,
    winRate: average(progress.results), reward: average(progress.rewards),
    speed: ROLLOUT * count * DECISION * STEP / seconds, auto: auto && autoReport(),
  });
}

// Ce que perçoit l'arène suivie : carte d'entrée, filtres, probabilités.
function focusDetails(data, t, out) {
  const i = Math.min(focus, arenas.length - 1), from = (t * arenas.length + i) * senses.map;
  const conv = net.convs[0], at = i * NET_OUTPUTS;
  const probabilities = [];
  HEADS.reduce((h, n) => { probabilities.push([...softmax(out, at + h, n)]); return h + n; }, 0);
  return {
    arena: i, probabilities, value: out[at + LOGITS],
    map: data.map.slice(from, from + senses.map),
    filters: conv ? {
      size: conv.size, count: conv.count,
      data: conv.relu.y.slice(i * conv.relu.length, (i + 1) * conv.relu.length),
    } : null,
  };
}

// ---------- Examen ----------
// Vraies manches, départs normaux, sans rien apprendre. Toutes commencent ensemble et comptent
// toutes : ne garder que les premières finies favoriserait les victoires rapides.
async function takeExam(name, rounds, heat, student = net) {
  const mine = generation, score = { win: 0, loss: 0, draw: 0, rounds };
  const tables = Array.from({ length: rounds }, (_, i) => {
    const table = { side: i % 2, memo: {}, action: [3, 1, 0], tick: 0, age: 0, game: newGame() };
    const pilot = { level: { label: "" }, reset() {}, control: me => actionInput(table.action, table.tick, senses, me) };
    game = table.game;
    prepareGame();
    const opponent = makeOpponent(name, 1 - table.side);
    game.bots = table.side ? [opponent, pilot] : [pilot, opponent];
    game.round = i >> 1; // chaque carte, des deux côtés
    startRound();
    game.state = "play";
    return table;
  });
  const map = new Float32Array(rounds * senses.map), measures = new Float32Array(rounds * senses.measures);
  for (let left = tables; left.length;) {
    left.forEach((table, i) => {
      enterGame(table.game);
      observe(...duo(table), table.memo, map, i * senses.map, measures, i * senses.measures, senses);
    });
    const out = student.forward(map.subarray(0, left.length * senses.map), measures.subarray(0, left.length * senses.measures), left.length);
    left.forEach((table, i) => playAction(out, i * NET_OUTPUTS, table.action, heat));
    left = left.filter(table => {
      enterGame(table.game);
      for (table.tick = 0; table.tick < DECISION && game.state === "play"; table.tick++) update(STEP);
      const [me, foe] = duo(table);
      if (game.state === "play" && ++table.age < roundLimit()) return true;
      score[game.state === "play" ? "draw" : me.hp > 0 ? "win" : foe.hp > 0 ? "loss" : "draw"]++;
      return false;
    });
    await breathe();
    if (mine !== generation) return null;
  }
  return score;
}

// ---------- Apprentissage ----------
const trainBuffers = {};
function gather(source, order, from, size) {
  const map = trainBuffers.map = grow(trainBuffers.map, size * senses.map);
  const measures = trainBuffers.measures = grow(trainBuffers.measures, size * senses.measures);
  for (let b = 0; b < size; b++) {
    const n = order[from + b];
    map.set(source.map.subarray(n * senses.map, (n + 1) * senses.map), b * senses.map);
    measures.set(source.measures.subarray(n * senses.measures, (n + 1) * senses.measures), b * senses.measures);
  }
  const grad = trainBuffers.grad = grow(trainBuffers.grad, size * NET_OUTPUTS);
  return { out: net.forward(map, measures, size), grad };
}

function shuffle(order) {
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
}

// Par renforcement (PPO) : rendre plus probables les actions qui ont rapporté
// plus que prévu, sans trop s'écarter du comportement précédent.
async function learnFromRewards(data, mine) {
  const total = data.count * ROLLOUT, order = Array.from({ length: total }, (_, i) => i);
  let mean = 0, spread = 0;
  for (let n = 0; n < total; n++) mean += data.advantage[n] / total;
  for (let n = 0; n < total; n++) spread += (data.advantage[n] - mean) ** 2 / total;
  spread = Math.sqrt(spread) + 1e-6;

  let valueLoss = 0, entropySum = 0, seen = 0;
  for (let pass = 0; pass < settings.passes; pass++) {
    shuffle(order);
    for (let from = 0; from < total; from += settings.batch) {
      const size = Math.min(settings.batch, total - from);
      const { out, grad } = gather(data, order, from, size);
      for (let b = 0; b < size; b++) {
        const n = order[from + b], row = b * NET_OUTPUTS;
        let logp = 0, at = row;
        for (let h = 0; h < HEADS.length; h++) {
          const probs = softmax(out, at, HEADS[h]);
          logp += Math.log(probs[data.actions[n * HEADS.length + h]] + 1e-9);
          let entropy = 0;
          for (let j = 0; j < HEADS[h]; j++) entropy -= probs[j] * Math.log(probs[j] + 1e-9);
          for (let j = 0; j < HEADS[h]; j++) {
            grad[at + j] = settings.curiosity * probs[j] * (Math.log(probs[j] + 1e-9) + entropy) / size;
          }
          entropySum += entropy / Math.log(HEADS[h]) / HEADS.length;
          at += HEADS[h];
        }
        const advantage = (data.advantage[n] - mean) / spread;
        const ratio = Math.exp(Math.min(20, logp - data.logp[n]));
        const clipped = advantage > 0 ? ratio > 1 + CLIP : ratio < 1 - CLIP;
        if (!clipped) {
          at = row;
          for (let h = 0; h < HEADS.length; h++) {
            const probs = softmax(out, at, HEADS[h]), chosen = data.actions[n * HEADS.length + h];
            for (let j = 0; j < HEADS[h]; j++) {
              grad[at + j] -= advantage * ratio * ((j === chosen ? 1 : 0) - probs[j]) / size;
            }
            at += HEADS[h];
          }
        }
        const miss = out[row + LOGITS] - data.returns[n];
        grad[row + LOGITS] = 0.5 * miss / size;
        valueLoss += miss * miss;
        seen++;
      }
      net.backward(grad, size);
      net.learn(settings.rate);
      await breathe();
      if (mine !== generation) return null;
    }
  }
  return { loss: valueLoss / seen, entropy: entropySum / seen };
}

// Par imitation : rapprocher les choix du réseau de ceux du professeur.
async function learnFromTeacher(data, mine) {
  const fresh = data.count * ROLLOUT;
  if (!memory) {
    memory = {
      size: 0, next: 0,
      map: new Float32Array(MEMORY * senses.map), measures: new Float32Array(MEMORY * senses.measures),
      advice: new Uint8Array(MEMORY * HEADS.length), returns: new Float32Array(MEMORY),
    };
  }
  // Un changement de méthode peut vider `memory` pendant la leçon : on la termine avec celle-ci.
  const bank = memory;
  for (let n = 0; n < fresh; n++) {
    const to = bank.next;
    for (const [name, length] of [["map", senses.map], ["measures", senses.measures], ["advice", HEADS.length]]) {
      bank[name].set(data[name].subarray(n * length, (n + 1) * length), to * length);
    }
    bank.returns[to] = data.returns[n];
    bank.next = (to + 1) % MEMORY;
    bank.size = Math.min(MEMORY, bank.size + 1);
  }

  let loss = 0, right = 0, seen = 0, entropySum = 0;
  const lessons = Math.max(1, Math.round(settings.passes * fresh / settings.batch));
  for (let l = 0; l < lessons; l++) {
    const size = settings.batch;
    const order = Array.from({ length: size }, () => Math.floor(Math.random() * bank.size));
    const { out, grad } = gather(bank, order, 0, size);
    for (let b = 0; b < size; b++) {
      const n = order[b], row = b * NET_OUTPUTS;
      let at = row, same = true;
      for (let h = 0; h < HEADS.length; h++) {
        const probs = softmax(out, at, HEADS[h]), wanted = bank.advice[n * HEADS.length + h];
        let best = 0;
        for (let j = 0; j < HEADS[h]; j++) {
          grad[at + j] = (probs[j] - (j === wanted ? 1 : 0)) / size;
          if (probs[j] > probs[best]) best = j;
          entropySum -= probs[j] * Math.log(probs[j] + 1e-9) / Math.log(HEADS[h]) / HEADS.length;
        }
        loss -= Math.log(probs[wanted] + 1e-9);
        if (best !== wanted) same = false;
        at += HEADS[h];
      }
      const miss = out[row + LOGITS] - bank.returns[n];
      grad[row + LOGITS] = 0.1 * miss / size;
      if (same) right++;
      seen++;
    }
    net.backward(grad, size);
    net.learn(settings.rate);
    await breathe();
    if (mine !== generation) return null;
  }
  return { loss: loss / seen, agreement: right / seen, entropy: entropySum / seen };
}

// ---------- Dialogue avec la page ----------
// Rend la main un instant pour lire les messages (sans le délai minimal de setTimeout),
// et attend ici tant que l'entraînement est en pause.
const channel = new MessageChannel(), waiting = [];
channel.port1.onmessage = () => waiting.shift()();
async function breathe(delay = 0) {
  await new Promise(resolve => {
    if (delay > 1) { setTimeout(resolve, delay); return; }
    waiting.push(resolve);
    channel.port2.postMessage(0);
  });
  while (!running) await new Promise(resolve => { wake = resolve; });
}

function makeNet(config) {
  net = newNet(config);
  rival = newNet(config);
  senses = sensesOf(config);
}

function reset(brain) {
  generation++;
  filmWanted = true;
  clipLeft = 0;
  makeNet(brain ? brain.config : settings.network);
  progress = newProgress();
  if (brain) {
    net.importWeights(brain.weights);
    Object.assign(progress, brain.progress, { results: [], rewards: [] });
  }
  rival.copyFrom(net);
  memory = null;
  arenas = [];
  batchData = null;
  auto = null;
  heat = brain && brain.heat !== undefined ? brain.heat : 1;
  rules = brain && brain.rules || "arcade";
  postMessage({ type: "ready", size: net.size, config: net.config, progress });
}

function exportBrain() {
  const { decisions, rounds, updates, level } = progress;
  return {
    version: 1, config: net.config, heat, rules,
    // En automatique, on garde la meilleure version mesurée, pas la dernière.
    weights: auto && auto.best ? auto.best.weights : net.exportWeights(), auto: auto && autoSaved(),
    progress: { decisions, rounds, updates, level },
    winRate: average(progress.results), measured: progress.results.length, opponent: opponentName(),
  };
}

self.onmessage = ({ data: message }) => {
  switch (message.type) {
    case "start": // réglages complets + éventuelle sauvegarde
      settings = message.settings;
      reset(message.brain);
      loop();
      break;
    case "settings": {
      if (auto) break; // le mode automatique choisit ses réglages lui-même
      const before = opponentName();
      if (message.settings.method !== settings.method) memory = null;
      settings = message.settings;
      if (opponentName() !== before) { progress.results = []; progress.rewards = []; }
      break;
    }
    case "reset":
      settings = message.settings;
      reset(null);
      break;
    case "auto":
      if (message.on) startAuto(message.rules, message.saved);
      else stopAuto(message.settings);
      break;
    case "run":
      running = message.on;
      wake();
      break;
    case "focus":
      focus = message.arena;
      filmWanted = true;
      break;
    case "film":
      filmWanted = true;
      break;
    case "save":
      postMessage({ type: "brain", brain: exportBrain(), reason: message.reason });
      break;
  }
};

let looping = false;
async function loop() {
  if (looping) return;
  looping = true;
  for (;;) {
    while (!running) await new Promise(resolve => { wake = resolve; });
    try {
      if (auto) await autoStep();
      else await iterate();
    } catch (error) { // ne jamais s'arrêter en silence
      running = false;
      postMessage({ type: "failure", text: error.message });
    }
  }
}
