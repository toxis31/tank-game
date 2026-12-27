"use strict";

// Entraînement supervisé de la page « Cours », en arrière-plan.
// 1. On filme le bot expert : (carte, mesures) -> commande choisie. C'est le jeu de données.
// 2. On entraîne le réseau à prédire cette commande, comme un model.fit() de Keras.
// 3. On le note sur des exemples jamais vus, puis sur de vraies manches.
importScripts("sim.js", "bot.js", "agent.js", "nn-wasm.js", "noyau.js", "layers.js");

self.sound = self.updateHud = self.stampTracks = self.clearTracks = () => {};
self.burst = self.updateParticles = self.endMatch = () => {};
self.playerName = () => "";

const SHAPE = { map: [MAP_SIZE, MAP_SIZE, MAP_CHANNELS.length], measures: MEASURES, outputs: LOGITS };
const TEST_SIZE = 1500, TEST_SEED = 9001, EXAM_SEED = 777;

// Hasard reproductible : même graine, même entraînement (comme set_random_seed).
function seedRandom(seed) {
  let a = seed >>> 0;
  Math.random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- Rester à l'écoute de la page ----------
const channel = new MessageChannel(), waiting = [];
channel.port1.onmessage = () => waiting.shift()();
let job = 0, lastBreath = 0;
async function breathe(mine) { // renvoie false si le travail a été annulé
  if (performance.now() - lastBreath > 25) {
    await new Promise(resolve => { waiting.push(resolve); channel.port2.postMessage(0); });
    lastBreath = performance.now();
  }
  return mine === job;
}

// ---------- Jeu de données ----------
const datasets = new Map();
async function collect(count, seed, mine, label) {
  const key = `${count}/${seed}`;
  if (datasets.has(key)) return datasets.get(key);
  seedRandom(seed);
  const data = {
    count, map: new Float32Array(count * MAP_LENGTH), measures: new Float32Array(count * MEASURES),
    labels: new Uint8Array(count * HEADS.length),
  };
  const teacher = new Teacher(0), action = [3, 1, 0];
  let side = 0, memo = {}, age = 0, tick = 0, strayed = 0;
  game = newGame();
  const pilot = { reset() {}, control: () => actionInput(action, tick) };
  const begin = () => {
    side = teacher.id = Math.random() < 0.5 ? 0 : 1;
    const opponent = new Bot(1 - side, ["facile", "moyen", "difficile", "expert"][Math.floor(Math.random() * 4)]);
    game.bots = side ? [opponent, pilot] : [pilot, opponent];
    game.round = Math.floor(Math.random() * MAPS.length);
    startRound();
    game.state = "play";
    teacher.reset();
    memo = {};
    age = 0;
  };
  begin();
  for (let n = 0; n < count; n++) {
    const me = game.tanks[side], foe = game.tanks[1 - side];
    observe(me, foe, memo, data.map, n * MAP_LENGTH, data.measures, n * MEASURES);
    teacher.advise(me, foe, action);
    data.labels.set(action, n * HEADS.length); // l'étiquette est toujours la bonne réponse de l'expert…
    // … mais on le dévie parfois, pour filmer aussi comment il se rattrape.
    if (strayed > 0) strayed--;
    else if (Math.random() < 0.06) strayed = 6;
    if (strayed > 0) HEADS.forEach((size, h) => { if (h < 2) action[h] = Math.floor(Math.random() * size); });
    for (tick = 0; tick < DECISION && game.state === "play"; tick++) update(STEP);
    if (game.state !== "play" || ++age > 450) begin();
    if (n % 200 === 0) {
      postMessage({ type: "progress", step: label, done: n / count });
      if (!await breathe(mine)) return null;
    }
  }
  if (datasets.size > 6) datasets.clear();
  datasets.set(key, data);
  return data;
}

function gather(data, order, from, n, buffers) {
  const map = buffers.map = room(buffers.map, n * MAP_LENGTH), measures = buffers.measures = room(buffers.measures, n * MEASURES);
  for (let b = 0; b < n; b++) {
    const i = order ? order[from + b] : from + b;
    map.set(data.map.subarray(i * MAP_LENGTH, (i + 1) * MAP_LENGTH), b * MAP_LENGTH);
    measures.set(data.measures.subarray(i * MEASURES, (i + 1) * MEASURES), b * MEASURES);
  }
}

// ---------- Perte : cross-entropy, une par commande (rotation, déplacement, tir) ----------
// Renvoie { loss, right } et, si grad est fourni, la dérivée à rétropropager.
function score(out, labels, at, n, grad) {
  let loss = 0, right = 0;
  const heads = [0, 0, 0];
  for (let b = 0; b < n; b++) {
    let from = b * LOGITS, all = true;
    for (let h = 0; h < HEADS.length; h++) {
      const probs = softmax(out, from, HEADS[h]), wanted = labels[at(b) * HEADS.length + h];
      let best = 0;
      for (let j = 0; j < HEADS[h]; j++) {
        if (probs[j] > probs[best]) best = j;
        if (grad) grad[from + j] = (probs[j] - (j === wanted ? 1 : 0)) / n;
      }
      loss -= Math.log(probs[wanted] + 1e-9);
      if (best === wanted) heads[h]++; else all = false;
      from += HEADS[h];
    }
    if (all) right++;
  }
  return { loss, right, heads };
}

function evaluate(model, data, from, to) {
  const buffers = evaluate.buffers || (evaluate.buffers = {});
  const sum = { loss: 0, right: 0, heads: [0, 0, 0] };
  for (let i = from; i < to; i += 256) {
    const n = Math.min(256, to - i);
    gather(data, null, i, n, buffers);
    const part = score(model.forward(buffers.map, buffers.measures, n), data.labels, b => i + b, n);
    sum.loss += part.loss;
    sum.right += part.right;
    part.heads.forEach((v, h) => { sum.heads[h] += v; });
  }
  const total = Math.max(1, to - from);
  return { loss: sum.loss / total, acc: sum.right / total, heads: sum.heads.map(v => v / total) };
}

function learningRate({ rate, schedule, epochs }, epoch, iteration) {
  if (schedule === "moitie") return rate * 0.5 ** Math.floor(epoch / 5);
  if (schedule === "decay") return rate / (1 + rate / (epochs * 0.5) * iteration);
  return rate;
}

// ---------- model.fit() ----------
async function fit({ config, training, exam }, mine) {
  const test = await collect(TEST_SIZE, TEST_SEED, mine, "examen");
  const data = test && await collect(training.examples, 1, mine, "données");
  if (!data) return;
  seedRandom(training.seed);
  const model = new Model(config, SHAPE);
  const cut = Math.round(data.count * (1 - training.validation));
  const order = Array.from({ length: cut }, (_, i) => i), buffers = {}, started = performance.now();
  postMessage({ type: "started", steps: Math.ceil(cut / training.batch), weights: model.getWeights() });
  let iteration = 0, grad = null, last = null;
  for (let epoch = 0; epoch < training.epochs; epoch++) {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    let loss = 0, right = 0, rate = 0;
    for (let from = 0; from < cut; from += training.batch) {
      const n = Math.min(training.batch, cut - from);
      gather(data, order, from, n, buffers);
      const out = model.forward(buffers.map, buffers.measures, n, true);
      grad = room(grad, n * LOGITS);
      const part = score(out, data.labels, b => order[from + b], n, grad);
      loss += part.loss;
      right += part.right;
      model.backward(grad, n);
      rate = learningRate(training, epoch, iteration++);
      model.update({ optimizer: training.optimizer, rate, lambda: training.lambda });
      if (iteration % 4 === 0) postMessage({ type: "progress", step: "epoch", epoch, done: from / cut });
      if (!await breathe(mine)) return;
    }
    const val = evaluate(model, data, cut, data.count);
    last = { epoch, rate, loss: loss / cut, acc: right / cut, valLoss: val.loss, valAcc: val.acc };
    if (!Number.isFinite(last.loss) || !Number.isFinite(last.valLoss)) {
      postMessage({ type: "diverged", epoch });
      return;
    }
    postMessage({ type: "epoch", ...last, seconds: (performance.now() - started) / 1000, weights: model.getWeights() });
  }
  const seconds = (performance.now() - started) / 1000;
  const result = evaluate(model, test, 0, test.count);
  const duel = await playExam(model, exam, mine);
  if (duel) postMessage({ type: "done", ...last, seconds, testAcc: result.acc, testLoss: result.loss, heads: result.heads, exam: duel });
}

// ---------- Examen : de vraies manches ----------
// Note comment le réseau se déplace, et s'il vise devant une cible qui passe de côté.
function watchStyle(tally, side, student) {
  let shots = 0, last = null;
  return () => {
    const me = game.tanks[side], foe = game.tanks[1 - side], gap = dist(me, foe), [turn, drive] = student.action;
    tally.steps++;
    tally.gap += gap;
    if (drive === 2) tally.forward++;
    else if (drive === 0) tally.back++;
    else if (TURNS[turn] === 0) tally.still++;
    if (last && me.shots > shots) {
      const delay = gap / SHELL.speed / (DECISION * STEP), now = Math.atan2(foe.y - me.y, foe.x - me.x);
      const then = Math.atan2(foe.y + (foe.y - last.y) * delay - me.y, foe.x + (foe.x - last.x) * delay - me.x);
      const shift = angleDiff(then, now), off = angleDiff(me.angle, now);
      if (Math.abs(shift) > 0.08 && Math.abs(off) < 0.6) {
        tally.moving++;
        if (off * Math.sign(shift) > Math.abs(shift) / 2) tally.lead++;
      }
    }
    shots = me.shots;
    last = { x: foe.x, y: foe.y };
  };
}

async function playExam(model, { opponent, rounds, delay }, mine) {
  seedRandom(EXAM_SEED);
  const tally = { opponent, rounds, win: 0, loss: 0, draw: 0, shots: 0, hits: 0, taken: 0,
    // façon de jouer, relevée à chaque décision
    steps: 0, forward: 0, back: 0, still: 0, gap: 0, moving: 0, lead: 0 };
  game = newGame();
  for (let r = 0; r < rounds; r++) {
    const side = r % 2, student = new Student(side, model, delay);
    const other = opponent === "immobile" ? { control: () => NOTHING, reset() {} } : new Bot(1 - side, opponent);
    game.bots = side ? [other, student] : [student, other];
    game.round = r;
    startRound();
    game.state = "play";
    const watch = watchStyle(tally, side, student);
    for (let k = 0; k < 45 / STEP && game.state === "play"; k++) {
      update(STEP);
      if (k % DECISION === DECISION - 1) watch();
      if (k % 600 === 0 && !await breathe(mine)) return null;
    }
    const me = game.tanks[side], foe = game.tanks[1 - side];
    tally[me.hp > 0 && foe.hp <= 0 ? "win" : me.hp <= 0 && foe.hp > 0 ? "loss" : "draw"]++;
    tally.shots += me.shots;
    tally.hits += me.hits;
    tally.taken += me.taken;
    postMessage({ type: "progress", step: "manches", done: (r + 1) / rounds });
  }
  return tally;
}

// ---------- Compression : élagage, quantification, QAT ----------
async function compress({ config, weights, format, perChannel, sparsity, qat, training, exam }, mine) {
  const test = await collect(TEST_SIZE, TEST_SEED, mine, "examen");
  const data = test && await collect(training.examples, 1, mine, "données");
  if (!data) return;
  const model = new Model(config, SHAPE), integer = FORMATS[format].integer;
  model.setWeights(weights);
  const before = evaluate(model, test, 0, test.count);
  prune(model, sparsity);
  const buffers = {}, sample = Math.min(200, data.count);
  gather(data, null, 0, sample, buffers);
  const squeeze = () => {
    quantizeWeights(model, format, perChannel);
    if (integer) calibrate(model, buffers.map, buffers.measures, sample);
  };

  if (qat && integer) {
    // Les poids flottants restent en coulisse ; chaque calcul se fait avec leur version arrondie.
    seedRandom(training.seed);
    const cut = Math.round(data.count * (1 - training.validation)), batch = {}, mask = model.getWeights();
    let grad = null, from = 0;
    const lessons = Math.ceil(cut / training.batch) * 2; // deux epochs
    for (let l = 0; l < lessons; l++) {
      const real = model.getWeights(), n = Math.min(training.batch, cut);
      if (l % 20 === 0) { squeeze(); model.setWeights(real); }
      const picks = Array.from({ length: n }, () => Math.floor(Math.random() * cut));
      quantizeWeights(model, format, perChannel);
      gather(data, picks, 0, n, batch);
      grad = room(grad, n * LOGITS);
      score(model.forward(batch.map, batch.measures, n, true), data.labels, b => picks[b], n, grad);
      model.backward(grad, n);
      const stats = model.params.map(p => p.kind === "stat" ? p.w.slice() : null);
      model.setWeights(real);
      model.params.forEach((p, i) => { if (stats[i]) p.w.set(stats[i]); });
      model.update({ optimizer: "adam", rate: 5e-4 });
      if (sparsity) { // un poids élagué le reste
        const w = model.getWeights();
        for (let i = 0; i < w.length; i++) if (mask[i] === 0) w[i] = 0;
        model.setWeights(w);
      }
      if (l % 4 === 0) postMessage({ type: "progress", step: "qat", done: l / lessons });
      if (!await breathe(mine)) return;
    }
  }
  setGrids(model, null);
  squeeze();
  const after = evaluate(model, test, 0, test.count);
  const duel = await playExam(model, exam, mine);
  if (!duel) return;
  let zeros = 0;
  for (const p of model.params) for (const w of p.w) if (p.kind === "poids" && w === 0) zeros++;
  postMessage({ type: "compressed", format, perChannel, sparsity, qat: qat && integer, zeros,
    before: before.acc, after: after.acc, weights: model.getWeights(), grids: grids(model), exam: duel });
}

// Refaire seulement les manches, avec un autre adversaire ou une autre latence.
async function retake({ config, weights, grids: list, exam }, mine) {
  const model = new Model(config, SHAPE);
  model.setWeights(weights);
  setGrids(model, list);
  const duel = await playExam(model, exam, mine);
  if (duel) postMessage({ type: "retaken", exam: duel, delay: exam.delay });
}

const JOBS = { fit, compress, retake };
onmessage = async ({ data: message }) => {
  const mine = ++job; // un nouveau travail annule le précédent
  if (message.type === "stop") { postMessage({ type: "stopped" }); return; }
  try {
    await JOBS[message.type](message, mine);
  } catch (error) {
    if (mine === job) postMessage({ type: "failure", text: error.message });
  }
};
