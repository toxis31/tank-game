// ---------- Bruitages ----------
// Aucun fichier audio : chaque bruit est fabriqué avec du souffle filtré et des résonances,
// puis placé dans l'espace. 4-effets.js appelle playSound(nom, x, y) au moment voulu.
const SOUND_SPEED = 1700; // unités par seconde : un tir lointain se voit avant de s'entendre
const MAX_VOICES = 26;

const noiseCache = new WeakMap();
function noiseOf(ctx) { // deux secondes de souffle, réutilisées partout
  if (!noiseCache.has(ctx)) {
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noiseCache.set(ctx, buffer);
  }
  return noiseCache.get(ctx);
}

function envelope(ctx, at, attack, time, gain) {
  const node = ctx.createGain();
  node.gain.setValueAtTime(0.0001, at);
  node.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), at + attack);
  node.gain.exponentialRampToValueAtTime(Math.max(0.0001, gain * 0.006), at + attack + time);
  node.gain.linearRampToValueAtTime(0, at + attack + time + 0.02);
  return node;
}
// Souffle filtré dont la couleur glisse de `from` à `to` hertz
function hiss(ctx, out, at, { type = "lowpass", from, to = from, q = 0.7, attack = 0.002, time, gain, rate = 1 }) {
  const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter();
  source.buffer = noiseOf(ctx);
  source.loop = true;
  source.playbackRate.value = rate;
  filter.type = type;
  filter.Q.value = q;
  filter.frequency.setValueAtTime(from, at);
  filter.frequency.exponentialRampToValueAtTime(to, at + attack + time);
  source.connect(filter).connect(envelope(ctx, at, attack, time, gain)).connect(out);
  source.start(at, Math.random() * 1.9);
  source.stop(at + attack + time + 0.02);
}
// Note qui glisse et s'éteint
function ring(ctx, out, at, { wave = "sine", from, to = from, attack = 0.002, time, gain }) {
  const osc = ctx.createOscillator();
  osc.type = wave;
  osc.frequency.setValueAtTime(from, at);
  osc.frequency.exponentialRampToValueAtTime(to, at + attack + time);
  osc.connect(envelope(ctx, at, attack, time, gain)).connect(out);
  osc.start(at);
  osc.stop(at + attack + time + 0.02);
}
const vary = (v, share = 0.08) => v * (1 + (Math.random() - 0.5) * 2 * share);
// Tôle frappée : des résonances qui ne sont pas des multiples entre elles
function clang(ctx, out, at, base, gain, time) {
  const tune = vary(1);
  [[1, 1, 1], [2.32, 0.7, 0.8], [3.87, 0.55, 0.6], [5.13, 0.4, 0.45], [7.61, 0.3, 0.3], [10.4, 0.2, 0.2]].forEach(([k, g, t]) =>
    ring(ctx, out, at, { from: base * k * tune, to: base * k * tune * 0.985, time: time * t, gain: gain * g * 0.4 }));
}
function rubble(ctx, out, at, count, spread, gain, low = 300, high = 1800) {
  for (let i = 0; i < count; i++) {
    const when = at + Math.random() ** 1.6 * spread;
    hiss(ctx, out, when, { type: "bandpass", from: low + Math.random() * (high - low), q: 2.5, time: 0.03 + Math.random() * 0.07, gain: gain * (0.3 + Math.random() * 0.7) });
  }
}

