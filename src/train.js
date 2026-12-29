"use strict";

// Page d'entraînement : réglages, arènes en direct, courbes.
// Les calculs se font dans trainer.js, en arrière-plan.
const $ = id => document.getElementById(id);
const calmMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const tracks = document.createElement("canvas"); // attendu par la vue 3D
tracks.width = W;
tracks.height = H;
const BRAIN_KEY = "tank-brain";

const OPPONENTS = {
  progressif: "Progressif (du plus simple à l'expert)",
  immobile: "Cible immobile", facile: "Bot facile", moyen: "Bot moyen",
  difficile: "Bot difficile", expert: "Bot expert", copie: "Une copie d'elle-même",
};
const opponentTitle = name => name === "melange" ? "Adversaires variés" : OPPONENTS[name] || name;

// ---------- Réglages ----------
const DEFAULTS = {
  method: "recompenses", opponent: "progressif", randomStart: true, arenas: 16, speed: "max",
  rate: 0.001, batch: 128, passes: 3, gamma: 0.97, curiosity: 0.02,
  rewards: { hit: 1, hurt: 0.5, win: 1, aim: 1, approach: 1, waste: 0, bonus: 0.3 },
  network: { layers: 2, filters: 8, kernel: 3, neurons: 64 },
};

// ---------- Mode automatique ----------
// La recette est dans auto.js ; ici, le bouton et l'avancement.
let pilot = null;            // null, ou dernier état reçu de l'entraîneur
let autoRules = "arcade";
// Chiffres mesurés (tests/auto_mesure.py et champion.py), en manches gagnées.
const AUTO_ABOUT = {
  arcade: "Environ 30 min. Mesuré : 9 manches sur 10 gagnées contre le bot expert, toutes contre le facile et le moyen.",
  realiste: "Pour la conduite réaliste et les grands terrains. Environ 30 à 45 min. Notre meilleure IA gagne 7 manches sur 10 contre le bot expert ; le résultat varie d'un entraînement à l'autre.",
};
const AUTO_STEPS = [
  ["imitation", "Elle imite le bot expert"], ["expert", "Elle affronte l'expert et apprend seule"],
  ["finitions", "Elle se perfectionne, adversaires variés"], ["fini", "Bilan contre chaque bot"],
];

function buildAuto() {
  const box = document.createElement("section");
  box.id = "section-auto";
  box.innerHTML = `<h2>Mode automatique</h2>
    <p class="about">Entraîne une IA très forte sans rien régler. Elle passe des examens et seule sa meilleure version est gardée.</p>
    <div class="choice" role="radiogroup" aria-label="Règles apprises">${[["arcade", "Règles arcade"], ["realiste", "Règles réalistes"]].map(([key, text]) =>
      `<label><input type="radio" name="auto-rules" value="${key}"${key === autoRules ? " checked" : ""}><span>${text}</span></label>`).join("")}</div>
    <p class="about" id="auto-about"></p>
    <button type="button" id="auto-run"></button>
    <ol id="auto-steps"></ol><progress id="auto-part" max="1"></progress><p id="auto-score"></p>`;
  $("settings").append(box);
  box.addEventListener("change", e => {
    if (e.target.name !== "auto-rules") return;
    const before = autoRules;
    autoRules = e.target.value;
    if (pilot && !launchAuto()) { // refusé : on revient aux règles précédentes
      autoRules = before;
      box.querySelector(`[value=${before}]`).checked = true;
    }
    showAuto();
  });
  $("auto-run").addEventListener("click", () => { if (pilot) leaveAuto(); else if (launchAuto()) setRunning(true); });
  showAuto();
}

// Renvoie false si l'utilisateur préfère garder son IA actuelle.
function launchAuto(saved = null) {
  // Chaque règle du jeu demande une IA qui perçoit d'autres choses (SENSES, dans agent.js).
  if (!saved && sensesOf(netInfo.config) !== sensesOf({ senses: autoRules })) {
    if ((stats || brain) && !confirm(`Les règles ${autoRules === "realiste" ? "réalistes" : "arcade"} demandent une IA neuve. Effacer votre IA actuelle et repartir de zéro ?`)) return false;
    forget();
  }
  pilot = saved || { rules: autoRules, stage: "debut", exams: [], best: null, final: null };
  worker.postMessage({ type: "auto", on: true, rules: autoRules, saved });
  showAuto();
  return true;
}

function leaveAuto() {
  pilot = null;
  worker.postMessage({ type: "auto", on: false, settings: { ...settings, network: netInfo.config } });
  if (running) setRunning(false);
  else save("pause");
  if (!stats && brain) { // rien de nouveau à demander à l'entraîneur
    brain.auto = null;
    localStorage.setItem(BRAIN_KEY, JSON.stringify(brain));
  }
  say("Mode automatique arrêté. Vos réglages reprennent la main, avec la meilleure version de l'IA.", 8000);
  showAuto();
}

