"use strict";

const MOUSE_SPEED = 0.0022; // radians par pixel, multiplié par le réglage du menu

// event.code désigne la position physique de la touche :
// KeyW/KeyA correspondent à Z/Q sur un clavier AZERTY.
const KEYS = [
  { up: ["KeyW"], down: ["KeyS"], left: ["KeyA"], right: ["KeyD"],
    aimLeft: ["KeyQ"], aimRight: ["KeyE"], fire: ["Mouse0", "Space"] },
  { up: ["ArrowUp"], down: ["ArrowDown"], left: ["ArrowLeft"], right: ["ArrowRight"],
    aimLeft: ["KeyK"], aimRight: ["KeyL"], fire: ["Enter", "Numpad0"] },
];
const GAME_KEYS = new Set(KEYS.flatMap(k => Object.values(k).flat()));

// ---------- État ----------
const $ = id => document.getElementById(id);
const tracks = document.createElement("canvas"); // traces de chenilles
const tracksCtx = tracks.getContext("2d");
const calmMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const keys = new Set();
const touchInput = { turn: 0, drive: 0, fire: false }; // rempli par touch.js
function releaseKeys() {
  keys.clear();
  setGlancing(false);
  if (isTouch()) releaseTouch();
}

function startMatch() {
  game.bots = [null, online ? online.pilot : makeOpponent()];
  setHeavy(prefs.heavy);
  game.scores = [0, 0];
  game.round = 0;
  game.maps = FIELDS[$("field").value].maps;
  startRound();
}

// Touches du joueur, sous la même forme que les décisions d'un bot.
function readKeys(id) {
  // Seul contre le bot, on peut utiliser l'un ou l'autre jeu de touches.
  const sets = game.bots[1 - id] ? KEYS : [KEYS[id]];
  const pressed = action => sets.some(set => set[action].some(code => keys.has(code)));
  const touch = id === 0 ? touchInput : { turn: 0, drive: 0, fire: false };
  return {
    turn: clamp(pressed("right") - pressed("left") + touch.turn, -1, 1),
    drive: clamp(pressed("up") - pressed("down") + touch.drive, -1, 1),
    aim: pressed("aimRight") - pressed("aimLeft"),
    fire: pressed("fire") || touch.fire,
  };
}

function endMatch() {
  const winner = game.scores[0] > game.scores[1] ? 0 : 1;
  game.state = "gameover";
  showOverlay({
    title: `${playerName(winner)} gagne !`,
    message: `Score final : ${game.scores[0]} à ${game.scores[1]}.`,
    button: "Rejouer",
    winner,
  });
}

// ---------- Effets ----------
function clearTracks() {
  const scale = Math.min(1, 960 / W); // grand terrain : calque moins fin, pour rester léger
  tracks.width = Math.round(W * scale); // changer la taille efface aussi le calque
  tracks.height = Math.round(H * scale);
  tracksCtx.scale(scale, scale);
  game.tracksChanged = true;
}

function stampTracks(t) {
  tracksCtx.save();
  tracksCtx.translate(t.x, t.y);
  tracksCtx.rotate(t.angle);
  tracksCtx.fillStyle = "rgb(80 62 30 / 0.22)";
  tracksCtx.fillRect(-14, -16, 3, 8);
  tracksCtx.fillRect(-14, 8, 3, 8);
  tracksCtx.restore();
  game.tracksChanged = true;
}

let audio = null, muted = false;
const SOUNDS = { // type d'onde, fréquence de départ, d'arrivée, durée, volume
  fire: ["square", 260, 70, 0.12, 0.10],
  bounce: ["triangle", 900, 500, 0.07, 0.12],
  brick: ["sawtooth", 160, 50, 0.15, 0.12],
  ground: ["triangle", 120, 40, 0.12, 0.12],
  hit: ["sawtooth", 220, 60, 0.22, 0.16],
  explode: ["sawtooth", 130, 25, 0.7, 0.25],
  bonus: ["sine", 440, 990, 0.18, 0.15],
};
function sound(name) {
  if (online) online.note(["sound", name]);
  if (muted || !audio) return;
  if (window.playRealSound) { window.playRealSound(name); return; } // version réaliste
  const [type, from, to, time, volume] = SOUNDS[name];
  const now = audio.currentTime;
  const osc = audio.createOscillator(), gain = audio.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, now);
  osc.frequency.exponentialRampToValueAtTime(to, now + time);
  gain.gain.setValueAtTime(Math.max(0.0001, volume * prefs.volume / 100), now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + time);
  osc.connect(gain).connect(audio.destination);
  osc.start(now);
  osc.stop(now + time);
}

// ---------- Interface ----------
const RULES = "Premier à 5 manches. Trois impacts et votre tank explose.";

// IA sauvegardée par la page d'entraînement, ou null.
let brain = null;
try {
  brain = JSON.parse(localStorage.getItem("tank-brain"));
  if (brain && brain.version !== 1) brain = null;
} catch { /* sauvegarde illisible */ }

const chosenOpponent = () => document.querySelector('input[name="opponent"]:checked').value;

