// ---------- Chars ----------
// Chaque pièce est soudée dans un seul objet par matière ; sa couleur passe dans ses sommets.
const paintMaterial = standard(matter.paint, { vertexColors: true });
const metalMaterial = standard({ ...matter.paint, map: null }, { vertexColors: true, metalness: 1.6, roughness: 0.95 });
const linkMaterial = new THREE.MeshStandardMaterial({ color: "#3d3833", roughness: 0.62, metalness: 0.65 });

function weldParts(parts, material, parent) {
  const data = { position: [], normal: [], uv: [], color: [] };
  for (const { geometry, color } of parts) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry, c = new THREE.Color(color);
    for (const name of ["position", "normal", "uv"]) for (const v of boxUV(g, 46).attributes[name].array) data[name].push(v);
    for (let i = 0; i < g.attributes.position.count; i++) data.color.push(c.r, c.g, c.b);
  }
  const whole = new THREE.BufferGeometry();
  for (const name in data) whole.setAttribute(name, new THREE.Float32BufferAttribute(data[name], name === "uv" ? 2 : 3));
  const mesh = new THREE.Mesh(whole, material);
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
}

// Profil dessiné de côté (x, y), étiré sur toute la largeur
function slab(points, width, bevel = 0.35) {
  const shape = new THREE.Shape(points.map(q => new THREE.Vector2(...q)));
  return new THREE.ExtrudeGeometry(shape, { depth: width - 2 * bevel, bevelEnabled: true, bevelSize: bevel * 0.6, bevelThickness: bevel, bevelSegments: 1 }).translate(0, 0, bevel - width / 2);
}
// Contour vu de dessus (x, z), monté de y0 à y1 et resserré vers le haut
function tower(points, y0, y1, taper, shift = 0) {
  const shape = new THREE.Shape(points.map(q => new THREE.Vector2(...q)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: y1 - y0, bevelEnabled: false, steps: 1 }).rotateX(Math.PI / 2).translate(0, y1, 0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getY(i) > (y0 + y1) / 2) p.setXYZ(i, p.getX(i) * taper + shift, p.getY(i), p.getZ(i) * taper);
  g.computeVertexNormals();
  return g;
}
const tube = (r1, r2, length, sides = 16) => new THREE.CylinderGeometry(r1, r2, length, sides);

