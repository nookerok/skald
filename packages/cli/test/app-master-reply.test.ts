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
}));
vi.mock("../public/world-api-client.js", () => ({
  sendCommand: browser.send,
  fetchState: async () => ({ body: { state: { eventNumber: 1 } } }),
  fetchGameShell: browser.fetchShell,
  setCurrentWorld: () => {},
  createRequestKey: () => "same-key",
  submitOfflineEnvelope: vi.fn(),
}));
vi.mock("../public/offline-queue.js", () => ({
  readQueue: () => [], enqueueOfflineIntent: vi.fn(), removeProcessed: vi.fn(),
}));
vi.mock("../public/game-shell-view.js", () => ({
  renderGameShell: browser.renderShell, renderChatFeed: vi.fn(), renderShellConnection: browser.status, setShellBusy: vi.fn(),
  setShellLoading: vi.fn(), showShellError: vi.fn(), clearShellError: vi.fn(), openShellOverlay: vi.fn(),
  initShellView: (handle) => { browser.handle = handle; },
  addLocalIntent: () => ({}), removeLocalIntent: vi.fn(), bindIntentWorldTime: vi.fn(),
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
vi.mock("../public/presence-exit-controller.js", () => ({ initExitFlow: vi.fn(), requestLeave: vi.fn(), isExitInProgress: () => false }));
vi.mock("../public/status-view.js", () => ({ renderStatus: vi.fn(), renderJournalStatus: vi.fn() }));
vi.mock("../public/map-client.js", () => ({ loadObserverMap: async () => null }));
vi.mock("../public/living-world-shell.js", () => ({ renderLivingWorldMap: vi.fn() }));

const pending = { worldTime: 8, narrationHandle: "reply-handle", narrationState: "pending" };
const ready = { ...pending, narrationState: "ready" };
const conversationTurn = { worldTimeAfter: 8, narrationHandle: pending.narrationHandle };
const masterTurn = { worldTimeAfter: 8, narration: { status: "pending" } };

describe("player-side reply publication", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal("window", { addEventListener: vi.fn(), location: { hash: "#/world/fixture" } });
    vi.stubGlobal("document", { addEventListener: vi.fn(), getElementById: () => ({ addEventListener: vi.fn() }) });
    browser.journal.mockResolvedValue({ turns: [], conversationTurns: [] });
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