// Pilote choisi dans le menu, ou null pour deux joueurs.
function makeOpponent() {
  const value = chosenOpponent();
  if (value in LEVELS) return new Bot(1, value);
  if (value !== "mon-ia" || !brain) return null;
  const net = newNet(brain.config);
  net.importWeights(brain.weights);
  return new NeuralBot(1, net, undefined, brain.heat);
}

// Nom et description de l'adversaire choisi, ou null pour deux joueurs.
function describeOpponent() {
  const value = chosenOpponent();
  if (value === "reseau") return { label: "Autre joueur", about: aboutOnline() };
  if (value !== "mon-ia" || !brain) return LEVELS[value];
  const minutes = Math.round(brain.progress.decisions * DECISION * STEP / 60);
  const other = (brain.rules === "realiste") !== prefs.heavy ? ` Attention : elle a appris les règles ${prefs.heavy ? "arcade" : "réalistes"}, elle sera moins forte ici.` : "";
  return {
    label: "Votre IA",
    about: `Le réseau que vous avez entraîné : ${brain.progress.rounds.toLocaleString("fr-FR")} manches, ${minutes} min de jeu vécu.${other}`,
  };
}

function playerName(id) {
  if (online) return online.name(id);
  return game.bots[id] ? game.bots[id].level.label : `Joueur ${id + 1}`;
}

// Adapte l'aide du menu à l'adversaire sélectionné.
function updateMenu() {
  const level = describeOpponent();
  $("alt-keys").hidden = !level;
  $("keys-1").hidden = !!level;
  $("about-bot").hidden = !level;
  $("side-1").textContent = level ? level.label : "Joueur 2";
  $("about-bot").textContent = level ? level.about : "";
  $("join").hidden = chosenOpponent() !== "reseau" || !!relay || !!online;
  if (game.state === "menu" && !online) {
    $("action").textContent = menuButton();
    $("field-choice").hidden = $("controls").hidden = isInvited(); // il n'a plus qu'à rejoindre
  }
  if (game.state === "menu" && !online) $("message").textContent = window.WebGLRenderingContext
    ? isInvited() ? "Vous êtes invité à une partie en réseau." : RULES : "La 3D (WebGL) est désactivée dans ce navigateur : le terrain ne peut pas s'afficher.";
}

const menuButton = () => chosenOpponent() !== "reseau" || relay ? "Jouer" : typedCode() ? "Rejoindre" : "Créer une partie";

function updateHud() {
  game.tanks.forEach((t, i) => {
    $(`name-${i}`).textContent = playerName(i);
    $(`score-${i}`).textContent = game.scores[i];
    $(`armor-${i}`).innerHTML = Array.from({ length: MAX_HP },
      (_, n) => `<i class="${n < t.hp ? "on" : ""}"></i>`).join("");
    const effects = [];
    if (t.shield) effects.push("Bouclier");
    if (t.rapid > 0) effects.push("Tir rapide");
    $(`effect-${i}`).textContent = effects.join(", ");
  });
}

// Sans `button`, il n'y a rien à faire qu'attendre ou quitter.
function showOverlay({ title, message, button, winner }) {
  $("title").textContent = title;
  $("title").className = winner === undefined ? "" : `p${winner + 1}`;
  $("message").textContent = message;
  $("action").textContent = button;
  $("action").hidden = !button;
  $("controls").hidden = winner !== undefined || !!online;
  $("invite").hidden = true;
  $("opponent").hidden = game.paused || !button;
  $("field-choice").hidden = $("opponent").hidden || !!online && online.guest; // l'hôte choisit
  $("join").hidden = $("opponent").hidden || chosenOpponent() !== "reseau" || !!relay || !!online;
  $("quit").hidden = !game.paused && !!button;
  $("overlay").hidden = false;
  if (document.pointerLockElement) document.exitPointerLock();
  // Évite qu'un tir en cours ne relance aussitôt une partie.
  game.menuReadyAt = performance.now() + 700;
}

function runAction() {
  if ($("action").hidden) return; // touche Entrée
  if (!audio) audio = new AudioContext();
  if (audio.state === "suspended") audio.resume();
  if (online && game.paused) { online.pause(false); return; }
  if (chosenOpponent() === "reseau") {
    document.activeElement.blur();
    if (isTouch()) enterFullscreen();
    releaseKeys();
    joinOnline();
    return;
  }
  if (online) leaveOnline();
  $("overlay").hidden = true;
  document.activeElement.blur();
  if (isTouch()) enterFullscreen();
  else lockMouse();
  releaseKeys();
  if (game.paused) game.paused = false;
  else startMatch();
}

function pause() {
  if (game.state === "menu" || game.state === "gameover") return;
  if (online) { online.pause(true); return; }
  if (game.paused) return;
  game.paused = true;
  releaseKeys();
  showOverlay({ title: "Pause", message: "La partie vous attend.", button: "Reprendre" });
}

function showMenu(message = RULES) {
  if (online) leaveOnline();
  game.paused = false;
  game.state = "menu";
  updateMenu();
  showOverlay({ title: "Duel de tanks", message, button: menuButton() });
}

function toggleSound() {
  muted = !muted;
  $("sound").textContent = muted ? "remettre le son" : "couper le son";
}

