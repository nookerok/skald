// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const browser = vi.hoisted(() => ({
  handle: undefined,
  send: vi.fn(),
  fetchShell: vi.fn(),
  renderShell: vi.fn(),
  journal: vi.fn(),
  status: vi.fn(),
  composer: vi.fn(),
  hold: vi.fn(),
  release: vi.fn(),
  receipt: vi.fn(),
  localIntent: vi.fn(),
  feed: vi.fn(),
  retry: undefined,
  exitInProgress: false,
}));
vi.mock("../public/world-api-client.js", () => ({
  sendCommand: browser.send,
  fetchState: async () => ({ body: { state: { eventNumber: 1 } } }),
  fetchGameShell: browser.fetchShell,
  setCurrentWorld: () => {},
  createRequestKey: () => "same-key",
  submitOfflineEnvelope: vi.fn(),
  fetchCommandReceipt: browser.receipt,
}));
vi.mock("../public/offline-queue.js", () => ({
  readQueue: () => [], enqueueOfflineIntent: vi.fn(), removeProcessed: vi.fn(),
}));
vi.mock("../public/game-shell-view.js", () => ({
  renderGameShell: browser.renderShell, renderChatFeed: browser.feed, renderShellConnection: browser.status, setShellBusy: vi.fn(),
  setShellLoading: vi.fn(), showShellError: vi.fn(), clearShellError: vi.fn(), openShellOverlay: vi.fn(),
  initShellView: (handle) => { browser.handle = handle; },
  addLocalIntent: browser.localIntent, removeLocalIntent: vi.fn(), bindIntentWorldTime: vi.fn(),
  setIntentStatus: vi.fn(), addClarification: vi.fn(), clearLocalIntents: vi.fn(),
  upsertConfirmedPair: browser.hold, settleMasterReply: browser.release,
}));
vi.mock("../public/composer-state.js", async (load) => ({ ...await load(), setComposerState: browser.composer }));
vi.mock("../public/journal-view.js", () => ({ loadJournal: browser.journal, renderJournal: vi.fn() }));
vi.mock("../public/discovery-view.js", () => ({ loadDiscoveries: async () => ({ cards: [] }), renderDiscoveries: vi.fn() }));
vi.mock("../public/menu-view.js", () => ({ loadMenu: vi.fn() }));
vi.mock("../public/new-game-view.js", () => ({ initNewGame: vi.fn() }));
vi.mock("../public/presence-entry-controller.js", () => ({ startPresenceEntry: vi.fn() }));
vi.mock("../public/presence-lease.js", () => ({ hasPresenceLease: () => true }));
vi.mock("../public/presence-exit-controller.js", () => ({ initExitFlow: vi.fn(), requestLeave: vi.fn(), isExitInProgress: () => browser.exitInProgress }));
vi.mock("../public/status-view.js", () => ({ renderStatus: vi.fn(), renderJournalStatus: vi.fn() }));
vi.mock("../public/map-client.js", () => ({ loadObserverMap: async () => null }));
vi.mock("../public/living-world-shell.js", () => ({ renderLivingWorldMap: vi.fn() }));

const pending = { worldTime: 8, narrationHandle: "reply-handle", narrationState: "pending" };
const ready = { ...pending, narrationState: "ready" };
const conversationTurn = { worldTimeAfter: 8, narrationHandle: pending.narrationHandle };
const masterTurn = { worldTimeAfter: 8, narration: { status: "pending" } };
const windowListeners = new Map();

