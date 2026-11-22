import { createHash } from "node:crypto";
import { narrationHandle } from "./identity.js";
import { masterTurnKey } from "./master-turn.js";
import type { DomainEvent } from "@skald/event-bus";
import {
  actionFallbackText,
  buildBackgroundNarrativeContext,
  buildGameShellSnapshot,
  buildInquiryAnswer,
  arrivalReasonForProfile,
  buildMasterTurnSceneContext,
  isGenericActionFallback,
  localizedPlayerText,
  selectTurnPresentation,
} from "@skald/world";
import type { ReadonlyWorld } from "@skald/world";
import type { InquiryRequest, TurnConversationRelation } from "@skald/intent-parser";
import { composeMasterTurnResponse } from "./master-turn-response.js";
import type { DeferredClause } from "../runtime/master-turn-validator.js";
import type {
  ConversationContinuationRelation,
  ConversationInputClass,
  ConversationMemoryClarificationOption,
  ConversationMemoryMention,
  ConversationMemoryIdentity,
  ConversationMemoryMetadataV1,
  ConversationMemoryShownGroup,
  ConversationMemoryShownList,
  ConversationResponseKind,
  ConversationTurn,
  ConversationTurnDraft,
  ConversationTurnRecord,
  FramedClarification,
} from "./types.js";

/**
 * True for turns that change the world: their idempotency keys replay as
 * duplicate_request instead of a read-side replay. Legacy speech actions
 * mutate through communicate; a persisted zero-time pure conversation does
 * not. Omit turn times only for legacy classification-only callers.
 */
export function isWorldChangingTurn(
  inputClass: ConversationInputClass,
  turn?: { readonly worldTimeBefore: number; readonly worldTimeAfter: number },
): boolean {
  // Legacy speech actions still change the world; a pure conversation is
  // stored using the same speech vocabulary, but has no time or Events.
  return inputClass === "action" || inputClass === "mixed"
    || (inputClass === "speech" && (!turn || turn.worldTimeAfter !== turn.worldTimeBefore));
}

/** Stable hash used to reject re-use of an idempotency key with other text. */
export function conversationRequestHash(playerText: string): string {
  return createHash("sha256").update(JSON.stringify({ playerText })).digest("hex");
}

export function conversationCorrelationId(idempotencyKey: string): string {
  return `conversation:${idempotencyKey}`;
}

/** Shared outcome prose for action turns: presentation text or a deterministic fallback. */
export function actionOutcomeText(
  playerText: string,
  stagedEvents: readonly DomainEvent[],
  projectedWorld: ReadonlyWorld,
): { readonly text: string; readonly rejected: boolean; readonly responseCorrelationId?: string } {
  const presentation = selectTurnPresentation(stagedEvents, projectedWorld);
  const response = presentation.response;
  const rejected = response?.kind === "action_rejection";
  const candidateText = response?.text ?? presentation.primary?.text;
  const text = candidateText && !isGenericActionFallback(candidateText)
    ? candidateText
    : actionFallbackText(playerText, rejected ? "rejection" : "outcome");
  const responseEventIds = new Set(response?.sourceEventIds ?? []);
  const responseCorrelations = [...new Set(stagedEvents
    .filter((event) => responseEventIds.has(event.eventId))
    .map((event) => event.correlationId))];
  return {
    text,
    rejected,
    ...(responseCorrelations.length === 1 ? { responseCorrelationId: responseCorrelations[0] } : {}),
  };
}

/**
 * Observer-safe continuation line (plan_9 §10 fourth part), appended by
 * ensureGameMomentum only when the deterministic prose does not already
 * move the game. Absent by default so legacy callers keep byte-identical
 * output.
 */
type ContinuationHint = string | null | undefined;

export function buildActionConversationTurn(params: {
  worldId: string;
  correlationId: string;
  idempotencyKey: string;
  playerText: string;
  worldTimeBefore: number;
  stagedEvents: readonly DomainEvent[];
  projectedWorld: ReadonlyWorld;
  continuationHint?: ContinuationHint;
  contextMetadata?: ConversationMemoryMetadataV1 | null | undefined;
}): ConversationTurnDraft {
  const outcome = actionOutcomeText(params.playerText, params.stagedEvents, params.projectedWorld);
  const response = composeMasterTurnResponse({
    kind: "action", actionPresentation: outcome, inquiryAnswers: [], speechReaction: null,
    metaAnswer: null, deferredClauses: [], clarification: null, continuationHint: params.continuationHint,
  });
  // Pair the transcript with the event(s) that produced its selected answer.
  // A wait request may contain both a root command event and a derived tick;
  // the journal uses the response source, so preferring the request root here
  // would give the transcript and journal different narration handles.
  const correlationId = outcome.responseCorrelationId
    ?? (params.stagedEvents.some((event) => event.correlationId === params.correlationId)
      ? params.correlationId
      : params.stagedEvents[params.stagedEvents.length - 1]?.correlationId ?? params.correlationId);
  return {
    worldId: params.worldId,
    correlationId,
    idempotencyKey: params.idempotencyKey,
    requestHash: conversationRequestHash(params.playerText),
    playerText: params.playerText,
    inputClass: "action",
    worldTimeBefore: params.worldTimeBefore,
    worldTimeAfter: params.projectedWorld.time,
    responseKind: response.kind,
    responseText: response.text,
    contextMetadata: params.contextMetadata ?? null,
  };
}

