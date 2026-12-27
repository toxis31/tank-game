// ---------- Fumée, feu, poussière, étincelles ----------
// Un seul lot de carrés tournés vers la caméra. `glow` : 1 pour la lumière, 0 pour la fumée.
const MAX_PUFFS = 700, puffs = [];
const puffTexture = (() => {
  const size = 128, billow = fbm(size, 4, 4), data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, d = Math.hypot(x - 63.5, y - 63.5) / 63.5;
    const a = smooth(1, 0.15, d + (billow[i] - 0.5) * 0.75) * smooth(1, 0.8, d);
    data.set([255, 255 * (0.55 + billow[i] * 0.45), 255, a * 255], i * 4); // vert : relief de la fumée
  }
  return dataTexture(data, size);
})();
const puffMesh = (() => {
  const g = new THREE.InstancedBufferGeometry(), quad = new THREE.PlaneGeometry(1, 1);
  g.index = quad.index;
  g.attributes.position = quad.attributes.position;
  g.attributes.uv = quad.attributes.uv;
  for (const [name, n] of [["spot", 4], ["tint", 4], ["spin", 2]]) {
    g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS * n), n).setUsage(THREE.DynamicDrawUsage));
  }
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: { map: { value: puffTexture } },
    vertexShader: `
      attribute vec4 spot, tint; attribute vec2 spin; varying vec2 u; varying vec4 c; varying float glow;
      void main() {
        u = uv; c = tint; glow = spin.y;
        vec4 m = viewMatrix * vec4(spot.xyz, 1.0);
        float s = sin(spin.x), k = cos(spin.x);
        m.xy += mat2(k, s, -s, k) * position.xy * spot.w;
        c.a *= smoothstep(8.0, 45.0, -m.z); // s'efface devant l'œil
        gl_Position = projectionMatrix * m;
      }`,
    fragmentShader: `
      uniform sampler2D map; varying vec2 u; varying vec4 c; varying float glow;
      void main() {
        vec4 t = texture2D(map, u);
        float a = t.a * c.a;
        if (a < 0.004) discard;
        gl_FragColor = vec4(c.rgb * mix(t.g * (0.75 + 0.4 * u.y), 1.0, glow) * a, a * (1.0 - glow));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  scene.add(mesh);
  return mesh;
})();

const SMOKE = [0.34, 0.31, 0.28], DUST = [0.5, 0.39, 0.26], SOOT = [0.045, 0.042, 0.04], BRICK = [0.36, 0.2, 0.14], WHITE = [0.6, 0.57, 0.52];
const spray = (v, s) => v + (Math.random() - 0.5) * s;
function puff(x, y, z, { vx = 0, vy = 0, vz = 0, life = 1, size = 8, grow = 10, color = SMOKE, alpha = 0.5, glow = 0, drag = 2, lift = 0, fire = false }) {
  if (graphics.effects === 0 && !glow && Math.random() < 0.6) return;
  if (puffs.length >= [140, 380, MAX_PUFFS][graphics.effects]) puffs.shift();
  puffs.push({ x, y, z, vx, vy, vz, life, total: life, size, grow, color, alpha, glow, drag, lift, fire, turn: Math.random() * 6.3, spin: (Math.random() - 0.5) * 1.2 });
}

let flashPower = 0;
function flash(x, y, z, power) {
  flashLight.position.set(x, y, z);
  flashPower = Math.max(flashPower, power);
}

const EFFECTS = {
  shot(x, z, a, owner) {
    const up = Math.tan(game.tanks[owner].lift || 0), my = GUN_HEIGHT + 35 * up;
    const own = Math.min(...(game.bots[1] ? [game.tanks[0]] : game.tanks).map(t => Math.hypot(t.x - x, t.y - z))) < 25;
    playSound(own && !thirdPerson ? "cannon" : "shot", x, z);
    if (own) playSound("breech", x, z, { power: 0.4, wait: 0.28 });
    ejectCase(owner);
    const c = Math.cos(a), s = Math.sin(a), mx = x + c * 35, mz = z + s * 35;
    flash(mx + c * 8, my + 6, mz + s * 8, 9000);
    for (let i = 0; i < 7; i++) puff(mx + c * i * 2.6, my + up * i * 2.6, mz + s * i * 2.6, { life: 0.09 + Math.random() * 0.05, size: 13 - i * 1.3, grow: 30, color: [9, 4.6, 1.5], alpha: 0.75, glow: 1 });
    for (let i = 0; i < 12; i++) {
      const v = 25 + Math.random() * 120;
      puff(mx, my, mz, { vx: spray(c * v, 34), vy: spray(6 + up * v, 14), vz: spray(s * v, 34), life: 0.5 + Math.random() * 0.8, size: 5, grow: 26, color: WHITE, alpha: 0.32, drag: 3.6, lift: 6 });
    }
    for (let i = 0; i < 8; i++) puff(mx + spray(0, 14), 2, mz + spray(0, 14), { vx: spray(c * 22, 50), vy: 5, vz: spray(s * 22, 50), life: 0.7 + Math.random() * 0.5, size: 8, grow: 24, color: DUST, alpha: 0.25, drag: 3 });
    for (const side of [-1, 1]) for (let i = 0; i < 5; i++) { // frein de bouche : deux jets sur les côtés
      const v = 60 + i * 26;
      puff(mx - c * 3, my, mz - s * 3, { vx: -s * side * v - c * 14, vy: spray(2, 8), vz: c * side * v - s * 14, life: 0.28 + Math.random() * 0.35, size: 5, grow: 30, color: i < 2 ? [5, 2.6, 0.9] : WHITE, alpha: 0.4, glow: i < 2 ? 0.8 : 0, drag: 5 });
    }
  },
  sparks(x, y, z, n) {
    flash(x, y, z, 2500);
    puff(x, y, z, { life: 0.1, size: 17, grow: 40, color: [7, 4.4, 2], alpha: 0.8, glow: 1 });
    for (let i = 0; i < n; i++) puff(x, y, z, { vx: spray(0, 230), vy: Math.random() * 110, vz: spray(0, 230), life: 0.18 + Math.random() * 0.3, size: 1.2, grow: -1.5, color: [12, 6, 1.6], alpha: 1, glow: 1, drag: 1.4, lift: -190 });
  },
  // Obus qui éclate : éclair, gerbe d'étincelles et de poussière dans l'axe (nx, nz) du mur
  burstOn(x, y, z, nx, nz, color) {
    flash(x + nx * 8, y, z + nz * 8, 14000);
    for (let i = 0; i < 5; i++) puff(x + nx * i * 2, y, z + nz * i * 2, { life: 0.1 + Math.random() * 0.06, size: 12, grow: 60, color: [9, 4.2, 1.2], alpha: 0.75, glow: 1 });
    for (let i = 0; i < 26; i++) { const v = 60 + Math.random() * 260; puff(x, y, z, { vx: nx * v + spray(0, 190), vy: spray(50, 180), vz: nz * v + spray(0, 190), life: 0.2 + Math.random() * 0.4, size: 1.1, grow: -1.2, color: [12, 6, 1.6], alpha: 1, glow: 1, drag: 1.6, lift: -200 }); }
    for (let i = 0; i < 14; i++) { const v = 20 + Math.random() * 90; puff(x, y, z, { vx: nx * v + spray(0, 50), vy: spray(16, 34), vz: nz * v + spray(0, 50), life: 0.7 + Math.random() * 1.1, size: 7, grow: 26, color: i % 3 ? color : SOOT, alpha: 0.45, drag: 2.8 }); }
  },
  impact(x, y, z, color) {
    for (let i = 0; i < 9; i++) puff(x, y, z, { vx: spray(0, 60), vy: 6 + Math.random() * 28, vz: spray(0, 60), life: 0.6 + Math.random() * 0.7, size: 6, grow: 24, color, alpha: 0.42, drag: 2.6 });
  },
  // Obus tombé au sol : gerbe de terre, plus haute que large
  dirt(x, z) {
    EFFECTS.burstOn(x, 3, z, 0, 0, DUST);
    for (let i = 0; i < 22; i++) puff(spray(x, 8), 3, spray(z, 8), { vx: spray(0, 55), vy: 40 + Math.random() * 120, vz: spray(0, 55), life: 0.5 + Math.random() * 0.9, size: 5, grow: 20, color: i % 4 ? DUST : SOOT, alpha: 0.5, drag: 1.5, lift: -130 });
  },
  collapse(x, z) {
    playSound("collapse", x, z);
    playSound("blast", x, z, { power: 0.8 });
    flash(x, GUN_HEIGHT, z, 12000);
    for (let i = 0; i < 34; i++) puff(spray(x, 40), Math.random() * 36, spray(z, 40), { vx: spray(0, 56), vy: spray(6, 24), vz: spray(0, 56), life: 0.9 + Math.random() * 1.5, size: 13, grow: 24, color: i % 3 ? BRICK : DUST, alpha: 0.42, drag: 1.9 });
  },
  explosion(x, z) {
    playSound("explosion", x, z, { power: 1.3 });
    flash(x, 34, z, 60000);
    for (let i = 0; i < 26; i++) {
      const a = Math.random() * 6.3, v = 25 + Math.random() * 95;
      puff(x, 14, z, { vx: Math.cos(a) * v, vy: 20 + Math.random() * 90, vz: Math.sin(a) * v, life: 0.4 + Math.random() * 0.55, size: 16, grow: 50, color: [7, 2.6, 0.6], alpha: 0.8, glow: 0.85, drag: 2.6, fire: true });
    }
    for (let i = 0; i < 30; i++) puff(spray(x, 20), 12, spray(z, 20), { vx: spray(0, 90), vy: 25 + Math.random() * 60, vz: spray(0, 90), life: 1.6 + Math.random() * 1.6, size: 16, grow: 30, color: SOOT, alpha: 0.62, drag: 1.7, lift: 10 });
    for (let i = 0; i < 24; i++) { const a = i / 24 * 6.3; puff(x, 3, z, { vx: Math.cos(a) * 170, vy: 4, vz: Math.sin(a) * 170, life: 0.9, size: 12, grow: 34, color: DUST, alpha: 0.36, drag: 3.4 }); }
    EFFECTS.sparks(x, 16, z, 40);
  },
};

// ---------- Marques d'impact et douilles ----------
const markTexture = (() => { // trou noirci, métal ou béton éclaté autour
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const burn = g.createRadialGradient(64, 64, 6, 64, 64, 62);
  burn.addColorStop(0, "rgb(8 7 6 / 1)");
  burn.addColorStop(0.3, "rgb(20 16 13 / 0.85)");
  burn.addColorStop(1, "rgb(30 24 20 / 0)");
  g.fillStyle = burn;
  g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 46; i++) {
    const turn = rnd() * 6.3, from = 9 + rnd() * 6, to = from + 6 + rnd() * 30;
    g.strokeStyle = i % 3 ? "rgb(12 10 9 / 0.5)" : "rgb(170 160 145 / 0.5)";
    g.lineWidth = 0.6 + rnd() * 1.6;
    g.beginPath();
    g.moveTo(64 + Math.cos(turn) * from, 64 + Math.sin(turn) * from);
    g.lineTo(64 + Math.cos(turn) * to, 64 + Math.sin(turn) * to);
    g.stroke();
  }
  g.fillStyle = "#050404";
  g.beginPath();
  g.arc(64, 64, 9, 0, 7);
  g.fill();
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
})();
const MAX_MARKS = 60, MAX_CASES = 16;
const marks = instances(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({
  map: markTexture, transparent: true, depthWrite: false, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -4, clippingPlanes: [wallCut],
}), MAX_MARKS, false);
marks.count = 0;
marks.renderOrder = 3;
let markCount = 0, markRound = 0;
function addMark(x, y, z, nx, nz, size) {
  const i = markCount++ % MAX_MARKS;
  put(marks, i, x + nx * 0.25, y, z + nz * 0.25, 0, Math.atan2(nx, nz), rnd() * 6.3, size);
  showMarks();
}
function addCrater(x, z) {
  put(marks, markCount++ % MAX_MARKS, x, 0.35, z, -Math.PI / 2, 0, rnd() * 6.3, 26 + Math.random() * 10);
  showMarks();
}
function showMarks() {
  marks.count = Math.min(MAX_MARKS, markCount);
  marks.instanceMatrix.needsUpdate = true;
}

const cases = instances(new THREE.CylinderGeometry(0.65, 0.75, 4, 10).rotateZ(Math.PI / 2), new THREE.MeshStandardMaterial({ color: "#b98a3c", metalness: 0.9, roughness: 0.35 }), MAX_CASES);
cases.count = 0;
const brass = [];
function ejectCase(owner) { // la douille sort par l'arrière de la tourelle
  const t = game.tanks[owner], a = gunAngle(t);
  brass.push({ x: t.x - Math.cos(a) * 13, y: 20, z: t.y - Math.sin(a) * 13, vx: spray(-Math.cos(a) * 26 - Math.sin(a) * 34, 16), vy: 34, vz: spray(-Math.sin(a) * 26 + Math.cos(a) * 34, 16), roll: Math.random() * 6, turn: Math.random() * 6, spin: 9 + Math.random() * 8 });
  if (brass.length > MAX_CASES) brass.shift();
}
function updateCases(dt) {
  if (markRound !== game.round) { markRound = game.round; markCount = marks.count = brass.length = 0; } // nouveau terrain
  brass.forEach((b, i) => {
    if (b.spin) {
      b.vy -= 190 * dt;
      b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
      b.roll += b.spin * dt;
      if (b.y < 0.9) {
        b.y = 0.9;
        if (b.vy > -16) { b.spin = 0; b.roll = 0; }
        b.vy *= -0.32; b.vx *= 0.5; b.vz *= 0.5;
      }
    }
    put(cases, i, b.x, b.y, b.z, 0, b.turn, b.roll);
  });
  cases.count = brass.length;
  cases.instanceMatrix.needsUpdate = true;
}

// ---------- Ce qui se passe dans la partie ----------
const watched = new Map();  // obus en vol -> dernière position connue
const health = [null, null], fired = new WeakMap(), due = { dust: [0, 0], fire: [0, 0] };

// Un obus a disparu : on prolonge un peu sa course pour trouver ce qu'il a touché.
function shellEnd({ x, y, z = GUN_HEIGHT, vx, vy, vz }, steps = 5) {
  const speed = Math.hypot(vx, vy) || 1, stepX = vx / speed * 2, stepY = vy / speed * 2, dt = 2 / speed;
  for (let i = 0; i < steps; i++) {
    const foe = game.tanks.find(t => z < TANK_TOP + 4 && Math.hypot(t.x - x, t.y - y) < TANK.radius + SHELL.radius + 2 && t.hurt > HURT_TIME - 0.2);
    if (foe) {
      EFFECTS.burstOn(x, clamp(z, 6, 22), y, -vx / speed, -vy / speed, SOOT);
      playSound("armor", x, y, { power: 1.2 });
      return;
    }
    if (vz !== undefined) { z += vz * dt; vz -= GRAVITY * dt; }
    const out = outside(x, y);
    if (z <= 0) {
      EFFECTS.dirt(x, y);
      if (!out) addCrater(x, y);
      playSound("ground", x, y);
      return;
    }
    if (!out && z < wallTop(x, y)) { // tombé sur le dessus d'un mur
      EFFECTS.burstOn(x, wallTop(x, y), y, 0, 0, DUST);
      playSound("steel", x, y);
      return;
    }
    const blocked = (px, py) => !out && z < wallTop(px, py);
    const alongX = blocked(x + stepX, y), alongY = !alongX && blocked(x + stepX, y + stepY);
    if (alongX || alongY) {
      const nx = alongX ? -Math.sign(stepX) : 0, nz = alongY ? -Math.sign(stepY) : 0;
      EFFECTS.burstOn(x, z, y, nx, nz, DUST);
      addMark(alongX ? Math.round((x + stepX) / CELL) * CELL : x, z, alongY ? Math.round((y + stepY) / CELL) * CELL : y, nx, nz, 13 + Math.random() * 5);
      playSound(outside(x + stepX, y + stepY) ? "blast" : "steel", x, y);
      return;
    }
    x += stepX;
    y += stepY;
  } // rien : une brique vient de tomber (voir collapse) ou la manche est finie
}

function ricochet({ x, y, z = GUN_HEIGHT }) {
  EFFECTS.sparks(x, z, y, 24);
  EFFECTS.impact(x, z, y, DUST);
  playSound("ricochet", x, y);
}

function watchGame(dt) {
  const flying = new Set(game.shells);
  game.tanks.forEach((t, i) => {
    if (t.shots === (fired.get(t) || 0)) return;
    fired.set(t, t.shots);
    const a = gunAngle(t);
    EFFECTS.shot(t.x, t.y, a, i);
    // À bout portant, l'obus peut déjà avoir touché avant la première image.
    if (!game.shells.some(s => s.owner === i && !watched.has(s))) {
      const shell = { x: t.x, y: t.y, vx: Math.cos(a) * SHELL.speed, vy: Math.sin(a) * SHELL.speed };
      if (game.heavy) liftShell(shell, t.lift);
      shellEnd(shell, 55);
    }
  });
  for (const s of game.shells) {
    const z = s.z ?? GUN_HEIGHT, seen = watched.get(s) || { x: s.x, y: s.y, z, age: 0, near: false };
    if (s.bounced && !seen.bounced) ricochet(s);
    // Fine traînée de vapeur, régulière quelle que soit la vitesse d'affichage
    const gone = Math.hypot(s.x - seen.x, s.y - seen.y), owner = game.tanks[s.owner];
    for (let d = 0; d < gone; d += 13) {
      const x = mix(s.x, seen.x, d / gone), y = mix(s.y, seen.y, d / gone);
      if (Math.hypot(x - owner.x, y - owner.y) > 36) puff(x, mix(z, seen.z, d / gone), y, { life: 0.35, size: 1.6, grow: 8, color: WHITE, alpha: 0.13 });
    }
    const listener = game.tanks[0];
    if (!seen.near && z < 70 && s.owner !== 0 && listener.hp > 0 && Math.hypot(s.x - listener.x, s.y - listener.y) < 85) { seen.near = true; playSound("flyby", s.x, s.y, { power: 0.7 }); }
    watched.set(s, { x: s.x, y: s.y, z, bounced: s.bounced, near: seen.near, age: seen.age + dt });
  }
  for (const [s, seen] of watched) {
    if (flying.has(s)) continue;
    watched.delete(s);
    if (game.state !== "play" && game.state !== "roundEnd") continue;
    if (s.bounced && !seen.bounced) ricochet(s); // rebond puis chute entre deux images
    shellEnd(s);
  }
  updateCases(dt);
  game.tanks.forEach((t, i) => {
    if (health[i] > 0 && t.hp <= 0) EFFECTS.explosion(t.x, t.y);
    health[i] = t.hp;
    const { live } = models[i], c = Math.cos(t.angle), s = Math.sin(t.angle);
    if (t.hp > 0) {
      due.dust[i] -= dt * Math.min(1, Math.abs(live.speed) / 60);
      if (due.dust[i] <= 0) { // poussière derrière les chenilles, fumée d'échappement
        due.dust[i] = 0.045;
        const back = live.speed > 0 ? -17 : 17, side = Math.random() < 0.5 ? -10 : 10;
        puff(t.x + c * back - s * side, 2, t.y + s * back + c * side, { vx: spray(0, 16), vy: 7, vz: spray(0, 16), life: 0.8 + Math.random() * 0.7, size: 5, grow: 17, color: DUST, alpha: 0.24, drag: 1.6 });
        puff(t.x - c * 20, 10, t.y - s * 20, { vx: -c * 14, vy: 9, vz: -s * 14, life: 0.7, size: 2.5, grow: 10, color: SOOT, alpha: 0.13 });
      }
    } else {
      due.fire[i] -= dt;
      if (due.fire[i] <= 0) { // l'épave brûle
        due.fire[i] = 0.05;
        puff(spray(t.x, 12), 18, spray(t.y, 12), { vy: 26, life: 0.45, size: 9, grow: 4, color: [6, 2.1, 0.45], alpha: 0.6, glow: 0.9, fire: true });
        puff(spray(t.x, 10), 26, spray(t.y, 10), { vx: 9, vy: 34, vz: 5, life: 2.6, size: 9, grow: 17, color: SOOT, alpha: 0.42, drag: 0.4 });
        flash(t.x, 30, t.y, 2600 + Math.random() * 1600);
      }
    }
  });
}

function updatePuffs(dt) {
  for (let i = puffs.length - 1; i >= 0; i--) {
    const p = puffs[i];
    p.life -= dt;
    if (p.life <= 0) { puffs[i] = puffs[puffs.length - 1]; puffs.pop(); continue; }
    const k = Math.exp(-p.drag * dt);
    p.vx *= k; p.vz *= k;
    p.vy = p.vy * k + p.lift * dt;
    p.x += p.vx * dt; p.y = Math.max(1, p.y + p.vy * dt); p.z += p.vz * dt;
    p.size = Math.max(0.3, p.size + p.grow * dt * k);
    p.turn += p.spin * dt;
  }
  flashPower *= Math.exp(-dt * 16);
  flashLight.intensity = flashPower;
}

const eye = new THREE.Vector3();
function showPuffs() { // de la plus lointaine à la plus proche, pour chaque caméra
  camera.getWorldPosition(eye);
  for (const p of puffs) p.far = (p.x - eye.x) ** 2 + (p.y - eye.y) ** 2 + (p.z - eye.z) ** 2;
  puffs.sort((a, b) => b.far - a.far);
  const { spot, tint, spin } = puffMesh.geometry.attributes;
  puffs.forEach((p, i) => {
    const left = p.life / p.total, fade = p.alpha * Math.min(1, left * 1.7) * Math.min(1, (1 - left) * 14 + 0.25), cool = p.fire ? 0.25 + left * 0.75 : 1;
    spot.setXYZW(i, p.x, p.y, p.z, p.size);
    tint.setXYZW(i, p.color[0] * cool, p.color[1] * cool * cool, p.color[2] * cool * cool, fade);
    spin.setXY(i, p.turn, p.glow * (p.fire ? left : 1));
  });
  spot.needsUpdate = tint.needsUpdate = spin.needsUpdate = true;
  puffMesh.geometry.instanceCount = puffs.length;
}

// ---------- Obus, bonus, éclats ----------
// L'obus : ogive d'acier, ceinture de cuivre, et le traceur qui brûle derrière lui.
const shellShape = (() => {
  const paint = (points, color) => {
    const g = new THREE.LatheGeometry(points.map(q => new THREE.Vector2(...q)), 14).rotateZ(-Math.PI / 2).toNonIndexed(), c = new THREE.Color(color), data = [];
    for (let i = 0; i < g.attributes.position.count; i++) data.push(c.r, c.g, c.b);
    g.setAttribute("color", new THREE.Float32BufferAttribute(data, 3));
    return g;
  };
  const parts = [paint([[0, -3.4], [1, -3.4], [1.1, -2.6]], "#2b2926"), paint([[1.18, -2.6], [1.18, -1.9]], "#b5713a"), paint([[1.1, -1.9], [1.1, 0.6], [0.95, 1.9], [0.6, 3.1], [0, 4.2]], "#6b6a63")];
  const whole = new THREE.BufferGeometry();
  for (const [name, n] of [["position", 3], ["normal", 3], ["color", 3]]) whole.setAttribute(name, new THREE.Float32BufferAttribute(parts.flatMap(g => [...g.attributes[name].array]), n));
  return whole;
})();
const streakShape = new THREE.ConeGeometry(0.75, 1, 8, 1, true).rotateZ(Math.PI / 2).translate(-0.5, 0, 0); // pointe vers l'arrière
const shellSteel = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.75, roughness: 0.35 });
const TRACER = [new THREE.Color(0.9, 3.4, 3), new THREE.Color(4.4, 1.5, 0.6)];
const streakMaterials = TRACER.map(color => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
const shellPool = Array.from({ length: SHELL.maxAlive * 2 }, () => {
  const mesh = new THREE.Mesh(shellShape, shellSteel), streak = new THREE.Mesh(streakShape, streakMaterials[0]);
  streak.position.x = -3;
  mesh.add(streak);
  mesh.castShadow = true;
  mesh.rotation.order = "YZX";
  scene.add(mesh);
  return { mesh, streak };
});
function syncShells() {
  shellPool.forEach(({ mesh, streak }, i) => {
    const s = game.shells[i];
    mesh.visible = !!s;
    if (!s) return;
    const owner = game.tanks[s.owner], out = Math.hypot(s.x - owner.x, s.y - owner.y), age = (watched.get(s) || { age: 0 }).age;
    if (!s.bounced && out < 33) mesh.visible = false; // encore dans le canon
    mesh.position.set(s.x, s.z ?? GUN_HEIGHT, s.y);
    mesh.rotation.set(calmMotion ? 0 : age * 60, -Math.atan2(s.vy, s.vx), Math.atan2(s.vz || 0, span(s.vx, s.vy))); // tourne sur lui-même, suit sa trajectoire
    streak.material = streakMaterials[s.owner];
    streak.scale.x = s.bounced ? 14 : Math.min(SHELL.speed / 18, out - 30);
  });
}

// Caisses de ravitaillement ; la pastille au-dessus garde le dessin du radar.
const crateFaces = {};
for (const kind in BONUS_COLORS) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  for (let k = 0; k < 5; k++) { // planches
    g.fillStyle = `hsl(${32 + rnd() * 8} ${30 + rnd() * 10}% ${27 + rnd() * 10}%)`;
    g.fillRect(0, k * 26, 128, 25);
    g.fillStyle = "rgb(20 12 5 / 0.25)";
    for (let i = 0; i < 26; i++) g.fillRect(rnd() * 128, k * 26 + rnd() * 25, 10 + rnd() * 40, 0.8);
  }
  g.fillStyle = "#3b3a34";
  g.fillRect(0, 0, 10, 128); g.fillRect(118, 0, 10, 128);
  g.fillStyle = BONUS_COLORS[kind];
  g.fillRect(10, 47, 108, 34);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const icon = document.createElement("canvas");
  icon.width = icon.height = 128;
  const pen = icon.getContext("2d");
  pen.translate(64, 64);
  pen.scale(3.8, 3.8);
  paintBonus(pen, kind);
  const sign = new THREE.CanvasTexture(icon);
  sign.colorSpace = THREE.SRGBColorSpace;
  crateFaces[kind] = { crate: new THREE.MeshStandardMaterial({ map, roughness: 0.85 }), sign: new THREE.SpriteMaterial({ map: sign }) };
}
const bonusPool = Array.from({ length: BONUS.most }, () => {
  const crate = new THREE.Mesh(new THREE.BoxGeometry(18, 12, 13), crateFaces.repair.crate), sign = new THREE.Sprite(crateFaces.repair.sign);
  crate.castShadow = crate.receiveShadow = true;
  scene.add(crate, sign);
  return { crate, sign };
});
function syncBonuses(time) {
  bonusPool.forEach(({ crate, sign }, i) => {
    const b = game.bonuses[i];
    crate.visible = sign.visible = !!b;
    if (!b) return;
    const drop = calmMotion ? 0 : Math.max(0, 1 - b.age * 2) ** 2 * 60; // elle tombe du ciel
    crate.material = crateFaces[b.kind].crate;
    sign.material = crateFaces[b.kind].sign;
    crate.position.set(b.x, 6 + drop, b.y);
    crate.rotation.y = b.x * 0.7;
    sign.position.set(b.x, 25 + drop + (calmMotion ? 0 : Math.sin(time * 2.5 + b.x) * 1.2), b.y);
    sign.scale.setScalar(12);
  });
}

const MAX_DEBRIS = 400;
const debris = instances(rockGeometry(0), new THREE.MeshStandardMaterial({ roughness: 0.9 }), MAX_DEBRIS);
debris.setColorAt(0, new THREE.Color()); // crée le tampon de couleurs
const palette = new Map();
function syncDebris() {
  // Un éclat qui frôle la caméra remplirait l'écran : on le réduit à son approche.
  const nearness = p => Math.min(1, ...game.tanks.filter(t => t.hp > 0).map(t => Math.max(0, Math.hypot(p.x - t.x, p.y - t.y) - 14) / 45));
  debris.count = Math.min(MAX_DEBRIS, game.particles.length);
  for (let i = 0; i < debris.count; i++) {
    const p = game.particles[i];
    if (!palette.has(p.color)) palette.set(p.color, new THREE.Color(p.color).lerp(new THREE.Color("#2b2621"), 0.45));
    put(debris, i, p.x, p.h, p.y, p.life * 9, p.life * 7, 0, Math.max(0.001, p.size * 0.42 * Math.min(1, p.life / p.total * 2) * nearness(p)));
    debris.setColorAt(i, palette.get(p.color));
  }
  if (!debris.count) return;
  debris.instanceMatrix.needsUpdate = true;
  debris.instanceColor.needsUpdate = true;
}
