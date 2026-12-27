"use strict";

// Page « Cours » : à gauche les paramètres, à droite le tank qui en subit les effets.
// Les textes sont dans cours-textes.js, le réseau dans layers.js, l'entraînement
// dans cours-worker.js et les calculs de puce dans puce.js.
const $ = id => document.getElementById(id);
const STORE = "tank-cours", ROUNDS = 40;
const SHAPE = { map: [MAP_SIZE, MAP_SIZE, MAP_CHANNELS.length], measures: MEASURES, outputs: LOGITS };
const TRAIN = "#2a6bb0", VALID = "#c2452d", INK = "#23261f", SOFT = "#6a6b5c", GRID = "#d9cfb1";

// ---------- Mise en forme ----------
const fr = (n, digits = 0) => n.toLocaleString("fr-FR", { maximumFractionDigits: digits });
const short = n => { // 3 chiffres significatifs
  const digits = n >= 100 ? 0 : n >= 10 ? 1 : n >= 1 ? 2 : 3;
  return fr(n, digits);
};
const scaled = (n, unit, steps) => {
  const [size, prefix] = steps.find(([s]) => n >= s) || steps[steps.length - 1];
  return `${short(n / size)} ${prefix}${unit}`;
};
const BIG = [[1e12, "T"], [1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""]];
const SMALL = [[1, ""], [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"], [1e-12, "p"]];
const showOps = n => scaled(n, "OP", BIG);
const showBytes = n => scaled(n, "o", [[2 ** 30, "G"], [2 ** 20, "M"], [2 ** 10, "k"], [1, ""]]);
const percent = v => `${fr(v * 100, 1)} %`;
const power = v => { // 0,003 -> 3e-3, comme dans les TP
  if (v >= 1) return String(v);
  const e = Math.floor(Math.log10(v) + 1e-9);
  return `${fr(v / 10 ** e, 1)}e${e}`;
};
const nbsp = text => text.replace(/ ([:;?!»%])/g, "\u00a0$1").replace(/« /g, "«\u00a0");
const OPPONENTS = { immobile: "cible immobile", facile: "bot facile", moyen: "bot moyen", difficile: "bot difficile", expert: "bot expert" };

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// ---------- État ----------
const state = structuredClone(DEFAULTS);
let chapter = CHAPTERS[0];
let trained = null;     // { config, training, weights, curve, result } : dernier réseau entraîné
let versions = [];      // le réseau entraîné, puis ses versions compressées
let current = null;     // version au volant dans l'arène
let trials = [];
let work = null;        // travail en cours : { kind, ... }
const delays = new Map(); // manches mesurées selon la latence
let chip = { ...CHIPS.petite.chip }, chipName = "petite", chipWork = "mien";

// Nom d'un réseau, comme dans votre tableau de suivi : « 4 / Sep 8 / Sep 8, GAP »
function nameOf(c) {
  const seen = c.convs.map((f, i) => `${c.separable && i ? "Sep " : ""}${f}`).join(" / ");
  const lab = Object.values(LAB).find(l => sameConfig({ ...DEFAULTS.config, ...l.config }, c));
  const hidden = c.dense.length ? `Dense ${c.dense.join(" / ")}` : c.head === "gap" ? "GAP" : "Flatten";
  return `${lab ? `${lab.label} : ` : ""}${seen ? `${seen}, ` : ""}${hidden}`;
}
const sameConfig = (a, b) => Object.keys(DEFAULTS.config).every(k => JSON.stringify(a[k]) === JSON.stringify(b[k]));
const steps = t => Math.ceil(Math.round(t.examples * (1 - t.validation)) / t.batch);

function squeezedBytes({ size }, { format, sparsity }, zeros = null) {
  const kept = zeros === null ? 1 - sparsity : 1 - zeros / size;
  const each = FORMATS[format].bits / 8;
  return sparsity ? size * kept * each + size / 8 : size * each;
}

// ---------- Sauvegarde ----------
function save() {
  const text = array => {
    const bytes = new Uint8Array(array.buffer);
    let out = "";
    for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(out);
  };
  const data = { version: 1, state, trials, trained: trained && trained.result ? { ...trained, weights: text(trained.weights) } : null };
  try { localStorage.setItem(STORE, JSON.stringify(data)); }
  catch { try { localStorage.setItem(STORE, JSON.stringify({ ...data, trained: null })); } catch { /* stockage bloqué */ } }
}
function load() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE));
    if (!data || data.version !== 1) return;
    for (const key of ["config", "training", "squeeze"]) Object.assign(state[key], data.state[key]);
    state.opponent = data.state.opponent;
    trials = data.trials;
    if (data.trained) {
      const raw = atob(data.trained.weights);
      trained = { ...data.trained, weights: new Float32Array(Uint8Array.from(raw, c => c.charCodeAt(0)).buffer) };
      versions = [baseVersion()];
    }
  } catch { /* sauvegarde illisible : on repart de zéro */ }
}
const baseVersion = () => ({ label: "FP32", config: trained.config, weights: trained.weights, grids: null,
  acc: trained.result && trained.result.testAcc, exam: trained.result && trained.result.exam,
  bytes: trained.weights.length * 4 });

// ---------- Chapitres et réglages ----------
let refreshers = []; // remet à jour les sous-titres des options
function openChapter(next) {
  chapter = next;
  for (const tab of $("tabs").children) tab.setAttribute("aria-selected", tab.dataset.id === next.id);
  refreshers = [];
  const box = $("lesson");
  box.replaceChildren(el("h2", { textContent: next.title }), ...next.intro.map(t => el("p", { className: "intro", textContent: nbsp(t) })));
  if (next.id === "essais") box.append(...buildTrials());
  else {
    const items = el("div", { className: "items" });
    next.items.forEach(item => items.append(buildItem(item)));
    box.append(items);
  }
  box.scrollTop = 0;
  if (next.id !== "puce") state.delay = pilot.delay = 0; // la latence ne concerne que ce chapitre
  history.replaceState(null, "", `#${next.id}`);
  refresh();
}

function buildItem(item) {
  const box = el("section", { className: item.wide ? "item wide" : "item" });
  const title = el("h3", { textContent: item.label });
  box.append(title);
  if (item.code) box.append(el("code", { textContent: item.code }));
  const custom = { lab: labControl, filters: filtersControl, dense: denseControl, compress: compressControl, chip: chipControl, delay: delayControl, goto: gotoControl, text: () => "" }[item.type];
  box.append(custom ? custom(item) : optionsControl(item));
  for (const [key, lead] of [["what", ""], ["tank", "Sur le tank. "], ["play", "Façon de jouer. "], ["course", "Dans vos cours. "]]) {
    if (!item[key]) continue;
    const p = el("p", { className: key });
    if (lead) p.append(el("b", { textContent: lead }));
    p.append(nbsp(item[key]));
    box.append(p);
    if (key === "play") box.append(playTable(item));
  }
  return box;
}

