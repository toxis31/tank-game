"use strict";

// Partie à deux sur le même réseau local. Deux façons de se relier, pour le même jeu :
//  - la page vient de reseau.py, qui transmet les messages (PC, sans Internet) ;
//  - sinon les deux navigateurs se parlent directement, grâce à un code (voir liaison.js).
// Le premier arrivé (l'hôte) calcule toute la partie ; l'invité envoie ses commandes et reçoit
// l'état du jeu environ 60 fois par seconde.
// Les cartes sont identiques une fois tournées de 180° : l'invité tourne tout ce qu'il reçoit et
// se voit, lui aussi, comme le tank 0. Caméra, souris, doigts et sons n'ont donc rien à savoir.
let relay = null;   // { adresses } si la page vient de reseau.py
let online = null;  // partie en réseau en cours, ou null

const SEND_EVERY = 14; // millisecondes entre deux envois, au moins
const SITE = "https://toxis31.github.io/tank-game/"; // pour inviter depuis une page ouverte sans serveur
const TANK_STATE = ["x", "y", "angle", "turret", "hp", "hurt", "hitMark", "cooldown", "rapid", "shield", "safe", "recoil", "shots",
  "look", "lift", "liftGoal", "vx", "vy", "spin", "sway", "pitch", "roll", "deflected"]; // à partir de look : conduite réaliste
const SHELL_STATE = ["owner", "x", "y", "z", "vx", "vy", "vz", "bounced", "glanced"];
const SMOOTH = ["x", "y", "z", "angle", "turret", "look", "lift", "pitch", "roll"]; // adoucis entre deux envois

function describe(object, names) {
  const copy = {};
  for (const name of names) {
    const v = object[name];
    if (v !== undefined) copy[name] = typeof v === "number" ? Math.round(v * 1e4) / 1e4 : v;
  }
  return copy;
}

// Fait faire un demi-tour à un objet du terrain.
function turnAround(o, [cols, rows]) {
  if (o.x !== undefined) { o.x = cols * CELL - o.x; o.y = rows * CELL - o.y; }
  if (o.vx !== undefined) { o.vx = -o.vx; o.vy = -o.vy; }
  for (const name of ["angle", "look"]) if (o[name] !== undefined) o[name] += Math.PI;
  for (const name of ["owner", "glanced"]) if (o[name] !== undefined) o[name] = 1 - o[name];
  return o;
}
const otherColor = color => {
  for (const id of [0, 1]) for (const shade in COLORS[id]) if (COLORS[id][shade] === color) return COLORS[1 - id][shade];
  return color;
};

// Les éclats sont montrés aussi chez l'autre joueur.
const localBurst = burst;
burst = (...args) => {
  localBurst(...args);
  if (online) online.note(["burst", ...args]);
};

class OnlineGame {
  constructor(code) {
    this.guest = false;
    this.playing = false;
    this.ready = [false, false];  // moi, l'autre
    this.halted = [false, false]; // en pause : moi, l'autre
    this.sent = 0;
    this.fired = false;
    // L'autre joueur, vu par le jeu comme un pilote
    this.pilot = { human: true, autoLift: true, level: { label: "Joueur 2" }, reset() {}, control: () => this.guestInput() };
    this.clear();
    this.socket = relay ? new WebSocket(`ws://${location.host}/duel`) : new DirectLink(code);
    this.socket.oncode = showInvitation;
    this.socket.onmessage = e => this.receive(JSON.parse(e.data));
    this.socket.onclose = e => showMenu(e.reason || "La connexion avec l'autre joueur est coupée.");
  }

  clear() {
    this.time = 0;
    this.serial = 0;            // numéro de la manche, tous matchs confondus
    this.events = [];
    this.input = null;          // hôte : dernières commandes de l'invité
    this.tap = false;           // hôte : tir demandé, pas encore joué
    this.flying = new Map();    // hôte : obus -> numéro ; invité : numéro -> obus
    this.gone = [];
    this.nextShell = 1;
    this.tanks = null;
    this.sentGrid = this.sentState = "";
    this.queue = [];            // invité : états reçus, pas encore montrés
    this.last = this.newest = null;
    this.jitter = this.arrived = 0;
  }