const RECIPES = {
  shot(ctx, out, at) { // claquement, souffle, coup sourd, puis grondement qui roule
    hiss(ctx, out, at, { type: "highpass", from: 1500, to: 700, attack: 0.001, time: 0.07, gain: 1.1 });
    hiss(ctx, out, at, { from: vary(5200), to: 160, time: 0.42, gain: 1.5 });
    ring(ctx, out, at, { from: vary(125), to: 30, time: 0.42, gain: 1.6 });
    hiss(ctx, out, at + 0.05, { from: 620, to: 80, attack: 0.03, time: 1.9, gain: 1 });
  },
  cannon(ctx, out, at) { // le même, entendu depuis l'intérieur : sourd, avec la caisse qui résonne
    RECIPES.shot(ctx, out, at);
    clang(ctx, out, at + 0.01, 150, 0.35, 0.5);
    ring(ctx, out, at + 0.01, { from: 62, to: 26, time: 0.6, gain: 0.9 });
  },
  breech(ctx, out, at) { // la culasse s'ouvre, la douille tombe
    hiss(ctx, out, at, { type: "bandpass", from: 900, q: 3, time: 0.06, gain: 0.5 });
    clang(ctx, out, at + 0.02, 310, 0.25, 0.14);
    for (const [wait, g] of [[0.26, 0.3], [0.4, 0.17], [0.49, 0.1], [0.55, 0.06]]) clang(ctx, out, at + wait, 1450, g, 0.32);
  },
  load(ctx, out, at) { // un obus poussé dans la culasse, qui se verrouille
    hiss(ctx, out, at, { type: "bandpass", from: 500, to: 1500, q: 1.6, attack: 0.12, time: 0.12, gain: 0.35 });
    ring(ctx, out, at + 0.26, { from: 130, to: 70, time: 0.1, gain: 0.6 });
    hiss(ctx, out, at + 0.26, { type: "bandpass", from: 1300, q: 2, time: 0.06, gain: 0.7 });
    clang(ctx, out, at + 0.27, 420, 0.3, 0.16);
  },
  blast(ctx, out, at) { // obus qui éclate sur un mur
    hiss(ctx, out, at, { type: "highpass", from: 2200, to: 900, attack: 0.001, time: 0.05, gain: 0.9 });
    hiss(ctx, out, at, { from: vary(3600), to: 130, time: 0.36, gain: 1.2 });
    ring(ctx, out, at, { from: vary(150), to: 38, time: 0.28, gain: 1 });
    rubble(ctx, out, at + 0.12, 12, 0.7, 0.2, 900, 4200);
  },
  steel(ctx, out, at) {
    RECIPES.blast(ctx, out, at);
    clang(ctx, out, at, vary(230, 0.15), 0.75, 0.9);
  },
  ricochet(ctx, out, at) { // coup sec puis sifflement qui s'éloigne
    hiss(ctx, out, at, { type: "highpass", from: 2600, attack: 0.001, time: 0.05, gain: 0.8 });
    clang(ctx, out, at, vary(520, 0.15), 0.55, 0.4);
    const pitch = vary(2500, 0.2);
    ring(ctx, out, at + 0.02, { wave: "triangle", from: pitch, to: pitch * 0.32, attack: 0.02, time: 0.75, gain: 0.26 });
    hiss(ctx, out, at + 0.02, { type: "bandpass", from: pitch * 1.1, to: pitch * 0.35, q: 9, attack: 0.02, time: 0.8, gain: 1 });
  },
  armor(ctx, out, at) { // obus sur le blindage
    hiss(ctx, out, at, { type: "highpass", from: 1800, attack: 0.001, time: 0.06, gain: 1 });
    clang(ctx, out, at, vary(175, 0.1), 1.1, 1.1);
    ring(ctx, out, at, { from: 105, to: 36, time: 0.35, gain: 1.3 });
    hiss(ctx, out, at, { from: 2600, to: 150, time: 0.35, gain: 1 });
  },
  collapse(ctx, out, at) { // mur de briques qui s'effondre
    hiss(ctx, out, at, { from: 1500, to: 120, attack: 0.02, time: 0.9, gain: 0.9 });
    ring(ctx, out, at, { from: 85, to: 34, time: 0.4, gain: 0.8 });
    rubble(ctx, out, at, 34, 1.3, 0.7);
  },
  explosion(ctx, out, at) { // le char saute : deux coups, long grondement, débris
    for (const [wait, g] of [[0, 1], [0.13, 0.7]]) {
      hiss(ctx, out, at + wait, { type: "highpass", from: 1200, attack: 0.001, time: 0.09, gain: g });
      hiss(ctx, out, at + wait, { from: 4200, to: 90, time: 0.9, gain: 1.7 * g });
      ring(ctx, out, at + wait, { from: 95, to: 22, time: 0.9, gain: 1.8 * g });
    }
    hiss(ctx, out, at + 0.1, { from: 380, to: 45, attack: 0.1, time: 2.9, gain: 1.2 });
    rubble(ctx, out, at + 0.5, 26, 2, 0.35, 500, 3800);
    for (let i = 0; i < 5; i++) clang(ctx, out, at + 0.7 + Math.random() * 1.6, 300 + Math.random() * 900, 0.16, 0.3);
  },
  ground(ctx, out, at) { // obus qui éclate dans la terre : sourd, puis pluie de cailloux
    hiss(ctx, out, at, { from: vary(1500), to: 90, time: 0.45, gain: 1.3 });
    ring(ctx, out, at, { from: vary(95), to: 28, time: 0.4, gain: 1.4 });
    rubble(ctx, out, at + 0.25, 16, 0.9, 0.14, 700, 2600);
  },
  flyby(ctx, out, at) { // un obus passe tout près
    hiss(ctx, out, at, { type: "highpass", from: 3000, attack: 0.001, time: 0.03, gain: 0.9 });
    hiss(ctx, out, at, { type: "bandpass", from: 3400, to: 500, q: 2.2, attack: 0.03, time: 0.32, gain: 0.9 });
  },
  crate(ctx, out, at) { // caisse ouverte, matériel saisi
    ring(ctx, out, at, { from: 170, to: 90, time: 0.09, gain: 0.7 });
    hiss(ctx, out, at, { type: "bandpass", from: 800, q: 2, time: 0.08, gain: 0.8 });
    clang(ctx, out, at + 0.11, 700, 0.3, 0.15);
    clang(ctx, out, at + 0.22, 950, 0.3, 0.2);
  },
};

