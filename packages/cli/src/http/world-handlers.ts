import type { WorldRuntime } from "../runtime/index.js";
import { readSideHandle } from "../conversation/identity.js";
import { resolveNarrationState } from "../runtime/index.js";
import {
  buildNarrative,
  buildTurnJournal,
  attachTurnNarrations,
  narrationKey,
  buildDiscoveryJournalFromBeliefModel,
  buildDiscoveryJournal,
  buildPlayerGuidance,
  buildGameShellSnapshot,
  buildPlayerKnowledgePresentation,
  STARTUP_KNOWLEDGE_MAX_ENTRIES,
  buildBeliefModel,
  buildObserverSessionAndSummary,
  buildObserverThreadJournal,
  buildObserverThreadDelta,
  resolveCheckpointState,
  computeBeliefRevision,
  parseBeliefModelDTO,
  serializeBeliefModel,
  buildShellDelta,
  selectTurnPresentation,
  toPlayerDiscoveryJournal,
  resolveOfflineIntent,
  buildObserverMap,
  buildSpatialWorldProjection,
  narrateTurnLLM,
  narrateAnswerLLM,
  narrateAllowedAnswerLLM,
  buildAllowedNarrativeFacts,
  buildAnswerPlanAllowedFacts,
  buildAnswerPlan,
  ANSWER_GAP_STATEMENT,
  buildBackgroundNarrativeContext,
  buildNarrativeAdapterContext,
  localizedPlayerText,
  WorldProjector,
  buildInquiryAnswer,
  buildAuthoredFirstEntry,
  buildFirstEntryOpening,
  arrivalReasonForProfile,
  getCharacterBackground,
  getRegionEntrypoint,
  getCompiledRegionEntrypoint,
  locationConnectionDestination,
  resolveInteractionTarget,
  resolveMovementTarget,
  sceneEngagementView,
  narrateLLM,
  executeQuestionReadingRound,
  planCommandTime,
  commandCorrelationId,
  buildCommandDiagnostics,
  movementTargetKind,
  readOnlyCommandDiagnostics,
} from "@skald/world";
import type { ObserverThreadDelta, ObserverThreadJournalDTO, NarrativeAdapterContext, ReadonlyWorld } from "@skald/world";
import type { QuestionReadingRound, QuestionRoundSpec } from "@skald/world";
import type { AnswerPlan } from "@skald/world";
import type { InquiryAnswerDTO, MasterTurnSceneContext } from "@skald/world";
import type { AnswerNarrationKind } from "@skald/world";
import type { AllowedNarrativeFacts } from "@skald/world";
import type { DomainEvent } from "@skald/event-bus";
import { createHash } from "node:crypto";
import { classifyPlayerInput, conflictingActions, isContinuingJourneyTo, isJourneyContinuation, parseIntent, unknownObservedTarget, validateActionProposal } from "@skald/intent-parser";
import type { ExecutableIntent, TurnConversationRelation } from "@skald/intent-parser";
import type { ResourceExtractionCommand, SpatialWorldProjection } from "@skald/world";
import { buildMasterTurnSceneContext } from "@skald/world";
import type { MasterTurnSceneSnapshot } from "@skald/world";
import { buildGameDirectorContext } from "@skald/world";
import type { GameDirectorContext } from "@skald/world";
import { getMapDetailAsset } from "./map-detail-catalog.js";
import {
  actionOutcomeText,
  buildActionConversationTurn,
  buildMixedConversationTurn,
  buildReadSideConversationTurn,
  buildSpeechConversationTurn,
  buildTurnMemoryMetadata,
  conversationRequestHash,
  isWorldChangingTurn,
  toConversationTurnDTO,
} from "../conversation/builder.js";
import type { TurnMemoryFocus, TurnMemoryInput } from "../conversation/builder.js";
import type { ConversationMemoryShownList, ConversationMemoryShownGroup, ConversationMemoryClarificationOption, ConversationMemoryMetadataV1, ConversationResponseKind, FramedClarification } from "../conversation/types.js";
import { buildMasterTurn, masterTurnKindOf, withMasterTurnNarration } from "../conversation/master-turn.js";
import type { MasterTurnDTO } from "../conversation/master-turn.js";
import { composeMasterTurnResponse } from "../conversation/master-turn-response.js";
import { buildMasterConversationContext, EMPTY_MASTER_CONVERSATION } from "../conversation/context-builder.js";
import { answerMetaRequest } from "../conversation/meta-answer.js";
import { buildGmContext } from "../conversation/gm-context.js";
import { interpretGmDecision, gmDirectorLiveEnabled, gmDirectorLiveTimeoutMs, gmDirectorShadowEnabled } from "../runtime/conversation-director.js";
import { interpretMasterTurn } from "../runtime/master-turn-gateway.js";
import type { PendingClarificationLink } from "../runtime/master-turn-gateway.js";
import { splitTargetCompound } from "../runtime/master-turn-validator.js";
import { bindSceneSurface } from "../runtime/master-turn-validator.js";
import type { ValidatedConversationReferent } from "../runtime/master-turn-validator.js";
import { emitMasterTurnDiagnostic, emitCommandOutcome } from "../runtime/master-turn-diagnostics.js";
import { executeMasterTurnPlan } from "../runtime/master-turn-executor.js";
import type { ValidatedMasterTurnPlan } from "../runtime/master-turn-validator.js";
import {
  toPlayerFacingJournalTurns,
  toPlayerFacingNarrationText,
  toPlayerFacingNarrativeEntries,
  toPlayerFacingPresentation,
  toPlayerFacingState,
  toPlayerFacingThreads,
  toPlayerFacingGameShellSnapshot,
  toPlayerFacingShellDelta,
} from "./player-facing.js";

/** Deterministic canonical hash of the acknowledge request body. */
function acknowledgeRequestHash(worldTime: number, eventNumber: number): string {
  return createHash("sha256")
    .update(JSON.stringify({ kind: "acknowledge", worldTime, eventNumber }))
    .digest("hex");
}

export interface JsonResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

function serializeShellDelta(delta: ReturnType<typeof buildShellDelta>) {
  return toPlayerFacingShellDelta(delta);
}

function json(data: unknown, statusCode = 200): JsonResponse {
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) };
}

function error(code: string, message: string, statusCode = 400): JsonResponse {
  return json({ ok: false, error: { code, message } }, statusCode);
}

/**
 * Re-apply the public state boundary to a stored envelope. Normal responses
 * already contain only the four public fields, but an older recovered envelope
 * could have persisted the internal projection. Reading it must not reopen that
 * leak.
 */
function projectStoredReceiptBody(body: Record<string, unknown>): Record<string, unknown> {
  const { state, ...safeBody } = body;
  if (!state || typeof state !== "object" || Array.isArray(state)) return safeBody;
  const record = state as Record<string, unknown>;
  if (typeof record["worldTime"] !== "number" || typeof record["eventNumber"] !== "number"
    || typeof record["lastActionTick"] !== "number") return safeBody;
  return {
    ...safeBody,
    state: toPlayerFacingState({
      worldTime: record["worldTime"],
      eventNumber: record["eventNumber"],
      lastActionTick: record["lastActionTick"],
      routerAvailable: record["routerAvailable"] === true,
    }),
  };
}

function safeError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "DuplicateRequestError") return "duplicate request";
    if (err.name === "RuleProcessingError") return "rule processing error";
    if (err.name === "PostCommitConsistencyError") return "server in fatal state";
    if (err.name === "MaxIterationsExceededError") return "processing limit exceeded";
  }
  return "internal error";
}

function persistReadSideTurn(
  runtime: WorldRuntime,
  input: string,
  idempotencyKey: string,
  inputClass: "speech" | "inquiry" | "meta" | "clarification" | "action",
  responseKind: "speech_reaction" | "inquiry_answer" | "meta_answer" | "clarification" | "action_rejection",
  responseText: string,
  contextMetadata?: ConversationMemoryMetadataV1 | null,
): ReturnType<typeof toConversationTurnDTO> {
  const worldTime = runtime.projection.getSnapshot().time;
  return toConversationTurnDTO(runtime.store.recordConversationTurn(buildReadSideConversationTurn({
    worldId: runtime.worldId,
    idempotencyKey,
    playerText: input,
    inputClass,
    responseKind,
    responseText,
    worldTime,
    ...(contextMetadata ? { contextMetadata } : {}),
  })));
}

/**
 * Unified idempotent replay (plan_9 §5): one service for every world-scoped
 * mutating handler. A saved envelope short-circuits before the gateway,
 * rules, and narration scheduling; a reused key with a different request
 * hash is a conflict. A committed identity outranks a missing envelope and
 * prevents a conflicting retry from being parsed or finalized under its key.
 */
function checkCommandReplay(
  runtime: WorldRuntime,
  idempotencyKey: string,
  requestHash: string,
  legacyWait?: { hash: string; acceptingWait: boolean },
): JsonResponse | null {
  const processed = runtime.store.getProcessedRequest(runtime.worldId, idempotencyKey);
  const row = runtime.store.getCommandReplay(runtime.worldId, idempotencyKey);
  const authoritativeHash = processed?.requestHash;
  // Old /wait envelopes used the same hash space as /command. Allow that
  // historical spelling only for a saved wait without a ConversationTurn.
  const legacyWaitReceipt = legacyWait && row?.requestHash === legacyWait.hash
    && processed?.requestKind === "wait" && !runtime.store.getConversationTurn(runtime.worldId, idempotencyKey);
  if (legacyWaitReceipt && !legacyWait.acceptingWait) return commandKeyConflict();
  const lookupHash = legacyWaitReceipt ? legacyWait.hash : requestHash;
  if (authoritativeHash != null && authoritativeHash !== lookupHash) return commandKeyConflict();
  if (!row) return recoverLostEnvelope(runtime, idempotencyKey, requestHash);
  if (authoritativeHash != null && row.requestHash !== authoritativeHash) return committedReceiptUnavailable();
  if (row.requestHash !== lookupHash) return commandKeyConflict();
  const payload = projectStoredReceiptBody(JSON.parse(row.responseBody) as Record<string, unknown>);
  if (unverifiableTickReplay(runtime, idempotencyKey, processed, row.statusCode, payload)) return committedReceiptUnavailable();
  emitCommandOutcome(
    runtime.diagnostics,
    readOnlyCommandDiagnostics({ worldTime: runtime.projection.getSnapshot().time, outcome: "replayed" }),
    { phase: "replay", replayed: true },
  );
  return json({ ...payload, replayed: true }, row.statusCode);
}

function commandKeyConflict(): JsonResponse {
  return error("idempotency_conflict", "duplicate idempotencyKey", 409);
}

function committedReceiptUnavailable(): JsonResponse {
  return error("receipt_unavailable", "committed command receipt cannot be reconstructed", 503);
}

function unverifiableTickReplay(
  runtime: WorldRuntime,
  key: string,
  processed: ReturnType<WorldRuntime["store"]["getProcessedRequest"]>,
  statusCode: number,
  body: Record<string, unknown>,
): boolean {
  // Previously reconstructed tick receipts may have used later events.
  // An old refusal could also have been pinned after a successful tick.
  // Neither is a proven outcome; ordinary successful envelopes still replay.
  return processed?.requestKind === "wait"
    && (statusCode < 200 || statusCode >= 300
      || (body["recovered"] === true && (!processed.firstEventId || !processed.lastEventId)))
    && !runtime.store.getConversationTurn(runtime.worldId, key);
}

/**
 * Lost-envelope recovery (recoverable finalize contract — deliberately not
 * an atomic commit: the envelope write stays separate from the world
 * transaction, so a failed save is diagnosed, the request fails open for
 * retry, and the retry converges): the world commit and
 * the conversation turn are durable, but the envelope write failed. The
 * retry must still answer 200 + replayed instead of 409, so rebuild the
 * turn-anchored envelope from committed rows only — never new execution,
 * never narration scheduling — pin it first-write-wins, and serve it
 * marked as recovered. Later retries serve the pinned bytes identically.
 * Read-only turns (inquiry/clarification/meta) need no recovery: their
 * legacy turn guard already answers replayed without an envelope row.
 */
function recoverLostEnvelope(runtime: WorldRuntime, idempotencyKey: string, requestHash: string): JsonResponse | null {
  if (!runtime.store.hasProcessedKey(runtime.worldId, idempotencyKey)) return null;
  const turn = runtime.store.getConversationTurn(runtime.worldId, idempotencyKey);
  let recovered: JsonResponse | null = null;
  if (turn) {
    if (turn.requestHash !== requestHash) return commandKeyConflict();
    const status = turn.inputClass === "inquiry" || turn.inputClass === "clarification" || turn.inputClass === "meta"
      ? { status: turn.inputClass }
      : {};
    recovered = json({
      ok: true,
      replayed: true,
      recovered: true,
      ...status,
      ...buildTurnReceiptFields(runtime, idempotencyKey, turn),
    });
  } else {
    // `advance`/`wait` commit TickPassed events and a processed_requests row
    // but deliberately have no conversation replica. The original request hash
    // and event bounds are stored atomically with that acceptance, so a
    // retry cannot substitute another input and the receipt cannot absorb
    // later presence/command events.
    const processed = runtime.store.getProcessedRequest(runtime.worldId, idempotencyKey);
    if (processed?.requestKind !== "wait" || processed.requestHash !== requestHash) return commandKeyConflict();
    const tickBody = buildRecoveredTickBody(runtime, idempotencyKey);
    if (!tickBody) return committedReceiptUnavailable();
    recovered = json({ ...tickBody, replayed: true, recovered: true });
  }
  try {
    runtime.store.saveCommandReplay(runtime.worldId, idempotencyKey, requestHash, 200, recovered.body);
  } catch {
    // Diagnosed but not thrown: the recovery answer itself is correct, and
    // the next identical retry pins again with byte-identical content.
    emitReplayFinalizeDiagnostic(runtime, idempotencyKey, 200);
  }
  return recovered;
}

/**
 * Rebuild one committed response body from durable rows only. The command
 * envelope write is deliberately outside the world transaction, so a failed
 * write must not turn an already committed tick into a 409 or 404.
 */
function buildRecoveredTickBody(runtime: WorldRuntime, idempotencyKey: string): Record<string, unknown> | null {
  const processed = runtime.store.getProcessedRequest(runtime.worldId, idempotencyKey);
  if (!processed || processed.requestKind !== "wait") return null;
  const before = processed.worldTimeBefore;
  const after = processed.worldTimeAfter;
  if (before === null || after === null || !Number.isSafeInteger(before) || !Number.isSafeInteger(after) || after <= before) return null;
  if (!processed.firstEventId || !processed.lastEventId) return null;
  const events = runtime.bus.query();
  const first = events.findIndex((event) => event.eventId === processed.firstEventId);
  const last = events.findIndex((event) => event.eventId === processed.lastEventId);
  if (first < 0 || last < first) return null;
  const committed = events.slice(first, last + 1);
  const historical = historicalWorldAt(events, processed.lastEventId);
  if (historical.world.time !== after) return null;
  const presentation = toPlayerFacingPresentation(selectTurnPresentation(committed, historical.world));
  return {
    ok: true,
    state: toPlayerFacingState({
      worldTime: historical.world.time,
      eventNumber: historical.world.eventNumber,
      lastActionTick: historical.world.lastActionTick,
      routerAvailable: runtime.router !== null && runtime.router.apiKey.length > 0,
    }),
    presentation,
    masterTurn: buildMasterTurn({
      worldId: runtime.worldId,
      idempotencyKey,
      kind: "action_outcome",
      worldTimeBefore: before,
      worldTimeAfter: after,
      deterministicText: presentation.primary?.text ?? presentation.response?.text ?? "",
      narrationPending: false,
    }),
  };
}

/** Shared receipt projection for a turn-backed command. */
function buildTurnReceiptFields(
  runtime: WorldRuntime,
  idempotencyKey: string,
  turn: Parameters<typeof toConversationTurnDTO>[0],
): {
  conversationTurn: ReturnType<typeof toConversationTurnDTO>;
  masterTurn: MasterTurnDTO;
  narrationState: ReturnType<typeof resolveNarrationState>;
  narrationText?: string;
} {
  const conversationTurn = toConversationTurnDTO(turn);
  const narration = runtime.store.getTurnNarrations(runtime.worldId)
    .get(narrationKey(turn.worldTimeAfter, turn.correlationId));
  const narrationState = resolveNarrationState(
    { hasNonFallback: Boolean(narration && !narration.usedFallback) },
    runtime.narration.statusOf(turn.worldTimeAfter, turn.correlationId),
  );
  const narrationText = narrationState === "ready" && narration
    ? toPlayerFacingNarrationText(narration.text)
    : null;
  let masterTurn = buildMasterTurn({
    worldId: runtime.worldId,
    idempotencyKey,
    kind: masterTurnKindOf(turn.responseKind),
    worldTimeBefore: turn.worldTimeBefore,
    worldTimeAfter: turn.worldTimeAfter,
    deterministicText: conversationTurn.responseText,
    narrationPending: narrationState === "pending",
  });
  if (narrationText) {
    masterTurn = withMasterTurnNarration(masterTurn, "ready", narrationText);
  } else if (narrationState === "unavailable") {
    masterTurn = withMasterTurnNarration(masterTurn, "unavailable");
  }
  return {
    conversationTurn,
    masterTurn,
    narrationState,
    ...(narrationText ? { narrationText } : {}),
  };
}

/** Dedicated finalize failure: the world committed but the envelope write failed. Never pinned, always retryable. */
class ReplayEnvelopeError extends Error {
  constructor(worldId: string, statusCode: number) {
    super(`replay envelope finalize failed for world ${worldId} with status ${statusCode}`);
    this.name = "ReplayEnvelopeError";
  }
}

/** Structured finalize diagnostic: operational metadata only, never player text or secrets. */
function emitReplayFinalizeDiagnostic(runtime: WorldRuntime, idempotencyKey: string, statusCode: number): void {
  try {
    const keyPrefix = createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 12);
    runtime.diagnostics({
      kind: "scheduler",
      category: "persistence_error",
      outcome: "persistence_error",
      provider: "scheduler",
      durationMs: 0,
      attempt: 0,
      timeout: 0,
      retryOutcome: "none",
      turn: runtime.projection.getSnapshot().time,
      worldTime: runtime.projection.getSnapshot().time,
      priority: "interactive",
      detail: `command_replay_save_failed key=${keyPrefix} status=${statusCode}`,
      worldId: runtime.worldId,
      recordedAt: new Date().toISOString(),
    });
  } catch {
    // Telemetry never breaks the finalize path.
  }
}