  name(id) { return `Joueur ${this.guest ? 2 - id : id + 1}`; }
  send(message) { if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message)); }
  note(event) { if (this.playing && !this.guest) this.events.push(event); }

  receive(m) {
    if (m.type === "bienvenue") {
      this.guest = m.place === 1;
      this.pilot.level.label = this.name(1);
    } else if (m.type === "pret") this.getReady();
    else if (m.type === "partant") { this.ready[1] = true; this.tryStart(); }
    else if (m.type === "touches") {
      if (this.guest) return;
      this.input = { ...m, at: performance.now() };
      this.tap = this.tap || !!m.fire; // même si un message suivant arrive avant d'être lu
    }
    else if (m.type === "etat") { if (this.guest) this.receiveState(m); }
    else if (m.type === "pause") { this.halted[1] = m.on; this.showPause(); }
    else if (m.type === "depart") showMenu("L'autre joueur est parti.");
    else if (m.type === "complet") showMenu("Deux joueurs sont déjà dans cette partie. Si l'un vient de partir, réessayez dans dix secondes.");
  }

  // ---------- Départ, pause ----------
  getReady() {
    this.ready[0] = true;
    this.send({ type: "partant" });
    this.tryStart();
  }

  tryStart() {
    if (this.guest || !this.ready[0] || !this.ready[1]) return;
    this.begin();
    startMatch();
    this.waitIfAway();
  }

  // Un joueur occupé ailleurs (autre fenêtre, réglages ouverts) ne doit pas se faire tirer dessus.
  waitIfAway() {
    if (document.hidden || !document.hasFocus() || $("reglages").open) this.pause(true);
  }

  begin() {
    this.clear();
    this.playing = true;
    this.ready = [false, false];
    this.halted = [false, false];
    game.paused = false;
    game.bots = [null, this.pilot];
    $("overlay").hidden = true;
    if (!isTouch()) lockMouse(); // si le navigateur refuse, un clic suffira
  }

  pause(on) {
    if (this.halted[0] === on) return;
    this.halted[0] = on;
    this.send({ type: "pause", on });
    this.showPause();
  }

  showPause() {
    if (!this.playing) return;
    const [mine, theirs] = this.halted;
    game.paused = mine || theirs;
    releaseKeys();
    if (!game.paused) {
      $("overlay").hidden = true;
      if (!isTouch()) lockMouse();
      this.waitIfAway();
      return;
    }
    showOverlay({
      title: "Pause", button: mine ? "Reprendre" : null,
      message: !mine ? "L'autre joueur a mis la partie en pause." : theirs ? "L'autre joueur est aussi en pause." : "La partie vous attend tous les deux.",
    });
  }

  // ---------- Hôte ----------
  // Commandes de l'invité, appliquées à chaque pas. Sans nouvelles de lui, son char s'arrête.
  guestInput() {
    this.aimGuest();
    const m = this.input;
    if (!m || performance.now() - m.at > 500) return { turn: 0, drive: 0, aim: 0, fire: false };
    const fire = !!m.fire || this.tap;
    this.tap = false;
    return { turn: clamp(+m.turn || 0, -1, 1), drive: clamp(+m.drive || 0, -1, 1), aim: 0, fire };
  }

  aimGuest() {
    const t = game.tanks[1], m = this.input;
    if (!m || m.serial !== this.serial || !Number.isFinite(m.gaze)) return;
    this.pilot.autoLift = !!m.autoLift;
    if (!game.heavy) { t.turret = angleDiff(m.gaze, t.angle); return; }
    if (t.look === undefined) startHeavy(t);
    t.look = m.gaze;
    t.lookLift = clamp(+m.lookLift || 0, MIN_LIFT, MAX_LIFT);
  }

  // Après chaque image de l'hôte : suivre les obus, puis envoyer l'état.
  share() {
    if (!this.playing || game.paused || game.state === "menu") return;
    if (game.tanks !== this.tanks) { // nouvelle manche : le terrain est renvoyé, même s'il n'a pas changé
      this.tanks = game.tanks;
      this.serial++;
      this.sentGrid = "";
    }
    if (game.state === "countdown") this.aimGuest();
    for (const s of game.shells) if (!this.flying.has(s)) this.flying.set(s, this.nextShell++);
    for (const [s, id] of this.flying) {
      if (game.shells.includes(s)) continue;
      this.flying.delete(s);
      this.gone.push({ id, ...describe(s, SHELL_STATE) }); // où il s'est arrêté
    }
    const now = performance.now(), over = game.state === "gameover";
    if (over ? this.sentState === "gameover" : now - this.sent < SEND_EVERY || this.socket.bufferedAmount > 1e5) return;
    this.sent = now;
    this.sentState = game.state;
    const grid = game.grid.map(row => row.join("")).join("");
    this.send({
      type: "etat", time: this.time, serial: this.serial, size: [COLS, ROWS], heavy: !!game.heavy,
      grid: grid === this.sentGrid ? undefined : grid,
      state: game.state, round: game.round, timer: game.timer, banner: game.banner, scores: game.scores,
      tanks: game.tanks.map(t => describe(t, TANK_STATE)),
      shells: game.shells.map(s => ({ id: this.flying.get(s), ...describe(s, SHELL_STATE) })),
      gone: this.gone, bonuses: game.bonuses.map(b => describe(b, ["x", "y", "kind", "age"])), events: this.events,
    });
    this.sentGrid = grid;
    this.gone = [];
    this.events = [];
    if (over) this.playing = false;
  }

  // ---------- Invité ----------
  receiveState(s) {
    if (!this.playing) {
      this.begin();
      this.waitIfAway();
    }
    // Mis dans le sens de l'invité une fois pour toutes
    for (const o of [...s.tanks, ...s.shells, ...s.gone, ...s.bonuses]) turnAround(o, s.size);
    s.tanks.reverse();
    s.scores.reverse();
    if (s.grid) s.grid = [...s.grid].reverse().join("");
    // Régularité des arrivées : plus elles sont irrégulières, plus on garde d'avance.
    const now = performance.now() / 1000;
    if (this.newest && now - this.arrived < 0.5) {
      this.jitter = Math.max(this.jitter * 0.98, Math.abs(now - this.arrived - (s.time - this.newest.time)));
    }
    this.arrived = now;
    this.newest = s;
    this.queue.push(s);
  }

  // À chaque image de l'invité : montrer la partie avec un très léger retard, pour rester fluide.
  follow(dt) {
    if (!this.playing || game.paused || !this.newest) return;
    updateParticles(dt);
    game.shake = Math.max(0, game.shake - dt * 30);
    const goal = this.newest.time - clamp(0.02 + this.jitter, 0.03, 0.15), late = goal - this.time - dt;
    this.time = Math.min(this.newest.time, Math.abs(late) > 0.3 ? goal : this.time + dt + late * Math.min(1, dt * 4));
    try {
      while (this.queue.length && this.queue[0].time <= this.time) this.show(this.queue.shift());
    } catch (error) { // message illisible : sans doute deux versions différentes du jeu
      console.warn(error);
      showMenu("La partie s'est arrêtée. Rechargez la page sur les deux appareils, puis recommencez.");
      return;
    }
    if (!this.playing || !this.last) return;
    this.blend();
    this.sendInput(dt);
  }

  show(s) {
    if (s.heavy !== !!game.heavy) setHeavy(s.heavy);
    if (s.serial !== this.serial) this.newRound(s);
    else if (s.grid) { // des briques sont tombées
      game.grid.forEach((row, y) => row.forEach((_, x) => { row[x] = s.grid[y * COLS + x]; }));
    }
    const over = s.state === "gameover";
    Object.assign(game, { state: s.state, timer: s.timer, banner: s.banner, scores: s.scores, round: s.round });
    s.tanks.forEach((state, id) => {
      const t = game.tanks[id];
      if (s.heavy && t.look === undefined) startHeavy(t);
      if (state.hp < t.hp) game.shake = state.hp > 0 ? 5 : 14;
      else if (id === 0 && s.heavy && state.shots > t.shots) game.shake = Math.max(game.shake, 7);
      Object.assign(t, id === 0 ? this.withoutAim(state) : state);
      if (s.heavy && autoLift(t)) t.lookLift = 0;
    });
    for (const last of s.gone) { // sa dernière position, pour montrer l'impact au bon endroit
      if (this.flying.has(last.id)) Object.assign(this.flying.get(last.id), last);
      this.flying.delete(last.id);
    }
    game.shells = s.shells.map(state => {
      if (!this.flying.has(state.id)) this.flying.set(state.id, {});
      return Object.assign(this.flying.get(state.id), state);
    });
    game.bonuses = s.bonuses;
    this.last = s;
    for (const [kind, ...args] of s.events) {
      if (kind === "sound") sound(...args);
      else {
        const [x, y, colors, count, speed] = args;
        localBurst(W - x, H - y, colors.map(otherColor), count, speed);
      }
    }
    const hud = JSON.stringify([s.scores, s.tanks.map(t => [t.hp, t.shield, t.rapid > 0])]);
    if (hud !== this.hud) { this.hud = hud; updateHud(); }
    if (over) { this.playing = false; endMatch(); }
  }

  // Sa propre visée ne vient pas de l'hôte : elle répond ainsi sans aucun retard.
  withoutAim({ look, turret, ...state }) {
    return look === undefined ? state : { ...state, turret }; // en réaliste, la tourelle suit le regard : c'est l'hôte qui la calcule
  }

  newRound(s) {
    this.serial = s.serial;
    setSize(...s.size);
    game.grid = Array.from({ length: ROWS }, (_, y) => [...s.grid.slice(y * COLS, (y + 1) * COLS)]);
    game.tanks = [makeTank(0), makeTank(1)];
    game.shells = [];
    game.particles = [];
    this.flying.clear();
    this.hud = "";
    clearTracks();
  }

  // Positions intermédiaires entre l'état montré et le suivant.
  blend() {
    const a = this.last, b = this.queue[0];
    if (b && b.serial === a.serial) {
      const k = clamp((this.time - a.time) / (b.time - a.time), 0, 1);
      const slide = (target, from, to, skip) => {
        for (const name of SMOOTH) {
          if (from[name] !== undefined && to[name] !== undefined && !skip.includes(name)) target[name] = from[name] + (to[name] - from[name]) * k;
        }
      };
      game.tanks.forEach((t, id) => slide(t, a.tanks[id], b.tanks[id], id ? [] : a.heavy ? ["look"] : ["turret"]));
      a.shells.forEach((from, i) => {
        const to = b.shells.find(s => s.id === from.id);
        if (to) slide(game.shells[i], from, to, []);
      });
    }
    for (const t of game.tanks) { // traces de chenilles
      t.trail += t.trackX === undefined ? 0 : span(t.x - t.trackX, t.y - t.trackY);
      t.trackX = t.x;
      t.trackY = t.y;
      if (t.trail > 7) { t.trail = 0; stampTracks(t); }
    }
  }

  sendInput(dt) {
    const t = game.tanks[0], input = readKeys(0);
    if (game.state === "play") { // visée au clavier
      if (game.heavy) t.look += input.aim * TANK.aimTurn * dt;
      else t.turret += input.aim * TANK.aimTurn * dt;
    }
    this.fired = this.fired || input.fire; // un tir très bref ne doit pas se perdre entre deux envois
    const now = performance.now();
    if (now - this.sent < SEND_EVERY) return;
    this.sent = now;
    this.send({
      type: "touches", serial: this.serial, turn: input.turn, drive: input.drive, fire: this.fired,
      gaze: (game.heavy ? t.look : gunAngle(t)) + Math.PI, lookLift: t.lookLift || 0, autoLift: liftIsAuto(),
    });
    this.fired = false;
  }
}

