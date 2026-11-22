/**
 * Bounded Master conversation context (ADR-0028, plan_6 Stage 4, plan_7 transcript memory).
 *
 * A pure read-side builder over stored ConversationTurn rows plus the
 * observer-safe scene: the last replicas, surface-level referent focus, the
 * pending clarification, structured mentions, the player's goal, the
 * dramatic thread and observer-safe knowledge split into facts vs
 * uncertainties. Player text is carried verbatim as untrusted game
 * data — the prompt layer must frame it as data, never as instructions.
 * No Domain Events, no World State, no persistence writes.
 *
 * Memory model (plan_7 §§1,3,4,7):
 * - `recentTurns`/`recentFocus` keep their legacy bounded shapes so the
 *   focus stack and meta answers behave as before; `lastTurns` is the
 *   plan_7 window (<=12 replicas, ~7k chars, shown narration preferred).
 * - Structured memory comes from `conversation_context_json` metadata and
 *   degrades fail-closed to the legacy heuristic when a row has none.
 * - `observerRef` handles are transient: stored option refs and framed
 *   candidates are re-matched against the answer-time scene (and revision)
 *   before any use, and never enter prompts.
 * - Closing rules for clarification live here: explicit continuation links
 *   resolve or abandon the question, a foreign inquiry never closes it, and
 *   a world-changing outcome closes it by the legacy rule.
 */

import { parseIntent, stemRussianToken } from "@skald/intent-parser";
import {
  isGenericActionFallback,
  narrationKey,
  type MasterTurnSceneContext,
  type TurnNarration,
} from "@skald/world";
import type {
  ConversationMemoryClarificationOption,
  ConversationMemoryMentionKind,
  ConversationMemoryIdentity,
  ConversationMemoryShownGroup,
  ConversationMemoryShownList,
  ConversationTurn,
  ConversationTurnRecord,
  FramedClarification,
} from "./types.js";

/** One bounded replica inside the conversation window. */
export interface MasterConversationTurn {
  readonly speaker: "player" | "master";
  readonly text: string;
  readonly turnSeq: number;
}

/** A surface-level referent hint from an accepted action turn. */
export interface ConversationReferent {
  /** Server-only identity, stripped from model and player data. */
  readonly identity?: ConversationMemoryIdentity;
  readonly referentKind?: ConversationMemoryMentionKind;
  readonly kind: "target" | "destination" | "topic" | "addressee";
  readonly surface: string;
  readonly turnSeq: number;
}

/** One plan_7 conversation replica with its stored response kind. */
export interface ConversationMessage {
  readonly speaker: "player" | "master";
  readonly text: string;
  readonly turnSeq: number;
  readonly responseKind?: ConversationTurn["responseKind"] | undefined;
}

/** A structured mention with a transient scene handle (never persisted). */
export interface ConversationMention {
  readonly kind: ConversationMemoryMentionKind;
  readonly role: "target" | "addressee" | "destination" | "topic" | "instrument";
  readonly label: string;
  readonly observerRef?: string | undefined;
  readonly turnSeq: number;
}

/** The player's stated goal: an interpretation, never World State. */
export interface ActivePlayerGoal {
  readonly summary: string;
  readonly originTurnSeq: number;
  readonly relatedMentions: readonly string[];
}

/** Read-side focus: why the master holds this thread now. */
export interface DramaticThread {
  readonly source: "pending_clarification" | "player_goal" | "observed_situation" | "personal_hook";
  readonly title: string;
  readonly originTurnSeq?: number | undefined;
}

/** One observer-safe knowledge line (facts: seen; uncertainties: told/inferred/doubt). */
export interface ConversationKnowledge {
  readonly text: string;
}

/** An unresolved Master question: the latest clarification turn. */
export interface PendingClarification {
  readonly question: string;
  readonly options: readonly ConversationMemoryClarificationOption[];
  readonly turnSeq: number;
  /**
   * The player replica that triggered the question (frame continuity):
   * answering it against this text resolves the pending question.
   * Absent only for rows written before frames existed.
   */
  readonly originalInput?: string | undefined;
  /**
   * Closed structured candidate (review P1): the stored proposal/intent
   * plus its fillable slot and asking revision. Lets an exact answer
   * revalidate without a second model call.
   */
  readonly framed?: FramedClarification | undefined;
}