/**
 * Records the final response envelope for future identical retries.
 * Transient 5xx failures stay retryable and are never pinned. The write
 * is verified by read-back: a lost envelope would leave a processed key
 * with no replayable answer, so the failure is diagnosed structurally
 * and thrown (the request fails 500; the retry recovers via
 * recoverLostEnvelope) instead of being swallowed.
 */
function recordCommandReplay(runtime: WorldRuntime, idempotencyKey: string, requestHash: string, response: JsonResponse): JsonResponse {
  // 5xx is retryable, and 409 is a conflicting reuse of an already accepted
  // key. Pinning either would let the conflicting retry overwrite the original
  // command's identity and turn the correct retry into a permanent 409.
  if (response.statusCode >= 500 || response.statusCode === 409) return response;
  // Another request may have accepted the key while this request awaited
  // interpretation. Never let a late 400 claim the committed key.
  const committedHash = runtime.store.getProcessedRequest(runtime.worldId, idempotencyKey)?.requestHash
    ?? runtime.store.getConversationTurn(runtime.worldId, idempotencyKey)?.requestHash;
  if (committedHash != null && committedHash !== requestHash) return commandKeyConflict();
  const fail = (): never => {
    emitReplayFinalizeDiagnostic(runtime, idempotencyKey, response.statusCode);
    throw new ReplayEnvelopeError(runtime.worldId, response.statusCode);
  };
  try {
    runtime.store.saveCommandReplay(runtime.worldId, idempotencyKey, requestHash, response.statusCode, response.body);
  } catch {
    fail();
  }
  let saved: { requestHash: string } | null = null;
  try {
    saved = runtime.store.getCommandReplay(runtime.worldId, idempotencyKey);
  } catch {
    fail();
  }
  if (!saved) fail();
  if (saved?.requestHash !== requestHash) return commandKeyConflict();
  return response;
}

function duplicateConversationResponse(runtime: WorldRuntime, input: string, idempotencyKey: string): JsonResponse | null {
  const existing = runtime.store.getConversationTurn(runtime.worldId, idempotencyKey);
  if (!existing) return null;
  if (existing.requestHash !== conversationRequestHash(input)) return error("idempotency_conflict", "duplicate idempotencyKey", 409);
  const conversationTurn = toConversationTurnDTO(existing);
  // Preserve the ORIGINAL turn kind on a recovery replay: a pure conversation,
  // speech or inquiry must not come back as a clarification (P2/revise #5).
  const masterTurn = masterTurnFromTurn(runtime, idempotencyKey, conversationTurn, { kind: masterTurnKindOf(existing.responseKind), deterministicText: conversationTurn.responseText }, false);
  if (isWorldChangingTurn(existing.inputClass, existing)) {
    return json({ ok: false, error: { code: "idempotency_conflict", message: "duplicate idempotencyKey" }, conversationTurn, masterTurn }, 409);
  }
  return json({ ok: true, replayed: true, status: existing.inputClass, conversationTurn, masterTurn });
}

function readClarificationOptions(payload: Record<string, unknown>): ConversationMemoryClarificationOption[] {
  const fallback = [{ optionId: "rephrase", label: "Уточнить намерение" }];
  if (!Array.isArray(payload.options)) return fallback;
  const options: ConversationMemoryClarificationOption[] = [];
  for (const entry of payload.options.slice(0, 6)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.optionId !== "string" || record.optionId.length === 0) continue;
    if (typeof record.label !== "string" || record.label.length === 0) continue;
    const option: {
      optionId: string;
      label: string;
      referentRefs?: readonly string[];
      intentPatch?: { readonly actionText: string };
    } = { optionId: record.optionId.slice(0, 40), label: record.label.slice(0, 80) };
    // Server-side resolution state travels to metadata, never to the wire:
    // withClarificationConversation strips these before serving.
    if (Array.isArray(record.referentRefs) && record.referentRefs.length > 0) {
      const refs = record.referentRefs
        .filter((ref): ref is string => typeof ref === "string" && ref.length > 0)
        .slice(0, 4)
        .map((ref) => ref.slice(0, 40));
      if (refs.length > 0) option.referentRefs = refs;
    }
    const patch = record.intentPatch as Record<string, unknown> | undefined;
    if (patch && typeof patch === "object" && !Array.isArray(patch) && typeof patch.actionText === "string" && patch.actionText.length > 0) {
      option.intentPatch = { actionText: patch.actionText.slice(0, 120) };
    }
    options.push(option);
  }
  return options.length > 0 ? options : fallback;
}

function withClarificationConversation(
  runtime: WorldRuntime,
  input: string,
  idempotencyKey: string,
  response: JsonResponse,
  memory?: {
    readonly relation?: TurnConversationRelation | null | undefined;
    readonly pendingClarificationSeq?: number | null | undefined;
    readonly link?: PendingClarificationLink | null | undefined;
    readonly framed?: FramedClarification | null | undefined;
  },
): JsonResponse {
  const payload = JSON.parse(response.body) as Record<string, unknown>;
  const question = typeof payload.question === "string" ? payload.question : "Уточни намерение.";
  const options = readClarificationOptions(payload);
  const metadata = buildTurnMemoryMetadata({
    clarification: { question, options, ...(memory?.framed ? { framed: memory.framed } : {}) },
    relation: memory?.relation ?? null,
    pendingClarificationSeq: memory?.pendingClarificationSeq ?? null,
    ...(memory?.link ? {
      continuationLink: {
        relation: memory.link.relation,
        clarificationTurnSeq: memory.link.clarificationTurnSeq,
      },
    } : {}),
  });
  const conversationTurn = persistReadSideTurn(runtime, input, idempotencyKey, "clarification", "clarification", question, metadata);
  const events = runtime.bus.query();
  const world = runtime.projection.getSnapshot();
  const knowledge = buildPlayerKnowledgePresentation(events, world, buildBeliefModel(events, world), { startup: true, maxEntries: 3 });
  // Option refs, action patches and framed candidates stay server-side:
  // the wire carries labels only.
  const wireOptions = options.map((option) => ({ optionId: option.optionId, label: option.label }));
  emitCommandOutcome(
    runtime.diagnostics,
    readOnlyCommandDiagnostics({ worldTime: runtime.projection.getSnapshot().time, outcome: "clarification" }),
    { phase: "preflight" },
  );
  return json({ ...payload, question, options: wireOptions, conversationTurn, knowledge, masterTurn: masterTurnFromTurn(runtime, idempotencyKey, conversationTurn, { kind: "contextual_clarification", deterministicText: question }, false) }, response.statusCode);
}

/**
 * Persist a pre-execution action rejection (ADR-0039 §2): the player named a
 * real, understandable target that is simply not available now, so this is an
 * `action_rejection` turn — not a clarification. No Domain Event, no time
 * cost; the read-side turn keeps the transcript and memory honest.
 */
function withActionRejectionConversation(
  runtime: WorldRuntime,
  input: string,
  idempotencyKey: string,
  response: JsonResponse,
): JsonResponse {
  const payload = JSON.parse(response.body) as Record<string, unknown>;
  const text = typeof payload.responseText === "string" && payload.responseText.length > 0
    ? payload.responseText
    : typeof payload.question === "string" && payload.question.length > 0 ? payload.question : "Сейчас это невозможно.";
  const conversationTurn = persistReadSideTurn(runtime, input, idempotencyKey, "action", "action_rejection", text);
  emitCommandOutcome(
    runtime.diagnostics,
    readOnlyCommandDiagnostics({ worldTime: runtime.projection.getSnapshot().time, outcome: "rejected" }),
    { phase: "preflight" },
  );
  return json({
    ...payload,
    responseText: text,
    conversationTurn,
    masterTurn: masterTurnFromTurn(runtime, idempotencyKey, conversationTurn, { kind: "action_rejection", deterministicText: text }, false),
  }, response.statusCode);
}

type WorldSnapshot = ReturnType<WorldRuntime["projection"]["getSnapshot"]>;

function serializeWorldState(world: WorldSnapshot, routerAvailable: boolean) {
  return {
    player: { x: world.player.x, y: world.player.y },
    worldTime: world.time,
    eventNumber: world.eventNumber,
    lastActionTick: world.lastActionTick,
    observations: Object.fromEntries(world.observations),
    consequences: [...world.consequences.values()].map((c) => ({
      id: c.id, type: c.type, severity: c.severity, expiresAt: c.expiresAt,
    })),
    activeSituations: [...world.activeSituations.values()].map((s) => ({
      situationId: s.situationId, type: s.type, startedAt: s.startedAt, duration: s.duration,
    })),
    burnedTrees: world.burnedTrees,
    relations: [...world.relations.values()].map((r) => ({
      from: r.from, to: r.to, kind: r.kind, value: r.value,
    })),
    heatSources: [...world.heatSources.values()].map((hs) => ({
      x: hs.x, y: hs.y, intensity: hs.intensity,
    })),
    heatMap: Object.fromEntries(world.heatMap),
    walls: [...world.walls],
    strategy: [...world.strategy],
    routerAvailable,
  };
}

export function serializeWorldStateFromRuntime(r: WorldRuntime) {
  return serializeWorldState(r.projection.getSnapshot(), r.router !== null && r.router.apiKey.length > 0);
}

function buildGuidance(runtime: WorldRuntime) {
  const events = runtime.bus.query();
  const world = runtime.projection.getSnapshot();
  return buildPlayerGuidance(events, world, buildGuidanceContext(runtime));
}

function buildGuidanceContext(runtime: WorldRuntime): NarrativeAdapterContext | undefined {
  const events = runtime.bus.query();
  const world = runtime.projection.getSnapshot();
  return buildNarrationContext(runtime, selectTurnPresentation(events, world), events, world);
}

function buildNarrationContext(
  runtime: WorldRuntime,
  presentation: ReturnType<typeof selectTurnPresentation>,
  events: readonly DomainEvent[] = runtime.bus.query(),
  world: ReturnType<WorldRuntime["projection"]["getSnapshot"]> = runtime.projection.getSnapshot(),
  openingWindow = false,
  correlationId?: string,
  priority: "interactive" | "batch" = "interactive",
): NarrativeAdapterContext | undefined {
  const startedAt = performance.now();
  try {
    const record = runtime.store.getWorldRecord(runtime.worldId);
    const profile = record?.characterId ? runtime.store.getCharacterProfile(record.characterId) : null;
    const entrypoint = record?.entrypointId ? getRegionEntrypoint(record.entrypointId) : null;
    const context = buildNarrativeAdapterContext(events, world, {
      profile,
      entrypoint,
      presentation,
      openingWindow,
      ...(record?.characterName !== undefined ? { characterName: record.characterName } : {}),
    });
    return context ?? undefined;
  } catch {
    // Context is an optional read-side decoration; it must never turn a
    // durable command commit into a failed player request.
    try {
      runtime.diagnostics({
        kind: "context",
        category: "context_error",
        outcome: "context_error",
        provider: "adapter",
        durationMs: Math.round(performance.now() - startedAt),
        attempt: 0,
        timeout: 0,
        retryOutcome: "none",
        turn: world.time,
        worldTime: world.time,
        priority,
        detail: "build_failed",
        worldId: runtime.worldId,
        recordedAt: new Date().toISOString(),
        ...(correlationId ? { correlationId } : {}),
      });
    } catch { /* diagnostics are best-effort */ }
    return undefined;
  }
}

/**
 * Observer-safe game director from one explicit log state (plan_9 §§9-11).
 * Best-effort read-side composition: the bounded scene and the bounded
 * conversation memory become one director. Any failure yields undefined —
 * callers keep their exact legacy behavior instead of failing the turn.
 * Never throws.
 */
function buildGameDirectorFromState(
  runtime: Pick<WorldRuntime, "store" | "worldId">,
  events: readonly DomainEvent[],
  world: ReadonlyWorld,
  input: { narrativeContext?: NarrativeAdapterContext | null | undefined; lastOutcome?: string | null | undefined } = {},
): GameDirectorContext | undefined {
  try {
    const sceneSnapshot = buildMasterTurnSceneContext(events, world);
    const scene = sceneSnapshot.context;
    const turns = runtime.store.listRecentConversationTurns(runtime.worldId, { limit: 30 });
    const narrations = runtime.store.getTurnNarrations(runtime.worldId);
    const record = runtime.store.getWorldRecord(runtime.worldId);
    const profile = record?.characterId ? runtime.store.getCharacterProfile(record.characterId) : null;
    let conversation;
    try {
      conversation = buildMasterConversationContext(turns, runtime.worldId, {
        narrations,
        scene,
        personalHook: profile?.promise ?? null,
      });
    } catch {
      conversation = EMPTY_MASTER_CONVERSATION;
    }
    return buildGameDirectorContext(events, world, {
      scene,
      ...(input.narrativeContext ? { narrativeContext: input.narrativeContext } : {}),
      conversation: {
        lastTurns: conversation.lastTurns.map((turn) => ({ speaker: turn.speaker, text: turn.text })),
        ...(conversation.activePlayerGoal ? { activePlayerGoal: { summary: conversation.activePlayerGoal.summary } } : { activePlayerGoal: null }),
        ...(conversation.currentDramaticThread
          ? { currentDramaticThread: { source: conversation.currentDramaticThread.source, title: conversation.currentDramaticThread.title } }
          : { currentDramaticThread: null }),
        knownFacts: conversation.knownFacts.map((entry) => entry.text),
        knownUncertainties: conversation.knownUncertainties.map((entry) => entry.text),
        ...(conversation.pendingClarification
          ? {
            pendingClarification: {
              question: conversation.pendingClarification.question,
              options: conversation.pendingClarification.options.map((option) => ({ ...option })),
            },
          }
          : { pendingClarification: null }),
      },
      lastOutcome: input.lastOutcome ?? null,
    });
  } catch {
    return undefined;
  }
}

/**
 * Observer-safe game director for one narration job (plan_9 §§9,11,12).
 * Never throws: narration keeps its exact legacy prompt when the
 * read-side composition fails.
 */
function buildGameDirectorForNarration(
  runtime: WorldRuntime,
  presentation: ReturnType<typeof selectTurnPresentation>,
  narrativeContext: NarrativeAdapterContext | undefined,
): GameDirectorContext | undefined {
  return buildGameDirectorFromState(runtime, runtime.bus.query(), runtime.projection.getSnapshot(), {
    ...(narrativeContext ? { narrativeContext } : {}),
    lastOutcome: presentation.primary?.text ?? presentation.response?.text ?? null,
  });
}

function historicalWorldAt(events: readonly DomainEvent[], lastEventId: string): { events: readonly DomainEvent[]; world: ReturnType<WorldRuntime["projection"]["getSnapshot"]> } {
  const end = events.findIndex((event) => event.eventId === lastEventId);
  if (end < 0) throw new Error("Narration turn is absent from its captured Event Log");
  const prefix = events.slice(0, end + 1);
  const projector = new WorldProjector();
  for (const event of prefix) projector.apply(event);
  return { events: prefix, world: projector.getSnapshot() };
}

function checkPoisoned(runtime: WorldRuntime): boolean {
  return (runtime.engine as any).isPoisoned?.() ?? false;
}

/**
 * Observer Thread Journal at the current world revision, plus the delta
 * against the checkpoint memory. Synchronous over one snapshot, so the
 * journal revision always equals the concurrent state revision. Only a
 * checkpoint that resolves valid provides thread memory; the resolved state
 * is passed down so the journal never trusts an unverifiable memory.
 */
function buildObserverThreadsForRuntime(runtime: WorldRuntime): { journal: ObserverThreadJournalDTO; delta: ObserverThreadDelta } {
  const events = runtime.bus.query();
  const world = runtime.projection.getSnapshot();
  const checkpoint = runtime.store.getObserverCheckpoint(runtime.worldId, "player");
  const beliefModel = serializeBeliefModel(buildBeliefModel(events, world, "player"));
  const checkpointState = resolveCheckpointState(events, checkpoint).state;
  const journal = buildObserverThreadJournal({
    events,
    beliefModel,
    checkpoint,
    checkpointState,
    revision: { worldTime: world.time, eventNumber: world.eventNumber },
  });
  const delta = buildObserverThreadDelta({ events, journal, checkpoint, checkpointState });
  return { journal, delta };
}

function parseStrictInt(raw: string | null, def: number, min: number, max: number): { value: number; ok: true } | { ok: false } {
  if (raw === null) return { value: def, ok: true };
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || String(n) !== raw) return { ok: false };
  if (n < min || n > max) return { ok: false };
  return { value: n, ok: true };
}

// --- State ---

export function handleWorldState(runtime: WorldRuntime): JsonResponse {
  const state = toPlayerFacingState(serializeWorldStateFromRuntime(runtime));
  const events = runtime.bus.query();
  const world = runtime.projection.getSnapshot();
  const knowledge = buildPlayerKnowledgePresentation(events, world, buildBeliefModel(events, world), { startup: world.time === 0, maxEntries: world.time === 0 ? STARTUP_KNOWLEDGE_MAX_ENTRIES : 100 });
  return json({ ok: true, state, knowledge });
}

// --- Command ---

/**
 * Best-effort read-side narration (ADR-0024 "МАСТЕР" voice). Runs detached from
 * the world command queue so the LLM call can never delay the command response
 * (browser-side timeout is 15s, LLM can take tens of seconds). The narration
 * only persists prose keyed by worldTime; the deterministic primary text is
 * never withheld when narration loses the race.
 *
 * Fallback narrations (usedFallback) are deliberately NOT persisted: they are
 * just the deterministic template repeated, `attachTurnNarrations` never
 * surfaces them, and a persisted fallback row would block a later successful
 * generation for the same turn. A transient `chat_error` therefore never
 * permanently deprives a turn of its literary narration.
 */
type ClosedTurnNarration = {
  readonly allowed: AllowedNarrativeFacts;
  /** Uncertainty/clarification is a server-owned part of the answer, not expendable prose. */
  readonly verbatim: readonly string[];
};

type NarrationTurn = {
  input: string;
  pres: ReturnType<typeof selectTurnPresentation>;
  correlationId?: string | undefined;
  narrativeContext?: NarrativeAdapterContext | undefined;
  closedAnswer?: ClosedTurnNarration | undefined;
};

/**
 * Whether a narration result earns a persisted row and the `ready` state.
 * `usedFallback` narrations and empty successful responses are both terminal
 * failures: nothing is persisted, so the journal must recompose the turn as
 * `unavailable` and the browser polling must keep its terminal state — not a
 * `not_requested` that looks like the prose was never asked for.
 */
export function shouldPersistNarration(narration: { usedFallback: boolean; text: string }): boolean {
  return !narration.usedFallback && narration.text.trim().length > 0;
}