// Chemin d'une chenille : une boucle autour des roues. Renvoie [x, y, angle] à la distance s.
const TRACK = (() => {
  const points = [], arc = (cx, cy, r, from, to) => { for (let i = 0; i <= 10; i++) { const a = mix(from, to, i / 10); points.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } };
  points.push([-12, 0.8], [12.5, 0.8]);          // au sol
  arc(16, 6, 3.4, -Math.PI * 0.36, Math.PI / 2); // poulie avant
  for (const x of [9, 0, -9]) points.push([x, 9.1 - (x === 0 ? 0.3 : 0)]);
  arc(-15.6, 6, 3.4, Math.PI / 2, Math.PI * 1.36); // barbotin arrière
  const lengths = points.map((p, i) => { const q = points[(i + 1) % points.length]; return Math.hypot(q[0] - p[0], q[1] - p[1]); });
  const total = lengths.reduce((a, b) => a + b);
  return { total, at(s) {
    s = (s % total + total) % total;
    let i = 0;
    while (s > lengths[i]) s -= lengths[i++];
    const p = points[i], q = points[(i + 1) % points.length], t = s / lengths[i];
    return [mix(p[0], q[0], t), mix(p[1], q[1], t), Math.atan2(q[1] - p[1], q[0] - p[0])];
  } };
})();
const LINKS = 40;
const linkGeometry = (() => { // patin et crampon
  const pos = [], nor = [];
  for (const g of [new THREE.BoxGeometry(1.75, 0.55, 6.4), new THREE.BoxGeometry(0.45, 0.95, 6).translate(0, -0.25, 0), new THREE.BoxGeometry(0.7, 1.5, 0.8).translate(0, 0.7, 0)]) {
    const q = g.toNonIndexed();
    pos.push(...q.attributes.position.array);
    nor.push(...q.attributes.normal.array);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  return g;
})();

function buildTank(team, number) {
  const { body, dark, cloth } = team, steel = "#4a4843", rubber = "#1d1c1a", bare = "#6e675c";
  const lists = () => ({ paint: [], metal: [] });
  const hull = lists(), shell = lists(), gun = lists();
  const add = (list, geometry, color, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    list.push({ geometry: geometry.rotateX(rx).rotateY(ry).rotateZ(rz).translate(x, y, z), color });
  };

  // Caisse : glacis incliné, plage arrière, garde-boue
  add(hull.paint, slab([[-17, 3.6], [14, 3.6], [19.5, 7.6], [18, 9.4], [-18.5, 9.4], [-18.5, 6]], 14.5), body);
  add(hull.paint, slab([[-19, 9.2], [19, 9.2], [18.6, 10], [8.5, 13.2], [-17.5, 13.2], [-19.4, 11.8]], 27.2), body);
  for (const side of [-1, 1]) {
    for (let k = 0; k < 5; k++) add(hull.paint, bevelBox(6.7, 4.4, 0.5, 0.15), k % 2 ? dark : body, -14.2 + k * 7, 8.1, side * 13.9, 0, 0, (jitter(k, side + 3) - 0.5) * 0.03);
    add(hull.paint, bevelBox(3.6, 0.4, 6.6, 0.12), dark, 20, 9.2, side * 10.2, 0, 0, -0.35);
    for (let k = 0; k < 6; k++) { // roues de route, jante et moyeu
      const x = -11.6 + k * 4.75;
      add(hull.metal, tube(2.95, 2.95, 4.6, 18), rubber, x, 3.7, side * 10, Math.PI / 2);
      add(hull.metal, tube(2.1, 2.1, 5, 14), bare, x, 3.7, side * 10, Math.PI / 2);
      add(hull.metal, tube(0.7, 0.9, 5.7, 8), steel, x, 3.7, side * 10, Math.PI / 2);
    }
    for (const x of [16, -15.6]) add(hull.metal, tube(2.7, 2.7, 4.4, 11), steel, x, 6, side * 10, Math.PI / 2);
    add(hull.metal, tube(0.95, 0.95, 0.8, 12), "#c9c2a6", 16.6, 11.2, side * 8.6, 0, 0, -Math.PI / 2); // phares
    add(hull.metal, bevelBox(2.6, 0.35, 2.6, 0.1), steel, 16.4, 12.3, side * 8.6);
    add(hull.paint, bevelBox(8, 1.8, 2.6, 0.25), dark, -3, 14, side * 11.6);          // coffres
    add(hull.metal, tube(0.28, 0.28, 13, 6), steel, 2, 13.7, side * 9.2, 0, 0, Math.PI / 2); // barre à mine
    add(hull.metal, tube(1, 1, 3.4, 10), "#39332c", -19.4, 9.8, side * 7, 0, 0, Math.PI / 2 + 0.3); // échappements
  }
  for (let k = 0; k < 7; k++) add(hull.metal, bevelBox(0.7, 0.5, 13, 0.12), "#2c2b28", -16.6 + k * 1.15, 13.5, 0); // grille du moteur
  add(hull.metal, new THREE.TubeGeometry(new THREE.CatmullRomCurve3([[17, 9.6, -5], [12, 12.5, -6.5], [10, 13, 0], [12, 12.5, 6.5], [17, 9.6, 5]].map(q => new THREE.Vector3(...q))), 24, 0.32, 5), "#57524a");
  for (const [x, z] of [[11.5, -1.6], [11.5, 1.6], [13.7, 0]]) add(hull.metal, tube(1.5, 1.5, 0.7, 12), "#2f2d29", x, 12.4, z, 0, 0, -0.3); // maillons de rechange

  // Tourelle facettée, coupole, paniers
  add(shell.paint, tower([[12, 3.6], [8.5, 8.2], [-7, 9.6], [-12.5, 7.4], [-12.5, -7.4], [-7, -9.6], [8.5, -8.2], [12, -3.6]], 13.4, 21.6, 0.84, -0.8), body);
  add(shell.paint, tower([[9, 5.5], [-9, 7], [-9, -7], [9, -5.5]], 21.5, 22.2, 0.95), dark);
  add(shell.metal, tube(2.9, 3.2, 1.7, 14), dark, -3.6, 22.9, 3.6);
  add(shell.metal, tube(2.3, 2.3, 0.5, 14), steel, -3.6, 23.9, 3.6);
  for (let k = 0; k < 6; k++) add(shell.metal, bevelBox(0.8, 0.7, 1.1, 0.1), "#181d20", -3.6 + Math.cos(k * 1.05) * 2.9, 23.1, 3.6 + Math.sin(k * 1.05) * 2.9, 0, -k * 1.05);
  add(shell.metal, tube(2.2, 2.2, 0.7, 14), dark, -4.6, 22.5, -4.2);
  add(shell.metal, bevelBox(2.8, 2, 2.4, 0.3), steel, 4.2, 23, 3.4);              // viseur
  add(shell.metal, bevelBox(0.2, 1.3, 1.6, 0.05), "#26343c", 5.7, 23.1, 3.4);
  add(shell.metal, bevelBox(6, 1, 0.9, 0.15), steel, -2.6, 25.3, -4.2);           // mitrailleuse
  add(shell.metal, tube(0.28, 0.28, 7, 8), "#26241f", 3.6, 25.4, -4.2, 0, 0, Math.PI / 2);
  add(shell.metal, tube(0.35, 0.5, 2.6, 6), steel, -2.6, 23.9, -4.2);
  add(shell.metal, bevelBox(1.4, 1.3, 1.6, 0.15), "#4c5236", -2.4, 25, -5.4);
  for (const side of [-1, 1]) {
    for (let k = 0; k < 4; k++) add(shell.metal, tube(0.55, 0.55, 2.2, 8), "#33322d", 6 - k * 1.35, 18.8, side * (8.9 + k * 0.12), side * 0.9, 0, -0.35); // fumigènes
    add(shell.metal, tube(0.09, 0.14, 17, 5), "#1b1b19", -10, 30, side * 5.4, 0, 0, 0.06); // antennes
    for (const y of [15.6, 17.4, 19.2]) add(shell.metal, bevelBox(4.6, 0.25, 0.25, 0.05), steel, -14, y, side * 6.6);
  }
  for (const y of [15.6, 17.4, 19.2]) add(shell.metal, bevelBox(0.25, 0.25, 13.4, 0.05), steel, -16.2, y, 0);
  for (const [z, r, color] of [[-4.2, 1.7, cloth], [-0.4, 1.9, "#6d6047"], [3.8, 1.6, "#4b4c39"]]) add(shell.metal, new THREE.CapsuleGeometry(r, 2.4, 3, 8), color, -14.3, 17.2, z, Math.PI / 2);
  add(shell.metal, bevelBox(1.6, 4, 3, 0.3), "#54583c", -13.4, 20.4, 5);

  // Canon : masque, manchon, évacuateur de fumée, frein de bouche
  add(gun.paint, bevelBox(4.2, 4, 6, 0.9), dark, 11.4, GUN_HEIGHT - 1, 0);
  for (const [r1, r2, from, to, color] of [[1.75, 2.1, 13, 17, dark], [1.25, 1.4, 17, 31, body], [1.85, 1.85, 21.5, 25, body], [1.7, 1.7, 30.2, 33, "#35332e"]]) {
    add(gun.paint, tube(r1, r2, to - from, 18), color, (from + to) / 2, GUN_HEIGHT, 0, 0, 0, -Math.PI / 2);
  }
  add(gun.metal, tube(0.95, 0.95, 0.2, 14), "#050505", 33.05, GUN_HEIGHT, 0, 0, 0, -Math.PI / 2);

  const root = new THREE.Group(), turret = new THREE.Group(), top = new THREE.Group(), barrel = new THREE.Group();
  for (const [group, list] of [[root, hull], [top, shell], [barrel, gun]]) {
    weldParts(list.paint, paintMaterial, group);
    weldParts(list.metal, metalMaterial, group);
  }
  // Numéro de tourelle et fanion aux couleurs du camp
  if (number) {
    const c = document.createElement("canvas");
    c.width = 128; c.height = 64;
    const g = c.getContext("2d");
    g.font = '700 58px Bahnschrift, "Arial Narrow", sans-serif';
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#e9e2cd";
    g.fillText(number, 64, 34);
    g.globalCompositeOperation = "destination-out"; // peinture écaillée
    for (let i = 0; i < 160; i++) g.fillRect(rnd() * 128, rnd() * 64, rnd() * 3, rnd() * 3);
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    const ink = new THREE.MeshStandardMaterial({ map, transparent: true, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -4 });
    for (const side of [-1, 1]) {
      const mark = new THREE.Mesh(new THREE.PlaneGeometry(8, 4), ink);
      mark.position.set(-1.5, 17.4, side * 8.75);
      mark.rotation.set(-side * 0.17, side > 0 ? 0 : Math.PI, 0, "YXZ");
      top.add(mark);
    }
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(6, 3.2, 6, 1).translate(-3, 0, 0), new THREE.MeshStandardMaterial({ color: team.flag, side: THREE.DoubleSide, roughness: 0.9 }));
    flag.position.set(-10.5, 36.6, 5.4);
    flag.castShadow = true;
    top.add(flag);
    root.userData.flag = flag;
  }
  turret.add(top, barrel);
  root.add(turret);
  const links = new THREE.InstancedMesh(linkGeometry, linkMaterial, LINKS * 2);
  links.castShadow = links.receiveShadow = true;
  links.frustumCulled = false;
  root.add(links);
  scene.add(root);
  const model = { hull: root, turret, shell: top, barrel, links, roll: [0, 0], x: 0, y: 0, angle: 0, pitch: 0, speed: 0 };
  moveTracks(model);
  return model;
}