// ---------- Menu ----------
// La page vient-elle de reseau.py ? Si oui, on propose tout de suite la partie en réseau.
async function findRelay() {
  if (invitedTo) {
    $("online").checked = true;
    $("join-code").value = invitedTo;
    updateMenu();
    return;
  }
  if (location.protocol !== "http:") return;
  try {
    const answer = await fetch("/reseau.json");
    if (!answer.ok) return;
    relay = await answer.json();
  } catch { return; }
  if (game.state === "menu" && !new URLSearchParams(location.search).get("adversaire")) $("online").checked = true;
  updateMenu();
}

const invitedTo = (new URLSearchParams(location.search).get("rejoindre") || "").slice(0, 8).toUpperCase(); // lien d'invitation
const typedCode = () => $("join-code").value.trim().toUpperCase();
const isInvited = () => !!invitedTo && typedCode() === invitedTo && chosenOpponent() === "reseau";

const aboutOnline = () => relay
  ? `Sur l'autre appareil, relié au même réseau, ouvrez ${relay.adresses[0]} puis cliquez tous les deux sur «\u00a0Jouer\u00a0». Le premier arrivé choisit le terrain et les règles.`
  : "Les deux appareils doivent être sur le même Wi-Fi. Créez une partie : un code s'affiche, l'autre joueur le scanne ou le tape. Celui qui crée la partie choisit le terrain et les règles.";