function scheduleNarration(runtime: WorldRuntime, turn: NarrationTurn): void {
  const { input, pres, correlationId, narrativeContext, closedAnswer } = turn;
  const router = runtime.router;
  if (!router || input.trim().length === 0) return;
  const worldId = runtime.worldId;
  const worldTime = pres.worldTime;
  runtime.narration.schedule({
    priority: "interactive",
    worldTime,
    run: async () => {
      // 1. LLM call (with retry — diagnostics flow through the sink if provided)
      const options = {
        diagnostics: runtime.diagnostics,
        priority: "interactive" as const,
        timeoutMs: router.timeoutSeconds * 1000,
        worldId,
        ...(correlationId ? { correlationId } : {}),
      };
      const gameDirector = !closedAnswer ? buildGameDirectorForNarration(runtime, pres, narrativeContext) : null;
      const narration = closedAnswer
        ? await narrateAllowedAnswerLLM(closedAnswer.allowed, worldTime, router, {
          ...options, exactFacts: true, maxRetries: 0,
        })
        : await narrateTurnLLM(input, pres, router, {
          ...options,
          ...(narrativeContext ? { narrativeContext } : {}),
          ...(gameDirector ? { gameDirector } : {}),
        });
      // 2. Classify LLM result
      const narrativeText = narration.text.replace(/\s+/gu, " ");
      if (!shouldPersistNarration(narration) || closedAnswer?.verbatim.some((line) => !narrativeText.includes(line))) {
        runtime.narration.markUnavailable(worldTime, correlationId);
        return;
      }
      // 3. Persist (separate try/catch for persistence diagnostics)
      try {
        runtime.store.saveTurnNarration(worldId, worldTime, narration, correlationId);
      } catch {
        try { runtime.diagnostics({
            kind: "scheduler",
            category: "persistence_error",
            outcome: "persistence_error",
            provider: "scheduler",
            durationMs: 0,
            attempt: 0,
            timeout: 0,
            retryOutcome: "none",
            turn: worldTime,
            worldTime,
            priority: "interactive",
            detail: "save_failed",
            worldId,
            recordedAt: new Date().toISOString(),
            ...(correlationId ? { correlationId } : {}),
        }); } catch { /* diagnostics are best-effort */ }
        runtime.narration.markUnavailable(worldTime, correlationId);
        return;
      }
      runtime.narration.markReady(worldTime, correlationId);
    },
    ...(correlationId ? { correlationId } : {}),
    onDrop: () => runtime.narration.markUnavailable(worldTime, correlationId),
  });
}

/**
 * Read-side narration for question answers is disabled until a relevance
 * proof ties every narrated fact to the player's actual question.
 */
function scheduleAnswerNarration(
  runtime: WorldRuntime,
  input: string,
  answerText: string,
  kind: AnswerNarrationKind,
  correlationId: string,
  allowed?: AllowedNarrativeFacts,
  preserveShownAnswer = false,
): boolean {
  // Structural fact coverage does not prove relevance to the player's question.
  if (preserveShownAnswer || kind === "inquiry_answer" || kind === "meta_answer") return false;
  const router = runtime.router;
  if (!router || input.trim().length === 0 || answerText.trim().length === 0) return false;
  const worldId = runtime.worldId;
  const worldTime = runtime.projection.getSnapshot().time;
  runtime.narration.schedule({
    priority: "interactive",
    worldTime,
    correlationId,
    run: async () => {
      const narration = allowed
        ? await narrateAllowedAnswerLLM(allowed, worldTime, router, {
          diagnostics: runtime.diagnostics,
          priority: "interactive",
          timeoutMs: router.timeoutSeconds * 1000,
          worldId,
          correlationId,
        })
        : await narrateAnswerLLM(input, answerText, kind, worldTime, router, {
          diagnostics: runtime.diagnostics,
          priority: "interactive",
          timeoutMs: router.timeoutSeconds * 1000,
          worldId,
          correlationId,
        });
      if (!shouldPersistNarration(narration)) { runtime.narration.markUnavailable(worldTime, correlationId); return; }
      try {
        runtime.store.saveTurnNarration(worldId, worldTime, narration, correlationId);
      } catch {
        runtime.narration.markUnavailable(worldTime, correlationId);
        return;
      }
      runtime.narration.markReady(worldTime, correlationId);
    },
    onDrop: () => runtime.narration.markUnavailable(worldTime, correlationId),
  });
  return true;
}

/**
 * Builds the closed `AllowedNarrativeFacts` for a read-side inquiry answer
 * (ADR-0037). The master then composes over this set only; the raw
 * NarrativeAdapterContext never reaches the prompt. Returns undefined when the
 * adapter context cannot be built, so the caller falls back to the exact-answer
 * narration.
 */
function buildInquiryAllowedFacts(params: {
  readonly input: string;
  readonly events: readonly DomainEvent[];
  readonly world: ReadonlyWorld;
  readonly record: ReturnType<WorldRuntime["store"]["getWorldRecord"]> | null;
  readonly profile: { readonly background_id?: string | null } | null;
  readonly scene: ReturnType<typeof buildMasterTurnSceneContext>["context"];
  readonly answer: string;
  readonly answerPlan?: AnswerPlan | null;
}): AllowedNarrativeFacts | undefined {
  try {
    const adapter = buildNarrativeAdapterContext(params.events, params.world, {
      profile: params.profile,
      characterName: params.record?.characterName ?? null,
      entrypoint: params.record?.entrypointId ? getRegionEntrypoint(params.record.entrypointId) : null,
      presentation: null,
      openingWindow: false,
    });
    const portraitFacts = params.scene.knownPeople.flatMap((person) =>
      person.portrait
        ? [
          ...person.portrait.visibleAppearance.map((text) => ({ content: text, provenance: "observation" as const, assertion: "observed" as const })),
          ...person.portrait.distinguishingFeatures.map((text) => ({ content: text, provenance: "observation" as const, assertion: "observed" as const })),
          ...(person.portrait.publicRole ? [{ content: person.portrait.publicRole, provenance: "observation" as const, assertion: "observed" as const }] : []),
        ]
        : []);
    // T4 mandatory split: with an answer plan the mandatory lines are the
    // world results plus every covered part's facts, and the deterministic
    // answer stays only as the fallback formulation (a paragraph chosen by
    // an old inquiry is no longer a mandatory fact). Without a plan the
    // legacy contract stands: the answer itself is mandatory.
    return buildAnswerPlanAllowedFacts({
      question: params.input,
      context: adapter,
      answer: params.answer,
      ...(params.answerPlan ? { answerPlan: params.answerPlan } : {}),
      portraitFacts,
    });
  } catch {
    return undefined;
  }
}

function toPlayerFacingQuestionReadingResults(results: QuestionReadingRound["results"]) {
  let nextFactNumber = 0;
  return results.map((result) => ({
    ...result,
    facts: result.facts.map((fact) => ({
      ...fact,
      // Internal source/subject keys are not part of the player DTO.
      factId: "fact-" + (++nextFactNumber),
    })),
  }));
}

/**
 * Remove transient scene handles from inquiry data before it crosses the
 * normal player HTTP boundary. The original DTO remains available to the
 * server-side conversation-memory builder.
 */
function toPlayerFacingInquiryAnswer(answer: InquiryAnswerDTO) {
  return {
    queryId: answer.queryId,
    answer: answer.answer,
    revision: answer.revision,
    ...(answer.shownLists ? {
      shownLists: answer.shownLists.map(({ listRef, members }) => ({ listRef, members })),
    } : {}),
  };
}

/**
 * T5 capture of the SHOWN answer (semantic-question-plan): confirmed
 * subjects of the covered question parts, resolved to their SCENE labels,
 * plus the ordered lists the inquiry builders actually showed and the
 * groups the answer spoke about whole. Structured sources only — never a
 * re-parse of prose. An unresolvable label is skipped, never guessed, and
 * durable identities remain server-only; transient observerRefs are not persisted.
 * Place and self are skipped: the current location is always re-derived and
 * the player is never a mention.
 */
function collectShownAnswerMemory(params: {
  readonly questionReadings: QuestionReadingRound | null;
  readonly inquiries: readonly Pick<InquiryAnswerDTO, "shownLists">[];
  readonly references: ReturnType<typeof buildMasterTurnSceneContext>["references"];
  readonly scene: MasterTurnSceneContext;
}): {
  readonly shownSubjects: readonly TurnMemoryFocus[];
  readonly shownLists: readonly ConversationMemoryShownList[];
  readonly shownGroups: readonly ConversationMemoryShownGroup[];
} {
  const { questionReadings, inquiries, scene, references } = params;
  const identityFor = (ref: string | null) => {
    const entry = ref ? references.get(ref) : undefined;
    return entry ? { kind: entry.kind, internalId: entry.internalId } : null;
  };
  const labelByRef = (ref: string | null | undefined): string | null => {
    if (!ref) return null;
    const object = scene.visibleObjects.find((entry) => entry.observerRef === ref);
    if (object) return object.label;
    const route = scene.knownRoutes.find((entry) => entry.observerRef === ref);
    if (route) return route.label;
    const topic = scene.knownTopics.find((entry) => entry.observerRef === ref);
    if (topic) return topic.text;
    const person = scene.knownPeople.find((entry) => entry.observerRef === ref);
    return person ? person.label : null;
  };
  const shownSubjects: TurnMemoryFocus[] = [];
  const shownGroups: ConversationMemoryShownGroup[] = [];
  if (questionReadings) {
    const covered = new Set(questionReadings.coveredParts);
    const coveredParts = questionReadings.questionPlan.parts.filter((part) => covered.has(part.id));
    for (const binding of questionReadings.questionPlan.subjects) {
      if (!coveredParts.some((part) => part.subjectRefs.includes(binding.subject.id))) continue;
      if (binding.subject.kind === "group") {
        const members = (binding.resolvedMembers ?? []).map((ref) => labelByRef(ref));
        // Only a fully re-checkable group is remembered: partial member links
        // would claim a group the answer did not actually show whole.
        if (members.length > 0 && members.every((member) => member !== null)) {
          shownGroups.push({ label: binding.subject.surface, members: members as readonly string[], memberIdentities: (binding.resolvedMembers ?? []).map(identityFor) });
        }
        continue;
      }
      if (binding.subject.kind === "self" || binding.subject.kind === "place") continue;
      const label = labelByRef(binding.resolvedRef)
        ?? (binding.resolution === "resolved" ? binding.subject.surface : null);
      if (!label) continue;
      const identity = identityFor(binding.resolvedRef);
      shownSubjects.push({ observerRef: binding.resolvedRef, surface: label, kind: "topic", ...(identity ? { identity } : {}) });
    }
  }
  const shownLists = inquiries.flatMap((entry) => entry.shownLists ?? []).map((list) => ({
    listRef: list.listRef, members: list.members,
    ...(list.observerRefs ? { memberIdentities: list.observerRefs.map(identityFor) } : {}),
  }));
  for (const list of shownLists) {
    if (list.listRef === "scene_people" && list.members.length > 1) {
      shownGroups.push({ label: "эти люди", members: list.members, ...(list.memberIdentities ? { memberIdentities: list.memberIdentities } : {}) });
    }
  }
  return { shownSubjects, shownLists, shownGroups };
}

/**
 * Question answers stay exact until free narration has a relevance proof.
 * Ignore legacy narration rows and never advertise a pending rephrase.
 */
function readSideNarration(
  turn: { readonly responseKind: ConversationResponseKind },
): { readonly state: "not_requested" } | null {
  if (turn.responseKind !== "inquiry_answer" && turn.responseKind !== "meta_answer") return null;
  return { state: "not_requested" };
}

/**
 * Best-effort read-side narration for the multiple turns produced by
 * `advance N`. Each tick is its own chronicle turn with its own worldTime, so
 * a single presentation cannot cover them. Each target turn is scheduled as
 * its own detached `batch` job: a single job looping over every tick would run
 * the whole `advance N` inside one slot, exhausting the scheduler queue guard
 * and holding provider limits / serialized LLM time for tens of minutes while
 * later ordinary commands starve. Priority separation keeps the batch behind
 * interactive narrations, and the batch queue's own small cap evicts the
 * oldest pending batch turns via `onDrop` (turned `unavailable`) so a burst
 * can never monopolize the runner. Jobs derive the per-turn presentation from
 * the journal at execution time (the world already committed before any job
 * starts) and persist one narration per target worldTime. Runs detached,
 * bounded and failure-swallowing like {@link scheduleNarration}.
 */
function scheduleNarrationForTicks(runtime: WorldRuntime, input: string, tickEvents: readonly DomainEvent[]): void {
  const router = runtime.router;
  if (!router || input.trim().length === 0 || tickEvents.length === 0) return;
  const worldId = runtime.worldId;
  // The world command queue has already committed these ticks before this
  // helper runs, so the journal presentation per target worldTime is stable:
  // capture it once instead of replaying the log inside every job.
  const allEvents = runtime.bus.query();
  const journal = buildTurnJournal(allEvents);
  const requested = new Set(tickEvents.map((event) => narrationKey(event.timestamp, event.correlationId)));
  const targets = journal.turns
    .filter((turn) => requested.has(narrationKey(turn.worldTime, turn.correlationId)))
    .map((turn) => {
      const { worldTime, presentation, correlationId } = turn;
      const historical = historicalWorldAt(allEvents, turn.sourceEventIds[turn.sourceEventIds.length - 1]!);
      return {
        worldTime,
        presentation,
        narrativeContext: buildNarrationContext(runtime, presentation, historical.events, historical.world, false, correlationId, "batch"),
        ...(correlationId ? { correlationId } : {}),
      };
    });
  for (const target of targets) {
    const { worldTime, presentation, correlationId, narrativeContext } = target;
    if (!presentation) continue;
    runtime.narration.schedule({
      priority: "batch",
      worldTime,
      run: async () => {
        // 1. LLM call (with retry — diagnostics flow through the sink if provided)
        const gameDirector = buildGameDirectorForNarration(runtime, presentation, narrativeContext);
        const narration = await narrateTurnLLM(input, presentation, router, {
          diagnostics: runtime.diagnostics,
          priority: "batch",
          timeoutMs: router.timeoutSeconds * 1000,
          worldId,
          ...(correlationId ? { correlationId } : {}),
          ...(narrativeContext ? { narrativeContext } : {}),
          ...(gameDirector ? { gameDirector } : {}),
        });
        // 2. Classify LLM result
        if (!shouldPersistNarration(narration)) { runtime.narration.markUnavailable(worldTime, correlationId); return; }
        // 3. Persist (separate try/catch for persistence diagnostics)
        try {
          runtime.store.saveTurnNarration(worldId, worldTime, narration, correlationId);
        } catch {
          try { runtime.diagnostics({
            kind: "scheduler",
            category: "persistence_error",
            outcome: "persistence_error",
            provider: "scheduler",
            durationMs: 0,
            attempt: 0,
            timeout: 0,
            retryOutcome: "none",
            turn: worldTime,
            worldTime,
            priority: "batch",
            detail: "save_failed",
            worldId,
            recordedAt: new Date().toISOString(),
            ...(correlationId ? { correlationId } : {}),
          }); } catch { /* diagnostics are best-effort */ }
          runtime.narration.markUnavailable(worldTime, correlationId);
          return;
        }
        runtime.narration.markReady(worldTime, correlationId);
      },
      ...(correlationId ? { correlationId } : {}),
      onDrop: () => runtime.narration.markUnavailable(worldTime, correlationId),
    });
  }
}

/**
 * One input, one MasterTurn (plan_9 §6): builds the unified envelope from
 * the persisted conversation turn when one exists, else from explicit
 * caller values (turn-less advance/offline resolutions). Narration status
 * is exact at response time: pending only when this response scheduled a
 * narration job, not_requested otherwise (later states arrive via journal).
 */
function masterTurnFromTurn(
  runtime: WorldRuntime,
  idempotencyKey: string,
  turn: {
    readonly responseKind: ConversationResponseKind;
    readonly responseText: string;
    readonly worldTimeBefore: number;
    readonly worldTimeAfter: number;
  } | null,
  fallback: {
    readonly kind: MasterTurnDTO["kind"];
    readonly deterministicText: string;
    readonly worldTimeBefore?: number | undefined;
    readonly worldTimeAfter?: number | undefined;
  },
  narrationPending: boolean,
): MasterTurnDTO {
  if (turn) {
    return buildMasterTurn({
      worldId: runtime.worldId,
      idempotencyKey,
      kind: masterTurnKindOf(turn.responseKind),
      worldTimeBefore: turn.worldTimeBefore,
      worldTimeAfter: turn.worldTimeAfter,
      deterministicText: turn.responseText,
      narrationPending,
    });
  }
  const time = runtime.projection.getSnapshot().time;
  return buildMasterTurn({
    worldId: runtime.worldId,
    idempotencyKey,
    kind: fallback.kind,
    worldTimeBefore: fallback.worldTimeBefore ?? time,
    worldTimeAfter: fallback.worldTimeAfter ?? time,
    deterministicText: fallback.deterministicText,
    narrationPending,
  });
}

/**
 * Shared response for one online player tick: explicit `wait` and journey
 * continuation phrases (plan_9 §4) both advance time — and an active journey
 * with it — through exactly one TickPassed, then render the same read-side
 * envelope (state, presentation, guidance, shell delta, threads, transcript
 * turn) and schedule narration identically.
 */
async function respondToOnlineTick(
  runtime: WorldRuntime,
  input: string,
  idempotencyKey: string,
  setNarration: (turn: NarrationTurn | null) => void,
): Promise<JsonResponse> {
  const r = await runTicksForRuntime(runtime, 1, idempotencyKey, { playerOffline: false }, conversationRequestHash(input), { playerText: input });
  if ("type" in r && (r as any).type === "IdempotencyReject")
    return error("idempotency_conflict", "duplicate idempotencyKey", 409);
  const tickResult = r as { tickEvents: DomainEvent[] };
  const pres = selectTurnPresentation(tickResult.tickEvents, runtime.projection.getSnapshot());
  const guidance = buildGuidance(runtime);
  const shellDelta = buildShellDelta(runtime.bus.query(), runtime.projection.getSnapshot(), buildGuidanceContext(runtime));
  const { journal: observerThreads, delta: observerThreadDelta } = buildObserverThreadsForRuntime(runtime);
  const correlationId = tickResult.tickEvents[0]?.correlationId;
  const narrativeContext = buildNarrationContext(runtime, pres, runtime.bus.query(), runtime.projection.getSnapshot(), false, correlationId);
  setNarration({ input, pres, narrativeContext, ...(correlationId ? { correlationId } : {}) });
  const conversationTurn = runtime.store.getConversationTurn(runtime.worldId, idempotencyKey);
  const playerPresentation = toPlayerFacingPresentation(pres);
  const masterTurn = masterTurnFromTurn(runtime, idempotencyKey,
    conversationTurn ? toConversationTurnDTO(conversationTurn) : null,
    { kind: "action_outcome", deterministicText: playerPresentation.primary?.text ?? "" },
    runtime.router !== null);
  return json({ ok: true, state: toPlayerFacingState(serializeWorldStateFromRuntime(runtime)), presentation: playerPresentation, guidance, shellDelta: serializeShellDelta(shellDelta), observerThreads, observerThreadDelta, masterTurn, ...(conversationTurn ? { conversationTurn: toConversationTurnDTO(conversationTurn) } : {}) });
}