function showAuto() {
  $("auto-about").textContent = AUTO_ABOUT[autoRules].replace(/ ([:;?!%])/g, "\u00a0$1");
  $("settings").classList.toggle("auto", !!pilot);
  document.querySelectorAll("#settings > section:not(#section-auto)").forEach(s => { s.inert = !!pilot; });
  $("auto-run").textContent = pilot ? "Quitter le mode automatique" : "Lancer le mode automatique";
  $("auto-run").setAttribute("aria-pressed", !!pilot);
  $("auto-steps").hidden = $("auto-score").hidden = !pilot;
  $("auto-part").hidden = !pilot || !pilot.part || pilot.stage === "fini";
  if (!pilot) return;
  const at = AUTO_STEPS.findIndex(([key]) => key === pilot.stage);
  $("auto-steps").innerHTML = AUTO_STEPS.map(([key, text], i) =>
    `<li class="${i < at || pilot.stage === "fini" ? "done" : i === at ? "now" : ""}">${text}</li>`).join("");
  $("auto-part").value = pilot.part || 0;
  const lines = [];
  if (pilot.examining) lines.push("Examen en cours…");
  if (pilot.best) lines.push(`Meilleur examen contre l'expert : ${percent(pilot.best.score)} de victoires.`);
  if (pilot.exams.length > 1) lines.push(`Derniers examens : ${pilot.exams.slice(-5).map(e => percent(e.score)).join(", ")}.`);
  if (pilot.final) lines.push(`Bilan : ${Object.entries(pilot.final).map(([name, score]) => `${name} ${percent(score)}`).join(", ")}.`);
  $("auto-score").textContent = lines.join("\n").replace(/ ([:;?!%])/g, "\u00a0$1") || "Le premier examen arrive après l'imitation.";
}

// ---------- Styles de jeu ----------
// Les chiffres sont des mesures (tests/styles.py) : moyenne de 3 IA par style, 300 000 décisions
// d'imitation puis 600 000 seule contre le bot difficile, 200 manches d'examen par adversaire.
const CALM = { method: "recompenses", opponent: "difficile", rate: 0.0003, gamma: 0.97, curiosity: 0.005 };
const STYLES = {
  prof: { label: "1. Imiter le prof", set: { ...CALM, method: "imitation", opponent: "progressif", rate: 0.001 },
    about: "À faire en premier, pendant environ 8 h de « temps de jeu vécu » (une à deux minutes réelles). Elle apprend à viser, à esquiver et à tirer devant une cible qui bouge." },
  equilibre: { label: "Équilibré", set: CALM,
    about: "Avance beaucoup et tire souvent. 57 % de victoires contre le bot difficile." },
  agressif: { label: "Agressif", set: CALM, rewards: { hit: 2, hurt: 0.1, approach: 2.5 },
    about: "Cherche l'échange de tirs sans craindre les coups : manches les plus courtes, mais 43 % de victoires seulement." },
  defensif: { label: "Défensif", set: CALM, rewards: { hurt: 1.5 },
    about: "Recule et esquive quand il le faut. Le plus fort de tous : 83 % de victoires contre le bot difficile." },
  predictif: { label: "Prédictif", set: CALM, rewards: { waste: 2 },
    about: "Tire deux fois moins, mais vise là où la cible va être : un tir sur deux touche. 52 % de victoires." },
};
const styleRewards = style => ({ ...DEFAULTS.rewards, ...style.rewards });
const currentStyle = () => Object.keys(STYLES).find(key => {
  const style = STYLES[key], rewards = styleRewards(style);
  return Object.keys(style.set).every(k => settings[k] === style.set[k]) &&
    (key === "prof" || Object.keys(rewards).every(k => settings.rewards[k] === rewards[k]));
});

function buildStyles() {
  const box = document.createElement("section");
  box.id = "section-style";
  box.innerHTML = `<h2>Style de jeu</h2><p class="about">Un clic règle les curseurs à votre place.</p>
    <div class="styles">${Object.entries(STYLES).map(([key, s]) =>
      `<button type="button" data-style="${key}">${key === "prof" ? s.label : `2. ${s.label}`}</button>`).join("")}</div><small id="style-about"></small>`;
  box.addEventListener("click", e => { if (e.target.dataset.style) applyStyle(e.target.dataset.style); });
  $("settings").append(box);
}

function applyStyle(key) {
  const style = STYLES[key];
  Object.assign(settings, style.set, { rewards: styleRewards(style) });
  $("settings").textContent = "";
  buildSettings(); // remet tous les curseurs à leur nouvelle place
  settingsChanged();
  document.querySelector(`[data-style=${key}]`).focus();
}

function refreshStyles() {
  const now = currentStyle();
  document.querySelectorAll("[data-style]").forEach(b => b.setAttribute("aria-pressed", b.dataset.style === now));
  $("style-about").textContent = (now ? STYLES[now].about : "Réglages personnalisés.").replace(/ ([:;?!%»])/g, "\u00a0$1").replace(/« /g, "«\u00a0");
}

const percent = v => `${Math.round(v * 100)} %`;
const plain = v => String(v).replace(".", ",");