/** Bounded conversation input for the Master Turn interpreter. */
export interface MasterConversationContext {
  readonly recentTurns: readonly MasterConversationTurn[];
  readonly recentFocus: readonly ConversationReferent[];
  readonly pendingClarification: PendingClarification | null;
  readonly schemaVersion: 1;
  readonly lastTurns: readonly ConversationMessage[];
  readonly currentScene: MasterTurnSceneContext | null;
  readonly recentlyMentionedEntities: readonly ConversationMention[];
  readonly activePlayerGoal: ActivePlayerGoal | null;
  readonly currentDramaticThread: DramaticThread | null;
  readonly knownFacts: readonly ConversationKnowledge[];
  readonly knownUncertainties: readonly ConversationKnowledge[];
  readonly truncated: boolean;
  /**
   * Lists the master showed in remembered answers, newest show first, one
   * entry per `listRef` (T5): an ordinal resolves against this stored list
   * by identity — never against a re-derived scene order.
   */
  readonly rememberedLists: readonly ConversationMemoryShownList[];
  /**
   * Groups the master showed in remembered answers, newest first (T5):
   * member labels and server-only identities; availability is re-checked against the scene
   * at every use.
   */
  readonly rememberedGroups: readonly ConversationMemoryShownGroup[];
}

/** Optional read-side inputs for the plan_7 contract (all default to absent). */
export interface ConversationContextInput {
  /** Ready narrations keyed by narrationKey(worldTime, correlationId). */
  readonly narrations?: ReadonlyMap<number | string, TurnNarration> | undefined;
  /** Current observer-safe scene: knowledge, situation and mention matching. */
  readonly scene?: MasterTurnSceneContext | undefined;
  /** Player's own vow for the personal-hook thread fallback. */
  readonly personalHook?: string | null | undefined;
  /** Rows scanned for clarification/goal; older history stays invisible. */
  readonly scanLimit?: number | undefined;
}

/** Turns per world kept in the legacy window (plan range is 8-12). */
export const MASTER_CONVERSATION_MAX_TURNS = 10;

/** Characters kept per replica. */
export const MASTER_CONVERSATION_MAX_TEXT = 500;

/** Focus hints kept, most recent first. */
export const MASTER_CONVERSATION_MAX_FOCUS = 8;

/** Characters kept per focus surface. */
export const MASTER_CONVERSATION_MAX_SURFACE = 120;

/** Plan_7 window: hard cap on replicas in lastTurns (pending clarification travels in its own field). */
export const CONVERSATION_LAST_TURNS_MAX_MESSAGES = 12;

/**
 * Plan_7 window: total characters across lastTurns. Vacuous under the
 * 500-char replica cap by construction (12×500 < 7000); it guards future
 * cap raises, the count bound engages first today.
 */
export const CONVERSATION_LAST_TURNS_MAX_CHARS = 7000;

/** Rows scanned newest-first for clarification, goal and mentions. */
export const CONVERSATION_SCAN_TURNS = 30;

/** Structured mentions kept, most recent first. */
export const CONVERSATION_MAX_MENTIONS = 8;

/** Knowledge lines kept per side (facts vs uncertainties). */
export const CONVERSATION_MAX_KNOWLEDGE = 8;

/** Characters kept per knowledge line. */
export const CONVERSATION_MAX_KNOWLEDGE_TEXT = 160;

/** Characters kept per dramatic-thread title. */
export const CONVERSATION_MAX_THREAD_TITLE = 140;

/**
 * Legacy technical master texts never enter LLM context: old generic
 * placeholders plus anything leaking interpreter internals. Current natural
 * clarification questions pass through — they carry the pending question.
 */
const TECHNICAL_MASTER_TEXT =
  /unknown|confidence|observerRef|additionalClauses|schemaVersion|validator|entityId|eventId|sourceEventIds|internal/i;

function truncate(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}

function freeze<T>(value: T): T {
  return Object.freeze(value);
}

function isTechnicalMasterText(text: string): boolean {
  return isGenericActionFallback(text) || TECHNICAL_MASTER_TEXT.test(text);
}

function recordMetadata(turn: ConversationTurn): ConversationTurnRecord["contextMetadata"] {
  return (turn as ConversationTurnRecord).contextMetadata ?? null;
}

/** Empty context used when the builder cannot run (diagnosed as failed). */
export const EMPTY_MASTER_CONVERSATION: MasterConversationContext = freeze({
  recentTurns: freeze([]),
  recentFocus: freeze([]),
  pendingClarification: null,
  schemaVersion: 1 as const,
  lastTurns: freeze([]),
  currentScene: null,
  recentlyMentionedEntities: freeze([]),
  activePlayerGoal: null,
  currentDramaticThread: null,
  knownFacts: freeze([]),
  knownUncertainties: freeze([]),
  truncated: false,
  rememberedLists: freeze([]),
  rememberedGroups: freeze([]),
});

