import { sendCommand, fetchState, fetchGameShell, setCurrentWorld, createRequestKey, submitOfflineEnvelope, fetchCommandReceipt } from "./world-api-client.js";
import { readQueue, removeProcessed } from "./offline-queue.js";
import { forgetPendingCommand, PENDING_RECEIPT_GRACE_MS, readPendingCommand, rememberPendingCommand } from "./pending-command.js";
import { renderGameShell, renderChatFeed, renderShellConnection, setShellBusy, setShellLoading, showShellError, clearShellError, initShellView, openShellOverlay, addLocalIntent, removeLocalIntent, bindIntentWorldTime, setIntentStatus, addClarification, clearLocalIntents, upsertConfirmedPair, settleMasterReply } from "./game-shell-view.js";
import { createNarrationPoll, resolveNarrationPollState, pendingCommandNarration, pendingJournalNarration } from "./narration-poll.js";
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
let latestJournal = null;
let journalRequestGeneration = 0;
let shellRequestGeneration = 0;
let discoveryRequestGeneration = 0;
let commandGeneration = 0;
let narrationOwner = null;
let recoveringCommand = null;
const settledNarrationHandles = new Set();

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
    const owner = narrationOwner;
    if (!owner || owner.sessionId !== sessionId) return;
    // Pausing is not settlement. Keep the exact receipt target even when
    // the bounded journal has never included it.
    if (status === "paused" || isExitInProgress()) return;
    narrationOwner = null;
    if (currentWorldId !== owner.worldId) return;
    if (status !== "ready") {
      // A terminal failure (including an unreachable journal) still has a
      // complete authoritative fallback. Release only the exact held reply.
      settledNarrationHandles.add(owner.targetNarrationHandle);
      settleMasterReply(owner.targetNarrationHandle);
      renderChatFeed(latestJournal);
    }
    // A reconnect or offline batch can hydrate more than one pending reply.
    // Reuse the same poller and never rearm the handle that just timed out.
    if (scheduleNarrationRefresh(pendingJournalNarration(latestJournal, settledNarrationHandles))) return;
    const settlement = composerNarrationSettlement(status);
    setComposerState(settlement.state);
    renderShellConnection("ready", settlement.statusText);
  },
});

async function narrationPollTick({ worldId, targetWorldTime, targetNarrationHandle }) {
  if (currentWorldId !== worldId) return "unavailable";
  if (isExitInProgress()) return "paused";
  const data = await refreshJournal();
  if (currentWorldId !== worldId) return "unavailable";
  if (isExitInProgress()) return "paused";
  if (!data) return "pending";
  // Read-side answers (inquiry/meta) carry narration on the conversation
  // turn, not the event journal, so poll both collections.
  return resolveNarrationPollState(
    [...(data.turns || []), ...(data.conversationTurns || [])],
    { targetWorldTime, targetNarrationHandle },
  );
}

function scheduleNarrationRefresh(target) {
  if (!target || !currentWorldId) return false;
  const { targetWorldTime, targetNarrationHandle } = target;
  if (narrationPoll.isActive() && narrationOwner?.worldId === currentWorldId
      && narrationOwner.targetNarrationHandle === targetNarrationHandle) return true;
  const session = narrationPoll.start(narrationPollTick, { worldId: currentWorldId, targetWorldTime, targetNarrationHandle });
  narrationOwner = { sessionId: session.generation, worldId: currentWorldId, targetWorldTime, targetNarrationHandle };
  setComposerState(COMPOSER.WAITING_FOR_NARRATION);
  return true;
}

function stopNarrationRefresh() {
  commandGeneration += 1;
  shellRequestGeneration += 1;
  discoveryRequestGeneration += 1;
  narrationPoll.stop();
  narrationOwner = null;
  recoveringCommand = null;
  settledNarrationHandles.clear();
}

/**
 * The exit overlay pauses narration polling and journal refresh. Choosing
 * «Остаться» must resume the same settlement instead of leaving the composer
 * in `waiting_for_narration` with no live poll.
 */