// path : où ranger la valeur ; scale "log" pour les réglages qui varient d'un facteur 100.
const SECTIONS = [
  { title: "Méthode", items: [
    { path: "method", type: "choice", options: { recompenses: "Apprendre seule", imitation: "Imiter un prof" },
      help: {
        recompenses: "Elle essaie au hasard, puis refait ce qui rapporte des récompenses (PPO).",
        imitation: "Elle recopie les gestes du bot expert. Rapide pour démarrer, mais elle ne dépasse guère son professeur.",
      } },
    { path: "opponent", type: "select", label: "Adversaire", options: OPPONENTS,
      help: "En progressif, elle change de niveau dès 75 % de victoires." },
    { path: "randomStart", type: "check", label: "Départs au hasard",
      help: "Une manche sur deux commence n'importe où : elle rencontre plus vite des situations variées." },
  ] },
  { title: "Récompenses", id: "rewards", about: "Ce que vous lui apprenez à aimer ou à éviter. Utilisé quand elle apprend seule.", items: [
    { path: "rewards.hit", label: "Toucher l'adversaire", min: 0, max: 3, step: 0.1,
      help: "Plus haut : plus offensive. Elle accepte de prendre des coups pour en donner." },
    { path: "rewards.hurt", label: "Éviter d'être touchée", min: 0, max: 3, step: 0.1,
      help: "Le réglage défensif. Idéal entre 1 et 1,5. Vers 2,5 et plus, elle fuit et ne gagne presque plus." },
    { path: "rewards.win", label: "Gagner la manche", min: 0, max: 5, step: 0.1,
      help: "Le but final. Il n'arrive qu'en fin de manche : seul, il ne suffit pas à la guider." },
    { path: "rewards.aim", label: "Viser juste", min: 0, max: 3, step: 0.1, help: "Pousse à s'orienter vers l'endroit où sera la cible. Laissez à 1 : à 3, elle vise pour viser et gagne moins." },
    { path: "rewards.approach", label: "S'approcher", min: 0, max: 3, step: 0.1,
      help: "La pousse à chercher l'adversaire. À 0, elle recule souvent et gagne deux fois moins." },
    { path: "rewards.waste", label: "Économiser ses obus", min: 0, max: 2, step: 0.1, help: "Le réglage prédictif. Plus haut : moins de tirs, mais mieux préparés, devant la cible. À monter après l'imitation." },
    { path: "rewards.bonus", label: "Ramasser les bonus", min: 0, max: 2, step: 0.1,
      help: "Peu d'effet : la plupart des manches finissent avant l'arrivée du premier bonus." },
  ] },
  { title: "Apprentissage", items: [
    { path: "rate", label: "Vitesse d'apprentissage", min: 0.00003, max: 0.01, scale: "log",
      help: "Trop haute, elle oublie ce qu'elle sait. Trop basse, elle stagne. 0,001 pour débuter, 0,0003 ensuite." },
    { path: "batch", label: "Taille du batch", values: [16, 32, 64, 128, 256, 512],
      help: "Nombre d'exemples par correction. Grand : stable. Petit : rapide mais agité." },
    { path: "passes", label: "Relectures", min: 1, max: 8, step: 1,
      help: "Combien de fois elle réétudie chaque expérience." },
    { path: "gamma", label: "Vision du futur", min: 0.9, max: 0.995, step: 0.005,
      format: v => `${plain((0.1 / (1 - v)).toFixed(1))} s`, help: "Durée sur laquelle elle anticipe les récompenses (gamma). De 1 à 10 s, les résultats changent peu." },
    { path: "curiosity", label: "Curiosité", min: 0, max: 0.08, step: 0.005,
      help: "Pousse à essayer autre chose. Vers 0, elle est plus précise. À 0,08, elle joue presque au hasard." },
  ] },
  { title: "Simulation", items: [
    { path: "arenas", label: "Arènes en parallèle", values: [4, 9, 16, 25, 36] },
    { path: "speed", type: "choice", options: { max: "Vitesse max", reel: "Temps réel" },
      help: "À la vitesse max, elle joue des centaines de fois plus vite que la réalité : les arènes en montrent des extraits, en accéléré." },
  ] },
  { title: "Réseau de neurones", id: "network", about: "Changer sa structure efface ce qu'elle a appris.", items: [
    { path: "network.layers", type: "choice", label: "Couches de convolution", options: { 0: "0", 1: "1", 2: "2", 3: "3" },
      help: "Elles repèrent des formes sur la carte : couloirs, murs, obus." },
    { path: "network.filters", type: "choice", label: "Filtres", options: { 4: "4", 8: "8", 16: "16", 32: "32" },
      help: "Nombre de formes différentes qu'elle peut reconnaître." },
    { path: "network.kernel", type: "choice", label: "Taille du noyau", options: { 3: "3 × 3", 5: "5 × 5" } },
    { path: "network.neurons", type: "choice", label: "Neurones par couche dense", options: { 32: "32", 64: "64", 128: "128", 256: "256" },
      help: "Plus gros, il apprend des choses plus fines, mais plus lentement." },
  ] },
];

const read = (object, path) => path.split(".").reduce((o, key) => o[key], object);
function write(object, path, value) {
  const keys = path.split("."), last = keys.pop();
  keys.reduce((o, key) => o[key], object)[last] = value;
}

let settings = structuredClone(DEFAULTS);
let brain = null;           // dernière sauvegarde
let history = [];           // points des courbes
let marks = [];             // changements d'adversaire
let running = false, ready = false;
let netInfo = { size: 0, config: DEFAULTS.network };
let stats = null;

function loadSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(BRAIN_KEY));
    if (!saved || saved.version !== 1) return;
    brain = saved;
    history = saved.history || [];
    marks = saved.marks || [];
    if (saved.rules) autoRules = saved.rules;
    // Les réglages manquants gardent leur valeur par défaut.
    const old = saved.settings || {};
    settings = { ...settings, ...old,
      rewards: { ...settings.rewards, ...old.rewards }, network: { ...saved.config } };
    delete settings.network.senses; // choisi par le mode automatique, pas par ces réglages
  } catch { /* sauvegarde illisible : on repart de zéro */ }
}

