/** Fail — a stage step could not reach its goal; `reason` is a short machine-readable code for the run table. */
export class Fail extends Error {
  constructor(reason, detail = "") {
    super(detail ? `${reason}: ${detail}` : reason);
    this.reason = reason;
  }
}
/** Alarm — the survival layer needs the controls now. Thrown out of any awaited tick; the runner handles and retries. */
export class Alarm extends Error {
  constructor(threat) {
    super(`alarm: ${threat.kind}`);
    this.threat = threat;
  }
}
/** Dead — the bot died. Ends the run in hardcore mode. */
export class Dead extends Error {
  constructor() { super("dead"); this.reason = "dead"; }
}
