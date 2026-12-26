"use strict";

// Couches de réseau de neurones à la manière de Keras, pour la page « Cours ».
// Chaque couche décrit ses dimensions et ses poids ; les calculs sont en C (nn.c).
// Données rangées comme dans Keras (channels_last) : [exemple][ligne][colonne][canal].

const room = (buffer, size) => buffer && buffer.length >= size ? buffer : new Float32Array(size);
const volume = shape => shape.reduce((a, b) => a * b, 1);

function normalRandom() {
  return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
}

// Un tableau de nombres appris. kind : "poids" (régularisés, quantifiés), "biais"
// ou "stat" (non entraînable). channels : nombre de filtres, pour la quantification par canal.
class Variable {
  constructor(size, kind, channels = 1, deviation = 0, value = 0) {
    Object.assign(this, { size, kind, channels, deviation, value });
  }
  place(space) { // w : valeurs, g : gradient, m et v : moments des optimiseurs
    for (const key of ["w", "g", "m", "v"]) space.add(this, key, this.size, false);
  }
  initialize() {
    if (this.value) this.w.fill(this.value);
    if (this.deviation) for (let i = 0; i < this.size; i++) this.w[i] = normalRandom() * this.deviation;
  }
}

// ---------- Dimensions de sortie ----------
// valid : ⌊(H − K)/S⌋ + 1      same : ⌈H/S⌉
function outputSize(size, kernel, stride, padding) {
  if (padding === "same") return Math.ceil(size / stride);
  if (size < kernel) {
    throw new Error(`Dimension négative : l'image ne fait plus que ${size} × ${size}, trop petit pour un noyau ${kernel} × ${kernel} en 'valid'.`);
  }
  return Math.floor((size - kernel) / stride) + 1;
}
function paddingBefore(size, kernel, stride, padding) {
  if (padding !== "same") return 0;
  return Math.max(0, (Math.ceil(size / stride) - 1) * stride + kernel - size) >> 1;
}

// ---------- Couches ----------
// x : entrée, y : sortie ; gx et gy : gradients correspondants. n : exemples du batch.
class Layer {
  place(space) {
    this.space = space;
    (this.params || []).forEach(p => p.place(space));
    space.add(this, "y", volume(this.output));
    space.add(this, "gx", volume(this.input));
  }
}

class Conv2D extends Layer {
  constructor(input, { filters, kernel, strides = 1, padding = "valid", before }) {
    super();
    const [h, , c] = input, out = outputSize(h, kernel, strides, padding);
    Object.assign(this, { input, filters, kernel, strides, before: before === undefined ? paddingBefore(h, kernel, strides, padding) : before });
    this.name = "Conv2D";
    this.detail = `${filters}, ${kernel}×${kernel}`;
    this.output = [out, out, filters];
    this.weight = new Variable(kernel * kernel * c * filters, "poids", filters, Math.sqrt(2 / (kernel * kernel * c)));
    this.bias = new Variable(filters, "biais");
    this.params = [this.weight, this.bias];
    this.ops = 2 * filters * out * out * kernel * kernel * c;
  }
  sizes(n) { return [n, this.input[0], this.input[2], this.output[0], this.filters, this.kernel, this.strides, this.before]; }
  forward(x, n) {
    this.x = x;
    this.space.c.conv_forward(...this.sizes(n), adr(x), adr(this.weight.w), adr(this.bias.w), adr(this.y));
    return this.y;
  }
  backward(gy, n) {
    this.space.c.conv_backward(...this.sizes(n), adr(this.x), adr(this.weight.w), adr(gy), adr(this.weight.g), adr(this.bias.g),
      this.first ? 0 : adr(this.gx));
    return this.gx;
  }
}

// Un noyau par canal, sans mélanger les canaux ni ajouter de biais.
class Depthwise extends Layer {
  constructor(input, { kernel, strides = 1, padding = "valid" }) {
    super();
    const [h, , c] = input, out = outputSize(h, kernel, strides, padding);
    Object.assign(this, { input, kernel, strides, before: paddingBefore(h, kernel, strides, padding) });
    this.output = [out, out, c];
    this.weight = new Variable(kernel * kernel * c, "poids", c, 1 / kernel);
    this.params = [this.weight];
  }
  run(x, n, gy) {
    const { input: [h, , c], output: [oh], kernel, strides, before, weight } = this;
    this.space.c.depthwise(n, h, c, oh, kernel, strides, before, adr(x), adr(weight.w), adr(this.y), adr(gy), adr(weight.g), adr(this.gx));
  }
  forward(x, n) { this.x = x; this.run(x, n, null); return this.y; }
  backward(gy, n) { this.run(this.x, n, gy); return this.gx; }
}