function buildSettings() {
  buildAuto();
  buildStyles();
  for (const section of SECTIONS) {
    const box = document.createElement("section");
    if (section.id) box.id = `section-${section.id}`;
    box.innerHTML = `<h2>${section.title}</h2>${section.about ? `<p class="about">${section.about}</p>` : ""}`;
    section.items.forEach(item => box.append(buildControl(item)));
    if (section.id === "network") {
      const button = document.createElement("button");
      button.type = "button";
      button.id = "rebuild";
      button.addEventListener("click", restart);
      box.append(button);
    }
    $("settings").append(box);
  }
  refreshSettings();
}

function buildControl(item) {
  const row = document.createElement("div"), id = `set-${item.path.replace(".", "-")}`;
  row.className = "row";
  const value = read(settings, item.path);
  const help = document.createElement("small");
  const describe = v => { 
    const text = typeof item.help === "object" ? item.help[v] : item.help || "";
    help.textContent = text.replace(/ ([:;?!])/g, "\u00a0$1"); // pas de « : » en début de ligne
   };
  const change = v => { write(settings, item.path, v); describe(v); settingsChanged(); };
  describe(value);

  if (item.type === "choice") {
    const numeric = typeof value === "number";
    row.innerHTML = item.label ? `<div class="label">${item.label}</div>` : "";
    const group = document.createElement("div");
    group.className = "choice";
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", item.label || "Choix");
    // Les clés numériques d'un objet sont déjà dans l'ordre croissant.
    for (const [key, text] of Object.entries(item.options)) {
      const label = document.createElement("label");
      label.innerHTML = `<input type="radio" name="${id}" value="${key}"><span>${text}</span>`;
      label.firstChild.checked = String(value) === key;
      label.firstChild.addEventListener("change", () => change(numeric ? Number(key) : key));
      group.append(label);
    }
    row.append(group, help);
  } else if (item.type === "select") {
    row.innerHTML = `<label for="${id}">${item.label}</label><select id="${id}">${
      Object.entries(item.options).map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select>`;
    const select = row.querySelector("select");
    select.value = value;
    select.addEventListener("change", () => change(select.value));
    row.append(help);
  } else if (item.type === "check") {
    row.classList.add("check");
    row.innerHTML = `<label><input type="checkbox" id="${id}">${item.label}</label>`;
    const box = row.querySelector("input");
    box.checked = value;
    box.addEventListener("change", () => change(box.checked));
    row.append(help);
  } else {
    row.innerHTML = `<label for="${id}">${item.label}<output for="${id}"></output></label><input type="range" id="${id}">`;
    const input = row.querySelector("input"), output = row.querySelector("output");
    const format = item.format || (v => item.scale === "log" ? plain(Number(v.toPrecision(2))) : plain(v));
    let toValue = Number, toSlider = v => v;
    if (item.values) {
      Object.assign(input, { min: 0, max: item.values.length - 1, step: 1 });
      toValue = s => item.values[s];
      toSlider = v => Math.max(0, item.values.indexOf(v));
    } else if (item.scale === "log") {
      Object.assign(input, { min: Math.log10(item.min), max: Math.log10(item.max), step: 0.01 });
      toValue = s => Number((10 ** s).toPrecision(3));
      toSlider = Math.log10;
    } else {
      Object.assign(input, { min: item.min, max: item.max, step: item.step });
    }
    input.value = toSlider(value);
    output.textContent = format(value);
    input.addEventListener("input", () => {
      const v = toValue(input.value);
      output.textContent = format(v);
      change(v);
    });
    row.append(help);
  }
  return row;
}

// Les réglages s'appliquent en direct ; seule la structure du réseau attend le bouton.
function settingsChanged() {
  worker.postMessage({ type: "settings", settings: { ...settings, network: netInfo.config } });
  refreshSettings();
}

function refreshSettings() {
  refreshStyles();
  $("section-rewards").classList.toggle("off", settings.method === "imitation");
  const changed = Object.keys(settings.network).some(k => settings.network[k] !== netInfo.config[k]);
  $("rebuild").textContent = changed ? "Appliquer et repartir de zéro" : "Repartir de zéro";
  $("rebuild").classList.toggle("ready", changed);
}

function restart() {
  const learned = stats || brain;
  if (learned && !confirm("Effacer tout ce que l'IA a appris et repartir de zéro ?")) return;
  forget();
  pilot = null;
  showAuto();
  worker.postMessage({ type: "reset", settings });
  showStats();
}

function forget() {
  localStorage.removeItem(BRAIN_KEY);
  brain = null;
  stats = null;
  history = [];
  marks = [];
  frames.length = 0;
  $("play").disabled = true;
}