export function buildSpeechConversationTurn(params: {
  worldId: string;
  correlationId: string;
  idempotencyKey: string;
  playerText: string;
  worldTimeBefore: number;
  stagedEvents: readonly DomainEvent[];
  projectedWorld: ReadonlyWorld;
  continuationHint?: ContinuationHint;
  contextMetadata?: ConversationMemoryMetadataV1 | null | undefined;
}): ConversationTurnDraft {
  const outcome = actionOutcomeText(params.playerText, params.stagedEvents, params.projectedWorld);
  const response = composeMasterTurnResponse({
    kind: "speech", actionPresentation: null, inquiryAnswers: [], speechReaction: outcome,
    metaAnswer: null, deferredClauses: [], clarification: null, continuationHint: params.continuationHint,
  });
  const correlationId = outcome.responseCorrelationId
    ?? (params.stagedEvents.some((event) => event.correlationId === params.correlationId)
      ? params.correlationId
      : params.stagedEvents[params.stagedEvents.length - 1]?.correlationId ?? params.correlationId);
  return {
    worldId: params.worldId,
    correlationId,
    idempotencyKey: params.idempotencyKey,
    requestHash: conversationRequestHash(params.playerText),
    playerText: params.playerText,
    inputClass: "speech",
    worldTimeBefore: params.worldTimeBefore,
    worldTimeAfter: params.projectedWorld.time,
    responseKind: response.kind,
    responseText: response.text,
    contextMetadata: params.contextMetadata ?? null,
  };
}

export function buildReadSideConversationTurn(params: {
  worldId: string;
  idempotencyKey: string;
  playerText: string;
  inputClass: Exclude<ConversationInputClass, "mixed">;
  responseKind: Exclude<ConversationResponseKind, "action_outcome" | "mixed_outcome">;
  responseText: string;
  worldTime: number;
  contextMetadata?: ConversationMemoryMetadataV1 | null | undefined;
}): ConversationTurnDraft {
  return {
    worldId: params.worldId,
    correlationId: conversationCorrelationId(params.idempotencyKey),
    idempotencyKey: params.idempotencyKey,
    requestHash: conversationRequestHash(params.playerText),
    playerText: params.playerText,
    inputClass: params.inputClass,
    worldTimeBefore: params.worldTime,
    worldTimeAfter: params.worldTime,
    responseKind: params.responseKind,
    responseText: params.responseText,
    contextMetadata: params.contextMetadata ?? null,
  };
}

/**
 * Builds the single durable turn for a mixed replica: the full player text
 * plus one combined Master answer (primary outcome, every post-action
 * inquiry answer, deferred note). The draft is meant for the same durable
 * commit as the staged Events: pass the returned closure as
 * prepareCommitContext so Events and transcript commit atomically. Player
 * text never becomes an Event; inquiries are answered from the post-action
 * snapshot only.
 */