class SeparableConv2D {
  constructor(input, options) {
    const { filters, kernel } = options;
    this.name = "SeparableConv2D";
    this.detail = `${filters}, ${kernel}×${kernel}`;
    this.depthwise = new Depthwise(input, options);
    this.pointwise = new Conv2D(this.depthwise.output, { filters, kernel: 1 });
    this.output = this.pointwise.output;
    this.params = [...this.depthwise.params, ...this.pointwise.params];
    this.ops = 2 * this.output[0] * this.output[1] * (kernel * kernel + filters) * input[2];
  }
  place(space) { this.depthwise.place(space); this.pointwise.place(space); }
  forward(x, n) { return this.pointwise.forward(this.depthwise.forward(x, n), n); }
  backward(g, n) { return this.depthwise.backward(this.pointwise.backward(g, n), n); }
}

class Dense extends Layer {
  constructor(input, units, gain = Math.SQRT2) {
    super();
    const inputs = volume(input);
    Object.assign(this, { input, inputs, units, name: "Dense", detail: `${units}`, output: [units], ops: 2 * inputs * units });
    this.weight = new Variable(inputs * units, "poids", 1, gain / Math.sqrt(inputs));
    this.bias = new Variable(units, "biais");
    this.params = [this.weight, this.bias];
  }
  forward(x, n) {
    this.x = x;
    this.space.c.dense_forward(n, this.inputs, this.units, adr(x), adr(this.weight.w), adr(this.bias.w), adr(this.y));
    return this.y;
  }
  backward(gy, n) {
    this.space.c.dense_backward(n, this.inputs, this.units, adr(this.x), adr(this.weight.w), adr(gy),
      adr(this.weight.g), adr(this.bias.g), this.first ? 0 : adr(this.gx));
    return this.gx;
  }
}

const ACTIVATIONS = { relu: "ReLU", leaky: "Leaky ReLU", sigmoid: "Sigmoïde", tanh: "Tanh" };
class Activation extends Layer {
  constructor(input, kind) {
    super();
    Object.assign(this, { code: Object.keys(ACTIVATIONS).indexOf(kind), length: volume(input), input, output: input,
      name: "Activation", detail: ACTIVATIONS[kind], params: [], ops: 0 });
  }
  forward(x, n) { this.space.c.activate(this.code, n * this.length, adr(x), adr(this.y)); return this.y; }
  backward(gy, n) { this.space.c.activate_backward(this.code, n * this.length, adr(this.y), adr(gy), adr(this.gx)); return this.gx; }
}

// Celui du Lab 1 : on centre sur les canaux, puis on garde partie positive ET négative.
class Antirectifier extends Layer {
  constructor(input) {
    super();
    this.channels = input[input.length - 1];
    this.cells = volume(input) / this.channels;
    Object.assign(this, { input, name: "Antirectifier", detail: "canaux × 2", output: [...input.slice(0, -1), this.channels * 2], params: [], ops: 0 });
  }
  forward(x, n) { this.space.c.antirectifier(n * this.cells, this.channels, adr(x), adr(this.y)); return this.y; }
  backward(gy, n) { this.space.c.antirectifier_backward(n * this.cells, this.channels, adr(this.y), adr(gy), adr(this.gx)); return this.gx; }
}

class Pooling2D extends Layer {
  constructor(input, kind) {
    super();
    const out = outputSize(input[0], 2, 2, "valid");
    Object.assign(this, { input, max: kind === "max" ? 1 : 0, output: [out, out, input[2]], params: [], ops: 0,
      name: kind === "max" ? "MaxPooling2D" : "AveragePooling2D", detail: "2×2" });
  }
  forward(x, n) {
    this.x = x;
    this.space.c.pooling(n, this.input[0], this.input[2], this.output[0], this.max, adr(x), adr(this.y));
    return this.y;
  }
  backward(gy, n) {
    this.space.c.pooling_backward(n, this.input[0], this.input[2], this.output[0], this.max, adr(this.x), adr(this.y), adr(gy), adr(this.gx));
    return this.gx;
  }
}