// ---------- Dialogue avec l'entraîneur ----------
const worker = new Worker("trainer.js");
worker.onerror = e => say(`L'entraînement s'est arrêté : ${e.message}`);
worker.onmessage = ({ data: message }) => {
  switch (message.type) {
    case "ready":
      ready = true;
      netInfo = { size: message.size, config: message.config };
      refreshSettings();
      break;
    case "frame":
      receiveFrame(message);
      break;
    case "stats":
      stats = message;
      if (pilot && message.auto) { pilot = message.auto; showAuto(); }
      remember(message);
      showStats();
      break;
    case "auto":
      if (pilot) { pilot = message.auto; showAuto(); }
      break;
    case "finished":
      setRunning(false);
      say(`Entraînement terminé : ${percent(pilot.final.expert)} de victoires contre l'expert. Affrontez-la, ou cliquez sur « Entraîner » pour continuer.`, 1e9);
      break;
    case "promotion":
      say(`Niveau supérieur : elle affronte maintenant ${opponentLabel(message.opponent)}.`, 8000);
      break;
    case "failure":
      setRunning(false);
      say(`L'entraînement s'est arrêté : ${message.text}. Cliquez sur « Entraîner » pour reprendre.`, 60000);
      break;
    case "brain":
      store(message);
      break;
  }
};

const LABELS = {
  immobile: "la cible immobile", facile: "le bot facile", moyen: "le bot moyen",
  difficile: "le bot difficile", expert: "le bot expert", copie: "sa copie", melange: "des adversaires variés",
};
const opponentLabel = name => LABELS[name] || name;

function setRunning(on) {
  running = on;
  if (on) quietUntil = 0; // le dernier message n'est plus d'actualité
  $("run").textContent = on ? "Pause" : "Entraîner";
  $("hint").hidden = on || frames.length > 0 || !!shown;
  worker.postMessage({ type: "run", on });
  if (!on) save("pause");
}

// ---------- Sauvegarde (dans ce navigateur) ----------
let afterSave = null;
function save(reason) { if (stats) worker.postMessage({ type: "save", reason }); }

function store({ brain: fresh }) {
  brain = { ...fresh, history, marks, settings: { ...settings, network: fresh.config } };
  try {
    localStorage.setItem(BRAIN_KEY, JSON.stringify(brain));
    $("play").disabled = false;
  } catch {
    say("Sauvegarde impossible : l'espace de stockage du navigateur est plein ou bloqué.");
  }
  if (afterSave) { afterSave(); afterSave = null; }
}
setInterval(() => { if (running) save("auto"); }, 15000);

function challenge() {
  const go = () => {
    if (brain && brain.rules === "realiste") location.href = "realiste.html?adversaire=mon-ia";
    else location.href = "index.html?adversaire=mon-ia";
  };
  setRunning(false);
  if (stats) afterSave = go; // attend la sauvegarde demandée par la pause
  else go();
}

// ---------- Arènes en direct ----------
// L'entraîneur envoie les images par rafales (il joue, puis il apprend) :
// on les rejoue à un rythme régulier, au plus 4 fois la vitesse réelle, et on
// demande un nouvel extrait quand il n'en reste plus beaucoup.
const PLAYBACK = 40, REFILL = 40;
let asked = false;
const frames = [];
let shown = null, position = 0, arrivals = 10, lastArrival = 0, following = false, focus = 0;
const flashes = new Map(), seenSerial = new Map();

function receiveFrame(frame) {
  const now = performance.now();
  if (lastArrival) {
    const gap = clamp((now - lastArrival) / 1000, 0.001, 2);
    arrivals += (1 / gap - arrivals) * Math.min(0.3, gap * 0.35); // moyenne sur quelques secondes
  }
  lastArrival = now;
  asked = false;
  frames.push(frame);
  if (frames.length > 400) frames.splice(0, frames.length - 60); // onglet resté caché
  $("hint").hidden = true;
}

function advanceFrames(seconds) {
  if (frames.length < REFILL && !asked) { asked = true; worker.postMessage({ type: "film" }); }
  if (frames.length < 2) return;
  const rate = Math.min(PLAYBACK, arrivals * clamp(frames.length / 24, 0.3, 2.5));
  position += Math.min(seconds * rate, frames.length - 1);
  while (position >= 1 && frames.length > 1) {
    position--;
    frames.shift();
    noteResults(frames[0]);
  }
  position = Math.min(position, 1);
  shown = frames[0];
}

function noteResults(frame) {
  frame.arenas.forEach((arena, i) => {
    if (arena.result) flashes.set(i, { result: arena.result, until: performance.now() + 700 });
  });
}

// Mélange deux images successives d'une même manche.
function blend(index) {
  const from = shown.arenas[index], next = frames[1] && frames[1].arenas[index];
  if (!from || !next || next.serial !== from.serial) return from;
  const mix = (a, b) => a + (b - a) * position;
  return {
    ...from,
    tanks: from.tanks.map((t, i) => {
      const n = next.tanks[i];
      return { ...t, x: mix(t.x, n.x), y: mix(t.y, n.y),
        angle: t.angle + angleDiff(n.angle, t.angle) * position, turret: mix(t.turret, n.turret) };
    }),
    shells: from.shells.map(s => {
      const n = next.shells.find(o => o.id === s.id);
      return n ? { ...s, x: mix(s.x, n.x), y: mix(s.y, n.y) }
        : { ...s, x: s.x + s.vx * position * 0.05, y: s.y + s.vy * position * 0.05 };
    }),
  };
}

