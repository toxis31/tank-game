"use strict";

// Le modèle roofline de votre cours, formule par formule (fiche ECSAM, « Formulaire de calcul »).

// chip : mac (unités MAC), clock (MHz), dram (MHz), bus (octets), pj (pJ/OP), nj (nJ par octet de DRAM), batch
// work : params, bytes (octets par paramètre), ops (OP par image)
function roofline(chip, work) {
  const peak = chip.mac * 2 * chip.clock * 1e6;       // 1 MAC = 2 OP
  const bandwidth = 2 * chip.dram * 1e6 * chip.bus;   // DDR : 2 transferts par cycle
  const load = work.params * work.bytes;
  const one = work.ops / load;                        // intensité à batch = 1
  const intensity = one * chip.batch;
  const throughput = Math.min(peak, bandwidth * intensity);
  const latency = chip.batch * work.ops / throughput; // d'un batch entier
  const compute = work.ops * chip.pj * 1e-12;
  const memory = load * chip.nj * 1e-9 / chip.batch;
  return {
    peak, bandwidth, load, intensity, throughput, latency, compute, memory,
    corner: peak / bandwidth,
    memoryBound: intensity < peak / bandwidth,
    fps: chip.batch / latency,
    minBus: Math.ceil(peak / intensity / (2 * chip.dram * 1e6)),
    minBatch: Math.ceil(peak / (bandwidth * one) - 1e-9),
    energy: compute + memory,
  };
}

// Puces et réseaux des exercices ; « expect » : ce que donnent vos corrigés.
const CHIPS = {
  petite: { label: "Petite puce (fiche, exemple 7)",
    chip: { mac: 4, clock: 100, dram: 100, bus: 1, pj: 1, nj: 0.16, batch: 1 },
    work: { label: "CNN de l'exemple 5", params: 20842, bytes: 1, ops: 2722432 },
    expect: "Corrigé : 0,8 GOP/s, coin à 4 OP/o, I ≈ 131, 3,4 ms par image." },
  asic: { label: "ASIC 16 × 8 MAC (cours 07)",
    chip: { mac: 128, clock: 700, dram: 1600, bus: 4, pj: 2, nj: 0.625, batch: 1 },
    work: { label: "30 M paramètres FP16, 300 MOP", params: 30e6, bytes: 2, ops: 300e6 },
    expect: "Corrigé : 179,2 GOP/s de crête, 64 GOP/s atteints, batch minimal 3, bus nécessaire 12 octets. Vos notes donnent 23 octets : elles divisent par 1,6 au lieu de 3,2 (le DDR compte double)." },
  myriad: { label: "Movidius Myriad X (cours 07)",
    chip: { mac: 64, clock: 700, dram: 1600, bus: 4, pj: 2, nj: 0.625, batch: 1 },
    work: { label: "100 M paramètres BF16, 10 GOP", params: 100e6, bytes: 2, ops: 10e9 },
    expect: "Corrigé : 89,6 GOP/s, coin à 7 OP/o, I = 50, environ 9 images par seconde." },
  examen22: { label: "ASIC 256 MAC (examen 2022)",
    chip: { mac: 256, clock: 1200, dram: 1600, bus: 4, pj: 1.5, nj: 0.625, batch: 1 },
    work: { label: "50 M paramètres INT8, 500 MOP", params: 50e6, bytes: 1, ops: 500e6 },
    expect: "Corrigé : 614,4 GOP/s de crête, 128 GOP/s atteints, bus nécessaire 20 octets, batch minimal 5." },
  examen23: { label: "32 SHAVE à 2 GHz (examen 2023)",
    chip: { mac: 128, clock: 2000, dram: 1000, bus: 4, pj: 1, nj: 0.5, batch: 1 },
    work: { label: "100 M paramètres BF16, 10 GOP", params: 100e6, bytes: 2, ops: 10e9 },
    expect: "Corrigé : coin à 64 OP/o, I = 50, donc limité par la mémoire : 400 GOP/s, 25 ms, 40 images par seconde." },
};
