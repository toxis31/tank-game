"use strict";

// Petit réseau de neurones, sans bibliothèque :
//   carte -> convolutions -+
//                          +-> dense -> dense -> actions + valeur
//   mesures ---------------+
// Les calculs sautent les zéros (carte presque vide, neurones ReLU éteints),
// ce qui les rend assez rapides pour s'entraîner dans le navigateur.

const grow = (buffer, size) => buffer && buffer.length >= size ? buffer : new Float32Array(size);

function gaussian() {
  return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
}

// Poids, gradient et moments d'Adam
class Param {
  constructor(size, deviation = 0) {
    this.w = new Float32Array(size);
    this.g = new Float32Array(size);
    this.m = new Float32Array(size);
    this.v = new Float32Array(size);
    if (deviation) for (let i = 0; i < size; i++) this.w[i] = gaussian() * deviation;
  }
}

// Convolution + ReLU. Données rangées [image][ligne][colonne][canal].
class Conv {
  constructor(size, inC, outC, kernel, stride, first) {
    Object.assign(this, { size, inC, outC, kernel, stride, first });
    this.outSize = Math.floor((size - 1) / stride) + 1;
    this.outLength = this.outSize * this.outSize * outC;
    this.weight = new Param(kernel * kernel * inC * outC, Math.sqrt(2 / (kernel * kernel * inC)));
    this.bias = new Param(outC);
  }

  // Appelle visit(entrée, sortie, poids) pour chaque liaison d'une entrée non nulle.
  forward(x, batch) {
    const { size, inC, outC, kernel, stride, outSize } = this, pad = kernel >> 1;
    const w = this.weight.w, bias = this.bias.w, total = batch * this.outLength;
    const out = this.out = grow(this.out, total);
    this.x = x;
    for (let i = 0; i < total; i += outC) for (let c = 0; c < outC; c++) out[i + c] = bias[c];
    let p = 0;
    for (let b = 0; b < batch; b++) {
      const base = b * this.outLength;
      for (let iy = 0; iy < size; iy++) {
        const y0 = Math.max(0, Math.ceil((iy + pad - kernel + 1) / stride));
        const y1 = Math.min(outSize - 1, Math.floor((iy + pad) / stride));
        for (let ix = 0; ix < size; ix++) {
          const x0 = Math.max(0, Math.ceil((ix + pad - kernel + 1) / stride));
          const x1 = Math.min(outSize - 1, Math.floor((ix + pad) / stride));
          for (let ic = 0; ic < inC; ic++) {
            const value = x[p++];
            if (value === 0) continue;
            for (let oy = y0; oy <= y1; oy++) {
              const ky = iy - oy * stride + pad;
              for (let ox = x0; ox <= x1; ox++) {
                const kx = ix - ox * stride + pad;
                const o = base + (oy * outSize + ox) * outC;
                const k = ((ky * kernel + kx) * inC + ic) * outC;
                for (let c = 0; c < outC; c++) out[o + c] += value * w[k + c];
              }
            }
          }
        }
      }
    }
    for (let i = 0; i < total; i++) if (out[i] < 0) out[i] = 0;
    return out;
  }

  backward(grad, batch) {
    const { size, inC, outC, kernel, stride, outSize, out, x, first } = this, pad = kernel >> 1;
    const w = this.weight.w, gw = this.weight.g, gb = this.bias.g;
    const total = batch * this.outLength, inLength = size * size * inC;
    for (let i = 0; i < total; i++) if (out[i] === 0) grad[i] = 0;
    for (let i = 0; i < total; i += outC) for (let c = 0; c < outC; c++) gb[c] += grad[i + c];
    const gin = first ? null : (this.gin = grow(this.gin, batch * inLength));
    if (gin) gin.fill(0, 0, batch * inLength);
    let p = -1;
    for (let b = 0; b < batch; b++) {
      const base = b * this.outLength;
      for (let iy = 0; iy < size; iy++) {
        const y0 = Math.max(0, Math.ceil((iy + pad - kernel + 1) / stride));
        const y1 = Math.min(outSize - 1, Math.floor((iy + pad) / stride));
        for (let ix = 0; ix < size; ix++) {
          const x0 = Math.max(0, Math.ceil((ix + pad - kernel + 1) / stride));
          const x1 = Math.min(outSize - 1, Math.floor((ix + pad) / stride));
          for (let ic = 0; ic < inC; ic++) {
            const value = x[++p];
            if (value === 0) continue; // entrée ReLU éteinte : gradient nul aussi
            let sum = 0;
            for (let oy = y0; oy <= y1; oy++) {
              const ky = iy - oy * stride + pad;
              for (let ox = x0; ox <= x1; ox++) {
                const kx = ix - ox * stride + pad;
                const o = base + (oy * outSize + ox) * outC;
                const k = ((ky * kernel + kx) * inC + ic) * outC;
                for (let c = 0; c < outC; c++) {
                  const g = grad[o + c];
                  gw[k + c] += value * g;
                  sum += w[k + c] * g;
                }
              }
            }
            if (gin) gin[p] = sum;
          }
        }
      }
    }
    return gin;
  }
}

class Dense {
  constructor(inputs, outputs, relu, gain = Math.SQRT2) {
    Object.assign(this, { inputs, outputs, relu });
    this.weight = new Param(inputs * outputs, gain / Math.sqrt(inputs));
    this.bias = new Param(outputs);
  }