export async function handleWorldCommand(runtime: WorldRuntime, body: unknown): Promise<JsonResponse> {
  if (checkPoisoned(runtime)) return error("internal_error", "server is in fatal state", 503);
  if (!body || typeof body !== "object") return error("invalid_request", "body must be object");
  const { input, idempotencyKey } = body as Record<string, unknown>;
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 1 || idempotencyKey.length > 128)
    return error("missing_idempotency_key", "idempotencyKey required (1-128 chars)", 400);
  if (typeof input !== "string" || input.length === 0)
    return error("invalid_request", "input required", 400);

  const requestHash = conversationRequestHash(input);
  const legacyWait = /^wait:(?:[1-9][0-9]?|100)$/u.test(input)
    ? { hash: requestHash, acceptingWait: false }
    : undefined;
  const replayed = checkCommandReplay(runtime, idempotencyKey, requestHash, legacyWait);
  if (replayed) return replayed;

  // Director single-flight alone ends when inference settles. A second HTTP
  // request can still have an old snapshot BEFORE the first turn commits.
  // The live request flight covers that gap through envelope publication.
  if (gmDirectorLiveEnabled()) {
    const existing = runtime.gmLiveRequests.get(idempotencyKey);
    if (existing) {
      if (existing.requestHash !== requestHash) return error("idempotency_conflict", "duplicate idempotencyKey", 409);
      const response = await existing.response;
      return checkCommandReplay(runtime, idempotencyKey, requestHash) ?? response;
    }
    const response = executeAndRecordCommand(runtime, input, idempotencyKey, requestHash);
    runtime.gmLiveRequests.set(idempotencyKey, { requestHash, response });
    try { return await response; }
    finally { runtime.gmLiveRequests.delete(idempotencyKey); }
  }
  return executeAndRecordCommand(runtime, input, idempotencyKey, requestHash);
}

/** The existing execution + recoverable replay publication, shared by both routes. */
async function executeAndRecordCommand(runtime: WorldRuntime, input: string, idempotencyKey: string, requestHash: string): Promise<JsonResponse> {
  const response = await handleWorldCommandInner(runtime, input, idempotencyKey, requestHash);
  try {
    return recordCommandReplay(runtime, idempotencyKey, requestHash, response);
  } catch (err) {
    if (err instanceof ReplayEnvelopeError) return error("internal_error", "replay finalize error", 500);
    throw err;
  }
}

async function handleWorldCommandInner(runtime: WorldRuntime, input: string, idempotencyKey: string, requestHash: string): Promise<JsonResponse> {
  // Re-checked INSIDE the per-world queue so a concurrent request with the
  // same idempotency key observes the first commit and replays it, instead of
  // racing past the check (review: concurrent idempotency).
  const replay = await runtime.queue.enqueue(async () => duplicateConversationResponse(runtime, input, idempotencyKey));
  if (replay) return replay;

  // Interpretation can yield outside the queue, while /wait can claim the
  // same key without creating a ConversationTurn. Re-check both persisted
  // identities under the queue immediately before *any* result is written.
  const accept = (operation: () => Promise<JsonResponse>) => runtime.queue.enqueue(async () =>
    duplicateConversationResponse(runtime, input, idempotencyKey)
    ?? checkCommandReplay(runtime, idempotencyKey, requestHash)
    ?? operation());

  let narrationTurn: NarrationTurn | null = null;
  let advanceNarrationTicks: DomainEvent[] | null = null;
  let resolvedIntent: ExecutableIntent | undefined;
  let masterPlan: ValidatedMasterTurnPlan | undefined;
  let masterScene: MasterTurnSceneSnapshot | undefined;
  let masterQuestionRound: QuestionRoundSpec | null = null;
  let pendingClarificationSeq: number | null = null;
  let pendingLink: PendingClarificationLink | null = null;
  let journeyContinue = false;

  if (input !== "wait" && !input.startsWith("advance ")) {
    // Short consistent snapshot inside the queue; the LLM call below runs
    // outside the queue so the world never blocks on the network.
    const snapshot = await runtime.queue.enqueue(async () => {
      const events = runtime.bus.query();
      const world = runtime.projection.getSnapshot();
      const turns = runtime.store.listRecentConversationTurns(runtime.worldId, { limit: 30 });
      const scene = buildMasterTurnSceneContext(events, world);
      const narrations = runtime.store.getTurnNarrations(runtime.worldId);
      const record = runtime.store.getWorldRecord(runtime.worldId);
      const profile = record?.characterId ? runtime.store.getCharacterProfile(record.characterId) : null;
      let conversation;
      try {
        conversation = buildMasterConversationContext(turns, runtime.worldId, {
          narrations,
          scene: scene.context,
          personalHook: profile?.promise ?? null,
        });
      } catch {
        // The world never changes on a context failure: diagnose and fall
        // back to an empty conversation. Simple commands still take the
        // deterministic path; contextual input becomes a natural
        // clarification downstream. Never a stack trace to the player.
        emitMasterTurnDiagnostic(runtime.diagnostics, {
          category: "conversation_context",
          outcome: "failed",
          phase: "snapshot",
          correlationId: `intent-${idempotencyKey}`,
          worldTime: world.time,
        });
        conversation = EMPTY_MASTER_CONVERSATION;
      }
      // The historical opening foregrounds one local contact. Only carry
      // that cue throughout the first visit, and only while the exact
      // observer-visible person is still here. It is not an introduction
      // event or permission to infer a new identity.
      const entrypoint = record?.entrypointId ? getCompiledRegionEntrypoint(record.entrypointId) : null;
      const locations = events.filter((event) => event.type === "PlayerLocationChanged");
      const openingIdentity = entrypoint && locations.length === 1 && world.currentLocationId === entrypoint.locationId
        && (locations[0]?.payload as { locationId?: string } | undefined)?.locationId === entrypoint.locationId
        ? entrypoint.localContactRef
        : null;
      const openingContactRef = openingIdentity ? scene.context.knownPeople.find((person) => {
        const reference = scene.references.get(person.observerRef);
        return person.known && reference?.kind === "person" && reference.internalId === openingIdentity;
      })?.observerRef : undefined;
      return { events, world, scene, conversation, openingContactRef };
    });

    // Shadow mode (Conversation Director S0): the director interprets the same
    // replica IN PARALLEL and never executes. Fire-and-forget with a short
    // timeout so the player is never delayed; the legacy path below remains the
    // only path that may change the world (G1).
    if (gmDirectorShadowEnabled() && !gmDirectorLiveEnabled() && runtime.router) {
      const shadowSnapshot = snapshot;
          // Opaque correlation: the player's replica and the idempotency key
          // must never enter the diagnostic stream (revise P1). Scoped by
          // WORLD and by the request hash: idempotency is
          // (world_id, idempotency_key) in storage, so a key reused in another
          // world — or with a different replica — must never share a
          // single-flight slot.
          const shadowCorrelation = `intent-${conversationRequestHash(`${runtime.worldId}|${idempotencyKey}|${input}`)}`;
      void (async () => {
        try {
          const knowledge = buildPlayerKnowledgePresentation(
            shadowSnapshot.events,
            shadowSnapshot.world,
            buildBeliefModel(shadowSnapshot.events, shadowSnapshot.world),
            { startup: false, maxEntries: 8 },
          );
          const bundle = buildGmContext({
            scene: shadowSnapshot.scene.context,
            conversation: shadowSnapshot.conversation,
            sceneReferences: shadowSnapshot.scene.references,
            npcDossiers: shadowSnapshot.world.npcDossiers,
            sceneEngagement: sceneEngagementView(shadowSnapshot.world),
            knowledgeTexts: knowledge.entries.map((entry) => entry.text),
          });
          const director = await interpretGmDecision({
            input,
            context: bundle.context,
            handleKeys: [...bundle.handleToObserverRef.keys()],
            router: runtime.router!,
            turnKey: shadowCorrelation,
            timeoutMs: gmDirectorLiveTimeoutMs(),
            // Owned by this world's runtime (per-world lifecycle, no global).
            flight: runtime.gmDirectorFlight,
          });
          // Single-flight: a follower shares the leader's result — one
          // provider call, one decision diagnostic. The follower still emits
          // a DISTINCT `shared` row: its existence proves the second request
          // REACHED this shadow path (it did not replay earlier) and joined
          // the in-flight call, which is what makes single-flight observable
          // in tests and in live receipts.
          if (director.shared === true) {
            emitMasterTurnDiagnostic(runtime.diagnostics, {
              category: "gm_director",
              outcome: "shared",
              phase: "shadow",
              correlationId: shadowCorrelation,
              worldTime: shadowSnapshot.world.time,
              providerLatencyMs: 0,
              totalLatencyMs: director.trace.totalLatencyMs,
            });
          } else emitMasterTurnDiagnostic(runtime.diagnostics, {
            category: "gm_director",
            outcome: director.status,
            phase: "shadow",
            correlationId: shadowCorrelation,
            worldTime: shadowSnapshot.world.time,
            ...(director.trace.decisionKind ? { decisionKind: director.trace.decisionKind } : {}),
            ...(director.trace.addresseeKind ? { addresseeKind: director.trace.addresseeKind } : {}),
            providerLatencyMs: director.trace.providerLatencyMs,
            totalLatencyMs: director.trace.totalLatencyMs,
            ...(director.trace.replyShape ? { replyShape: director.trace.replyShape } : {}),
            ...(director.trace.provider ? { provider: director.trace.provider } : {}),
            ...(director.trace.model ? { model: director.trace.model } : {}),
            ...(director.trace.providerFailure ? {
              providerPhase: director.trace.providerFailure.phase,
              ...(director.trace.providerFailure.httpStatus !== undefined ? { httpStatus: director.trace.providerFailure.httpStatus } : {}),
              ...(director.trace.providerFailure.gatewayHttpStatus !== undefined ? { gatewayHttpStatus: director.trace.providerFailure.gatewayHttpStatus } : {}),
              ...(director.trace.providerFailure.providerCode ? { providerCode: director.trace.providerFailure.providerCode } : {}),
              ...(director.trace.providerFailure.providerTraceId ? { providerTraceId: director.trace.providerFailure.providerTraceId } : {}),
              ...(director.trace.providerFailure.retryAfterHeaderRaw !== undefined ? { retryAfterHeaderRaw: director.trace.providerFailure.retryAfterHeaderRaw } : {}),
              ...(director.trace.providerFailure.retryAfterMsParsed !== undefined ? { retryAfterMsParsed: director.trace.providerFailure.retryAfterMsParsed } : {}),
              ...(director.trace.providerFailure.retryAfterMsApplied !== undefined ? { retryAfterMsApplied: director.trace.providerFailure.retryAfterMsApplied } : {}),
              providerRetryable: director.trace.providerFailure.retryable,
            } : {}),
            schemaValid: director.trace.schemaValid,
            rawSchemaValid: director.trace.rawSchemaValid,
            decisionAccepted: director.trace.decisionAccepted,
            ...(director.trace.validationErrors.length > 0 ? { validationErrors: director.trace.validationErrors.slice(0, 6).join(" | ") } : {}),
            ...(director.trace.schemaValid ? {} : { failureCategory: director.trace.fallbackReason ?? "invalid" }),
          });
        } catch {
          // Shadow must never affect the live path.
        }
      })();
    }
    // Single production interpretation entry: deterministic fast path or
    // closed TurnProposalV2. The legacy V1 LLM path is not used here.
    //
    // Journey continuation (plan_9 §4) bypasses interpretation entirely:
    // while a journey is active, "продолжаю путь" and kin advance it by
    // exactly one online tick — deterministically, with no LLM call and no
    // new journey. Naming the already-active destination again (any
    // declension, manner tail tolerated) is the same progress signal.
    // Without an active journey the replica flows on normally.
    const activeJourney = snapshot.world.activeJourneyId
      ? snapshot.world.journeys.get(snapshot.world.activeJourneyId)
      : undefined;
    const activeDestination = activeJourney
      ? snapshot.world.locations.get(activeJourney.toLocationId)?.name ?? null
      : null;
    if (snapshot.world.activeJourneyId
      && (isJourneyContinuation(input) || isContinuingJourneyTo(input, activeDestination))) {
      journeyContinue = true;
    } else {
      const liveDirectorEnabled = gmDirectorLiveEnabled()
        && runtime.router !== null
        && process.env["SKALD_INTENT_LLM_MODE"] !== "off";
      let gmContextBundle: ReturnType<typeof buildGmContext> | undefined;
      if (liveDirectorEnabled) {
        try {
          const knowledge = buildPlayerKnowledgePresentation(
            snapshot.events,
            snapshot.world,
            buildBeliefModel(snapshot.events, snapshot.world),
            { startup: false, maxEntries: 8 },
          );
          gmContextBundle = buildGmContext({
            scene: snapshot.scene.context,
            conversation: snapshot.conversation,
            sceneReferences: snapshot.scene.references,
            npcDossiers: snapshot.world.npcDossiers,
            sceneEngagement: sceneEngagementView(snapshot.world),
            knowledgeTexts: knowledge.entries.map((entry) => entry.text),
          });
        } catch {
          // The gateway retries with the minimal observer-safe context and
          // falls through to V2 if context construction is still impossible.
        }
      }
      const interpretation = await interpretMasterTurn(input, snapshot, runtime.router, {
        diagnostics: runtime.diagnostics,
        correlationId: `intent-${idempotencyKey}`,
        worldTime: snapshot.world.time,
        ...(liveDirectorEnabled && gmContextBundle ? {
          gmContextBundle,
          gmDirectorFlight: runtime.gmDirectorFlight,
          gmDirectorTurnKey: "intent-" + conversationRequestHash(`${runtime.worldId}|${idempotencyKey}|${input}`),
        } : {}),
      });
    if (interpretation.status === "conversation") {
      return accept(async () => {
        const world = runtime.projection.getSnapshot();
        // Network happened outside the queue; stale speech must not survive a
        // scene change, reveal an absent speaker or reuse changed fact IDs.
        if (world.time !== interpretation.revision.worldTime || world.eventNumber !== interpretation.revision.eventNumber) {
          return withClarificationConversation(runtime, input, idempotencyKey,
            json({ ok: true, status: "clarification", question: "Сцена изменилась. К кому ты обращаешься сейчас?", options: [{ optionId: "rephrase", label: "Уточнить обращение" }] }));
        }
        const metadata = buildTurnMemoryMetadata({
          ...(interpretation.speaker ? { focus: [{
            kind: "addressee" as const, observerRef: interpretation.speaker.observerRef, surface: interpretation.speaker.label,
            identity: { kind: "person" as const, internalId: interpretation.speaker.internalId },
          }] } : {}),
          ...(interpretation.pendingLink ? { continuationLink: interpretation.pendingLink } : {}),
        });
        const answer = composeMasterTurnResponse({
          kind: "speech", actionPresentation: null, inquiryAnswers: [], speechReaction: { text: interpretation.text },
          metaAnswer: null, deferredClauses: [], clarification: null,
        });
        const turn = persistReadSideTurn(runtime, input, idempotencyKey, "speech", "speech_reaction", answer.text, metadata);
        emitCommandOutcome(runtime.diagnostics, readOnlyCommandDiagnostics({ worldTime: world.time, outcome: "none" }), { phase: "read_only" });
        return json({
          ok: true, status: "conversation", conversationTurn: turn,
          masterTurn: masterTurnFromTurn(runtime, idempotencyKey, turn, { kind: "speech_reaction", deterministicText: turn.responseText }, false),
        });
      });
    }
    if (interpretation.status === "inquiry") {
      const inquiryRequest = interpretation.inquiry;
      return accept(async () => {
        const events = runtime.bus.query();
        const world = runtime.projection.getSnapshot();
        const record = runtime.store.getWorldRecord(runtime.worldId);
        const profile = record?.characterId ? runtime.store.getCharacterProfile(record.characterId) : null;
        const shell = buildGameShellSnapshot(events, world, profile, runtime.worldId, buildGuidanceContext(runtime));
        const background = buildBackgroundNarrativeContext(events, world, profile);
        const sceneSnapshot = buildMasterTurnSceneContext(events, world);
        const scene = sceneSnapshot.context;
        const inquiry = buildInquiryAnswer(inquiryRequest, { shell, background, scene, arrivalReason: arrivalReasonForProfile(profile) });
        // A focused question records the referent it names (full-master
        // Stage 4): the deterministic answer leaves the same semantic hook an
        // accepted plan does, so a later pronoun can continue the topic.
        const inquiryFocus = deterministicInquiryFocus(inquiryRequest.focus?.surface, events, world);
        const inquiryShown = collectShownAnswerMemory({ questionReadings: null, inquiries: [inquiry], scene, references: sceneSnapshot.references });
        const inquiryLists = inquiryShown.shownLists;
        const inquiryMetadata = (inquiryFocus.length > 0 || interpretation.pendingLink || inquiryLists.length > 0)
          ? buildTurnMemoryMetadata({
            ...(inquiryFocus.length > 0 ? { focus: inquiryFocus } : {}),
            ...(interpretation.pendingLink ? { continuationLink: interpretation.pendingLink } : {}),
            ...(inquiryLists.length > 0 ? { shownLists: inquiryLists, shownGroups: inquiryShown.shownGroups } : {}),
          })
          : undefined;
        const conversationTurn = persistReadSideTurn(runtime, input, idempotencyKey, "inquiry", "inquiry_answer", inquiry.answer,
          inquiryMetadata);
        const scheduled = scheduleAnswerNarration(runtime, input, inquiry.answer, "inquiry_answer", conversationTurn.correlationId,
          buildInquiryAllowedFacts({ input, events, world, record, profile, scene, answer: inquiry.answer }), inquiryLists.length > 0);
        const knowledge = buildPlayerKnowledgePresentation(events, world, buildBeliefModel(events, world), { startup: true, maxEntries: 3 });
        emitCommandOutcome(
          runtime.diagnostics,
          readOnlyCommandDiagnostics({ worldTime: world.time, outcome: "none" }),
          { phase: "read_only" },
        );
        return json({ ok: true, status: "inquiry", inquiry: toPlayerFacingInquiryAnswer(inquiry), conversationTurn: { ...conversationTurn, narrationState: scheduled ? "pending" : "not_requested" }, knowledge, masterTurn: masterTurnFromTurn(runtime, idempotencyKey, conversationTurn, { kind: "inquiry_answer", deterministicText: inquiry.answer }, scheduled) });
      });
    }
    pendingClarificationSeq = snapshot.conversation.pendingClarification?.turnSeq ?? null;
    if (interpretation.status === "clarification") {
      const relation = interpretation.relation ?? null;
      return accept(async () => withClarificationConversation(
        runtime,
        input,
        idempotencyKey,
        json({ ok: true, status: "clarification", question: interpretation.question, options: interpretation.options }),
        {
          relation,
          pendingClarificationSeq,
          ...(interpretation.pendingLink ? { link: interpretation.pendingLink } : {}),
          ...(interpretation.framed ? { framed: interpretation.framed } : {}),
        },
      ));
    }
    if (interpretation.status === "unsupported" || interpretation.status === "unavailable") {
      return accept(async () => withClarificationConversation(runtime, input, idempotencyKey, json({ ok: true, status: "clarification", question: interpretation.message, options: [{ optionId: "rephrase", label: "Уточнить намерение" }] })));
    }
    if (interpretation.status === "deterministic") {
      resolvedIntent = interpretation.intent;
      pendingLink = interpretation.pendingLink ?? null;
    } else {
      masterPlan = interpretation.plan;
      masterScene = interpretation.scene;
      masterQuestionRound = interpretation.questionRound ?? null;
      pendingLink = interpretation.pendingLink ?? null;
    }
    }
  }

  const response = await accept(async () => {
    try {
      if (journeyContinue) {
        return respondToOnlineTick(runtime, input, idempotencyKey, (turn) => {
          narrationTurn = turn;
        });
      }
      if (input === "wait") {
        return respondToOnlineTick(runtime, input, idempotencyKey, (turn) => {
          narrationTurn = turn;
        });
      }
      if (input.startsWith("advance ")) {
        const raw = input.slice(8).trim();
        const n = Number(raw);
        if (!Number.isSafeInteger(n) || n < 1 || n > 100) return error("invalid_request", "advance N (1-100, integer)");
        const timeBeforeAdvance = runtime.projection.getSnapshot().time;
        const r = await runTicksForRuntime(runtime, n, idempotencyKey, { playerOffline: true }, requestHash);
        if ("type" in r && (r as any).type === "IdempotencyReject")
          return error("idempotency_conflict", "duplicate idempotencyKey", 409);
        const tickResult = r as { tickEvents: DomainEvent[] };
        const pres = selectTurnPresentation(tickResult.tickEvents, runtime.projection.getSnapshot());
        const guidance = buildGuidance(runtime);
        const shellDelta = buildShellDelta(runtime.bus.query(), runtime.projection.getSnapshot(), buildGuidanceContext(runtime));
        const { journal: observerThreads, delta: observerThreadDelta } = buildObserverThreadsForRuntime(runtime);
        advanceNarrationTicks = tickResult.tickEvents;
        const advancePresentation = toPlayerFacingPresentation(pres);
        return json({ ok: true, state: toPlayerFacingState(serializeWorldStateFromRuntime(runtime)), presentation: advancePresentation, guidance, shellDelta: serializeShellDelta(shellDelta), observerThreads, observerThreadDelta, masterTurn: masterTurnFromTurn(runtime, idempotencyKey, null, { kind: "action_outcome", deterministicText: advancePresentation.primary?.text ?? "", worldTimeBefore: timeBeforeAdvance, worldTimeAfter: runtime.projection.getSnapshot().time }, advanceNarrationTicks.length > 0 && runtime.router !== null) });
      }

      if (masterPlan && masterScene) {
        return await runValidatedMasterTurnResponse(runtime, input, idempotencyKey, masterPlan, masterScene, (turn) => {
          narrationTurn = turn;
        }, { pendingClarificationSeq, ...(pendingLink ? { pendingLink } : {}) }, masterQuestionRound);
      }

      const r = await runCommandCycleForRuntime(runtime, input, idempotencyKey, resolvedIntent,
        pendingLink ? { continuationLink: pendingLink } : undefined);
      if (!r || typeof r !== "object") return error("internal_error", "unexpected result", 500);
      if ("response" in r) {
        const { response, framed } = r;
        const status = JSON.parse(response.body).status;
        if (response.statusCode === 200 && status === "clarification")
          return withClarificationConversation(runtime, input, idempotencyKey, response, framed ? { framed } : undefined);
        if (response.statusCode === 200 && status === "action_rejection")
          return withActionRejectionConversation(runtime, input, idempotencyKey, response);
        return response;
      }
      if ("type" in r && (r as any).type === "ParseError")
        return error("parse_error", (r as any).reason ?? "parse error", 400);
      const cmdResult = r as { events: DomainEvent[]; tickEvents: DomainEvent[]; position: unknown };
      const allCycleEvents = [...cmdResult.events, ...cmdResult.tickEvents];
      const pres = selectTurnPresentation(allCycleEvents, runtime.projection.getSnapshot());
      const guidance = buildGuidance(runtime);
      const shellDelta = buildShellDelta(runtime.bus.query(), runtime.projection.getSnapshot(), buildGuidanceContext(runtime));
      const { journal: observerThreads, delta: observerThreadDelta } = buildObserverThreadsForRuntime(runtime);
      const storedTurn = runtime.store.getConversationTurn(runtime.worldId, idempotencyKey);
      const cycleTurn = storedTurn ? toConversationTurnDTO(storedTurn) : null;
      const correlationId = cmdResult.events[0]?.correlationId ?? cmdResult.tickEvents[0]?.correlationId;
      const narrativeContext = buildNarrationContext(runtime, pres, runtime.bus.query(), runtime.projection.getSnapshot(), false, correlationId);
      narrationTurn = { input, pres, narrativeContext, ...(correlationId ? { correlationId } : {}) };
      const cyclePresentation = toPlayerFacingPresentation(pres);
      return json({
        ok: true,
        state: toPlayerFacingState(serializeWorldStateFromRuntime(runtime)),
        // Raw Domain Events are not exposed to normal UI; use /api/events for diagnostics.
        presentation: cyclePresentation,
        guidance,
        shellDelta: serializeShellDelta(shellDelta),
        observerThreads,
        observerThreadDelta,
        masterTurn: masterTurnFromTurn(runtime, idempotencyKey, cycleTurn,
          { kind: "action_outcome", deterministicText: cyclePresentation.primary?.text ?? "" },
          runtime.router !== null),
        ...(cycleTurn ? { conversationTurn: cycleTurn } : {}),
      });
    } catch (err) {
      return error("internal_error", safeError(err), 500);
    }
  });

  const pendingNarration = narrationTurn as NarrationTurn | null;
  if (pendingNarration) scheduleNarration(runtime, pendingNarration);
  const pendingTicks = advanceNarrationTicks as DomainEvent[] | null;
  if (pendingTicks && pendingTicks.length > 0) scheduleNarrationForTicks(runtime, input, pendingTicks);
  return response;
}

