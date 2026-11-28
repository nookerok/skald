import { sendCommand, fetchState, fetchGameShell, setCurrentWorld, createRequestKey, submitOfflineEnvelope } from "./world-api-client.js";
import { readQueue, enqueueOfflineIntent, removeProcessed } from "./offline-queue.js";
import { renderGameShell, renderChatFeed, renderShellConnection, setShellBusy, setShellLoading, showShellError, clearShellError, initShellView, openShellOverlay, addLocalIntent, removeLocalIntent, bindIntentWorldTime, setIntentStatus, addClarification, clearLocalIntents, upsertConfirmedPair } from "./game-shell-view.js";
import { createNarrationPoll, resolveNarrationPollState } from "./narration-poll.js";
import { loadJournal, renderJournal } from "./journal-view.js";
import { loadDiscoveries, renderDiscoveries } from "./discovery-view.js";
import { loadMenu } from "./menu-view.js";
import { initNewGame } from "./new-game-view.js";
import { startPresenceEntry } from "./presence-entry-controller.js";
import { hasPresenceLease } from "./presence-lease.js";
import { resolveWorldRoute, ROUTE } from "./presence-route.js";
import { initExitFlow, requestLeave, isExitInProgress } from "./presence-exit-controller.js";
import { renderStatus, renderJournalStatus } from "./status-view.js";
import { createInitialState, transition, CMD } from "./client-state.js";
import { keepPendingVisible } from "./ui-state.js";
import { setComposerState, composerStateAfterSubmit, composerNarrationSettlement, COMPOSER } from "./composer-state.js";
import { loadObserverMap } from "./map-client.js";
import { renderLivingWorldMap } from "./living-world-shell.js";

let state = createInitialState();
let interactionReady = false;
let currentWorldId = null;
let lastKnownRevision = 0;
let latestJournal = null;
let journalRequestGeneration = 0;
let narrationOwner = null;

/**
 * Server-driven narration polling (ADR-0024 "МАСТЕР" voice). The journal DTO now
 * reports a per-turn `narrationState`, so the browser never guesses by elapsed
 * time: it polls `pending`, stops on `ready`/`unavailable`/`not_requested` and
 * re-arms safely per new command. See narration-poll.js for the stale-tick/
 * generation contract that protects against duplicate timers on rearm.
 */
const narrationPoll = createNarrationPoll({
  intervalMs: 4000,
  watchdogMs: 150000,
  onStopped: ({ sessionId, status }) => {
    // The poll is the only owner of the settlement edge: without it the
    // composer kept «МАСТЕР дополняет эту запись…» forever even after the
    // journal reported the turn as ready. Ignore a settlement from a session
    // that a newer command already replaced.
    const owner = narrationOwner;
    if (!owner || owner.sessionId !== sessionId) return;
    narrationOwner = null;
    if (!owner.ownsComposer) return;
    const settlement = composerNarrationSettlement(status);
    setComposerState(settlement.state);
    renderShellConnection("ready", settlement.statusText);
  },
});

async function narrationPollTick({ worldId, targetWorldTime, targetNarrationHandle }) {
  if (currentWorldId !== worldId || isExitInProgress()) return "unavailable";
  const data = await refreshJournal();
  if (currentWorldId !== worldId || isExitInProgress()) return "unavailable";
  if (!data) return "pending";
  // Read-side answers (inquiry/meta) carry narration on the conversation
  // turn, not the event journal, so poll both collections.
  return resolveNarrationPollState(
    [...(data.turns || []), ...(data.conversationTurns || [])],
    { targetWorldTime, targetNarrationHandle },
  );
}

function scheduleNarrationRefresh(routerAvailable, targetWorldTime, targetNarrationHandle, { ownsComposer = false } = {}) {
  if (!routerAvailable || !Number.isFinite(targetWorldTime)) {
    narrationPoll.stop();
    narrationOwner = null;
    return;
  }
  const session = narrationPoll.start(narrationPollTick, { worldId: currentWorldId, targetWorldTime, targetNarrationHandle });
  narrationOwner = { sessionId: session.generation, ownsComposer };
}