export function buildMixedConversationTurn(params: {
  worldId: string;
  correlationId: string;
  idempotencyKey: string;
  playerText: string;
  worldTimeBefore: number;
  /** Committed log before this turn; the inquiry reads pre-events plus staged. */
  preEvents: readonly DomainEvent[];
  stagedEvents: readonly DomainEvent[];
  projectedWorld: ReadonlyWorld;
  profile: { readonly background_id?: string | null } | null;
  characterProfile: {
    readonly display_name: string;
    readonly wound: string;
    readonly promise: string;
    readonly principle: string;
    readonly background_id?: string | null;
  } | null;
  inquiries: readonly InquiryRequest[];
  deferred: readonly DeferredClause[];
  /** Semantic question parts already read from the staged post-action snapshot. */
  questionStatements?: readonly string[] | undefined;
  continuationHint?: ContinuationHint;
  contextMetadata?: ConversationMemoryMetadataV1 | null | undefined;
}): ConversationTurnDraft {
  const outcome = actionOutcomeText(params.playerText, params.stagedEvents, params.projectedWorld);
  const inquiryTexts: string[] = [];
  if (params.inquiries.length > 0) {
    const postEvents = [...params.preEvents, ...params.stagedEvents];
    const shell = buildGameShellSnapshot(postEvents, params.projectedWorld, params.characterProfile, params.worldId, undefined);
    const background = buildBackgroundNarrativeContext(postEvents, params.projectedWorld, params.profile);
    // Same observer-safe scene the executor used, so the persisted answer and
    // the response's inquiryAnswers stay identical (including present objects
    // and people).
    const scene = buildMasterTurnSceneContext(postEvents, params.projectedWorld).context;
    for (const inquiry of params.inquiries) {
      inquiryTexts.push(buildInquiryAnswer(inquiry, { shell, background, scene, arrivalReason: arrivalReasonForProfile(params.profile) }).answer);
    }
  }
  const response = composeMasterTurnResponse({
    kind: "mixed",
    actionPresentation: { text: outcome.text, rejected: outcome.rejected },
    inquiryAnswers: [...inquiryTexts, ...(params.questionStatements ?? [])].map((text) => ({ text })),
    speechReaction: null,
    metaAnswer: null,
    deferredClauses: params.deferred,
    clarification: null,
    ...(params.continuationHint ? { continuationHint: params.continuationHint } : {}),
  });
  return {
    worldId: params.worldId,
    correlationId: params.correlationId,
    idempotencyKey: params.idempotencyKey,
    requestHash: conversationRequestHash(params.playerText),
    playerText: params.playerText,
    inputClass: "mixed",
    worldTimeBefore: params.worldTimeBefore,
    worldTimeAfter: params.projectedWorld.time,
    responseKind: "mixed_outcome",
    responseText: response.text,
    contextMetadata: params.contextMetadata ?? null,
  };
}

/**
 * Assembles the read-side memory metadata for one persisted turn (plan_7 §3).
 *
 * Pure and total: validated-plan focus becomes mentions (the observerRef
 * prefix recovers the person/object/route/topic category; a surfaceless
 * destination without a handle falls back to route, anything else without a
 * handle is skipped rather than invented), the stated goal becomes the
 * goal plus its dramatic thread, and the model-reported relation to the
 * pending clarification becomes the continuation link. Returns null when
 * the turn establishes no memory.
 */
export interface TurnMemoryFocus {
  /** Server-only identity of a confirmed scene referent. */
  readonly identity?: ConversationMemoryIdentity;
  readonly observerRef: string | null;
  readonly surface: string;
  readonly kind: "target" | "addressee" | "topic" | "destination";
}

export interface TurnMemoryInput {
  readonly focus?: readonly TurnMemoryFocus[] | undefined;
  readonly goal?: string | null | undefined;
  readonly relation?: TurnConversationRelation | null | undefined;
  readonly pendingClarificationSeq?: number | null | undefined;
  readonly clarification?: {
    readonly question: string;
    readonly options: readonly ConversationMemoryClarificationOption[];
    readonly framed?: FramedClarification | undefined;
  } | null | undefined;
  /**
   * Stored-side continuation link, written verbatim: the gateway-computed
   * resolves verdict for a pending clarification. Wins over the
   * model-side relation mapping when both are present.
   */
  readonly continuationLink?: {
    readonly relation: ConversationContinuationRelation;
    readonly clarificationTurnSeq?: number | undefined;
  } | null | undefined;
  /**
   * Subjects the SHOWN answer confirmed (semantic-question-plan T5):
   * scene labels of the covered question-part subjects, captured from the
   * selected read-side facts — never a re-parse of prose. Recorded with
   * `source: "answer"`, role topic.
   */
  readonly shownSubjects?: readonly TurnMemoryFocus[] | undefined;
  /** Lists the shown answer presented (structured identity, ordered labels). */
  readonly shownLists?: readonly ConversationMemoryShownList[] | undefined;
  /** Groups the shown answer presented (member links as labels). */
  readonly shownGroups?: readonly ConversationMemoryShownGroup[] | undefined;
}

const MEMORY_RELATION_MAP: Record<TurnConversationRelation, ConversationContinuationRelation> = {
  continuation: "continues",
  new_topic: "new_topic",
  cancel_pending: "cancels",
};

function memoryMentionCategory(
  observerRef: string | null,
  kind: TurnMemoryFocus["kind"],
): ConversationMemoryMention["kind"] | null {
  if (observerRef) {
    const prefix = observerRef.split("_")[0];
    if (prefix === "person" || prefix === "object" || prefix === "route" || prefix === "topic") return prefix;
  }
  // A destination without a handle is still a route by construction.
  if (kind === "destination") return "route";
  return null;
}

