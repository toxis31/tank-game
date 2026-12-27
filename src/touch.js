"use strict";

// Commandes tactiles du joueur 1 : manette à gauche, visée à droite, bouton de tir.
// Elles remplissent touchInput (game.js), que readKeys() lit comme des touches.
const STICK_REACH = 46;      // pixels pour pousser la manette à fond
const DEAD_ZONE = 0.22;      // en dessous, le pouce est considéré comme au repos
const DRIVE_ZONE = 0.35;     // il faut pousser un peu plus pour avancer que pour tourner
const TOUCH_SPEED = 0.006;   // radians par pixel, multiplié par le réglage du menu

const fingers = new Map();   // doigt -> { role: "stick" | "aim" | "fire", x, y }

function setTouch(on) {
  if (on === isTouch()) return;
  document.body.classList.toggle("touch", on);
  // Un téléphone ne se partage pas à deux : on propose d'abord le bot facile.
  const human = document.querySelector('input[name="opponent"][value="humain"]');
  if (on && human.checked) document.querySelector('input[name="opponent"][value="facile"]').checked = true;
  if (!on) releaseTouch();
  updateMenu();
}

function releaseTouch() {
  fingers.clear();
  Object.assign(touchInput, { turn: 0, drive: 0, fire: false });
  $("stick").removeAttribute("style");
  $("knob").removeAttribute("style");
  $("fire").classList.remove("on");
}

function moveStick(finger, x, y) {
  let dx = (x - finger.x) / STICK_REACH, dy = (y - finger.y) / STICK_REACH;
  const length = Math.max(1, Math.hypot(dx, dy));
  dx /= length;
  dy /= length;
  $("knob").style.transform = `translate(${dx * STICK_REACH}px, ${dy * STICK_REACH}px)`;
  touchInput.turn = Math.abs(dx) < DEAD_ZONE ? 0 : dx;
  touchInput.drive = Math.abs(dy) < DRIVE_ZONE ? 0 : game.heavy ? -dy : -Math.sign(dy);
}

const pad = $("pad");
pad.addEventListener("pointerdown", e => {
  if (e.target.closest("#pause, #change-view")) return;
  e.preventDefault(); // pas de clic simulé derrière
  pad.setPointerCapture(e.pointerId);
  const box = pad.getBoundingClientRect(), x = e.clientX, y = e.clientY;
  const busy = role => [...fingers.values()].some(f => f.role === role);
  let role = "aim";
  if (e.target.closest("#fire")) role = "fire";
  else if (x < box.left + box.width / 2 && !busy("stick")) role = "stick";
  fingers.set(e.pointerId, { role, x, y });
  if (role === "fire") {
    touchInput.fire = true;
    $("fire").classList.add("on");
  }
  if (role === "stick") { // la manette vient sous le pouce
    Object.assign($("stick").style, { left: `${x - box.left}px`, top: `${y - box.top}px`, bottom: "auto" });
  }
});
pad.addEventListener("pointermove", e => {
  const finger = fingers.get(e.pointerId);
  if (!finger) return;
  if (finger.role === "stick") { moveStick(finger, e.clientX, e.clientY); return; }
  // Le doigt qui tire peut aussi viser en glissant.
  if (!game.paused && (game.state === "countdown" || game.state === "play")) {
    const speed = TOUCH_SPEED * sensitivity;
    aimBy(game.tanks[0], (e.clientX - finger.x) * speed, (finger.y - e.clientY) * speed);
  }
  finger.x = e.clientX;
  finger.y = e.clientY;
});
function liftFinger(e) {
  const finger = fingers.get(e.pointerId);
  if (!finger) return;
  fingers.delete(e.pointerId);
  if (finger.role === "fire") {
    touchInput.fire = false;
    $("fire").classList.remove("on");
  }
  if (finger.role === "stick") {
    touchInput.turn = touchInput.drive = 0;
    $("stick").removeAttribute("style");
    $("knob").removeAttribute("style");
  }
}
pad.addEventListener("pointerup", liftFinger);
pad.addEventListener("pointercancel", liftFinger);
// Un deuxième doigt ne produit pas de « click » : ces boutons répondent donc au doigt levé,
// pour marcher aussi pendant que l'autre pouce conduit.
for (const [id, act] of [["pause", pause], ["change-view", () => changeView(!thirdPerson)]]) {
  $(id).addEventListener("pointerup", act);
  $(id).addEventListener("click", e => { if (e.detail === 0) act(); }); // clavier
}

// Plein écran, couché si le téléphone l'accepte (l'iPhone refuse : le jeu reste jouable ainsi).
async function enterFullscreen() {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    await screen.orientation.lock("landscape");
  } catch { /* refusé */ }
}
document.addEventListener("fullscreenchange", () => {
  if (isTouch() && !document.fullscreenElement) pause();
});
document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });

// Le mode suit l'appareil, puis ce que l'on utilise vraiment (PC à écran tactile).
if (matchMedia("(pointer: coarse)").matches) setTouch(true);
addEventListener("pointerdown", e => setTouch(e.pointerType !== "mouse"), true);