function moveTracks({ links, roll }) {
  for (let side = 0; side < 2; side++) for (let i = 0; i < LINKS; i++) {
    const [x, y, a] = TRACK.at(i / LINKS * TRACK.total - roll[side]);
    put(links, side * LINKS + i, x, y, side ? 10 : -10, 0, 0, a);
  }
  links.instanceMatrix.needsUpdate = true;
}

const TEAMS = [
  { body: "#6f918a", dark: "#465f5a", cloth: "#35615d", flag: COLORS[0].light },
  { body: "#ab7560", dark: "#75493b", cloth: "#7e3a28", flag: COLORS[1].body },
];
const shieldMaterial = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { time: { value: 0 } },
  vertexShader: "varying vec3 n, v, p; void main() { p = position; vec4 m = modelViewMatrix * vec4(position, 1.0); n = normalize(normalMatrix * normal); v = normalize(-m.xyz); gl_Position = projectionMatrix * m; }",
  fragmentShader: "varying vec3 n, v, p; uniform float time; void main() { float rim = pow(1.0 - abs(dot(n, v)), 2.5); float wave = 0.75 + 0.25 * sin(p.y * 0.9 - time * 5.0); gl_FragColor = vec4(vec3(0.25, 0.6, 1.3) * rim * wave, 1.0); }",
});
const charred = { body: "#24211e", dark: "#171513", cloth: "#1c1a18" };
const models = TEAMS.map((team, i) => {
  const live = buildTank(team, String(i + 1).padStart(2, "0")), wreck = buildTank(charred, "");
  wreck.turret.rotation.set(0.22, 0.8, -0.16);
  wreck.turret.position.set(-3, -1.5, 4);
  const shield = new THREE.Mesh(new THREE.SphereGeometry(29, 32, 20), shieldMaterial);
  scene.add(shield);
  return { live, wreck, shield };
});