/** Secret-free counts for the conversation_context diagnostic (§9). */
export interface ConversationContextSummary {
  readonly messageCount: number;
  readonly mentionCount: number;
  readonly hasPendingClarification: boolean;
  readonly hasGoal: boolean;
  readonly hasDramaticThread: boolean;
  readonly truncated: boolean;
}

export function describeConversationContext(context: MasterConversationContext): ConversationContextSummary {
  return {
    messageCount: context.lastTurns.length,
    mentionCount: context.recentlyMentionedEntities.length,
    hasPendingClarification: context.pendingClarification !== null,
    hasGoal: context.activePlayerGoal !== null,
    hasDramaticThread: context.currentDramaticThread !== null,
    truncated: context.truncated,
  };
}

/**
 * Builds the bounded conversation context for one world. Pure and
 * deterministic: the same stored rows always yield the same context, so a
 * reload changes nothing.
 */
export function buildMasterConversationContext(
  turns: readonly ConversationTurn[],
  worldId: string,
  input: ConversationContextInput = {},
): MasterConversationContext {
  const scanLimit = Math.max(1, Math.floor(input.scanLimit ?? CONVERSATION_SCAN_TURNS));
  const rows = turns
    .filter((turn) => turn.worldId === worldId)
    .sort((left, right) => left.turnSeq - right.turnSeq);
  // Over-fetch by comparison, not by content: truncation means older rows
  // exist past the window, not that the window happens to be full.
  const overScanned = rows.length > scanLimit;
  const scan = overScanned ? rows.slice(-scanLimit) : rows;
  const window = scan.filter((turn) => !isTechnicalMasterText(turn.responseText)).slice(-MASTER_CONVERSATION_MAX_TURNS);

  const recentTurns: MasterConversationTurn[] = [];
  for (const turn of window) {
    recentTurns.push(freeze({
      speaker: "player" as const,
      text: truncate(turn.playerText, MASTER_CONVERSATION_MAX_TEXT),
      turnSeq: turn.turnSeq,
    }));
    recentTurns.push(freeze({
      speaker: "master" as const,
      text: truncate(turn.responseText, MASTER_CONVERSATION_MAX_TEXT),
      turnSeq: turn.turnSeq,
    }));
  }

  const pendingClarification = collectPendingClarification(scan);
  const lastTurns = collectLastTurns(scan, input.narrations);
  // The pending question travels in its own field (and the prompt envelope
  // carries that field separately): duplicating it into lastTurns would
  // break the replica budget it is supposed to protect.
  const truncated = lastTurns.truncated || overScanned;
  const scene = input.scene ?? null;
  const mentions = collectMentions(scan, scene);
  const goal = collectGoal(scan, lastTurns.messages);
  const thread = selectDramaticThread(pendingClarification, goal, scene, input.personalHook ?? null);
  const knowledge = collectKnowledge(scene);
  const shown = collectShown(scan);

  return freeze({
    recentTurns: freeze(recentTurns),
    recentFocus: collectFocus(window, scene),
    pendingClarification,
    schemaVersion: 1 as const,
    lastTurns: freeze(lastTurns.messages),
    currentScene: scene,
    recentlyMentionedEntities: mentions,
    activePlayerGoal: goal,
    currentDramaticThread: thread,
    knownFacts: knowledge.facts,
    knownUncertainties: knowledge.uncertainties,
    truncated,
    rememberedLists: shown.lists,
    rememberedGroups: shown.groups,
  });
}

/**
 * Plan_7 window over the scan, newest first then ascending: at most 12
 * replicas within the char budget, each replica checked against the residual
 * budget on its own. The master side prefers the shown narration (§4): a
 * ready TurnNarration paired by worldTime+correlationId replaces the
 * deterministic responseText; technical master texts drop the replica while
 * the player replica is always kept. At the window edge the player anchor
 * wins over the master replica, so the oldest message may stand alone —
 * never the reverse.
 */
