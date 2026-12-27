"use strict";

// Le bot ne touche jamais au jeu directement : il renvoie { turn, drive, fire },
// comme si quelqu'un appuyait sur les touches. Vitesse et cadence sont donc
// identiques à celles d'un joueur ; seules changent ses décisions.

// ---------- Niveaux : modifiez ces valeurs pour régler la difficulté ----------
// think      secondes entre deux décisions
// reaction   retard avec lequel il voit l'adversaire et les obus
// error      imprécision de visée (radians)
// fireDelay  pause moyenne entre deux tirs
// lead       anticipation du déplacement adverse (0 = aucune, 1 = complète)
// dodge      probabilité de remarquer un obus dangereux
// bankShots  sait tirer par ricochet
// careful    évite de se tirer dessus
// bonusRange distance (en cases) jusqu'où il va chercher un bonus
const LEVELS = {
  facile: {
    label: "Bot facile", about: "Lent à réagir, vise mal et n'esquive pas.",
    think: 0.35, reaction: 0.6, error: 0.22, fireDelay: 1.6, lead: 0,
    dodge: 0, bankShots: false, careful: false, bonusRange: 0,
  },
  moyen: {
    label: "Bot moyen", about: "Vise correctement, esquive parfois et ramasse les bonus proches.",
    think: 0.18, reaction: 0.3, error: 0.1, fireDelay: 0.8, lead: 0.5,
    dodge: 0.35, bankShots: false, careful: true, bonusRange: 6,
  },
  difficile: {
    label: "Bot difficile", about: "Anticipe vos déplacements, esquive souvent et tire par ricochet.",
    think: 0.1, reaction: 0.15, error: 0.04, fireDelay: 0.3, lead: 1,
    dodge: 0.8, bankShots: true, careful: true, bonusRange: 9,
  },
  expert: {
    label: "Bot expert", about: "Réflexes immédiats, tirs précis, esquive tout ce qu'il peut.",
    think: 0.05, reaction: 0.05, error: 0.012, fireDelay: 0, lead: 1,
    dodge: 1, bankShots: true, careful: true, bonusRange: 12,
  },
};

const BOT_RANGE = 190;          // distance à laquelle il cesse d'approcher
const LOOK_STEP = 1 / 60;       // pas de temps de ses prévisions
const DODGE_STEPS = 48;         // prévision d'esquive : 0,8 s
const DODGE_MARGIN = 5;         // marge autour du contact tank/obus
const NOTHING = { turn: 0, drive: 0, fire: false };

const angleDiff = (to, from) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
const dist = (a, b) => span(a.x - b.x, a.y - b.y);

class Bot {
  constructor(id, levelName) {
    this.id = id;
    this.level = LEVELS[levelName];
    this.reset();
  }

  reset() {
    this.time = 0;
    this.thinkIn = 0;
    this.fireWait = 0.3 + this.level.fireDelay * Math.random();
    this.error = this.newError();
    this.history = [];        // positions passées de l'adversaire
    this.noticed = new WeakMap(); // obus -> instant où le bot le remarque
    this.plan = null;
    this.stuckTime = 0;
    this.stuckAt = null;
    this.escape = null;
    this.bankAngle = null;    // ricochet en cours de visée
    this.errorAge = 0;
    this.aimTime = 0;         // temps passé à viser sans tirer
    this.moveUntil = 0;
    this.misses = 0;          // tirs à l'arrêt sans effet
    this.foeArmor = null;
  }

  newError() { // proche d'une loi normale, jamais extrême
    return (Math.random() + Math.random() + Math.random() - 1.5) * this.level.error * 1.4;
  }

