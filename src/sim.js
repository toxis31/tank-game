"use strict";

// Règles du jeu, sans aucun affichage : ce fichier sert au jeu et à l'entraînement.
// La page qui l'utilise fournit sound, updateHud, stampTracks, clearTracks,
// playerName, readKeys et endMatch.

// ---------- Réglages : modifiez ces valeurs pour changer le jeu ----------
const WINS_NEEDED = 5;
const MAX_HP = 3;
const TANK = { radius: 16, forward: 135, reverse: 90, turn: 2.7, aimTurn: 2 };
// graze : part maximale de la vitesse dirigée vers l'acier pour ricocher (1 = toujours)
const SHELL = { radius: 4, speed: 380, bounces: 1, maxAlive: 3, cooldown: 0.45, rapidCooldown: 0.16, graze: 1 };
const ROUND_PAUSE = 2.2, HURT_TIME = 0.45;
const BONUS = { every: 7, max: 2, most: 4, radius: 13, rapidTime: 7 };

// Taille du terrain : 20 x 13 cases, sauf si loadMap() charge une carte plus grande.
const CELL = 48;
let COLS = 20, ROWS = 13, W = COLS * CELL, H = ROWS * CELL;
const STEP = 1 / 120;

// Hauteurs, pour les obus qui retombent (voir conduite.js) et pour la 3D
const GUN_HEIGHT = 19, TANK_TOP = 26, BORDER_HEIGHT = 34;
const WALL_HEIGHT = { "#": 48, b: 40, ".": 0 };

// Moitié gauche de chaque carte ; la droite est la même, tournée de 180°,
// donc les deux joueurs ont exactement le même terrain.
// "#" = acier (fait ricocher), "b" = brique (destructible), "." = vide
const MAPS = [
  [
    "..........",
    "..b....#..",
    "..b....#..",
    "..bb......",
    ".....bb...",
    "...#....b.",
    "...#..b..#",
    "...#....b.",
    ".....bb...",
    "..bb......",
    "..b....#..",
    "..b....#..",
    "..........",
  ],
  [
    "..........",
    ".##..b..b.",
    ".#......b.",
    "....##..b.",
    "..b.#.....",
    "..b....bb.",
    "..b..#....",
    "..b....bb.",
    "..b.#.....",
    "....##..b.",
    ".#......b.",
    ".##..b..b.",
    "..........",
  ],
  [
    "....b.....",
    "....b..#..",
    "..#....#..",
    "..#..b....",
    "..bb.b..##",
    "..........",
    "...#..bb..",
    "..........",
    "..bb.b..##",
    "..#..b....",
    "..#....#..",
    "....b..#..",
    "....b.....",
  ],
];

const COLORS = [
  { body: "#1f7a78", dark: "#123f3e", light: "#4fb0ab" },
  { body: "#c2452d", dark: "#6b2114", light: "#ec7c61" },
];
const BONUS_COLORS = { repair: "#4f9a4a", rapid: "#e0a526", shield: "#4a7fc1" };

// ---------- État ----------
// Partie en cours. L'entraînement en fait tourner plusieurs en changeant cette variable.
let game = newGame();

function newGame() {
  return {
    state: "menu", // menu | countdown | play | roundEnd | gameover
    paused: false,
    timer: 0,
    round: 0,
    scores: [0, 0],
    grid: [],
    tanks: [],
    bots: [null, null], // un Bot à la place d'un joueur, ou null
    shells: [],
    bonuses: [],
    particles: [],
    bonusTimer: 0,
    shake: 0,
    tracksChanged: true, // la 3D doit recharger les traces au sol
    banner: "",
    menuReadyAt: 0,
  };
}

function buildGrid(half) {
  return half.map((row, y) =>
    [...row, ...[...half[half.length - 1 - y]].reverse()]);
}

// Charge la carte de la manche ; game.maps remplace la liste par défaut.
function loadMap() {
  const maps = game.maps || MAPS, half = maps[game.round % maps.length];
  setSize(half[0].length * 2, half.length);
  game.grid = buildGrid(half);
}

function setSize(cols, rows) {
  if (cols === COLS && rows === ROWS) return;
  COLS = cols;
  ROWS = rows;
  W = COLS * CELL;
  H = ROWS * CELL;
  BONUS.max = Math.min(BONUS.most, 1 + Math.ceil(COLS * ROWS / 300)); // 2 sur une petite carte
}