// Tableau des mesures de comportement sous un paramètre.
function playTable({ label, compare, styles, foe = "difficile" }) {
  const cell = (v, unit = "") => v === null ? "–" : `${fr(v, 1)}${unit}`;
  const heads = compare
    ? ["Réglage", "Gagnées", "Tirs", "Réussis", "Reçus", "Avance"]
    : ["Réglage", "Victoires", "Tirs", "Réussis", "Tirs prédictifs", "Coups reçus", "Avance", "Recule", "Durée"];
  const lines = compare
    ? compare.map(([name, key]) => {
      const [win, shots, hit, taken, forward] = MEASURED[key];
      return [name, cell(win), cell(shots), cell(hit, " %"), cell(taken), cell(forward, " %")];
    })
    : styles.map(([name, key]) => {
      const [win, shots, hit, taken, forward, back, time, lead] = STYLED[key][foe];
      return [name, cell(win, " %"), cell(shots), cell(hit, " %"), cell(lead, " %"), cell(taken), cell(forward, " %"), cell(back, " %"), cell(time, " s")];
    });
  const table = el("table", { className: "play-table" });
  table.innerHTML = `<caption>${compare ? `Manches gagnées sur 40, puis par manche : tirs, tirs réussis, coups reçus, temps passé à avancer${compare.some(([, key]) => key === "ref") ? ". Ligne foncée : réseau de référence" : ""}` : "Moyennes par manche"}${styles && lines.some(l => l[0].endsWith("*")) ? ". * : vitesse 0,001 et curiosité 0,02, sauf réglage indiqué ; sans étoile : 0,0003 et 0,005" : ""}</caption>
    <thead><tr>${heads.map((h, i) => `<th${i ? ' class="n"' : ""}>${h}</th>`).join("")}</tr></thead>
    <tbody>${lines.map((l, r) => `<tr${compare && compare[r][1] === "ref" ? ' class="on"' : ""}>${l.map((v, i) => i ? `<td class="n">${nbsp(v)}</td>` : `<th scope="row">${v}</th>`).join("")}</tr>`).join("")}</tbody>`;
  const box = el("div", { className: "scroll" }, table);
  box.setAttribute("aria-label", `Mesures : ${label}`);
  return box;
}

function gotoControl() {
  return el("p", {}, el("a", { href: "train.html", textContent: "Ouvrir la page Entraînement" }));
}

// Décrit en une phrase la façon de jouer relevée pendant un examen.
function describeStyle(exam) {
  if (!exam || !exam.steps) return ""; // essai enregistré avant cette mesure
  const shots = exam.shots / exam.rounds, hit = exam.shots ? exam.hits / exam.shots : 0, taken = exam.taken / exam.rounds;
  const forward = exam.forward / exam.steps, back = exam.back / exam.steps, traits = [];
  traits.push(shots < 1 ? "il n'ose presque pas tirer" : shots < 3.5 ? "il est prudent" : "il attaque volontiers");
  if (shots >= 1) traits.push(hit >= 0.55 ? "choisit bien ses tirs" : hit < 0.4 ? "gaspille ses obus" : "vise correctement");
  if (forward > 0.7) traits.push("fonce tout droit");
  traits.push(taken > 2.4 ? "se fait beaucoup toucher" : taken < 1.6 ? "esquive bien" : "encaisse quelques coups");
  return `Façon de jouer : ${traits.slice(0, -1).join(", ")} et ${traits[traits.length - 1]}. ${fr(shots, 1)} tirs par manche, ${fr(hit * 100)} % réussis, ${fr(taken, 1)} coups reçus. Il avance ${fr(forward * 100)} % du temps et recule ${fr(back * 100)} %.`;
}

function radios(name, options, value, onChange, legend) {
  const group = el("div", { className: "choice" });
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", legend);
  const notes = [];
  for (const [v, text] of options) {
    const input = el("input", { type: "radio", name, checked: v === value });
    input.addEventListener("change", () => onChange(v));
    const note = el("small");
    notes.push([v, note, input]);
    group.append(el("label", {}, input, el("span", {}, text, note)));
  }
  return { group, notes };
}

function optionsControl(item) {
  const home = state[item.in || "config"], now = home[item.path];
  const parse = key => typeof now === "boolean" ? key === "true" : typeof now === "number" ? Number(key) : key;
  const options = Array.isArray(item.options) ? item.options : Object.entries(item.options).map(([k, t]) => [parse(k), t]);
  const { group, notes } = radios(item.path, options, now, v => { home[item.path] = v; changed(); }, item.label);
  const about = item.sub || (item.in ? "" : "size");
  if (!about) notes.forEach(([, note]) => note.remove());
  else refreshers.push(() => notes.forEach(([v, note, input]) => {
    input.checked = home[item.path] === v;
    note.textContent = subtitle(about, item, v);
  }));
  return group;
}

// Ce que donnerait l'option, avant même de la choisir
function subtitle(about, item, value) {
  if (about === "size") {
    const info = inspect({ ...state.config, [item.path]: value }, SHAPE);
    return info.error ? "impossible" : fr(info.size);
  }
  const training = { ...state.training, [item.path]: value };
  if (about === "steps") return `${steps(training)} / epoch`;
  if (about === "time") return `${steps(training)} batchs / epoch`;
  const info = inspect(trained ? trained.config : state.config, SHAPE);
  return info.error ? "" : showBytes(squeezedBytes(info, { ...state.squeeze, [item.path]: value }));
}

function picker(label, options, value, onChange) {
  const select = el("select");
  for (const [v, text] of options) select.append(el("option", { value: v, textContent: text }));
  select.value = value;
  select.addEventListener("change", () => onChange(select.value));
  return { node: el("label", {}, label, select), select };
}

function labControl() {
  const { group, notes } = radios("lab", Object.entries(LAB).map(([k, l]) => [k, l.label]), null, key => useLab(LAB[key]), "Réseau du Lab 1");
  refreshers.push(() => notes.forEach(([key, note, input]) => {
    const config = { ...DEFAULTS.config, ...LAB[key].config };
    note.textContent = fr(inspect(config, SHAPE).size);
    input.checked = sameConfig(config, state.config);
  }));
  const about = el("p");
  refreshers.push(() => {
    about.textContent = nbsp(`Mêmes couches que dans le TP, avec quatre adaptations : une carte de 11 × 11 × 5, le padding same pour qu'elle ne disparaisse pas, 36 mesures en plus et 12 sorties. LeNet passe ainsi de 60 074 paramètres à ${fr(inspect({ ...DEFAULTS.config, ...LAB.lenet.config }, SHAPE).size)}.`);
  });
  return el("div", {}, group, about);
}
function useLab(lab) {
  state.config = { ...structuredClone(DEFAULTS.config), ...structuredClone(lab.config) };
  Object.assign(state.training, { rate: 0.001, schedule: "constant", optimizer: "adam", batch: 128, epochs: 20 }, lab.training);
  openChapter(chapter);
  changed();
}