  // Appelé à chaque pas de simulation.
  control(me, foe, dt) {
    this.time += dt;
    this.fireWait -= dt;
    this.thinkIn -= dt;
    this.errorAge += dt;
    if (this.errorAge > 1) { this.errorAge = 0; this.error = this.newError(); }
    if (this.thinkIn <= 0 || !this.plan) {
      this.thinkIn = this.level.think;
      this.plan = this.decide(me, foe);
    }
    const input = this.follow(this.plan, me);
    if (input.fire && !this.canFire(me, foe)) input.fire = false;
    if (input.fire) {
      this.fireWait = this.level.fireDelay * (0.7 + Math.random() * 0.6);
      this.error = this.newError();
      this.errorAge = 0;
    }
    this.watchPatience(input, foe, dt);
    this.watchStuck(me, input, dt);
    return input;
  }

  // Traduit un plan en touches pressées.
  follow(plan, me) {
    if (plan.input) return { ...plan.input };
    const diff = angleDiff(plan.angle, me.angle);
    return {
      turn: Math.abs(diff) < 0.02 ? 0 : Math.sign(diff),
      drive: plan.advance && Math.abs(diff) < 0.5 ? 1 : 0,
      fire: plan.fire && Math.abs(diff) < 0.03,
    };
  }

  canFire(me, foe) {
    if (this.fireWait > 0 || me.cooldown > 0) return false;
    if (game.shells.filter(s => s.owner === this.id).length >= SHELL.maxAlive) return false;
    return !this.level.careful || traceShot(me, me.angle, foe) !== "self";
  }

  decide(me, foe) {
    this.history.push({ time: this.time, x: foe.x, y: foe.y });
    if (this.history.length > 40) this.history.shift();

    let plan;
    if (this.escape && this.time < this.escape.until) {
      plan = this.escape;
    } else {
      const shot = this.time < this.moveUntil ? null : this.findShot(me);
      if (shot) {
        plan = {
          angle: shot.angle + this.error,
          advance: shot.direct && dist(me, this.seen()) > BOT_RANGE,
          fire: true,
        };
      } else {
        plan = this.navigate(me, this.chooseGoal(me));
      }
    }
    return this.dodge(me, foe, plan) || plan;
  }

  // ----- Vision -----
  // Adversaire tel que le bot le perçoit, avec son temps de réaction.
  seen() {
    const when = this.time - this.level.reaction;
    let i = this.history.length - 1;
    while (i > 0 && this.history[i].time > when) i--;
    const now = this.history[i], before = this.history[i - 1];
    const dt = before ? now.time - before.time : 1;
    return {
      x: now.x, y: now.y, age: this.time - now.time,
      vx: before ? (now.x - before.x) / dt : 0,
      vy: before ? (now.y - before.y) / dt : 0,
    };
  }

  // ----- Tir -----
  findShot(me) {
    const foe = this.seen();
    const delay = (foe.age + dist(me, foe) / SHELL.speed) * this.level.lead;
    const ahead = {
      x: clamp(foe.x + foe.vx * delay, TANK.radius, W - TANK.radius),
      y: clamp(foe.y + foe.vy * delay, TANK.radius, H - TANK.radius),
    };
    for (const target of [ahead, foe]) {
      const angle = Math.atan2(target.y - me.y, target.x - me.x);
      if (traceShot(me, angle, target) === "foe") return { angle, direct: true };
    }
    if (!this.level.bankShots) return null;

    // On garde le ricochet choisi tant qu'il reste bon : en changer à chaque
    // décision ferait tourner le tank sans fin.
    if (this.bankAngle !== null && sureShot(me, this.bankAngle, foe)) {
      return { angle: this.bankAngle, direct: false };
    }
    this.bankAngle = null;
    // Pas de ligne directe : on essaie les ricochets, en tournant le moins possible.
    for (let i = 0; i <= 36; i++) {
      for (const side of i ? [1, -1] : [1]) {
        const angle = me.angle + side * i * Math.PI / 36;
        if (sureShot(me, angle, foe)) {
          this.bankAngle = angle;
          return { angle, direct: false };
        }
      }
    }
    return null;
  }