// Passe d'une partie à une autre, dont le terrain n'a pas forcément la même taille (entraînement).
function enterGame(other) {
  game = other;
  if (game.grid.length) setSize(game.grid[0].length, game.grid.length);
}

function makeTank(id) {
  const left = id === 0;
  return {
    id,
    x: (left ? 1.5 : COLS - 1.5) * CELL,
    y: ROWS / 2 * CELL,
    // Châssis tourné vers un passage plutôt que face au mur
    angle: -Math.PI / 3 + (left ? 0 : Math.PI),
    turret: 0,                 // tourelle, par rapport au châssis
    hurt: 0, hitMark: 0,       // retours visuels : touché / a touché
    hp: MAX_HP, cooldown: 0, rapid: 0, shield: false, safe: 0, trail: 0, recoil: 0,
    shots: 0, hits: 0, taken: 0, pickups: 0, // compteurs de la manche
  };
}

function startRound() {
  loadMap();
  game.round++;
  game.tanks = [makeTank(0), makeTank(1)];
  game.bots.forEach(bot => bot && bot.reset());
  game.shells = [];
  game.bonuses = [];
  game.particles = [];
  game.bonusTimer = BONUS.every;
  game.shake = 0;
  game.state = "countdown";
  game.timer = 1.8;
  clearTracks();
  updateHud();
}

// ---------- Collisions ----------
function tileAt(x, y) {
  if (x < 0 || y < 0 || x >= W || y >= H) return "#"; // les bords sont en acier
  return game.grid[Math.floor(y / CELL)][Math.floor(x / CELL)];
}

const outside = (x, y) => x < 0 || y < 0 || x >= W || y >= H;
// Hauteur du mur à cet endroit, 0 s'il n'y en a pas
const wallTop = (x, y) => outside(x, y) ? BORDER_HEIGHT : WALL_HEIGHT[game.grid[Math.floor(y / CELL)][Math.floor(x / CELL)]];

// Le carré qui entoure le tank touche-t-il un mur ? Il couvre 4 cases au plus.
function nearWall(x, y) {
  const r = TANK.radius, grid = game.grid;
  const top = grid[Math.floor((y - r) / CELL)], bottom = grid[Math.floor((y + r) / CELL)];
  const left = Math.floor((x - r) / CELL), right = Math.floor((x + r) / CELL);
  const solid = tile => tile !== undefined && tile !== ".";
  return top !== undefined && (solid(top[left]) || solid(top[right])) ||
    bottom !== undefined && (solid(bottom[left]) || solid(bottom[right]));
}

function keepOutOfWalls(t) {
  const r = TANK.radius;
  if (nearWall(t.x, t.y)) pushOut(t, r);
  t.x = clamp(t.x, r, W - r);
  t.y = clamp(t.y, r, H - r);
}

function pushOut(t, r) {
  const cx = Math.floor(t.x / CELL), cy = Math.floor(t.y / CELL);
  for (let y = cy - 1; y <= cy + 1; y++) {
    for (let x = cx - 1; x <= cx + 1; x++) {
      if (!game.grid[y] || !game.grid[y][x] || game.grid[y][x] === ".") continue;
      const nearX = clamp(t.x, x * CELL, (x + 1) * CELL);
      const nearY = clamp(t.y, y * CELL, (y + 1) * CELL);
      const dx = t.x - nearX, dy = t.y - nearY;
      const d = span(dx, dy);
      if (d > 0 && d < r) {
        t.x = nearX + dx / d * r;
        t.y = nearY + dy / d * r;
      }
    }
  }
}

function separateTanks() {
  const [a, b] = game.tanks;
  const dx = b.x - a.x, dy = b.y - a.y;
  const d = span(dx, dy) || 1;
  const overlap = TANK.radius * 2 - d;
  if (overlap <= 0) return;
  a.x -= dx / d * overlap / 2; a.y -= dy / d * overlap / 2;
  b.x += dx / d * overlap / 2; b.y += dy / d * overlap / 2;
  keepOutOfWalls(a);
  keepOutOfWalls(b);
}

// Joueur distant (voir reseau.js) : il est dans game.bots, mais n'est pas un bot.
const isHuman = id => !!(game.bots[id] && game.bots[id].human);
const gunAngle = t => t.angle + t.turret;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const span = (dx, dy) => Math.sqrt(dx * dx + dy * dy); // bien plus rapide que Math.hypot

