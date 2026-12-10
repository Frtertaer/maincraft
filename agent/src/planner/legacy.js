/** The only bridge from the utility planner into not-yet-migrated progression goals. */
export function normalizeLegacyResult(result, fallbackPhase = "wood") {
  const r = result && typeof result === "object" ? result : {};
  const out = {
    ok: r.ok === true,
    phase: r.phase || fallbackPhase,
    message: String(r.message || "legacy step"),
  };
  if (r.milestone != null) out.milestone = r.milestone;
  if (r.telemetry != null) out.telemetry = r.telemetry;
  return out;
}

/**
 * Serializes access to progressionStep. The planner invokes this adapter at
 * most once for a planner step; the in-flight guard additionally prevents an
 * orphaned/re-entered step from starting a second concurrent legacy action.
 */
export class LegacyAdapter {
  constructor(progressionStep) {
    if (typeof progressionStep !== "function") throw new Error("LegacyAdapter needs progressionStep");
    this.progressionStep = progressionStep;
    this.calls = 0;
    this.skippedBusy = 0;
    this._inFlight = false;
  }

  async step(bot, mcData, state, log) {
    const fallbackPhase = state?.phase || bot?._plannerPhase || "wood";
    if (this._inFlight) {
      this.skippedBusy += 1;
      return { ok: false, phase: fallbackPhase, message: "legacy busy — duplicate call suppressed" };
    }
    this._inFlight = true;
    this.calls += 1;
    try {
      const result = await this.progressionStep(bot, mcData, state, log);
      return normalizeLegacyResult(result, fallbackPhase);
    } finally {
      this._inFlight = false;
    }
  }
}

export function createLegacyAdapter(progressionStep) {
  return new LegacyAdapter(progressionStep);
}