// ---------- Bruits continus ----------
// Boucles fabriquées une fois ; tout ce qui dépasse la fin revient au début : pas de raccord audible.
function loopBuffer(ctx, seconds, fill) {
  const size = Math.round(ctx.sampleRate * seconds), buffer = ctx.createBuffer(1, size, ctx.sampleRate), data = buffer.getChannelData(0);
  const hit = (at, time, wave) => {
    const start = Math.round(at * ctx.sampleRate), length = Math.round(time * ctx.sampleRate);
    for (let i = 0; i < length; i++) data[(start + i) % size] += wave(i / ctx.sampleRate);
  };
  fill(hit);
  let peak = 0;
  for (const v of data) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < size; i++) data[i] /= peak;
  return buffer;
}
const LOOPS = {
  engine: ctx => loopBuffer(ctx, 2, hit => { // gros diesel : 44 explosions par seconde, jamais tout à fait égales
    const cylinders = Array.from({ length: 11 }, () => between(0.65, 1));
    for (let k = 0; k < 88; k++) {
      const power = cylinders[k % 11] * between(0.9, 1.1), detune = between(0.96, 1.04);
      hit(k / 44 + between(0, 0.0015), 0.09, t => power * Math.exp(-t * 48) *
        (Math.sin(t * 6.283 * 72 * detune) + 0.6 * Math.sin(t * 6.283 * 141 * detune) + 0.3 * Math.sin(t * 6.283 * 305) + (Math.random() - 0.5) * 0.7 * Math.exp(-t * 90)));
    }
  }),
  tracks: ctx => loopBuffer(ctx, 2, hit => { // patins qui claquent sur les roues
    for (let k = 0; k < 28; k++) {
      const pitch = between(700, 1500), power = between(0.4, 1);
      hit(k / 14 + between(0, 0.012), 0.12, t => power * Math.exp(-t * 60) *
        (Math.sin(t * 6.283 * pitch) * 0.5 + Math.sin(t * 6.283 * pitch * 2.37) * 0.3 + (Math.random() - 0.5) * 1.6));
    }
    hit(0, 2, () => (Math.random() - 0.5) * 0.12);
  }),
  turret: ctx => loopBuffer(ctx, 1, hit => hit(0, 1, t => // moteur électrique et engrenages
    Math.sin(t * 6.283 * 220) * 0.5 + Math.sin(t * 6.283 * 441) * 0.35 + Math.sin(t * 6.283 * 1323) * 0.16 * (1 + Math.sin(t * 6.283 * 36)) + (Math.random() - 0.5) * 0.12)),
  fire: ctx => loopBuffer(ctx, 4, hit => { // brasier : souffle et craquements
    let low = 0;
    hit(0, 4, () => (low += ((Math.random() - 0.5) - low) * 0.05) * 1.6);
    for (let k = 0; k < 60; k++) { const power = between(0.05, 0.6) ** 2; hit(between(0, 4), 0.02, t => power * (Math.random() - 0.5) * 4 * Math.exp(-t * 260)); }
  }),
  wind: ctx => loopBuffer(ctx, 6, hit => {
    let low = 0;
    hit(0, 6, t => (low += ((Math.random() - 0.5) - low) * 0.02) * (1 + 0.5 * Math.sin(t * 6.283 / 6) + 0.3 * Math.sin(t * 6.283 / 2)));
  }),
};