const CAPTION = 17, GAP = 8;
const FRAME_W = W, FRAME_H = H; // cadre d'une arène ; un plus grand terrain y est réduit
function arenaLayout(count, w, h) {
  let best = null;
  for (let cols = 1; cols <= count; cols++) { // la disposition qui donne les plus grandes arènes
    const rows = Math.ceil(count / cols);
    const k = Math.min((w - GAP * (cols - 1)) / cols / FRAME_W, ((h - GAP * (rows - 1)) / rows - CAPTION) / FRAME_H);
    if (!best || k > best.k) best = { cols, rows, k };
  }
  const cellW = best.k * FRAME_W + GAP, cellH = best.k * FRAME_H + CAPTION + GAP;
  const left = (w - (cellW * best.cols - GAP)) / 2;
  return { ...best, at: i => ({ x: left + (i % best.cols) * cellW, y: Math.floor(i / best.cols) * cellH }) };
}

function drawArenas() {
  const { g, w, h } = fitCanvas($("arenas"));
  if (!shown) return;
  const layout = arenaLayout(shown.arenas.length, w, h), k = layout.k, now = performance.now();
  shown.arenas.forEach((_, i) => {
    const arena = blend(i), { x, y } = layout.at(i);
    setSize(arena.cols, arena.grid.length / arena.cols);
    const fit = k * Math.min(FRAME_W / W, FRAME_H / H);
    g.font = '12px "Segoe UI", system-ui, sans-serif';
    g.textBaseline = "middle";
    g.textAlign = "left";
    g.fillStyle = "#b3b19c";
    g.fillText(arena.taught ? "Le prof montre" : `Arène ${i + 1}`, x, y + CAPTION / 2);
    g.textAlign = "right";
    g.fillText(`${arena.wins} – ${arena.losses}`, x + FRAME_W * k, y + CAPTION / 2);

    g.save();
    g.translate(x, y + CAPTION);
    g.beginPath();
    g.rect(0, 0, FRAME_W * k, FRAME_H * k);
    g.clip();
    g.translate((FRAME_W * k - W * fit) / 2, (FRAME_H * k - H * fit) / 2);
    g.scale(fit, fit);
    paintArena(g, arena);
    g.restore();

    const flash = flashes.get(i);
    if (flash && flash.until > now) {
      const color = { win: "#4f9a4a", loss: "#c2452d", draw: "#8d8a75" }[flash.result];
      g.strokeStyle = color;
      g.lineWidth = 4;
      g.strokeRect(x + 2, y + CAPTION + 2, FRAME_W * k - 4, FRAME_H * k - 4);
      const text = { win: "Gagné", loss: "Perdu", draw: "Nul" }[flash.result];
      g.font = '600 14px "Segoe UI", system-ui, sans-serif';
      g.textAlign = "center";
      const tw = g.measureText(text).width + 18, cx = x + FRAME_W * k / 2, cy = y + CAPTION + FRAME_H * k / 2;
      g.fillStyle = color;
      g.fillRect(cx - tw / 2, cy - 13, tw, 26);
      g.fillStyle = "#fff";
      g.fillText(text, cx, cy + 1);
    } else if (i === focus) {
      g.strokeStyle = "#e0a526";
      g.lineWidth = 2;
      g.strokeRect(x + 1, y + CAPTION + 1, FRAME_W * k - 2, FRAME_H * k - 2);
    }
  });
}

// ---------- Suivre une arène en 3D ----------
// On présente l'arène suivie comme si c'était une partie en cours : la vue 3D
// et l'affichage tête haute du jeu fonctionnent alors tels quels.
const staged = { hp: [], serial: -1 };
function drawFollowed(seconds) {
  const arena = blend(focus);
  if (!arena) return;
  setSize(arena.cols, arena.grid.length / arena.cols);
  const particles = game.particles;
  Object.assign(game, {
    state: "play", paused: true, bots: [null, true], shake: 0,
    grid: Array.from({ length: ROWS }, (_, y) => [...arena.grid.slice(y * COLS, (y + 1) * COLS)]),
    tanks: arena.tanks, shells: arena.shells.slice(0, SHELL.maxAlive * 2),
    bonuses: arena.bonuses, particles, timer: ROUND_PAUSE - 1.2,
  });
  arena.tanks.forEach((t, i) => { // éclats quand un tank perd un point de vie
    if (staged.serial === arena.serial && t.hp < staged.hp[i]) {
      const c = COLORS[i];
      burst(t.x, t.y, [c.body, c.light, "#e0a526"], t.hp > 0 ? 18 : 60, t.hp > 0 ? 160 : 240);
    }
    staged.hp[i] = t.hp;
  });
  staged.serial = arena.serial;
  updateParticles(Math.min(0.05, seconds));
  draw();
}

function follow(on) {
  following = on;
  $("follow").hidden = !on;
  $("arenas").style.visibility = on ? "hidden" : "";
}

$("arenas").addEventListener("click", e => {
  if (!shown) return;
  const canvas = $("arenas"), box = canvas.getBoundingClientRect();
  const layout = arenaLayout(shown.arenas.length, box.width, box.height);
  const px = e.clientX - box.left, py = e.clientY - box.top;
  const hit = shown.arenas.findIndex((_, i) => {
    const { x, y } = layout.at(i);
    return px >= x && px <= x + FRAME_W * layout.k && py >= y && py <= y + CAPTION + FRAME_H * layout.k;
  });
  if (hit < 0) return;
  focus = hit;
  frames.splice(2); // la suite décrivait l'arène précédente
  worker.postMessage({ type: "focus", arena: hit });
  if (window.view3d) follow(true);
});