const FILTERS = [2, 3, 4, 6, 8, 12, 16, 24, 32].map(v => [v, v]);
function filtersControl() {
  const box = el("div"), draw = () => {
    const { convs } = state.config;
    const { group, notes } = radios("convs", [0, 1, 2, 3].map(n => [n, n === 0 ? "Aucune" : n === 1 ? "1 couche" : `${n} couches`]), convs.length, n => {
      while (convs.length > n) convs.pop();
      while (convs.length < n) convs.push(convs.length ? Math.min(32, convs[convs.length - 1] * (convs.length === 1 ? 2 : 1)) : 8);
      draw();
      changed();
    }, "Nombre de couches");
    notes.forEach(([, note]) => note.remove());
    const pickers = el("div", { className: "pickers" });
    convs.forEach((f, i) => pickers.append(picker(`Filtres, couche ${i + 1}`, FILTERS, f, v => { convs[i] = Number(v); changed(); }).node));
    box.replaceChildren(group, pickers);
  };
  draw();
  return box;
}

const UNITS = [0, 16, 32, 64, 84, 120, 128, 256].map(v => [v, v || "Aucune"]);
function denseControl() {
  const [a = 0, b = 0] = state.config.dense, pair = [a, b], box = el("div", { className: "pickers" });
  ["Neurones, 1re couche", "Neurones, 2e couche"].forEach((label, i) => box.append(picker(label, UNITS, pair[i], v => {
    pair[i] = Number(v);
    state.config.dense = pair.filter(Boolean);
    changed();
  }).node));
  return box;
}

function changed() {
  save();
  refresh();
}

function refresh() {
  refreshers.forEach(f => f());
  const info = inspect(state.config, SHAPE);
  $("fig-size").textContent = info.error ? "–" : fr(info.size);
  $("fig-bytes").textContent = info.error ? "–" : showBytes(info.size * 4);
  $("fig-ops").textContent = info.error ? "–" : showOps(info.ops);
  const stale = !trained || !sameConfig(trained.config, state.config) ||
    Object.keys(state.training).some(k => trained.training[k] !== state.training[k]);
  document.querySelector(".figures").classList.toggle("stale", stale);
  const result = trained && trained.result;
  $("fig-acc").textContent = result ? percent(result.testAcc) : "–";
  $("fig-exam").textContent = result ? `${result.exam.win} / ${result.exam.rounds}` : "–";
  const button = $("run");
  button.textContent = work ? "Arrêter" : `Entraîner (${state.training.epochs} epochs)`;
  button.classList.toggle("pending", !work && stale && !info.error);
  button.disabled = !work && !!info.error;
  if (!work) say(info.error ? info.error : defaultNote(stale));
  drawPanel();
}

function defaultNote(stale) {
  if (!trained) return "Ses poids sont tirés au hasard : il fait n'importe quoi. Lancez l'entraînement.";
  if (stale) return "Réglages modifiés. Le tank garde son ancien réseau jusqu'au prochain entraînement.";
  return diagnose(trained);
}
const say = text => { $("note").textContent = nbsp(text); };

// Lecture des courbes, selon le tableau biais / variance de la fiche
function diagnose({ config, curve, result, training }) {
  const last = curve[curve.length - 1], best = Math.min(...curve.map(e => e.valLoss));
  if (!result) return "";
  const { exam } = result, shy = exam.shots < exam.rounds;
  if (last.acc < 0.15) return "Il n'a rien appris : les pas sont trop grands ou trop petits. Changez le learning rate.";
  const silence = shy ? " Il n'ose presque pas tirer : le tir est rare dans les exemples, un réseau peu sûr de lui choisit de s'abstenir." : "";
  if (last.acc < 0.5) {
    const advice = training.rate >= (training.optimizer === "adam" ? 0.1 : 1) ? "Le learning rate est sans doute trop grand : il oscille au lieu de se poser."
      : training.lambda >= 0.01 || config.dropout >= 0.5 ? "La régularisation est sans doute trop forte."
      : "Essayez un learning rate plus grand, plus d'epochs, un batch plus petit ou un réseau plus gros.";
    return `Sous-apprentissage : ${percent(last.acc)} à l'entraînement. ${advice}${silence}`;
  }
  if (last.acc - last.valAcc > 0.15) {
    return `Surapprentissage : ${percent(last.acc)} à l'entraînement, ${percent(last.valAcc)} en validation${last.valLoss > best * 1.15 ? ", et la val_loss remonte" : ""}. Il retient par cœur : plus de données, un réseau plus petit, ou de la régularisation.${silence}`;
  }
  return `Peu d'écart entre l'entraînement (${percent(last.acc)}) et la validation (${percent(last.valAcc)}) : il ne retient pas par cœur.${silence || " Pour progresser : un réseau plus gros ou plus d'epochs."}`;
}

// ---------- Dialogue avec l'entraîneur ----------
const worker = new Worker("cours-worker.js");
worker.onerror = e => finish(`L'entraînement s'est arrêté : ${e.message}`);
const examSettings = () => ({ opponent: state.opponent, rounds: ROUNDS, delay: state.delay });

function start(kind, message, extra = {}) {
  work = { kind, label: "Préparation", done: 0, ...extra };
  worker.postMessage({ type: kind, exam: examSettings(), ...message });
  showProgress();
  refresh();
}
function finish(text) {
  work = null;
  showProgress();
  save();
  refresh();
  if (text) say(text);
}

function train() {
  if (inspect(state.config, SHAPE).error) return;
  const config = structuredClone(state.config), training = { ...state.training };
  start("fit", { config, training, exam: { ...examSettings(), delay: 0 } }, { config, training, before: trained });
  say(`${nameOf(config)} : on filme d'abord le bot expert pour créer les exemples.`);
}
function stop() {
  worker.postMessage({ type: "stop" });
  if (work.kind === "fit" && work.before !== trained) { // arrêt en route : on revient au dernier réseau complet
    trained = work.before;
    versions = trained ? [baseVersion()] : [];
    drive(versions[0] || null);
  }
  finish("Arrêté.");
}

