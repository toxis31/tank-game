"use strict";

// Couches de réseau de neurones à la manière de Keras, pour la page « Cours ».
// Écrites pour être lues : une couche = forward, backward, params, ops.
// Données rangées comme dans Keras (channels_last) : [exemple][ligne][colonne][canal].

const room = (buffer, size) => buffer && buffer.length >= size ? buffer : new Float32Array(size);
const volume = shape => shape.reduce((a, b) => a * b, 1);

function normalRandom() {
  return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
}

// Un tableau de nombres appris. kind : "poids" (régularisés, quantifiés), "biais"
// ou "stat" (non entraînable). channels : nombre de filtres, pour la quantification par canal.
let dryRun = false; // vrai : on compte les paramètres sans créer les tableaux
class Variable {
  constructor(size, kind, channels = 1, deviation = 0, value = 0) {
    Object.assign(this, { size, kind, channels });
    if (dryRun) return;
    this.w = new Float32Array(size).fill(value);
    if (deviation) for (let i = 0; i < size; i++) this.w[i] = normalRandom() * deviation;
    this.g = new Float32Array(size);
    this.m = new Float32Array(size); // moments des optimiseurs
    this.v = new Float32Array(size);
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
class Conv2D {
  constructor(input, { filters, kernel, strides = 1, padding = "valid" }) {
    const [h, , c] = input, out = outputSize(h, kernel, strides, padding);
    Object.assign(this, { input, filters, kernel, strides, before: paddingBefore(h, kernel, strides, padding) });
    this.name = "Conv2D";
    this.detail = `${filters}, ${kernel}×${kernel}`;
    this.output = [out, out, filters];
    this.weight = new Variable(kernel * kernel * c * filters, "poids", filters, Math.sqrt(2 / (kernel * kernel * c)));
    this.bias = new Variable(filters, "biais");
    this.params = [this.weight, this.bias];
    this.ops = 2 * filters * out * out * kernel * kernel * c;
  }

  // Appelle visit(position d'entrée, position de sortie, position dans le noyau) pour chaque recouvrement.
  windows(n, visit) {
    const { input: [h, w, c], output: [oh, ow, oc], kernel, strides, before } = this;
    for (let b = 0; b < n; b++) {
      for (let oy = 0; oy < oh; oy++) {
        for (let ox = 0; ox < ow; ox++) {
          const o = ((b * oh + oy) * ow + ox) * oc;
          for (let ky = 0; ky < kernel; ky++) {
            const y = oy * strides - before + ky;
            if (y < 0 || y >= h) continue;
            for (let kx = 0; kx < kernel; kx++) {
              const x = ox * strides - before + kx;
              if (x < 0 || x >= w) continue;
              visit(((b * h + y) * w + x) * c, o, (ky * kernel + kx) * c);
            }
          }
        }
      }
    }
  }

  forward(x, n) {
    const filters = this.filters, c = this.input[2], w = this.weight.w, bias = this.bias.w;
    const total = n * volume(this.output), y = this.y = room(this.y, total);
    this.x = x;
    for (let i = 0; i < total; i += filters) for (let f = 0; f < filters; f++) y[i + f] = bias[f];
    this.windows(n, (i, o, k) => {
      for (let ic = 0; ic < c; ic++) {
        const value = x[i + ic];
        if (value === 0) continue; // la carte est surtout vide : on gagne du temps
        const at = (k + ic) * filters;
        for (let f = 0; f < filters; f++) y[o + f] += value * w[at + f];
      }
    });
    return y;
  }

  backward(gy, n) {
    const filters = this.filters, c = this.input[2], w = this.weight.w, gw = this.weight.g, gb = this.bias.g, x = this.x;
    const total = n * volume(this.output), size = n * volume(this.input);
    for (let i = 0; i < total; i += filters) for (let f = 0; f < filters; f++) gb[f] += gy[i + f];
    const gx = this.first ? null : (this.gx = room(this.gx, size)).fill(0, 0, size);
    this.windows(n, (i, o, k) => {
      for (let ic = 0; ic < c; ic++) {
        const value = x[i + ic];
        if (value === 0 && !gx) continue;
        const at = (k + ic) * filters;
        let sum = 0;
        for (let f = 0; f < filters; f++) {
          const g = gy[o + f];
          gw[at + f] += value * g;
          sum += w[at + f] * g;
        }
        if (gx) gx[i + ic] += sum;
      }
    });
    return gx;
  }
}

// Un noyau par canal, sans mélanger les canaux ni ajouter de biais.
class Depthwise {
  constructor(input, { kernel, strides = 1, padding = "valid" }) {
    const [h, , c] = input, out = outputSize(h, kernel, strides, padding);
    Object.assign(this, { input, kernel, strides, before: paddingBefore(h, kernel, strides, padding) });
    this.output = [out, out, c];
    this.weight = new Variable(kernel * kernel * c, "poids", c, 1 / kernel);
    this.params = [this.weight];
    this.windows = Conv2D.prototype.windows;
  }

  forward(x, n) {
    const c = this.input[2], w = this.weight.w, total = n * volume(this.output);
    const y = this.y = room(this.y, total);
    y.fill(0, 0, total);
    this.x = x;
    this.windows(n, (i, o, k) => { for (let f = 0; f < c; f++) y[o + f] += x[i + f] * w[k + f]; });
    return y;
  }

  backward(gy, n) {
    const c = this.input[2], w = this.weight.w, gw = this.weight.g, x = this.x, size = n * volume(this.input);
    const gx = this.gx = room(this.gx, size);
    gx.fill(0, 0, size);
    this.windows(n, (i, o, k) => {
      for (let f = 0; f < c; f++) {
        gw[k + f] += x[i + f] * gy[o + f];
        gx[i + f] += w[k + f] * gy[o + f];
      }
    });
    return gx;
  }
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
  forward(x, n) { return this.pointwise.forward(this.depthwise.forward(x, n), n); }
  backward(g, n) { return this.depthwise.backward(this.pointwise.backward(g, n), n); }
}

class Dense {
  constructor(input, units, gain = Math.SQRT2) {
    const inputs = volume(input);
    Object.assign(this, { inputs, units, name: "Dense", detail: `${units}`, output: [units], ops: 2 * inputs * units });
    this.weight = new Variable(inputs * units, "poids", 1, gain / Math.sqrt(inputs));
    this.bias = new Variable(units, "biais");
    this.params = [this.weight, this.bias];
  }

  forward(x, n) {
    const { inputs, units } = this, w = this.weight.w, bias = this.bias.w, y = this.y = room(this.y, n * units);
    this.x = x;
    for (let b = 0; b < n; b++) {
      const o = b * units;
      for (let j = 0; j < units; j++) y[o + j] = bias[j];
      for (let i = 0; i < inputs; i++) {
        const value = x[b * inputs + i];
        if (value === 0) continue;
        for (let j = 0, k = i * units; j < units; j++, k++) y[o + j] += value * w[k];
      }
    }
    return y;
  }

  backward(gy, n) {
    const { inputs, units, x } = this, w = this.weight.w, gw = this.weight.g, gb = this.bias.g;
    const gx = this.gx = room(this.gx, n * inputs);
    for (let b = 0; b < n; b++) {
      const o = b * units;
      for (let j = 0; j < units; j++) gb[j] += gy[o + j];
      for (let i = 0; i < inputs; i++) {
        const value = x[b * inputs + i];
        let sum = 0;
        for (let j = 0, k = i * units; j < units; j++, k++) {
          gw[k] += value * gy[o + j];
          sum += w[k] * gy[o + j];
        }
        gx[b * inputs + i] = sum;
      }
    }
    return gx;
  }
}

// f(x) et sa dérivée, écrite à partir de x et de y = f(x)
const ACTIVATIONS = {
  relu: { name: "ReLU", f: x => x > 0 ? x : 0, d: x => x > 0 ? 1 : 0 },
  leaky: { name: "Leaky ReLU", f: x => x > 0 ? x : 0.1 * x, d: x => x > 0 ? 1 : 0.1 },
  sigmoid: { name: "Sigmoïde", f: x => 1 / (1 + Math.exp(-x)), d: (x, y) => y * (1 - y) },
  tanh: { name: "Tanh", f: Math.tanh, d: (x, y) => 1 - y * y },
};

class Activation {
  constructor(input, kind) {
    Object.assign(this, { kind, length: volume(input), output: input, name: "Activation", detail: ACTIVATIONS[kind].name, params: [], ops: 0 });
  }
  forward(x, n) {
    const f = ACTIVATIONS[this.kind].f, total = n * this.length, y = this.y = room(this.y, total);
    this.x = x;
    for (let i = 0; i < total; i++) y[i] = f(x[i]);
    return y;
  }
  backward(gy, n) {
    const d = ACTIVATIONS[this.kind].d, total = n * this.length, gx = this.gx = room(this.gx, total);
    for (let i = 0; i < total; i++) gx[i] = gy[i] * d(this.x[i], this.y[i]);
    return gx;
  }
}

// Celui du Lab 1 : on centre sur les canaux, puis on garde partie positive ET négative.
class Antirectifier {
  constructor(input) {
    this.channels = input[input.length - 1];
    this.cells = volume(input) / this.channels;
    Object.assign(this, { name: "Antirectifier", detail: "canaux × 2", output: [...input.slice(0, -1), this.channels * 2], params: [], ops: 0 });
  }
  forward(x, n) {
    const c = this.channels, cells = n * this.cells, y = this.y = room(this.y, cells * c * 2);
    for (let i = 0; i < cells; i++) {
      let mean = 0;
      for (let k = 0; k < c; k++) mean += x[i * c + k] / c;
      for (let k = 0; k < c; k++) {
        const v = x[i * c + k] - mean;
        y[i * 2 * c + k] = v > 0 ? v : 0;
        y[i * 2 * c + c + k] = v < 0 ? -v : 0;
      }
    }
    return y;
  }
  backward(gy, n) {
    const c = this.channels, cells = n * this.cells, y = this.y, gx = this.gx = room(this.gx, cells * c);
    for (let i = 0; i < cells; i++) {
      let mean = 0;
      for (let k = 0; k < c; k++) {
        const p = i * 2 * c + k;
        gx[i * c + k] = (y[p] > 0 ? gy[p] : 0) - (y[p + c] > 0 ? gy[p + c] : 0);
        mean += gx[i * c + k] / c;
      }
      for (let k = 0; k < c; k++) gx[i * c + k] -= mean;
    }
    return gx;
  }
}

class Pooling2D {
  constructor(input, kind) {
    const out = outputSize(input[0], 2, 2, "valid");
    Object.assign(this, { input, kind, output: [out, out, input[2]], params: [], ops: 0,
      name: kind === "max" ? "MaxPooling2D" : "AveragePooling2D", detail: "2×2" });
  }
  forward(x, n) {
    const [h, w, c] = this.input, [oh, ow] = this.output, max = this.kind === "max";
    const total = n * oh * ow * c, y = this.y = room(this.y, total);
    const from = this.from = this.from && this.from.length >= total ? this.from : new Uint32Array(total);
    let o = 0;
    for (let b = 0; b < n; b++) for (let oy = 0; oy < oh; oy++) for (let ox = 0; ox < ow; ox++) for (let k = 0; k < c; k++, o++) {
      const a = ((b * h + oy * 2) * w + ox * 2) * c + k;
      const four = [a, a + c, a + w * c, a + w * c + c];
      if (max) {
        let best = four[0];
        for (const i of four) if (x[i] > x[best]) best = i;
        from[o] = best;
        y[o] = x[best];
      } else {
        from[o] = a;
        y[o] = (x[four[0]] + x[four[1]] + x[four[2]] + x[four[3]]) / 4;
      }
    }
    return y;
  }
  backward(gy, n) {
    const [, w, c] = this.input, size = n * volume(this.input), total = n * volume(this.output);
    const gx = this.gx = room(this.gx, size);
    gx.fill(0, 0, size);
    for (let o = 0; o < total; o++) {
      const a = this.from[o];
      if (this.kind === "max") gx[a] += gy[o];
      else for (const i of [a, a + c, a + w * c, a + w * c + c]) gx[i] += gy[o] / 4;
    }
    return gx;
  }
}

class GlobalAveragePooling2D {
  constructor(input) {
    Object.assign(this, { cells: input[0] * input[1], channels: input[2], output: [input[2]], params: [], ops: 0, name: "GlobalAveragePooling2D", detail: "" });
  }
  forward(x, n) {
    const { cells, channels } = this, y = this.y = room(this.y, n * channels);
    y.fill(0, 0, n * channels);
    for (let b = 0, p = 0; b < n; b++) for (let i = 0; i < cells; i++) for (let k = 0; k < channels; k++) y[b * channels + k] += x[p++] / cells;
    return y;
  }
  backward(gy, n) {
    const { cells, channels } = this, gx = this.gx = room(this.gx, n * cells * channels);
    for (let b = 0, p = 0; b < n; b++) for (let i = 0; i < cells; i++) for (let k = 0; k < channels; k++) gx[p++] = gy[b * channels + k] / cells;
    return gx;
  }
}

class Flatten {
  constructor(input) { Object.assign(this, { output: [volume(input)], params: [], ops: 0, name: "Flatten", detail: "" }); }
  forward(x) { return x; }
  backward(g) { return g; }
}

// Normalise chaque canal ; en inférence, utilise les moyennes glissantes.
class BatchNormalization {
  constructor(input) {
    const c = this.channels = input[input.length - 1];
    Object.assign(this, { cells: volume(input) / c, output: input, ops: 0, name: "BatchNormalization", detail: "" });
    this.gamma = new Variable(c, "biais", 1, 0, 1);
    this.beta = new Variable(c, "biais");
    this.mean = new Variable(c, "stat");
    this.variance = new Variable(c, "stat", 1, 0, 1);
    this.params = [this.gamma, this.beta, this.mean, this.variance];
  }
  forward(x, n, training) {
    const c = this.channels, cells = n * this.cells, y = this.y = room(this.y, cells * c), z = this.z = room(this.z, cells * c);
    let mean = this.mean.w, variance = this.variance.w;
    if (training) {
      mean = new Float32Array(c);
      variance = new Float32Array(c);
      for (let i = 0; i < cells; i++) for (let k = 0; k < c; k++) mean[k] += x[i * c + k] / cells;
      for (let i = 0; i < cells; i++) for (let k = 0; k < c; k++) variance[k] += (x[i * c + k] - mean[k]) ** 2 / cells;
      for (let k = 0; k < c; k++) {
        this.mean.w[k] = 0.9 * this.mean.w[k] + 0.1 * mean[k];
        this.variance.w[k] = 0.9 * this.variance.w[k] + 0.1 * variance[k];
      }
    }
    this.scale = Float32Array.from(variance, v => 1 / Math.sqrt(v + 1e-3));
    for (let i = 0; i < cells; i++) for (let k = 0, p = i * c; k < c; k++, p++) {
      z[p] = (x[p] - mean[k]) * this.scale[k];
      y[p] = this.gamma.w[k] * z[p] + this.beta.w[k];
    }
    return y;
  }
  backward(gy, n) {
    const c = this.channels, cells = n * this.cells, { z, scale } = this, gx = this.gx = room(this.gx, cells * c);
    const sum = new Float32Array(c), sumZ = new Float32Array(c);
    for (let i = 0; i < cells; i++) for (let k = 0, p = i * c; k < c; k++, p++) { sum[k] += gy[p]; sumZ[k] += gy[p] * z[p]; }
    for (let k = 0; k < c; k++) { this.beta.g[k] += sum[k]; this.gamma.g[k] += sumZ[k]; }
    for (let i = 0; i < cells; i++) for (let k = 0, p = i * c; k < c; k++, p++) {
      gx[p] = this.gamma.w[k] * scale[k] * (gy[p] - sum[k] / cells - z[p] * sumZ[k] / cells);
    }
    return gx;
  }
}

class Dropout {
  constructor(input, rate) { Object.assign(this, { rate, length: volume(input), output: input, params: [], ops: 0, name: "Dropout", detail: String(rate).replace(".", ",") }); }
  forward(x, n, training) {
    this.active = training;
    if (!training) return x;
    const total = n * this.length, y = this.y = room(this.y, total), mask = this.mask = room(this.mask, total), keep = 1 - this.rate;
    for (let i = 0; i < total; i++) { mask[i] = Math.random() < keep ? 1 / keep : 0; y[i] = x[i] * mask[i]; }
    return y;
  }
  backward(gy, n) {
    if (!this.active) return gy;
    for (let i = 0; i < n * this.length; i++) gy[i] *= this.mask[i];
    return gy;
  }
}

// ---------- Modèle ----------
// config : { convs: [filtres par couche], kernel, strides, padding, separable, pooling: max|moyenne|aucun,
//            head: flatten|gap, dense: [unités], activation, batchNorm, dropout, measures: vrai/faux }
class Model {
  constructor(config, { map, measures, outputs }) {
    this.config = structuredClone(config);
    this.mapShape = map;
    this.measures = config.measures ? measures : 0;
    this.outputs = outputs;
    this.vision = []; // couches qui voient la carte
    this.body = [];   // couches après Flatten ou GAP

    let shape = map;
    const see = layer => { this.vision.push(layer); shape = layer.output; };
    const activate = add => add(config.activation === "antirectifier" ? new Antirectifier(shape) : new Activation(shape, config.activation));
    config.convs.forEach((filters, i) => {
      const options = { filters, kernel: config.kernel, strides: i ? 1 : config.strides, padding: config.padding };
      see(config.separable && i ? new SeparableConv2D(shape, options) : new Conv2D(shape, options));
      if (config.batchNorm) see(new BatchNormalization(shape));
      activate(see);
      if (config.pooling !== "aucun" && i < 2) see(new Pooling2D(shape, config.pooling)); // comme dans le Lab 1
    });
    if (this.vision.length) this.vision[0].first = true;
    see(config.head === "gap" && config.convs.length ? new GlobalAveragePooling2D(shape) : new Flatten(shape));

    this.seen = shape[0];
    shape = [this.seen + this.measures];
    const add = layer => { this.body.push(layer); shape = layer.output; };
    for (const units of config.dense) {
      add(new Dense(shape, units));
      add(new Activation(shape, config.activation === "antirectifier" ? "relu" : config.activation));
    }
    if (config.dropout) add(new Dropout(shape, config.dropout));
    add(new Dense(shape, outputs, 0.3));
    this.body[this.body.length - 1].softmax = true;

    this.layers = [...this.vision, ...this.body];
    this.params = this.layers.flatMap(l => l.params);
    this.steps = 0;
  }

  // ----- Ce que model.summary() et les exercices demandent -----
  get size() { return this.params.reduce((n, p) => n + p.size, 0); }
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

  // ----- Calcul -----
  forward(map, measures, n, training = false) {
    const pass = (x, layer) => {
      const y = layer.forward(x, n, training);
      if (layer.range) { // calibration : plage des activations
        const total = n * volume(layer.output);
        for (let i = 0; i < total; i++) { layer.range.min = Math.min(layer.range.min, y[i]); layer.range.max = Math.max(layer.range.max, y[i]); }
      }
      if (layer.grid) roundToGrid(y, n * volume(layer.output), layer.grid);
      return y;
    };
    let x = this.vision.reduce(pass, map);
    if (this.measures) {
      const width = this.seen + this.measures, joined = this.joined = room(this.joined, n * width);
      for (let b = 0; b < n; b++) {
        for (let i = 0; i < this.seen; i++) joined[b * width + i] = x[b * this.seen + i];
        for (let i = 0; i < this.measures; i++) joined[b * width + this.seen + i] = measures[b * this.measures + i];
      }
      x = joined;
    }
    return this.body.reduce(pass, x);
  }

  backward(g, n) {
    g = this.body.reduceRight((grad, layer) => layer.backward(grad, n), g);
    if (this.measures) {
      const width = this.seen + this.measures, back = this.back = room(this.back, n * this.seen);
      for (let b = 0; b < n; b++) for (let i = 0; i < this.seen; i++) back[b * this.seen + i] = g[b * width + i];
      g = back;
    }
    this.vision.reduceRight((grad, layer) => layer.backward(grad, n), g);
  }

  // Une mise à jour des poids. lambda : régularisation L2 (ridge), sur les poids seulement.
  update({ optimizer, rate, lambda = 0 }) {
    this.steps++;
    const fixM = 1 - 0.9 ** this.steps, fixV = 1 - 0.999 ** this.steps;
    for (const p of this.params) {
      if (p.kind === "stat") continue;
      const { w, g, m, v } = p, decay = p.kind === "poids" ? lambda : 0;
      for (let i = 0; i < w.length; i++) {
        const d = g[i] + decay * w[i];
        if (optimizer === "adam") {
          m[i] = 0.9 * m[i] + 0.1 * d;
          v[i] = 0.999 * v[i] + 0.001 * d * d;
          w[i] -= rate * (m[i] / fixM) / (Math.sqrt(v[i] / fixV) + 1e-7);
        } else if (optimizer === "momentum") {
          m[i] = 0.9 * m[i] + d;
          w[i] -= rate * m[i];
        } else {
          w[i] -= rate * d;
        }
        g[i] = 0;
      }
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

// Compte sans calculer : { size, frozen, ops, largest, rows } ou { error }.
function inspect(config, shape) {
  dryRun = true;
  try {
    const m = new Model(config, shape);
    return { size: m.size, frozen: m.frozen, ops: m.ops, largest: m.largestTensor, rows: m.summary() };
  } catch (error) {
    return { error: error.message };
  } finally {
    dryRun = false;
  }
}