function collectLastTurns(
  scan: readonly ConversationTurn[],
  narrations: ReadonlyMap<number | string, TurnNarration> | undefined,
): { messages: ConversationMessage[]; truncated: boolean } {
  const ascending: ConversationMessage[] = [];
  let chars = 0;
  let truncated = false;
  for (let index = scan.length - 1; index >= 0; index -= 1) {
    const remaining = CONVERSATION_LAST_TURNS_MAX_MESSAGES - ascending.length;
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    const turn = scan[index]!;
    const player: ConversationMessage = {
      speaker: "player" as const,
      text: truncate(turn.playerText, MASTER_CONVERSATION_MAX_TEXT),
      turnSeq: turn.turnSeq,
    };
    const masterText = shownMasterText(turn, narrations);
    // Player first: with one slot left the question survives and the answer
    // is honestly reported as truncated.
    const keep: ConversationMessage[] = [player];
    if (masterText !== null) {
      if (remaining < 2) {
        truncated = true;
      } else {
        keep.unshift({
          speaker: "master" as const,
          text: masterText,
          turnSeq: turn.turnSeq,
          responseKind: turn.responseKind,
        });
      }
    }
    const cost = keep.reduce((sum, replica) => sum + replica.text.length, 0);
    if (chars + cost > CONVERSATION_LAST_TURNS_MAX_CHARS && ascending.length > 0) {
      truncated = true;
      break;
    }
    chars += cost;
    // Turns iterate newest-first; replicas push master-then-player so the
    // single final reverse yields ascending player-then-master order.
    for (const replica of keep) {
      ascending.push(freeze(replica));
    }
  }
  ascending.reverse();
  return { messages: ascending, truncated };
}

/** Shown master text for one turn, or null when the replica is dropped. */
function shownMasterText(
  turn: ConversationTurn,
  narrations: ReadonlyMap<number | string, TurnNarration> | undefined,
): string | null {
  if (isTechnicalMasterText(turn.responseText)) return null;
  const override = shownNarrationText(turn, narrations);
  return truncate(override ?? turn.responseText, MASTER_CONVERSATION_MAX_TEXT);
}

/**
 * Ready narration paired by worldTime+correlationId. Fallback rows,
 * foreign correlations and legacy uncorrelated rows never substitute.
 */
function shownNarrationText(
  turn: ConversationTurn,
  narrations: ReadonlyMap<number | string, TurnNarration> | undefined,
): string | null {
  if (!narrations || turn.correlationId === "") return null;
  const narration = narrations.get(narrationKey(turn.worldTimeAfter, turn.correlationId));
  if (!narration || narration.usedFallback) return null;
  const text = narration.text.trim();
  return text === "" ? null : text;
}

/**
 * Surface focus, most recent first, deduplicated. Structured mentions from
 * validated plans (persisted metadata, any turn kind — inquiry focus and
 * speech addressees count on par with action targets) come first; the
 * deterministic re-parse of accepted action text remains as the legacy
 * fallback for rows written before metadata existed.
 */
function collectFocus(window: readonly ConversationTurn[], scene: MasterTurnSceneContext | null): readonly ConversationReferent[] {
  const focus: ConversationReferent[] = [];
  const seen = new Set<string>();
  const push = (candidate: ConversationReferent): void => {
    if (focus.length >= MASTER_CONVERSATION_MAX_FOCUS) return;
    const key = candidate.identity
      ? `${candidate.kind}:${candidate.identity.kind}:${candidate.identity.internalId}`
      : `${candidate.kind}:${candidate.surface}`;
    if (seen.has(key)) return;
    seen.add(key);
    focus.push(candidate);
  };
  for (let index = window.length - 1; index >= 0; index -= 1) {
    const turn = window[index]!;
    const stored = recordMetadata(turn)?.mentions;
    if (stored) {
      for (const entry of stored) {
        push(freeze({
          kind: entry.role === "instrument" ? ("target" as const) : entry.role as ConversationReferent["kind"],
          surface: truncate(entry.label, MASTER_CONVERSATION_MAX_SURFACE),
          ...(entry.identity ? { identity: freeze({ ...entry.identity }), referentKind: entry.kind } : {}),
          turnSeq: turn.turnSeq,
        }));
      }
      continue;
    }
    if ((turn.inputClass !== "action" && turn.inputClass !== "mixed" && turn.inputClass !== "speech")
      || (turn.responseKind !== "action_outcome" && turn.responseKind !== "mixed_outcome" && turn.responseKind !== "speech_reaction")) continue;
    const candidate = focusFromPlayerText(turn.playerText, turn.turnSeq, scene);
    if (!candidate) continue;
    push(candidate);
  }
  return freeze(focus);
}