worker.onmessage = ({ data: m }) => {
  if (!work && m.type !== "stopped") return;
  switch (m.type) {
    case "progress": {
      const { epochs } = work.training || {};
      const names = { examen: "Exemples de test", "données": "Exemples filmés", manches: "Manches d'examen", qat: "Réentraînement en quantifié" };
      if (m.step === "epoch") {
        work.done = (m.epoch + m.done) / epochs;
        const left = work.pace ? work.pace * epochs * (1 - work.done) : 0;
        work.label = `epoch ${m.epoch + 1} / ${epochs}${left > 1 ? `, reste ${Math.ceil(left)} s` : ""}`;
      } else {
        work.done = m.done;
        work.label = `${names[m.step]} : ${Math.round(m.done * 100)} %`;
      }
      showProgress();
      break;
    }
    case "started":
      trained = { config: work.config, training: work.training, weights: m.weights, curve: [], result: null };
      versions = [baseVersion()];
      drive(versions[0]);
      drawPanel();
      break;
    case "epoch":
      work.pace = m.seconds / (m.epoch + 1);
      trained.weights = versions[0].weights = m.weights;
      trained.curve.push({ loss: m.loss, acc: m.acc, valLoss: m.valLoss, valAcc: m.valAcc, rate: m.rate });
      drive(versions[0]);
      say(`Epoch ${m.epoch + 1} : loss ${fr(m.loss, 2)}, val_loss ${fr(m.valLoss, 2)}, val_acc ${percent(m.valAcc)}. Le tank utilise déjà ces poids.`);
      drawPanel();
      break;
    case "diverged":
      trained = work.before;
      versions = trained ? [baseVersion()] : [];
      drive(versions[0] || null);
      finish(`La perte a explosé à l'epoch ${m.epoch + 1} : le learning rate est trop grand pour cet optimiseur.`);
      break;
    case "done": {
      trained.result = { testAcc: m.testAcc, testLoss: m.testLoss, heads: m.heads, exam: m.exam, seconds: m.seconds };
      versions = [baseVersion()];
      drive(versions[0]);
      const info = inspect(trained.config, SHAPE);
      trials.unshift({ config: trained.config, training: trained.training, size: info.size, ops: info.ops,
        testAcc: m.testAcc, acc: m.acc, valAcc: m.valAcc, exam: m.exam, seconds: m.seconds });
      trials.length = Math.min(trials.length, 60);
      finish();
      if (chapter.id === "essais") openChapter(chapter);
      break;
    }
    case "compressed": {
      const parts = [m.format, m.qat && "QAT", FORMATS[m.format].integer && !m.perChannel && "par couche", m.sparsity && `élagué à ${Math.round(m.sparsity * 100)} %`];
      const version = { label: parts.filter(Boolean).join(", "), config: trained.config, weights: m.weights, grids: m.grids,
        acc: m.after, exam: m.exam, bytes: squeezedBytes(inspect(trained.config, SHAPE), m, m.sparsity ? m.zeros : null) };
      versions = versions.filter(v => v.label !== version.label);
      versions.push(version);
      drive(version);
      finish(`${version.label} : l'exactitude passe de ${percent(m.before)} à ${percent(m.after)}, pour ${showBytes(version.bytes)} au lieu de ${showBytes(versions[0].bytes)}. C'est ce réseau qui conduit maintenant.`);
      break;
    }
    case "retaken":
      work.record(m.exam);
      finish(`${m.exam.win} manches gagnées sur ${m.exam.rounds} contre le ${OPPONENTS[m.exam.opponent]}${m.delay ? `, avec ${m.delay * 100} ms de retard` : ", sans retard"}. ${describeStyle(m.exam)}`);
      break;
    case "failure":
      finish(`Le calcul s'est arrêté : ${m.text}`);
      break;
  }
};

function showProgress() {
  $("progress").hidden = !work;
  if (!work) return;
  $("progress").firstElementChild.style.width = `${work.done * 100}%`;
  $("progress").lastElementChild.textContent = nbsp(work.label);
}

// ---------- Arène en direct ----------
self.sound = self.updateHud = self.stampTracks = self.clearTracks = () => {};
self.playerName = () => "";
self.readKeys = () => NOTHING;
self.endMatch = () => startRound(); // les manches s'enchaînent
let pilot = null, speed = 1, clock = 0;

function drive(version) {
  const swapped = version !== current;
  if (swapped) delays.clear();
  current = version;
  const model = new Model(version ? version.config : state.config, SHAPE);
  if (version) { model.setWeights(version.weights); setGrids(model, version.grids); }
  const fresh = !pilot || !version || pilot.net.size !== model.size;
  pilot = pilot || new Student(0, model);
  pilot.net = model;
  if (fresh) pilot.reset();
  if (swapped) newMatch(); // le score repart à zéro : il ne concerne qu'un réseau
  showWho();
}
function showWho() {
  $("who").textContent = !current ? "Réseau non entraîné" : `${nameOf(current.config)}${current.label === "FP32" ? "" : `, ${current.label}`}`;
  $("who").title = $("who").textContent;
}
function newMatch() {
  game = newGame();
  const foe = state.opponent === "immobile" ? { control: () => NOTHING, reset() {}, level: { label: "" } } : new Bot(1, state.opponent);
  game.bots = [pilot, foe];
  startRound();
}

function drawArena() {
  const canvas = $("arena"), { g, w } = fitCanvas(canvas), k = w / W;
  g.save();
  g.scale(k, k);
  paintArena(g, { grid: game.grid.map(row => row.join("")).join(""), tanks: game.tanks, shells: game.shells, bonuses: game.bonuses });
  g.fillStyle = "rgb(35 38 31 / 0.75)";
  g.fillRect(W / 2 - 62, 0, 124, 46);
  g.font = '700 32px Bahnschrift, "Arial Narrow", "Segoe UI", sans-serif';
  g.textBaseline = "middle";
  g.textAlign = "right";
  g.fillStyle = "#6cc5c0";
  g.fillText(game.scores[0], W / 2 - 14, 24);
  g.textAlign = "left";
  g.fillStyle = "#f2937c";
  g.fillText(game.scores[1], W / 2 + 14, 24);
  g.restore();
}

// ---------- Panneau de droite ----------
const canvasPanel = (title, id, height) => `<h2>${title}</h2><canvas id="${id}" style="height:${height}px"></canvas>`;
let panelKind = "";
function drawPanel() {
  const box = $("panel");
  if (panelKind !== chapter.id) {
    panelKind = chapter.id;
    box.innerHTML = {
      taille: `<h2>model.summary()</h2><div id="summary"></div>${canvasPanel("Ce que voit le réseau, en direct", "mind", 116)}`,
      entrainement: `<div class="pair"><div>${canvasPanel("Perte (loss)", "chart-loss", 150)}</div><div>${canvasPanel("Exactitude (acc)", "chart-acc", 150)}</div></div>
        <p class="keys"><span><i style="background:${TRAIN}"></i>entraînement</span><span><i style="background:${VALID}"></i>validation (val_)</span></p><div id="heads"></div>`,
      quantification: `${canvasPanel("Répartition des poids", "histogram", 170)}<div id="versions"></div>`,
      puce: `${canvasPanel("Roofline", "roof", 210)}<div id="roof-table"></div>`,
      essais: canvasPanel("Taille et exactitude de vos essais", "pareto", 270) + `<p>${nbsp("Points pleins : essais Pareto-optimaux. Les autres sont dominés : un essai plus petit fait au moins aussi bien.")}</p>`,
      style: `<h2>Le réseau au volant</h2><p id="now-style"></p>`,
    }[chapter.id];
    bindTooltips();
  }
  ({ taille: showSummary, entrainement: showCurves, quantification: showVersions, puce: showChip, essais: showPareto, style: showStyle })[chapter.id]();
}

function showStyle() {
  $("now-style").textContent = nbsp(describeStyle(current && current.exam) ||
    "Entraînez un réseau avec le bouton ci-dessus : sa façon de jouer s'affichera ici.");
}

function showSummary() {
  const info = inspect(state.config, SHAPE);
  if (info.error) { $("summary").innerHTML = `<p class="error">ValueError</p><p>${nbsp(info.error)}</p>`; return; }
  $("summary").innerHTML = `<table><thead><tr><th>Couche</th><th>Sortie</th><th class="n">Paramètres</th><th class="n">OP</th></tr></thead><tbody>${
    info.rows.map(r => `<tr><td>${r.name}${r.detail ? ` (${r.detail})` : ""}</td><td>${r.output.join(" × ")}</td><td class="n">${fr(r.params)}</td><td class="n">${r.ops ? fr(r.ops) : "–"}</td></tr>`).join("")
  }</tbody><tfoot><tr><td colspan="2">Total${info.frozen ? `, dont ${fr(info.frozen)} non entraînables` : ""}</td><td class="n">${fr(info.size)}</td><td class="n">${fr(info.ops)}</td></tr></tfoot></table>
  <p>${nbsp(`Plus gros tenseur intermédiaire : ${fr(info.largest)} valeurs, soit ${showBytes(info.largest)} de mémoire on-chip en INT8.`)}</p>`;
}

