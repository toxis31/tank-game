"use strict";

// Pont entre les couches et les calculs en C (nn.c, compilé dans nn-wasm.js).
// Les poids et les tampons d'un réseau vivent dans la mémoire du module C ;
// ici, chacun reste un Float32Array ordinaire qui pointe dedans.
// Deux variantes : la rapide utilise des instructions que seuls les navigateurs récents acceptent.
const NN_MODULE = (() => {
  const [fast, plain] = [NN_WASM_FMA, NN_WASM].map(text => Uint8Array.from(atob(text), c => c.charCodeAt(0)));
  return new WebAssembly.Module(WebAssembly.validate(fast) ? fast : plain);
})();
const PAGE = 65536;
const adr = view => view ? view.byteOffset : 0; // ce que le C appelle un pointeur

class Workspace {
  constructor() {
    this.slots = [];
    this.room = 0; // nombre d'exemples que les tampons peuvent contenir
  }

  // Réserve owner[key] : size nombres, ou size par exemple du batch si perExample.
  add(owner, key, size, perExample = true) { this.slots.push({ owner, key, size, perExample }); }

  // Agrandit la mémoire si besoin. Les poids sont recopiés, les tampons repartent vides.
  reserve(n) {
    if (n <= this.room) return;
    const length = s => s.size * (s.perExample ? n : 1), padded = count => Math.ceil(count / 4) * 16;
    const start = Workspace.base || (Workspace.base = Workspace.measure());
    const bytes = this.slots.reduce((sum, s) => sum + padded(length(s)), start), pages = Math.max(NN_PAGES, Math.ceil(bytes / PAGE));
    const memory = new WebAssembly.Memory({ initial: pages, maximum: pages });
    this.c = new WebAssembly.Instance(NN_MODULE, { env: { memory } }).exports;
    let at = start;
    for (const s of this.slots) {
      const view = new Float32Array(memory.buffer, at, length(s));
      if (!s.perExample && s.owner[s.key]) view.set(s.owner[s.key]);
      s.owner[s.key] = view;
      at += padded(view.length);
    }
    this.room = n;
  }

  // Place occupée par la pile et les tampons propres au C.
  static measure() {
    const pages = NN_PAGES, memory = new WebAssembly.Memory({ initial: pages, maximum: pages });
    return Math.ceil(new WebAssembly.Instance(NN_MODULE, { env: { memory } }).exports.__heap_base.value / 16) * 16;
  }
}