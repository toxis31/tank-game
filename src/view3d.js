// Affichage 3D. Ce module ne fait que lire l'état de `game` : les règles du jeu
// restent dans game.js, sur un plan. Correspondance : x -> x, y -> z, hauteur -> y.
import * as THREE from "./vendor/three.module.min.js";

const EYE = 25;          // hauteur de l'œil : sous le haut des murs
const HAZE = "#e3cfa6";

const renderer = new THREE.WebGLRenderer({
  canvas: document.getElementById("view"), antialias: true,
});
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false; // une seule fois par image, même en écran partagé
renderer.setScissorTest(true);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(HAZE, 500, 2400);
const camera = new THREE.PerspectiveCamera(60, 1, 1, 5000);

// Plan de coupe des murs, pour la vue à la 3e personne.
const wallCut = new THREE.Plane(new THREE.Vector3(1, 0, 0), 1e6);
renderer.localClippingEnabled = true;

// ---------- Petits outils ----------
function paintTexture(width, height, paint) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  paint(c.getContext("2d"), width, height);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

const lambert = options => new THREE.MeshLambertMaterial(options);

function addMesh(parent, geometry, material, x, y, z) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function speckle(g, w, h, count, colors, grain = 1) {
  for (let i = 0; i < count; i++) {
    g.fillStyle = colors[i % colors.length];
    const s = (1 + Math.random() * 3) * grain;
    g.fillRect(Math.random() * w, Math.random() * h, s, s);
  }
}

// ---------- Décor ----------
let sun, dome, ground, concrete;
function buildScenery() {
  scene.add(new THREE.HemisphereLight("#dfe9f2", "#a98f5e", 1.9));
  sun = new THREE.DirectionalLight("#ffe2b0", 2.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.6;
  scene.add(sun, sun.target);

  // Ciel et reliefs à l'horizon, peints sur un cylindre.
  const sky = paintTexture(2048, 512, (g, w, h) => {
    const gradient = g.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, "#6f9fc0");
    gradient.addColorStop(0.55, "#c5d3cb");
    gradient.addColorStop(0.8, HAZE);
    g.fillStyle = gradient;
    g.fillRect(0, 0, w, h);
    for (const [color, base, height, seed] of [["#cfb287", 418, 46, 1], ["#b8956a", 425, 28, 4]]) {
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(0, h);
      for (let x = 0; x <= w; x += 8) {
        // Des sinus à fréquence entière : le raccord du cylindre est invisible.
        const a = x / w * Math.PI * 2;
        const ridge = Math.sin(a * 3 + seed) + Math.sin(a * 7 + seed * 2) * 0.7 + Math.sin(a * 17) * 0.25;
        g.lineTo(x, base - height * Math.max(0, Math.min(1, ridge)));
      }
      g.lineTo(w, h);
      g.fill();
    }
  });
  dome = new THREE.Mesh(
    new THREE.CylinderGeometry(2600, 2600, 2000, 48, 1, true),
    new THREE.MeshBasicMaterial({ map: sky, side: THREE.BackSide, fog: false }));
  scene.add(dome);
  scene.background = new THREE.Color("#6f9fc0");

  const sand = paintTexture(512, 512, (g, w, h) => {
    g.fillStyle = "#cdbd92";
    g.fillRect(0, 0, w, h);
    speckle(g, w, h, 5000, ["#c2b083", "#d8caa2", "#b9a678", "#d2c49b"]);
  });
  sand.wrapS = sand.wrapT = THREE.RepeatWrapping;
  sand.repeat.set(30, 30);
  ground = addMesh(scene, new THREE.PlaneGeometry(6000, 6000), lambert({ map: sand }), 0, 0, 0);
  ground.rotation.x = -Math.PI / 2;
  ground.castShadow = false;

  // Enceinte en béton
  concrete = lambert({ clippingPlanes: [wallCut], map: paintTexture(512, 64, (g, w, h) => {
    g.fillStyle = "#9c9787";
    g.fillRect(0, 0, w, h);
    speckle(g, w, h, 900, ["#918c7c", "#a7a292"]);
    g.fillStyle = "#6f6b5e";
    for (let x = 0; x < w; x += 64) g.fillRect(x, 0, 2, h);
    g.fillStyle = "#b9b4a2";
    g.fillRect(0, 0, w, 6);
  }) });
}