function showMind() {
  if (chapter.id !== "taille" || !pilot.out) return;
  const probabilities = [];
  HEADS.reduce((at, n) => { probabilities.push([...softmax(pilot.out, at, n)]); return at + n; }, 0);
  const seen = pilot.net.vision.find(l => l.name === "Activation" || l.name === "Antirectifier");
  if (seen && !seen.y) return; // réseau tout neuf : il n'a encore rien regardé
  const filters = seen && seen.output.length === 3 ? { size: seen.output[0], count: seen.output[2], data: seen.y, label: `Sortie de la 1re convolution (${seen.output[2]} canaux)` } : null;
  drawMind($("mind"), { map: pilot.map, probabilities, filters });
}

// ----- Petits graphiques -----
const FONT = '12px "Segoe UI", system-ui, sans-serif';
let hover = null; // { id, x, y }
function axes(id, { xs, ys, left = 40, right = 12, top = 8, bottom = 20, logX, logY, xTicks, yTicks, xText = fr, yText = fr }) {
  const { g, w, h } = fitCanvas($(id));
  const place = (v, [lo, hi], log) => log ? Math.log(v / lo) / Math.log(hi / lo) : (v - lo) / (hi - lo);
  const X = v => left + place(v, xs, logX) * (w - left - right), Y = v => h - bottom - place(v, ys, logY) * (h - top - bottom);
  g.font = FONT;
  g.lineWidth = 1;
  g.fillStyle = SOFT;
  g.textAlign = "right";
  g.textBaseline = "middle";
  for (const v of yTicks) {
    g.strokeStyle = GRID;
    g.beginPath();
    g.moveTo(left, Math.round(Y(v)) + 0.5);
    g.lineTo(w - right, Math.round(Y(v)) + 0.5);
    g.stroke();
    g.fillText(yText(v), left - 6, Y(v));
  }
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  for (const v of xTicks) g.fillText(xText(v), X(v), h - bottom + 15);
  return { g, w, h, X, Y, left, right, top, bottom };
}
function dotAt(g, x, y, color, filled = true, r = 4) {
  g.beginPath();
  g.arc(x, y, r + 2, 0, Math.PI * 2);
  g.fillStyle = "#f1ead6";
  g.fill();
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  if (filled) { g.fillStyle = color; g.fill(); } else { g.strokeStyle = color; g.lineWidth = 1.5; g.stroke(); }
}
function emptyChart(id, text) {
  const { g, w, h } = fitCanvas($(id));
  g.font = FONT;
  g.fillStyle = SOFT;
  g.textAlign = "center";
  g.fillText(text, w / 2, h / 2);
}

let hits = {}; // points survolables de chaque graphique
function showCurves() {
  const curve = trained ? trained.curve : [], total = trained ? trained.training.epochs : 20;
  const ready = curve.length > 0;
  for (const [id, a, b, format] of [["chart-loss", "loss", "valLoss", v => fr(v, 2)], ["chart-acc", "acc", "valAcc", percent]]) {
    hits[id] = [];
    if (!ready) { emptyChart(id, "Après la 1re epoch."); continue; }
    const top = id === "chart-acc" ? 1 : Math.min(8, Math.ceil(Math.max(...curve.flatMap(e => [e[a], e[b]]))));
    const c = axes(id, { xs: [1, Math.max(2, total)], ys: [0, top], left: 38, xTicks: [1, total], yTicks: [0, top / 2, top],
      xText: v => v === 1 ? "1" : `epoch ${v}`, yText: id === "chart-acc" ? v => `${v * 100} %` : v => fr(v, 1), right: 26 });
    for (const [key, color] of [[a, TRAIN], [b, VALID]]) {
      c.g.strokeStyle = color;
      c.g.lineWidth = 2;
      c.g.lineJoin = "round";
      c.g.beginPath();
      curve.forEach((e, i) => c.g[i ? "lineTo" : "moveTo"](c.X(i + 1), c.Y(Math.min(top, e[key]))));
      c.g.stroke();
      dotAt(c.g, c.X(curve.length), c.Y(Math.min(top, curve[curve.length - 1][key])), color);
    }
    curve.forEach((e, i) => hits[id].push({ x: c.X(i + 1), y: null, text: `Epoch ${i + 1}, learning rate ${power(Number(e.rate.toPrecision(2)))}\nEntraînement : ${format(e[a])}\nValidation : ${format(e[b])}` }));
    if (hover && hover.id === id) {
      c.g.strokeStyle = SOFT;
      c.g.lineWidth = 1;
      c.g.beginPath();
      c.g.moveTo(hover.x, c.top);
      c.g.lineTo(hover.x, c.h - c.bottom);
      c.g.stroke();
    }
  }
  const r = trained && trained.result;
  $("heads").innerHTML = r ? `<table><thead><tr><th>Sur 1 500 exemples de test</th><th class="n">Rotation</th><th class="n">Déplacement</th><th class="n">Tir</th><th class="n">Les trois</th></tr></thead>
    <tbody><tr><td>Exactitude</td>${r.heads.map(v => `<td class="n">${percent(v)}</td>`).join("")}<td class="n">${percent(r.testAcc)}</td></tr></tbody></table>
    <p>${nbsp(`En ${ROUNDS} manches contre le ${OPPONENTS[r.exam.opponent]} : ${r.exam.shots} tirs, ${r.exam.hits} touchés, ${r.exam.taken} impacts reçus. Entraînement : ${fr(r.seconds, 1)} s.`)}</p><p>${nbsp(describeStyle(r.exam))}</p>` : "";
}

// ----- Quantification -----
function compressControl() {
  const go = el("button", { type: "button", textContent: "Compresser et tester" });
  const note = el("p");
  go.addEventListener("click", () => {
    if (work || !trained || !trained.result) return;
    const { format, perChannel, sparsity, qat } = state.squeeze;
    start("compress", { config: trained.config, weights: trained.weights, training: trained.training, format, perChannel, sparsity, qat, exam: { ...examSettings(), delay: 0 } });
    say("On compresse, puis on refait les 40 manches avec le réseau compressé.");
  });
  refreshers.push(() => {
    go.disabled = !!work || !trained || !trained.result;
    if (!trained || !trained.result) { note.textContent = "Entraînez d'abord un réseau avec le bouton de droite."; return; }
    const bytes = squeezedBytes(inspect(trained.config, SHAPE), state.squeeze);
    note.textContent = nbsp(`${nameOf(trained.config)} : ${showBytes(trained.weights.length * 4)} en FP32, ${showBytes(bytes)} avec ces réglages. L'Edge TPU a 6 Mo de mémoire interne : ${bytes < 6 * 2 ** 20 ? `il en resterait ${fr(100 - bytes / (6 * 2 ** 20) * 100, 1)} %.` : "il n'y tient pas."}`);
  });
  return el("div", { className: "go" }, go, note);
}