function joinOnline() {
  const again = !!online, code = typedCode();
  if (again) online.getReady(); // revanche
  else online = new OnlineGame(code);
  showOverlay({ title: "Partie en réseau", message: again ? "En attente de l'autre joueur…" : code ? `Connexion à la partie ${code}…` : "Préparation de la partie…", button: null });
  if (relay && !again) showInvitation();
}

// En attendant l'autre joueur : ce qu'il doit ouvrir, en texte et en carré à scanner.
function showInvitation(code) {
  const page = location.protocol === "file:" ? SITE + (REALISTIC ? "version-realiste/Tank-realiste.html" : "Tank.html") : location.origin + location.pathname;
  $("message").textContent = relay
    ? `En attente de l'autre joueur. Sur son appareil, relié au même réseau, il ouvre ${relay.adresses[0]} ou scanne ce carré avec l'appareil photo.`
    : "En attente de l'autre joueur : gardez cette page affichée. Sur son appareil, relié au même Wi-Fi, il scanne ce carré avec l'appareil photo, ou il choisit «\u00a0En réseau\u00a0» dans le jeu et tape ce code\u00a0:";
  $("invite-code").textContent = code || "";
  drawQr($("invite-qr"), relay ? relay.adresses[0] : `${page}?rejoindre=${code}`);
  $("invite").hidden = false;
}

function leaveOnline() {
  const { socket } = online;
  online = null;
  $("join-code").value = "";
  socket.onclose = socket.onmessage = null;
  socket.close();
  game.bots = [null, null];
  setHeavy(prefs.heavy);
  showField(); // l'hôte avait peut-être choisi un autre terrain
}