// Tout ce qui dépend de la taille du terrain ; refait quand elle change.
let fieldKey = "", fieldParts = [], shownTiles = [];
const wallBlocks = {};
function buildField() {
  fieldKey = `${COLS}x${ROWS}`;
  for (const mesh of fieldParts) {
    scene.remove(mesh);
    mesh.geometry.dispose();
    if (mesh.dispose) mesh.dispose();
  }
  dome.position.set(W / 2, 620, H / 2);
  ground.position.set(W / 2, 0, H / 2);
  tracksTexture.dispose(); // le calque a pu changer de taille
  tracksPlane.scale.set(W, H, 1);
  tracksPlane.position.set(W / 2, 0.15, H / 2);
  fieldParts = [
    [W / 2, -6, W + 24, 12], [W / 2, H + 6, W + 24, 12], [-6, H / 2, 12, H], [W + 6, H / 2, 12, H],
  ].map(([x, z, sx, sz]) => addMesh(scene, new THREE.BoxGeometry(sx, BORDER_HEIGHT, sz), concrete, x, BORDER_HEIGHT / 2, z));
  // Tous les murs d'un même type sont dessinés d'un seul coup.
  for (const tile in wallMaterials) {
    const mesh = wallBlocks[tile] = new THREE.InstancedMesh(
      new THREE.BoxGeometry(CELL, WALL_HEIGHT[tile], CELL), wallMaterials[tile], COLS * ROWS);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);
    fieldParts.push(mesh);
  }
  shownTiles = new Array(COLS * ROWS).fill(".");
}

function placeSun(views) {
  const { x, y, r } = shadowSpot(views), k = r / 640, box = sun.shadow.camera;
  sun.position.set(x - 420 * k, 620 * k, y - 520 * k);
  sun.target.position.set(x, 0, y);
  if (box.right === r) return;
  Object.assign(box, { left: -r, right: r, top: 520 * k, bottom: -520 * k, near: 50 * k, far: 1800 * k });
  box.updateProjectionMatrix();
}