function showVersions() {
  const base = trained && trained.result ? versions[0] : null;
  if (!base) emptyChart("histogram", "Entraînez d'abord un réseau.");
  else drawHistogram(base);
  $("versions").innerHTML = "";
  if (!base) return;
  const table = el("table");
  table.innerHTML = `<thead><tr><th>Version</th><th class="n">Poids</th><th class="n">Exactitude</th><th class="n">Manches</th><th></th></tr></thead>`;
  const body = el("tbody");
  versions.forEach(v => {
    const row = el("tr", { className: v === current ? "on" : "" });
    row.innerHTML = `<td>${v.label}</td><td class="n">${showBytes(v.bytes)}</td><td class="n">${percent(v.acc)}</td><td class="n">${v.exam.win} / ${v.exam.rounds}</td>`;
    const cell = el("td", { className: "n" });
    if (v === current) cell.textContent = "au volant";
    else {
      const button = el("button", { type: "button", textContent: "Faire conduire" });
      button.addEventListener("click", () => { drive(v); drawPanel(); });
      cell.append(button);
    }
    row.append(cell);
    body.append(row);
  });
  table.append(body);
  $("versions").append(table, el("p", { textContent: nbsp(describeStyle(current && current.exam)) }));
}

// Les poids de la plus grosse couche, avant et après les réglages choisis
let histogramKey = "", histogramData = null;
function drawHistogram(base) {
  const key = JSON.stringify([state.squeeze, trials.length, base.weights.length, base.weights[0]]);
  if (key !== histogramKey) {
    histogramKey = key;
    const model = new Model(base.config, SHAPE);
    model.setWeights(base.weights);
    const largest = model.params.filter(p => p.kind === "poids").reduce((a, b) => b.size > a.size ? b : a);
    const layer = model.layers.find(l => l.params.includes(largest));
    const before = largest.w.slice();
    prune(model, state.squeeze.sparsity);
    quantizeWeights(model, state.squeeze.format, state.squeeze.perChannel);
    histogramData = { before, after: largest.w.slice(), name: `${layer.name} (${layer.detail})`, levels: new Set(largest.w).size };
  }
  const { before, after, name, levels } = histogramData;
  const reach = before.reduce((m, v) => Math.max(m, Math.abs(v)), 0), bins = 121;
  const count = list => {
    const n = new Array(bins).fill(0);
    for (const v of list) n[Math.min(bins - 1, Math.floor((v / reach + 1) / 2 * bins))]++;
    return n;
  };
  const { g, w, h } = fitCanvas($("histogram")), half = (h - 18) / 2;
  [[before, `FP32, couche ${name}, ${fr(before.length)} poids`], [after, `${state.squeeze.format}${state.squeeze.sparsity ? `, élagué à ${Math.round(state.squeeze.sparsity * 100)} %` : ""} : ${fr(levels)} valeur${levels > 1 ? "s" : ""} différente${levels > 1 ? "s" : ""}`]].forEach(([list, text], row) => {
    const n = count(list), high = Math.max(...n), floor = (row + 1) * half - 2, thick = w / bins;
    g.font = FONT;
    g.textAlign = "left";
    g.textBaseline = "top";
    g.fillStyle = INK;
    g.fillText(nbsp(text), 0, row * half + 2);
    g.fillStyle = TRAIN;
    n.forEach((v, i) => { if (v) { const tall = Math.max(1, Math.sqrt(v / high) * (half - 24)); g.fillRect(i * thick + 0.5, floor - tall, Math.max(1, thick - 1), tall); } });
    g.fillStyle = "#a49c80";
    g.fillRect(0, floor, w, 1);
  });
  g.fillStyle = SOFT;
  g.textBaseline = "alphabetic";
  g.fillText(`−${fr(reach, 2)}`, 0, h - 3);
  g.textAlign = "center";
  g.fillText("0", w / 2, h - 3);
  g.textAlign = "right";
  g.fillText(fr(reach, 2), w, h - 3);
}

// ----- Puce -----
const KNOBS = [
  { key: "mac", label: "Unités MAC", values: [1, 4, 16, 64, 128, 256, 1024, 4096], show: v => fr(v) },
  { key: "clock", label: "Horloge du calcul", values: [16, 50, 100, 200, 400, 700, 1200, 2000], show: v => `${fr(v)} MHz` },
  { key: "dram", label: "Horloge de la DRAM (DDR)", values: [50, 100, 200, 400, 800, 1000, 1600, 3200], show: v => `${fr(v)} MHz` },
  { key: "bus", label: "Largeur du bus", values: [1, 2, 4, 8, 12, 16, 20, 32], show: v => `${v} octet${v > 1 ? "s" : ""}` },
  { key: "batch", label: "Batch d'inférence", values: [1, 2, 3, 4, 5, 8, 16, 32], show: v => fr(v) },
];
function myWork() {
  const info = inspect(trained ? trained.config : state.config, SHAPE), { format } = state.squeeze;
  return { label: `${nameOf(trained ? trained.config : state.config)}, ${format}`, params: info.size, ops: info.ops, bytes: FORMATS[format].bits / 8 };
}
const workload = () => chipWork === "mien" ? myWork() : CHIPS[chipName].work;

function chipControl() {
  const box = el("div"), sliders = el("div", { className: "items" }), expect = el("p");
  const pick = el("div", { className: "pickers" });
  pick.append(picker("Puce", Object.entries(CHIPS).map(([k, c]) => [k, c.label]), chipName, k => {
    chipName = k;
    chip = { ...CHIPS[k].chip };
    draw();
    refresh();
  }).node);
  const which = picker("Réseau qui tourne dessus", [["mien", "Votre réseau du tank"], ["exercice", "Le réseau de l'exercice"]], chipWork, v => { chipWork = v; draw(); refresh(); });
  pick.append(which.node);
  const draw = () => {
    sliders.replaceChildren(...KNOBS.map(({ key, label, values, show }) => {
      const input = el("input", { type: "range", min: 0, max: values.length - 1, step: 1 }), output = el("output", { textContent: show(chip[key]) });
      input.value = Math.max(0, values.indexOf(chip[key]));
      input.addEventListener("input", () => { chip[key] = values[input.value]; output.textContent = show(chip[key]); refresh(); });
      return el("label", { className: "slide" }, label, output, input);
    }));
  };
  refreshers.push(() => {
    const original = Object.keys(chip).every(k => chip[k] === CHIPS[chipName].chip[k]);
    expect.textContent = nbsp(chipWork === "mien" ? `Réseau : ${myWork().label}. Le format se choisit au chapitre 3.`
      : `${CHIPS[chipName].work.label}. ${original ? CHIPS[chipName].expect : "Réglages modifiés : le corrigé ne s'applique plus."}`);
  });
  draw();
  box.append(pick, expect, sliders);
  return box;
}