/** Re-parses one accepted player text for its target/destination surface. */
function focusFromPlayerText(playerText: string, turnSeq: number, scene: MasterTurnSceneContext | null): ConversationReferent | null {
  let parsed: ReturnType<typeof parseIntent> | undefined;
  try {
    parsed = parseIntent(playerText);
  } catch {
    parsed = undefined;
  }
  if (parsed?.type === "JourneyIntent") {
    const surface = truncate(parsed.destination.raw.trim(), MASTER_CONVERSATION_MAX_SURFACE);
    if (!surface) return null;
    return freeze({ kind: "destination" as const, surface, turnSeq });
  }
  if (parsed?.type === "ActionIntentCommand" || parsed?.type === "InteractionCommand") {
    const raw = parsed.target?.raw?.trim();
    if (raw) return freeze({ kind: "target" as const, surface: truncate(raw, MASTER_CONVERSATION_MAX_SURFACE), turnSeq });
  }
  // The replica may name a referent the deterministic layer cannot parse
  // ("хочу поговорить с архивистом" has no known verb): the SCENE knows who
  // that is. Without this the focus stays empty and the next pronoun ("а что
  // на нём надето?") has two candidates, so the master asks which person the
  // player means — forever, because the answer never records a focus either.
  return namedSceneFocus(playerText, turnSeq, scene);
}

/**
 * Finds the ONE scene referent the player named in their own words. A tie
 * yields nothing: an ambiguous name must not silently pick a person.
 */
function namedSceneFocus(
  playerText: string,
  turnSeq: number,
  scene: MasterTurnSceneContext | null,
): ConversationReferent | null {
  if (!scene) return null;
  const words = new Set(
    playerText
      .toLowerCase()
      .replace(/ё/gu, "е")
      .split(/[^a-zа-я0-9]+/iu)
      .filter((word) => word.length >= 3)
      .map((word) => stemRussianToken(word))
      .filter((word) => word.length >= 3),
  );
  if (words.size === 0) return null;
  const candidates: { kind: ConversationReferent["kind"]; surface: string; matched: Set<string> }[] = [];
  const consider = (kind: ConversationReferent["kind"], entries: readonly { label: string; knownAs: readonly string[]; addressForms?: readonly string[] }[]): void => {
    for (const entry of entries) {
      const labels = [entry.label, ...entry.knownAs, ...(entry.addressForms ?? [])];
      const matched = new Set<string>();
      for (const label of labels) {
        const labelStems = new Set(
          label
            .toLowerCase()
            .replace(/ё/gu, "е")
            .split(/[^a-zа-я0-9]+/iu)
            .filter((word) => word.length >= 3)
            .map((word) => stemRussianToken(word))
            .filter((word) => word.length >= 3),
        );
        for (const stem of labelStems) if (words.has(stem)) matched.add(stem);
      }
      if (matched.size > 0) candidates.push({ kind, surface: entry.label, matched });
    }
  };
  consider("target", scene.knownPeople.map((entry) => ({ label: entry.label, knownAs: entry.knownAs, addressForms: entry.portrait?.addressForms ?? [] })));
  consider("target", scene.visibleObjects.map((entry) => ({ label: entry.label, knownAs: entry.knownAs })));
  consider("target", scene.accessibleItems.map((entry) => ({ label: entry.label, knownAs: entry.knownAs })));
  if (candidates.length === 0) return null;
  // A conjunction can explicitly name two referents even when one label is
  // nested inside the other («Архивист и Старый Архивист»). Exclusive-word
  // ranking alone would select the longer label and silently bind the next
  // pronoun to only one of the two. Fail closed when candidate evidence
  // occurs on both sides of a referent conjunction.
  const normalizedText = playerText.toLowerCase().replace(/ё/gu, "е");
  const conjunction = /\s+(?:и|или|а|но)\s+/giu;
  for (const match of normalizedText.matchAll(conjunction)) {
    const index = match.index ?? -1;
    if (index < 0) continue;
    const sideHasCandidate = (text: string): boolean => {
      const sideWords = new Set(text.split(/[^a-zа-я0-9]+/iu)
        .filter((word) => word.length >= 3)
        .map((word) => stemRussianToken(word))
        .filter((word) => word.length >= 3));
      return candidates.some((candidate) => [...candidate.matched].some((stem) => sideWords.has(stem)));
    };
    if (sideHasCandidate(normalizedText.slice(0, index))
      && sideHasCandidate(normalizedText.slice(index + match[0].length))) return null;
  }
  // A mention is not a ranking contest. What separates "the replica named
  // TWO people" from "two labels share a word" is an EXCLUSIVE match: a
  // candidate is named only when it matched a word no other candidate
  // matched. "Архивист Речного Стража" and "Смотритель Речного Стража"
  // share "стража", so the full name keeps the focus on the Архивист, while
  // "с архивистом и смотрителем" names two people and keeps no focus.
  const named = candidates.filter((candidate) => {
    for (const stem of candidate.matched) {
      const shared = candidates.some((other) => other !== candidate && other.matched.has(stem));
      if (!shared) return true;
    }
    return false;
  });
  if (named.length !== 1) return null;
  const only = named[0]!;
  return freeze({ kind: only.kind, surface: truncate(only.surface, MASTER_CONVERSATION_MAX_SURFACE), turnSeq });
}