// Traces de chenilles : le même calque que stampTracks() remplit.
const tracksTexture = new THREE.CanvasTexture(tracks);
tracksTexture.colorSpace = THREE.SRGBColorSpace;
tracksTexture.anisotropy = 8;
const tracksPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  lambert({ map: tracksTexture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
tracksPlane.rotation.x = -Math.PI / 2;
tracksPlane.receiveShadow = true;
scene.add(tracksPlane);

// ---------- Murs ----------
const wallMaterials = {
  "#": lambert({ clippingPlanes: [wallCut], map: paintTexture(512, 512, g => {
    const w = 128;
    g.scale(4, 4);
    g.fillStyle = "#4b5257";
    g.fillRect(0, 0, w, w);
    g.fillStyle = "#717c83";
    g.fillRect(6, 6, w - 12, w - 12);
    speckle(g, w, w, 1800, ["rgb(40 48 52 / 0.12)", "rgb(255 255 255 / 0.1)"], 0.4);
    g.fillStyle = "#5d676d"; // renforts en croix
    g.fillRect(6, 60, w - 12, 8);
    g.fillRect(60, 6, 8, w - 12);
    g.fillStyle = "rgb(255 255 255 / 0.18)";
    g.fillRect(6, 6, w - 12, 1);
    g.fillRect(6, 60, w - 12, 0.8);
    for (const x of [14, 64, 114]) for (const y of [14, 64, 114]) {
      for (const [r, color] of [[3.4, "#394045"], [2.6, "#8b969d"]]) {
        g.fillStyle = color;
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      }
    }
  }) }),
  b: lambert({ clippingPlanes: [wallCut], map: paintTexture(512, 512, g => {
    const w = 128;
    g.scale(4, 4);
    g.fillStyle = "#8a7560";
    g.fillRect(0, 0, w, w);
    const shades = ["#b0613f", "#a6583a", "#bb6b47", "#9f5236"];
    for (let row = 0; row < 8; row++) {
      for (let col = -1; col < 4; col++) {
        // Décalage d'une demi-brique, avec raccord d'un bloc à l'autre
        g.fillStyle = shades[(row * 3 + (col + 4) % 4 * 5) % 4];
        g.fillRect(col * 32 + (row % 2) * 16 + 1, row * 16 + 1, 30, 14);
      }
    }
    speckle(g, w, w, 3500, ["rgb(60 25 10 / 0.2)", "rgb(255 220 190 / 0.14)"], 0.4);
  }) }),
};

function syncWalls() {
  let changed = false;
  game.grid.forEach((row, y) => row.forEach((tile, x) => {
    if (shownTiles[y * COLS + x] !== tile) { shownTiles[y * COLS + x] = tile; changed = true; }
  }));
  if (!changed) return;
  const place = new THREE.Matrix4();
  for (const tile in wallBlocks) {
    const mesh = wallBlocks[tile];
    mesh.count = 0;
    shownTiles.forEach((shown, i) => {
      if (shown !== tile) return;
      place.setPosition((i % COLS + 0.5) * CELL, WALL_HEIGHT[tile] / 2, (Math.floor(i / COLS) + 0.5) * CELL);
      mesh.setMatrixAt(mesh.count++, place);
    });
    mesh.instanceMatrix.needsUpdate = true;
  }
}

// ---------- Tanks ----------
// Soude les pièces d'un groupe en un seul objet, dessiné d'un coup ; la couleur
// de chaque pièce passe dans ses sommets.
const painted = lambert({ vertexColors: true });
function weld(group) {
  const data = { position: [], normal: [], color: [] };
  for (const part of group.children.filter(child => child.isMesh)) {
    part.updateMatrix();
    const geometry = part.geometry.toNonIndexed().applyMatrix4(part.matrix), { r, g, b } = part.material.color;
    for (const name of ["position", "normal"]) for (const v of geometry.attributes[name].array) data[name].push(v);
    for (let i = 0; i < geometry.attributes.position.count; i++) data.color.push(r, g, b);
    group.remove(part);
  }
  const whole = new THREE.BufferGeometry();
  for (const name in data) whole.setAttribute(name, new THREE.Float32BufferAttribute(data[name], 3));
  addMesh(group, whole, painted, 0, 0, 0);
}

function buildTank(colors) {
  const body = lambert({ color: colors.body }), dark = lambert({ color: colors.dark });
  const light = lambert({ color: colors.light }), rubber = lambert({ color: "#2a2c27" });
  const steel = lambert({ color: "#55594f" });
  const box = (parent, material, sx, sy, sz, x, y, z) =>
    addMesh(parent, new THREE.BoxGeometry(sx, sy, sz), material, x, y, z);

  const hull = new THREE.Group(), turret = new THREE.Group();
  const shell = new THREE.Group(), barrel = new THREE.Group();
  for (const side of [-1, 1]) {
    box(hull, rubber, 34, 6, 8, 0, 5.5, side * 12.5);
    box(hull, rubber, 26, 10, 7.8, 0, 5, side * 12.5);
    box(hull, body, 35, 1.5, 9, 0, 9.8, side * 12.5);
    for (const x of [-11, -3.7, 3.7, 11]) {
      const wheel = addMesh(hull, new THREE.CylinderGeometry(3, 3, 1, 12), steel, x, 4, side * 16.8);
      wheel.rotation.x = Math.PI / 2;
    }
  }
  box(hull, body, 30, 7, 17, 0, 8, 0);
  box(hull, body, 24, 3, 20, -2, 12, 0);
  box(hull, dark, 7, 1, 13, -11, 13.8, 0);
  for (const side of [-1, 1]) box(hull, light, 1.5, 2.2, 3.5, 15.2, 9.5, side * 6);

  addMesh(shell, new THREE.CylinderGeometry(7.5, 9.5, 9, 8), body, -1, 18, 0);
  addMesh(shell, new THREE.CylinderGeometry(3, 3, 1.5, 12), dark, -3, 23, 2);
  box(shell, light, 3, 3, 7, -10, 18, 0);
  addMesh(shell, new THREE.CylinderGeometry(0.25, 0.25, 16, 4), dark, -7, 28, -4);

  const tube = addMesh(barrel, new THREE.CylinderGeometry(1.1, 1.5, 19, 20), dark, 14.5, GUN_HEIGHT, 0);
  const muzzle = addMesh(barrel, new THREE.CylinderGeometry(1.7, 1.7, 4.5, 20), dark, 25, GUN_HEIGHT, 0);
  tube.rotation.z = muzzle.rotation.z = -Math.PI / 2;
  const flash = addMesh(turret, new THREE.IcosahedronGeometry(5, 0),
    new THREE.MeshBasicMaterial({ color: "#ffdf7a" }), 31, GUN_HEIGHT, 0);
  flash.castShadow = flash.visible = false;

  [hull, shell, barrel].forEach(weld);
  barrel.add(flash);
  turret.add(shell, barrel);
  hull.add(turret);
  hull.rotation.order = "YXZ";
  scene.add(hull);
  return { hull, turret, shell, barrel, flash };
}

const models = COLORS.map(colors => {
  const live = buildTank(colors);
  const wreck = buildTank({ body: "#3a3833", dark: "#24231f", light: "#4d4a43" });
  wreck.turret.rotation.set(0.25, 0.8, -0.15);
  wreck.turret.position.set(-3, -2, 4);
  const shield = new THREE.Mesh(
    new THREE.SphereGeometry(28, 24, 16),
    new THREE.MeshBasicMaterial({ color: BONUS_COLORS.shield, transparent: true, opacity: 0.3, depthWrite: false }));
  scene.add(shield);
  return { live, wreck, shield };
});

function syncTanks() {
  game.tanks.forEach((t, i) => {
    const { live, wreck, shield } = models[i], alive = t.hp > 0;
    live.hull.visible = alive;
    wreck.hull.visible = !alive;
    for (const m of [live, wreck]) {
      m.hull.position.set(t.x, 0, t.y);
      m.hull.rotation.y = -t.angle;
      const sway = t.look !== undefined && !calmMotion;
      m.hull.rotation.z = sway ? t.pitch : 0;
      m.hull.rotation.x = sway ? t.roll : 0;
    }
    live.turret.rotation.y = -t.turret;
    poseBarrel(live.barrel, t);
    live.flash.visible = t.recoil > 0.65;
    shield.visible = alive && t.shield;
    shield.position.set(t.x, 12, t.y);
  });
}

// ---------- Obus, bonus, éclats ----------
const shellGeometry = new THREE.CapsuleGeometry(2.6, 6, 4, 10).rotateZ(Math.PI / 2);
const shellMaterials = COLORS.map(c =>
  new THREE.MeshLambertMaterial({ color: c.light, emissive: c.light, emissiveIntensity: 0.6 }));
const shellPool = Array.from({ length: SHELL.maxAlive * 2 }, () =>
  addMesh(scene, shellGeometry, shellMaterials[0], 0, GUN_HEIGHT, 0));

function syncShells() {
  shellPool.forEach((mesh, i) => {
    const s = game.shells[i];
    mesh.visible = !!s;
    if (!s) return;
    const owner = game.tanks[s.owner];
    // Dans le canon, l'obus reste caché jusqu'à la bouche.
    if (!s.bounced && Math.hypot(s.x - owner.x, s.y - owner.y) < 26) mesh.visible = false;
    mesh.material = shellMaterials[s.owner];
    mesh.position.set(s.x, s.z ?? GUN_HEIGHT, s.y);
    mesh.rotation.set(0, -Math.atan2(s.vy, s.vx), Math.atan2(s.vz || 0, span(s.vx, s.vy)), "YZX");
  });
}

const bonusMaterials = {};
for (const kind in BONUS_COLORS) {
  bonusMaterials[kind] = new THREE.SpriteMaterial({
    map: paintTexture(128, 128, g => { g.translate(64, 64); g.scale(3.8, 3.8); paintBonus(g, kind); }),
  });
}
const bonusPool = Array.from({ length: BONUS.most }, () => {
  const sprite = new THREE.Sprite(bonusMaterials.repair);
  const base = addMesh(scene, new THREE.CylinderGeometry(11, 13, 2, 20), lambert({ color: "#f8f3e3" }), 0, 1, 0);
  scene.add(sprite);
  return { sprite, base };
});

function syncBonuses(time) {
  bonusPool.forEach(({ sprite, base }, i) => {
    const b = game.bonuses[i];
    sprite.visible = base.visible = !!b;
    if (!b) return;
    const size = 26 * Math.min(1, b.age * 5);
    sprite.material = bonusMaterials[b.kind];
    sprite.scale.set(size, size, 1);
    sprite.position.set(b.x, 20 + (calmMotion ? 0 : Math.sin(time * 2.5 + b.x) * 2.5), b.y);
    base.position.set(b.x, 1, b.y);
  });
}

const MAX_DEBRIS = 400;
const debris = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), lambert({}), MAX_DEBRIS);
debris.frustumCulled = false;
debris.setColorAt(0, new THREE.Color()); // crée le tampon de couleurs
scene.add(debris);
const dummy = new THREE.Object3D();
const palette = new Map();