// --- Offline intent queue (UX-6.3) ---

export async function handleOfflineCommand(runtime: WorldRuntime, body: unknown): Promise<JsonResponse> {
  if (checkPoisoned(runtime)) return error("internal_error", "server is in fatal state", 503);
  if (!body || typeof body !== "object") return error("invalid_request", "body must be object");
  const { input, idempotencyKey, baseRevision } = body as Record<string, unknown>;
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 1 || idempotencyKey.length > 128)
    return error("missing_idempotency_key", "idempotencyKey required (1-128 chars)", 400);
  if (typeof input !== "string" || input.length === 0)
    return error("invalid_request", "input required", 400);
  if (typeof baseRevision !== "number" || !Number.isSafeInteger(baseRevision) || baseRevision < 0)
    return error("invalid_request", "baseRevision must be a non-negative integer", 400);

  // Offline keeps its bespoke durable contract (turn + processed-keys rows):
  // identical retries report already_processed so the browser reconciles
  // against authoritative read models instead of re-sending. The generic
  // command envelope is deliberately not applied here: replaying the
  // original "accepted" DTO would break that reconciliation vocabulary.
  // Durability across restarts comes from loadProcessedKeys + turns.
  const existingConversation = runtime.store.getConversationTurn(runtime.worldId, idempotencyKey);
  if (existingConversation) {
    if (existingConversation.requestHash !== conversationRequestHash(input)) return error("idempotency_conflict", "duplicate idempotencyKey", 409);
    const existingTurn = toConversationTurnDTO(existingConversation);
    return json({
      ok: true,
      resolution: isWorldChangingTurn(existingConversation.inputClass, existingConversation) ? "already_processed" : existingConversation.inputClass,
      message: isWorldChangingTurn(existingConversation.inputClass, existingConversation) ? "Это намерение уже было обработано." : null,
      reason: null,
      conversationTurn: existingTurn,
      masterTurn: masterTurnFromTurn(runtime, idempotencyKey, existingTurn, { kind: "contextual_clarification", deterministicText: existingTurn.responseText }, false),
    });
  }

  let narrationTurn: NarrationTurn | null = null;

  const response = await runtime.queue.enqueue(async () => {
    try {
      // Idempotency replay wins: a processed key is already_processed and the
      // browser reconciles authoritative read models instead of re-sending.
      if (runtime.processedKeys.has(idempotencyKey)) {
        return json({ ok: true, resolution: "already_processed", message: "Это намерение уже было обработано.", reason: null, masterTurn: masterTurnFromTurn(runtime, idempotencyKey, null, { kind: "contextual_clarification", deterministicText: "Это намерение уже было обработано." }, false) });
      }

      const classification = classifyPlayerInput(input, parseIntent);
      if (classification.kind === "inquiry") {
        const events = runtime.bus.query();
        const world = runtime.projection.getSnapshot();
        const record = runtime.store.getWorldRecord(runtime.worldId);
        const profile = record?.characterId ? runtime.store.getCharacterProfile(record.characterId) : null;
        const shell = buildGameShellSnapshot(events, world, profile, runtime.worldId, buildGuidanceContext(runtime));
        const background = buildBackgroundNarrativeContext(events, world, profile);
        const sceneSnapshot = buildMasterTurnSceneContext(events, world);
        const scene = sceneSnapshot.context;
        const inquiry = buildInquiryAnswer(classification.inquiry, { shell, background, scene, arrivalReason: arrivalReasonForProfile(profile) });
        const conversationTurn = persistReadSideTurn(runtime, input, idempotencyKey, "inquiry", "inquiry_answer", inquiry.answer);
        return json({ ok: true, resolution: "inquiry", message: null, reason: null, inquiry: toPlayerFacingInquiryAnswer(inquiry), conversationTurn, masterTurn: masterTurnFromTurn(runtime, idempotencyKey, conversationTurn, { kind: "inquiry_answer", deterministicText: inquiry.answer }, false) });
      }
      const parsed = classification.kind === "inquiry_candidate" ? parseIntent(input) : classification.intent;
      if (parsed.type !== "InteractionCommand") {
        const message = "Сейчас без связи можно отправить только «осмотреть <объект>».";
        const conversationTurn = persistReadSideTurn(runtime, input, idempotencyKey, "clarification", "clarification", message);
        return json({ ok: true, resolution: "rejected", message, reason: "unsupported_offline_intent", conversationTurn, masterTurn: masterTurnFromTurn(runtime, idempotencyKey, conversationTurn, { kind: "contextual_clarification", deterministicText: message }, false) });
      }

      const dto = resolveOfflineIntent(
        { input, idempotencyKey, baseRevision },
        { events: runtime.bus.query(), world: runtime.projection.getSnapshot(), parsed },
      );
      if (dto.resolution !== "accepted") {
        return json({ ok: true, resolution: dto.resolution, message: dto.message, reason: dto.reason, masterTurn: masterTurnFromTurn(runtime, idempotencyKey, null, { kind: "contextual_clarification", deterministicText: dto.message ?? dto.reason ?? "" }, false) });
      }

      // Accepted: execute the normal command cycle with the same envelope.
      // Classification and execution share one snapshot inside the queue, so
      // the accepted target still resolves and the time gate passes
      // (ts = time + 1 > lastActionTick by construction).
      const r = await runCommandCycleForRuntime(runtime, input, idempotencyKey);
      if (!r || typeof r !== "object") return error("internal_error", "unexpected result", 500);
      if ("response" in r) {
        const { response, framed } = r;
        const status = JSON.parse(response.body).status;
        if (response.statusCode === 200 && status === "clarification")
          return withClarificationConversation(runtime, input, idempotencyKey, response, framed ? { framed } : undefined);
        if (response.statusCode === 200 && status === "action_rejection")
          return withActionRejectionConversation(runtime, input, idempotencyKey, response);
        return response;
      }
      const cmdResult = r as { events: DomainEvent[]; tickEvents: DomainEvent[]; position: unknown };
      const allCycleEvents = [...cmdResult.events, ...cmdResult.tickEvents];
      const pres = selectTurnPresentation(allCycleEvents, runtime.projection.getSnapshot());
      const guidance = buildGuidance(runtime);
      const shellDelta = buildShellDelta(runtime.bus.query(), runtime.projection.getSnapshot(), buildGuidanceContext(runtime));
      const { journal: observerThreads, delta: observerThreadDelta } = buildObserverThreadsForRuntime(runtime);
      const correlationId = cmdResult.events[0]?.correlationId ?? cmdResult.tickEvents[0]?.correlationId;
      const narrativeContext = buildNarrationContext(runtime, pres, runtime.bus.query(), runtime.projection.getSnapshot(), false, correlationId);
      narrationTurn = { input, pres, narrativeContext, ...(correlationId ? { correlationId } : {}) };
      const offlineTurn = runtime.store.getConversationTurn(runtime.worldId, idempotencyKey);
      const offlinePresentation = toPlayerFacingPresentation(pres);
      // A narration job is scheduled below exactly when a router exists.
      const offlineNarrationPending = runtime.router !== null;
      return json({
        ok: true,
        resolution: "accepted",
        message: null,
        reason: null,
        state: toPlayerFacingState(serializeWorldStateFromRuntime(runtime)),
        // Raw Domain Events are not exposed to normal UI; use /api/events for diagnostics.
        presentation: offlinePresentation,
        guidance,
        shellDelta: serializeShellDelta(shellDelta),
        observerThreads,
        observerThreadDelta,
        masterTurn: masterTurnFromTurn(runtime, idempotencyKey,
          offlineTurn ? toConversationTurnDTO(offlineTurn) : null,
          { kind: "action_outcome", deterministicText: offlinePresentation.primary?.text ?? "" },
          offlineNarrationPending),
        ...(offlineTurn
          ? { conversationTurn: toConversationTurnDTO(offlineTurn) }
          : {}),
      });
    } catch (err) {
      return error("internal_error", safeError(err), 500);
    }
  });

  const pendingNarration = narrationTurn as NarrationTurn | null;
  if (pendingNarration) scheduleNarration(runtime, pendingNarration);
  return response;
}

// --- Read endpoints ---

/**
 * Deterministic one-line opening for the hero's initial appearance.
 *
 * The anchor is the first `PlayerLocationChanged` event, not the journal
 * length, the observer checkpoint or the first N turns. The text is rebuilt
 * from authored background/entrypoint data, so a reload returns the same
 * line and never records a second turn, Event or player replica. Returns
 * null for legacy saves without authored background/entrypoint metadata.
 */
function buildWorldOpening(
  runtime: WorldRuntime,
  events: readonly DomainEvent[],
): { schemaVersion: 1; openingKey: string; text: string } | null {
  try {
    const record = runtime.store.getWorldRecord(runtime.worldId);
    const profile = record?.characterId ? runtime.store.getCharacterProfile(record.characterId) : null;
    const backgroundId = profile?.background_id?.trim() ?? "";
    const entrypointId = record?.entrypointId?.trim() ?? "";
    const characterName = record?.characterName?.trim() ?? "";
    if (!characterName || !backgroundId || !entrypointId) return null;
    const background = getCharacterBackground(backgroundId);
    const entrypoint = getRegionEntrypoint(entrypointId);
    if (!background || !entrypoint) return null;
    const appearance = events.find((event) => {
      if (event.type !== "PlayerLocationChanged") return false;
      return (event.payload as { locationId?: unknown }).locationId === entrypoint.locationId;
    });
    if (!appearance) return null;
    const opening = buildFirstEntryOpening(buildAuthoredFirstEntry({ characterName, background, entrypoint }));
    if (!opening.text.trim()) return null;
    return {
      schemaVersion: 1 as const,
      openingKey: readSideHandle("opening", appearance.eventId),
      text: opening.text,
    };
  } catch {
    return null;
  }
}