/**
 * The latest clarification turn still open. Newest-first walk over the scan:
 * - an explicit continuation link (resolves/continues) closes its target;
 * - an explicit cancel/new-topic link abandons it;
 * - a newer clarification supersedes older ones;
 * - a world-changing outcome (action/mixed/speech) without an explicit link
 *   closes it by the legacy rule — the replica acted instead of talking;
 * - a foreign inquiry, meta answer or rejection never closes it: answering
 *   something else is not answering the question.
 * Closing creates no Domain Event and moves no time. Technical master texts
 * never enter LLM context, not even as questions.
 */
function collectPendingClarification(scan: readonly ConversationTurn[]): PendingClarification | null {
  const links = new Map<number, string>();
  let actedAfter = false;
  for (let index = scan.length - 1; index >= 0; index -= 1) {
    const turn = scan[index]!;
    const continuation = recordMetadata(turn)?.continuation;
    if (continuation?.clarificationTurnSeq !== undefined && !links.has(continuation.clarificationTurnSeq)) {
      links.set(continuation.clarificationTurnSeq, continuation.relation);
    }
    if (turn.responseKind === "action_outcome" || turn.responseKind === "mixed_outcome" || turn.responseKind === "speech_reaction") {
      actedAfter = true;
    }
    if (turn.responseKind !== "clarification") continue;
    if (isTechnicalMasterText(turn.responseText)) continue;
    const relation = links.get(turn.turnSeq);
    if (relation === "resolves" || relation === "continues") return null;
    if (relation === "cancels" || relation === "new_topic") return null;
    if (actedAfter) return null;
    const stored = recordMetadata(turn)?.clarification;
    const originalInput = turn.playerText.trim().length > 0 ? truncate(turn.playerText, MASTER_CONVERSATION_MAX_TEXT) : null;
    return freeze({
      question: truncate(stored?.question ?? turn.responseText, MASTER_CONVERSATION_MAX_TEXT),
      options: freeze(stored ? stored.options.map((option) => freeze({ ...option })) : []),
      turnSeq: turn.turnSeq,
      ...(originalInput ? { originalInput } : {}),
      ...(stored?.framed ? { framed: stored.framed } : {}),
    });
  }
  return null;
}

function normalizeLabel(value: string): string {
  return value.toLowerCase().replace(/ё/gu, "е").replace(/\s+/gu, " ").trim();
}

/**
 * Matches one mention surface against the current scene. Handles are
 * transient: a stored label re-resolves on every build and never persists.
 */
function matchSceneMention(
  surface: string,
  scene: MasterTurnSceneContext | null,
): { kind: ConversationMemoryMentionKind; observerRef: string } | null {
  if (!scene) return null;
  const wanted = normalizeLabel(surface);
  if (wanted.length < 2) return null;
  const groups: ReadonlyArray<{
    kind: ConversationMemoryMentionKind;
    entries: ReadonlyArray<{ observerRef: string; labels: readonly string[] }>;
  }> = [
    { kind: "person", entries: scene.knownPeople.map((entry) => ({ observerRef: entry.observerRef, labels: [entry.label, ...entry.knownAs, ...(entry.portrait?.addressForms ?? [])] })) },
    {
      kind: "object",
      entries: [
        ...scene.visibleObjects.map((entry) => ({ observerRef: entry.observerRef, labels: entry.knownAs })),
        ...scene.accessibleItems.map((entry) => ({ observerRef: entry.observerRef, labels: entry.knownAs })),
      ],
    },
    { kind: "route", entries: scene.knownRoutes.map((entry) => ({ observerRef: entry.observerRef, labels: entry.knownAs })) },
    { kind: "topic", entries: scene.knownTopics.map((entry) => ({ observerRef: entry.observerRef, labels: [entry.text] })) },
  ];
  const wantedWords = wanted.split(" ").filter((word) => word.length >= 3);
  // Score every entry and keep the BEST match: exact label equality beats any
  // word overlap, and more shared words beat fewer. A first-group-wins scan
  // mis-bound "Ограда переправы" to the person "Перевозчик у переправы"
  // (shared word "переправы") before the object was considered.
  let best: { kind: ConversationMemoryMentionKind; observerRef: string; score: number } | null = null;
  for (const group of groups) {
    for (const entry of group.entries) {
      let score = 0;
      for (const label of entry.labels) {
        const normalized = normalizeLabel(label);
        if (!normalized) continue;
        if (normalized === wanted) {
          score = Math.max(score, 1000 + normalized.length);
          continue;
        }
        const labelWords = normalized.split(" ").filter((word) => word.length >= 3);
        const overlap = wantedWords.filter((word) => labelWords.includes(word)).length;
        if (overlap > 0) score = Math.max(score, overlap);
      }
      if (score > 0 && (!best || score > best.score)) best = { kind: group.kind, observerRef: entry.observerRef, score };
    }
  }
  return best ? { kind: best.kind, observerRef: best.observerRef } : null;
}

