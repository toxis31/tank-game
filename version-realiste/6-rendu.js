// ---------- Caméras (mêmes vues que l'original) ----------
const CHASE = { back: 104, up: 66 };
function chaseView() {
  const down = Math.atan((CHASE.up - 8) / CHASE.back) - camera.fov * Math.PI / 360 * 0.62;
  return [CHASE.back, CHASE.up, CHASE.up / Math.tan(Math.max(0.06, down)) - CHASE.back, 0];
}

// Les murs ne sont pas dessinés derrière ce plan, pour ne jamais cacher le tank.
function cutWallsBehind(tank, gaze, distance) {
  wallCut.normal.set(Math.cos(gaze), 0, Math.sin(gaze));
  wallCut.constant = distance - tank.x * Math.cos(gaze) - tank.y * Math.sin(gaze);
}

function placeCamera(tank, time) {
  wallCut.constant = 1e6; // tous les murs entiers
  if (!tank) { // menu : tour lent autour du terrain
    const a = calmMotion ? 0.9 : time * 0.05;
    camera.position.set(W / 2 + Math.cos(a) * W * 0.58, W * 0.2, H / 2 + Math.sin(a) * H * 0.75);
    camera.lookAt(W / 2, 10, H / 2);
    return;
  }
  const gaze = viewAngle(tank), chase = thirdPerson ? chaseView() : null, at = chase ? cameraAnchor(tank) : tank;
  const aimCamera = (back, up, ahead, height) => {
    camera.position.set(at.x - Math.cos(gaze) * back, up, at.y - Math.sin(gaze) * back);
    camera.lookAt(at.x + Math.cos(gaze) * ahead, height, at.y + Math.sin(gaze) * ahead);
  };
  if (tank.hp <= 0) { // détruit : la vue s'élève derrière l'épave
    const rise = calmMotion ? 1 : clamp((ROUND_PAUSE - game.timer) / 1.2, 0, 1);
    const from = chase || [1, EYE, 60, EYE], to = [95, EYE + 95, 0, 8];
    aimCamera(...from.map((v, i) => v + (to[i] - v) * rise));
    if (chase) cutWallsBehind(tank, gaze, 15);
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

// Point de l'écran où l'obus arriverait : c'est là que se dessine le viseur.
const target = new THREE.Vector3();
function aimOnScreen(v, gaze, lift = 0, falls = false) {
  const t = v.tank, off = angleDiff(gaze, viewAngle(t));
  if (Math.abs(off) > 0.75) return { x: off > 0 ? v.w - 22 : 22, y: v.h / 2 }; // hors du champ : au bord
  const spot = aimPoint(t, gaze, lift, falls); // voir conduite.js
  camera.updateMatrixWorld();
  target.set(spot.x, spot.z, spot.y).project(camera);
  return { spot, x: (target.x + 1) / 2 * v.w, y: thirdPerson || falls ? clamp((1 - target.y) / 2 * v.h, 12, v.h - 12) : v.h / 2 };
}

function setLens(aspect) {
  // 90° de champ horizontal, sans écraser l'image en écran partagé.
  camera.fov = clamp(2 * Math.atan(1 / aspect) * 180 / Math.PI, 36, 65);
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
}

// ---------- Finition de l'image : halo des lumières, contraste, grain ----------
const screenScene = new THREE.Scene(), screenCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const screenQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
screenQuad.frustumCulled = false;
screenScene.add(screenQuad);
const pass = (uniforms, body, toScreen = false) => new THREE.ShaderMaterial({
  depthTest: false, depthWrite: false, toneMapped: toScreen, uniforms,
  vertexShader: "varying vec2 u; void main() { u = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
  fragmentShader: `varying vec2 u; ${body}`,
});
const brightPass = pass({ map: { value: null } }, `uniform sampler2D map;
  void main() { vec3 c = min(texture2D(map, u).rgb, vec3(12.0)); float l = max(c.r, max(c.g, c.b)); gl_FragColor = vec4(c * smoothstep(1.1, 2.4, l), 1.0); }`);
const blurPass = pass({ map: { value: null }, step: { value: new THREE.Vector2() } }, `uniform sampler2D map; uniform vec2 step;
  void main() { vec3 c = texture2D(map, u).rgb * 0.227;
    c += (texture2D(map, u + step * 1.385).rgb + texture2D(map, u - step * 1.385).rgb) * 0.316;
    c += (texture2D(map, u + step * 3.231).rgb + texture2D(map, u - step * 3.231).rgb) * 0.0703;
    gl_FragColor = vec4(c, 1.0); }`);
const finalPass = pass({ map: { value: null }, halo: { value: null }, time: { value: 0 }, aspect: { value: 1 } }, `uniform sampler2D map, halo; uniform float time;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.99, 78.23)) + time) * 43758.5); }
  void main() {
    gl_FragColor = vec4(texture2D(map, u).rgb + texture2D(halo, u).rgb * 0.55, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    vec3 c = gl_FragColor.rgb;
    c = mix(vec3(dot(c, vec3(0.3, 0.59, 0.11))), c, 0.84);
    c = mix(c, c * c * (3.0 - 2.0 * c), 0.22);
    vec2 v = u - 0.5;
    c *= 1.0 - dot(v, v) * 0.55;
    gl_FragColor.rgb = c + (hash(gl_FragCoord.xy) - 0.5) * 0.028;
  }`, true);

// Effets réduits : on dessine droit à l'écran, sans finition. Plus léger, et cela marche sur
// les téléphones qui ne savent pas dessiner dans une image à grande étendue de lumière.
const canFinish = renderer.extensions.has("EXT_color_buffer_float") || renderer.extensions.has("EXT_color_buffer_half_float");
let picture = null, haloA = null, haloB = null, shownWidth = 0, shownHeight = 0, shownVersion = -1;
function resize(width, height) {
  [shownWidth, shownHeight, shownVersion] = [width, height, graphics.version];
  const { shadows, effects } = graphics, ratio = graphics.scale / 100, finish = effects > 0 && canFinish;
  const size = Math.min(SHADOW_SIZE[shadows], renderer.capabilities.maxTextureSize);
  sun.castShadow = size > 0;
  if (size && sun.shadow.mapSize.x !== size) {
    sun.shadow.mapSize.set(size, size);
    if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  }
  for (const mesh of extras) mesh.visible = effects > 0;
  flashLight.visible = effects > 0;

  for (const t of [picture, haloA, haloB]) if (t) t.dispose();
  picture = haloA = haloB = null;
  renderer.setRenderTarget(null);
  renderer.setScissorTest(!finish);
  renderer.setPixelRatio(finish ? 1 : ratio);
  renderer.setSize(width, height, false);
  if (!finish) return;
  const w = Math.max(2, Math.round(width * ratio)), h = Math.max(2, Math.round(height * ratio));
  const options = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
  picture = new THREE.WebGLRenderTarget(w, h, { ...options, samples: effects > 1 && ratio >= 1 ? 4 : 2 });
  picture.scissorTest = true;
  [haloA, haloB] = [0, 1].map(() => new THREE.WebGLRenderTarget(Math.ceil(w / 4), Math.ceil(h / 4), { ...options, depthBuffer: false }));
}

function apply(material, output) {
  screenQuad.material = material;
  renderer.setRenderTarget(output);
  renderer.render(screenScene, screenCamera);
}

let previousTime = performance.now() / 1000, frameCount = 0;
function render(views, width, height) {
  const time = performance.now() / 1000, elapsed = time - previousTime, dt = Math.min(0.1, elapsed);
  previousTime = time;
  watchFrame();
  if (width !== shownWidth || height !== shownHeight || graphics.version !== shownVersion) resize(width, height);
  if (fieldKey !== `${COLS}x${ROWS}`) buildField();
  placeSun(views);
  if (game.tracksChanged) { tracksTexture.needsUpdate = true; game.tracksChanged = false; }
  sky.material.uniforms.drift.value = calmMotion ? 0 : time * 0.0009;

  const live = game.paused ? 0 : dt;
  syncWalls((x, y) => { if (game.state === "play") EFFECTS.collapse((x + 0.5) * CELL, (y + 0.5) * CELL); });
  syncTanks(live, time);
  if (live) watchGame(live);
  updateSounds(live);
  updatePuffs(live);
  syncShells();
  syncBonuses(time);
  syncDebris();
  // Ombres simples : une image sur deux suffit.
  renderer.shadowMap.needsUpdate = graphics.shadows > 1 || frameCount++ % 2 === 0;

  for (const v of views) {
    const bottom = height - v.y - v.h; // WebGL compte depuis le bas
    if (picture) {
      const k = picture.width / width;
      picture.viewport.set(v.x * k, bottom * k, v.w * k, v.h * k);
      picture.scissor.copy(picture.viewport);
      renderer.setRenderTarget(picture);
    } else {
      renderer.setViewport(v.x, bottom, v.w, v.h);
      renderer.setScissor(v.x, bottom, v.w, v.h);
    }
    setLens(v.w / v.h);
    placeCamera(v.tank, time);
    const alive = v.tank && v.tank.hp > 0, heavy = alive && v.tank.look !== undefined;
    v.aim = alive && (thirdPerson || heavy) ? aimOnScreen(v, gunAngle(v.tank), v.tank.lift, heavy) : null;
    v.look = heavy ? aimOnScreen(v, viewAngle(v.tank), v.tank.lookLift) : null;
    showPuffs();
    // On ne voit pas sa propre tourelle de l'intérieur, seulement son canon.
    const own = !thirdPerson && v.tank && v.tank.hp > 0 ? models[v.tank.id] : null;
    if (own) own.live.shell.visible = own.shield.visible = false;
    renderer.render(scene, camera);
    if (own) {
      own.live.shell.visible = true;
      own.shield.visible = v.tank.shield;
    }
  }
  if (!picture) return;
  brightPass.uniforms.map.value = picture.texture;
  apply(brightPass, haloA);
  for (const spread of [1, 2.2]) {
    blurPass.uniforms.map.value = haloA.texture;
    blurPass.uniforms.step.value.set(spread / haloA.width, 0);
    apply(blurPass, haloB);
    blurPass.uniforms.map.value = haloB.texture;
    blurPass.uniforms.step.value.set(0, spread / haloA.height);
    apply(blurPass, haloA);
  }
  finalPass.uniforms.map.value = picture.texture;
  finalPass.uniforms.halo.value = haloA.texture;
  finalPass.uniforms.time.value = time % 10;
  apply(finalPass, null);
}

window.view3d = { render, info: renderer.info, RECIPES, LOOPS };