export function handleWorldJournal(runtime: WorldRuntime, url: URL): JsonResponse {
  const events = runtime.bus.query();
  const journal = buildTurnJournal(events);
  const limitRaw = url.searchParams.get("limit") ?? "20";
  const beforeRaw = url.searchParams.get("before");
  const limitP = parseStrictInt(limitRaw, 20, 1, 50);
  if (!limitP.ok) return error("invalid_request", "limit must be integer 1-50", 400);
  const limit = limitP.value;

  let beforeTick: number | undefined;
  if (beforeRaw !== null) {
    const beforeP = parseStrictInt(beforeRaw, 0, 1, Number.MAX_SAFE_INTEGER);
    if (!beforeP.ok) return error("invalid_request", "before must be a positive integer", 400);
    beforeTick = beforeP.value;
  }

  const beforeTurn = url.searchParams.get("beforeTurn");
  let eligible = beforeTick ? journal.turns.filter((turn) => turn.worldTime < beforeTick) : journal.turns;
  if (beforeTurn !== null) {
    if (beforeRaw !== null || !/^[a-f0-9]{64}$/.test(beforeTurn)) {
      return error("invalid_request", "beforeTurn must be an opaque journal cursor, without before", 400);
    }
    const boundary = journal.turns.findIndex((turn) => readSideHandle("turn", turn.turnId) === beforeTurn);
    if (boundary < 0) return error("invalid_request", "unknown journal cursor", 400);
    eligible = journal.turns.slice(0, boundary);
  }
  // Reverse append order, not timestamps: distinct turns can share world time.
  const page = [...eligible].reverse().slice(0, limit);
  const hasMore = eligible.length > page.length;
  const nextBefore = hasMore ? page[page.length - 1]!.worldTime : null;
  const nextBeforeTurn = hasMore ? readSideHandle("turn", page[page.length - 1]!.turnId) : null;
  // The opening belongs at the beginning of the chronicle. It is returned
  // only when this page reaches that beginning, never above a later page.
  const opening = hasMore ? null : buildWorldOpening(runtime, events);

  // Merge non-authoritative literary narrations (ADR-0024 "МАСТЕР" voice) from the
  // read-side table so the chronicle shows the D&D-style narration for each turn,
  // and expose the per-turn narration lifecycle so the browser knows whether to
  // keep polling instead of guessing by elapsed time. `ready` derives from the
  // persisted row; `pending`/`unavailable` come from the in-memory scheduler.
  const narrations = runtime.store.getTurnNarrations(runtime.worldId);
  const turnsWithNarrations = attachTurnNarrations(page, narrations, journal.turns);
  const turns = turnsWithNarrations.map((turn) => {
    const row = turn.narrativeLLM;
    return {
      ...turn,
      narrationState: resolveNarrationState(
        { hasNonFallback: Boolean(row && !row.usedFallback) },
        runtime.narration.statusOf(turn.worldTime, turn.correlationId),
      ),
    };
  });
  const conversationLimitRaw = url.searchParams.get("conversationLimit") ?? "500";
  const conversationLimitP = parseStrictInt(conversationLimitRaw, 500, 1, 500);
  if (!conversationLimitP.ok) return error("invalid_request", "conversationLimit must be integer 1-500", 400);
  const conversationBeforeRaw = url.searchParams.get("conversationBefore");
  let conversationBefore: number | undefined;
  if (conversationBeforeRaw !== null) {
    const beforeP = parseStrictInt(conversationBeforeRaw, 0, 1, Number.MAX_SAFE_INTEGER);
    if (!beforeP.ok) return error("invalid_request", "conversationBefore must be a positive integer", 400);
    conversationBefore = beforeP.value;
  }
  const conversationRowsPlus = runtime.store.listRecentConversationTurns(runtime.worldId, {
    limit: conversationLimitP.value + 1,
    ...(conversationBefore !== undefined ? { beforeTurnSeq: conversationBefore } : {}),
  });
  const conversationHasMore = conversationRowsPlus.length > conversationLimitP.value;
  const conversationRows = conversationHasMore
    ? conversationRowsPlus.slice(conversationRowsPlus.length - conversationLimitP.value)
    : conversationRowsPlus;
  const conversationTurns = conversationRows.map((row) => {
    const dto = toConversationTurnDTO(row);
    const narration = readSideNarration(dto);
    return narration ? { ...dto, narrationState: narration.state } : dto;
  });
  const conversationNextBefore = conversationHasMore ? conversationRows[0]?.turnSeq ?? null : null;

  return json({ ok: true, turns: toPlayerFacingJournalTurns(turns), conversationTurns, conversationNextBefore, conversationHasMore, threads: toPlayerFacingThreads(journal.threads), worldTime: journal.worldTime, nextBefore, nextBeforeTurn, hasMore, ...(opening ? { opening } : {}) });
}

/**
 * Exact accepted-command receipt by idempotency key, independent of the
 * dialogue page window. The saved command envelope is the outcome contract:
 * advance/wait may have no conversation turn, and a definitive 400 refusal has
 * no replica either. A turn, when present, is re-published through the same
 * filtered DTO and narration lifecycle as the normal response and journal.
 */
export function handleWorldCommandReceipt(runtime: WorldRuntime, url: URL): JsonResponse {
  const key = url.searchParams.get("key") ?? "";
  if (key.length < 1 || key.length > 128) return error("invalid_request", "key must be 1-128 chars", 400);
  const replay = runtime.store.getCommandReplay(runtime.worldId, key);
  const turn = runtime.store.getConversationTurn(runtime.worldId, key);
  const processed = runtime.store.getProcessedRequest(runtime.worldId, key);
  if (!replay && !turn) {
    // The envelope write can fail after a tick-only command committed. Its
    // receipt is still derivable from processed_requests and the event log.
    const recovered = buildRecoveredTickBody(runtime, key);
    if (!recovered) return processed?.requestKind === "wait"
      ? committedReceiptUnavailable()
      : error("receipt_not_found", "command receipt not found", 404);
    return json({ ok: true, receipt: { statusCode: 200, body: { ...recovered, recovered: true } } });
  }

  let statusCode = 200;
  let body: Record<string, unknown> = { ok: true };
  if (replay) {
    const authoritativeHash = turn?.requestHash ?? processed?.requestHash;
    if (authoritativeHash != null && replay.requestHash !== authoritativeHash) return committedReceiptUnavailable();
    try {
      const parsed = JSON.parse(replay.responseBody) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return error("receipt_invalid", "stored command receipt is not an object", 500);
      }
      body = projectStoredReceiptBody(parsed as Record<string, unknown>);
      if (unverifiableTickReplay(runtime, key, processed, replay.statusCode, body)) return committedReceiptUnavailable();
      statusCode = replay.statusCode;
    } catch {
      return error("receipt_invalid", "stored command receipt is invalid", 500);
    }
  }

  if (turn) {
    body = {
      ...body,
      ...buildTurnReceiptFields(runtime, key, turn),
    };
  }

  return json({ ok: true, receipt: { statusCode, body } });
}

export function handleWorldDiscoveries(runtime: WorldRuntime): JsonResponse {
  const events = runtime.bus.query();
  const world = runtime.projection.getSnapshot();
  const beliefModel = buildBeliefModel(events, world, "player");
  const rumors = buildDiscoveryJournal(events).rumors.filter((rumor) => rumor.observerId === "player");
  const journal = buildDiscoveryJournalFromBeliefModel(beliefModel, rumors);
  return json({ ok: true, ...toPlayerDiscoveryJournal(journal) });
}

export function handleWorldGuidance(runtime: WorldRuntime): JsonResponse {
  const guidance = buildGuidance(runtime);
  return json({ ok: true, guidance });
}

export function handleWorldBeliefModel(runtime: WorldRuntime): JsonResponse {
  const beliefModel = parseBeliefModelDTO(serializeBeliefModel(buildBeliefModel(runtime.bus.query(), runtime.projection.getSnapshot())));
  return json({ ok: true, beliefModel });
}

export function handleWorldGameShell(runtime: WorldRuntime, worldId: string): JsonResponse {
  const events = runtime.bus.query();
  const world = runtime.projection.getSnapshot();
  const record = runtime.store.getWorldRecord(worldId);
  const charProfile = record?.characterId ? runtime.store.getCharacterProfile(record.characterId) : null;
  const snapshot = buildGameShellSnapshot(events, world, charProfile, worldId, buildGuidanceContext(runtime));
  const { journal: observerThreads } = buildObserverThreadsForRuntime(runtime);
  return json({
    ok: true,
    snapshot: {
      ...toPlayerFacingGameShellSnapshot(snapshot),
      // One consistent revision: the thread journal derives synchronously
      // from the same events/world as the rest of the snapshot.
      observerThreads,
    },
  });
}

export function handleWorldNarrative(runtime: WorldRuntime): JsonResponse {
  const events = runtime.bus.query();
  const world = runtime.projection.getSnapshot();
  const record = runtime.store.getWorldRecord(runtime.worldId);
  const profile = record?.characterId ? runtime.store.getCharacterProfile(record.characterId) : null;
  const backgroundContext = buildBackgroundNarrativeContext(events, world, profile);
  const presentation = selectTurnPresentation(events, world);
  const narrativeContext = buildNarrationContext(runtime, presentation);
  const snapshot = buildNarrative(events, world, {
    ...(backgroundContext ? { backgroundContext } : {}),
    ...(narrativeContext ? { narrativeContext } : {}),
  });
  // Internal background context contains adapter ids and is not a public DTO.
  return json({ ok: true, entries: toPlayerFacingNarrativeEntries(snapshot.entries), presentation: toPlayerFacingPresentation(snapshot.presentation), worldTime: snapshot.worldTime });
}

/**
 * Compatibility LLM narration route. It uses the same observer-safe adapter
 * context as the detached turn narration path; the route is read-side only
 * and never exposes internal provenance or fallback diagnostics.
 */
export async function handleWorldNarrativeLLM(runtime: WorldRuntime, url: URL): Promise<JsonResponse> {
  const events = runtime.bus.query();
  const world = runtime.projection.getSnapshot();
  const sinceRaw = url.searchParams.get("since");
  const sinceP = parseStrictInt(sinceRaw, 0, 0, Number.MAX_SAFE_INTEGER);
  if (!sinceP.ok) return error("invalid_request", "since must be a non-negative integer", 400);
  const since = sinceP.value;
  const base = buildNarrative(events, world, since > 0 ? { sinceTick: since } : undefined);
  const narrativeContext = buildNarrationContext(runtime, base.presentation);
  const snapshot = buildNarrative(events, world, {
    ...(since > 0 ? { sinceTick: since } : {}),
    ...(narrativeContext ? { narrativeContext } : {}),
  });
  const result = await narrateLLM(snapshot, runtime.router, {
    ...(runtime.diagnostics ? { diagnostics: runtime.diagnostics } : {}),
    worldId: runtime.worldId,
    ...(narrativeContext ? { narrativeContext } : {}),
  });
  return json({
    ok: true,
    text: localizedPlayerText(result.text, "МАСТЕР пока не смог связно продолжить эту сцену."),
  });
}

export async function handleWorldWait(runtime: WorldRuntime, body: unknown): Promise<JsonResponse> {
  if (checkPoisoned(runtime)) return error("internal_error", "server is in fatal state", 503);
  if (!body || typeof body !== "object") return error("invalid_request", "body must be object");
  const { count, idempotencyKey } = body as Record<string, unknown>;
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 1 || idempotencyKey.length > 128)
    return error("missing_idempotency_key", "idempotencyKey required", 400);
  const n = typeof count === "number" ? count : 1;
  if (!Number.isSafeInteger(n) || n < 1 || n > 100) return error("invalid_request", "count must be integer 1-100");

  const requestHash = createHash("sha256").update(JSON.stringify({ operation: "wait", count: n })).digest("hex");
  const replayed = checkCommandReplay(runtime, idempotencyKey, requestHash, {
    hash: conversationRequestHash(`wait:${n}`),
    acceptingWait: true,
  });
  if (replayed) return replayed;

  const response = await handleWorldWaitInner(runtime, n, idempotencyKey, requestHash);
  try {
    return recordCommandReplay(runtime, idempotencyKey, requestHash, response);
  } catch (err) {
    if (err instanceof ReplayEnvelopeError) return error("internal_error", "replay finalize error", 500);
    throw err;
  }
}

async function handleWorldWaitInner(runtime: WorldRuntime, n: number, idempotencyKey: string, requestHash: string): Promise<JsonResponse> {
  return runtime.queue.enqueue(async () => {
    try {
      if (runtime.store.getConversationTurn(runtime.worldId, idempotencyKey)) return commandKeyConflict();
      const replay = checkCommandReplay(runtime, idempotencyKey, requestHash, {
        hash: conversationRequestHash(`wait:${n}`),
        acceptingWait: true,
      });
      if (replay) return replay;
      const timeBeforeWait = runtime.projection.getSnapshot().time;
      const result = await runTicksForRuntime(runtime, n, idempotencyKey, { playerOffline: false }, requestHash);
      if ("type" in result && (result as IdempotencyReject).type === "IdempotencyReject")
        return error("idempotency_conflict", "duplicate idempotencyKey", 409);
      const tickResult = result as { tickEvents: DomainEvent[] };
      const pres = selectTurnPresentation(tickResult.tickEvents, runtime.projection.getSnapshot());
      const guidance = buildGuidance(runtime);
      const shellDelta = buildShellDelta(runtime.bus.query(), runtime.projection.getSnapshot(), buildGuidanceContext(runtime));
      const { journal: observerThreads, delta: observerThreadDelta } = buildObserverThreadsForRuntime(runtime);
      // The legacy /wait endpoint commits one or more player-visible ticks
      // directly. Keep its narration lifecycle identical to /command: the
      // durable tick commit is complete before detached read-side narration
      // is scheduled, and each tick retains its correlation metadata.
      scheduleNarrationForTicks(runtime, "wait", tickResult.tickEvents);
      const waitPresentation = toPlayerFacingPresentation(pres);
      return json({ ok: true, state: toPlayerFacingState(serializeWorldStateFromRuntime(runtime)), presentation: waitPresentation, guidance, shellDelta: serializeShellDelta(shellDelta), observerThreads, observerThreadDelta, masterTurn: masterTurnFromTurn(runtime, idempotencyKey, null, { kind: "action_outcome", deterministicText: waitPresentation.primary?.text ?? "", worldTimeBefore: timeBeforeWait, worldTimeAfter: runtime.projection.getSnapshot().time }, runtime.router !== null) });
    } catch (err) {
      return error("internal_error", safeError(err), 500);
    }
  });
}

export function handleWorldEvents(runtime: WorldRuntime, url: URL): JsonResponse {
  const limitP = parseStrictInt(url.searchParams.get("limit"), 50, 1, 200);
  if (!limitP.ok) return error("invalid_request", "limit must be integer 1-200", 400);
  const offsetP = parseStrictInt(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
  if (!offsetP.ok) return error("invalid_request", "offset must be non-negative integer", 400);
  const all = runtime.bus.query();
  const slice = all.slice(offsetP.value, offsetP.value + limitP.value);
  return json({ ok: true, events: slice, count: all.length, limit: limitP.value, offset: offsetP.value });
}

// --- Observer presence (UX-6) ---

function resolvePlayerContext(world: ReturnType<WorldRuntime["projection"]["getSnapshot"]>): {
  locationTitle: string;
  locationDescription: string;
} {
  const locationId = world.currentLocationId;
  const location = locationId ? world.locations.get(locationId) : undefined;
  return {
    locationTitle: location?.name ?? "",
    locationDescription: location?.description ?? "",
  };
}

export function handleObserverSession(runtime: WorldRuntime, worldId: string): JsonResponse {
  const events = runtime.bus.query();
  const world = runtime.projection.getSnapshot();
  const checkpoint = runtime.store.getObserverCheckpoint(worldId, "player");
  const playerContext = resolvePlayerContext(world);
  const firstEntryContext = buildFirstEntryContext(runtime, world, events, playerContext);
  const { session, summary } = buildObserverSessionAndSummary({
    worldId, events, world, playerContext, checkpoint,
    ...(firstEntryContext ? { firstEntryContext } : {}),
  });
  const beliefModel = serializeBeliefModel(buildBeliefModel(events, world, "player"));
  const threads = buildObserverThreadJournal({
    events,
    beliefModel,
    checkpoint,
    checkpointState: resolveCheckpointState(events, checkpoint).state,
    revision: { worldTime: world.time, eventNumber: world.eventNumber },
  });
  return json({
    ok: true,
    session,
    summary,
    // One consistent revision: session.revision === threads.revision by
    // construction — both derive synchronously from the same snapshot.
    threads,
  });
}

export function handleObserverThreads(runtime: WorldRuntime, _worldId: string): JsonResponse {
  if (checkPoisoned(runtime)) return error("internal_error", "server is in fatal state", 503);
  const { journal } = buildObserverThreadsForRuntime(runtime);
  return json({ ok: true, journal });
}

export function handleWorldMap(runtime: WorldRuntime): JsonResponse {
  if (checkPoisoned(runtime)) return error("internal_error", "server is in fatal state", 503);
  const events = runtime.bus.query();
  // The projection already owns the spatial read model. Rebuilding it from the
  // complete event log on every map poll made the endpoint needlessly linear.
  const projectedSpatial = runtime.projection.getSnapshot().spatial;
  const spatial = (projectedSpatial as SpatialWorldProjection | null) ?? buildSpatialWorldProjection(events);
  const map = buildObserverMap(events, spatial, true);
  const availableDetails = (map.availableDetails ?? []).map((detail) => {
    const asset = getMapDetailAsset(detail.id);
    return asset ? { ...detail, label: asset.label, src: "/api/worlds/" + runtime.worldId + "/map-details/" + asset.id, alt: asset.alt } : detail;
  });
  return json({ ok: true, map: { ...map, availableDetails } });
}

export function mapDetailIsAvailable(runtime: WorldRuntime, detailId: string): boolean {
  const body = JSON.parse(handleWorldMap(runtime).body) as { map?: { availableDetails?: readonly { id: string }[] } };
  return body.map?.availableDetails?.some((detail) => detail.id === detailId) ?? false;
}

export function handleWorldPresence(runtime: WorldRuntime, worldId: string): JsonResponse {
  const events = runtime.bus.query();
  const world = runtime.projection.getSnapshot();
  const checkpoint = runtime.store.getObserverCheckpoint(worldId, "player");
  const playerContext = resolvePlayerContext(world);
  const firstEntryContext = buildFirstEntryContext(runtime, world, events, playerContext);
  const { session, summary } = buildObserverSessionAndSummary({
    worldId, events, world, playerContext, checkpoint,
    ...(firstEntryContext ? { firstEntryContext } : {}),
  });
  return json({ ok: true, checkpoint, presence: session.presence, firstEntry: session.firstEntry, knowledge: session.knowledge, summary });
}


function buildFirstEntryContext(
  runtime: WorldRuntime,
  world: ReturnType<WorldRuntime["projection"]["getSnapshot"]>,
  events: readonly DomainEvent[],
  playerContext: { readonly locationTitle: string; readonly locationDescription: string },
) {
  const record = runtime.store.getWorldRecord(runtime.worldId);
  if (!record || record.templateId !== "living_region" || !record.entrypointId || !record.characterId || !record.characterName) return undefined;
  const profile = runtime.store.getCharacterProfile(record.characterId);
  const backgroundId = profile?.background_id;
  if (!backgroundId) return undefined;
  const background = getCharacterBackground(backgroundId);
  const entrypoint = getRegionEntrypoint(record.entrypointId);
  if (!background || !entrypoint || !entrypoint.availableBackgroundIds.includes(background.id)) return undefined;
  const narrativeContext = buildBackgroundNarrativeContext(events, world, profile);
  const knownContactVisible = [...world.relations.values()].some((relation) => {
    if (relation.from !== "player") return false;
    const entity = world.entities.get(relation.to);
    return entity?.name === entrypoint.localContact.name;
  });
  return {
    characterName: record.characterName,
    background,
    entrypoint,
    playerContext,
    initialTestimony: narrativeContext?.testimony ?? [],
    initialKnowledge: narrativeContext?.playerKnowledge ?? [],
    accessibleItems: narrativeContext?.accessibleItems ?? [],
    knownContactVisible,
  };
}

function currentBeliefRevision(runtime: WorldRuntime): number {
  return computeBeliefRevision(
    serializeBeliefModel(buildBeliefModel(runtime.bus.query(), runtime.projection.getSnapshot())),
  );
}

export async function handlePresenceAcknowledge(
  runtime: WorldRuntime,
  worldId: string,
  body: unknown,
): Promise<JsonResponse> {
  if (checkPoisoned(runtime)) return error("internal_error", "server is in fatal state", 503);
  if (!body || typeof body !== "object") return error("invalid_request", "body must be object");
  const { idempotencyKey, worldTime, eventNumber } = body as Record<string, unknown>;
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 1 || idempotencyKey.length > 128)
    return error("missing_idempotency_key", "idempotencyKey required (1-128 chars)", 400);
  if (typeof worldTime !== "number" || !Number.isSafeInteger(worldTime) || worldTime < 0)
    return error("invalid_request", "worldTime must be a non-negative integer", 400);
  if (typeof eventNumber !== "number" || !Number.isSafeInteger(eventNumber) || eventNumber < 0)
    return error("invalid_request", "eventNumber must be a non-negative integer", 400);

  return runtime.queue.enqueue(async () => {
    try {
      const requestHash = acknowledgeRequestHash(worldTime, eventNumber);
      // Idempotency replay wins over staleness: a processed acknowledge with
      // the same body reproduces the original response even after the world
      // moved; a different body under the same key is a conflict.
      const replay = runtime.store.getAcknowledgeReplay(worldId, idempotencyKey);
      if (replay) {
        if (replay.requestHash !== requestHash) {
          return error("duplicate_request", "duplicate idempotencyKey", 409);
        }
        return json({ ok: true, changed: replay.result.changed, checkpoint: replay.result.checkpoint });
      }

      const world = runtime.projection.getSnapshot();
      if (world.time !== worldTime || world.eventNumber !== eventNumber) {
        return error("stale_revision", "acknowledged revision is out of date; re-fetch the observer session", 409);
      }
      const result = runtime.store.acknowledgeObserverCheckpoint({
        worldId,
        idempotencyKey,
        requestHash,
        correlationId: `ack-${idempotencyKey}`,
        observerId: "player",
        lastPresenceWorldTime: worldTime,
        lastPresenceEventNumber: eventNumber,
        beliefRevision: currentBeliefRevision(runtime),
      });
      return json({ ok: true, changed: result.changed, checkpoint: result.checkpoint });
    } catch (err) {
      if (err instanceof Error && err.name === "DuplicateRequestError") {
        return error("duplicate_request", "duplicate idempotencyKey", 409);
      }
      return error("internal_error", safeError(err), 500);
    }
  });
}

