"use strict";

// Réglages d'affichage, communs au jeu et à l'entraînement. Les vues 3D lisent `graphics`
// et se remettent à jour quand graphics.version change.
const REALISTIC = document.body.classList.contains("realiste"); // page du dossier version-realiste
const PREFS_KEY = REALISTIC ? "tank-reglages-realiste" : "tank-reglages";

// scale : finesse de l'image en %, shadows : 0 à 3, effects : 0 à 2
const PRESETS = [
  { name: "minimale", scale: 60, shadows: 0, effects: 0 },
  { name: "basse", scale: 80, shadows: 1, effects: 0 },
  { name: "moyenne", scale: 90, shadows: 1, effects: 1 },
  { name: "haute", scale: 100, shadows: 2, effects: 2 },
  { name: "ultra", scale: 150, shadows: 3, effects: 2 },
];
const SHADOW_SIZE = [0, 1024, 2048, 4096];

// quality : "auto", numéro dans PRESETS, ou "perso" (détails dans custom)
const prefs = { quality: "auto", custom: null, heavy: REALISTIC, fps: false, volume: 100, lift: "", field: REALISTIC ? "tous" : "classique" };
try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREFS_KEY))); } catch { /* illisible */ }
const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));

// Hausse du canon : au doigt, elle se règle toute seule tant qu'on n'a pas choisi.
const liftIsAuto = () => prefs.lift ? prefs.lift === "auto" : isTouch();

const graphics = { scale: 100, shadows: 2, effects: 2, version: 0 };
const auto = { level: guessLevel(), factor: 1, time: 0, frames: 0, before: 0, useless: 0, settle: true, smooth: 0, climbs: 0 };
let shownFps = 0;

// Premier choix d'après le matériel ; la vitesse mesurée corrige ensuite.
function guessLevel() {
  const cores = navigator.hardwareConcurrency || 4, memory = navigator.deviceMemory || 4;
  const phone = matchMedia("(pointer: coarse)").matches;
  const level = phone ? (cores <= 4 || memory <= 3 ? 0 : 1) : cores <= 4 ? 2 : 3;
  return REALISTIC ? level : Math.min(3, level + 1); // l'affichage d'origine est bien plus léger
}

function applyGraphics() {
  const chosen = prefs.quality === "auto" ? PRESETS[auto.level]
    : prefs.quality === "perso" && prefs.custom ? prefs.custom : PRESETS[prefs.quality] || PRESETS[2];
  const factor = prefs.quality === "auto" ? auto.factor : 1;
  Object.assign(graphics, { scale: chosen.scale * factor, shadows: chosen.shadows, effects: chosen.effects });
  graphics.version++;
}

// Appelé à chaque image : mesure la vitesse et, en mode automatique, allège si ça peine.
let lastFrame = 0;
function watchFrame() {
  const now = performance.now(), seconds = (now - lastFrame) / 1000;
  lastFrame = now;
  if (seconds > 0.25 || document.hidden) return; // onglet caché, chargement
  auto.time += seconds;
  if (++auto.frames < 50 && auto.time < 1) return;
  const mean = auto.time / auto.frames;
  shownFps = Math.round(1 / mean);
  auto.time = auto.frames = 0;
  if (prefs.quality !== "auto") return;
  if (auto.settle) { auto.settle = false; return; } // juste après un changement, l'image saccade
  if (mean < 1 / 42) {
    auto.before = 0;
    // Bien fluide depuis un moment : on retente un cran plus beau, deux fois au plus.
    auto.smooth = mean < 1 / 55 ? auto.smooth + 1 : 0;
    if (auto.smooth >= 5 && auto.climbs < 2 && (auto.factor < 1 || auto.level < guessLevel())) {
      auto.climbs++;
      auto.smooth = 0;
      if (auto.factor < 1) auto.factor = 1;
      else auto.level++;
      auto.settle = true;
      applyGraphics();
      showPrefs();
    }
    return;
  }
  auto.smooth = 0;
  // Alléger n'accélère rien (téléphone bridé à 30 images/s, par exemple) : on n'insiste pas.
  if (auto.before && mean > auto.before * 0.95) auto.useless++;
  else auto.useless = 0;
  if (auto.useless >= 3) return;
  auto.before = mean;
  lighten(mean * 42);
}

// slow : combien de fois trop lent. Très lent, on descend tout de suite d'un cran.
function lighten(slow) {
  if (slow > 1.7 && auto.level > 0) { auto.level--; auto.factor = 1; }
  else if (auto.factor > 0.65) auto.factor *= 0.85;
  else if (auto.level > 0) { auto.level--; auto.factor = 1; }
  else return;
  auto.settle = true;
  applyGraphics();
  showPrefs();
}

// Mémoire graphique saturée : le navigateur coupe la 3D puis la relance, en plus léger.
document.getElementById("view").addEventListener("webglcontextlost", () => {
  prefs.quality = "auto";
  auto.level = 0;
  auto.factor = 1;
  applyGraphics();
  showPrefs();
});

// ---------- Fenêtre « Réglages » (page du jeu seulement) ----------
const prefsBox = document.getElementById("reglages");
const field = id => document.getElementById(id);

function showPrefs() {
  if (!prefsBox) return;
  field("quality").value = String(prefs.quality);
  field("q-scale").value = Math.round(graphics.scale);
  field("q-scale-out").textContent = `${Math.round(graphics.scale)} %`;
  field("q-shadows").value = graphics.shadows;
  field("q-effects").value = graphics.effects;
  field("show-fps").checked = prefs.fps;
  field("volume").value = prefs.volume;
  field("drive-mode").value = prefs.heavy ? "realiste" : "arcade";
  field("lift-mode").value = liftIsAuto() ? "auto" : "main";
  field("quality-now").textContent = prefs.quality === "auto"
    ? `Choisie pour cet appareil : ${PRESETS[auto.level].name}. Elle baisse toute seule si le jeu ralentit.`
    : "Si le jeu ralentit, baissez d'abord la finesse, puis les ombres.";
}

if (prefsBox) {
  field("quality").addEventListener("change", e => {
    const value = e.target.value;
    if (value === "perso") prefs.custom = { scale: Math.round(graphics.scale), shadows: graphics.shadows, effects: graphics.effects };
    if (value === "auto") Object.assign(auto, { level: guessLevel(), factor: 1, before: 0, useless: 0, settle: true, smooth: 0, climbs: 0 });
    prefs.quality = value === "auto" || value === "perso" ? value : Number(value);
    changed();
  });
  for (const [id, key] of [["q-scale", "scale"], ["q-shadows", "shadows"], ["q-effects", "effects"]]) {
    field(id).addEventListener("input", e => { // toucher un détail passe en « personnalisée »
      prefs.custom = { scale: Math.round(graphics.scale), shadows: graphics.shadows, effects: graphics.effects, [key]: Number(e.target.value) };
      prefs.quality = "perso";
      changed();
    });
  }
  field("show-fps").addEventListener("change", e => { prefs.fps = e.target.checked; changed(); });
  field("volume").addEventListener("input", e => { prefs.volume = Number(e.target.value); savePrefs(); });
  field("lift-mode").addEventListener("change", e => { prefs.lift = e.target.value; savePrefs(); });
  field("open-settings").addEventListener("click", () => { showPrefs(); prefsBox.showModal(); });
  field("close-settings").addEventListener("click", () => prefsBox.close());
}
function changed() {
  savePrefs();
  applyGraphics();
  showPrefs();
}

applyGraphics();