let mixer = null, voices = 0;
function buildMixer(ctx) {
  const master = ctx.createGain(), squash = ctx.createDynamicsCompressor(), echo = ctx.createGain();
  master.gain.value = 0;
  squash.threshold.value = -16;
  squash.ratio.value = 5;
  squash.attack.value = 0.003;
  squash.release.value = 0.22;
  squash.connect(master).connect(ctx.destination);
  echo.gain.value = 0.32;
  if (graphics.effects > 0) { // écho du désert et des immeubles, coûteux sur téléphone
    const seconds = 2.2, size = Math.round(ctx.sampleRate * seconds), room = ctx.createBuffer(2, size, ctx.sampleRate);
    for (let side = 0; side < 2; side++) {
      const data = room.getChannelData(side);
      let soft = 0;
      for (let i = 0; i < size; i++) {
        const t = i / size;
        soft += ((Math.random() * 2 - 1) - soft) * mix(0.5, 0.06, t); // les aigus meurent d'abord
        data[i] = soft * Math.exp(-t * 6);
      }
      for (const at of side ? [0.11, 0.31, 0.52] : [0.08, 0.24, 0.6]) { // façades qui renvoient le coup
        for (let i = 0; i < 900; i++) data[Math.round(at * ctx.sampleRate) + i] += (Math.random() * 2 - 1) * Math.exp(-i / 260) * (0.7 - at);
      }
    }
    const hall = ctx.createConvolver();
    hall.buffer = room;
    echo.connect(hall).connect(squash);
  }
  const loop = (kind, cut) => {
    const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain(), pan = ctx.createStereoPanner();
    source.buffer = kind;
    source.loop = true;
    filter.frequency.value = cut;
    gain.gain.value = 0;
    source.connect(filter).connect(gain).connect(pan).connect(squash);
    source.start(0, Math.random() * kind.duration);
    return { source, filter, gain, pan };
  };
  const sounds = Object.fromEntries(Object.entries(LOOPS).map(([name, make]) => [name, make(ctx)]));
  return {
    ctx, master, squash, echo, wind: loop(sounds.wind, 500),
    tanks: [0, 1].map(() => ({ engine: loop(sounds.engine, 900), tracks: loop(sounds.tracks, 3500), turret: loop(sounds.turret, 1800), fire: loop(sounds.fire, 4000), rpm: 0.8, loading: true })),
  };
}

// Où et comment on entend un point du terrain : force, étouffement, gauche ou droite.
function hearFrom(x, y) {
  const ears = game.bots[1] ? [game.tanks[0]] : game.tanks;
  const t = ears.reduce((a, b) => Math.hypot(a.x - x, a.y - y) <= Math.hypot(b.x - x, b.y - y) ? a : b);
  const far = Math.hypot(t.x - x, t.y - y), side = angleDiff(Math.atan2(y - t.y, x - t.x), viewAngle(t));
  return { far, loud: 1 / (1 + (far / 230) ** 1.3), cut: Math.max(700, 17000 * Math.exp(-far / 330)), pan: ears.length > 1 || far < 25 ? 0 : Math.sin(side) * Math.min(0.85, far / 160) };
}