function renderOfflineBanner(text) {
  const banner = document.getElementById("offline-banner");
  if (!banner) return;
  if (!text) { banner.hidden = true; banner.textContent = ""; return; }
  banner.textContent = text;
  banner.hidden = false;
}

/** Re-submit queued Command envelopes; the server alone decides the outcome. */
async function flushOfflineQueue() {
  if (!currentWorldId) return;
  const pending = readQueue(currentWorldId);
  if (pending.length === 0) { renderOfflineBanner(null); return; }
  renderOfflineBanner(`Отложенных намерений: ${pending.length}. Возвращаем их миру…`);
  const done = [];
  let failed = false;
  for (const envelope of pending) {
    const sessionIntent = addLocalIntent(envelope.input, envelope.idempotencyKey);
    setIntentStatus(sessionIntent, "offline");
    renderChatFeed(latestJournal);
    let result;
    try {
      result = await submitOfflineEnvelope(currentWorldId, envelope);
    } catch {
      failed = true;
      break;
    }
    const resolution = result?.body?.resolution;
    if (!resolution) { failed = true; break; }
    done.push(envelope.idempotencyKey);
    if (resolution === "inquiry") {
      removeLocalIntent(sessionIntent);
      await refreshJournal();
      renderOfflineBanner(null);
      continue;
    }
    if (resolution === "accepted") {
      setIntentStatus(sessionIntent, "accepted");
      if (Number.isFinite(result.body.state?.worldTime)) bindIntentWorldTime(sessionIntent, result.body.state.worldTime);
      if (result.body.state?.eventNumber) lastKnownRevision = result.body.state.eventNumber;
      renderOfflineBanner(`«${envelope.input}» — записано с опозданием.`);
      await refreshShell();
      await refreshJournal();
      await refreshDiscoveries();
      scheduleNarrationRefresh(Boolean(result.body.state?.routerAvailable), result.body.state?.worldTime, result.body.conversationTurn?.narrationHandle);
    } else if (resolution === "already_processed") {
      setIntentStatus(sessionIntent, "accepted");
      renderChatFeed(latestJournal);
      renderOfflineBanner(`«${envelope.input}» — уже было записано ранее.`);
    } else {
      setIntentStatus(sessionIntent, "failed");
      renderChatFeed(latestJournal);
      renderOfflineBanner(`«${envelope.input}» — ${result.body.message || "не записано."}`);
    }
  }
  removeProcessed(currentWorldId, done);
  const remaining = readQueue(currentWorldId).length;
  if (failed || remaining > 0) {
    renderOfflineBanner(remaining > 0 ? `Отложенных намерений: ${remaining}. Они ждут связи.` : "Часть намерений ждёт связи.");
  } else {
    renderOfflineBanner(null);
  }
}