class GlobalAveragePooling2D extends Layer {
  constructor(input) {
    super();
    Object.assign(this, { input, cells: input[0] * input[1], channels: input[2], output: [input[2]], params: [], ops: 0, name: "GlobalAveragePooling2D", detail: "" });
  }
  forward(x, n) { this.space.c.average_all(n, this.cells, this.channels, adr(x), adr(this.y)); return this.y; }
  backward(gy, n) { this.space.c.average_all_backward(n, this.cells, this.channels, adr(gy), adr(this.gx)); return this.gx; }
}

class Flatten {
  constructor(input) { Object.assign(this, { output: [volume(input)], params: [], ops: 0, name: "Flatten", detail: "" }); }
  place() { /* rien à calculer */ }
  forward(x) { return x; }
  backward(g) { return g; }
}

// Normalise chaque canal ; en inférence, utilise les moyennes glissantes.
class BatchNormalization extends Layer {
  constructor(input) {
    super();
    const c = this.channels = input[input.length - 1];
    Object.assign(this, { cells: volume(input) / c, input, output: input, ops: 0, name: "BatchNormalization", detail: "" });
    this.gamma = new Variable(c, "biais", 1, 0, 1);
    this.beta = new Variable(c, "biais");
    this.mean = new Variable(c, "stat");
    this.variance = new Variable(c, "stat", 1, 0, 1);
    this.params = [this.gamma, this.beta, this.mean, this.variance];
  }
  place(space) {
    super.place(space);
    space.add(this, "z", volume(this.input));
    space.add(this, "tmp", 3 * this.channels, false);
  }
  forward(x, n, training) {
    this.space.c.batch_norm(n * this.cells, this.channels, training ? 1 : 0, adr(x), adr(this.y), adr(this.z),
      adr(this.gamma.w), adr(this.beta.w), adr(this.mean.w), adr(this.variance.w), adr(this.tmp));
    return this.y;
  }
  backward(gy, n) {
    this.space.c.batch_norm_backward(n * this.cells, this.channels, adr(this.z), adr(gy), adr(this.gx),
      adr(this.gamma.w), adr(this.gamma.g), adr(this.beta.g), adr(this.tmp));
    return this.gx;
  }
}

class Dropout extends Layer {
  constructor(input, rate) {
    super();
    Object.assign(this, { rate, length: volume(input), input, output: input, params: [], ops: 0, name: "Dropout", detail: String(rate).replace(".", ",") });
  }
  place(space) { super.place(space); space.add(this, "mask", this.length); }
  forward(x, n, training) {
    this.active = training;
    if (!training) return x;
    this.space.c.dropout(n * this.length, 1 - this.rate, Math.floor(Math.random() * 2 ** 32), adr(x), adr(this.mask), adr(this.y));
    return this.y;
  }
  backward(gy, n) {
    if (!this.active) return gy;
    this.space.c.multiply(n * this.length, adr(gy), adr(this.mask), adr(this.gx));
    return this.gx;
  }
}

// ---------- Réseau ----------
// vision : couches qui voient la carte ; body : couches qui suivent, une fois
// les mesures ajoutées. Sert au modèle du cours (Model) et au pilote du jeu (Net).
const OPTIMIZERS = { adam: 0, momentum: 1, sgd: 2 };
class Network {
  assemble(mapShape, vision, body, measures) {
    Object.assign(this, { mapShape, vision, body, measures, steps: 0, layers: [...vision, ...body] });
    this.outputs = volume(body[body.length - 1].output);
    this.seen = volume(vision.length ? vision[vision.length - 1].output : mapShape);
    this.params = this.layers.flatMap(l => l.params);
    const learner = this.layers.find(l => l.params.length);
    learner.first = true; // elle lit la carte : inutile de calculer le gradient de son entrée
  }

  // Crée la mémoire et tire les poids au sort.
  build() {
    const space = this.space = new Workspace(), width = this.seen + this.measures;
    space.add(this, "input", volume(this.mapShape));
    space.add(this, "gradient", this.outputs);
    if (this.measures) { space.add(this, "extra", this.measures); space.add(this, "joined", width); space.add(this, "back", this.seen); }
    this.layers.forEach(l => l.place(space));
    space.reserve(1);
    this.params.forEach(p => p.initialize());
  }

  get size() { return this.params.reduce((n, p) => n + p.size, 0); }

  forward(map, measures, n, training = false) {
    this.space.reserve(n);
    this.input.set(map.length === n * volume(this.mapShape) ? map : map.subarray(0, n * volume(this.mapShape)));
    let x = this.input;
    for (const layer of this.vision) x = this.pass(layer, x, n, training);
    if (this.measures) {
      this.extra.set(measures.length === n * this.measures ? measures : measures.subarray(0, n * this.measures));
      this.space.c.join(n, this.seen, this.measures, adr(x), adr(this.extra), adr(this.joined));
      x = this.joined;
    }
    for (const layer of this.body) x = this.pass(layer, x, n, training);
    return x;
  }
  pass(layer, x, n, training) { return layer.forward(x, n, training); }