/**
 * Structured mentions, newest first: persisted metadata mentions first,
 * then a scene-resolved journey destination from the legacy heuristic.
 * Bare target surfaces without a scene match are skipped — a mention must
 * never invent a category (§1).
 */
function collectMentions(
  scan: readonly ConversationTurn[],
  scene: MasterTurnSceneContext | null,
): readonly ConversationMention[] {
  const mentions: ConversationMention[] = [];
  const seen = new Set<string>();
  const push = (mention: ConversationMention): void => {
    if (mentions.length >= CONVERSATION_MAX_MENTIONS) return;
    const key = `${mention.kind}:${normalizeLabel(mention.label)}`;
    if (seen.has(key)) return;
    seen.add(key);
    mentions.push(freeze(mention));
  };
  for (let index = scan.length - 1; index >= 0; index -= 1) {
    const turn = scan[index]!;
    const stored = recordMetadata(turn)?.mentions;
    if (stored) {
      for (const entry of stored) {
        const matched = entry.identity ? null : matchSceneMention(entry.label, scene);
        push(freeze({
          kind: entry.kind,
          role: entry.role,
          label: truncate(entry.label, MASTER_CONVERSATION_MAX_SURFACE),
          ...(matched ? { observerRef: matched.observerRef } : {}),
          turnSeq: turn.turnSeq,
        }));
      }
      continue;
    }
    if ((turn.inputClass !== "action" && turn.inputClass !== "mixed")
      || (turn.responseKind !== "action_outcome" && turn.responseKind !== "mixed_outcome")) continue;
    const candidate = focusFromPlayerText(turn.playerText, turn.turnSeq, scene);
    if (!candidate || candidate.kind !== "destination") continue;
    const matched = matchSceneMention(candidate.surface, scene);
    push(freeze({
      kind: "route" as const,
      role: "destination" as const,
      label: candidate.surface,
      ...(matched ? { observerRef: matched.observerRef } : {}),
      turnSeq: turn.turnSeq,
    }));
  }
  return freeze(mentions);
}

/** How many shown lists / groups one context remembers (T5, bounded). */
const CONVERSATION_MAX_REMEMBERED_LISTS = 3;
const CONVERSATION_MAX_REMEMBERED_GROUPS = 3;

/**
 * Shown lists and groups from stored metadata, newest show first (T5):
 * one remembered entry per `listRef` — the latest show wins, because it is
 * exactly «the list the master showed» for a later ordinal — and the newest
 * distinct groups by label. Durable identities stay server-only; handles are re-checked at use.
 */