function syncDebris() {
  // Un éclat qui frôle la caméra remplirait l'écran : on le réduit à son approche.
  const nearness = p => Math.min(1, ...game.tanks.filter(t => t.hp > 0)
    .map(t => Math.max(0, Math.hypot(p.x - t.x, p.y - t.y) - 14) / 45));
  if (!game.particles.length) { debris.count = 0; return; }
  debris.count = Math.min(MAX_DEBRIS, game.particles.length);
  for (let i = 0; i < debris.count; i++) {
    const p = game.particles[i];
    if (!palette.has(p.color)) palette.set(p.color, new THREE.Color(p.color));
    dummy.position.set(p.x, p.h, p.y);
    dummy.rotation.set(p.life * 9, p.life * 7, 0);
    dummy.scale.setScalar(p.size * 0.75 * Math.min(1, p.life / p.total * 2) * nearness(p));
    dummy.updateMatrix();
    debris.setMatrixAt(i, dummy.matrix);
    debris.setColorAt(i, palette.get(p.color));
  }
  debris.instanceMatrix.needsUpdate = true;
  debris.instanceColor.needsUpdate = true;
}

// ---------- Caméras ----------
function placeCamera(tank, time) {
  wallCut.constant = 1e6; // tous les murs entiers
  if (!tank) { // menu : tour lent au-dessus du terrain
    const a = calmMotion ? 0.9 : time * 0.06;
    camera.position.set(W / 2 + Math.cos(a) * W * 0.67, W * 0.34, H / 2 + Math.sin(a) * W * 0.67);
    camera.lookAt(W / 2, 0, H / 2);
    return;
  }
  const gaze = viewAngle(tank), chase = thirdPerson ? chaseView() : null, at = chase ? cameraAnchor(tank) : tank;
  // Caméra à `back` derrière le tank et `up` de haut, qui regarde un point à `ahead` devant lui.
  const aimCamera = (back, up, ahead, height) => {
    camera.position.set(at.x - Math.cos(gaze) * back, up, at.y - Math.sin(gaze) * back);
    camera.lookAt(at.x + Math.cos(gaze) * ahead, height, at.y + Math.sin(gaze) * ahead);
  };
  if (tank.hp <= 0) { // détruit : la vue s'élève derrière l'épave
    const rise = calmMotion ? 1 : clamp((ROUND_PAUSE - game.timer) / 1.2, 0, 1);
    const from = chase || [1, EYE, 60, EYE], to = [61, EYE + 150, 0, 0];
    aimCamera(...from.map((v, i) => v + (to[i] - v) * rise));
    if (chase) cutWallsBehind(tank, gaze, 15 + 1500 * rise);
    return;
  }
  const shake = calmMotion ? 0 : game.shake * 0.12;
  if (chase) {
    cutWallsBehind(tank, gaze, 15);
    aimCamera(chase[0], chase[1] + (Math.random() - 0.5) * shake, chase[2], chase[3]);
    camera.rotateX((tank.lookLift || 0) * 0.25); // lever la visée relève un peu l'image
    return;
  }
  // Le viseur monte avec le canon, qui cacherait sinon une cible lointaine.
  const eyeHeight = EYE + 35 * Math.tan(Math.max(0, tank.lift || 0));
  camera.position.set(tank.x, eyeHeight + (Math.random() - 0.5) * shake, tank.y);
  camera.rotation.set(tank.lookLift || 0, -gaze - Math.PI / 2 + (Math.random() - 0.5) * shake * 0.01, 0, "YXZ");
}