  // g : dérivée de l'erreur par rapport à chaque sortie du dernier forward
  backward(g, n) {
    this.gradient.set(g.length === n * this.outputs ? g : g.subarray(0, n * this.outputs));
    g = this.gradient;
    for (let i = this.body.length - 1; i >= 0; i--) g = this.body[i].backward(g, n);
    if (!this.vision.some(l => l.params.length)) return;
    if (this.measures) {
      this.space.c.split(n, this.seen, this.measures, adr(g), adr(this.back));
      g = this.back;
    }
    for (let i = this.vision.length - 1; i >= 0; i--) g = this.vision[i].backward(g, n);
  }

  // Une mise à jour des poids. lambda : régularisation L2 (ridge), sur les poids seulement.
  update({ optimizer, rate, lambda = 0, scale = 1, epsilon = 1e-7 }) {
    this.steps++;
    const fixM = 1 - 0.9 ** this.steps, fixV = 1 - 0.999 ** this.steps;
    for (const p of this.params) {
      if (p.kind === "stat") continue;
      this.space.c.update(OPTIMIZERS[optimizer], p.size, adr(p.w), adr(p.g), adr(p.m), adr(p.v),
        rate, p.kind === "poids" ? lambda : 0, scale, fixM, fixV, epsilon);
    }
  }

  // ----- Échange de poids entre la page et l'entraîneur -----
  getWeights() {
    const all = new Float32Array(this.size);
    let at = 0;
    for (const { w } of this.params) { all.set(w, at); at += w.length; }
    return all;
  }
  setWeights(all) {
    let at = 0;
    for (const { w } of this.params) { w.set(all.subarray(at, at + w.length)); at += w.length; }
  }
}

// ---------- Modèle ----------
// config : { convs: [filtres par couche], kernel, strides, padding, separable, pooling: max|moyenne|aucun,
//            head: flatten|gap, dense: [unités], activation, batchNorm, dropout, measures: vrai/faux }
class Model extends Network {
  constructor(config, { map, measures, outputs }, countOnly = false) {
    super();
    this.config = structuredClone(config);
    measures = config.measures ? measures : 0;
    const vision = [], body = [];
    let shape = map;
    const see = layer => { vision.push(layer); shape = layer.output; };
    config.convs.forEach((filters, i) => {
      const options = { filters, kernel: config.kernel, strides: i ? 1 : config.strides, padding: config.padding };
      see(config.separable && i ? new SeparableConv2D(shape, options) : new Conv2D(shape, options));
      if (config.batchNorm) see(new BatchNormalization(shape));
      see(config.activation === "antirectifier" ? new Antirectifier(shape) : new Activation(shape, config.activation));
      if (config.pooling !== "aucun" && i < 2) see(new Pooling2D(shape, config.pooling)); // comme dans le Lab 1
    });
    see(config.head === "gap" && config.convs.length ? new GlobalAveragePooling2D(shape) : new Flatten(shape));

    shape = [shape[0] + measures];
    const add = layer => { body.push(layer); shape = layer.output; };
    for (const units of config.dense) {
      add(new Dense(shape, units));
      add(new Activation(shape, config.activation === "antirectifier" ? "relu" : config.activation));
    }
    if (config.dropout) add(new Dropout(shape, config.dropout));
    add(new Dense(shape, outputs, 0.3));
    body[body.length - 1].softmax = true;

    this.assemble(map, vision, body, measures);
    if (!countOnly) this.build();
  }

  // ----- Ce que model.summary() et les exercices demandent -----
  get frozen() { return this.params.reduce((n, p) => n + (p.kind === "stat" ? p.size : 0), 0); }
  get ops() { return this.layers.reduce((n, l) => n + l.ops, 0); }
  get largestTensor() { return Math.max(volume(this.mapShape), ...this.layers.map(l => volume(l.output))); }
  summary() {
    const rows = [{ name: "Entrée", detail: "carte", output: this.mapShape, params: 0, ops: 0 }];
    const row = l => rows.push({ name: l.name, detail: l.softmax ? `${l.detail}, softmax` : l.detail, output: l.output,
      params: l.params.reduce((n, p) => n + p.size, 0), ops: l.ops });
    this.vision.forEach(row);
    if (this.measures) rows.push({ name: "Concatenate", detail: `+ ${this.measures} mesures`, output: [this.seen + this.measures], params: 0, ops: 0 });
    this.body.forEach(row);
    return rows;
  }

