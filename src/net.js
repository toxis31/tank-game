"use strict";

// Le réseau qui pilote un tank dans le jeu et dans la page « Entraînement » :
//   carte -> convolutions -+
//                          +-> dense -> dense -> actions + valeur
//   mesures ---------------+
// Les couches viennent de layers.js, les calculs de nn.c.
const grow = room;

// config : { layers, filters, kernel, neurons }
class Net extends Network {
  constructor(config, mapSize, mapChannels, measures, outputs) {
    super();
    this.config = { ...config };
    this.convs = [];
    const vision = [];
    let shape = [mapSize, mapSize, mapChannels];
    for (let i = 0; i < config.layers; i++) {
      // Une couche sur deux divise la taille de la carte par deux.
      const conv = new Conv2D(shape, { filters: config.filters * (i ? 2 : 1), kernel: config.kernel,
        strides: i % 2 ? 1 : 2, padding: "same", before: config.kernel >> 1 });
      const relu = new Activation(conv.output, "relu");
      this.convs.push({ size: conv.output[0], count: conv.filters, relu }); // pour l'affichage
      vision.push(conv, relu);
      shape = conv.output;
    }
    const body = [new Dense([volume(shape) + measures], config.neurons)];
    body.push(new Activation([config.neurons], "relu"), new Dense([config.neurons], config.neurons),
      new Activation([config.neurons], "relu"), new Dense([config.neurons], outputs, 0.05));
    this.assemble([mapSize, mapSize, mapChannels], vision, body, measures);
    this.build();
  }

  // Une étape d'Adam, avec gradient limité pour éviter les emballements.
  learn(rate, maxNorm = 0.5) {
    let sum = 0;
    for (const p of this.params) sum += this.space.c.sum_squares(p.size, adr(p.g));
    const norm = Math.sqrt(sum);
    if (!Number.isFinite(norm)) { // calcul aberrant : on ignore ce batch
      for (const { g } of this.params) g.fill(0);
      return;
    }
    this.update({ optimizer: "adam", rate, scale: norm > maxNorm ? maxNorm / norm : 1, epsilon: 1e-5 });
  }

  copyFrom(other) {
    this.params.forEach((p, i) => p.w.set(other.params[i].w));
  }

  // ----- Sauvegarde en texte -----
  exportWeights() {
    const bytes = new Uint8Array(this.getWeights().buffer);
    let text = "";
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
  }

  importWeights(base64) {
    const text = atob(base64), bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    const all = new Float32Array(bytes.buffer);
    if (all.length !== this.size) throw new Error("Sauvegarde incompatible");
    this.setWeights(all);
  }
}