  forward(x, batch) {
    const { inputs, outputs, relu } = this, w = this.weight.w, bias = this.bias.w;
    const out = this.out = grow(this.out, batch * outputs);
    this.x = x;
    for (let b = 0; b < batch; b++) {
      const o = b * outputs, p = b * inputs;
      for (let j = 0; j < outputs; j++) out[o + j] = bias[j];
      for (let i = 0; i < inputs; i++) {
        const value = x[p + i];
        if (value === 0) continue;
        const k = i * outputs;
        for (let j = 0; j < outputs; j++) out[o + j] += value * w[k + j];
      }
      if (relu) for (let j = 0; j < outputs; j++) if (out[o + j] < 0) out[o + j] = 0;
    }
    return out;
  }

  backward(grad, batch) {
    const { inputs, outputs, relu, out, x } = this;
    const w = this.weight.w, gw = this.weight.g, gb = this.bias.g;
    const gin = this.gin = grow(this.gin, batch * inputs);
    for (let b = 0; b < batch; b++) {
      const o = b * outputs, p = b * inputs;
      for (let j = 0; j < outputs; j++) {
        if (relu && out[o + j] === 0) grad[o + j] = 0;
        gb[j] += grad[o + j];
      }
      for (let i = 0; i < inputs; i++) {
        const value = x[p + i];
        if (value === 0) { gin[p + i] = 0; continue; }
        const k = i * outputs;
        let sum = 0;
        for (let j = 0; j < outputs; j++) {
          const g = grad[o + j];
          gw[k + j] += value * g;
          sum += w[k + j] * g;
        }
        gin[p + i] = sum;
      }
    }
    return gin;
  }
}

// config : { layers, filters, kernel, neurons }
class Net {
  constructor(config, mapSize, mapChannels, measures, outputs) {
    this.config = { ...config };
    this.measures = measures;
    this.outputs = outputs;
    this.convs = [];
    let size = mapSize, channels = mapChannels;
    for (let i = 0; i < config.layers; i++) {
      const filters = config.filters * (i ? 2 : 1);
      // Une couche sur deux divise la taille de la carte par deux.
      const conv = new Conv(size, channels, filters, config.kernel, i % 2 ? 1 : 2, i === 0);
      this.convs.push(conv);
      size = conv.outSize;
      channels = filters;
    }
    this.flat = size * size * channels;
    this.dense = [
      new Dense(this.flat + measures, config.neurons, true),
      new Dense(config.neurons, config.neurons, true),
      new Dense(config.neurons, outputs, false, 0.05),
    ];
    this.params = [...this.convs, ...this.dense].flatMap(l => [l.weight, l.bias]);
    this.steps = 0;
  }

  get size() { return this.params.reduce((n, p) => n + p.w.length, 0); }

  forward(map, measures, batch) {
    let x = map;
    for (const conv of this.convs) x = conv.forward(x, batch);
    const width = this.flat + this.measures;
    const joined = this.joined = grow(this.joined, batch * width);
    for (let b = 0; b < batch; b++) {
      joined.set(x.subarray(b * this.flat, (b + 1) * this.flat), b * width);
      joined.set(measures.subarray(b * this.measures, (b + 1) * this.measures), b * width + this.flat);
    }
    return this.dense.reduce((data, layer) => layer.forward(data, batch), joined);
  }

  // grad : dérivée de l'erreur par rapport à chaque sortie du dernier forward
  backward(grad, batch) {
    for (let i = this.dense.length - 1; i >= 0; i--) grad = this.dense[i].backward(grad, batch);
    if (!this.convs.length) return;
    const width = this.flat + this.measures;
    const back = this.back = grow(this.back, batch * this.flat);
    for (let b = 0; b < batch; b++) back.set(grad.subarray(b * width, b * width + this.flat), b * this.flat);
    grad = back;
    for (let i = this.convs.length - 1; i >= 0; i--) grad = this.convs[i].backward(grad, batch);
  }

  // Une étape d'Adam, avec gradient limité pour éviter les emballements.
  update(rate, maxNorm = 0.5) {
    let norm = 0;
    for (const { g } of this.params) for (let i = 0; i < g.length; i++) norm += g[i] * g[i];
    norm = Math.sqrt(norm);
    if (!Number.isFinite(norm)) { // calcul aberrant : on ignore ce batch
      for (const { g } of this.params) g.fill(0);
      return;
    }
    const scale = norm > maxNorm ? maxNorm / norm : 1;
    this.steps++;
    const fixM = 1 - Math.pow(0.9, this.steps), fixV = 1 - Math.pow(0.999, this.steps);
    const step = rate / fixM;
    for (const { w, g, m, v } of this.params) {
      for (let i = 0; i < w.length; i++) {
        const d = g[i] * scale;
        m[i] = 0.9 * m[i] + 0.1 * d;
        v[i] = 0.999 * v[i] + 0.001 * d * d;
        w[i] -= step * m[i] / (Math.sqrt(v[i] / fixV) + 1e-5);
        g[i] = 0;
      }
    }
  }

  copyFrom(other) {
    this.params.forEach((p, i) => p.w.set(other.params[i].w));
  }

  // ----- Sauvegarde en texte -----
  exportWeights() {
    const all = new Float32Array(this.size);
    let at = 0;
    for (const { w } of this.params) { all.set(w, at); at += w.length; }
    const bytes = new Uint8Array(all.buffer);
    let text = "";
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
  }

  importWeights(base64) {
    const text = atob(base64), bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    const all = new Float32Array(bytes.buffer);
    if (all.length !== this.size) throw new Error("Sauvegarde incompatible");
    let at = 0;
    for (const { w } of this.params) { w.set(all.subarray(at, at + w.length)); at += w.length; }
  }
}