// ---------- Ce que voit l'IA ----------
function showMind() {
  const d = shown && shown.details;
  $("mind-arena").textContent = d ? `(arène ${d.arena + 1})` : "";
  drawMind($("mind"), d);
}

// ---------- Courbes ----------
function remember(s) {
  const last = marks[marks.length - 1];
  if (!last || last.opponent !== s.opponent) marks.push({ at: s.decisions, opponent: s.opponent });
  if (s.measured < 5) return; // trop peu de manches pour un pourcentage
  history.push({ at: s.decisions, win: s.winRate, reward: Number(s.reward.toFixed(3)), opponent: s.opponent, method: s.method });
  if (history.length > 600) history = history.filter((_, i) => i % 2); // on éclaircit
}

const gameTime = decisions => {
  const minutes = decisions * DECISION * STEP / 60;
  return minutes < 60 ? `${Math.round(minutes)} min` : `${Math.floor(minutes / 60)} h ${String(Math.round(minutes % 60)).padStart(2, "0")}`;
};

const chartBox = { left: 40, right: 44, top: 8, bottom: 18 };
let hovered = null; // { chart, index }

function drawChart(id, key, format, range) {
  const { g, w, h } = fitCanvas($(id));
  g.font = '12px "Segoe UI", system-ui, sans-serif';
  if (history.length < 2) {
    g.fillStyle = "#6a6b5c";
    g.textAlign = "center";
    g.fillText("La courbe apparaît après quelques manches.", w / 2, h / 2);
    return;
  }
  const { left, right, top, bottom } = chartBox;
  let [lo, hi] = range || history.reduce(([a, b], p) => [Math.min(a, p[key]), Math.max(b, p[key])], [0, 1]);
  let ticks = [0, 0.5, 1];
  if (!range) {
    const step = [1, 2, 5, 10, 20, 50, 100].find(s => (hi - lo) / s <= 4) || 200;
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;
    ticks = [];
    for (let v = lo; v <= hi; v += step) ticks.push(v);
  }
  const first = history[0].at, span = history[history.length - 1].at - first || 1;
  const X = at => left + (at - first) / span * (w - left - right);
  const Y = v => top + (1 - (v - lo) / (hi - lo)) * (h - top - bottom);

  g.lineWidth = 1;
  g.textBaseline = "middle";
  g.textAlign = "right";
  for (const v of ticks) {
    g.strokeStyle = "#d9cfb1";
    g.beginPath();
    g.moveTo(left, Math.round(Y(v)) + 0.5);
    g.lineTo(w - right, Math.round(Y(v)) + 0.5);
    g.stroke();
    g.fillStyle = "#6a6b5c";
    g.fillText(format(v), left - 6, Y(v));
  }
  g.textBaseline = "alphabetic";
  g.textAlign = "left";
  g.fillText(gameTime(first), left, h - 3);
  g.textAlign = "right";
  g.fillText(`${gameTime(first + span)} de jeu`, w - right, h - 3);

  // Changements d'adversaire : trait vertical discret (détail au survol)
  g.strokeStyle = "#a39c82";
  g.setLineDash([3, 3]);
  for (const m of marks) {
    if (m.at <= first) continue;
    g.beginPath();
    g.moveTo(X(m.at), top);
    g.lineTo(X(m.at), h - bottom);
    g.stroke();
  }
  g.setLineDash([]);

  g.strokeStyle = "#1f7a78";
  g.lineWidth = 2;
  g.lineJoin = g.lineCap = "round";
  g.beginPath();
  history.forEach((p, i) => g[i ? "lineTo" : "moveTo"](X(p.at), Y(p[key])));
  g.stroke();

  const dotAt = p => {
    g.fillStyle = "#f1ead6";
    g.beginPath();
    g.arc(X(p.at), Y(p[key]), 6, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#1f7a78";
    g.beginPath();
    g.arc(X(p.at), Y(p[key]), 4, 0, Math.PI * 2);
    g.fill();
  };
  const end = history[history.length - 1];
  dotAt(end);
  g.fillStyle = "#23261f";
  g.textAlign = "left";
  g.textBaseline = "middle";
  g.font = '600 13px "Segoe UI", system-ui, sans-serif';
  g.fillText(format(end[key]), X(end.at) + 9, Y(end[key]));
  if (hovered && history[hovered.index]) {
    const p = history[hovered.index];
    g.strokeStyle = "#6a6b5c";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(X(p.at), top);
    g.lineTo(X(p.at), h - bottom);
    g.stroke();
    dotAt(p);
  }
}

const oneDecimal = v => plain(Number(v.toFixed(1)));
for (const id of ["chart-win", "chart-reward"]) {
  $(id).addEventListener("mousemove", e => {
    if (history.length < 2) return;
    const box = $(id).getBoundingClientRect(), { left, right } = chartBox;
    const first = history[0].at, span = history[history.length - 1].at - first;
    const at = first + clamp((e.clientX - box.left - left) / (box.width - left - right), 0, 1) * span;
    let index = 0;
    history.forEach((p, i) => { if (Math.abs(p.at - at) < Math.abs(history[index].at - at)) index = i; });
    hovered = { index };
    const p = history[index], tip = $("tooltip");
    tip.textContent = `${gameTime(p.at)} de jeu, contre ${opponentLabel(p.opponent)}\n` +
      `Victoires : ${percent(p.win)}\nRécompense : ${oneDecimal(p.reward)}\n` +
      (p.method === "imitation" ? "Elle imitait le prof" : "Elle apprenait seule");
    tip.hidden = false;
    tip.style.left = `${Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8)}px`;
    tip.style.top = `${e.clientY - tip.offsetHeight - 10}px`;
  });
  $(id).addEventListener("mouseleave", () => { hovered = null; $("tooltip").hidden = true; });
}

// ---------- Chiffres et conseils ----------
function showStats() {
  const s = stats || (brain && { ...brain.progress, ...brain });
  $("stat-opponent").textContent = s ? opponentTitle(s.opponent) : "–";
  $("stat-win").textContent = s && s.measured >= 5 ? percent(s.winRate) : "–";
  $("stat-rounds").textContent = s ? s.rounds.toLocaleString("fr-FR") : "0";
  $("stat-time").textContent = gameTime(s ? s.decisions : 0);
  if (stats && performance.now() > quietUntil) $("coach").textContent = advice(stats);
}

let quietUntil = 0;
function say(text, duration = 0) {
  $("coach").textContent = text;
  quietUntil = performance.now() + duration;
}

// Conseil selon l'état de l'apprentissage
function advice(s) {
  if (pilot) {
    if (pilot.examining) return "Examen : elle joue des manches qui ne servent qu'à la mesurer.";
    return { imitation: "Mode automatique : elle observe le bot expert et copie ses gestes.",
      expert: "Mode automatique : elle affronte l'expert et retient ce qui rapporte." }[pilot.stage] ||
      "Mode automatique : elle se perfectionne contre l'expert, ses copies et d'autres bots.";
  }
  const steady = s.measured >= 60, imitating = s.method === "imitation";
  if (!steady) return imitating ? "Elle observe le professeur et copie ses gestes." : "Elle essaie des actions au hasard et retient ce qui rapporte.";
  if (imitating && s.decisions > 300000) return "Conseil : elle connaît les gestes de base. Choisissez maintenant un style de jeu : elle apprendra seule.";
  if (!imitating && s.entropy < 0.3 && s.winRate < 0.4) return "Conseil : elle répète toujours la même chose. Augmentez un peu la curiosité.";
  if (!imitating && s.winRate < 0.08 && s.decisions > 40000) return "Conseil : elle est bloquée. Laissez-la imiter le prof une minute, ou choisissez un adversaire plus simple.";
  if (settings.opponent !== "progressif" && settings.opponent !== "expert" && settings.opponent !== "copie" && s.winRate > 0.8) {
    return "Conseil : cet adversaire est devenu trop facile. Passez au niveau suivant.";
  }
  if (!imitating && s.opponent === "expert" && settings.rewards.aim > 0.3) return "Conseil : elle vise bien maintenant. Baissez « Viser juste » et la curiosité pour qu'elle joue plus finement.";
  return `Elle s'entraîne contre ${opponentLabel(s.opponent)}.`;
}

// ---------- Démarrage ----------
$("open-guide").addEventListener("click", () => $("guide").showModal());
$("guide").addEventListener("click", e => { if (e.target === $("guide")) $("guide").close(); }); // clic à côté
$("run").addEventListener("click", () => setRunning(!running));
$("play").addEventListener("click", challenge);
$("back").addEventListener("click", () => follow(false));
$("change-view").addEventListener("click", () => setThirdPerson(!thirdPerson));
addEventListener("keydown", e => { if (following && !e.repeat && e.key.toLowerCase() === "v") setThirdPerson(!thirdPerson); });
// Sur téléphone, les onglets montrent une partie de la page à la fois (voir train.css).
document.querySelectorAll("[data-show]").forEach(button => button.addEventListener("click", () => {
  document.body.dataset.tab = button.dataset.show;
  document.querySelectorAll("[data-show]").forEach(b => b.setAttribute("aria-pressed", b === button));
}));
addEventListener("keydown", e => { if (e.key === "Escape" && !$("guide").open) follow(false); });

let previous = performance.now(), chartsDue = 0;
function frame(now) {
  requestAnimationFrame(frame);
  // 30 images par seconde suffisent ici : le reste va à l'entraînement.
  if (now - previous < (following ? 15 : 30)) return;
  const seconds = Math.min(0.25, Math.max(0, (now - previous) / 1000));
  previous = now;
  advanceFrames(seconds);
  if (following && shown) drawFollowed(seconds);
  else if ($("arenas").clientWidth) drawArenas();
  if (now > chartsDue && $("mind").clientWidth) { // pas masqués par un onglet (téléphone)
    chartsDue = now + 200;
    showMind();
    drawChart("chart-win", "win", percent, [0, 1]);
    drawChart("chart-reward", "reward", oneDecimal);
  }
}

loadSaved();
if (brain) {
  netInfo.config = brain.config;
  $("play").disabled = false;
  $("hint").textContent = "Votre IA est prête à reprendre. Cliquez sur « Entraîner ».";
}
worker.postMessage({ type: "start", settings, brain });
buildSettings();
if (brain && brain.auto) launchAuto(brain.auto); // reprend le mode automatique où il en était
showStats();
requestAnimationFrame(frame);