function showChip() {
  const task = workload(), r = roofline(chip, task);
  const xs = [Math.min(0.1, r.intensity / 3, r.corner / 3), Math.max(1000, r.intensity * 3, r.corner * 3)];
  const high = r.peak * 3, low = Math.min(r.throughput / 10, r.peak / 1e3);
  const tens = ([a, b], every = 1) => { const list = []; for (let e = Math.ceil(Math.log10(a)); e <= Math.log10(b); e += every) list.push(10 ** e); return list; };
  const c = axes("roof", { xs, ys: [low, high], logX: true, logY: true, left: 66, right: 14, top: 22, bottom: 34,
    xTicks: tens(xs), yTicks: tens([low, high]), xText: v => fr(v, 3), yText: v => scaled(v, "OP/s", BIG) });
  const { g } = c;
  g.textAlign = "center";
  g.fillText("Intensité arithmétique (OP par octet lu)", (c.left + c.w - c.right) / 2, c.h - 3);
  g.save();
  g.beginPath();
  g.rect(c.left, 0, c.w - c.left - c.right, c.h - c.bottom);
  g.clip();
  g.strokeStyle = INK;
  g.lineWidth = 2;
  g.lineJoin = "round";
  g.beginPath();
  g.moveTo(c.X(xs[0]), c.Y(r.bandwidth * xs[0]));
  g.lineTo(c.X(r.corner), c.Y(r.peak));
  g.lineTo(c.X(xs[1]), c.Y(r.peak));
  g.stroke();
  g.restore();
  const x = c.X(r.intensity), y = c.Y(r.throughput);
  g.strokeStyle = "#a49c80";
  g.lineWidth = 1;
  g.setLineDash([3, 3]);
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(x, c.h - c.bottom);
  g.stroke();
  g.setLineDash([]);
  dotAt(g, x, y, TRAIN, true, 5);
  g.fillStyle = INK;
  g.font = `600 13px "Segoe UI", system-ui, sans-serif`;
  const flip = x > c.w * 0.62;
  g.textAlign = flip ? "right" : "left";
  g.textBaseline = "alphabetic";
  g.fillText(chipWork === "mien" ? "Votre réseau" : "Le réseau de l'exercice", x + (flip ? -4 : 4), r.memoryBound ? y + 20 : y - 9);
  hits.roof = [{ x, y, text: `I = ${short(r.intensity)} OP/o\nDébit : ${scaled(r.throughput, "OP/s", BIG)}` }];

  const mine = chipWork === "mien", per = r.latency;
  const rows = [
    ["Débit crête", "MAC × 2 × f", scaled(r.peak, "OP/s", BIG)],
    ["Bande passante", "2 × f × bus", scaled(r.bandwidth, "o/s", BIG)],
    ["Coin du roofline", "crête / BW", `${short(r.corner)} OP/o`],
    ["Intensité I", "OP / octets × batch", `${short(r.intensity)} OP/o`],
    ["Débit atteint", "min(crête, BW × I)", scaled(r.throughput, "OP/s", BIG)],
    ["Latence d'un batch", "batch × OP / débit", scaled(per, "s", SMALL)],
    [mine ? "Décisions par seconde" : "Images par seconde", "batch / latence", short(r.fps)],
    ["Énergie par image", "calcul + mémoire / batch", `${scaled(r.compute, "J", SMALL)} + ${scaled(r.memory, "J", SMALL)}`],
  ];
  const verdict = r.memoryBound
    ? `Limité par la mémoire (memory-bound) : I est sous le coin. Pour atteindre la crête, il faut un batch de ${fr(r.minBatch)} ou un bus de ${fr(r.minBus)} octet${r.minBus > 1 ? "s" : ""}.`
    : "Limité par le calcul (compute-bound) : la mémoire suit. Seules plus d'unités MAC ou une horloge plus rapide accélèrent.";
  const tank = !mine ? "" : `<p>${nbsp(per < 0.1 ? `Le tank décide toutes les 100 ms : cette puce en utilise ${fr(per / 0.1 * 100, 3)} %. Un réseau ${fr(Math.floor(0.1 / per))} fois plus lourd passerait encore.` : "Plus de 100 ms par décision : ce tank réagirait en retard.")}</p>`;
  $("roof-table").innerHTML = `<p>${nbsp(verdict)}</p>${tank}<table><tbody>${rows.map(([a, f, v]) => `<tr><td>${a}</td><td><small>${f}</small></td><td class="n">${v}</td></tr>`).join("")}</tbody></table>`;
}

function delayControl() {
  const input = el("input", { type: "range", min: 0, max: 6, step: 1 }), output = el("output");
  input.value = state.delay;
  const go = el("button", { type: "button", textContent: "Refaire 40 manches" }), list = el("p");
  const show = () => { output.textContent = `${state.delay * 100} ms de retard`; pilot.delay = state.delay; };
  input.addEventListener("input", () => { state.delay = Number(input.value); show(); });
  go.addEventListener("click", () => {
    if (work || !current || !trained.result) return;
    const { config, weights, grids: list2 } = current, delay = state.delay;
    start("retake", { config, weights, grids: list2 }, { record: exam => { delays.set(delay, exam); } });
  });
  show();
  refreshers.push(() => {
    go.disabled = !!work || !trained || !trained.result;
    const seen = [...delays].sort((a, b) => a[0] - b[0]);
    list.textContent = nbsp(!trained || !trained.result ? "Entraînez d'abord un réseau avec le bouton de droite." : seen.length
      ? `Vos mesures : ${seen.map(([d, e]) => `${e.win} / ${e.rounds} avec ${d * 100} ms`).join(", ")}.` : "Bougez le curseur et regardez l'arène, puis mesurez.");
  });
  return el("div", {}, el("label", { className: "slide" }, "Retard entre ce que le tank voit et ce qu'il fait", output, input), el("div", { className: "go" }, go, list));
}

