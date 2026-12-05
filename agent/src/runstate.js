/**
 * Shared "what is the bot doing right now" tag for benchmark telemetry.
 * progression.js / actions.js / clear-run.js call act(name) on entry into
 * any major operation; the run harness samples getAct() every ~500ms to
 * build the per-action time breakdown table. Module-level because most
 * progression helpers do not receive the run state object.
 */
let _act = null;

export function act(name) {
  _act = name;
}

export function getAct() {
  return _act;
}

export function clearAct() {
  _act = null;
}


export function loopPaceMs({ phase = "", message = "", moved = false, roofLeg = false } = {}) {
  if (roofLeg && moved) return 80;
  if (moved) return 120;
  const msg = String(message || "");
  if (phase === "blaze" && /^(camp blaze spawner|blaze fire danger hold|blaze fire blocks camp|blaze bailout held)$/.test(msg)) return 200;
  if (phase === "wood" || phase === "stone") return 1200;
  return 800;
}

// Diagnostic counters that live below the log layer — action results like
// "wet goal rejected" return to callers that never print them, so matching
// the string in the log would count zero forever. bump() at the source,
// the harness folds these into its own counter table every sample.
const _counters = {};

export function bump(name, n = 1) {
  _counters[name] = (_counters[name] || 0) + n;
}

export function getCounters() {
  return _counters;
}