  // ----- Calcul, avec mesure ou arrondi des activations si on quantifie -----
  pass(layer, x, n, training) {
    const y = layer.forward(x, n, training);
    if (layer.range) { // calibration : plage des activations
      const total = n * volume(layer.output);
      for (let i = 0; i < total; i++) { layer.range.min = Math.min(layer.range.min, y[i]); layer.range.max = Math.max(layer.range.max, y[i]); }
    }
    if (layer.grid) roundToGrid(y, n * volume(layer.output), layer.grid);
    return y;
  }
}

// ---------- Quantification ----------
// Q(r) = round(r/S) + Z, puis on revient au réel : r = S·(q − Z). Le réseau calcule
// ainsi avec exactement les valeurs qu'aurait la puce, à l'arrondi final près.
const FORMATS = {
  FP32: { bits: 32 }, BF16: { bits: 16 }, INT8: { bits: 8, integer: true },
  INT4: { bits: 4, integer: true }, INT2: { bits: 2, integer: true },
};

function roundToGrid(values, count, { scale, zero, low, high }) {
  for (let i = 0; i < count; i++) {
    const q = Math.min(high, Math.max(low, Math.round(values[i] / scale) + zero));
    values[i] = scale * (q - zero);
  }
}

const bfFloat = new Float32Array(1), bfBits = new Uint32Array(bfFloat.buffer);
function toBF16(x) { // 1 bit de signe, 8 d'exposant, 7 de mantisse
  bfFloat[0] = x;
  bfBits[0] = (bfBits[0] + 0x8000) & 0xffff0000;
  return bfFloat[0];
}

// Poids : symétrique, Z = 0, dans [−127, 127] pour INT8 (spécification TF Lite).
function quantizeWeights(model, format, perChannel) {
  if (format === "FP32") return;
  if (format === "BF16") {
    for (const { w } of model.params) for (let i = 0; i < w.length; i++) w[i] = toBF16(w[i]);
    return;
  }
  const high = 2 ** (FORMATS[format].bits - 1) - 1;
  for (const p of model.params) {
    if (p.kind !== "poids") continue; // les biais restent en INT32 : aucune perte visible
    const groups = perChannel ? p.channels : 1, largest = new Float32Array(groups);
    for (let i = 0; i < p.w.length; i++) largest[i % groups] = Math.max(largest[i % groups], Math.abs(p.w[i]));
    for (let i = 0; i < p.w.length; i++) {
      const scale = largest[i % groups] / high;
      if (scale) p.w[i] = Math.round(p.w[i] / scale) * scale;
    }
  }
}

// Activations : asymétrique sur 8 bits, par tenseur, d'après un échantillon représentatif.
function calibrate(model, map, measures, n) {
  for (const layer of model.layers) { layer.grid = null; layer.range = { min: 0, max: 0 }; }
  model.forward(map, measures, n);
  for (const layer of model.layers) {
    const { min, max } = layer.range, scale = (max - min) / 255 || 1;
    layer.range = null;
    layer.grid = { scale, zero: Math.round(-128 - min / scale), low: -128, high: 127 };
  }
}
const grids = model => model.layers.map(l => l.grid || null);
const setGrids = (model, list) => model.layers.forEach((l, i) => { l.grid = list ? list[i] : null; });

// Élagage : met à zéro la part `sparsity` des poids les plus petits.
function prune(model, sparsity) {
  if (!sparsity) return;
  const all = [];
  for (const p of model.params) if (p.kind === "poids") for (const w of p.w) all.push(Math.abs(w));
  const limit = Float32Array.from(all).sort()[Math.min(all.length - 1, Math.floor(all.length * sparsity))];
  for (const p of model.params) if (p.kind === "poids") for (let i = 0; i < p.w.length; i++) if (Math.abs(p.w[i]) < limit) p.w[i] = 0;
}

// Compte sans rien calculer ni réserver : { size, frozen, ops, largest, rows } ou { error }.
function inspect(config, shape) {
  try {
    const m = new Model(config, shape, true);
    return { size: m.size, frozen: m.frozen, ops: m.ops, largest: m.largestTensor, rows: m.summary() };
  } catch (error) {
    return { error: error.message };
  }
}