// ----- Comparaison des essais -----
const RATES = { constant: "", moitie: " ÷ 2", decay: " decay" };
function buildTrials() {
  const parts = [];
  if (!trials.length) parts.push(el("p", { className: "intro", textContent: "Aucun essai pour l'instant : lancez un entraînement avec le bouton de droite." }));
  else {
    const table = el("table"), best = paretoSet();
    table.innerHTML = `<thead><tr><th>Réseau</th><th class="n">Paramètres</th><th>LR</th><th class="n">Batch</th><th class="n">Epochs</th><th class="n">Train</th><th class="n">Val.</th><th class="n">Test</th><th class="n">Manches</th><th></th></tr></thead>`;
    const body = el("tbody");
    trials.forEach(t => {
      const row = el("tr");
      row.innerHTML = `<td>${nameOf(t.config)}${best.has(t) ? " <b>(Pareto)</b>" : ""}</td><td class="n">${fr(t.size)}</td><td>${power(t.training.rate)}${RATES[t.training.schedule]}${t.training.optimizer === "adam" ? "" : `, ${t.training.optimizer === "sgd" ? "SGD" : "momentum"}`}</td><td class="n">${t.training.batch}</td><td class="n">${t.training.epochs}</td><td class="n">${percent(t.acc)}</td><td class="n">${percent(t.valAcc)}</td><td class="n">${percent(t.testAcc)}</td><td class="n" title="contre le ${OPPONENTS[t.exam.opponent]}">${t.exam.win} / ${t.exam.rounds}</td>`;
      const again = el("button", { type: "button", textContent: "Reprendre" });
      again.addEventListener("click", () => {
        state.config = structuredClone(t.config);
        Object.assign(state.training, t.training);
        changed();
        say("Réglages repris. Relancez l'entraînement ou modifiez-les aux chapitres 1 et 2.");
      });
      row.append(el("td", {}, again));
      body.append(row);
    });
    table.append(body);
    const clear = el("button", { type: "button", className: "link", textContent: "Effacer la liste" });
    clear.addEventListener("click", () => { if (confirm("Effacer tous vos essais ?")) { trials = []; save(); openChapter(chapter); } });
    parts.push(el("div", { className: "scroll" }, table), el("p", { className: "intro" }, clear));
  }

  const table = el("table");
  table.innerHTML = `<thead><tr><th>Réseau</th><th class="n">Paramètres sur MNIST</th><th class="n">Test sur MNIST</th><th class="n">Paramètres sur le tank</th><th class="n">Test sur le tank</th><th class="n">Manches</th><th></th></tr></thead>`;
  const body = el("tbody");
  for (const lab of Object.values(LAB)) {
    const config = { ...DEFAULTS.config, ...lab.config }, mine = trials.find(t => sameConfig(t.config, config)), row = el("tr");
    row.innerHTML = `<td>${lab.label}</td><td class="n">${fr(lab.size)}</td><td class="n">${fr(lab.mnist * 100, 2)} %</td><td class="n">${fr(inspect(config, SHAPE).size)}</td><td class="n">${mine ? percent(mine.testAcc) : "–"}</td><td class="n">${mine ? `${mine.exam.win} / ${mine.exam.rounds}` : "–"}</td>`;
    const go = el("button", { type: "button", textContent: "Entraîner" });
    go.addEventListener("click", () => { if (work) return; useLab(lab); train(); });
    row.append(el("td", {}, go));
    body.append(row);
  }
  table.append(body);
  parts.push(el("h3", { className: "after", textContent: "Les réseaux de votre Lab 1, sur MNIST et sur le tank" }),
    el("p", { className: "intro", textContent: nbsp("Scores MNIST : les références des slides, et vos scores officiels sur le serveur pour TinyNet K et L. Les pourcentages ne se comparent pas d'une tâche à l'autre : ici, il faut trois bonnes réponses à la fois, et le bot expert n'est pas toujours prévisible.") }),
    el("div", { className: "scroll" }, table));
  return parts;
}
function paretoSet() {
  return new Set(trials.filter(t => !trials.some(o => o !== t && o.size <= t.size && o.testAcc >= t.testAcc && (o.size < t.size || o.testAcc > t.testAcc))));
}
function showPareto() {
  hits.pareto = [];
  if (!trials.length) { emptyChart("pareto", "Vos essais apparaîtront ici."); return; }
  const sizes = trials.map(t => t.size), best = paretoSet();
  const xs = [Math.min(300, ...sizes) / 1.5, Math.max(30000, ...sizes) * 1.5];
  const top = Math.min(1, Math.ceil(Math.max(...trials.map(t => t.testAcc)) * 10 + 0.5) / 10);
  const c = axes("pareto", { xs, ys: [0, top], logX: true, left: 46, right: 14, bottom: 36,
    xTicks: [1000, 10000, 100000].filter(v => v > xs[0] && v < xs[1]), yTicks: [0, 0.2, 0.4, 0.6, 0.8, 1].filter(v => v <= top + 1e-9), yText: v => `${Math.round(v * 100)} %` });
  c.g.textAlign = "center";
  c.g.fillText("Nombre de paramètres (échelle log)", (c.left + c.w - c.right) / 2, c.h - 4);
  for (const t of [...trials].sort((a, b) => best.has(a) - best.has(b))) {
    const x = c.X(t.size), y = c.Y(t.testAcc);
    dotAt(c.g, x, y, best.has(t) ? TRAIN : "#8d8a75", best.has(t), 5);
    hits.pareto.push({ x, y, text: `${nameOf(t.config)}\n${fr(t.size)} paramètres, ${percent(t.testAcc)} en test\n${t.exam.win} manches sur ${t.exam.rounds} contre le ${OPPONENTS[t.exam.opponent]}\nLearning rate ${power(t.training.rate)}, batch ${t.training.batch}` });
  }
}

function bindTooltips() {
  for (const canvas of $("panel").querySelectorAll("canvas")) {
    canvas.addEventListener("mousemove", e => {
      const box = canvas.getBoundingClientRect(), px = e.clientX - box.left, py = e.clientY - box.top, tip = $("tooltip");
      let near = null, gap = Infinity;
      for (const p of hits[canvas.id] || []) {
        const d = p.y === null ? Math.abs(p.x - px) : Math.hypot(p.x - px, p.y - py);
        if (d < gap) { gap = d; near = p; }
      }
      if (!near || gap > 24 && near.y !== null) { tip.hidden = true; return; }
      if (near.y === null) { hover = { id: canvas.id, x: near.x }; showCurves(); }
      tip.textContent = nbsp(near.text);
      tip.hidden = false;
      tip.style.left = `${Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8)}px`;
      tip.style.top = `${Math.max(4, e.clientY - tip.offsetHeight - 12)}px`;
    });
    canvas.addEventListener("mouseleave", () => { $("tooltip").hidden = true; if (hover) { hover = null; drawPanel(); } });
  }
}

// ---------- Démarrage ----------
load();
for (const c of CHAPTERS) {
  const tab = el("button", { type: "button", textContent: c.tab });
  tab.dataset.id = c.id;
  tab.setAttribute("role", "tab");
  tab.addEventListener("click", () => openChapter(c));
  $("tabs").append(tab);
}
for (const [key, label] of Object.entries(OPPONENTS)) $("opponent").append(el("option", { value: key, textContent: label[0].toUpperCase() + label.slice(1) }));
$("opponent").value = state.opponent;
$("opponent").addEventListener("change", () => { state.opponent = $("opponent").value; delays.clear(); newMatch(); changed(); });
$("speed").addEventListener("click", () => {
  speed = { 1: 3, 3: 10, 10: 1 }[speed];
  $("speed").textContent = `× ${speed}`;
});
$("run").addEventListener("click", () => work ? stop() : train());
addEventListener("resize", () => drawPanel());

drive(versions[0] || null);
newMatch();
openChapter(CHAPTERS.find(c => `#${c.id}` === location.hash) || CHAPTERS[0]);

let previous = performance.now(), mindDue = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (now - previous < 15) return;
  clock += Math.min(0.1, (now - previous) / 1000) * speed;
  previous = now;
  for (let n = 0; clock >= STEP && n < 1200; n++, clock -= STEP) update(STEP);
  if (clock > STEP) clock = 0; // ordinateur trop lent : on n'accumule pas de retard
  drawArena();
  if (now > mindDue) { mindDue = now + 120; showMind(); }
}
requestAnimationFrame(frame);