// ---------- Simulation ----------
function update(dt) {
  updateParticles(dt);
  game.shake = Math.max(0, game.shake - dt * 30);
  for (const t of game.tanks) {
    t.hurt = Math.max(0, t.hurt - dt);
    t.hitMark = Math.max(0, t.hitMark - dt);
  }

  if (game.state === "countdown") {
    game.timer -= dt;
    if (game.timer <= 0) game.state = "play";
  } else if (game.state === "play") {
    game.tanks.forEach(t => updateTank(t, dt));
    separateTanks();
    game.shells = game.shells.filter(s => updateShell(s, dt));
    updateBonuses(dt);
    checkRoundEnd();
  } else if (game.state === "roundEnd") {
    game.timer -= dt;
    if (game.timer <= 0) {
      if (Math.max(...game.scores) >= WINS_NEEDED) endMatch();
      else startRound();
    }
  }
}

function updateTank(t, dt) {
  const bot = game.bots[t.id];
  const input = bot ? bot.control(t, game.tanks[1 - t.id], dt) : readKeys(t.id);
  t.cooldown -= dt;
  t.safe = Math.max(0, t.safe - dt);
  t.recoil = Math.max(0, t.recoil - dt * 6);
  if (t.rapid > 0) {
    t.rapid = Math.max(0, t.rapid - dt);
    if (t.rapid === 0) updateHud();
  }

  if (game.heavy) { // conduite réaliste, voir conduite.js
    driveHeavy(t, input, dt);
    const shots = t.shots;
    if (input.fire) fire(t);
    if (t.shots > shots) kickHeavy(t);
    return;
  }
  t.angle += input.turn * TANK.turn * dt;
  t.turret += (input.aim || 0) * TANK.aimTurn * dt; // le bot tire dans l'axe du châssis
  if (input.drive) {
    const speed = input.drive > 0 ? TANK.forward : -TANK.reverse;
    const oldX = t.x, oldY = t.y;
    t.x += Math.cos(t.angle) * speed * dt;
    t.y += Math.sin(t.angle) * speed * dt;
    keepOutOfWalls(t);
    t.trail += span(t.x - oldX, t.y - oldY);
    if (t.trail > 7) { t.trail = 0; stampTracks(t); }
  }
  if (input.fire) fire(t);
}

function fire(t) {
  if (t.cooldown > 0) return;
  if (game.shells.filter(s => s.owner === t.id).length >= SHELL.maxAlive) return;
  t.cooldown = t.rapid > 0 ? SHELL.rapidCooldown : SHELL.cooldown;
  t.recoil = 1;
  // L'obus part du centre du tank : impossible de tirer à travers un mur collé au canon.
  const shell = {
    owner: t.id, x: t.x, y: t.y,
    vx: Math.cos(gunAngle(t)) * SHELL.speed,
    vy: Math.sin(gunAngle(t)) * SHELL.speed,
    bounces: SHELL.bounces, bounced: false,
  };
  if (game.heavy) liftShell(shell, t.lift); // il monte puis retombe
  game.shells.push(shell);
  t.shots++;
  sound("fire");
}

// Renvoie false quand l'obus doit disparaître.
function updateShell(s, dt) {
  if (s.z !== undefined) { // obus réaliste : il a une hauteur
    const end = fallShell(s, dt);
    if (end === "roof" && tileAt(s.x, s.y) === "b") breakBrick(s);
    if (end === "ground" && !s.out) {
      burst(s.x, s.y, ["#a08658", "#7d683f"], 10, 90);
      sound("ground");
    }
    if (end !== "fly") return false;
  }
  for (const [pos, vel] of [["x", "vx"], ["y", "vy"]]) {
    const before = s[pos];
    s[pos] += s[vel] * dt;
    const tile = tileAt(s.x, s.y);
    if (tile === "." || s.out || s.z > wallTop(s.x, s.y)) continue; // passe par-dessus
    if (tile === "b") {
      breakBrick(s);
      return false;
    }
    s[pos] = before;
    burst(s.x, s.y, ["#fff3c4", "#e0a526"], 5, 90);
    if (s.bounces <= 0 || Math.abs(s[vel]) > SHELL.graze * SHELL.speed) return false;
    s.bounces--;
    s.bounced = true;
    s[vel] *= -1;
    sound("bounce");
  }

  for (const t of game.tanks) {
    if (t.id === s.owner && !s.bounced) continue;
    if (s.glanced !== t.id && !(s.z > TANK_TOP) && span(t.x - s.x, t.y - s.y) < TANK.radius + SHELL.radius) {
      if (game.heavy && glanceOff(t, s)) continue; // dévié par le blindage, voir conduite.js
      damage(t, s);
      return false;
    }
  }
  return true;
}