  // ----- Déplacement -----
  chooseGoal(me) {
    const reach = this.level.bonusRange * CELL;
    const useful = game.bonuses
      .filter(b => dist(b, me) <= reach && !(b.kind === "repair" && me.hp >= MAX_HP))
      .sort((a, b) => dist(a, me) - dist(b, me));
    return useful[0] || this.seen();
  }

  navigate(me, goal) {
    const path = findPath(me, goal);
    if (path.length < 2) {
      return { angle: Math.atan2(goal.y - me.y, goal.x - me.x), advance: true, fire: false };
    }
    // Brique juste devant : on s'arrête et on la détruit.
    if (path[1].brick) {
      return { angle: Math.atan2(path[1].y - me.y, path[1].x - me.x), advance: false, fire: true };
    }
    // Sinon, on vise le point du chemin le plus lointain accessible en ligne droite.
    let next = path[0];
    for (let i = 1; i < path.length && !path[i].brick; i++) {
      if (!clearWay(me, path[i])) break;
      next = path[i];
    }
    return { angle: Math.atan2(next.y - me.y, next.x - me.x), advance: true, fire: false };
  }

  // Vise à l'arrêt sans jamais pouvoir tirer : mieux vaut changer de place.
  // Même chose s'il répète un tir qui ne touche pas.
  watchPatience(input, foe, dt) {
    const armor = foe.hp + (foe.shield ? 0.5 : 0);
    if (armor !== this.foeArmor || input.drive) this.misses = 0;
    this.foeArmor = armor;
    if (input.fire) this.misses++;

    const waiting = this.plan.fire && !input.drive && !input.fire && this.fireWait <= 0;
    this.aimTime = waiting ? this.aimTime + dt : 0;
    if (this.aimTime > 2 || this.misses >= 4) {
      this.aimTime = 0;
      this.misses = 0;
      this.bankAngle = null;
      this.moveUntil = this.time + 1;
    }
  }

  // Avance sans bouger depuis trop longtemps : petite marche arrière.
  watchStuck(me, input, dt) {
    if (!input.drive || !this.stuckAt || dist(me, this.stuckAt) > 8) {
      this.stuckAt = { x: me.x, y: me.y };
      this.stuckTime = 0;
      return;
    }
    this.stuckTime += dt;
    if (this.stuckTime > 0.8) {
      this.stuckTime = 0;
      this.escape = {
        until: this.time + 0.45,
        input: { turn: Math.random() < 0.5 ? 1 : -1, drive: -input.drive, fire: false },
      };
    }
  }

  // ----- Esquive -----
  dodge(me, foe, plan) {
    const paths = game.shells.filter(s => this.notices(s)).map(s => forecastShell(s, this.id));
    if (!paths.length) return null;
    if (this.danger(me, this.follow(plan, me), paths) > 0) return null;

    let best = null, bestScore = -Infinity;
    for (const drive of [1, -1, 0]) {
      for (const turn of [0, 1, -1]) {
        const score = this.danger(me, { turn, drive }, paths);
        if (score > bestScore) { bestScore = score; best = { turn, drive }; }
      }
    }
    // Riposte pendant l'esquive si le canon est déjà bien orienté.
    const fire = this.level.careful && traceShot(me, me.angle, foe) === "foe";
    return { input: { ...best, fire } };
  }

  notices(shell) {
    if (!this.noticed.has(shell)) {
      const spotted = Math.random() < this.level.dodge;
      this.noticed.set(shell, spotted ? this.time + this.level.reaction : Infinity);
    }
    return this.time >= this.noticed.get(shell);
  }