export function buildTurnMemoryMetadata(input: TurnMemoryInput): ConversationMemoryMetadataV1 | null {
  const mentions: ConversationMemoryMention[] = [];
  for (const entry of input.focus ?? []) {
    if (mentions.length >= 8) break;
    const label = entry.surface.trim();
    if (!label) continue;
    const category = memoryMentionCategory(entry.observerRef, entry.kind);
    if (!category) continue;
    mentions.push({ kind: category, role: entry.kind, label, ...(entry.identity ? { identity: entry.identity } : {}) });
  }
  // T5: confirmed subjects of the SHOWN answer — scene labels from the
  // selected read-side facts, deduplicated against this turn's focus.
  const focusLabels = new Set(mentions.map((mention) => mention.label));
  for (const entry of input.shownSubjects ?? []) {
    if (mentions.length >= 8) break;
    const label = entry.surface.trim();
    if (!label) continue;
    if (focusLabels.has(label)) {
      const index = mentions.findIndex((mention) => mention.label === label);
      if (index >= 0 && entry.identity) mentions[index] = { ...mentions[index]!, source: "answer", identity: entry.identity };
      continue;
    }
    const category = memoryMentionCategory(entry.observerRef, entry.kind);
    if (!category) continue;
    mentions.push({ kind: category, role: "topic", label, source: "answer", ...(entry.identity ? { identity: entry.identity } : {}) });
    focusLabels.add(label);
  }
  const shownLists = (input.shownLists ?? [])
    .map((list) => ({
      listRef: list.listRef,
      members: list.members.map((member) => member.trim()).slice(0, 5),
      ...(list.memberIdentities ? { memberIdentities: list.memberIdentities.slice(0, 5) } : {}),
    }))
    .filter((list) => list.members.length > 0 && list.members.every((member) => member.length > 0))
    .slice(0, 3);
  const shownGroups = (input.shownGroups ?? [])
    .map((group) => ({
      label: group.label.trim(),
      members: group.members.map((member) => member.trim()).slice(0, 5),
      ...(group.memberIdentities ? { memberIdentities: group.memberIdentities.slice(0, 5) } : {}),
    }))
    .filter((group) => group.label.length > 0 && group.members.length > 0 && group.members.every((member) => member.length > 0))
    .slice(0, 3);
  const goal = (input.goal ?? "").trim();
  const clarification = input.clarification;
  const relation = input.relation ?? null;
  const link = input.continuationLink ?? null;
  const framed = clarification?.framed ?? null;
  if (mentions.length === 0 && shownLists.length === 0 && shownGroups.length === 0
    && !goal && !clarification && !relation && !link) return null;
  const seq = input.pendingClarificationSeq !== undefined && input.pendingClarificationSeq !== null
    ? { clarificationTurnSeq: input.pendingClarificationSeq }
    : {};
  const linkSeq = link?.clarificationTurnSeq !== undefined && link?.clarificationTurnSeq !== null
    ? { clarificationTurnSeq: link.clarificationTurnSeq }
    : {};
  return {
    schemaVersion: 1,
    ...(mentions.length > 0 ? { mentions } : {}),
    ...(shownLists.length > 0 ? { shownLists } : {}),
    ...(shownGroups.length > 0 ? { shownGroups } : {}),
    ...(goal ? { goal: { summary: goal.slice(0, 140) } } : {}),
    ...(clarification ? {
      clarification: {
        question: clarification.question,
        options: clarification.options.slice(0, 6).map((option) => ({ ...option })),
        ...(framed ? { framed } : {}),
      },
    } : {}),
    ...(link
      ? { continuation: { relation: link.relation, ...seq, ...linkSeq } }
      : relation ? {
        continuation: {
          relation: MEMORY_RELATION_MAP[relation],
          ...seq,
        },
      } : {}),
    ...(goal ? { dramaticThread: { source: "player_goal" as const, title: goal.slice(0, 140) } } : {}),
  };
}

/** Strip persistence-only requestHash before a player-facing JSON response. */
export function toConversationTurnDTO(turn: ConversationTurnRecord): ConversationTurn & { readonly narrationHandle: string; readonly turnKey: string } {
  const { requestHash: _requestHash, contextMetadata: _contextMetadata, ...publicTurn } = turn;
  // Read-side answers are authored, observer-safe prose. The internal-text
  // filter (which treats any Latin letter as leakage) must not replace them —
  // a Latin character name is not an internal id. World-changing and
  // clarification texts keep the scrub.
  const readSideAnswer = turn.responseKind === "inquiry_answer" || turn.responseKind === "meta_answer";
  const fallback = turn.responseKind === "action_rejection"
    ? "Так действовать сейчас не получится."
    : turn.responseKind === "clarification"
      ? "Уточни, что именно ты хочешь сделать."
      : "Подробности пока неясны.";
  return {
    ...publicTurn,
    responseText: readSideAnswer ? turn.responseText : localizedPlayerText(turn.responseText, fallback),
    narrationHandle: narrationHandle(turn.worldTimeAfter, turn.correlationId),
    turnKey: masterTurnKey(turn.worldId, turn.idempotencyKey),
  };
}