async function resumeAfterExitStay(worldId) {
  const generation = commandGeneration;
  const isCurrent = () => worldId === currentWorldId && generation === commandGeneration
    && interactionReady && !isExitInProgress();
  if (!worldId || !isCurrent()) return;
  await refreshJournal();
  if (!isCurrent() || recoveringCommand || state.command === CMD.PENDING) return;
  if (state.command === CMD.TIMEOUT || state.command === CMD.TRANSPORT_FAILED || readPendingCommand(worldId)) {
    // The command key is still unresolved, so «Повторить» is the only safe
    // continuation. Never replace it with a false «Готов».
    setComposerState(COMPOSER.RETRYABLE_FAILURE);
    renderShellConnection("error", "Исход прошлого хода пока неизвестен. Повтори его кнопкой «Повторить».");
    return;
  }
  if (resumeNarration(narrationOwner)) return;
  narrationPoll.stop();
  narrationOwner = null;
  setComposerState(COMPOSER.IDLE);
  renderShellConnection("ready", "Готов");
}

function resumeNarration(commandTarget = null) {
  const journalTurns = [...(latestJournal?.turns || []), ...(latestJournal?.conversationTurns || [])];
  if (commandTarget && !settledNarrationHandles.has(commandTarget.targetNarrationHandle)
      && resolveNarrationPollState(journalTurns, commandTarget) === "pending") {
    return scheduleNarrationRefresh(commandTarget);
  }
  return scheduleNarrationRefresh(pendingJournalNarration(latestJournal, settledNarrationHandles));
}

/**
 * A reload can interrupt transport before the server has journaled the move.
 * Observe only that exact receipt, with bounded polling and no second send.
 */
