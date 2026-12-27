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
  if (graphics.effects === 0 && Math.random() < 0.6) return;
  if (puffs.length >= [140, 380, MAX_PUFFS][graphics.effects]) puffs.shift();
  puffs.push({ x, y, z, vx, vy, vz, life, total: life, size, grow, color, alpha, glow, drag, lift, fire, turn: Math.random() * 6.3, spin: (Math.random() - 0.5) * 1.2 });
}

let flashPower = 0;
function flash(x, y, z, power) {
  flashLight.position.set(x, y, z);
  flashPower = Math.max(flashPower, power);
}

const EFFECTS = {
  shot(x, z, a) {
    const c = Math.cos(a), s = Math.sin(a), mx = x + c * 35, mz = z + s * 35;
    flash(mx + c * 8, GUN_HEIGHT + 6, mz + s * 8, 9000);
    for (let i = 0; i < 7; i++) puff(mx + c * i * 2.6, GUN_HEIGHT, mz + s * i * 2.6, { life: 0.09 + Math.random() * 0.05, size: 13 - i * 1.3, grow: 30, color: [9, 4.6, 1.5], alpha: 0.75, glow: 1 });
    for (let i = 0; i < 12; i++) {
      const v = 25 + Math.random() * 120;
      puff(mx, GUN_HEIGHT, mz, { vx: spray(c * v, 34), vy: spray(6, 14), vz: spray(s * v, 34), life: 0.5 + Math.random() * 0.8, size: 5, grow: 26, color: WHITE, alpha: 0.32, drag: 3.6, lift: 6 });
    }
    for (let i = 0; i < 8; i++) puff(mx + spray(0, 14), 2, mz + spray(0, 14), { vx: spray(c * 22, 50), vy: 5, vz: spray(s * 22, 50), life: 0.7 + Math.random() * 0.5, size: 8, grow: 24, color: DUST, alpha: 0.25, drag: 3 });
  },
  sparks(x, y, z, n) {
    flash(x, y, z, 2500);
    puff(x, y, z, { life: 0.1, size: 17, grow: 40, color: [7, 4.4, 2], alpha: 0.8, glow: 1 });
    for (let i = 0; i < n; i++) puff(x, y, z, { vx: spray(0, 230), vy: Math.random() * 110, vz: spray(0, 230), life: 0.18 + Math.random() * 0.3, size: 1.2, grow: -1.5, color: [12, 6, 1.6], alpha: 1, glow: 1, drag: 1.4, lift: -190 });
  },
  impact(x, y, z, color) {
    for (let i = 0; i < 9; i++) puff(x, y, z, { vx: spray(0, 60), vy: 6 + Math.random() * 28, vz: spray(0, 60), life: 0.6 + Math.random() * 0.7, size: 6, grow: 24, color, alpha: 0.42, drag: 2.6 });
  },
  collapse(x, z) {
    for (let i = 0; i < 34; i++) puff(spray(x, 40), Math.random() * 36, spray(z, 40), { vx: spray(0, 56), vy: spray(6, 24), vz: spray(0, 56), life: 0.9 + Math.random() * 1.5, size: 13, grow: 24, color: i % 3 ? BRICK : DUST, alpha: 0.42, drag: 1.9 });
  },
  explosion(x, z) {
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

// ---------- Ce qui se passe dans la partie ----------
const watched = new Map();  // obus en vol -> dernière position connue
const health = [null, null], due = { dust: [0, 0], fire: [0, 0], trail: 0 };
function watchGame(dt) {
  const flying = new Set(game.shells);
  for (const s of game.shells) {
    const seen = watched.get(s);
    if (!seen) { if (game.tanks[s.owner]) EFFECTS.shot(game.tanks[s.owner].x, game.tanks[s.owner].y, Math.atan2(s.vy, s.vx)); }
    else if (s.bounced && !seen.bounced) EFFECTS.sparks(s.x, GUN_HEIGHT, s.y, 16);
    watched.set(s, { x: s.x, y: s.y, bounced: s.bounced });
  }
  for (const [s, seen] of watched) {
    if (flying.has(s)) continue;
    watched.delete(s);
    if (game.state === "play" || game.state === "roundEnd") {
      const x = seen.x, y = seen.y, near = game.tanks.some(t => Math.hypot(t.x - x, t.y - y) < 34);
      EFFECTS.sparks(x, GUN_HEIGHT, y, near ? 34 : 14);
      EFFECTS.impact(x, GUN_HEIGHT, y, near ? SOOT : DUST);
    }
  }
  due.trail -= dt;
  if (due.trail <= 0) {
    due.trail = 0.022;
    for (const s of game.shells) puff(s.x, GUN_HEIGHT, s.y, { life: 0.5, size: 2.4, grow: 9, color: WHITE, alpha: 0.2 });
  }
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
const shellPool = Array.from({ length: SHELL.maxAlive * 2 }, () => {
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(1.1, 6, 4, 8).rotateZ(Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 5, 2) }));
  scene.add(mesh);
  return mesh;
});
const TRACER = [new THREE.Color(2.2, 8, 7), new THREE.Color(10, 3.6, 1.6)];
function syncShells() {
  shellPool.forEach((mesh, i) => {
    const s = game.shells[i];
    mesh.visible = !!s;
    if (!s) return;
    const owner = game.tanks[s.owner];
    if (!s.bounced && Math.hypot(s.x - owner.x, s.y - owner.y) < 33) mesh.visible = false; // encore dans le canon
    mesh.material.color.copy(TRACER[s.owner]);
    mesh.position.set(s.x, GUN_HEIGHT, s.y);
    mesh.rotation.y = -Math.atan2(s.vy, s.vx);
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
const bonusPool = Array.from({ length: BONUS.max }, () => {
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
