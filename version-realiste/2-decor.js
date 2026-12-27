// ---------- Scène, ciel et lumière ----------
const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("view"), antialias: graphics.effects === 0, powerPreference: "high-performance" });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false; // une seule fois par image, même en écran partagé
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
renderer.localClippingEnabled = true;

const extras = []; // petits décors, cachés quand les effets sont réduits
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(HAZE, 150, 4300);
const camera = new THREE.PerspectiveCamera(60, 1, 1, 9000);

// Plan de coupe des murs, pour la vue à la 3e personne.
const wallCut = new THREE.Plane(new THREE.Vector3(1, 0, 0), 1e6);
const cuttable = { clippingPlanes: [wallCut], side: THREE.DoubleSide, shadowSide: THREE.BackSide }; // un mur coupé montre son intérieur

function skyDome(disc) {
  return new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { sun: { value: SUN }, clouds: { value: cloudTexture }, disc: { value: disc }, drift: { value: 0 }, haze: { value: HAZE } },
    vertexShader: "varying vec3 dir; void main() { dir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `
      varying vec3 dir; uniform vec3 sun, haze; uniform sampler2D clouds; uniform float disc, drift;
      void main() {
        vec3 d = normalize(dir);
        float up = max(d.y, 0.0), s = max(dot(d, sun), 0.0);
        vec3 c = mix(haze * 1.25, vec3(0.1, 0.22, 0.45), smoothstep(0.03, 0.75, up));
        c += vec3(1.0, 0.62, 0.3) * (pow(s, 5.0) * 0.28 + pow(s, 48.0) * 0.6);
        if (d.y > 0.01) {
          vec2 p = d.xz / (d.y + 0.16);
          float n = texture2D(clouds, p * 0.055 + drift).r * 0.62 + texture2D(clouds, p * 0.17 - drift * 1.6).r * 0.27 + texture2D(clouds, p * 0.6).r * 0.11;
          float lit = texture2D(clouds, (p + sun.xz * 0.35) * 0.055 + drift).r;
          float k = smoothstep(0.46, 0.7, n) * smoothstep(0.01, 0.22, d.y);
          vec3 cloud = mix(vec3(1.25, 1.08, 0.9), vec3(0.42, 0.4, 0.42), clamp((n - 0.5) * 1.6 + (lit - 0.5) * 1.3, 0.0, 1.0));
          c = mix(c, cloud + vec3(0.9, 0.5, 0.22) * pow(s, 8.0), k * 0.88);
        }
        c += vec3(1.0, 0.86, 0.62) * smoothstep(0.9992, 0.9997, s) * disc;
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
}
const sky = skyDome(30);
sky.scale.setScalar(8000);
sky.renderOrder = -1;
sky.frustumCulled = false;
scene.add(sky);
{ // le ciel éclaire tout le décor et se reflète dans l'acier
  const box = new THREE.Scene(), dome = skyDome(0), floor = new THREE.Mesh(new THREE.CircleGeometry(0.98, 32), new THREE.MeshBasicMaterial({ color: "#6d573d" }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.03;
  box.add(dome, floor);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(box, 0, 0.01, 10).texture;
  pmrem.dispose();
}

const sun = new THREE.DirectionalLight("#ffdcae", 4.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.9;
scene.add(sun, sun.target);
const flashLight = new THREE.PointLight("#ffb060", 0, 420, 1.6); // tirs et explosions
scene.add(flashLight);

function placeSun(views) {
  const { x, y, r } = shadowSpot(views), k = r / 640, box = sun.shadow.camera;
  sun.target.position.set(x, 0, y);
  sun.position.copy(SUN).multiplyScalar(1100 * k).add(sun.target.position);
  if (box.right === r) return;
  Object.assign(box, { left: -r, right: r, top: 480 * k, bottom: -480 * k, near: 300 * k, far: 1900 * k });
  box.updateProjectionMatrix();
}

// ---------- Décor propre à une taille de terrain ----------
// Les fonctions de `builders` sont relancées par buildField() quand la taille change.
let fieldKey = "", fieldParts = [];
const builders = [];
function addPart(mesh) {
  scene.add(mesh);
  fieldParts.push(mesh);
  return mesh;
}
function buildField() {
  fieldKey = `${COLS}x${ROWS}`;
  for (const mesh of fieldParts) {
    scene.remove(mesh);
    mesh.geometry.dispose();
    if (mesh.dispose) mesh.dispose();
  }
  fieldParts = [];
  sky.position.set(W / 2, 0, H / 2);
  for (const build of builders) build();
}

// ---------- Terrain ----------
const hills = fbm(256, 5, 5);
function groundHeight(x, z) { // plat dans l'arène, dunes puis montagnes au loin
  const out = Math.max(-x, x - W, -z, z - H, 0);
  if (out < 50) return 0;
  const at = hills[(Math.floor((z + 6000) / 22) & 255) * 256 + (Math.floor((x + 6000) / 22) & 255)];
  const ridge = 1 - Math.abs(hills[(Math.floor((z + 9000) / 40) & 255) * 256 + (Math.floor((x + 9000) / 40) & 255)] * 2 - 1);
  return smooth(50, 420, out) * at * 46 + smooth(1500, 3000, out) * (ridge ** 2 * 620 + at * 260);
}
const soil = standard(matter.dirt);
builders.push(() => {
  const geometry = new THREE.PlaneGeometry(8000, 8000, 180, 180).rotateX(-Math.PI / 2);
  const p = geometry.attributes.position, uv = geometry.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    // Mailles serrées près de l'arène, larges à l'horizon
    const near = v => Math.sign(v) * 4000 * Math.abs(v / 4000) ** 1.7;
    const x = near(p.getX(i)) + W / 2, z = near(p.getZ(i)) + H / 2;
    p.setXYZ(i, x, groundHeight(x, z), z);
    uv.setXY(i, x / 130, z / 130);
  }
  geometry.computeVertexNormals();
  const ground = addPart(new THREE.Mesh(geometry, soil));
  ground.receiveShadow = true;
});
soil.onBeforeCompile = shader => { // mélange deux échelles : la répétition ne se voit plus
  shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", `
      vec3 near1 = texture2D(map, vMapUv).rgb, wide1 = texture2D(map, vMapUv * 0.23 + 0.37).rgb;
      float patch1 = texture2D(map, vMapUv * 0.041).r;
      diffuseColor.rgb *= mix(near1, wide1, 0.42) * (0.62 + patch1 * 1.25);`);
};

// Traces de chenilles : le même calque que stampTracks() remplit.
const tracksTexture = new THREE.CanvasTexture(tracks);
tracksTexture.colorSpace = THREE.SRGBColorSpace;
tracksTexture.anisotropy = 8;
const layerMaterial = extra => new THREE.MeshStandardMaterial({ transparent: true, depthWrite: false, roughness: 1, ...extra });
function groundLayer(material, y, order) {
  const plane = addPart(new THREE.Mesh(new THREE.PlaneGeometry(W, H).rotateX(-Math.PI / 2), material));
  plane.position.set(W / 2, y, H / 2);
  plane.receiveShadow = true;
  plane.renderOrder = order;
}
const tracksMaterial = layerMaterial({ map: tracksTexture, color: "#8d7a62" });

// Ombre douce au pied des murs, recalculée quand un mur tombe.
const SHADE = 8, shadeMaterial = layerMaterial({ color: "#000", envMapIntensity: 0 });
let shadeW, shadeH, shadeData, shadeTexture = null;
builders.push(() => {
  tracksTexture.dispose(); // le calque a pu changer de taille
  if (shadeTexture) shadeTexture.dispose();
  shadeW = COLS * SHADE;
  shadeH = ROWS * SHADE;
  shadeData = new Uint8Array(shadeW * shadeH * 4);
  shadeTexture = shadeMaterial.map = new THREE.DataTexture(shadeData, shadeW, shadeH);
  shadeTexture.magFilter = shadeTexture.minFilter = THREE.LinearFilter;
  groundLayer(tracksMaterial, 0.12, 1);
  groundLayer(shadeMaterial, 0.2, 2);
});
function shadeGround() {
  let a = new Float32Array(shadeW * shadeH);
  for (let y = 0; y < shadeH; y++) for (let x = 0; x < shadeW; x++) {
    if (shownTiles[Math.floor(y / SHADE) * COLS + Math.floor(x / SHADE)] !== ".") a[y * shadeW + x] = 1;
    else if (x < 1 || y < 1 || x > shadeW - 2 || y > shadeH - 2) a[y * shadeW + x] = 0.8;
  }
  for (const step of [1, shadeW, 1, shadeW]) {
    const b = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) sum += a[clamp(i + k * step, 0, a.length - 1)];
      b[i] = sum / 5;
    }
    a = b;
  }
  for (let y = 0; y < shadeH; y++) for (let x = 0; x < shadeW; x++) shadeData[((shadeH - 1 - y) * shadeW + x) * 4 + 3] = a[y * shadeW + x] * 215;
  shadeTexture.needsUpdate = true;
}

// ---------- Outils de géométrie ----------
// Plaque la matière sur chaque face selon son orientation ; `scale` : taille d'un carreau.
function boxUV(geometry, sx, sy = sx, sz = sx, ox = 0, oy = 0) {
  const p = geometry.attributes.position, n = geometry.attributes.normal, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    const x = p.getX(i) / sx + ox, y = p.getY(i) / sy + oy, z = p.getZ(i) / sz + ox;
    if (ay >= ax && ay >= az) { uv[i * 2] = x; uv[i * 2 + 1] = z; }
    else if (ax >= az) { uv[i * 2] = z; uv[i * 2 + 1] = y; }
    else { uv[i * 2] = x; uv[i * 2 + 1] = y; }
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return geometry;
}
// Pavé aux arêtes biseautées, centré
function bevelBox(w, h, d, b = 0.4) {
  const x = w / 2 - b, y = h / 2 - b, shape = new THREE.Shape([[-x, -y], [x, -y], [x, y], [-x, y]].map(q => new THREE.Vector2(...q)));
  return new THREE.ExtrudeGeometry(shape, { depth: d - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 1 }).translate(0, 0, b - d / 2);
}
function instances(geometry, material, count, shadows = true) {
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.castShadow = mesh.receiveShadow = shadows;
  mesh.frustumCulled = false;
  scene.add(mesh);
  return mesh;
}
const place = new THREE.Object3D();
function put(mesh, i, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  place.position.set(x, y, z);
  place.rotation.set(rx, ry, rz);
  place.scale.set(sx, sy, sz);
  place.updateMatrix();
  mesh.setMatrixAt(i, place.matrix);
}
// Rocher : une boule cabossée
function rockGeometry(detail) {
  const g = new THREE.IcosahedronGeometry(1, detail), p = g.attributes.position, bumps = new Map();
  for (let i = 0; i < p.count; i++) {
    const key = [p.getX(i), p.getY(i), p.getZ(i)].map(v => v.toFixed(2)).join();
    if (!bumps.has(key)) bumps.set(key, between(0.72, 1.12));
    const k = bumps.get(key);
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 0.7, p.getZ(i) * k);
  }
  g.computeVertexNormals();
  return boxUV(g, 2.2);
}

// ---------- Autour de l'arène ----------
const barrierMaterial = standard(matter.concrete, cuttable), ruinMaterial = standard(matter.facade), rockMaterial = standard(matter.concrete, { color: "#b39d80" });
const fieldInstances = (...args) => { const mesh = instances(...args); fieldParts.push(mesh); return mesh; };
builders.push(() => { // enceinte en éléments de béton, comme sur une base militaire
  const profile = new THREE.Shape([[-7, 0], [7, 0], [6.4, 5], [2.6, 9], [2, 34], [-2, 34], [-2.6, 9], [-6.4, 5]].map(q => new THREE.Vector2(...q)));
  const geometry = boxUV(new THREE.ExtrudeGeometry(profile, { depth: 46.4, bevelEnabled: true, bevelSize: 0.4, bevelThickness: 0.4, bevelSegments: 1 }).translate(0, 0, -23.2), 60);
  const barrier = fieldInstances(geometry, barrierMaterial, (COLS + ROWS + 2) * 2);
  let n = 0;
  const lean = () => between(-0.015, 0.015);
  for (let i = 0; i < COLS; i++) for (const z of [-8, H + 8]) put(barrier, n++, (i + 0.5) * CELL, 0, z, 0, Math.PI / 2, lean());
  for (let i = -1; i <= ROWS; i++) for (const x of [-8, W + 8]) put(barrier, n++, x, i < 0 || i === ROWS ? -0.1 : 0, (i + 0.5) * CELL, 0, 0, lean());
  barrier.count = n;
});
builders.push(() => { // immeubles en ruine, étage par étage
  const module = boxUV(bevelBox(44, 38, 44, 0.8), 44, 38, 44, 0.5, 0.5), spots = [];
  const blocks = [[-330, -260, 4, 3, 5], [90, -330, 5, 2, 4], [560, -390, 4, 3, 6], [1190, -210, 3, 4, 5], [1260, 330, 3, 4, 4], [1010, 900, 5, 2, 5], [420, 960, 4, 3, 4], [-120, 880, 4, 2, 6], [-420, 420, 3, 4, 5], [-700, -80, 4, 4, 7], [1650, 60, 4, 4, 7], [760, -820, 5, 3, 7]];
  for (const [x0, z0, nx, nz, floors] of blocks) {
    const x = x0 > 480 ? x0 + W - 960 : x0, z = z0 > 312 ? z0 + H - 624 : z0; // repoussés autour des grands terrains
    for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) {
    const wave = Math.sin(i * 0.9 + x) + Math.sin(k * 1.1 + z) + between(-0.6, 0.6); // le haut s'effondre par pans
    const top = Math.max(1, Math.round(floors * (wave > -0.7 ? 1 : 0.55)));
    for (let f = 0; f < top; f++) spots.push([x + i * 44, groundHeight(x, z) + 14 + f * 38, z + k * 44]);
    }
  }
  const ruins = fieldInstances(module, ruinMaterial, spots.length, false);
  spots.forEach(([x, y, z], i) => put(ruins, i, x, y, z, 0, Math.floor(rnd() * 4) * Math.PI / 2, 0));
});
const fieldArea = () => Math.min(3.5, W * H / (960 * 624)); // plus de cailloux et d'herbe sur un grand terrain
builders.push(() => {
  const within = Math.round(120 * fieldArea()), rocks = fieldInstances(rockGeometry(1), rockMaterial, within + 140);
  for (let i = 0; i < within + 140; i++) {
    const inside = i < within, x = inside ? rnd() * W : between(-900, W + 900), z = inside ? rnd() * H : between(-900, H + 900);
    const far = Math.max(-x, x - W, -z, z - H, 0), s = inside ? between(0.5, 1.7) : far < 25 ? 1 : between(2, 6 + far / 40);
    put(rocks, i, x, groundHeight(x, z) + s * 0.15, z, rnd() * 0.5, rnd() * 6.3, 0, s, s, s * between(0.7, 1.3));
  }
});
{ // touffes d'herbe sèche
  const blade = document.createElement("canvas");
  blade.width = blade.height = 128;
  const g = blade.getContext("2d");
  for (let i = 0; i < 70; i++) {
    const x = 64 + (rnd() - 0.5) * 36, lean = (rnd() - 0.5) * 90, top = 8 + rnd() * 70;
    g.strokeStyle = `hsl(${38 + rnd() * 18} ${28 + rnd() * 22}% ${26 + rnd() * 30}%)`;
    g.lineWidth = 1 + rnd() * 1.8;
    g.beginPath();
    g.moveTo(x, 128);
    g.quadraticCurveTo(x + lean * 0.2, 70, x + lean, top);
    g.stroke();
  }
  const map = new THREE.CanvasTexture(blade);
  map.colorSpace = THREE.SRGBColorSpace;
  const quad = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0), cross = new THREE.BufferGeometry();
  const pos = [], uv = [];
  for (const turn of [0, Math.PI / 3, Math.PI * 2 / 3]) {
    const q = quad.clone().rotateY(turn).toNonIndexed();
    pos.push(...q.attributes.position.array);
    uv.push(...q.attributes.uv.array);
  }
  cross.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  cross.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  cross.setAttribute("normal", new THREE.Float32BufferAttribute(pos.map((_, i) => i % 3 === 1 ? 1 : 0), 3)); // éclairée comme le sol
  const straw = new THREE.MeshStandardMaterial({ map, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 1 });
  straw.onBeforeCompile = shader => { // même lumière sur les deux faces
    shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_begin>", "vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;");
  };
  builders.push(() => {
  const within = Math.round(150 * fieldArea()), grass = fieldInstances(cross, straw, within + 270, false);
  grass.receiveShadow = true;
  grass.visible = graphics.effects > 0;
  extras.length = 0;
  extras.push(grass);
  for (let i = 0; i < within + 270; i++) {
    const inside = i < within, x = inside ? rnd() * W : between(-500, W + 500), z = inside ? rnd() * H : between(-500, H + 500), s = inside ? between(2, 4.5) : between(5, 12);
    put(grass, i, x, groundHeight(x, z) - 0.2, z, 0, rnd() * 6.3, 0, s * 1.3, s, s * 1.3);
  }
  });
}

// ---------- Murs ----------
const wallKinds = {
  "#": [boxUV(bevelBox(47.8, 48, 47.8, 1.3), CELL, 48, CELL, 0.5, 0.5), standard(matter.steel, cuttable)],
  b: [boxUV(bevelBox(47.8, 40, 47.8, 0.5), CELL / 1.5, 40 / 1.5, CELL / 1.5, 0.5, 0.5), standard(matter.brick, cuttable)],
};
const wallBlocks = {}, fallen = new Set();
let shownTiles = [];
builders.push(() => {
  for (const tile in wallKinds) {
    wallBlocks[tile] = fieldInstances(...wallKinds[tile], COLS * ROWS);
    wallBlocks[tile].count = 0;
  }
  shownTiles = new Array(COLS * ROWS).fill(".");
  fallen.clear();
});
// Briques descellées, sur les murs et à leur pied ; il en reste un tas quand le mur tombe.
const LOOSE = 12;
const loose = instances(boxUV(bevelBox(6.4, 2.7, 3.1, 0.25), 90), standard(matter.brick, { color: "#e8d6c8", ...cuttable }), 130 * LOOSE);
const jitter = (i, k) => { const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return s - Math.floor(s); };

function syncWalls(onBrickLost) {
  let changed = false, solid = 0;
  game.grid.forEach((row, y) => row.forEach((tile, x) => {
    const i = y * COLS + x;
    if (tile !== ".") solid++;
    if (shownTiles[i] === tile) return;
    if (shownTiles[i] === "b" && tile === ".") { fallen.add(i); onBrickLost(x, y); }
    shownTiles[i] = tile;
    changed = true;
  }));
  if (!changed) return;
  for (const i of [...fallen]) if (shownTiles[i] !== ".") fallen.delete(i);
  if (game.state === "countdown" || !solid) fallen.clear();
  for (const tile in wallBlocks) {
    const mesh = wallBlocks[tile];
    mesh.count = 0;
    shownTiles.forEach((shown, i) => {
      if (shown === tile) put(mesh, mesh.count++, (i % COLS + 0.5) * CELL, WALL_HEIGHT[tile] / 2 - 0.4, (Math.floor(i / COLS) + 0.5) * CELL, 0, Math.floor(jitter(i, 9) * 4) * Math.PI / 2);
    });
    mesh.instanceMatrix.needsUpdate = true;
  }
  loose.count = 0;
  shownTiles.forEach((shown, i) => {
    const down = fallen.has(i);
    if (shown !== "b" && !down) return;
    for (let k = 0; k < LOOSE && loose.count < 130 * LOOSE; k++) {
      const a = jitter(i, k), b = jitter(i, k + 20), onTop = !down && k < 3;
      const spread = down ? 40 : onTop ? 36 : 58; // au pied du mur, elles dépassent un peu
      let dx = (a - 0.5) * spread, dz = (b - 0.5) * spread;
      if (!down && !onTop) { if (a > b) dx = Math.sign(dx) * 27; else dz = Math.sign(dz) * 27; }
      put(loose, loose.count++, (i % COLS + 0.5) * CELL + dx, onTop ? 41.2 : down ? 1 + jitter(i, k + 60) * 2 : 1.2, (Math.floor(i / COLS) + 0.5) * CELL + dz,
        onTop ? 0 : (jitter(i, k + 80) - 0.5) * 0.6, jitter(i, k + 40) * 6.3, onTop ? 0 : (jitter(i, k + 90) - 0.5) * 0.6, down ? 0.85 : 0.9);
    }
  });
  loose.instanceMatrix.needsUpdate = true;
  shadeGround();
}