  // Positif : distance de passage du plus proche obus. Négatif : touché
  // (d'autant plus négatif que l'impact est proche).
  danger(me, input, paths) {
    const ghost = { x: me.x, y: me.y, angle: me.angle };
    const contact = TANK.radius + SHELL.radius + DODGE_MARGIN;
    let closest = 60, steps = 0;
    for (const path of paths) steps = Math.max(steps, path.length); // plus d'obus ensuite
    for (let i = 0; i < steps; i++) {
      ghost.angle += input.turn * TANK.turn * LOOK_STEP;
      if (input.drive) {
        const speed = input.drive > 0 ? TANK.forward : -TANK.reverse;
        ghost.x += Math.cos(ghost.angle) * speed * LOOK_STEP;
        ghost.y += Math.sin(ghost.angle) * speed * LOOK_STEP;
        keepOutOfWalls(ghost);
      }
      for (const path of paths) {
        if (!path[i] || !path[i].harmful) continue;
        const gap = dist(ghost, path[i]) - contact;
        if (gap <= 0) return i - DODGE_STEPS;
        closest = Math.min(closest, gap);
      }
    }
    return closest;
  }
}

// ---------- Prévisions (mêmes règles de rebond que updateShell) ----------
// Avance un obus fictif ; renvoie "fly", "brick" ou "gone".
function stepGhostShell(s) {
  if (s.z !== undefined && (fallShell(s, LOOK_STEP) !== "fly" || s.out)) return "gone";
  for (const [pos, vel] of [["x", "vx"], ["y", "vy"]]) {
    const before = s[pos];
    s[pos] += s[vel] * LOOK_STEP;
    const tile = tileAt(s.x, s.y);
    if (tile === "." || s.z > wallTop(s.x, s.y)) continue;
    if (tile === "b") return "brick";
    s[pos] = before;
    if (s.bounces-- <= 0 || Math.abs(s[vel]) > SHELL.graze * SHELL.speed) return "gone";
    s.bounced = true;
    s[vel] *= -1;
  }
  return "fly";
}

// Que toucherait un tir partant de `me` ? "foe", "self", "brick" ou "gone".
// Même calcul que stepGhostShell, déplié : c'est la fonction la plus appelée du jeu.
function traceShot(me, angle, foe) {
  if (game.heavy) return traceArc(me, angle, foe); // voir conduite.js
  const grid = game.grid, near = TANK.radius ** 2, self = (TANK.radius + SHELL.radius) ** 2;
  let x = me.x, y = me.y, bounces = SHELL.bounces, bounced = false;
  let dx = Math.cos(angle) * SHELL.speed * LOOK_STEP, dy = Math.sin(angle) * SHELL.speed * LOOK_STEP;
  const graze = SHELL.graze * SHELL.speed * LOOK_STEP; // au-delà, l'obus éclate au lieu de ricocher
  let col = Math.floor(x / CELL), row = Math.floor(y / CELL); // case actuelle, toujours libre
  for (;;) {
    x += dx;
    const nextCol = Math.floor(x / CELL);
    if (nextCol !== col) {
      const tile = nextCol < 0 || nextCol >= COLS ? "#" : grid[row][nextCol];
      if (tile === ".") col = nextCol;
      else if (tile === "b") return "brick";
      else {
        x -= dx;
        if (bounces-- <= 0 || Math.abs(dx) > graze) return "gone";
        bounced = true;
        dx = -dx;
      }
    }
    y += dy;
    const nextRow = Math.floor(y / CELL);
    if (nextRow !== row) {
      const tile = nextRow < 0 || nextRow >= ROWS ? "#" : grid[nextRow][col];
      if (tile === ".") row = nextRow;
      else if (tile === "b") return "brick";
      else {
        y -= dy;
        if (bounces-- <= 0 || Math.abs(dy) > graze) return "gone";
        bounced = true;
        dy = -dy;
      }
    }
    const fx = x - foe.x, fy = y - foe.y;
    if (fx * fx + fy * fy < near) return "foe";
    if (bounced && (x - me.x) ** 2 + (y - me.y) ** 2 < self) return "self";
  }
}

