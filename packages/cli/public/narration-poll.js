/**
 * DOM-independent narration-settlement poller (ADR-0024 "МАСТЕР" voice).
 *
 * The browser must not guess "is the narration ready yet?" by elapsed time:
 * the server journal DTO now reports a per-turn `narrationState`
 * (`pending`/`ready`/`unavailable`/`not_requested`). This module owns the only
 * state a stale-tick needs: one live session per generation. Every rearm
 * cancels the previous timer and bumps the generation; a tick that resolves
 * after a newer session started discovers its generation is stale and exits
 * without touching state or scheduling a timer. Two concurrent ticks can
 * therefore never create two timers.
 *
 * Stop conditions are explicit decisions, not fixed timeouts:
 *   - `ready`      -> chronicle updated, stop
 *   - `unavailable`/`not_requested` -> stop
 *   - `pending`    -> continue polling
 *   - world change or exit           -> cancelled by caller before the tick
 *   - watchdog (default 150s)        -> only protects against a wedged state
 */
/** Exact lifecycle lookup; legacy time-only lookup is safe only if unique. */
export function resolveNarrationPollState(turns, { targetNarrationHandle = null, targetWorldTime = null } = {}) {
  const candidates = Array.isArray(turns) ? turns : [];
  if (targetNarrationHandle) {
    const matches = candidates.filter((turn) => turn.narrationHandle === targetNarrationHandle);
    // An exact target is armed only after a positive pending receipt. A
    // page without that row does not repeal the receipt.
    if (matches.length === 0) return "pending";
    // A command's narration is projected onto BOTH its event turn and its
    // paired conversation turn. They share one handle and therefore describe
    // one lifecycle row, not an ambiguous legacy lookup. Keep polling while
    // any projection still says pending; a persisted ready row wins over a
    // stale in-memory pending/unavailable status.
    const states = matches.map((turn) => turn.narrationState);
    if (states.includes("ready")) return "ready";
    if (states.includes("pending")) return "pending";
    if (states.includes("unavailable")) return "unavailable";
    return states.includes("not_requested") ? "not_requested" : "pending";
  }
  const matches = candidates.filter((turn) => turn.worldTime === targetWorldTime);
  return matches.length === 1 ? matches[0].narrationState ?? "not_requested" : "not_requested";
}

/** Select the exact unsettled reply acknowledged by this command response. */
export function pendingCommandNarration(body) {
  const targetNarrationHandle = body?.conversationTurn?.narrationHandle;
  const targetWorldTime = body?.masterTurn?.worldTimeAfter;
  return body?.masterTurn?.narration?.status === "pending" &&
    typeof targetNarrationHandle === "string" && targetNarrationHandle.length > 0 && Number.isFinite(targetWorldTime)
    ? { targetNarrationHandle, targetWorldTime }
    : null;
}

/** Recover the newest unsettled, non-autonomous reply after journal hydration. */
export function pendingJournalNarration(data, settled = new Set()) {
  const turns = [...(data?.turns || []), ...(data?.conversationTurns || [])];
  let newest = null;
  for (const turn of turns) {
    const targetNarrationHandle = turn.narrationHandle;
    const targetWorldTime = turn.worldTimeAfter ?? turn.worldTime;
    if (turn.autonomous === true || turn.narrationState !== "pending" || !targetNarrationHandle ||
        !Number.isFinite(targetWorldTime) || settled.has(targetNarrationHandle)) continue;
    const target = { targetNarrationHandle, targetWorldTime };
    if (resolveNarrationPollState(turns, target) !== "pending") continue;
    if (!newest || targetWorldTime >= newest.targetWorldTime) newest = target;
  }
  return newest;
}

export function createNarrationPoll({ intervalMs = 400, watchdogMs = 150000, onStopped = () => {} } = {}) {
  let live = null;
  let nextGeneration = 0;

  function isStale(generation) {
    return live === null || live.generation !== generation;
  }

  function stop() {
    if (live && live.timer) clearTimeout(live.timer);
    live = null;
  }

  /** Starts (or re-arms) a polling session. Returns the new session object. */
  function start(pollFn, { worldId = null, targetWorldTime = null, targetNarrationHandle = null } = {}) {
    if (live && live.timer) clearTimeout(live.timer);
    const generation = ++nextGeneration;
    const session = {
      generation, worldId, targetWorldTime, targetNarrationHandle, attempts: 0, startedAt: Date.now(), timer: null,
    };
    live = session;
    scheduleTick(session, pollFn);
    return session;
  }

  function scheduleTick(session, pollFn) {
    const token = session;
    session.timer = setTimeout(async () => {
      // Stale tick (a newer session replaced this one): exit without any
      // side effect and WITHOUT scheduling the next timer.
      if (isStale(token.generation)) return;
      let status;
      try {
        status = await pollFn({ worldId: token.worldId, targetWorldTime: token.targetWorldTime, targetNarrationHandle: token.targetNarrationHandle });
      } catch {
        status = "unavailable";
      }
      if (isStale(token.generation)) return; // superseded while awaiting
      token.attempts += 1;
      if (status === "pending" && Date.now() - token.startedAt < watchdogMs) {
        scheduleTick(session, pollFn);
        return;
      }
      const settled = status === "pending" ? { reason: "watchdog", status: "unavailable" } : status;
      stop();
      onStopped({ sessionId: token.generation, status: typeof settled === "object" ? settled.status : settled });
    }, intervalMs);
  }

  function isActive() {
    return live !== null;
  }

  function active() {
    return live;
  }

  return { start, stop, isActive, active };
}