// Vue à la 3e personne : derrière et au-dessus du tank, qui reste toujours dans le bas
// de l'image, même quand elle est très large (écran partagé, téléphone couché).
const CHASE = { back: 100, up: 78 };
function chaseView() {
  const down = Math.atan((CHASE.up - 8) / CHASE.back) - camera.fov * Math.PI / 360 * 0.62;
  return [CHASE.back, CHASE.up, CHASE.up / Math.tan(down) - CHASE.back, 0];
}

// Les murs ne sont pas dessinés derrière ce plan, à `distance` derrière le tank :
// ils ne cachent donc jamais le tank à la caméra.
function cutWallsBehind(tank, gaze, distance) {
  wallCut.normal.set(Math.cos(gaze), 0, Math.sin(gaze));
  wallCut.constant = distance - tank.x * Math.cos(gaze) - tank.y * Math.sin(gaze);
}

// Point de l'écran où l'obus arriverait : c'est là que se dessine le viseur.
const impact = new THREE.Vector3();
function aimOnScreen(v, gaze, lift = 0, falls = false) {
  const t = v.tank, off = angleDiff(gaze, viewAngle(t));
  if (Math.abs(off) > 0.75) return { x: off > 0 ? v.w - 22 : 22, y: v.h / 2 }; // hors du champ : au bord
  const spot = aimPoint(t, gaze, lift, falls); // voir conduite.js
  camera.updateMatrixWorld();
  impact.set(spot.x, spot.z, spot.y).project(camera);
  return { spot, x: (impact.x + 1) / 2 * v.w, y: thirdPerson || falls ? clamp((1 - impact.y) / 2 * v.h, 12, v.h - 12) : v.h / 2 };
}