function collectShown(scan: readonly ConversationTurn[]): {
  readonly lists: readonly ConversationMemoryShownList[];
  readonly groups: readonly ConversationMemoryShownGroup[];
} {
  const lists: ConversationMemoryShownList[] = [];
  const listRefs = new Set<string>();
  const groups: ConversationMemoryShownGroup[] = [];
  const groupLabels = new Set<string>();
  for (let index = scan.length - 1; index >= 0 && (lists.length < CONVERSATION_MAX_REMEMBERED_LISTS || groups.length < CONVERSATION_MAX_REMEMBERED_GROUPS); index -= 1) {
    const stored = recordMetadata(scan[index]!);
    for (const list of stored?.shownLists ?? []) {
      if (lists.length >= CONVERSATION_MAX_REMEMBERED_LISTS || listRefs.has(list.listRef)) continue;
      listRefs.add(list.listRef);
      lists.push(freeze({ listRef: list.listRef, members: freeze([...list.members]), ...(list.memberIdentities ? { memberIdentities: freeze(list.memberIdentities.map((identity) => identity ? freeze({ ...identity }) : null)) } : {}) }));
    }
    for (const group of stored?.shownGroups ?? []) {
      if (groups.length >= CONVERSATION_MAX_REMEMBERED_GROUPS) break;
      const key = normalizeLabel(group.label);
      if (groupLabels.has(key)) continue;
      groupLabels.add(key);
      groups.push(freeze({ label: group.label, members: freeze([...group.members]), ...(group.memberIdentities ? { memberIdentities: freeze(group.memberIdentities.map((identity) => identity ? freeze({ ...identity }) : null)) } : {}) }));
    }
  }
  return { lists: freeze(lists), groups: freeze(groups) };
}

/**
 * The newest explicitly stated goal inside the context window. A newer
 * explicit goal replaces the previous one; an explicit cancel/new-topic
 * continuation clears it; the origin leaving the window drops it. An
 * action outcome never auto-completes it — completion is not universal.
 */
function collectGoal(
  scan: readonly ConversationTurn[],
  lastTurns: readonly ConversationMessage[],
): ActivePlayerGoal | null {
  if (lastTurns.length === 0) return null;
  let oldestKept = lastTurns[0]!.turnSeq;
  for (const message of lastTurns) {
    if (message.turnSeq < oldestKept) oldestKept = message.turnSeq;
  }
  let cancelled = false;
  for (let index = scan.length - 1; index >= 0; index -= 1) {
    const turn = scan[index]!;
    const metadata = recordMetadata(turn);
    if (metadata?.continuation
      && (metadata.continuation.relation === "cancels" || metadata.continuation.relation === "new_topic")) {
      cancelled = true;
    }
    const goal = metadata?.goal;
    if (!goal || cancelled) continue;
    if (turn.turnSeq < oldestKept) return null;
    return freeze({
      summary: goal.summary,
      originTurnSeq: turn.turnSeq,
      relatedMentions: freeze((metadata?.mentions ?? []).slice(0, 4).map((mention) => mention.label)),
    });
  }
  return null;
}

/** Deterministic thread priority: clarification > goal > situation > hook. */
function selectDramaticThread(
  pending: PendingClarification | null,
  goal: ActivePlayerGoal | null,
  scene: MasterTurnSceneContext | null,
  personalHook: string | null,
): DramaticThread | null {
  if (pending) {
    return freeze({
      source: "pending_clarification" as const,
      title: truncate(pending.question, CONVERSATION_MAX_THREAD_TITLE),
      originTurnSeq: pending.turnSeq,
    });
  }
  if (goal) {
    return freeze({
      source: "player_goal" as const,
      title: truncate(goal.summary, CONVERSATION_MAX_THREAD_TITLE),
      originTurnSeq: goal.originTurnSeq,
    });
  }
  if (scene?.currentSituation) {
    return freeze({ source: "observed_situation" as const, title: truncate(scene.currentSituation.title, CONVERSATION_MAX_THREAD_TITLE) });
  }
  const hook = (personalHook ?? "").trim();
  if (hook !== "") {
    return freeze({ source: "personal_hook" as const, title: truncate(hook, CONVERSATION_MAX_THREAD_TITLE) });
  }
  return null;
}

/**
 * Observer-safe knowledge split preserving WORLD ≠ KNOWLEDGE ≠
 * INTERPRETATION: directly seen lines are facts; told, inferred and
 * doubted lines stay uncertainties. Testimony is never upgraded to fact.
 */
function collectKnowledge(scene: MasterTurnSceneContext | null): {
  facts: readonly ConversationKnowledge[];
  uncertainties: readonly ConversationKnowledge[];
} {
  const facts: ConversationKnowledge[] = [];
  const uncertainties: ConversationKnowledge[] = [];
  for (const topic of scene?.knownTopics ?? []) {
    const line = freeze({ text: truncate(topic.text, CONVERSATION_MAX_KNOWLEDGE_TEXT) });
    if (topic.category === "seen") {
      if (facts.length < CONVERSATION_MAX_KNOWLEDGE) facts.push(line);
    } else if (uncertainties.length < CONVERSATION_MAX_KNOWLEDGE) {
      uncertainties.push(line);
    }
  }
  return { facts: freeze(facts), uncertainties: freeze(uncertainties) };
}