async function recoverPendingCommand(ticket, isCurrent) {
  const { worldId, envelope, intent } = ticket;
  const ownsRecovery = () => isCurrent() && recoveringCommand === ticket;
  const deadline = envelope.startedAt + PENDING_RECEIPT_GRACE_MS;
  while (ownsRecovery()) {
    // The journal is a bounded page, not the authoritative acceptance lookup.
    // Ask for this exact command key in this exact world first.
    const receipt = await fetchCommandReceipt(worldId, envelope.idempotencyKey);
    if (!ownsRecovery()) return;
    const receiptEnvelope = receipt.body?.receipt;
    const commandBody = receiptEnvelope?.body
      ?? (receipt.body?.conversationTurn ? receipt.body : null);
    if (receipt.status === 200 && receipt.body?.ok && commandBody) {
      const commandStatus = Number.isFinite(receiptEnvelope?.statusCode) ? receiptEnvelope.statusCode : 200;
      const failed = commandStatus >= 400 || commandBody.ok === false;
      forgetPendingCommand(worldId, envelope.idempotencyKey);
      if (failed) setIntentStatus(intent, "failed");
      else removeLocalIntent(intent);
      if (!failed && commandBody.conversationTurn && commandBody.masterTurn) {
        upsertConfirmedPair(commandBody.conversationTurn, commandBody.masterTurn);
      }
      renderChatFeed(latestJournal);
      // The initial snapshot may have preceded the commit observed in the
      // receipt. Reconcile the current save before enabling another send.
      await refreshShell();
      if (!ownsRecovery()) return;
      await refreshJournal();
      if (!ownsRecovery()) return;
      recoveringCommand = null;
      if (failed) {
        setComposerState(COMPOSER.IDLE);
        renderShellConnection("error", commandBody.error?.message ?? "Ход не был принят.");
        return;
      }
      const commandTarget = pendingCommandNarration(commandBody);
      const armsNarration = resumeNarration(commandTarget);
      if (!armsNarration) {
        setComposerState(COMPOSER.IDLE);
        renderShellConnection("ready", "Готов");
      }
      return;
    }
    // Compatibility fallback for a server whose receipt endpoint is not
    // available yet; the exact key must still match this world's journal.
    if (latestJournal?.conversationTurns?.some((turn) => turn.idempotencyKey === envelope.idempotencyKey)) {
      forgetPendingCommand(worldId, envelope.idempotencyKey);
      removeLocalIntent(intent);
      renderChatFeed(latestJournal);
      await refreshShell();
      if (!ownsRecovery()) return;
      recoveringCommand = null;
      if (!resumeNarration()) {
        setComposerState(COMPOSER.IDLE);
        renderShellConnection("ready", "Готов");
      }
      return;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      recoveringCommand = null;
      dispatch("COMMAND_START", { input: envelope.input, key: envelope.idempotencyKey });
      dispatch("COMMAND_TIMEOUT");
      setIntentStatus(intent, "uncertain");
      renderChatFeed(latestJournal);
      setComposerState(COMPOSER.RETRYABLE_FAILURE);
      renderShellConnection("error");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(2000, remaining)));
    if (ownsRecovery()) await refreshJournal();
  }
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
      renderOfflineBanner(`«${envelope.input}» — записано с опозданием.`);
      await refreshShell();
      await refreshJournal();
      await refreshDiscoveries();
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
  // The composer owns the single pending announcement. Journal polling
  // must not repeatedly replace it with the reducer's prior command state.
  if (!narrationOwner && !recoveringCommand) renderStatus(state);
  renderJournalStatus(state);
}
async function refreshShell() {
  const request = ++shellRequestGeneration;
  const worldId = currentWorldId;
  const isCurrent = () => request === shellRequestGeneration && worldId === currentWorldId && !isExitInProgress();
  const result = await fetchGameShell();
  if (!isCurrent()) return false;
  if (!result.body?.ok || !result.body.snapshot) { showShellError("Сервер не вернул состояние мира."); return false; }
  renderGameShell(result.body.snapshot);
  try {
    const mapDto = await loadObserverMap(worldId);
    if (!isCurrent()) return false;
    renderLivingWorldMap(mapDto, result.body.snapshot.journey);
  } catch {
    if (!isCurrent()) return false;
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
  const request = ++discoveryRequestGeneration;
  const worldId = currentWorldId;
  const isCurrent = () => request === discoveryRequestGeneration && worldId === currentWorldId && !isExitInProgress();
  dispatch("DISCOVERIES_LOADING");
  try {
    const data = await loadDiscoveries({ isCurrent });
    if (!isCurrent()) return;
    if (data) { renderDiscoveries(data); dispatch("DISCOVERIES_AVAILABLE", { cards: data.cards?.length || 0 }); }
    else dispatch("DISCOVERIES_UNAVAILABLE");
  } catch { if (isCurrent()) dispatch("DISCOVERIES_UNAVAILABLE"); }
}
function renderIntentClarification(intent, body) {
  setIntentStatus(intent, "clarification");
  addClarification(intent, body?.question, body?.options);
  renderChatFeed(latestJournal);
}
async function handle(input, overrideKey) {
  if (!interactionReady || state.command === CMD.PENDING || narrationOwner || recoveringCommand || isExitInProgress()) return;
  const worldId = currentWorldId;
  const unsettledKey = readPendingCommand(worldId)?.idempotencyKey
    ?? ([CMD.TIMEOUT, CMD.TRANSPORT_FAILED].includes(state.command) ? state.pendingKey : null);
  if (unsettledKey && unsettledKey !== overrideKey) {
    renderShellConnection("error", "Исход прошлого хода пока неизвестен. Повтори его кнопкой «Повторить».");
    return;
  }
  const generation = ++commandGeneration;
  const isCurrent = () => worldId === currentWorldId && generation === commandGeneration;
  const key = overrideKey || createRequestKey();
  const pendingStartedAt = performance.now();
  const sessionIntent = addLocalIntent(input, key);
  rememberPendingCommand(worldId, input, key);
  setIntentStatus(sessionIntent, "submitting");
  // Single composer owner: the machine locks everything in one cycle and
  // decides the landing state per outcome below (finally applies it).
  let composerAfter = COMPOSER.IDLE;
  let authoritativeReceipt = false;
  let commandTarget = null;
  dispatch("COMMAND_START", { input, key });
  setComposerState(COMPOSER.SUBMITTING);
  setShellBusy(true, "Разбираем намерение…");
  renderChatFeed(latestJournal, { followLatest: true });
  // Status text «МАСТЕР отвечает…» is owned by the composer state machine;
  // only the connection dot is updated here.
  renderShellConnection("pending");
  try {
    const result = await sendCommand(input, key);
    // The request was addressed to the old save; let its own journal recover
    // the result instead of inserting it in the newly opened dialogue.
    if (!isCurrent()) return;
    // The write may already have committed even without a readable 5xx/timeout
    // receipt. Keep the original key and don't guess the outcome.
    if (!result.body || result.status >= 500 || result.status === 408) throw new Error("No definitive command receipt");
    authoritativeReceipt = result.body?.ok === true;
    if (authoritativeReceipt || (result.status >= 400 && result.status < 500)) forgetPendingCommand(worldId, key);
    commandTarget = pendingCommandNarration(result.body);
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
      if (!isCurrent()) return;
      const armsNarration = resumeNarration(commandTarget);
      renderShellConnection("ready", armsNarration ? null : "Готов");
      return;
    }
    if (result.body?.ok && result.body?.status === "clarification") {
      await keepPendingVisible(pendingStartedAt);
      if (!isCurrent()) return;
      dispatch("COMMAND_REJECTED");
      removeLocalIntent(sessionIntent);
      upsertConfirmedPair(result.body.conversationTurn, result.body.masterTurn);
      renderChatFeed(latestJournal);
      await refreshJournal();
      if (isCurrent()) renderShellConnection("ready", "Готов");
      return;
    }
    if (result.body?.ok && result.body?.status === "action_rejection") {
      // A named target that is simply unavailable now (ADR-0039): the action
      // is refused without a time cost or a Domain Event, and the player is
      // not asked to rephrase.
      await keepPendingVisible(pendingStartedAt);
      if (!isCurrent()) return;
      dispatch("COMMAND_REJECTED");
      removeLocalIntent(sessionIntent);
      upsertConfirmedPair(result.body.conversationTurn, result.body.masterTurn);
      renderChatFeed(latestJournal);
      await refreshJournal();
      if (isCurrent()) renderShellConnection("ready", "Готов");
      return;
    }
    if (result.body?.ok) {
      await keepPendingVisible(pendingStartedAt);
      if (!isCurrent()) return;
      setIntentStatus(sessionIntent, "accepted");
      if (sessionIntent && Number.isFinite(result.body.state?.worldTime)) {
        bindIntentWorldTime(sessionIntent, result.body.state.worldTime);
      }
      const inputElement = document.getElementById("command-input");
      if (inputElement) inputElement.value = "";
      dispatch("COMMAND_SUCCESS");
      renderShellConnection("ready");
      removeLocalIntent(sessionIntent);
      // Retain the durable receipt before hydration. A non-pending reply
      // is final; otherwise the feed shows only the submitted player text.
      upsertConfirmedPair(result.body.conversationTurn, result.body.masterTurn);
      renderChatFeed(latestJournal);
      await refreshJournal();
      if (!isCurrent()) return;
      const armsNarration = resumeNarration(commandTarget);
      if (!armsNarration) {
        setComposerState(COMPOSER.IDLE);
        renderShellConnection("ready", "Готов");
      }
      // The optional panels do not delay the reply's own poll or unlock.
      await refreshShell();
      if (isCurrent()) await refreshDiscoveries();
    } else if (result.status === 409) {
      // The original request may have committed before its response was lost.
      // Reconcile all authoritative read models before hiding retry.
      dispatch("COMMAND_DUPLICATE");
      removeLocalIntent(sessionIntent);
      await refreshShell();
      await refreshJournal();
      await refreshDiscoveries();
      if (isCurrent()) resumeNarration();
    } else {
      setIntentStatus(sessionIntent, "failed");
      renderChatFeed(latestJournal);
      dispatch("COMMAND_REJECTED");
    }
  } catch (error) {
    await keepPendingVisible(pendingStartedAt);
    if (!isCurrent()) return;
    // A disconnected auxiliary read must not mark an acknowledged turn as
    // unsent or enqueue a second request for it.
    if (authoritativeReceipt) {
      if (state.command === CMD.PENDING) dispatch("COMMAND_SUCCESS");
      if (!narrationOwner) resumeNarration(commandTarget);
      return;
    }
    dispatch(error?.name === "AbortError" ? "COMMAND_TIMEOUT" : "COMMAND_TRANSPORT_FAIL");
    composerAfter = composerStateAfterSubmit({ transportFailed: true });
    setIntentStatus(sessionIntent, "uncertain");
    renderChatFeed(latestJournal);
    renderShellConnection("error", "Связь прервана");
  } finally {
    if (isCurrent()) {
      setComposerState(narrationOwner ? COMPOSER.WAITING_FOR_NARRATION : composerAfter);
      setShellBusy(false);
    }
  }
}
async function connect() {
  stopNarrationRefresh();
  const worldId = currentWorldId;
  const generation = commandGeneration;
  const isCurrent = () => worldId === currentWorldId && generation === commandGeneration;
  clearLocalIntents();
  latestJournal = null;
  interactionReady = false;
  const restored = readPendingCommand(worldId);
  const ticket = restored ? { worldId, envelope: restored, intent: addLocalIntent(restored.input, restored.idempotencyKey) } : null;
  recoveringCommand = ticket;
  setComposerState(ticket ? COMPOSER.SUBMITTING : COMPOSER.IDLE);
  if (ticket) renderChatFeed(latestJournal);
  dispatch("RECONNECT");
  // Cover the static shell frame (hardcoded «Ход 0» placeholders) with the
  // loading dialog until the first snapshot renders — without this the shell
  // flashes with a T0 frame right after the acknowledge completes.
  setShellLoading(true);
  setShellBusy(true, "Читаем летопись…");
  const stateResult = await fetchState();
  if (!isCurrent()) return;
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
  if (!isCurrent()) return;
  if (!stateResult.body || !shellOk) {
    setShellLoading(false);
    dispatch("BOOT_FAILURE");
    renderShellConnection("error", "Нет связи");
    setShellBusy(false);
    return;
  }
  dispatch("BOOT_SUCCESS", { turns: stateResult.body.state?.eventNumber || 0 });
  await refreshJournal();
  if (!isCurrent()) return;
  await refreshDiscoveries();
  if (!isCurrent()) return;
  interactionReady = true;
  dispatch("RECONNECT_SUCCESS");
  if (ticket) {
    renderShellConnection("pending");
    setShellLoading(false);
    setShellBusy(false);
    void recoverPendingCommand(ticket, isCurrent);
    return;
  }
  renderShellConnection("ready", "Мир слушает");
  await flushOfflineQueue();
  if (!isCurrent()) return;
  resumeNarration();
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
      stopNarrationRefresh();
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
    currentWorldId = null;
    stopNarrationRefresh();
    setDocumentTitle("Начало новой истории");
    showPanel("new");
    await initNewGame();
    return;
  }
  currentWorldId = null;
  stopNarrationRefresh();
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
  window.addEventListener("skald:exit-stay", (event) => { void resumeAfterExitStay(event.detail?.worldId); });
  window.addEventListener("skald:return-to-world", (event) => {
    const worldId = event.detail?.worldId;
    if (worldId) window.location.hash = "#/world/" + worldId + "/return";
  });
  window.addEventListener("hashchange", () => route());
  document.addEventListener("skald:context-select", (event) => {
    const label = event.detail?.name || event.detail?.label;
    if (label && !narrationOwner && state.command !== CMD.PENDING) renderShellConnection("ready", "Выбрано: " + label);
  });
}
bindGlobal();
route();