function dispatch(action, payload) {
  state = transition(state, action, payload);
  renderStatus(state);
  renderJournalStatus(state);
}
async function refreshShell() {
  const result = await fetchGameShell();
  if (!result.body?.ok || !result.body.snapshot) { showShellError("Сервер не вернул состояние мира."); return false; }
  renderGameShell(result.body.snapshot);
  try {
    const mapDto = await loadObserverMap(currentWorldId);
    renderLivingWorldMap(mapDto, result.body.snapshot.journey);
  } catch {
    renderLivingWorldMap(null, result.body.snapshot.journey);
  }
  clearShellError();
  return true;
}
async function refreshJournal() {
  const request = ++journalRequestGeneration;
  const worldId = currentWorldId;
  const isCurrent = () => request === journalRequestGeneration && worldId === currentWorldId && !isExitInProgress();
  dispatch("JOURNAL_LOADING");
  try {
    const data = await loadJournal();
    if (!isCurrent()) return null;
    if (data) {
      renderJournal(data);
      latestJournal = data;
      renderChatFeed(data);
      dispatch("JOURNAL_AVAILABLE", { turns: data.turns?.length || 0 });
      return data;
    }
    dispatch("JOURNAL_UNAVAILABLE");
  } catch {
    if (!isCurrent()) return null;
    dispatch("JOURNAL_UNAVAILABLE");
  }
  return null;
}
async function refreshDiscoveries() {
  dispatch("DISCOVERIES_LOADING");
  try {
    const data = await loadDiscoveries();
    if (data) { renderDiscoveries(data); dispatch("DISCOVERIES_AVAILABLE", { cards: data.cards?.length || 0 }); }
    else dispatch("DISCOVERIES_UNAVAILABLE");
  } catch { dispatch("DISCOVERIES_UNAVAILABLE"); }
}
function renderIntentClarification(intent, body) {
  setIntentStatus(intent, "clarification");
  addClarification(intent, body?.question, body?.options);
  renderChatFeed(latestJournal);
}
async function handle(input, overrideKey) {
  if (!interactionReady || state.command === CMD.PENDING || isExitInProgress()) return;
  // A new command supersedes the previous turn's narration poll; leaving it
  // armed could let its settlement overwrite this command's status line.
  narrationPoll.stop();
  narrationOwner = null;
  const key = overrideKey || createRequestKey();
  const pendingStartedAt = performance.now();
  const sessionIntent = addLocalIntent(input, key);
  // Single composer owner: the machine locks everything in one cycle and
  // decides the landing state per outcome below (finally applies it).
  let composerAfter = COMPOSER.IDLE;
  dispatch("COMMAND_START", { input, key });
  setComposerState(COMPOSER.SUBMITTING);
  setShellBusy(true, "Разбираем намерение…");
  // Status text «МАСТЕР отвечает…» is owned by the composer state machine;
  // only the connection dot is updated here.
  renderShellConnection("pending");
  try {
    const result = await sendCommand(input, key);
    if (result.body?.ok && result.body?.status === "inquiry") {
      removeLocalIntent(sessionIntent);
      // The inquiry answer is already durable: render the pair now so a
      // failing journal refresh cannot hide it; hydration confirms it.
      upsertConfirmedPair(result.body.conversationTurn, result.body.masterTurn);
      renderChatFeed(latestJournal);
      const inputElement = document.getElementById("command-input");
      if (inputElement) inputElement.value = "";
      dispatch("COMMAND_SUCCESS");
      await refreshJournal();
      // The exact answer is shown; a literary rephrase settles into the same
      // bubble when the server scheduled one.
      if (result.body.conversationTurn?.narrationState === "pending") {
        scheduleNarrationRefresh(true, result.body.conversationTurn.worldTimeAfter, result.body.conversationTurn.narrationHandle);
      }
      renderShellConnection("ready", "Мастер отвечает");
      return;
    }
    if (result.body?.ok && result.body?.status === "clarification") {
      await keepPendingVisible(pendingStartedAt);
      dispatch("COMMAND_REJECTED");
      removeLocalIntent(sessionIntent);
      upsertConfirmedPair(result.body.conversationTurn, result.body.masterTurn);
      renderChatFeed(latestJournal);
      await refreshJournal();
      renderShellConnection("ready", "Мастер уточняет действие");
      return;
    }
    if (result.body?.ok && result.body?.status === "action_rejection") {
      // A named target that is simply unavailable now (ADR-0039): the action
      // is refused without a time cost or a Domain Event, and the player is
      // not asked to rephrase.
      await keepPendingVisible(pendingStartedAt);
      dispatch("COMMAND_REJECTED");
      removeLocalIntent(sessionIntent);
      upsertConfirmedPair(result.body.conversationTurn, result.body.masterTurn);
      renderChatFeed(latestJournal);
      await refreshJournal();
      renderShellConnection("ready", "Мастер отклонил действие");
      return;
    }
    if (result.body?.ok) {
      await keepPendingVisible(pendingStartedAt);
      if (result.body.state?.eventNumber) lastKnownRevision = result.body.state.eventNumber;
      setIntentStatus(sessionIntent, "accepted");
      if (sessionIntent && Number.isFinite(result.body.state?.worldTime)) {
        bindIntentWorldTime(sessionIntent, result.body.state.worldTime);
      }
      const inputElement = document.getElementById("command-input");
      if (inputElement) inputElement.value = "";
      dispatch("COMMAND_SUCCESS");
      renderShellConnection("ready", "Ход записан");
      removeLocalIntent(sessionIntent);
      // Render the accepted ТЫ → МАСТЕР pair from the command response
      // before hydrating: the deterministic answer stays visible even when
      // the journal GET below fails.
      upsertConfirmedPair(result.body.conversationTurn, result.body.masterTurn);
      renderChatFeed(latestJournal);
      await refreshJournal();
      await refreshShell();
      await refreshDiscoveries();
      const armsNarration = Boolean(result.body?.state?.routerAvailable) && Number.isFinite(result.body?.state?.worldTime);
      composerAfter = composerStateAfterSubmit({ ok: true, armsNarration });
      scheduleNarrationRefresh(Boolean(result.body?.state?.routerAvailable), result.body?.state?.worldTime, result.body?.conversationTurn?.narrationHandle, { ownsComposer: armsNarration });
    } else if (result.status === 409) {
      // The original request may have committed before its response was lost.
      // Reconcile all authoritative read models before hiding retry.
      dispatch("COMMAND_DUPLICATE");
      removeLocalIntent(sessionIntent);
      await refreshShell();
      await refreshJournal();
      await refreshDiscoveries();
    } else {
      setIntentStatus(sessionIntent, "failed");
      renderChatFeed(latestJournal);
      dispatch("COMMAND_REJECTED");
    }
  } catch (error) {
    await keepPendingVisible(pendingStartedAt);
    dispatch(error?.name === "AbortError" ? "COMMAND_TIMEOUT" : "COMMAND_TRANSPORT_FAIL");
    composerAfter = composerStateAfterSubmit({ transportFailed: true });
    setIntentStatus(sessionIntent, "offline");
    renderChatFeed(latestJournal);
    renderShellConnection("error", "Связь прервана");
    if (currentWorldId) {
      enqueueOfflineIntent(currentWorldId, { input, idempotencyKey: key, baseRevision: lastKnownRevision });
      renderOfflineBanner(`«${input}» сохранено — отправим, когда связь вернётся.`);
    }
  } finally {
    setComposerState(composerAfter);
    setShellBusy(false);
  }
}
async function connect() {
  narrationPoll.stop();
  narrationOwner = null;
  clearLocalIntents();
  latestJournal = null;
  interactionReady = false;
  // Fresh boot always starts from an unlocked composer: a reload during a
  // pending submit must never leave the controls disabled.
  setComposerState(COMPOSER.IDLE);
  dispatch("RECONNECT");
  // Cover the static shell frame (hardcoded «Ход 0» placeholders) with the
  // loading dialog until the first snapshot renders — without this the shell
  // flashes with a T0 frame right after the acknowledge completes.
  setShellLoading(true);
  setShellBusy(true, "Читаем летопись…");
  const stateResult = await fetchState();
  const replacementWorldId = stateResult.body?.error?.code === "world_superseded"
    ? stateResult.body.error.replacementWorldId
    : null;
  if (typeof replacementWorldId === "string" && replacementWorldId.length > 0) {
    setShellLoading(false);
    setShellBusy(false);
    window.location.replace("#/world/" + encodeURIComponent(replacementWorldId) + "/return");
    return;
  }
  const shellOk = await refreshShell();
  if (!stateResult.body || !shellOk) {
    setShellLoading(false);
    dispatch("BOOT_FAILURE");
    renderShellConnection("error", "Нет связи");
    setShellBusy(false);
    return;
  }
  dispatch("BOOT_SUCCESS", { turns: stateResult.body.state?.eventNumber || 0 });
  if (stateResult.body.state?.eventNumber) lastKnownRevision = stateResult.body.state.eventNumber;
  await refreshJournal();
  await refreshDiscoveries();
  interactionReady = true;
  dispatch("RECONNECT_SUCCESS");
  renderShellConnection("ready", "Мир слушает");
  await flushOfflineQueue();
  setShellLoading(false);
  setShellBusy(false);
}
function showPanel(name) {
  document.getElementById("panel-menu").hidden = name !== "menu";
  document.getElementById("panel-new-game").hidden = name !== "new";
  document.getElementById("panel-game-shell").hidden = name !== "game";
  const presencePanel = document.getElementById("panel-presence-entry");
  if (presencePanel) presencePanel.hidden = name !== "presence";
}
function setDocumentTitle(title) {
  document.title = title + " — Skald";
}
async function route() {
  const hash = window.location.hash || "#/menu";
  const worldMatch = hash.match(/^#\/world\/([^/]+)(\/return)?$/);
  if (worldMatch) {
    const worldId = decodeURIComponent(worldMatch[1]);
    const requestedRoute = "/world/" + worldId + (worldMatch[2] || "");
    const decision = resolveWorldRoute({ requestedRoute, worldId, hasLease: hasPresenceLease(worldId) });
    if (decision === ROUTE.PRESENCE) {
      setDocumentTitle("Возвращение");
      if (requestedRoute !== "/world/" + worldId + "/return") {
        // No browser-session lease: never render the shell frame; redirect
        // so history cannot land back on the shell without presence.
        window.location.replace("#/world/" + worldId + "/return");
        return;
      }
      currentWorldId = worldId;
      setCurrentWorld(worldId);
      showPanel("presence");
      await startPresenceEntry(document.getElementById("presence-entry-container"), worldId);
      return;
    }
    if (decision === ROUTE.GAME) {
      setDocumentTitle("Живой мир");
      currentWorldId = worldId;
      setCurrentWorld(worldId);
      showPanel("game");
      await connect();
      return;
    }
  }
  if (hash.startsWith("#/new/")) {
    setDocumentTitle("Начало новой истории");
    showPanel("new");
    await initNewGame();
    return;
  }
  currentWorldId = null;
  setDocumentTitle("Главное меню");
  showPanel("menu");
  await loadMenu();
}
function waitForPendingCommand() {
  return new Promise((resolve) => {
    if (state.command !== CMD.PENDING) { resolve(); return; }
    const timer = setTimeout(done, 5000);
    const interval = setInterval(() => { if (state.command !== CMD.PENDING) done(); }, 150);
    function done() { clearTimeout(timer); clearInterval(interval); resolve(); }
  });
}

function bindGlobal() {
  initShellView(handle);
  initExitFlow({ onWaitForPendingCommand: waitForPendingCommand });
  document.getElementById("exit-world-btn")?.addEventListener("click", () => {
    if (currentWorldId) requestLeave(currentWorldId);
  });
  document.getElementById("btn-to-menu")?.addEventListener("click", () => { interactionReady = false; window.location.hash = "#/menu"; });
  const openPlayerSpace = (tabName, openerId) => {
    const tab = document.querySelector('.context-tab[data-context="' + tabName + '"]');
    tab?.click();
    openShellOverlay("context-overlay", document.getElementById(openerId));
  };
  document.getElementById("open-map-btn")?.addEventListener("click", () => openPlayerSpace("map", "open-map-btn"));
  document.getElementById("open-character-btn")?.addEventListener("click", () => openPlayerSpace("character", "open-character-btn"));
  document.getElementById("open-knowledge-btn")?.addEventListener("click", () => openPlayerSpace("knowledge", "open-knowledge-btn"));
  document.getElementById("timeline-journal-btn")?.addEventListener("click", () => openShellOverlay("journal-overlay"));
  document.getElementById("retry-btn")?.addEventListener("click", () => { if (state.pendingInput && state.pendingKey) handle(state.pendingInput, state.pendingKey); });
  window.addEventListener("skald:retry-connect", () => connect());
  window.addEventListener("skald:presence-ready", (event) => {
    const readyWorldId = event.detail?.worldId;
    if (readyWorldId) window.location.hash = "#/world/" + readyWorldId;
  });
  window.addEventListener("skald:exit-ready", (event) => {
    interactionReady = false;
    window.location.hash = "#/menu";
  });
  window.addEventListener("skald:return-to-world", (event) => {
    const worldId = event.detail?.worldId;
    if (worldId) window.location.hash = "#/world/" + worldId + "/return";
  });
  window.addEventListener("hashchange", () => route());
  document.addEventListener("skald:context-select", (event) => {
    const label = event.detail?.name || event.detail?.label;
    if (label) renderShellConnection("ready", "Выбрано: " + label);
  });
}
bindGlobal();
route();