function playSound(name, x, y, { power = 1, wait = 0 } = {}) {
  if (!mixer || muted || voices >= MAX_VOICES) return;
  const { ctx, squash, echo } = mixer, { far, loud, cut, pan } = hearFrom(x, y);
  const gain = ctx.createGain(), filter = ctx.createBiquadFilter(), side = ctx.createStereoPanner();
  const inside = !thirdPerson && far < 25 ? 2600 : cut; // dans la tourelle, le blindage étouffe
  gain.gain.value = power * loud * 0.8;
  filter.frequency.value = inside;
  side.pan.value = pan;
  gain.connect(filter).connect(side);
  side.connect(squash);
  side.connect(echo);
  RECIPES[name](ctx, gain, ctx.currentTime + 0.005 + wait + far / SOUND_SPEED);
  voices++;
  setTimeout(() => { voices--; side.disconnect(); }, (wait + far / SOUND_SPEED + 4) * 1000);
}

// Appelé par game.js pour les bruits que l'image ne montre pas.
window.playRealSound = name => { if (name === "bonus") playSound("crate", game.tanks[0].x, game.tanks[0].y, { power: 0.7 }); };

let soundTime = 0;
function updateSounds(live) {
  if (!audio) return; // pas encore de clic : le navigateur interdit le son
  if (!mixer || mixer.ctx !== audio) mixer = buildMixer(audio);
  if ((soundTime += live) < 0.04 && live) return;
  const dt = soundTime, now = audio.currentTime, glide = (param, value, time = 0.08) => param.setTargetAtTime(value, now, time);
  soundTime = 0;
  const playing = !game.paused && game.state !== "menu" && game.state !== "gameover";
  glide(mixer.master.gain, muted || !playing ? 0 : prefs.volume / 100, 0.05);
  if (!playing) return;
  glide(mixer.wind.gain.gain, 0.05);
  game.tanks.forEach((t, i) => {
    const m = mixer.tanks[i], { loud, cut, pan, far } = hearFrom(t.x, t.y), alive = t.hp > 0;
    const inside = !thirdPerson && far < 25, speed = Math.abs(models[i].live.speed), turning = Math.abs(t.spin || 0);
    const effort = Math.min(1, speed / 130 + turning * 0.2);
    m.rpm += (0.78 + effort * 0.95 - m.rpm) * Math.min(1, dt * 2.6); // le régime monte et retombe lentement
    glide(m.engine.source.playbackRate, m.rpm);
    glide(m.engine.filter.frequency, Math.min(cut, inside ? 420 : 500 + effort * 900));
    glide(m.engine.gain.gain, alive ? loud * (0.2 + effort * 0.17) : 0, alive ? 0.08 : 0.4);
    glide(m.tracks.source.playbackRate, 0.35 + Math.min(1.3, speed / 100 + turning * 0.25));
    glide(m.tracks.filter.frequency, Math.min(cut, inside ? 900 : 3500));
    glide(m.tracks.gain.gain, alive ? loud * Math.min(0.2, speed / 130 * 0.2 + turning * 0.05) : 0);
    const sway = Math.min(1, Math.abs(t.sway || 0) / 1.9);
    glide(m.turret.source.playbackRate, 0.55 + sway * 0.55);
    glide(m.turret.gain.gain, alive && far < 25 && sway > 0.04 ? 0.02 + sway * 0.05 : 0, 0.05);
    glide(m.fire.gain.gain, alive ? 0 : loud * 0.45, 0.3);
    glide(m.fire.filter.frequency, Math.min(cut, 4000));
    for (const part of [m.engine, m.tracks, m.fire]) glide(part.pan.pan, pan);
    // Le chargeur enfourne l'obus suivant juste avant la fin du rechargement.
    if (t.cooldown > 0.55) m.loading = true;
    else if (m.loading && alive && far < 25 && game.heavy) { m.loading = false; playSound("load", t.x, t.y, { power: 0.45 }); }
  });
}