function changeView(third) {
  setThirdPerson(third);
  $("third-person").checked = third;
}
$("third-person").checked = thirdPerson;
$("third-person").addEventListener("change", e => changeView(e.target.checked));
$("drive-mode").addEventListener("change", e => {
  prefs.heavy = e.target.value === "realiste";
  if (!online || !online.guest) setHeavy(prefs.heavy); // en réseau, c'est l'hôte qui choisit
  savePrefs();
});

// Terrain : le menu montre tout de suite celui qu'on choisit.
for (const [id, { label }] of Object.entries(FIELDS)) $("field").add(new Option(label, id));
$("field").value = prefs.field in FIELDS ? prefs.field : "classique";
$("field").addEventListener("change", e => {
  prefs.field = e.target.value;
  savePrefs();
  showField();
});
function showField() {
  game.round = 0;
  game.maps = FIELDS[$("field").value].maps;
  loadMap();
  game.tanks = [makeTank(0), makeTank(1)];
  game.shells = [];
  game.bonuses = [];
  clearTracks();
}

// ---------- Souris (toujours pour le joueur 1) ----------
let sensitivity = Number(localStorage.getItem("tank-sensitivity")) || 1;
$("sensitivity").value = sensitivity;
$("sensitivity").addEventListener("input", e => {
  sensitivity = Number(e.target.value);
  localStorage.setItem("tank-sensitivity", sensitivity);
});

function lockMouse() {
  const arena = $("arena");
  if (document.pointerLockElement === arena || !arena.requestPointerLock) return;
  // Le navigateur peut refuser (juste après Échap, par exemple) : un clic suffira.
  const request = arena.requestPointerLock();
  if (request) request.catch(() => {});
}

addEventListener("mousemove", e => {
  const aiming = game.state === "countdown" || game.state === "play";
  if (!aiming || game.paused || game.bots[0]) return;
  // Certains navigateurs envoient parfois un saut énorme : on le limite.
  const speed = MOUSE_SPEED * sensitivity;
  aimBy(game.tanks[0], clamp(e.movementX, -200, 200) * speed, -clamp(e.movementY, -200, 200) * speed);
});
$("arena").addEventListener("mousedown", e => {
  if (!$("overlay").hidden || e.button !== 0) return;
  e.preventDefault();
  lockMouse();
  keys.add("Mouse0");
});
addEventListener("mouseup", e => { if (e.button === 0) keys.delete("Mouse0"); });
$("arena").addEventListener("contextmenu", e => e.preventDefault());
// Échap libère la souris sans passer par "keydown" : on met en pause ici.
document.addEventListener("pointerlockchange", () => {
  if (!document.pointerLockElement && !game.paused) pause();
});

addEventListener("keydown", e => {
  if (e.ctrlKey || e.metaKey || e.altKey || $("reglages").open) return;
  if (e.target === $("join-code") && e.code !== "Enter") return; // on y écrit
  const inMenu = !$("overlay").hidden;
  const key = e.key.toLowerCase();
  if (!inMenu && GAME_KEYS.has(e.code)) {
    e.preventDefault();
    keys.add(e.code);
  } else if (inMenu && e.code === "Enter" && ![$("quit"), $("open-settings")].includes(e.target)) {
    // Les autres touches gardent leur rôle normal : flèches et Espace
    // servent à choisir l'adversaire au clavier.
    e.preventDefault();
    if (!e.repeat && performance.now() > game.menuReadyAt) runAction();
  } else if ((key === "p" || key === "escape") && !e.repeat) {
    if (game.paused) runAction();
    else pause();
  } else if (key === "v" && !e.repeat) {
    changeView(!thirdPerson);
  } else if (key === "c" && game.heavy && !inMenu) {
    setGlancing(true);
  } else if (key === "m" && !e.repeat) {
    toggleSound();
  }
});
addEventListener("keyup", e => {
  keys.delete(e.code);
  if (e.key.toLowerCase() === "c") setGlancing(false);
});
addEventListener("blur", pause);
$("action").addEventListener("click", runAction);
$("quit").addEventListener("click", () => showMenu());
$("opponent").addEventListener("change", updateMenu);
$("join-code").addEventListener("input", updateMenu);

// ---------- Boucle principale (pas de temps fixe) ----------
let last = performance.now(), pending = 0;
function frame(now) {
  requestAnimationFrame(frame); // d'abord : une erreur ne doit pas figer la page
  pending += Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  if (online && online.guest) { // l'hôte calcule, on ne fait que suivre
    online.follow(pending);
    pending = 0;
  }
  while (pending >= STEP) {
    if (!game.paused) {
      update(STEP);
      if (online) online.time += STEP;
    }
    pending -= STEP;
  }
  if (online && !online.guest) online.share();
  draw();
}

showField();
showPrefs();
updateHud();
if (brain) {
  $("my-ai").disabled = false;
  if (new URLSearchParams(location.search).get("adversaire") === "mon-ia") $("my-ai").checked = true;
}
updateMenu(); // le navigateur peut restaurer un choix précédent
findRelay();
requestAnimationFrame(frame);