function breakBrick(s) {
  game.grid[Math.floor(s.y / CELL)][Math.floor(s.x / CELL)] = ".";
  game.grid.paths = null; // les chemins déjà calculés ne valent plus rien
  burst(s.x, s.y, ["#a8583a", "#c97a55", "#7d3d26"], 16, 130);
  sound("brick");
}

function damage(t, s) {
  if (t.safe > 0 || t.hp <= 0) return;
  t.safe = 0.5;
  t.hurt = HURT_TIME;
  t.taken++;
  if (s.owner !== t.id) {
    game.tanks[s.owner].hitMark = 0.3;
    game.tanks[s.owner].hits++;
  }
  if (t.shield) {
    t.shield = false;
    burst(s.x, s.y, ["#4a7fc1", "#b9d3f2"], 18, 150);
    sound("bounce");
  } else {
    t.hp--;
    const c = COLORS[t.id];
    burst(s.x, s.y, [c.body, c.light, "#e0a526"], 18, 160);
    game.shake = 5;
    sound("hit");
    if (t.hp <= 0) {
      burst(t.x, t.y, [c.body, c.dark, "#e0a526", "#f4e3a8", "#4a4a42"], 70, 260);
      game.shake = 14;
      sound("explode");
    }
  }
  updateHud();
}

function updateBonuses(dt) {
  game.bonusTimer -= dt;
  if (game.bonusTimer <= 0) {
    game.bonusTimer = BONUS.every;
    if (game.bonuses.length < BONUS.max) spawnBonus();
  }
  game.bonuses = game.bonuses.filter(b => {
    b.age += dt;
    const t = game.tanks.find(t => t.hp > 0 &&
      span(t.x - b.x, t.y - b.y) < TANK.radius + BONUS.radius);
    if (!t) return true;
    t.pickups++;
    if (b.kind === "repair") t.hp = Math.min(MAX_HP, t.hp + 1);
    if (b.kind === "rapid") t.rapid = BONUS.rapidTime;
    if (b.kind === "shield") t.shield = true;
    burst(b.x, b.y, [BONUS_COLORS[b.kind], "#fff"], 14, 110);
    sound("bonus");
    updateHud();
    return false;
  });
}

function spawnBonus() {
  const free = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const px = (x + 0.5) * CELL, py = (y + 0.5) * CELL;
      const crowded = [...game.tanks, ...game.bonuses]
        .some(o => span(o.x - px, o.y - py) < CELL * 3);
      if (game.grid[y][x] === "." && !crowded) free.push({ x: px, y: py });
    }
  }
  if (!free.length) return;
  const kinds = Object.keys(BONUS_COLORS);
  game.bonuses.push({
    ...free[Math.floor(Math.random() * free.length)],
    kind: kinds[Math.floor(Math.random() * kinds.length)],
    age: 0,
  });
}

function checkRoundEnd() {
  const alive = game.tanks.filter(t => t.hp > 0);
  if (alive.length === 2) return;
  if (alive.length === 1) {
    game.scores[alive[0].id]++;
    game.banner = `${playerName(alive[0].id)} gagne la manche`;
  } else {
    game.banner = "Égalité, on rejoue";
  }
  game.shells = [];
  game.state = "roundEnd";
  game.timer = ROUND_PAUSE;
  updateHud();
}

// ---------- Éclats ----------
function burst(x, y, colors, count, speed) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2, v = speed * (0.25 + Math.random() * 0.75);
    const life = 0.4 + Math.random() * 0.6;
    game.particles.push({
      h: 12 + Math.random() * 10, vh: v * (Math.random() - 0.1), // hauteur
      x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
      size: 2 + Math.random() * 5, life, total: life,
      color: colors[Math.floor(Math.random() * colors.length)],
    });
  }
}

function updateParticles(dt) {
  game.particles = game.particles.filter(p => {
    p.x += p.vx * dt; p.y += p.vy * dt; p.h += p.vh * dt;
    p.vh -= 280 * dt;
    if (p.h < 1) { p.h = 1; p.vh *= -0.3; }
    p.vx *= 1 - 3 * dt; p.vy *= 1 - 3 * dt;
    return (p.life -= dt) > 0;
  });
}