function syncTanks(dt, time) {
  shieldMaterial.uniforms.time.value = time;
  game.tanks.forEach((t, i) => {
    const { live, wreck, shield } = models[i], alive = t.hp > 0;
    live.hull.visible = alive;
    wreck.hull.visible = !alive;
    for (const m of [live, wreck]) {
      m.hull.position.set(t.x, 0, t.y);
      m.hull.rotation.set(0, -t.angle, 0, "YZX");
    }
    // Chenilles : elles tournent selon le vrai déplacement, en sens contraires dans un virage.
    const dx = t.x - live.x, dy = t.y - live.y, jumped = Math.hypot(dx, dy) > 60;
    const ahead = jumped ? 0 : dx * Math.cos(t.angle) + dy * Math.sin(t.angle);
    const turned = jumped ? 0 : angleDiff(t.angle, live.angle);
    if (ahead || turned) {
      live.roll[0] -= ahead + turned * 10; // le côté gauche (z < 0) avance dans un virage à droite
      live.roll[1] -= ahead - turned * 10;
      moveTracks(live);
    }
    // La caisse pique au freinage et se cabre à l'accélération et au tir.
    const speed = dt > 0 ? ahead / dt : live.speed;
    const target = calmMotion ? 0 : clamp((speed - live.speed) * 0.0022, -0.05, 0.05) + t.recoil * 0.03 * Math.cos(t.turret);
    live.pitch += (target - live.pitch) * Math.min(1, dt * 9);
    live.speed += (speed - live.speed) * Math.min(1, dt * 5);
    const heavy = t.look !== undefined && !calmMotion;
    live.hull.rotation.z = heavy ? t.pitch : live.pitch;
    live.hull.rotation.x = heavy ? t.roll : 0;
    Object.assign(live, { x: t.x, y: t.y, angle: t.angle });
    live.turret.rotation.y = -t.turret;
    live.barrel.position.x = -5 * t.recoil;
    const flag = live.hull.userData.flag;
    if (!calmMotion) {
      const p = flag.geometry.attributes.position;
      for (let k = 0; k < p.count; k++) p.setZ(k, Math.sin(time * 9 + p.getX(k) * 1.1) * -p.getX(k) * 0.12);
      p.needsUpdate = true;
    }
    shield.visible = alive && t.shield;
    shield.position.set(t.x, 12, t.y);
  });
}