function setLens(aspect) {
  // 90° de champ horizontal, sans écraser l'image en écran partagé.
  const vertical = 2 * Math.atan(1 / aspect) * 180 / Math.PI;
  camera.fov = clamp(vertical, 36, 65);
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
}

// ---------- Rendu ----------
let shownWidth = 0, shownHeight = 0, shownVersion = -1;

function render(views, width, height) {
  const time = performance.now() / 1000;
  watchFrame();
  if (width !== shownWidth || height !== shownHeight || graphics.version !== shownVersion) {
    [shownWidth, shownHeight, shownVersion] = [width, height, graphics.version];
    renderer.setPixelRatio(Math.min(devicePixelRatio, graphics.scale / 100 * 1.6));
    const size = SHADOW_SIZE[graphics.shadows];
    sun.castShadow = size > 0;
    if (size && sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    }
    renderer.setSize(width, height, false);
  }
  if (fieldKey !== `${COLS}x${ROWS}`) buildField();
  placeSun(views);
  if (game.tracksChanged) { tracksTexture.needsUpdate = true; game.tracksChanged = false; }
  syncWalls();
  syncTanks();
  syncShells();
  syncBonuses(time);
  syncDebris();
  renderer.shadowMap.needsUpdate = true;

  for (const v of views) {
    const bottom = height - v.y - v.h; // WebGL compte depuis le bas
    renderer.setViewport(v.x, bottom, v.w, v.h);
    renderer.setScissor(v.x, bottom, v.w, v.h);
    setLens(v.w / v.h);
    placeCamera(v.tank, time);
    const alive = v.tank && v.tank.hp > 0, heavy = alive && v.tank.look !== undefined;
    v.aim = alive && (thirdPerson || heavy) ? aimOnScreen(v, gunAngle(v.tank), v.tank.lift, heavy) : null;
    v.look = heavy ? aimOnScreen(v, viewAngle(v.tank), v.tank.lookLift) : null;
    // On ne voit pas sa propre tourelle de l'intérieur, seulement son canon.
    const own = !thirdPerson && v.tank && v.tank.hp > 0 ? models[v.tank.id] : null;
    if (own) own.live.shell.visible = own.shield.visible = false;
    renderer.render(scene, camera);
    if (own) {
      own.live.shell.visible = true;
      own.shield.visible = v.tank.shield;
    }
  }
}

buildScenery();
window.view3d = { render, info: renderer.info };