// --- Command execution helpers ---

import { handleCommand as worldHandleCommand, commandEventId } from "@skald/world";
import type { ProcessOptions, CommitContext } from "@skald/rule-engine";
import { rollCriticalCheck } from "../dice-roller.js";

export interface IdempotencyReject {
  type: "IdempotencyReject";
  reason: string;
  idempotencyKey: string;
}

function resolveResourceExtractionIntent(runtime: WorldRuntime, intent: ExecutableIntent): ResourceExtractionCommand | null {
  if (intent.type !== "ActionIntentCommand" || intent.operation !== "take") return null;
  const target = intent.target?.raw?.trim().toLowerCase() ?? "";
  const resources = runtime.projection.getSnapshot().resources;
  const locationId = runtime.projection.getSnapshot().currentLocationId;
  if (!resources || !target) return null;
  for (const definition of resources.definitions.values()) {
    if (definition.locationId !== locationId) continue;
    const aliases: Record<string, readonly string[]> = { timber: ["\u0434\u0440\u0435\u0432\u0435\u0441", "\u0434\u0435\u0440\u0435\u0432", "wood", "timber"], herbs: ["\u0442\u0440\u0430\u0432", "herb"], ore: ["\u0440\u0443\u0434", "ore"] };
    const haystack = `${definition.id} ${definition.resourceKind}`.toLowerCase();
    const matchesAlias = (aliases[definition.resourceKind] ?? []).some((alias) => target.includes(alias));
    if (!haystack.includes(target) && !target.includes(definition.resourceKind.toLowerCase()) && !matchesAlias) continue;
    const method = definition.extractionMethods[0];
    if (!method) continue;
    return { type: "ResourceExtractionCommand", nodeId: definition.id, methodId: method.id, requestedUnits: 1, actorId: "player" };
  }
  return null;
}

const PREFLIGHT_TARGET_OPERATIONS = new Set([
  "observe",
  "inspect",
  "listen",
  "touch",
  "take",
  "open",
  "close",
  "apply_force",
  "give",
  "place",
  "use",
  // Approach joins the preflight so the deterministic entry asks the same
  // questions the model entry asks (npc-close-approach phase 1 §3): one
  // present contact proceeds, several matching contacts clarify WITHOUT
  // execution, unknown/absent targets refuse observer-safely.
  "approach",
]);

/**
 * Early command-cycle outcome: a clarification response plus the closed
 * structured candidate behind it (review P1), if any. The caller persists
 * both through the normal clarification conversation path — the wire
 * carries labels only.
 */
export interface CommandCycleClarification {
  readonly response: JsonResponse;
  readonly framed?: FramedClarification | undefined;
}

function preflightIntentTarget(runtime: WorldRuntime, intent: ExecutableIntent): CommandCycleClarification | null {
  if (intent.type === "JourneyIntent") return null;
  const verb = intent.type === "InteractionCommand" ? intent.verb : intent.operation;
  if (!PREFLIGHT_TARGET_OPERATIONS.has(verb)) return null;
  const target = intent.target?.raw?.trim() ?? "";
  // Optional ambient perception is resolved by the domain interaction rule.
  if (target.length === 0) return null;
  // A compass target («move north» parses to relocate+approach with a
  // normalized rumble) is grid movement, never a named object: physics and
  // movement rules own it — the target preflight must not refuse it. Same
  // closed list as needsLLMForNaturalPhrase (intent-gateway).
  if (verb === "approach" && ["north", "south", "east", "west"].includes(target.toLowerCase())) return null;

  // A compound that survived parsing (verb forms the parser list misses)
  // never becomes one blob target: name both parts explicitly so nothing
  // understood is lost silently (review P1, QA turn-6 class).
  const split = splitTargetCompound(target);
  if (split) {
    const classified = conflictingActions([split.head, split.tail]);
    return {
      response: json({
        ok: true,
        status: "clarification",
        question: classified.question,
        options: classified.options,
      }),
    };
  }

  const snapshot = runtime.projection.getSnapshot();
  const resolution = resolveInteractionTarget(snapshot, verb, target);
  if (resolution.kind === "resolved" || resolution.kind === "environment") return null;
  // An approach to a location connection is movement, not a target problem
  // (npc-close-approach phase 1 §3): the movement rule owns it.
  if (resolution.kind === "missing" && verb === "approach" && locationConnectionDestination(snapshot, target)) return null;
  if (resolution.kind === "ambiguous") {
    // Structured candidate: the parsed intent plus its fillable target
    // slot. An exact answer patches and revalidates with no second
    // model call instead of re-asking (review P1).
    return {
      response: json({
        ok: true,
        status: "clarification",
        question: "Уточни, какой объект ты имеешь в виду.",
        options: resolution.candidates.slice(0, 3).map((candidate, index) => ({
          optionId: "target-" + (index + 1),
          label: candidate.name,
        })),
      }),
      framed: {
        slot: "target",
        intent,
        revision: { worldTime: snapshot.time, eventNumber: snapshot.eventNumber },
      },
    };
  }
  // A named person who is known but not present here is not an unknown
  // target: the player named a real referent, so rephrasing is not the
  // answer. This is a cost-0 action rejection with no Domain Event
  // (ADR-0039 §2), persisted as an `action_rejection` turn.
  if (verb === "approach") {
    const movement = resolveMovementTarget({ operation: "approach", target: { raw: target } }, snapshot);
    if (movement.kind === "unavailable_contact") {
      return {
        response: json({
          ok: true,
          status: "action_rejection",
          reason: "target_not_present",
          responseText: `«${movement.name}» сейчас не рядом.`,
        }),
      };
    }
    if (movement.kind === "ambiguous") {
      return {
        response: json({
          ok: true,
          status: "clarification",
          question: "Уточни, куда именно ты хочешь пройти.",
          options: movement.candidates.slice(0, 3).map((label, index) => ({ optionId: "route-" + (index + 1), label })),
        }),
      };
    }
  }
  return {
    response: json({
      ok: true,
      status: "clarification",
      question: unknownObservedTarget(target).question,
      options: [{ optionId: "rephrase", label: "Уточнить цель" }],
    }),
  };
}
/**
 * Stage 4 item 1: a confirmed mention for an accepted deterministic action.
 * The target surface is bound to the scene table, so the next replica can bind
 * a pronoun ("осмотрю её") to the same referent. No scene match means no
 * mention — never an invented one. Pure read-side.
 */
function sceneFocusForSurface(
  raw: string | undefined,
  events: readonly DomainEvent[],
  world: ReturnType<WorldRuntime["projection"]["getSnapshot"]>,
  role: ValidatedConversationReferent["kind"],
): readonly ValidatedConversationReferent[] {
  const surface = raw?.trim();
  if (!surface) return [];
  const sceneSnapshot = buildMasterTurnSceneContext(events, world);
  const scene = sceneSnapshot.context;
  const entries = [
    ...scene.visibleObjects.map((entry) => ({ observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs })),
    ...scene.knownPeople.map((entry) => ({ observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs, addressForms: entry.portrait?.addressForms ?? [] })),
    ...scene.accessibleItems.map((entry) => ({ observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs })),
    ...scene.knownRoutes.map((entry) => ({ observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs })),
  ];
  const bound = bindSceneSurface(surface, entries);
  if (bound.status !== "unique") return [];
  return [Object.freeze({
    observerRef: bound.entry.observerRef,
    surface: bound.entry.label,
    kind: role,
  })];
}

function deterministicActionFocus(
  intent: { readonly type: string; readonly target?: { readonly raw?: string } | undefined; readonly destination?: { readonly raw?: string } | undefined },
  events: readonly DomainEvent[],
  world: ReturnType<WorldRuntime["projection"]["getSnapshot"]>,
): readonly ValidatedConversationReferent[] {
  return sceneFocusForSurface(
    intent.type === "JourneyIntent" ? intent.destination?.raw : intent.target?.raw,
    events,
    world,
    intent.type === "JourneyIntent" ? "destination" : "target",
  );
}

/**
 * A focused question's own referent (full-master Stage 4): "что за ограда?"
 * records the object it names, so a deterministic question leaves the same
 * semantic hook an accepted plan does. Unbound surfaces record nothing.
 */
function deterministicInquiryFocus(
  surface: string | undefined,
  events: readonly DomainEvent[],
  world: ReturnType<WorldRuntime["projection"]["getSnapshot"]>,
): readonly ValidatedConversationReferent[] {
  return sceneFocusForSurface(surface, events, world, "target");
}

/**
 * A stated goal in the player's own replica (full-master Stage 4, item 2): an
 * intention ("хочу найти старое русло") is recorded as the active goal, an
 * interpretation the master may follow — never a world fact. Only explicit
 * goal markers count, so a plain action ("осматриваюсь") records no goal.
 */
const GOAL_MARKERS = /(?:^|\s)(?:хочу|хотел бы|хотела бы|намерен|намерена|мечтаю|стремлюсь|моя цель|цель)(?![а-яё])/iu;

function deterministicGoal(playerText: string): string | null {
  const text = playerText.trim();
  if (text.length === 0) return null;
  return GOAL_MARKERS.test(text) ? text : null;
}

export async function runCommandCycleForRuntime(
  runtime: WorldRuntime,
  input: string,
  idempotencyKey: string,
  resolvedIntent?: ExecutableIntent,
  memory?: {
    readonly continuationLink?: PendingClarificationLink | null | undefined;
  },
): Promise<{ events: DomainEvent[]; tickEvents: DomainEvent[]; position: unknown; diagnostics: ReturnType<typeof buildCommandDiagnostics> } | CommandCycleClarification> {
  if (runtime.processedKeys.has(idempotencyKey)) {
    return { response: error("idempotency_conflict", "duplicate idempotencyKey", 409) };
  }

  const parsed = resolvedIntent ?? parseIntent(input);
  if (parsed.type !== "ActionIntentCommand" && parsed.type !== "InteractionCommand" && parsed.type !== "JourneyIntent") {
    return { response: error("parse_error", "Could not understand input", 400) };
  }
  const structural = validateActionProposal(parsed);
  if (!structural.ok) {
    return {
      response: json({
        ok: true,
        status: "clarification",
        question: structural.clarification,
        options: [{ optionId: "rephrase", label: "Переформулировать действие" }],
      }),
    };
  }
  const resourceIntent = resolveResourceExtractionIntent(runtime, parsed);
  if (!resourceIntent) {
    const preflight = preflightIntentTarget(runtime, parsed);
    if (preflight) return preflight;
  }
  const commandIntent = resourceIntent ?? parsed;

  const worldTimeBefore = runtime.projection.getSnapshot().time;
  const preEvents = runtime.bus.query();
  const timeWorld = {
    time: worldTimeBefore,
    eventNumber: runtime.projection.getSnapshot().eventNumber,
    activeJourneyId: runtime.projection.getSnapshot().activeJourneyId,
  };
  const timePlan = planCommandTime(commandIntent, timeWorld);
  const targetKind = movementTargetKind(commandIntent, runtime.projection.getSnapshot());
  const ts = timePlan.eventTimestamp;
  const correlationId = commandCorrelationId(timePlan, timeWorld);
  const firstEvent = worldHandleCommand(commandIntent, correlationId, ts);
  const tickEvent: DomainEvent = {
    eventId: commandEventId(`tick-${ts}`, "TickPassed"),
    type: "TickPassed",
    schemaVersion: 1,
    payload: { delta: 1 },
    timestamp: ts,
    correlationId: `tick-${ts}`,
    causationId: null,
  };

  const options: ProcessOptions<ReturnType<WorldRuntime["projection"]["getSnapshot"]>> = {
    prepareCommitContext: (stagedEvents, projectedWorld) => {
      // Stage 4 item 1: persist a confirmed mention for an accepted
      // deterministic action (bound against the POST-command scene, so a
      // freshly observed target is mentionable) so the next replica can bind a
      // pronoun to the same referent.
      const actionFocus = deterministicActionFocus(commandIntent, [...preEvents, ...stagedEvents], projectedWorld);
      const goal = deterministicGoal(input);
      return {
        idempotencyKey,
        requestKind: "command",
        correlationId,
        requestHash: conversationRequestHash(input),
        worldTimeBefore,
        worldTimeAfter: projectedWorld.time,
        conversationTurn: buildActionConversationTurn({
          worldId: runtime.worldId,
          correlationId,
          idempotencyKey,
          playerText: input,
          worldTimeBefore,
          stagedEvents,
          projectedWorld,
          ...(memory?.continuationLink || actionFocus.length > 0 || goal !== null ? {
            contextMetadata: buildTurnMemoryMetadata({
              focus: actionFocus,
              ...(goal !== null ? { goal } : {}),
              ...(memory?.continuationLink ? { continuationLink: memory.continuationLink } : {}),
            }),
          } : {}),
        }),
      };
    },
  };

  const rootEvents = timePlan.emitTickPassed ? [firstEvent, tickEvent] : [firstEvent];
  const { committed } = runtime.engine.processSequence(rootEvents, {
    ...options,
    // Dice are derived after CriticalCheckRequested has been processed, but
    // remain in the same durable batch as the command and its TickPassed.
    deriveEvents: (staged) => staged
      .filter((event) => event.type === "CriticalCheckRequested" && event.correlationId === correlationId)
      .map((event) => rollCriticalCheck(event)),
  });
  runtime.processedKeys.add(idempotencyKey);

  const commandEvents = committed.filter((e) => e.correlationId === correlationId);
  const tickEvents = committed.filter((e) => e.correlationId === `tick-${ts}`);
  // Trusted command-outcome diagnostics (ADR-0039, T6): the same pure
  // descriptor the Master Turn executor emits, so both paths agree. Never part
  // of the player DTO.
  const diagnostics = buildCommandDiagnostics({
    plan: timePlan,
    worldTimeBefore,
    worldTimeAfter: runtime.projection.getSnapshot().time,
    tickPassedCount: committed.filter((e) => e.type === "TickPassed").length,
    targetKind,
    events: committed,
  });
  emitCommandOutcome(runtime.diagnostics, diagnostics, { correlationId, phase: "execution" });
  return { events: commandEvents, tickEvents, position: { ...runtime.projection.getSnapshot().player }, diagnostics };
}

/**
 * Executes a validated Master Turn plan inside the world queue.
 * LLM already ran outside; here only capture/revalidate/commit.
 * World-changing turns commit Events + ConversationTurn atomically via the
 * executor commit hook; read-only turns persist a single transcript row.
 */
/**
 * Executes the one bounded reading round for a question plan against the
 * snapshot actually being answered from (semantic-question-plan T3): scene,
 * narrative and transcript are all built from the SAME events/world pair,
 * so a portrait can never mix with presence from another scene. Returns
 * null when the read-side context cannot be built — the turn itself must
 * not fail because a reading did.
 */
function executePlanQuestionRound(
  runtime: WorldRuntime,
  spec: QuestionRoundSpec,
  params: {
    readonly events: ReturnType<WorldRuntime["bus"]["query"]>;
    readonly world: ReadonlyWorld;
    readonly record: ReturnType<WorldRuntime["store"]["getWorldRecord"]> | null;
    readonly profile: ReturnType<WorldRuntime["store"]["getCharacterProfile"]> | null;
  },
): QuestionReadingRound | null {
  try {
    const scene = buildMasterTurnSceneContext(params.events, params.world);
    const narrative = buildNarrativeAdapterContext(params.events, params.world, {
      profile: params.profile,
      characterName: params.record?.characterName ?? null,
      entrypoint: params.record?.entrypointId ? getRegionEntrypoint(params.record.entrypointId) : null,
      presentation: null,
      openingWindow: false,
    });
    const turns = runtime.store.listRecentConversationTurns(runtime.worldId, { limit: 30 });
    const conversation = buildMasterConversationContext(turns, runtime.worldId);
    const transcript = conversation.lastTurns.map((entry) => ({ role: entry.speaker, text: entry.text }));
    return executeQuestionReadingRound(spec, {
      scene,
      revision: { worldTime: params.world.time, eventNumber: params.world.eventNumber },
      narrative,
      transcript,
    });
  } catch {
    return null;
  }
}