// Le tir touche-t-il encore avec un léger écart ? Écarte ceux qui frôlent un coin.
function sureShot(me, angle, foe) {
  return [0, 0.02, -0.02].every(gap => traceShot(me, angle + gap, foe) === "foe");
}

function forecastShell(shell, botId) {
  const s = { ...shell }, path = [];
  while (path.length < DODGE_STEPS && stepGhostShell(s) === "fly") {
    path.push({ x: s.x, y: s.y, harmful: (s.owner !== botId || s.bounced) && !(s.z > TANK_TOP) });
  }
  return path;
}

// ---------- Recherche de chemin (Dijkstra sur les cases) ----------
// Le résultat ne dépend que des murs et des deux cases : on le garde jusqu'à ce
// qu'une brique tombe (updateShell vide alors game.grid.paths).
function findPath(from, to) {
  const cellOf = p => Math.floor(p.y / CELL) * COLS + Math.floor(p.x / CELL);
  const start = cellOf(from), goal = cellOf(to), key = start * COLS * ROWS + goal;
  const known = game.grid.paths || (game.grid.paths = new Map());
  let path = known.get(key);
  if (!path) known.set(key, path = searchPath(start, goal));
  return path;
}

let pathCost = new Int32Array(0), pathPrev = new Int32Array(0);
const pathOpen = [];
const FAR = 1e9;
function searchPath(start, goal) {
  const grid = game.grid;
  if (pathCost.length !== COLS * ROWS) {
    pathCost = new Int32Array(COLS * ROWS);
    pathPrev = new Int32Array(COLS * ROWS);
  }
  pathCost.fill(FAR);
  pathPrev.fill(-1);
  pathOpen.length = 0;
  pathOpen.push(start);
  pathCost[start] = 0;
  while (pathOpen.length) {
    let best = 0;
    for (let i = 1; i < pathOpen.length; i++) if (pathCost[pathOpen[i]] < pathCost[pathOpen[best]]) best = i;
    const cell = pathOpen[best];
    if (cell === goal) break;
    pathOpen.splice(best, 1);
    const x = cell % COLS, y = Math.floor(cell / COLS);
    for (let side = 0; side < 4; side++) { // droite, gauche, bas, haut
      const nx = side === 0 ? x + 1 : side === 1 ? x - 1 : x, ny = side === 2 ? y + 1 : side === 3 ? y - 1 : y;
      if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS || grid[ny][nx] === "#") continue;
      const n = ny * COLS + nx, c = pathCost[cell] + (grid[ny][nx] === "b" ? 4 : 1); // une brique coûte un tir
      if (c >= pathCost[n]) continue;
      pathCost[n] = c;
      pathPrev[n] = cell;
      if (!pathOpen.includes(n)) pathOpen.push(n);
    }
  }
  const path = [];
  if (pathCost[goal] === FAR) return path;
  for (let c = goal; c >= 0; c = pathPrev[c]) {
    const x = c % COLS, y = Math.floor(c / COLS);
    path.push({ x: (x + 0.5) * CELL, y: (y + 0.5) * CELL, brick: grid[y][x] === "b" });
  }
  return path.reverse();
}

// Un tank peut-il aller tout droit de a à b sans toucher de mur ?
const RIM = TANK.radius - 1, RIM_X = [-RIM, RIM, 0, 0, -RIM * 0.7, RIM * 0.7, -RIM * 0.7, RIM * 0.7];
const RIM_Y = [0, 0, -RIM, RIM, -RIM * 0.7, -RIM * 0.7, RIM * 0.7, RIM * 0.7];
function clearWay(a, b) {
  const steps = Math.ceil(dist(a, b) / 6);
  for (let i = 1; i <= steps; i++) {
    const x = a.x + (b.x - a.x) * i / steps, y = a.y + (b.y - a.y) * i / steps;
    for (let k = 0; k < 8; k++) if (tileAt(x + RIM_X[k], y + RIM_Y[k]) !== ".") return false;
  }
  return true;
}
