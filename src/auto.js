"use strict";

// Mode automatique : enchaîne les étapes de l'entraînement sans aucun réglage (chargé par trainer.js).
// La recette vient de mesures (tests/champion.py) : imiter l'expert, l'affronter en apprenant seule,
// puis varier les adversaires en apprenant de plus en plus doucement. Un examen régulier, sans
// apprentissage, décide de la suite. Seule la meilleure version est gardée.
const AUTO = {
  imitate: 300000,                // décisions d'imitation
  every: 250000,                  // décisions entre deux examens
  exam: 200,                      // manches par examen
  ready: 0.75, patience: 3000000, // de quoi passer aux finitions : ce score, ou cette durée
  polish: 2000000,                // durée des finitions
  rates: [0.0002, 0.00005],       // vitesse d'apprentissage, au début et à la fin des finitions
  fall: 0.25,                     // deux examens de suite si loin du record : on y revient
};
const AUTO_BASE = {
  method: "recompenses", opponent: "expert", randomStart: true, arenas: 16, speed: "max",
  rate: 0.0003, batch: 128, passes: 3, gamma: 0.97, curiosity: 0.005,
  rewards: { hit: 1, hurt: 1.5, win: 1, aim: 1, approach: 1, waste: 0, bonus: 0.3 },
};
const AUTO_STAGES = {
  imitation: { method: "imitation", rate: 0.001 },
  expert: {},
  // Elle sait viser et approcher : seule la victoire compte désormais. Vision plus lointaine,
  // et plus d'arènes pour des corrections plus sûres.
  finitions: { opponent: "melange", curiosity: 0.002, gamma: 0.985, arenas: 36, batch: 256,
    rewards: { hit: 1, hurt: 1, win: 3, aim: 0.2, approach: 0.3, waste: 0, bonus: 0.3 } },
};

function startAuto(wanted, saved) {
  const same = saved && saved.rules === wanted;
  // Ce qui était en cours avec d'autres règles ne sert plus.
  generation++;
  if (!same && sensesOf(net.config) !== sensesOf({ senses: wanted })) { // elle ne perçoit pas ce qu'il faut : IA neuve
    makeNet({ ...net.config, senses: wanted });
    progress = newProgress();
    postMessage({ type: "ready", size: net.size, config: net.config, progress });
  }
  arenas = [];
  batchData = null;
  heat = 0;
  rules = wanted;
  auto = { rules, stage: "debut", from: progress.decisions, next: 0, exams: [], best: null, low: 0, final: null, ...(same ? saved : {}) };
  if (same && saved.best) auto.best = { ...saved.best, weights: net.exportWeights() };
  enterStage(auto.stage, true);
}

function stopAuto(manual) {
  if (auto && auto.best) net.importWeights(auto.best.weights);
  auto = null;
  generation++;
  arenas = [];
  batchData = null;
  settings = manual;
  progress.results = [];
  progress.rewards = [];
  memory = null;
}

function enterStage(stage, resuming = false) {
  auto.stage = stage;
  if (!resuming) {
    if (stage === "finitions" && auto.best) net.importWeights(auto.best.weights); // on perfectionne la meilleure
    auto.from = progress.decisions;
    auto.next = progress.decisions + (stage === "imitation" ? AUTO.imitate : AUTO.every);
  }
  settings = { ...AUTO_BASE, ...AUTO_STAGES[stage], network: net.config,
    heavy: rules === "realiste", field: rules === "realiste" ? "tous" : "classique" };
  memory = null;
  progress.results = [];
  progress.rewards = [];
  rival.copyFrom(net);
}

// Ce que la page affiche, et ce qui est sauvegardé.
const autoSaved = () => ({ ...auto, best: auto.best && { score: auto.best.score, rounds: auto.best.rounds, at: auto.best.at } });
function autoReport(examining = false) {
  const span = { imitation: AUTO.imitate, expert: AUTO.patience, finitions: AUTO.polish }[auto.stage];
  return { ...autoSaved(), examining, part: span ? Math.min(1, (progress.decisions - auto.from) / span) : 0 };
}
const tellAuto = examining => postMessage({ type: "auto", auto: autoReport(examining) });

async function autoStep() {
  if (auto.stage === "debut") {
    // Une IA déjà entraînée passe un examen, pour ne pas recommencer ce qu'elle sait faire.
    let score = 0;
    if (progress.decisions > 0) {
      score = await autoExam();
      if (score === null) return;
    }
    enterStage(score >= AUTO.ready ? "finitions" : score >= 0.25 ? "expert" : "imitation");
    tellAuto(false);
    return;
  }
  if (auto.stage === "fini") enterStage("finitions"); // relancée par l'utilisateur : encore un tour
  if (auto.stage === "finitions") {
    const part = Math.min(1, (progress.decisions - auto.from) / AUTO.polish);
    settings.rate = AUTO.rates[0] * (AUTO.rates[1] / AUTO.rates[0]) ** part;
  }
  const mine = generation;
  await iterate();
  if (mine !== generation || progress.decisions < auto.next) return;

  const score = await autoExam();
  if (score === null) return;
  auto.next = progress.decisions + AUTO.every;
  const spent = progress.decisions - auto.from;
  if (auto.stage === "imitation") enterStage("expert");
  else if (auto.stage === "expert" && (score >= AUTO.ready || spent >= AUTO.patience)) enterStage("finitions");
  else if (auto.stage === "finitions" && spent >= AUTO.polish) { await finishAuto(); return; }
  tellAuto(false);
}

// Victoires contre l'expert, sur des manches qui ne servent qu'à mesurer. null si interrompu.
async function autoExam() {
  tellAuto(true);
  let result = await takeExam("expert", AUTO.exam, heat);
  if (!result) return null;
  // Un record peut être un coup de chance : on le vérifie avec d'autres manches.
  if (!auto.best || result.win / result.rounds >= auto.best.score) {
    const again = await takeExam("expert", AUTO.exam, heat);
    if (!again) return null;
    result = { win: result.win + again.win, rounds: result.rounds + again.rounds };
  }
  const score = result.win / result.rounds;
  auto.exams.push({ at: progress.decisions, score });
  if (!auto.best || score >= auto.best.score) {
    auto.best = { score, rounds: result.rounds, at: progress.decisions, weights: net.exportWeights() };
    auto.final = null;
    postMessage({ type: "brain", brain: exportBrain(), reason: "record" });
  }
  auto.low = score < auto.best.score - AUTO.fall ? auto.low + 1 : 0;
  if (auto.low >= 2) { // elle a désappris : retour au record
    net.importWeights(auto.best.weights);
    auto.low = 0;
  }
  return score;
}

// Bilan : la version gardée rejoue des manches neuves contre chaque bot, puis on s'arrête.
async function finishAuto() {
  net.importWeights(auto.best.weights);
  tellAuto(true);
  const final = {};
  for (const name of ["facile", "moyen", "difficile", "expert"]) {
    const result = await takeExam(name, AUTO.exam, heat);
    if (!result) return;
    final[name] = result.win / result.rounds;
  }
  auto.final = final;
  auto.stage = "fini";
  running = false;
  tellAuto(false);
  postMessage({ type: "finished" });
}