/** Scope mixed prose to this action and the exact post-action answer plan. */
function mixedClosedNarration(
  input: string,
  outcome: string,
  answerPlan: AnswerPlan,
  deterministicText: string,
): ClosedTurnNarration | undefined {
  const verbatim = [...new Set([
    ...answerPlan.parts.flatMap((part) =>
      part.gapStatement && answerPlan.statements.includes(part.gapStatement) ? [part.gapStatement] : []),
    ...(answerPlan.narrowClarification ? [answerPlan.narrowClarification] : []),
  ])];
  const exactLines = [outcome, ...verbatim];
  const mandatory = [...new Set([
    ...exactLines,
    ...answerPlan.parts.flatMap((part) => part.facts.map((fact) => fact.content)),
  ])];
  // Never pass prose removed by the deterministic composer to the model.
  const canonicalText = deterministicText.replace(/\s+/gu, " ");
  if (mandatory.some((line) => !canonicalText.includes(line.replace(/\s+/gu, " ")))) return undefined;
  const allowed = buildAllowedNarrativeFacts({
    question: input,
    answerPlan,
    mandatory,
    extraFacts: exactLines.map((content) => ({
      content,
      provenance: "observation" as const,
      assertion: "observed" as const,
    })),
  });
  if (!allowed.coverageComplete || allowed.facts.some((fact) => !fact.available)
    || allowed.mandatory.some((line) => !allowed.facts.some((fact) => fact.content === line))) return undefined;
  return { allowed, verbatim };
}

async function runValidatedMasterTurnResponse(
  runtime: WorldRuntime,
  input: string,
  idempotencyKey: string,
  plan: ValidatedMasterTurnPlan,
  scene: MasterTurnSceneSnapshot,
  setNarration: (turn: NarrationTurn | null) => void,
  memory?: {
    readonly pendingClarificationSeq?: number | null | undefined;
    readonly pendingLink?: PendingClarificationLink | null | undefined;
  },
  questionRound?: QuestionRoundSpec | null,
): Promise<JsonResponse> {
  if (runtime.processedKeys.has(idempotencyKey)) {
    return error("idempotency_conflict", "duplicate idempotencyKey", 409);
  }
  // A gateway-resolved frame overrides the proposal relation: the turn
  // answers the pending question no matter what the model reported.
  const planMemoryInput: TurnMemoryInput = {
    focus: plan.focus,
    goal: plan.goal ?? null,
    relation: plan.conversationRelation ?? null,
    pendingClarificationSeq: memory?.pendingClarificationSeq ?? null,
    ...(memory?.pendingLink ? { continuationLink: memory.pendingLink } : {}),
  };
  const planMemory = buildTurnMemoryMetadata(planMemoryInput);

  if (!plan.execution) {
    if (plan.kind === "meta" && plan.metaInquiry) {
      const turns = runtime.store.listRecentConversationTurns(runtime.worldId, { limit: 10 });
      const conversation = buildMasterConversationContext(turns, runtime.worldId);
      const answer = answerMetaRequest(plan.metaInquiry.operation, { recentTurns: conversation.recentTurns });
      const conversationTurn = persistReadSideTurn(runtime, input, idempotencyKey, "meta", "meta_answer", answer.text, planMemory);
      const events = runtime.bus.query();
      const world = runtime.projection.getSnapshot();
      const knowledge = buildPlayerKnowledgePresentation(events, world, buildBeliefModel(events, world), { startup: true, maxEntries: 3 });
      return json({ ok: true, status: "meta", meta: { operation: plan.metaInquiry.operation, answer: answer.text }, conversationTurn, knowledge, masterTurn: masterTurnFromTurn(runtime, idempotencyKey, conversationTurn, { kind: "meta_answer", deterministicText: answer.text }, false) });
    }
    const inquiryRequests = plan.postActionInquiries;
    if (inquiryRequests.length === 0 && !questionRound) {
      return withClarificationConversation(runtime, input, idempotencyKey, json({ ok: true, status: "clarification", question: "Уточни, что именно ты хочешь узнать.", options: [{ optionId: "rephrase", label: "Уточнить вопрос" }] }));
    }
    const events = runtime.bus.query();
    const world = runtime.projection.getSnapshot();
    const record = runtime.store.getWorldRecord(runtime.worldId);
    const profile = record?.characterId ? runtime.store.getCharacterProfile(record.characterId) : null;
    const shell = buildGameShellSnapshot(events, world, profile, runtime.worldId, buildGuidanceContext(runtime));
    const background = buildBackgroundNarrativeContext(events, world, profile);
    const sceneSnapshot = buildMasterTurnSceneContext(events, world);
    const scene = sceneSnapshot.context;
    const inquiries = inquiryRequests.map((inquiryRequest) => buildInquiryAnswer(inquiryRequest, { shell, background, scene, arrivalReason: arrivalReasonForProfile(profile) }));
    // One bounded reading round on THIS snapshot (semantic-question-plan T3):
    // a read-only plan executes nothing, so interpretation and answer read
    // the same consistent state.
    const questionReadings = questionRound
      ? executePlanQuestionRound(runtime, questionRound, { events, world, record, profile })
      : null;
    // T4 answer assembly: the deterministic answer must already cover every
    // question part — covered parts state their facts, gaps state the closed
    // gap template, and exactly one ambiguous part asks one narrow question
    // instead of guessing. Composer prose replaces this bubble afterwards.
    const answerPlan = questionReadings ? buildAnswerPlan({ readings: questionReadings }) : null;
    const answer = composeMasterTurnResponse({
      kind: "inquiry",
      actionPresentation: null,
      inquiryAnswers: [...inquiries.map((entry) => entry.answer), ...(answerPlan?.statements ?? []),
        ...(answerPlan?.narrowClarification ? [answerPlan.narrowClarification] : [])].map((text) => ({ text })),
      speechReaction: null,
      metaAnswer: null,
      deferredClauses: [],
      clarification: null,
    });
    if (answer.kind !== "inquiry_answer") {
      return withClarificationConversation(runtime, input, idempotencyKey, json({
        ok: true, status: "clarification", question: "Не удалось получить наблюдения для этого вопроса. Что именно ты хочешь узнать?",
        options: [{ optionId: "rephrase", label: "Уточнить вопрос" }],
      }));
    }
    const answerText = answer.text;
    // T5 memory capture: the SHOWN answer's confirmed subjects, group links
    // and ordered lists ride the same turn metadata as the player-side focus.
    const shown = collectShownAnswerMemory({ questionReadings, inquiries, scene, references: sceneSnapshot.references });
    const answerMemory = buildTurnMemoryMetadata({
      ...planMemoryInput,
      shownSubjects: shown.shownSubjects,
      shownLists: shown.shownLists,
      shownGroups: shown.shownGroups,
    });
    const conversationTurn = persistReadSideTurn(runtime, input, idempotencyKey, "inquiry", "inquiry_answer", answerText, answerMemory);
    // Model-proposed inquiries share the deterministic read-side narration
    // lifecycle, or the plan path would stay `not_requested` forever.
    const scheduled = scheduleAnswerNarration(runtime, input, answerText, "inquiry_answer", conversationTurn.correlationId,
      buildInquiryAllowedFacts({ input, events, world, record, profile, scene, answer: answerText, answerPlan }),
      shown.shownSubjects.length > 0 || shown.shownLists.length > 0 || shown.shownGroups.length > 0);
    const knowledge = buildPlayerKnowledgePresentation(events, world, buildBeliefModel(events, world), { startup: true, maxEntries: 3 });
    const playerInquiries = inquiries.map(toPlayerFacingInquiryAnswer);
    return json({
      ok: true,
      status: "inquiry",
      inquiries: playerInquiries,
      inquiry: playerInquiries[0],
      ...(questionReadings ? {
        questionReadings: {
          revision: questionReadings.revision,
          coveredParts: questionReadings.coveredParts,
          results: toPlayerFacingQuestionReadingResults(questionReadings.results),
        },
      } : {}),
      conversationTurn: { ...conversationTurn, narrationState: scheduled ? "pending" : "not_requested" },
      knowledge,
      masterTurn: masterTurnFromTurn(runtime, idempotencyKey, conversationTurn, { kind: "inquiry_answer", deterministicText: conversationTurn.responseText }, scheduled),
    });
  }

  const worldTimeBefore = runtime.projection.getSnapshot().time;
  const record = runtime.store.getWorldRecord(runtime.worldId);
  const profile = record?.characterId ? runtime.store.getCharacterProfile(record.characterId) : null;
  const characterProfile = profile
    ? { display_name: profile.display_name, wound: profile.wound, promise: profile.promise, principle: profile.principle, background_id: profile.background_id }
    : null;
  const profileRef = profile ? { background_id: profile.background_id } : null;
  const postInquiries = plan.postActionInquiries;
  const deferred = plan.deferredClauses;
  const kind = plan.kind;
  const mixedQuestion = kind === "mixed" ? questionRound : null;
  const mixedDraft: { readings: QuestionReadingRound | null; narration?: ClosedTurnNarration } = { readings: null };

  // Parity (ADR-0039 §2): a model-proposed action passes the SAME
  // pre-execution target preflight as the deterministic path, so an absent
  // contact or an ambiguous route cannot diverge by entry point.
  const planIntent = plan.execution?.intent;
  if (planIntent) {
    const preflight = preflightIntentTarget(runtime, planIntent);
    if (preflight) {
      const preflightStatus = JSON.parse(preflight.response.body).status;
      if (preflightStatus === "clarification")
        return withClarificationConversation(runtime, input, idempotencyKey, preflight.response, preflight.framed ? { framed: preflight.framed } : undefined);
      if (preflightStatus === "action_rejection")
        return withActionRejectionConversation(runtime, input, idempotencyKey, preflight.response);
    }
  }

  let result: ReturnType<typeof executeMasterTurnPlan>;
  try {
    result = executeMasterTurnPlan(plan, scene, {
      engine: runtime.engine,
      projection: runtime.projection,
      events: runtime.bus.query(),
      worldId: runtime.worldId,
      diagnostics: runtime.diagnostics,
      commit: {
        idempotencyKey,
        buildDraft: (staged, projectedWorld, preEvents) => {
          const draftCorrelation = staged.find((event) => event.correlationId.startsWith("cmd-"))?.correlationId
            ?? staged[staged.length - 1]?.correlationId
            ?? `cmd-${projectedWorld.time}`;
          if (kind === "mixed") {
            mixedDraft.readings = mixedQuestion
              ? executePlanQuestionRound(runtime, mixedQuestion, {
                events: [...preEvents, ...staged],
                world: projectedWorld,
                record,
                profile,
              })
              : null;
            const answerPlan = mixedDraft.readings ? buildAnswerPlan({ readings: mixedDraft.readings }) : null;
            const questionStatements = answerPlan
              ? [...answerPlan.statements, ...(answerPlan.narrowClarification ? [answerPlan.narrowClarification] : [])]
              : mixedQuestion ? [ANSWER_GAP_STATEMENT] : [];
            const draft = buildMixedConversationTurn({
              worldId: runtime.worldId,
              correlationId: draftCorrelation,
              idempotencyKey,
              playerText: input,
              worldTimeBefore,
              preEvents,
              stagedEvents: staged,
              projectedWorld,
              profile: profileRef,
              characterProfile,
              inquiries: postInquiries,
              deferred,
              questionStatements,
              contextMetadata: planMemory,
            });
            // Legacy inquiry answers and deferred-clause notes do not have
            // a closed fact mapping here. Keep the full deterministic answer
            // rather than let a prose replacement silently omit them.
            if (answerPlan && postInquiries.length === 0 && deferred.length === 0) {
              const narration = mixedClosedNarration(
                input,
                actionOutcomeText(input, staged, projectedWorld).text,
                answerPlan,
                draft.responseText,
              );
              if (narration) mixedDraft.narration = narration;
            }
            return draft;
          }
          if (kind === "speech") {
            return buildSpeechConversationTurn({
              worldId: runtime.worldId,
              correlationId: draftCorrelation,
              idempotencyKey,
              playerText: input,
              worldTimeBefore,
              stagedEvents: staged,
              projectedWorld,
              contextMetadata: planMemory,
            });
          }
          return buildActionConversationTurn({
            worldId: runtime.worldId,
            correlationId: draftCorrelation,
            idempotencyKey,
            playerText: input,
            worldTimeBefore,
            stagedEvents: staged,
            projectedWorld,
            contextMetadata: planMemory,
          });
        },
      },
    });
  } catch (err) {
    if (err instanceof Error && err.name === "DuplicateRequestError") {
      return error("idempotency_conflict", "duplicate idempotencyKey", 409);
    }
    throw err;
  }

  if (result.status === "stale") {
    return withClarificationConversation(runtime, input, idempotencyKey, json({ ok: true, status: "clarification", question: result.question, options: result.options }));
  }

  runtime.processedKeys.add(idempotencyKey);
  const allEvents = [...result.commandEvents, ...result.tickEvents];
  const worldAfter = runtime.projection.getSnapshot();
  const pres = selectTurnPresentation(allEvents, worldAfter);
  const guidance = buildGuidance(runtime);
  const shellDelta = buildShellDelta(runtime.bus.query(), worldAfter, buildGuidanceContext(runtime));
  const { journal: observerThreads, delta: observerThreadDelta } = buildObserverThreadsForRuntime(runtime);
  // One bounded reading round AFTER execution on the final snapshot
  // (semantic-question-plan T3 §8): a question about a result reads the
  // world that result produced; a rejected action leaves the scene
  // unchanged, so descriptive parts still read one consistent state. The
  // stale-revalidation branch above already returned before this point.
  const questionReadings = mixedQuestion ? mixedDraft.readings : questionRound
    ? executePlanQuestionRound(runtime, questionRound, { events: runtime.bus.query(), world: worldAfter, record, profile })
    : null;
  const conversationTurn = runtime.store.getConversationTurn(runtime.worldId, idempotencyKey);
  const correlationId = result.commandEvents[0]?.correlationId ?? result.tickEvents[0]?.correlationId;
  // Only a proved closed fact set may decorate a mixed response. The
  // ordinary action prompt cannot see its other answer/deferred parts.
  const narrationPending = runtime.router !== null && (kind !== "mixed" || mixedDraft.narration !== undefined);
  if (narrationPending) {
    const narrativeContext = mixedQuestion ? undefined
      : buildNarrationContext(runtime, pres, runtime.bus.query(), worldAfter, false, correlationId);
    setNarration({
      input, pres, narrativeContext,
      ...(correlationId ? { correlationId } : {}),
      ...(mixedDraft.narration ? { closedAnswer: mixedDraft.narration } : {}),
    });
  }

  const playerPresentation = toPlayerFacingPresentation(pres);
  const base = {
    ok: true as const,
    state: toPlayerFacingState(serializeWorldStateFromRuntime(runtime)),
    presentation: playerPresentation,
    guidance,
    shellDelta: serializeShellDelta(shellDelta),
    observerThreads,
    observerThreadDelta,
  };
  const baseWithTurn = {
    ...base,
    ...(questionReadings ? {
      questionReadings: {
        revision: questionReadings.revision,
        coveredParts: questionReadings.coveredParts,
        results: toPlayerFacingQuestionReadingResults(questionReadings.results),
      },
    } : {}),
    masterTurn: masterTurnFromTurn(runtime, idempotencyKey,
      conversationTurn ? toConversationTurnDTO(conversationTurn) : null,
      {
        kind: kind === "mixed" ? "mixed_outcome" : kind === "speech" ? "speech_reaction" : "action_outcome",
        deterministicText: playerPresentation.primary?.text ?? "",
      },
      narrationPending),
    ...(conversationTurn ? { conversationTurn: toConversationTurnDTO(conversationTurn) } : {}),
  };
  if (kind === "mixed") {
    return json({
      ...baseWithTurn,
      ...(result.inquiryAnswers.length > 0
        ? {
          inquiryAnswers: result.inquiryAnswers.map((entry) => ({ queryId: entry.queryId, answer: entry.answer })),
          inquiryAnswer: { queryId: result.inquiryAnswers[0]!.queryId, answer: result.inquiryAnswers[0]!.answer },
        }
        : {}),
      ...(result.deferred.length > 0 ? { deferred: result.deferred } : {}),
    });
  }
  return json(baseWithTurn);
}

async function runTicksForRuntime(
  runtime: WorldRuntime,
  count: number,
  idempotencyKey: string,
  options: { playerOffline: boolean },
  requestHash: string,
  conversation?: { playerText: string },
): Promise<{ tickEvents: DomainEvent[] } | IdempotencyReject> {
  if (!Number.isSafeInteger(count) || count < 1 || count > 100) {
    throw new Error("count must be an integer between 1 and 100");
  }
  if (runtime.processedKeys.has(idempotencyKey)) {
    return { type: "IdempotencyReject", reason: "duplicate command", idempotencyKey };
  }

  const startTs = runtime.projection.getSnapshot().time;
  const rootEvents: DomainEvent[] = [];
  for (let i = 0; i < count; i++) {
    const ts = startTs + 1 + i;
    rootEvents.push({
      eventId: commandEventId(`tick-${ts}`, "TickPassed"),
      type: "TickPassed",
      schemaVersion: 1,
      payload: { delta: 1, ...(options.playerOffline ? { playerOffline: true } : {}) },
      timestamp: ts,
      correlationId: `tick-${ts}`,
      causationId: null,
    });
  }

  const correlationId = `wait-${startTs + 1}`;
  const options2: ProcessOptions<ReturnType<WorldRuntime["projection"]["getSnapshot"]>> = conversation
    ? {
        prepareCommitContext: (stagedEvents, projectedWorld) => ({
          idempotencyKey,
          requestKind: "wait",
          correlationId,
          requestHash,
          worldTimeBefore: startTs,
          worldTimeAfter: projectedWorld.time,
          conversationTurn: buildActionConversationTurn({
            worldId: runtime.worldId,
            correlationId,
            idempotencyKey,
            playerText: conversation.playerText,
            worldTimeBefore: startTs,
            stagedEvents,
            projectedWorld,
          }),
        }),
      }
    : {
        commitContext: {
          idempotencyKey,
          requestKind: "wait",
          correlationId,
          requestHash,
          worldTimeBefore: startTs,
          worldTimeAfter: startTs + count,
        } as CommitContext,
      };

  try {
    const { committed } = runtime.engine.processSequence(rootEvents, options2);
    runtime.processedKeys.add(idempotencyKey);
    return { tickEvents: committed };
  } catch (err) {
    throw err;
  }
}
