// @ts-nocheck
import { describe, it, expect, vi } from "vitest";

describe("createNarrationPoll", () => {
  it("arms from the command receipt, not merely from router availability", async () => {
    const { pendingCommandNarration } = await import("../public/narration-poll.js");
    const body = {
      state: { routerAvailable: true },
      masterTurn: { worldTimeAfter: 8, narration: { status: "pending" } },
      conversationTurn: { narrationHandle: "exact" },
    };
    expect(pendingCommandNarration(body)).toEqual({ targetWorldTime: 8, targetNarrationHandle: "exact" });
    expect(pendingCommandNarration({ ...body, masterTurn: { ...body.masterTurn, narration: { status: "not_requested" } } })).toBeNull();
    expect(pendingCommandNarration({ ...body, conversationTurn: {} })).toBeNull();
  });

  it("recovers only unsettled reply handles from the loaded journal", async () => {
    const { pendingJournalNarration } = await import("../public/narration-poll.js");
    const data = {
      turns: [
        { worldTime: 8, narrationHandle: "ready", narrationState: "ready" },
        { worldTime: 7, narrationHandle: "automatic", narrationState: "pending", autonomous: true },
        { worldTime: 6, narrationHandle: "reply1", narrationState: "pending" },
      ],
      conversationTurns: [
        { worldTimeAfter: 6, narrationHandle: "reply2", narrationState: "pending" },
        { worldTimeAfter: 8, narrationHandle: "ready", narrationState: "pending" },
      ],
    };
    expect(pendingJournalNarration(data)).toEqual({ targetWorldTime: 6, targetNarrationHandle: "reply2" });
    expect(pendingJournalNarration(data, new Set(["reply2"]))).toEqual({ targetWorldTime: 6, targetNarrationHandle: "reply1" });
    expect(pendingJournalNarration(data, new Set(["reply1", "reply2"]))).toBeNull();
  });

  it("does not publish a pending receipt merely because its journal slice is missing", async () => {
    const { resolveNarrationPollState } = await import("../public/narration-poll.js");
    const target = { targetWorldTime: 8, targetNarrationHandle: "reply" };
    expect(resolveNarrationPollState([{ worldTime: 8, narrationHandle: "another", narrationState: "ready" }], target)).toBe("pending");
    expect(resolveNarrationPollState([{ worldTimeAfter: 8, narrationHandle: "reply" }], target)).toBe("pending");
    expect(resolveNarrationPollState([{ worldTime: 8, narrationHandle: "reply", narrationState: "not_requested" }], target)).toBe("not_requested");
  });

  it("selects the exact equal-time handle and refuses ambiguous legacy time", async () => {
    const { resolveNarrationPollState } = await import("../public/narration-poll.js");
    const turns = [
      { worldTime: 7, narrationHandle: "a", narrationState: "ready" },
      { worldTime: 7, narrationHandle: "b", narrationState: "pending" },
    ];
    expect(resolveNarrationPollState(turns, { targetWorldTime: 7, targetNarrationHandle: "b" })).toBe("pending");
    expect(resolveNarrationPollState(turns, { targetWorldTime: 7 })).toBe("not_requested");
    expect(resolveNarrationPollState(turns.slice(0, 1), { targetWorldTime: 7 })).toBe("ready");
  });

  it("keeps polling when one narration handle is projected onto both the event and conversation turn", async () => {
    const { resolveNarrationPollState } = await import("../public/narration-poll.js");
    // Production action_outcome: the journal event turn and its paired
    // conversation turn share one narration handle. The conversation DTO has
    // no narrationState, so the old uniqueness rule stopped the poll on its
    // first tick and left the feed stuck on «МАСТЕР дополняет эту запись…».
    const paired = [
      { worldTime: 1, narrationHandle: "shared", narrationState: "pending" },
      { worldTimeAfter: 1, narrationHandle: "shared" },
    ];
    expect(resolveNarrationPollState(paired, { targetNarrationHandle: "shared" })).toBe("pending");
    const ready = [
      { worldTime: 1, narrationHandle: "shared", narrationState: "ready" },
      { worldTimeAfter: 1, narrationHandle: "shared" },
    ];
    expect(resolveNarrationPollState(ready, { targetNarrationHandle: "shared" })).toBe("ready");
    // A persisted ready row wins over a stale in-memory pending projection.
    expect(resolveNarrationPollState([
      { narrationHandle: "shared", narrationState: "ready" },
      { narrationHandle: "shared", narrationState: "pending" },
    ], { targetNarrationHandle: "shared" })).toBe("ready");
  });

  it("a stopped in-flight request cannot settle a new session with a reused generation", async () => {
    vi.useFakeTimers();
    try {
      const { createNarrationPoll } = await import("../public/narration-poll.js");
      const stopped = vi.fn();
      const poll = createNarrationPoll({ intervalMs: 10, onStopped: stopped });
      let release;
      const first = poll.start(() => new Promise((resolve) => { release = resolve; }));
      await vi.advanceTimersByTimeAsync(10);
      poll.stop();
      const next = vi.fn(() => "pending");
      const second = poll.start(next, { worldId: "w", targetNarrationHandle: "b" });
      release("ready");
      await vi.advanceTimersByTimeAsync(10);
      expect(second.generation).toBeGreaterThan(first.generation);
      expect(stopped).not.toHaveBeenCalled();
      expect(poll.isActive()).toBe(true);
      expect(next).toHaveBeenCalledWith({ worldId: "w", targetWorldTime: null, targetNarrationHandle: "b" });
      poll.stop();
    } finally { vi.useRealTimers(); }
  });
  it("polls pending repeatedly well beyond the old 24s wall and stops on ready", async () => {
    vi.useFakeTimers();
    const { createNarrationPoll } = await import("../public/narration-poll.js");
    let calls = 0;
    let settled: Settlement = null;
    const poll = createNarrationPoll({ intervalMs: 10, watchdogMs: 10000, onStopped: (s: Settlement) => { settled = s; } });
    const session = poll.start(() => {
      calls += 1;
      return calls >= 300 ? "ready" : "pending";
    }, { worldId: "w1", targetWorldTime: 42 });

    // 3s of fake time at 10ms intervals = 300 ticks; a fixed ~12s budget
    // would have stopped long ago, but `pending` keeps polling until ready.
    await vi.advanceTimersByTimeAsync(3000);

    expect(calls).toBeGreaterThanOrEqual(100);
    expect(poll.isActive()).toBe(false);
    expect(settled).not.toBeNull();
    expect(settled!.status).toBe("ready");
    expect(settled!.sessionId).toBe(session.generation);
    vi.useRealTimers();
  });

  it.each(["unavailable", "not_requested"])("stops immediately on terminal %s", async (terminal: string) => {
    vi.useFakeTimers();
    const { createNarrationPoll } = await import("../public/narration-poll.js");
    let calls = 0;
    let settled: Settlement = null;
    const poll = createNarrationPoll({ intervalMs: 10, watchdogMs: 10000, onStopped: (s: Settlement) => { settled = s; } });
    poll.start(() => { calls += 1; return terminal; }, { worldId: "w1", targetWorldTime: 1 });
    await vi.advanceTimersByTimeAsync(50);
    expect(poll.isActive()).toBe(false);
    expect(calls).toBe(1);
    expect(settled!.status).toBe(terminal);
    vi.useRealTimers();
  });

  it("watchdog stops a wedged pending session and reports unavailable", async () => {
    vi.useFakeTimers();
    const { createNarrationPoll } = await import("../public/narration-poll.js");
    let settled: Settlement = null;
    const poll = createNarrationPoll({ intervalMs: 10, watchdogMs: 100, onStopped: (s: Settlement) => { settled = s; } });
    const session = poll.start(() => "pending", { worldId: "w1", targetWorldTime: 1 });
    await vi.advanceTimersByTimeAsync(500);
    expect(poll.isActive()).toBe(false);
    expect(settled).not.toBeNull();
    expect(settled!.status).toBe("unavailable");
    expect(settled!.sessionId).toBe(session.generation);
    vi.useRealTimers();
  });

  it("rearm cancels the previous session; an in-flight stale tick is a no-op", async () => {
    vi.useFakeTimers();
    const { createNarrationPoll } = await import("../public/narration-poll.js");
    const order: string[] = [];
    const poll = createNarrationPoll({ intervalMs: 10, watchdogMs: 10000 });

    // First session fires one tick that awaits a gate (the in-flight LLM)
    // which we do NOT release until after the rearm.
    let releaseFirst = null;
    poll.start(() => new Promise<void>((res) => { releaseFirst = () => res(undefined); }), { worldId: "A", targetWorldTime: 1 });
    await vi.advanceTimersByTimeAsync(10); // first poll tick fires, starts awaiting
    await Promise.resolve();

    // Rearm to a brand-new session (a new player command).
    const sessionB = poll.start(() => { order.push("B-tick"); return "pending"; }, { worldId: "B", targetWorldTime: 2 });

    // Release the stale A tick AFTER the rearm — it must not schedule anew.
    releaseFirst?.();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(20);
    expect(order).toEqual(["B-tick", "B-tick"]);
    expect(sessionB.generation).toBeGreaterThanOrEqual(2);
    poll.stop();
    vi.useRealTimers();
  });

  it("rearm never double-schedules: only the newest session's timer runs", async () => {
    vi.useFakeTimers();
    const { createNarrationPoll } = await import("../public/narration-poll.js");
    let calls = 0;
    const poll = createNarrationPoll({ intervalMs: 10, watchdogMs: 10000 });
    poll.start(() => { calls += 1; return "pending"; }, { worldId: "w1", targetWorldTime: 1 });
    const a = poll.active();
    poll.start(() => { calls += 1; return "ready"; }, { worldId: "w1", targetWorldTime: 1 });
    const b = poll.active();
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toBe(1); // only newest session ticked once
    expect(a).not.toBe(b);
    expect(b.generation).toBeGreaterThan(a.generation);
    vi.useRealTimers();
  });
});