describe("player-side reply publication", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    vi.useFakeTimers();
    windowListeners.clear();
    vi.stubGlobal("window", {
      addEventListener: vi.fn((event, handler) => { windowListeners.set(event, handler); }),
      location: { hash: "#/world/fixture" },
    });
    const entries = new Map();
    vi.stubGlobal("sessionStorage", {
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => entries.set(key, value),
      removeItem: (key) => entries.delete(key),
    });
    vi.stubGlobal("document", { addEventListener: vi.fn(), getElementById: (id) => ({
      addEventListener(event, handler) { if (id === "retry-btn" && event === "click") browser.retry = handler; },
    }) });
    browser.localIntent.mockImplementation((input, key) => ({ input, key }));
    browser.exitInProgress = false;
    browser.journal.mockResolvedValue({ turns: [], conversationTurns: [] });
    browser.receipt.mockResolvedValue({ status: 404, body: null });
    browser.fetchShell.mockResolvedValue({ body: { ok: true, snapshot: {} } });
    browser.send.mockResolvedValue({ status: 200, body: { ok: true, masterTurn, conversationTurn } });
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("holds a durable reply by exact handle, blocks a new send and releases on journal readiness", async () => {
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    const submit = browser.handle("Осматриваю двор");
    await vi.advanceTimersByTimeAsync(200);
    await submit;
    expect(browser.hold).toHaveBeenCalledWith(conversationTurn, masterTurn);
    expect(browser.composer).toHaveBeenLastCalledWith("waiting_for_narration");

    // Interleaved reply at the same WorldTime but from another command.
    browser.journal.mockResolvedValue({ turns: [{ ...ready, narrationHandle: "other" }], conversationTurns: [conversationTurn] });
    await vi.advanceTimersByTimeAsync(4000);
    expect(browser.composer).toHaveBeenLastCalledWith("waiting_for_narration");
    await browser.handle("Следующая реплика");
    expect(browser.send).toHaveBeenCalledTimes(1);

    browser.journal.mockResolvedValue({ turns: [ready], conversationTurns: [conversationTurn] });
    await vi.advanceTimersByTimeAsync(4000);
    expect(browser.composer).toHaveBeenLastCalledWith("idle");
    expect(browser.status).toHaveBeenLastCalledWith("ready", "Готов");
    expect(browser.release).not.toHaveBeenCalled();
  });

  it("on reload resumes that pending reply and uses its durable fallback if the journal stays unreachable", async () => {
    browser.journal.mockResolvedValueOnce({ turns: [pending], conversationTurns: [conversationTurn] })
      .mockResolvedValue(undefined);
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.composer).toHaveBeenLastCalledWith("waiting_for_narration");
    await vi.advanceTimersByTimeAsync(160000);
    expect(browser.release).toHaveBeenCalledTimes(1);
    expect(browser.release).toHaveBeenCalledWith("reply-handle");
    expect(browser.composer).toHaveBeenLastCalledWith("idle");
    expect(browser.send).not.toHaveBeenCalled();
  });

  it("paints and remembers the submitted replica before the first POST can resolve", async () => {
    let receive;
    browser.send.mockImplementationOnce(() => new Promise((resolve) => { receive = resolve; }));
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    const { readPendingCommand } = await import("../public/pending-command.js");
    const submit = browser.handle("Осматриваю двор");
    expect(readPendingCommand("fixture")).toMatchObject({ input: "Осматриваю двор", idempotencyKey: "same-key" });
    expect(browser.localIntent).toHaveBeenCalledWith("Осматриваю двор", "same-key");
    expect(browser.feed.mock.lastCall[1]).toEqual({ followLatest: true });
    expect(browser.feed.mock.invocationCallOrder.at(-1)).toBeLessThan(browser.send.mock.invocationCallOrder[0]);
    expect(browser.composer).toHaveBeenLastCalledWith("submitting");
    receive({ status: 200, body: { ok: true, masterTurn, conversationTurn } });
    await vi.advanceTimersByTimeAsync(200);
    await submit;
    expect(readPendingCommand("fixture")).toBeNull();
  });

  it("reloads a pre-receipt replica and waits for its precise journal key without sending again", async () => {
    const { rememberPendingCommand, readPendingCommand } = await import("../public/pending-command.js");
    rememberPendingCommand("fixture", "Осматриваю двор", "already-sent");
    browser.journal.mockResolvedValue({ turns: [ready], conversationTurns: [{ ...conversationTurn, idempotencyKey: "different" }] });
    browser.fetchShell.mockResolvedValueOnce({ body: { ok: true, snapshot: { worldTime: 7 } } })
      .mockResolvedValueOnce({ body: { ok: true, snapshot: { worldTime: 8 } } });
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.localIntent).toHaveBeenCalledWith("Осматриваю двор", "already-sent");
    expect(browser.composer).toHaveBeenLastCalledWith("submitting");
    await vi.advanceTimersByTimeAsync(2000);
    expect(readPendingCommand("fixture")?.idempotencyKey).toBe("already-sent");
    expect(browser.send).not.toHaveBeenCalled();

    browser.journal.mockResolvedValue({ turns: [pending], conversationTurns: [{ ...conversationTurn, idempotencyKey: "already-sent" }] });
    await vi.advanceTimersByTimeAsync(2000);
    expect(readPendingCommand("fixture")).toBeNull();
    expect(browser.renderShell).toHaveBeenLastCalledWith({ worldTime: 8 });
    expect(browser.composer).toHaveBeenLastCalledWith("waiting_for_narration");
    browser.journal.mockResolvedValue({ turns: [ready], conversationTurns: [{ ...conversationTurn, idempotencyKey: "already-sent" }] });
    await vi.advanceTimersByTimeAsync(4000);
    expect(browser.composer).toHaveBeenLastCalledWith("idle");
    expect(browser.status).toHaveBeenLastCalledWith("ready", "Готов");
    expect(browser.send).not.toHaveBeenCalled();
  });

  it("resolves a committed turn from the world-scoped receipt when the journal page lacks it", async () => {
    const { rememberPendingCommand, readPendingCommand } = await import("../public/pending-command.js");
    rememberPendingCommand("fixture", "Осматриваю двор", "already-sent");
    browser.receipt.mockResolvedValue({
      status: 200,
      body: {
        ok: true,
        receipt: {
          statusCode: 200,
          body: {
            ok: true,
            conversationTurn: { ...conversationTurn, idempotencyKey: "already-sent" },
            masterTurn: { ...masterTurn, narration: { status: "not_requested" } },
            narrationState: "not_requested",
          },
        },
      },
    });
    browser.journal.mockResolvedValue({ turns: [], conversationTurns: [] });
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.receipt).toHaveBeenCalledWith("fixture", "already-sent");
    expect(browser.localIntent).toHaveBeenCalledWith("Осматриваю двор", "already-sent");
    await vi.advanceTimersByTimeAsync(200);
    expect(browser.hold).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "already-sent" }),
      expect.objectContaining({ narration: { status: "not_requested" } }),
    );
    expect(readPendingCommand("fixture")).toBeNull();
    expect(browser.composer).toHaveBeenLastCalledWith("idle");
    expect(browser.send).not.toHaveBeenCalled();
  });

  it("settles a saved outcome without a conversation replica instead of waiting for one", async () => {
    const { rememberPendingCommand, readPendingCommand } = await import("../public/pending-command.js");
    rememberPendingCommand("fixture", "advance 2", "advance-key");
    browser.receipt.mockResolvedValue({
      status: 200,
      body: {
        ok: true,
        receipt: {
          statusCode: 200,
          body: { ok: true, state: { worldTime: 9, eventNumber: 80 }, masterTurn: { turnKey: "turn-9", narration: { status: "not_requested" } } },
        },
      },
    });
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(readPendingCommand("fixture")).toBeNull();
    expect(browser.hold).not.toHaveBeenCalled();
    expect(browser.composer).toHaveBeenLastCalledWith("idle");
    expect(browser.send).not.toHaveBeenCalled();
  });

  it("clears a saved definitive refusal without turning it into an unknown retry", async () => {
    const { rememberPendingCommand, readPendingCommand } = await import("../public/pending-command.js");
    rememberPendingCommand("fixture", "плохой ход", "refused-key");
    browser.receipt.mockResolvedValue({
      status: 200,
      body: {
        ok: true,
        receipt: {
          statusCode: 400,
          body: { ok: false, error: { code: "invalid_request", message: "Сохранённый отказ" } },
        },
      },
    });
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(readPendingCommand("fixture")).toBeNull();
    expect(browser.composer).toHaveBeenLastCalledWith("idle");
    expect(browser.status).toHaveBeenLastCalledWith("error", "Сохранённый отказ");
    expect(browser.send).not.toHaveBeenCalled();
  });

  it("finishes receipt recovery while the exit flow is open, so Stay cannot leave input locked", async () => {
    const { rememberPendingCommand, readPendingCommand } = await import("../public/pending-command.js");
    rememberPendingCommand("fixture", "Осматриваю двор", "exit-key");
    let release;
    browser.receipt.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.composer).toHaveBeenLastCalledWith("submitting");
    browser.exitInProgress = true;
    release({
      status: 200,
      body: { ok: true, receipt: { statusCode: 200, body: { ok: true, state: { worldTime: 9 }, masterTurn: { turnKey: "exit-turn", narration: { status: "not_requested" } } } } },
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(readPendingCommand("fixture")).toBeNull();
    expect(browser.composer).toHaveBeenLastCalledWith("idle");
  });

  it("resumes a narration paused by the exit overlay when the player stays", async () => {
    browser.journal.mockResolvedValueOnce({ turns: [pending], conversationTurns: [conversationTurn] });
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.composer).toHaveBeenLastCalledWith("waiting_for_narration");

    browser.exitInProgress = true;
    await vi.advanceTimersByTimeAsync(4000);
    expect(browser.composer).toHaveBeenLastCalledWith("waiting_for_narration");

    browser.exitInProgress = false;
    browser.journal.mockResolvedValue({ turns: [ready], conversationTurns: [conversationTurn] });
    windowListeners.get("skald:exit-stay")({ detail: { worldId: "fixture" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.composer).toHaveBeenLastCalledWith("idle");
    expect(browser.status).toHaveBeenLastCalledWith("ready", "Готов");
  });

  it.each(["ready", "watchdog"])("resumes the exact receipt without a journal row after Stay (%s)", async (outcome) => {
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    const submit = browser.handle("Осматриваю двор");
    await vi.advanceTimersByTimeAsync(200);
    await submit;
    expect(browser.hold).toHaveBeenCalledWith(conversationTurn, masterTurn);
    expect(browser.composer).toHaveBeenLastCalledWith("waiting_for_narration");

    // The durable receipt exists, but its journal row was never hydrated.
    browser.journal.mockResolvedValue(undefined);
    browser.exitInProgress = true;
    await vi.advanceTimersByTimeAsync(4000);
    browser.exitInProgress = false;
    windowListeners.get("skald:exit-stay")({ detail: { worldId: "fixture" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.composer).toHaveBeenLastCalledWith("waiting_for_narration");
    expect(browser.release).not.toHaveBeenCalled();

    if (outcome === "ready") {
      browser.journal.mockResolvedValue({ turns: [ready], conversationTurns: [] });
      await vi.advanceTimersByTimeAsync(4000);
      expect(browser.release).not.toHaveBeenCalled();
    } else {
      await vi.advanceTimersByTimeAsync(160000);
      expect(browser.release).toHaveBeenCalledTimes(1);
      expect(browser.release).toHaveBeenCalledWith(pending.narrationHandle);
    }
    expect(browser.composer).toHaveBeenLastCalledWith("idle");
    expect(browser.send).toHaveBeenCalledTimes(1);
  });

  it("keeps same-key retry after Stay and a send timeout despite another pending narration", async () => {
    const { readPendingCommand } = await import("../public/pending-command.js");
    let rejectSend;
    browser.send.mockImplementationOnce(() => new Promise((_, reject) => { rejectSend = reject; }));
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    const submit = browser.handle("Осмотреться");
    await vi.advanceTimersByTimeAsync(200);
    expect(browser.composer).toHaveBeenLastCalledWith("submitting");
    rejectSend(Object.assign(new Error("timeout"), { name: "AbortError" }));
    await vi.advanceTimersByTimeAsync(1000);
    await submit;
    expect(browser.composer).toHaveBeenLastCalledWith("retryable_failure");
    expect(readPendingCommand("fixture")?.idempotencyKey).toBe("same-key");

    browser.exitInProgress = false;
    browser.journal.mockResolvedValueOnce({ turns: [pending], conversationTurns: [] });
    windowListeners.get("skald:exit-stay")({ detail: { worldId: "fixture" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.composer).toHaveBeenLastCalledWith("retryable_failure");
    browser.journal.mockResolvedValue({ turns: [ready], conversationTurns: [] });
    await vi.advanceTimersByTimeAsync(4000);
    expect(browser.composer).toHaveBeenLastCalledWith("retryable_failure");
    expect(readPendingCommand("fixture")?.idempotencyKey).toBe("same-key");
    expect(browser.send).toHaveBeenCalledTimes(1);
    browser.retry();
    await vi.advanceTimersByTimeAsync(200);
    expect(browser.send).toHaveBeenNthCalledWith(2, "Осмотреться", "same-key");
  });

  it("ignores Stay for a world that is no longer open", async () => {
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    browser.journal.mockClear();
    browser.status.mockClear();
    windowListeners.get("skald:exit-stay")({ detail: { worldId: "old-fixture" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.journal).not.toHaveBeenCalled();
    expect(browser.status).not.toHaveBeenCalled();
  });

  it.each(["world switch", "same-world reconnect"])("discards a late Stay refresh after %s", async (change) => {
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    let finishStay;
    browser.journal.mockImplementationOnce(() => new Promise((resolve) => { finishStay = resolve; }));
    windowListeners.get("skald:exit-stay")({ detail: { worldId: "fixture" } });
    expect(finishStay).toBeTypeOf("function");

    browser.fetchShell.mockResolvedValueOnce({ body: null });
    if (change === "world switch") {
      window.location.hash = "#/world/second-fixture";
      await windowListeners.get("hashchange")();
    } else {
      await windowListeners.get("skald:retry-connect")();
    }
    expect(browser.status).toHaveBeenLastCalledWith("error", "Нет связи");
    browser.composer.mockClear();
    browser.status.mockClear();
    finishStay({ turns: [pending], conversationTurns: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.composer).not.toHaveBeenCalled();
    expect(browser.status).not.toHaveBeenCalled();
  });

  it("allows only explicit same-key retry after bounded uncertainty and holds the key on a 5xx", async () => {
    const { rememberPendingCommand, readPendingCommand } = await import("../public/pending-command.js");
    rememberPendingCommand("fixture", "Осматриваю двор", "already-sent");
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(45000);
    expect(browser.composer).toHaveBeenLastCalledWith("retryable_failure");
    await browser.handle("Сделать следующий ход");
    expect(browser.send).not.toHaveBeenCalled();
    browser.send.mockResolvedValueOnce({ status: 500, body: { ok: false } });
    browser.retry();
    await vi.advanceTimersByTimeAsync(200);
    expect(browser.send).toHaveBeenCalledTimes(1);
    expect(browser.send).toHaveBeenCalledWith("Осматриваю двор", "already-sent");
    expect(readPendingCommand("fixture")?.idempotencyKey).toBe("already-sent");
    expect(browser.composer).toHaveBeenLastCalledWith("retryable_failure");
  });

  it("a pending receipt in another save never affects the opened save", async () => {
    const { rememberPendingCommand, readPendingCommand } = await import("../public/pending-command.js");
    rememberPendingCommand("other", "Реплика другого мира", "foreign");
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.localIntent).not.toHaveBeenCalled();
    expect(browser.send).not.toHaveBeenCalled();
    expect(browser.composer).toHaveBeenLastCalledWith("idle");
    expect(readPendingCommand("other")?.idempotencyKey).toBe("foreign");
  });

  it("retains explicit same-key retry in the current tab even if browser storage is blocked", async () => {
    vi.stubGlobal("sessionStorage", {
      getItem() { throw new Error("Storage blocked"); },
      setItem() { throw new Error("Storage blocked"); },
    });
    browser.send.mockRejectedValueOnce(new Error("Connection lost"));
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    const submit = browser.handle("Осматриваю двор");
    await vi.advanceTimersByTimeAsync(200);
    await submit;
    expect(browser.composer).toHaveBeenLastCalledWith("retryable_failure");
    await browser.handle("Следующий ход");
    expect(browser.send).toHaveBeenCalledTimes(1);
    browser.retry();
    await vi.advanceTimersByTimeAsync(200);
    expect(browser.send).toHaveBeenNthCalledWith(2, "Осматриваю двор", "same-key");
  });

  it("never paints a late shell GET from the previous save into the newly opened save", async () => {
    const shell = (label) => ({ body: { ok: true, snapshot: { label } } });
    let finishOldShell;
    browser.fetchShell.mockResolvedValueOnce(shell("А начало"))
      .mockImplementationOnce(() => new Promise((resolve) => { finishOldShell = resolve; }))
      .mockResolvedValueOnce(shell("Б новый мир"));
    browser.send.mockResolvedValue({ status: 200, body: {
      ok: true, conversationTurn, masterTurn: { ...masterTurn, narration: { status: "not_requested" } },
    } });
    await import("../public/app.js");
    await vi.advanceTimersByTimeAsync(0);
    const oldSubmit = browser.handle("Ход в сохранении А");
    await vi.advanceTimersByTimeAsync(200);
    expect(finishOldShell).toBeTypeOf("function");

    window.location.hash = "#/world/second-fixture";
    const [, route] = window.addEventListener.mock.calls.find(([event]) => event === "hashchange");
    await route();
    finishOldShell(shell("А запоздалый"));
    await oldSubmit;

    expect(browser.renderShell.mock.calls.map(([snapshot]) => snapshot.label)).toEqual(["А начало", "Б новый мир"]);
  });
});
