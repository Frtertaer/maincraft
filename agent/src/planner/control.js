let nextControlToken = 1;

export class ControlOwnershipError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "ControlOwnershipError";
    this.code = "CONTROL_OWNERSHIP";
    Object.assign(this, details);
  }
}

function tokenMatches(token, candidate) {
  if (!token || !candidate) return false;
  if (typeof candidate === "object") return token === candidate || (candidate.id != null && token.id === candidate.id);
  return token.owner === String(candidate);
}

/**
 * Single owner for movement and hand use inside one planner step.
 *
 * Ownership is represented by an opaque token. A token is bound to the
 * connection generation visible when it was issued; changing generation or
 * aborting the controller invalidates it. Stage code must call assertOwner
 * after every await and must use guarded() for direct hand/motion calls, so
 * a step resumed after a reconnect cannot issue a stale attack/equip/goto.
 */
export class MotionControl {
  constructor({ generation = 0, now = Date.now } = {}) {
    this.generation = generation;
    this.now = now;
    this.current = null;
    this._abortListeners = new Set();
  }

  setGeneration(generation) {
    const next = Number(generation);
    if (!Number.isFinite(next) || next === this.generation) return;
    this.generation = next;
    this.abort("generation-change");
  }

  nextGeneration() {
    this.setGeneration(this.generation + 1);
    return this.generation;
  }

  _expired(token) {
    return Number.isFinite(token?.expiresAt) && token.expiresAt > 0 && this.now() >= token.expiresAt;
  }

  acquire(owner, { generation = this.generation, ttlMs = 0, meta = null } = {}) {
    const name = String(owner || "").trim();
    if (!name) throw new ControlOwnershipError("owner name is required", { reason: "owner-required" });
    if (generation !== this.generation) return null;
    if (this.current && this._expired(this.current)) this.abort("owner-expired");
    if (this.current) return null;
    const at = this.now();
    const token = {
      id: nextControlToken++,
      owner: name,
      generation,
      issuedAt: at,
      expiresAt: ttlMs > 0 ? at + ttlMs : 0,
      released: false,
      invalidated: false,
      meta,
    };
    this.current = token;
    return token;
  }

  release(tokenOrOwner) {
    const token = this.current;
    if (!tokenMatches(token, tokenOrOwner)) return false;
    token.released = true;
    this.current = null;
    return true;
  }

  abort(reason = "abort") {
    const token = this.current;
    if (!token) return false;
    token.invalidated = true;
    token.abortReason = reason;
    this.current = null;
    for (const listener of this._abortListeners) {
      try {
        listener(token, reason);
      } catch {
        /* abort listeners are best-effort */
      }
    }
    return true;
  }

  onAbort(listener) {
    this._abortListeners.add(listener);
    return () => this._abortListeners.delete(listener);
  }

  assertOwner(tokenOrOwner) {
    const token = this.current;
    if (!token) {
      throw new ControlOwnershipError("no movement/hand owner", { reason: "no-owner" });
    }
    if (!tokenMatches(token, tokenOrOwner)) {
      throw new ControlOwnershipError("movement/hand ownership mismatch", {
        reason: "owner-mismatch",
        owner: token.owner,
      });
    }
    if (token.released || token.invalidated) {
      throw new ControlOwnershipError("movement/hand owner is no longer active", {
        reason: token.released ? "released" : "invalidated",
        owner: token.owner,
      });
    }
    if (token.generation !== this.generation) {
      throw new ControlOwnershipError("movement/hand owner belongs to a stale connection generation", {
        reason: "stale-generation",
        owner: token.owner,
        generation: token.generation,
        currentGeneration: this.generation,
      });
    }
    if (this._expired(token)) {
      this.abort("owner-expired");
      throw new ControlOwnershipError("movement/hand owner expired", { reason: "owner-expired", owner: token.owner });
    }
    return true;
  }

  isOwner(tokenOrOwner) {
    try {
      this.assertOwner(tokenOrOwner);
      return true;
    } catch {
      return false;
    }
  }

  async exec(token, fn) {
    this.assertOwner(token);
    const result = await fn();
    this.assertOwner(token);
    return result;
  }

  /**
   * Token-checked convenience facade for the small set of body mutations the
   * expedition uses. Every call is checked before invocation and after its
   * promise settles; callers still assert before independent world reads when
   * the ordering matters.
   */
  guarded(bot, token) {
    const call = (name, ...args) => {
      this.assertOwner(token);
      const fn = bot?.[name];
      if (typeof fn !== "function") throw new Error(`bot.${name} unavailable`);
      return Promise.resolve(fn.apply(bot, args)).then((result) => {
        this.assertOwner(token);
        return result;
      });
    };
    return {
      assert: () => this.assertOwner(token),
      validate: () => this.isOwner(token),
      attack: (...args) => call("attack", ...args),
      equip: (...args) => call("equip", ...args),
      toss: (...args) => call("toss", ...args),
      consume: (...args) => call("consume", ...args),
      activateItem: (...args) => call("activateItem", ...args),
      lookAt: (...args) => call("lookAt", ...args),
      goto: (...args) => {
        this.assertOwner(token);
        const pf = bot?.pathfinder;
        if (typeof pf?.goto !== "function") throw new Error("bot.pathfinder.goto unavailable");
        return Promise.resolve(pf.goto(...args)).then((result) => {
          this.assertOwner(token);
          return result;
        });
      },
      setGoal: (...args) => {
        this.assertOwner(token);
        const result = bot?.pathfinder?.setGoal?.(...args);
        this.assertOwner(token);
        return result;
      },
    };
  }
}

export function assertControlOwner(control, token) {
  if (!control || !token) return true;
  return control.assertOwner(token);
}

export async function controlled(control, token, fn) {
  if (!control || !token) return await fn();
  return await control.exec(token, fn);
}
