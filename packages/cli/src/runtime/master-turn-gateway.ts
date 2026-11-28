/**
 * Master Turn Gateway V2 (ADR-0028 P0 production wiring).
 *
 * Single production interpretation entry: deterministic fast path for simple
 * confident commands, otherwise a closed TurnProposalV2 proposal validated
 * statically and contextually. The old IntentProposalV1 LLM path is not used
 * here; it remains in intent-gateway.ts only for test compatibility.
 *
 * Contract:
 * - Called OUTSIDE the world queue with a short consistent snapshot.
 * - Never holds the queue during the network call.
 * - Returns a transient plan; execution + revalidation happen inside the queue.
 */

import { createHash } from "node:crypto";
import type { DomainEvent } from "@skald/event-bus";
import { resolveApproachTarget } from "@skald/world";
import {
  classifyPlayerInput,
  bindGmProposal,
  classifyReplicaClauses,
  splitReplicaClauses,
  conflictingActions,
  isReferentDisambiguationInput,
  isUnresolvedFocusSurface,
  missingReferent,
  multipleReferents,
  multipleThings,
  parseIntent,
  sameRussianStem,
  stemRussianToken,
  summarizeRejectedAmbiguity,
  summarizeRejectedPlan,
  unclearPrimaryAction,
  unknownObservedTarget,
  validateActionProposal,
  parseTurnProposal,
  validateTurnProposal,
  type ActionIntentCommand,
  type AmbiguitySlot,
  type ClarificationOption,
  type ExecutableIntent,
  type InquiryRequest,
  type PlayerInputClassification,
  type QuestionPlan,
  type GmTurnDecision,
  type TurnConversationRelation,
  type TurnMetaOperation,
  type TurnProposalV2,
} from "@skald/intent-parser";
import type { AIDiagnosticSink, ChatMessage, MasterSceneReference, MasterTurnSceneContext, MasterTurnSceneSnapshot, ModelRouter, ReadonlyWorld, QuestionRoundSpec } from "@skald/world";
import { describeConversationContext, type MasterConversationContext } from "../conversation/context-builder.js";
import { CONVERSATION_MEMORY_MAX_QUESTION, type FramedClarification } from "../conversation/types.js";
import { bindTurnPronouns, pronounNumber, type PronounBinding } from "../conversation/focus-stack.js";
import { MASTER_TURN_SYSTEM_PROMPT, buildMasterTurnPrompt } from "./master-turn-prompt.js";
import { bindSceneSurface, resolveAmbiguityAgainstScene, validateMasterTurnPlan, type ValidatedMasterTurnPlan } from "./master-turn-validator.js";
import { resolveQuestionPlanBindings } from "./question-plan-resolver.js";
import { emitMasterTurnDiagnostic, type MasterTurnDiagnosticDimensions } from "./master-turn-diagnostics.js";
import { buildGmContext, contextualPersonRef, type GmContextBundle } from "../conversation/gm-context.js";
import { applyGmDirectorDecision, fallbackForUnsupportedAddressedNpcQuestion, gmDirectorLiveEnabled, gmDirectorLiveTimeoutMs, interpretGmDecision, type GmDirectorFlight } from "./conversation-director.js";
import {
  clarificationFromDeterministic,
  fallbackForDeterministic,
  isSafeDeterministic,
  isSimpleSafeDeterministic,
  type IntentGatewayMode,
} from "./intent-gateway.js";

/**
 * Interpret budget for one proposal round, including its single repair
 * squeeze. Live evidence (T6 acceptance, gemma4:31b-cloud): completions
 * normally finish in 1-4s, but the grown semantic-plan contract pushes the
 * occasional response past 5s — and a legal question then fell into the
 * honest fallback clarification instead of being answered. 12s covers the
 * slow tail; validation, repair rules and fallback honesty are unchanged.
 */
const DEFAULT_TIMEOUT_MS = 12_000;

/** Consistent snapshot captured inside a short queue entry. */
export interface MasterTurnSnapshot {
  readonly events: readonly DomainEvent[];
  readonly world: ReadonlyWorld;
  readonly scene: MasterTurnSceneSnapshot;
  readonly conversation: MasterConversationContext;
  /** Observer-safe foreground contact from the opening, on the first visit only. */
  readonly openingContactRef?: string | undefined;
}

export interface MasterTurnGatewayOptions {
  readonly mode?: IntentGatewayMode;
  readonly timeoutMs?: number;
  readonly diagnostics?: AIDiagnosticSink;
  readonly correlationId?: string;
  readonly worldTime?: number;
  /** Rich observer-safe context prepared by the request handler for P3. */
  readonly gmContextBundle?: GmContextBundle | undefined;
  /** Runtime-owned single-flight registry for live Director requests. */
  readonly gmDirectorFlight?: GmDirectorFlight | undefined;
  /** Opaque world/request/input scope; never a raw idempotency key. */
  readonly gmDirectorTurnKey?: string | undefined;
  /**
   * Frame mechanics, set only while resolving a pending clarification:
   * suppressFrame skips frame matching so the re-interpreted original
   * cannot loop back into the same frame.
   */
  readonly suppressFrame?: boolean | undefined;
}

/**
 * Link to the pending clarification this turn answers. The gateway
 * computes it deterministically when a frame answer re-runs the framed
 * original; persistence writes it verbatim into turn metadata and the
 * question closes. Standalone replicas carry no link: the legacy close
 * rules decide (foreign inquiry/meta never closes, action does).
 */
export interface PendingClarificationLink {
  readonly relation: "resolves";
  readonly clarificationTurnSeq: number;
}

export type MasterTurnGatewayOutcome =
  | {
    readonly status: "conversation";
    readonly pendingLink?: PendingClarificationLink | undefined;
    readonly text: string;
    readonly revision: { readonly worldTime: number; readonly eventNumber: number };
    /** Server-only identity, never serialized in the HTTP response. */
    readonly speaker?: { readonly observerRef: string; readonly label: string; readonly internalId: string };
  }
  | { readonly status: "deterministic"; readonly intent: ExecutableIntent; readonly pendingLink?: PendingClarificationLink | undefined }
  | { readonly status: "inquiry"; readonly inquiry: InquiryRequest; readonly pendingLink?: PendingClarificationLink | undefined }
  | {
    readonly status: "plan";
    readonly plan: ValidatedMasterTurnPlan;
    readonly scene: MasterTurnSceneSnapshot;
    /**
     * Present only for a proposal carrying a `questionPlan`
     * (semantic-question-plan T3): resolved subject bindings plus the
     * bounded reading requests, to be executed once on the answer-time
     * snapshot — after execution for mixed plans, never in a loop.
     */
    readonly questionRound?: QuestionRoundSpec | undefined;
    readonly pendingLink?: PendingClarificationLink | undefined;
  }
  | {
    readonly status: "clarification";
    readonly question: string;
    readonly options: readonly ClarificationOption[];
    readonly relation?: TurnConversationRelation | null | undefined;
    readonly pendingLink?: PendingClarificationLink | undefined;
    /**
     * Closed structured candidate (review P1): persisted with the question
     * so an exact answer fills the slot and revalidates without a second
     * model call. Absent for legacy rows and slot-less questions.
     */
    readonly framed?: FramedClarification | undefined;
  }
  | { readonly status: "unsupported"; readonly message: string }
  | { readonly status: "unavailable"; readonly message: string };

function readMode(): IntentGatewayMode {
  return process.env["SKALD_INTENT_LLM_MODE"] === "off" ? "off" : "fallback";
}

function clarificationFallback(): MasterTurnGatewayOutcome {
  return {
    status: "clarification",
    question: "Я не уверен, что правильно понял. Скажи, чего ты хочешь добиться первым.",
    options: [{ optionId: "rephrase", label: "Уточнить намерение" }],
  };
}

/** Preserve question intent when no safe inquiry or complete mixed plan exists. */
function questionClarificationFallback(
  options?: MasterTurnGatewayOptions,
  question = "Я понял, что ты задаёшь вопрос, но не могу надёжно определить, что именно нужно выяснить. Переформулируй, пожалуйста, сам вопрос.",
): MasterTurnGatewayOutcome {
  emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "clarification_returned",
    outcome: "clarification",
    phase: "fallback",
    correlationId: options?.correlationId,
    worldTime: options?.worldTime,
  });
  return {
    status: "clarification",
    question,
    options: [{ optionId: "rephrase_question", label: "Уточнить вопрос" }],
  };
}

/**
 * Last-resort generic wording (plan_9 §2): used only when no classified
 * generator applies, and always diagnosed as an interpretation defect.
 */
function genericFallback(options?: MasterTurnGatewayOptions): MasterTurnGatewayOutcome {
  emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "generic_clarification_fallback",
    outcome: "defect",
    phase: "fallback",
    correlationId: options?.correlationId,
    worldTime: options?.worldTime,
  });
  return clarificationFallback();
}

/** Observer-safe person entry the speak binder reads; scene referents fit structurally. */
export interface SpeakAddresseeCandidate {
  readonly observerRef: string;
  readonly label: string;
  readonly knownAs: readonly string[];
}

/**
 * Deterministic speak/call addressee binding (plan_9 §2, §14 beat 4).
 *
 * - unique: the utterance stem-matches exactly one display label (several
 *   entities sharing one label collapse to the first in scene order — one
 *   role, one address);
 * - ambiguous: several distinct labels matched — the question names them;
 * - absent: a bare greeting (or a pronoun-only utterance, owned by the
 *   pronoun path) names nothing, or the named surface matches nobody.
 */
export type SpeakAddresseeBinding =
  | { readonly status: "unique"; readonly addressee: SpeakAddresseeCandidate }
  | { readonly status: "ambiguous"; readonly labels: readonly string[] }
  | { readonly status: "absent"; readonly named: boolean };

/** Prepositions and particles carrying no referent meaning in an utterance. */
const SPEAK_ADDRESS_PREPOSITIONS: ReadonlySet<string> = new Set([
  "к", "ко", "у", "с", "со", "о", "об", "в", "во", "на", "про", "для", "до", "от", "из", "за", "под", "над",
]);

function speakUtteranceWords(utterance: string): readonly string[] {
  return utterance
    .toLowerCase()
    .replace(/ё/gu, "е")
    .split(/[^a-zа-я0-9]+/iu)
    .filter((word) => word.length > 0 && !SPEAK_ADDRESS_PREPOSITIONS.has(word));
}

function freeze<T>(value: T): T {
  return Object.freeze(value);
}

export type FrameMatch =
  | { readonly status: "matched"; readonly option: ClarificationOption }
  | { readonly status: "ambiguous" }
  | { readonly status: "none" };

function normalizeFrameText(value: string): string {
  return value.toLowerCase().replace(/ё/gu, "е").replace(/[?!.,;:]+$/u, "").replace(/\s+/gu, " ").trim();
}

function frameStems(value: string): readonly string[] {
  return normalizeFrameText(value)
    .split(/[^a-zа-я0-9]+/iu)
    .filter((word) => word.length > 0)
    .map((word) => stemRussianToken(word))
    .filter((word) => word.length >= 3);
}

/**
 * Matches a replica against persisted clarification options (review P0):
 * exact normalized-label match first (identical display labels remain
 * ambiguous when they refer to different scene candidates), then unique
 * stem overlap with the option vocabulary (scene aliases fold into the
 * stem tier). A tie for best overlap stays ambiguous; no overlap matches
 * nothing. Selection is checked by option data (labels, refs, patches),
 * never by id prefix. Pure and total.
 */
const ORDINAL_FRAME_CHOICE = /^(?:(?:я\s+)?(?:выбираю|имею\s+в\s*виду|имею\s+ввиду|говорю\s+про|хочу|давай|пусть\s+будет|к|ко|на|про|о|об|с|со)\s+)?(перв(?:ый|ого|ому|ым|ом|ая|ой|ую|ое|ые)|втор(?:ой|ого|ому|ым|ом|ая|ую|ое|ые)|трет(?:ий|ьего|ьему|ьим|ьем|ья|ьей|ью|ье)|последн(?:ий|его|ему|им|ем|яя|ей|юю|ее))(?:\s+(?:вариант|пункт|человек|человека|человеку|объект|предмет|действие))?$/iu;

export function matchFrameOption(
  input: string,
  options: readonly ClarificationOption[],
): FrameMatch {
  const norm = normalizeFrameText(input);
  if (!norm) return { status: "none" };
  const seen = new Map<string, ClarificationOption>();
  for (const option of options) {
    const label = normalizeFrameText(option.label);
    if (!label) continue;
    const refs = [...(option.referentRefs ?? [])].sort().join(",");
    const action = option.intentPatch?.actionText ?? "";
    const key = `${label}|refs:${refs}|action:${action}`;
    if (!seen.has(key)) seen.set(key, option);
  }
  const unique = [...seen.values()];
  const exact = unique.filter((option) => normalizeFrameText(option.label) === norm);
  if (exact.length > 1) return { status: "ambiguous" };
  if (exact.length === 1) return { status: "matched", option: exact[0]! };
  const inputWords = new Set(frameStems(input));
  let best: ClarificationOption | null = null;
  let bestHits = 0;
  let tied = false;
  for (const option of unique) {
    const labelWords = frameStems(option.label);
    if (labelWords.length === 0) continue;
    const hits = labelWords.filter((word) => inputWords.has(word)).length;
    if (hits > bestHits) {
      best = option;
      bestHits = hits;
      tied = false;
    } else if (hits === bestHits && hits > 0) {
      tied = true;
    }
  }
  if (!best || bestHits === 0) {
    const ordinalMatch = ORDINAL_FRAME_CHOICE.exec(norm);
    if (ordinalMatch?.[1] && unique.length >= 2) {
      const token = ordinalMatch[1].toLowerCase();
      const index = token.startsWith("перв") ? 0
        : token.startsWith("втор") ? 1
        : token.startsWith("трет") ? 2
        : token.startsWith("последн") ? unique.length - 1
        : -1;
      const selected = index >= 0 && index < unique.length ? unique[index] : undefined;
      if (selected) return { status: "matched", option: selected };
    }
    return { status: "none" };
  }
  if (tied) return { status: "ambiguous" };
  return { status: "matched", option: best };
}

/**
 * Binds a speak/call utterance to observer-safe scene people. Pure and
 * total: no world access, no events, no network. The same utterance and
 * scene always yield the same binding. Matching is exact-first: a full
 * display label wins over any shared word, so an explicit "Ночному
 * перевозчику" never asks which ferryman. A contiguous stem phrase outranks
 * even bag overlap (both ferrymen "fully" match a long replica by words,
 * but only one label is actually named). Identical display labels
 * collapse to the first entry (one role); distinct labels with tied
 * overlap stay ambiguous.
 */
export function bindSpeakAddressee(
  utterance: string | null | undefined,
  people: readonly SpeakAddresseeCandidate[],
): SpeakAddresseeBinding {
  const words = speakUtteranceWords(utterance ?? "");
  if (words.length === 0 || words.every((word) => isUnresolvedFocusSurface(word))) {
    return freeze({ status: "absent" as const, named: false });
  }
  const byLabel = new Map<string, SpeakAddresseeCandidate[]>();
  for (const person of people) {
    const key = person.label.trim().toLowerCase().replace(/ё/gu, "е");
    if (key.length === 0) continue;
    const list = byLabel.get(key) ?? [];
    list.push(person);
    byLabel.set(key, list);
  }
  const inputSequence = words.map((word) => stemRussianToken(word)).filter((word) => word.length >= 3);
  const scored = [...byLabel.entries()].map(([label, entries]) => {
    const labelWords = label.split(/[^a-zа-я0-9]+/iu).filter((word) => word.length > 0)
      .map((word) => stemRussianToken(word)).filter((word) => word.length >= 3);
    const inputStems = new Set(inputSequence);
    return {
      label: entries[0]!.label.trim(),
      entries,
      phrase: labelWords.length > 0 && containsStemPhrase(inputSequence, labelWords),
      full: labelWords.length > 0 && labelWords.every((word) => inputStems.has(word)),
      hits: labelWords.filter((word) => inputStems.has(word)).length,
    };
  }).filter((entry) => entry.hits > 0);
  if (scored.length === 0) return freeze({ status: "absent" as const, named: true });
  const phrased = scored.filter((entry) => entry.phrase);
  if (phrased.length === 1) return freeze({ status: "unique" as const, addressee: phrased[0]!.entries[0]! });
  const full = scored.filter((entry) => entry.full);
  if (full.length === 1) return freeze({ status: "unique" as const, addressee: full[0]!.entries[0]! });
  if (full.length > 1) {
    return freeze({ status: "ambiguous" as const, labels: freeze(full.slice(0, 3).map((entry) => entry.label)) });
  }
  const best = Math.max(...scored.map((entry) => entry.hits));
  const winners = scored.filter((entry) => entry.hits === best);
  if (winners.length === 1) return freeze({ status: "unique" as const, addressee: winners[0]!.entries[0]! });
  return freeze({ status: "ambiguous" as const, labels: freeze(winners.slice(0, 3).map((entry) => entry.label)) });
}

/**
 * True when the label stem sequence occurs contiguously in the input stem
 * sequence ("ночн, перевозч" inside "к, ночн, перевозч, спрош…").
 * Declensions fold through the stemmer; filler words break contiguity.
 * Pure and total. Mirrored in the validator surface binder.
 */
function containsStemPhrase(input: readonly string[], label: readonly string[]): boolean {
  if (label.length === 0 || input.length < label.length) return false;
  outer: for (let start = 0; start + label.length <= input.length; start += 1) {
    for (let offset = 0; offset < label.length; offset += 1) {
      if (input[start + offset] !== label[offset]) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * Degraded-path speak/call fallback: bind the addressee deterministically
 * or clarify through the classified taxonomy — never the generic last
 * resort. Returns null when the intent is not speak/call (normal flow
 * continues). Emits only sanitized operational dimensions.
 */
function speakAddresseeFallback(
  deterministic: ReturnType<typeof parseIntent>,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome | null {
  if (deterministic.type !== "ActionIntentCommand") return null;
  if (deterministic.operation !== "speak" && deterministic.operation !== "call") return null;
  const command = deterministic as ActionIntentCommand;
  const binding = bindSpeakAddressee(command.utterance ?? null, snapshot.scene.context.knownPeople);
  if (binding.status === "unique") {
    const intent: ActionIntentCommand = freeze({
      ...command,
      target: freeze({ raw: binding.addressee.label }),
      interpretation: freeze({ ...command.interpretation, ambiguities: freeze([]) }),
    });
    if (validateActionProposal(intent).ok) {
      emitMasterTurnDiagnostic(options?.diagnostics, {
        category: "speak_addressee_bound",
        outcome: "accepted",
        phase: "fallback",
        correlationId: options?.correlationId,
        worldTime: options?.worldTime,
        referentCount: 1,
      });
      return { status: "deterministic", intent };
    }
  }
  if (binding.status === "ambiguous") {
    const classified = multipleReferents(binding.labels, true);
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "clarification_returned",
      outcome: "clarification",
      phase: "fallback",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
      referentCount: binding.labels.length,
    });
    return { status: "clarification", question: classified.question, options: classified.options };
  }
  if (binding.status === "absent" && !binding.named) {
    const classified = missingReferent({ kind: "person" });
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "clarification_returned",
      outcome: "clarification",
      phase: "fallback",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return { status: "clarification", question: classified.question, options: classified.options };
  }
  const surface = (command.utterance ?? "").trim();
  const classified = unknownObservedTarget(surface.length > 0 ? surface : command.rawText);
  emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "clarification_returned",
    outcome: "clarification",
    phase: "fallback",
    correlationId: options?.correlationId,
    worldTime: options?.worldTime,
  });
  return { status: "clarification", question: classified.question, options: classified.options };
}

/**
 * Re-resolves one frame option label against the CURRENT scene: labels
 * are transient display, never persisted handles, so the answer-time
 * scene decides. Returns the matching observerRefs (empty when stale).
 */
function frameOptionRefs(label: string, scene: MasterTurnSceneContext): readonly string[] {
  const wanted = label.trim().toLowerCase().replace(/ё/gu, "е");
  if (!wanted) return [];
  const refs: string[] = [];
  const consider = (observerRef: string, labels: readonly string[]): void => {
    if (refs.includes(observerRef)) return;
    if (labels.some((entry) => entry.trim().toLowerCase().replace(/ё/gu, "е") === wanted)) refs.push(observerRef);
  };
  for (const person of scene.knownPeople) consider(person.observerRef, [person.label, ...person.knownAs, ...(person.portrait?.addressForms ?? [])]);
  for (const object of scene.visibleObjects) consider(object.observerRef, [object.label, ...object.knownAs]);
  for (const item of scene.accessibleItems) consider(item.observerRef, [item.label, ...item.knownAs]);
  for (const route of scene.knownRoutes) consider(route.observerRef, [route.label, ...route.knownAs]);
  if (refs.length > 0) return freeze(refs);
  const entries = [
    ...scene.knownPeople.map((entry) => ({ observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs, addressForms: entry.portrait?.addressForms ?? [] })),
    ...scene.visibleObjects.map((entry) => ({ observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs })),
    ...scene.accessibleItems.map((entry) => ({ observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs })),
    ...scene.knownRoutes.map((entry) => ({ observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs })),
  ];
  const bound = bindSceneSurface(label, entries);
  if (bound.status === "unique") return freeze([bound.entry.observerRef]);
  return freeze([]);
}

/**
 * Derives a scene restricted to the resolved referents for re-running the
 * framed original: every downstream matcher (pronouns, speak binder,
 * validator, prompt) then sees only the chosen addressee, so the same
 * ambiguity cannot recur. References stay consistent by construction.
 * Every ref-bearing collection filters by the one allowed set (review P2):
 * people, objects, items, routes and topics — the static action registry
 * and ambient situation/location carry no refs and stay.
 */
function restrictSceneToRefs(
  snapshot: MasterTurnSnapshot,
  keep: ReadonlySet<string>,
): MasterTurnSnapshot {
  const context = snapshot.scene.context;
  const references = new Map<string, MasterSceneReference>();
  for (const [observerRef, reference] of snapshot.scene.references) {
    if (keep.has(observerRef)) references.set(observerRef, reference);
  }
  return {
    ...snapshot,
    scene: {
      ...snapshot.scene,
      context: {
        ...context,
        knownPeople: context.knownPeople.filter((person) => keep.has(person.observerRef)),
        visibleObjects: context.visibleObjects.filter((object) => keep.has(object.observerRef)),
        accessibleItems: context.accessibleItems.filter((item) => keep.has(item.observerRef)),
        knownRoutes: context.knownRoutes.filter((route) => keep.has(route.observerRef)),
        knownTopics: context.knownTopics.filter((topic) => keep.has(topic.observerRef)),
      },
      references,
    },
  };
}

function resolvesLink(turnSeq: number): PendingClarificationLink {
  return { relation: "resolves", clarificationTurnSeq: turnSeq };
}

type PronounStep =
  | { readonly kind: "same" }
  | {
    readonly kind: "rewritten";
    readonly input: string;
    readonly classification: PlayerInputClassification;
    readonly deterministic: ReturnType<typeof parseIntent>;
  }
  | { readonly kind: "inquiry"; readonly inquiry: InquiryRequest }
  | { readonly kind: "clarification"; readonly outcome: MasterTurnGatewayOutcome };

/** Prepositions stripped before testing whether a target is a bare pronoun. */
const PRONOUN_TARGET_PREPOSITIONS = /^(?:к|ко|в|во|на|у|о|об|от|до|по|про|с|со|из|за|под|над|перед|между|через|для)\s+/iu;

/** Returns the pronoun surface when the whole target is one, else null. */
function pronounTargetSurface(targetRaw: string | undefined): string | null {
  if (!targetRaw) return null;
  const stripped = targetRaw.trim().replace(/[?!.,;:]+$/u, "").replace(PRONOUN_TARGET_PREPOSITIONS, "").trim();
  if (!stripped || stripped.includes(" ") || !isUnresolvedFocusSurface(stripped)) return null;
  return stripped;
}

/**
 * True when the deterministic proposal addresses its referent only through
 * an unresolved pronoun surface. Such proposals must never execute via a
 * timeout/parse fallback: without a settled focus binding there is no
 * observer-safe referent to act on.
 */
function deterministicHasUnresolvedPronoun(deterministic: ReturnType<typeof parseIntent>): boolean {
  if (deterministic.type === "ActionIntentCommand" || deterministic.type === "InteractionCommand") {
    if (pronounTargetSurface(deterministic.target?.raw) !== null) return true;
    return false;
  }
  if (deterministic.type === "JourneyIntent") {
    return isUnresolvedFocusSurface(deterministic.destination.raw.trim().replace(/[?!.,;:]+$/u, ""));
  }
  return false;
}

/** Specific clarification for a pronoun-bearing proposal that lost its model path. */
function pronounFallbackClarification(): MasterTurnGatewayOutcome {
  return {
    status: "clarification",
    question: "Кого или что ты имеешь в виду? Назови явно.",
    options: rephraseOption(),
  };
}

/**
 * True when a mention surface names a scene person or object (stem word
 * match over labels and known aliases). Used for topic pronouns ("сделаю
 * это"): the recent mention usually means the discussed referent, not one
 * of the knowledge sentences, so the follow-up names it directly.
 */
function mentionNamesSceneReferent(surface: string, scene: MasterTurnSceneContext): boolean {
  const words = surface
    .toLowerCase()
    .replace(/ё/gu, "е")
    .split(/[^a-zа-я0-9]+/iu)
    .filter((word) => word.length > 0);
  if (words.length === 0) return false;
  const labels = [...scene.knownPeople, ...scene.visibleObjects, ...scene.accessibleItems]
    .flatMap((entry) => [entry.label, ...(entry.knownAs ?? [])]);
  return words.some((word) =>
    labels.some((label) =>
      label
        .toLowerCase()
        .replace(/ё/gu, "е")
        .split(/[^a-zа-я0-9]+/iu)
        .some((labelWord) => labelWord.length > 0 && sameRussianStem(word, labelWord)),
    ),
  );
}

/** Player-visible label for an observerRef, or null when it left the scene. */
function sceneLabelForRef(scene: MasterTurnSceneContext, observerRef: string): string | null {  const lists: ReadonlyArray<{ observerRef: string; label?: string; text?: string }> = [
    ...scene.knownPeople,
    ...scene.visibleObjects,
    ...scene.accessibleItems,
    ...scene.knownRoutes,
    ...scene.knownTopics,
  ];
  for (const entry of lists) {
    if (entry.observerRef === observerRef) {
      const label = (entry.label ?? (entry as { text?: unknown }).text);
      if (typeof label === "string" && label.trim().length > 0) return label.trim();
      return null;
    }
  }
  return null;
}

/** Replaces the first whole-word occurrence of a pronoun with a surface. Pronoun forms are closed-vocabulary lowercase letters, safe to inline. */
function substitutePronoun(input: string, pronoun: string, surface: string): string {
  // The focus stack normalizes ё→е, but the player may write either form
  // ("осмотрю её" vs a stored "ее"). Treat е/ё as interchangeable per letter
  // so the rewrite lands regardless of which form the replica used.
  const pattern = pronoun.replace(/[её]/giu, "[её]");
  return input.replace(new RegExp(`(^|[^\\p{L}\\p{N}_])${pattern}($|[^\\p{L}\\p{N}_])`, "iu"), `$1${surface}$2`);
}

function rephraseOption(): readonly [{ readonly optionId: string; readonly label: string }] {
  return [{ optionId: "rephrase", label: "Уточнить намерение" }];
}

/**
 * Deterministic pronoun resolution before any model call. The focus stack
 * binds the replica's single pronoun group against the snapshot scene:
 * a settled binding rewrites the replica with its mention surface for the
 * LLM prompt (the caller keeps it off the fast path so validated plans
 * retain focus/goal/ambiguity metadata), or answers immediately when the
 * rewritten replica is a direct inquiry; an ambiguous binding asks a
 * specific question naming scene candidates — except a topic pronoun whose
 * mention names a scene person/object, which asks about that referent
 * instead of quoting knowledge sentences; a missing binding asks
 * specifically when the turn addresses it, and stays on the LLM path
 * inside larger compounds. Topic bindings on speak ask who to address,
 * other topics nudge with the named topic. Anything else (no pronouns,
 * several groups) returns same so the existing fast-path/LLM flow decides.
 */
/**
 * The surface every pronoun in the replica names, when they all name the
 * SAME referent. «что на нём одето, в каком он насстроении?» carries two
 * pronouns and one addressee; rewriting only one of them (or none) left the
 * model with an unbound pronoun, and the model then hedged about which
 * person the player meant.
 */
export function sharedSinglePronounSurface(bindings: readonly PronounBinding[]): string | null {
  if (bindings.length < 2) return null;
  // Two referents can share one display label ("Незнакомый человек"), so
  // the identity decides — not the wording. Pronouns that name DIFFERENT
  // referents are two groups even when their labels are equal.
  const refs = new Set<string>();
  let surface: string | null = null;
  for (const binding of bindings) {
    if (binding.resolution !== "single" || !binding.mention) return null;
    if (binding.candidates.length !== 1) return null;
    refs.add(binding.candidates[0]!);
    if (surface === null) surface = binding.mention.surface;
    else if (surface !== binding.mention.surface) return null;
  }
  return refs.size === 1 ? surface : null;
}

function resolvePronounsDeterministic(
  input: string,
  classification: PlayerInputClassification,
  deterministic: ReturnType<typeof parseIntent>,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
): PronounStep {
  // A compound the deterministic parser already refused owns the turn: a
  // pronoun inside the refused clause is not a referent of the whole turn.
  // Binding it asked "who exactly" about a person the player never named —
  // a false ambiguity — instead of naming the two actions the player said.
  if (deterministic.type === "ClarificationRequired" && deterministic.clarificationId.startsWith("compound-")) {
    return { kind: "same" };
  }
  const bindings = bindTurnPronouns(input, snapshot.conversation, snapshot.scene.context, snapshot.scene.references);
  if (bindings.length === 0) return { kind: "same" };
  // Pronouns that all name the SAME referent form one group: rewriting them
  // together is what lets the model answer "что на нём одето" about the
  // person the player just addressed.
  const sharedSurface = sharedSinglePronounSurface(bindings);
  if (bindings.length !== 1 && sharedSurface === null) return { kind: "same" };
  const binding: PronounBinding = bindings.length === 1
    ? bindings[0]!
    : { ...bindings[0]!, resolution: "single" as const, mention: { ...bindings[0]!.mention!, surface: sharedSurface! } };
  const scene = snapshot.scene.context;

  if (binding.mention && (classification.kind === "inquiry" || classification.kind === "inquiry_candidate")
    && (binding.resolution === "missing" || binding.classes.includes("topic")
      || snapshot.conversation.recentFocus.some((focus) => focus.identity && focus.turnSeq === binding.mention!.turnSeq && focus.surface === binding.mention!.surface))) return { kind: "same" };

  if (binding.resolution === "ambiguous") {
    // A lone place reference inside a question («Почему я здесь?») never
    // forces a route choice: the question owns its place resolution (the
    // semantic plan binds deictic «здесь» to the current location), and two
    // same-label routes would only produce a useless «X или X» question.
    // Multi-pronoun replicas never reach this branch (bindings.length !== 1).
    if ((classification.kind === "inquiry" || classification.kind === "inquiry_candidate")
      && binding.classes.length === 1
      && binding.classes[0] === "place") {
      return { kind: "same" };
    }
    // A plural entity pronoun inside a question («Как они выглядят?») never
    // forces an early choice either: the semantic plan declares the group
    // explicitly (members re-checked server-side), and a genuinely ambiguous
    // grouping still clarifies at binding time with the same wording.
    // Singular pronouns and non-questions keep the early clarification.
    if ((classification.kind === "inquiry" || classification.kind === "inquiry_candidate")
      && pronounNumber(binding.pronoun, binding.preposition) === "plural"
      && binding.classes.every((entry) => entry === "person" || entry === "thing")) {
      return { kind: "same" };
    }
    // A topic pronoun pinned to a content noun («этот знак») is a
    // determiner, not an anaphor: the noun carries the meaning for the
    // plan-declared subject, so never force a topic choice here. A bare
    // topic pronoun («Что об этом известно?») keeps the early
    // clarification when several topics compete.
    if ((classification.kind === "inquiry" || classification.kind === "inquiry_candidate")
      && binding.classes.length === 1
      && binding.classes[0] === "topic") {
      const words = input.toLowerCase().split(/[^a-zа-я0-9]+/iu).filter((word) => word.length > 0);
      const pinned = words.some((word, index) => word === binding.pronoun && (words[index + 1]?.length ?? 0) >= 3);
      if (pinned) return { kind: "same" };
    }
    // A topic pronoun ("сделаю это") with a mention naming a scene
    // person/object means the discussed referent — not one of the knowledge
    // sentences. Ask about it with the same wording as a settled topic.
    if (
      binding.classes.length === 1
      && binding.classes[0] === "topic"
      && binding.mention
      && mentionNamesSceneReferent(binding.mention.surface, scene)
    ) {
      const classified = unclearPrimaryAction({
        surface: binding.mention.surface,
        speak: deterministic.type === "ActionIntentCommand" && deterministic.operation === "speak",
      });
      emitMasterTurnDiagnostic(options?.diagnostics, {
        category: "pronoun_topic",
        outcome: "clarification",
        phase: "routing",
        correlationId: options?.correlationId,
        worldTime: options?.worldTime,
      });
      return { kind: "clarification", outcome: { status: "clarification", question: classified.question, options: classified.options } };
    }
    // Frame continuity: each named candidate travels as a selectable
    // option (candidate-N) so an exact answer resolves first-try instead
    // of looping. The generic rephrase stays last.
    const named = binding.candidates.slice(0, 3)
      .map((candidate) => ({ candidate, label: sceneLabelForRef(scene, candidate) }))
      .filter((entry): entry is { candidate: string; label: string } => entry.label !== null)
      .slice(0, 3);
    if (named.length === 0) return { kind: "same" };
    const labels = named.map((entry) => entry.label);
    const hasPerson = binding.classes.includes("person");
    const hasThing = binding.classes.includes("thing");
    const classified = hasPerson && !hasThing
      ? multipleReferents(labels, true)
      : !hasPerson && hasThing
        ? multipleThings(labels)
        : multipleReferents(labels, false);
    const candidateOptions = named.map((entry, index) => ({
      optionId: `candidate-${index + 1}`,
      label: entry.label,
      referentRefs: [entry.candidate],
    }));
    const questionOptions = [...candidateOptions, ...classified.options];
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "pronoun_ambiguous",
      outcome: "clarification",
      phase: "routing",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    // Structured candidate (review P1): the deterministic intent plus its
    // fillable slot, so an exact answer patches and revalidates without a
    // second model call. The revision pins the asking scene.
    const executable = deterministic.type === "ActionIntentCommand" || deterministic.type === "InteractionCommand" || deterministic.type === "JourneyIntent"
      ? deterministic
      : null;
    const slot: AmbiguitySlot | null = !executable ? null
      : executable.type === "ActionIntentCommand" && (executable.operation === "speak" || executable.operation === "call") ? "addressee"
      : executable.type === "JourneyIntent" ? "destination"
      : "target";
    return {
      kind: "clarification",
      outcome: {
        status: "clarification",
        question: classified.question,
        options: questionOptions,
        ...(executable && slot ? { framed: { slot, intent: executable, revision: snapshot.scene.context.revision } } : {}),
      },
    };
  }

  if (binding.resolution === "missing") {
    const hasPerson = binding.classes.includes("person");
    const hasThing = binding.classes.includes("thing");
    const hasTopic = binding.classes.includes("topic");
    const hasPlace = binding.classes.includes("place");
    // A deictic place word inside a question («Где я и почему я тут
    // оказался?») is not a missing journey destination: the inquiry owns its
    // own place resolution (semantic question plan, T3), so never ask
    // «куда именно» for a question turn.
    if (hasPlace && (classification.kind === "inquiry" || classification.kind === "inquiry_candidate")) {
      return { kind: "same" };
    }
    // A plural entity pronoun inside a question («Как они выглядят?») never
    // asks here either: the number filter legitimately empties
    // masculine-singular labels that a group question still means, and the
    // semantic plan declares the group explicitly (genuinely absent groups
    // settle as absent/memory at binding time). Singular pronouns keep the
    // specific question; non-questions are untouched.
    if ((classification.kind === "inquiry" || classification.kind === "inquiry_candidate")
      && !hasTopic && !hasPlace
      && pronounNumber(binding.pronoun, binding.preposition) === "plural") {
      return { kind: "same" };
    }
    // Person/thing pronouns inside a larger compound (e.g. "Подойду к ней
    // и осмотрюсь") stay on the LLM path so a valid ambient primary is not
    // lost; a sole pronoun target or a question still asks specifically.
    // Topic/place pronouns always name their follow-up directly.
    if (!hasTopic && !hasPlace) {
      const addressed = classification.kind === "action" || classification.kind === "speech"
        ? pronounTargetSurface(
          deterministic.type === "ActionIntentCommand" || deterministic.type === "InteractionCommand"
            ? deterministic.target?.raw
            : undefined,
        ) ?? (deterministic.type === "JourneyIntent" && isUnresolvedFocusSurface(deterministic.destination.raw.trim())
          ? deterministic.destination.raw.trim()
          : null)
        : null;
      if (!addressed && classification.kind !== "inquiry_candidate") return { kind: "same" };
    }
    const mention = binding.mention?.surface;
    const classified = missingReferent({
      kind: hasTopic ? "topic" : hasPlace ? "place"
        : mention ? "either"
        : hasPerson && !hasThing ? "person"
        : !hasPerson && hasThing ? "thing" : "either",
      ...(mention ? { mention } : {}),
    });
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "pronoun_missing",
      outcome: "clarification",
      phase: "routing",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return { kind: "clarification", outcome: { status: "clarification", question: classified.question, options: classified.options } };
  }

  if (binding.resolution !== "single" || !binding.mention) return { kind: "same" };
  const surface = binding.mention.surface;

  // Topic bindings never rewrite an action: they name the follow-up question.
  if (binding.classes.length === 1 && binding.classes[0] === "topic") {
    const classified = unclearPrimaryAction({
      surface,
      speak: deterministic.type === "ActionIntentCommand" && deterministic.operation === "speak",
    });
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "pronoun_topic",
      outcome: "clarification",
      phase: "routing",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return { kind: "clarification", outcome: { status: "clarification", question: classified.question, options: classified.options } };
  }

  // Person/thing/place binding: does this turn actually address it?
  const targetSurface = classification.kind === "action" || classification.kind === "speech"
    ? pronounTargetSurface(
      deterministic.type === "ActionIntentCommand" || deterministic.type === "InteractionCommand"
        ? deterministic.target?.raw
        : undefined,
    )
    : null;
  const journeySurface = deterministic.type === "JourneyIntent" && isUnresolvedFocusSurface(deterministic.destination.raw.trim())
    ? deterministic.destination.raw.trim()
    : null;
  const pronounInTarget = targetSurface ?? journeySurface;
  const candidateQuestion = classification.kind === "inquiry_candidate";
  if (!pronounInTarget && !candidateQuestion) return { kind: "same" };

  const rewritten = sharedSurface !== null
    ? bindings.reduce((text, entry) => substitutePronoun(text, entry.pronoun, sharedSurface), input)
    : substitutePronoun(input, binding.pronoun, surface);
  if (rewritten === input) return { kind: "same" };
  const next = classifyPlayerInput(rewritten, parseIntent);
  if (next.kind === "inquiry") {
    // A resolved pronoun may turn a candidate into a direct question
    // ("А что за ней?" → "А что за Ограда?"). Answer it on the read-only
    // inquiry path: there is no executable intent to validate or run.
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "pronoun_resolved",
      outcome: "accepted",
      phase: "routing",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return { kind: "inquiry", inquiry: next.inquiry };
  }
  const nextDeterministic = next.kind === "inquiry_candidate" ? parseIntent(rewritten) : next.intent;
  if ((next.kind === "action" || next.kind === "speech")
    && nextDeterministic !== null
    && (nextDeterministic.type === "ActionIntentCommand" || nextDeterministic.type === "InteractionCommand" || nextDeterministic.type === "JourneyIntent")
    && !(nextDeterministic.type === "ActionIntentCommand" && nextDeterministic.operation === "unknown")) {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "pronoun_resolved",
      outcome: "accepted",
      phase: "routing",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return { kind: "rewritten", input: rewritten, classification: next, deterministic: nextDeterministic };
  }
  return { kind: "same" };
}

/**
 * The single meta option id: a rephrase is never a frame selection, so it
 * never consumes a replica. Checked by exact id, never by prefix.
 */
function isFrameSelectable(option: ClarificationOption): boolean {
  return option.optionId !== "rephrase";
}

/**
 * Fills one referent slot of a stored proposal with the chosen answer and
 * drops the resolved ambiguity. The contextual validator re-checks the
 * patched proposal (observerRef/surface consistency included), so a wrong
 * slot guess degrades to re-interpretation instead of executing.
 */
function patchProposalReferent(
  proposal: TurnProposalV2,
  slot: AmbiguitySlot,
  observerRef: string,
  surface: string,
): TurnProposalV2 {
  const { ambiguity: _resolved, ...rest } = proposal;
  void _resolved;
  const referent = freeze({ role: slot, observerRef, surface });
  return freeze({
    ...rest,
    ...(slot === "target" ? { target: referent } : {}),
    ...(slot === "addressee" ? { addressedEntity: referent } : {}),
    ...(slot === "destination" && rest.primaryIntent?.kind === "journey"
      ? { primaryIntent: freeze({ ...rest.primaryIntent, destination: referent }) }
      : {}),
    referents: freeze(rest.referents.map((entry) => entry.role === slot ? referent : entry)),
  }) as TurnProposalV2;
}
function observerSafeLabelForRef(scene: MasterTurnSceneSnapshot, observerRef: string): string | null {
  const context = scene.context;
  const entries = [
    ...context.knownPeople,
    ...context.visibleObjects,
    ...context.accessibleItems,
    ...context.knownRoutes,
    ...context.knownTopics.map((topic) => ({ observerRef: topic.observerRef, label: topic.text })),
  ];
  return entries.find((entry) => entry.observerRef === observerRef)?.label ?? null;
}

function patchQuestionPlanSubject(
  proposal: TurnProposalV2,
  subjectId: string,
  observerRef: string,
  surface: string,
): TurnProposalV2 | null {
  const questionPlan = proposal.questionPlan;
  if (!questionPlan || !questionPlan.parts.some((part) => part.subjectRefs.includes(subjectId))) return null;
  const subject = questionPlan.subjects.find((entry) => entry.id === subjectId);
  if (!subject || subject.kind !== "entity") return null;
  const subjects = questionPlan.subjects.map((entry) => entry.id === subjectId
    ? freeze({ ...entry, observerRef, surface })
    : entry);
  return freeze({
    ...proposal,
    questionPlan: freeze({ ...questionPlan, subjects: freeze(subjects) }),
  });
}

function frameQuestionSubject(
  proposal: TurnProposalV2,
  subjectId: string,
  originalInput: string,
  revision: { readonly worldTime: number; readonly eventNumber: number },
): FramedClarification | undefined {
  // A continuation must replay the exact player replica. Never persist a
  // truncated input and then validate it as if it were the original question.
  if (originalInput.length > CONVERSATION_MEMORY_MAX_QUESTION) return undefined;
  return { slot: "question_subject", subjectId, proposal, originalInput, revision };
}

/**
 * Resolves only a question ambiguity whose alternatives are observable
 * people in this scene. Semantic alternatives remain a clarification.
 */
function questionAmbiguityPeopleRefs(
  proposal: TurnProposalV2,
  scene: MasterTurnSceneSnapshot,
): ReadonlySet<string> | null {
  const ambiguity = proposal.ambiguity;
  if (!ambiguity || ambiguity.kind !== "question") return null;
  const refs = new Set<string>();
  for (const candidate of ambiguity.candidates) {
    const words = normalizeFrameText(candidate).split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= 3)
      .map((word) => stemRussianToken(word));
    if (words.length === 0) return null;
    const matches = scene.context.knownPeople.filter((person) => {
      const labels = [person.label, ...(person.knownAs ?? [])];
      return labels.some((label) => {
        const labelWords = normalizeFrameText(label).split(/[^\p{L}\p{N}]+/u)
          .filter((word) => word.length >= 3)
          .map((word) => stemRussianToken(word));
        return words.every((word) => labelWords.includes(word));
      });
    });
    if (matches.length === 0) return null;
    for (const person of matches) refs.add(person.observerRef);
  }
  return refs.size > 0 ? refs : null;
}

type QuestionAmbiguityResolution =
  | { readonly status: "resolved"; readonly proposal: TurnProposalV2 }
  | { readonly status: "clarification"; readonly outcome: MasterTurnGatewayOutcome };

function resolveQuestionSubjectAmbiguity(
  proposal: TurnProposalV2,
  input: string,
  snapshot: MasterTurnSnapshot,
): QuestionAmbiguityResolution | null {
  if (proposal.ambiguity?.kind !== "question"
    || proposal.kind !== "inquiry"
    || proposal.primaryIntent !== null
    || !proposal.questionPlan
    || proposal.supportingClauses.length > 0
    || proposal.target !== undefined
    || proposal.addressedEntity !== undefined) return null;

  const candidateRefs = questionAmbiguityPeopleRefs(proposal, snapshot.scene);
  if (!candidateRefs) return null;
  const linkedEntitySubjects = proposal.questionPlan.subjects.filter((subject) =>
    subject.kind === "entity"
    && proposal.questionPlan!.parts.some((part) => part.subjectRefs.includes(subject.id)),
  );
  // A single subject slot is required. Multi-entity questions keep the
  // model's ambiguity instead of silently selecting one side.
  if (linkedEntitySubjects.length !== 1) return null;
  const subject = linkedEntitySubjects[0]!;
  const { ambiguity: _ambiguity, ...base } = proposal;
  void _ambiguity;
  const binding = resolveQuestionPlanBindings(
    base.questionPlan!,
    snapshot.scene.context,
    snapshot.conversation,
    snapshot.scene.references,
  );

  if (binding.status === "clarification") {
    if (binding.subjectId !== subject.id) return null;
    const optionRefs = new Set(binding.options.flatMap((option) => option.referentRefs ?? []));
    if (optionRefs.size !== candidateRefs.size || [...candidateRefs].some((ref) => !optionRefs.has(ref))) return null;
    const framed = frameQuestionSubject(base as TurnProposalV2, subject.id, input, snapshot.scene.context.revision);
    return {
      status: "clarification",
      outcome: {
        status: "clarification",
        question: binding.question,
        options: binding.options,
        framed,
      },
    };

  }

  const resolved = binding.bindings.find((entry) => entry.subject.id === subject.id);
  if (!resolved || resolved.resolution !== "resolved" || !resolved.resolvedRef
    || !candidateRefs.has(resolved.resolvedRef)) return null;
  const surface = observerSafeLabelForRef(snapshot.scene, resolved.resolvedRef);
  if (!surface) return null;
  const questionPlan = base.questionPlan!;
  const subjects = questionPlan.subjects.map((entry) => entry.id === subject.id
    ? freeze({ ...entry, observerRef: resolved.resolvedRef!, surface })
    : entry);
  return {
    status: "resolved",
    proposal: freeze({
      ...base,
      questionPlan: freeze({ ...questionPlan, subjects: freeze(subjects) }),
    }) as TurnProposalV2,
  };
}

/**
 * Fills the unresolved slot of a stored deterministic intent with the
 * chosen answer surface. World-side resolution happens later at preflight
 * against the bound label. Returns null for shapes with no such slot.
 */
function patchExecutableIntent(
  intent: ExecutableIntent,
  slot: AmbiguitySlot,
  surface: string,
): ExecutableIntent | null {
  if (slot === "target" && intent.type === "InteractionCommand") {
    return freeze({ ...intent, target: freeze({ raw: surface }) });
  }
  if (slot === "target" && intent.type === "ActionIntentCommand" && intent.operation === "approach") {
    return freeze({ ...intent, target: freeze({ raw: surface }) });
  }
  if (slot === "addressee" && intent.type === "ActionIntentCommand"
    && (intent.operation === "speak" || intent.operation === "call")) {
    return freeze({ ...intent, target: freeze({ raw: surface }) });
  }
  if (slot === "destination" && intent.type === "JourneyIntent") {
    return freeze({ ...intent, destination: freeze({ raw: surface }) });
  }
  return null;
}

/**
 * Resolves a frame answer against the closed structured candidate (review
 * P1): a fresh scene revision revalidates the slot-filled proposal or
 * intent with no model call. A stale revision, a failed revalidation or
 * any shape surprise returns null so the caller falls back to
 * re-interpretation. Never throws.
 */
function tryResolveFramed(
  pending: NonNullable<MasterConversationContext["pendingClarification"]>,
  label: string,
  observerRef: string,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome | null {
  const framed = pending.framed;
  if (!framed) return null;
  const revision = snapshot.scene.context.revision;
  const isQuestionSubject = framed.slot === "question_subject";
  if (!isQuestionSubject && (framed.revision.worldTime !== revision.worldTime || framed.revision.eventNumber !== revision.eventNumber)) return null;
  try {
    if (framed.proposal && isQuestionSubject) {
      if (!framed.subjectId || !framed.originalInput) return null;
      const surface = observerSafeLabelForRef(snapshot.scene, observerRef);
      if (!surface) return null;
      const patched = patchQuestionPlanSubject(framed.proposal, framed.subjectId, observerRef, surface);
      if (!patched) return null;
      const staticCheck = validateTurnProposal(patched);
      if (staticCheck.status !== "accepted") return null;
      const validation = validateMasterTurnPlan({
        proposal: staticCheck.proposal,
        scene: snapshot.scene,
        world: snapshot.world,
        rawText: framed.originalInput,
      });
      if (validation.status !== "accepted") return null;
      const round = buildQuestionRound(staticCheck.proposal, validation.plan, snapshot, framed.originalInput, options);
      if (round.status === "clarification") {
        return {
          status: "clarification",
          question: round.question,
          options: round.options,
          ...(round.framed ? { framed: round.framed } : {}),
        };
      }
      if (!round.spec) return null;
      emitMasterTurnDiagnostic(options?.diagnostics, {
        category: "clarification_resolved",
        outcome: "plan",
        phase: "routing",
        correlationId: options?.correlationId,
        worldTime: options?.worldTime,
        referentCount: 1,
      });
      return {
        status: "plan",
        plan: validation.plan,
        scene: snapshot.scene,
        questionRound: round.spec,
        pendingLink: resolvesLink(pending.turnSeq),
      };
    }
    if (framed.slot === "question_subject") return null;
    if (framed.proposal) {
      const staticCheck = validateTurnProposal(framed.proposal);
      if (staticCheck.status !== "accepted") return null;
      const patched = patchProposalReferent(staticCheck.proposal, framed.slot, observerRef, label);
      const validation = validateMasterTurnPlan({ proposal: patched, scene: snapshot.scene, world: snapshot.world, rawText: pending.originalInput ?? "" });
      if (validation.status !== "accepted") return null;
      emitMasterTurnDiagnostic(options?.diagnostics, {
        category: "clarification_resolved",
        outcome: "plan",
        phase: "routing",
        correlationId: options?.correlationId,
        worldTime: options?.worldTime,
        referentCount: 1,
      });
      return { status: "plan", plan: validation.plan, scene: snapshot.scene, pendingLink: resolvesLink(pending.turnSeq) };
    }
    if (framed.intent) {
      const selectedSurface = framed.slot === "target"
        && framed.intent.type === "ActionIntentCommand"
        && framed.intent.operation === "approach"
        ? observerSafeTargetSurfaceForRef(snapshot.scene, observerRef)
        : label;
      if (!selectedSurface) return null;
      const patched = patchExecutableIntent(framed.intent, framed.slot, selectedSurface);
      if (!patched) return null;
      if (!validateActionProposal(patched).ok) return null;
      emitMasterTurnDiagnostic(options?.diagnostics, {
        category: "clarification_resolved",
        outcome: "deterministic",
        phase: "routing",
        correlationId: options?.correlationId,
        worldTime: options?.worldTime,
        referentCount: 1,
      });
      return { status: "deterministic", intent: patched, pendingLink: resolvesLink(pending.turnSeq) };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Consumes a pending clarification frame before the parser/LLM (review
 * P1). Selection is checked by option data, never by id prefix: every
 * non-rephrase option is matchable, an action patch runs its own text, a
 * referent choice fills the stored slot (revalidated, no second model
 * call) or re-runs the framed original against the restricted scene.
 * Anything else falls through untouched so standalone replicas proceed
 * under the legacy close rules. Returns null when no frame applies.
 */
const CANCEL_CLARIFICATION_PATTERN = /^(?:(?:ладно|хорошо|ну\s+и\s+ладно|окей)\s*[,—-]?\s*)?(?:забудь(?:\s+об\s+этом|\s+про\s+это)?|неважно|не\s+важно|проехали|оставим\s+это|отбой|ничего\s*[,—-]?\s*забудь)$/iu;

async function interpretFramedInput(
  input: string,
  snapshot: MasterTurnSnapshot,
  router: ModelRouter | null,
  options?: MasterTurnGatewayOptions,
): Promise<MasterTurnGatewayOutcome | null> {
  const pending = snapshot.conversation.pendingClarification ?? null;
  if (!pending || !pending.originalInput) return null;
  const norm = normalizeFrameText(input);
  if (CANCEL_CLARIFICATION_PATTERN.test(norm)) {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "clarification_resolved",
      outcome: "inquiry",
      phase: "routing",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
      referentCount: 0,
    });
    return {
      status: "inquiry",
      inquiry: Object.freeze({
        type: "InquiryRequest" as const,
        queryId: "current_location" as const,
        rawText: input,
        confidence: 1,
        source: "deterministic" as const,
      }),
      pendingLink: resolvesLink(pending.turnSeq),
    };
  }
  const selectable = (pending.options ?? []).filter(isFrameSelectable);
  if (selectable.length === 0) return null;
  const match = matchFrameOption(input, selectable);
  if (match.status === "none" || match.status === "ambiguous") return null;
  const chosen = match.option;
  // An action alternative answers by doing the named part: run its own
  // text, never the whole compound again.
  if (chosen.intentPatch?.actionText) {
    const inner = await interpretMasterTurn(chosen.intentPatch.actionText, snapshot, router, { ...options, suppressFrame: true });
    if (inner.status === "unsupported" || inner.status === "unavailable") return inner;
    if (inner.status !== "deterministic" && inner.status !== "inquiry" && inner.status !== "plan") return null;
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "clarification_resolved",
      outcome: inner.status,
      phase: "routing",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
      referentCount: 0,
    });
    return { ...inner, pendingLink: resolvesLink(pending.turnSeq) };
  }
  const storedRefs = (chosen.referentRefs ?? []).filter((ref) => snapshot.scene.references.has(ref));
  const refs = storedRefs.length > 0 ? storedRefs : frameOptionRefs(chosen.label, snapshot.scene.context);
  if (refs.length === 0) {
    // Explicit refs gone stale: the named entity is gone, say so. A bare
    // label with no scene resolution falls through instead — the replica
    // may be its own action, not an answer.
    if (chosen.referentRefs?.length) {
      const classified = missingReferent({ kind: "either", mention: chosen.label });
      emitMasterTurnDiagnostic(options?.diagnostics, {
        category: "clarification_returned",
        outcome: "clarification",
        phase: "fallback",
        correlationId: options?.correlationId,
        worldTime: options?.worldTime,
      });
      return { status: "clarification", question: classified.question, options: classified.options };
    }
    return null;
  }
  const framed = tryResolveFramed(pending, chosen.label, refs[0]!, snapshot, options);
  if (framed) return framed;
  const forced = restrictSceneToRefs(snapshot, new Set(refs));
  const inner = await interpretMasterTurn(pending.originalInput, forced, router, {
    ...options, gmContextBundle: undefined, suppressFrame: true,
  });
  if (inner.status === "unsupported" || inner.status === "unavailable") return inner;
  // When the original input was a compound that now split into action options
  // («подхожу к архивисту» / «приветствую его») and the player's current reply
  // already names one of those action options («я же сказал, к архивисту»),
  // execute that matched action option immediately instead of asking a second
  // clarification.
  if (inner.status === "clarification") {
    const innerSelectable = inner.options.filter((opt) => isFrameSelectable(opt) && Boolean(opt.intentPatch?.actionText));
    if (innerSelectable.length > 0) {
      const subMatch = matchFrameOption(input, innerSelectable);
      if (subMatch.status === "matched" && subMatch.option.intentPatch?.actionText) {
        const subInner = await interpretMasterTurn(subMatch.option.intentPatch.actionText, forced, router, {
          ...options, gmContextBundle: undefined, suppressFrame: true,
        });
        if (subInner.status === "deterministic" || subInner.status === "inquiry" || subInner.status === "plan") {
          emitMasterTurnDiagnostic(options?.diagnostics, {
            category: "clarification_resolved",
            outcome: subInner.status,
            phase: "routing",
            correlationId: options?.correlationId,
            worldTime: options?.worldTime,
            referentCount: refs.length,
          });
          return { ...subInner, pendingLink: resolvesLink(pending.turnSeq) };
        }
      }
    }
  }
  emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "clarification_resolved",
    outcome: inner.status,
    phase: "routing",
    correlationId: options?.correlationId,
    worldTime: options?.worldTime,
    referentCount: refs.length,
  });
  // A NEW clarification does not resolve the pending one: it replaces it.
  // Marking it as "resolves" would drop the live question from the
  // context, so the player's next answer would have nothing to bind to
  // and the master would ask the same question again.
  return inner.status === "clarification" ? inner : { ...inner, pendingLink: resolvesLink(pending.turnSeq) };
}

/**
 * Deterministic compound resolution (plan_9 §1): a replica that carries at
 * least one understood question is resolved WITHOUT the model — one safe
 * primary action plus every understood question in one plan, or a specific
 * clarification naming the parts. Pure classification: it reads no world and
 * emits no events; the resulting plan is revalidated inside the queue like
 * any other. Returns null when the replica is not a compound with questions.
 */
/**
 * True when the recognized deterministic inquiry covers the WHOLE replica
 * (ADR-0028 amendment 2026-09-27). One clause is the whole replica; two or
 * more clauses («Где я и почему я тут оказался?») mean the pattern matched
 * only a part of the player's text, so the early answer would silently drop
 * the companion clause. Called only after the deterministic compound resolver
 * declined the replica.
 */
function inquiryCoversWholeReplica(input: string): boolean {
  const clauses = classifyReplicaClauses(input, parseIntent);
  return clauses.actions.length + clauses.inquiries.length + clauses.unknown.length < 2;
}

/**
 * Binds an explicitly named withdraw target to the current scene engagement.
 * The domain operation itself remains targetless; this adapter strips the
 * named surface only when the observer-safe resolver proves it is the exact
 * contact whose engagement would be cleared. It never picks a first match.
 */
function resolveTargetedWithdraw(input: string, snapshot: MasterTurnSnapshot): MasterTurnGatewayOutcome | null {
  const match = /^(?:я\s+)?(?:отхожу|отступаю|отойти|отступить|отступлю|отойду)\s+от\s+(.+?)\s*[.!?…]*$/iu.exec(input.trim());
  if (!match) return null;

  const targetSurface = match[1]?.trim().replace(/[.!?…]+$/u, "").trim();
  const engagement = snapshot.world.sceneEngagement;
  const clarification = (question: string): MasterTurnGatewayOutcome => ({
    status: "clarification",
    question,
    options: [{ optionId: "rephrase", label: "Уточнить цель" }],
  });
  if (!targetSurface || !engagement || engagement.locationId !== snapshot.world.currentLocationId) {
    return clarification("Сейчас нет установленного сближения, от которого можно отойти.");
  }

  const target = resolveApproachTarget(snapshot.world, targetSurface);
  if (target.kind !== "contact" || target.ref !== engagement.targetRef) {
    return clarification("Ты не стоишь рядом с названным человеком, поэтому отойти от него сейчас нельзя.");
  }

  const bareWithdraw = parseIntent("отойти");
  if (bareWithdraw.type !== "ActionIntentCommand" || bareWithdraw.operation !== "withdraw") {
    return clarification("Не удалось безопасно определить действие. Попробуй ещё раз.");
  }
  const intent: ActionIntentCommand = { ...bareWithdraw, rawText: input };
  const structural = validateActionProposal(intent);
  if (!structural.ok) return clarification(structural.clarification);
  return { status: "deterministic", intent };
}

function resolveDeterministicCompound(
  input: string,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome | null {
  const clauses = classifyReplicaClauses(input, parseIntent);
  // A single-clause replica is not a compound: the normal path owns it.
  if (clauses.actions.length + clauses.inquiries.length < 2) return null;
  // A part the deterministic layer did not understand keeps the honest,
  // entity-naming clarification path instead of being dropped.
  if (clauses.unknown.length > 0) return null;

  const revision = Object.freeze({ worldTime: snapshot.world.time, eventNumber: snapshot.world.eventNumber });
  const buildPlan = (kind: "mixed" | "inquiry", intent: ExecutableIntent | null): ValidatedMasterTurnPlan => Object.freeze({
    contextRevision: revision,
    kind,
    execution: intent ? Object.freeze({ intent }) : null,
    postActionInquiries: Object.freeze(clauses.inquiries.map((clause) => clause.inquiry)),
    metaInquiry: null,
    deferredClauses: Object.freeze([]),
    focus: Object.freeze([]),
    goal: null,
    conversationRelation: null,
  });
  const emitResolved = (): void => emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "deterministic_compound_resolved",
    outcome: "accepted",
    phase: "fast_path",
    correlationId: options?.correlationId,
    worldTime: options?.worldTime,
    clauseCount: clauses.actions.length + clauses.inquiries.length,
  });

  if (clauses.actions.length === 0) {
    emitResolved();
    return { status: "plan", plan: buildPlan("inquiry", null), scene: snapshot.scene };
  }
  if (clauses.actions.length > 1) {
    const classified = conflictingActions(clauses.actions.map((clause) => clause.text));
    return { status: "clarification", question: classified.question, options: classified.options };
  }
  const action = clauses.actions[0]!;
  const structural = validateActionProposal(action.intent);
  if (!structural.ok) {
    return {
      status: "clarification",
      question: structural.clarification,
      options: [{ optionId: "rephrase", label: "Переформулировать действие" }],
    };
  }
  emitResolved();
  return { status: "plan", plan: buildPlan("mixed", action.intent), scene: snapshot.scene };
}

/**
 * Deterministic meta recognizer (read-only UI help). These phrases need no
 * model: they are unambiguous requests for help, map to a closed meta
 * operation and never touch the world. Returns null when the replica is not a
 * recognised meta request.
 */
const DETERMINISTIC_META_PATTERNS: readonly (readonly [TurnMetaOperation, RegExp])[] = [
  ["repeat_last_answer", /^(?:(?:повтори|повторить|скажи\s+заново|скажи\s+еще\s+раз)(?:\s*,?\s*(?:что\s+(?:ты\s+)?(?:только\s+что\s+|сейчас\s+)?(?:сказал|говорил|ответил)|(?:последний\s+|свой\s+)?ответ|еще\s+раз|пожалуйста))?|что\s+ты\s+(?:только\s+что\s+|сейчас\s+)?(?:сказал|говорил|ответил))\s*[.!?]*$/iu],
  ["explain_available_actions", /^(?:какие\s+действия|что\s+я\s+(?:умею|могу\s+(?:делать|сделать))|что\s+(?:мне\s+|тут\s+|здесь\s+|сейчас\s+)?можно\s+сделать|что\s+(?:мне\s+)?(?:тут\s+|здесь\s+|сейчас\s+)?(?:делать|предпринять)|с\s+чего\s+(?:мне\s+|лучше\s+)?начать|что\s+посоветуешь|какие\s+(?:у\s+меня\s+)?варианты)/iu],
  ["open_map_hint", /^(?:открой|открыть|покажи|показать)\s+карт/iu],
  ["explain_interface", /^(?:объясни|как\s+пользоваться)\s+(?:интерфейс|управление)/iu],
];

const MASTER_CHECKIN_PATTERN = /^(?:(?:привет|здравствуй|здравствуйте|добрый\s+день|добрый\s+вечер|эй|слушай)\s*[,!]?\s*(?:мастер|ведущий)|(?:мастер|ведущий)\s*[,!]?\s*(?:ты\s+(?:тут|здесь)|слышишь(?:\s+меня)?|привет|здравствуй))\s*[.!?]*$/iu;

const DISAMBIGUATION_TAIL_PATTERN = /(?:(?:имею|имеешь)\s+в\s*виду|имею\s+ввиду|говорю\s+про|под\s+\S+\s+я\s+имею(?:\s+в\s*виду|\s+ввиду)?|значит\s+под\s+\S+)\s+(.+)$/iu;

function resolveMasterConversationalCheckIn(
  input: string,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome | null {
  const normalized = input.trim().toLowerCase().replace(/ё/gu, "е");
  if (!MASTER_CHECKIN_PATTERN.test(normalized)) return null;
  emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "deterministic_fast_path",
    outcome: "accepted",
    phase: "fast_path",
    correlationId: options?.correlationId,
    worldTime: options?.worldTime,
    queryId: "visible_scene",
  });
  return {
    status: "inquiry",
    inquiry: Object.freeze({
      type: "InquiryRequest" as const,
      queryId: "visible_scene" as const,
      rawText: input,
      confidence: 1,
      source: "deterministic" as const,
    }),
  };
}

/**
 * Resolves an explicit referent disambiguation («когда я говорю архивист, я
 * имею в виду Архивиста Речного Стража», «я имею в виду первого архивиста»):
 * binds the named tail against the current scene and returns a read-only
 * focused inquiry (0 events, 0 ticks) that confirms the referent and records
 * it in conversation focus for subsequent pronouns.
 */
function resolveExplicitReferentStatement(
  input: string,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome | null {
  if (!isReferentDisambiguationInput(input)) return null;
  // This fast path is only a standalone referent answer. If the replica also
  // asks a question or carries another clause, preserve the whole input path.
  if (replicaAsksQuestion(input) || splitReplicaClauses(input).length > 1) return null;
  const tailMatch = DISAMBIGUATION_TAIL_PATTERN.exec(input.trim());
  const targetPhrase = (tailMatch?.[1] ?? input).trim().replace(/[?!.,;:]+$/u, "").trim();
  if (!targetPhrase) return null;
  const context = snapshot.scene.context;
  const entries = [
    ...context.knownPeople.map((entry) => ({
      observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs,
      addressForms: entry.portrait?.addressForms ?? [],
      ...((entry.portrait?.publicRole ?? entry.portrait?.distinguishingFeatures?.slice(0, 2).join("; "))
        ? { disambiguator: entry.portrait.publicRole ?? entry.portrait.distinguishingFeatures?.slice(0, 2).join("; ") }
        : {}),
    })),
    ...context.visibleObjects.map((entry) => ({ observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs })),
    ...context.accessibleItems.map((entry) => ({ observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs })),
    ...context.knownRoutes.map((entry) => ({ observerRef: entry.observerRef, label: entry.label, knownAs: entry.knownAs })),
  ];
  const bound = bindSceneSurface(targetPhrase, entries);
  const pending = snapshot.conversation.pendingClarification;
  if (bound.status === "unique") {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "deterministic_fast_path",
      outcome: "accepted",
      phase: "fast_path",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
      queryId: "visible_scene",
      referentCount: 1,
    });
    return {
      status: "inquiry",
      inquiry: Object.freeze({
        type: "InquiryRequest" as const,
        queryId: "visible_scene" as const,
        rawText: input,
        confidence: 1,
        source: "deterministic" as const,
        focus: Object.freeze({ observerRef: bound.entry.observerRef, surface: bound.entry.label }),
      }),
      ...(pending ? { pendingLink: resolvesLink(pending.turnSeq) } : {}),
    };
  }
  if (bound.status === "ambiguous") {
    const personOnly = bound.entries.every((entry) => snapshot.scene.references.get(entry.observerRef)?.kind === "person");
    const nounPhrase = personOnly ? "К кому именно" : "Кого или что именно";
    const options: ClarificationOption[] = bound.entries.map((entry, index) => ({
      optionId: `candidate-${index + 1}`,
      label: bound.labels[index] ?? entry.label,
      referentRefs: Object.freeze([entry.observerRef]),
    }));
    return {
      status: "clarification",
      question: `${nounPhrase} — ${bound.labels.join(" или ")}?`,
      options: Object.freeze([...options, { optionId: "rephrase", label: "Уточнить намерение" }]),
    };
  }
  return null;
}

/**
 * Resolves the narrow read-side request "Хочу поговорить с ним/ней" from a
 * unique, persisted person focus before the live Director sees the turn.
 * The server owns referent binding; the accepted social act is the existing
 * closed ask_topic response and creates neither Events nor time. Legacy
 * target/addressee focus may opt into exclusive resolution only here.
 */
function resolvePronounConversationTopic(
  input: string,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome | null {
  if (!/^(?:я\s+)?хочу\s+поговорить\s+с\s+(?:ним|ней)[.!?]*$/iu.test(input.trim())) return null;
  const bindings = bindTurnPronouns(input, snapshot.conversation, snapshot.scene.context, snapshot.scene.references, {
    resolveUniqueLegacyTargetFocus: true,
  });
  if (bindings.length !== 1) return null;
  const binding = bindings[0]!;
  if (binding.resolution !== "single" || binding.candidates.length !== 1 || !binding.classes.includes("person")) return null;
  const observerRef = binding.candidates[0]!;
  const reference = snapshot.scene.references.get(observerRef);
  if (!reference || reference.kind !== "person") return null;

  let bundle: GmContextBundle;
  try {
    bundle = options?.gmContextBundle ?? buildGmContext({
      scene: snapshot.scene.context,
      conversation: snapshot.conversation,
      sceneReferences: snapshot.scene.references,
      npcDossiers: snapshot.world.npcDossiers,
    });
  } catch {
    return null;
  }
  const handle = [...bundle.handleToObserverRef.entries()]
    .find(([, candidate]) => candidate === observerRef)?.[0];
  if (!handle) return null;
  const decision: GmTurnDecision = {
    schemaVersion: 2,
    addressee: { kind: "npc", handle },
    kind: "conversation",
    response: { segments: [{ kind: "social", act: "ask_topic" }] },
  };
  const outcome = applyGmDirectorDecision(decision, bundle, input, snapshot);
  if (outcome) {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "deterministic_fast_path",
      outcome: "accepted",
      phase: "routing",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
      queryId: "conversation_topic",
      referentCount: 1,
    });
  }
  return outcome;
}

/** Continue a bounded topic prompt without asking the same open question again. */
function resolveConversationTopicAnswer(
  input: string,
  snapshot: MasterTurnSnapshot,
): MasterTurnGatewayOutcome | null {
  const lastTurns = snapshot.conversation.lastTurns;
  const lastMaster = [...lastTurns].reverse().find((turn) => turn.speaker === "master");
  const lastPlayer = [...lastTurns].reverse().find((turn) => turn.speaker === "player");
  const masterAskedForTopic = Boolean(lastMaster
    && /о\s+чем\s+ты\s+хочешь\s+поговорить\s*\?/iu.test(lastMaster.text.replace(/ё/gu, "е")));
  const playerJustRequestedNpcTopic = Boolean(lastPlayer
    && /^(?:я\s+)?хочу\s+поговорить\s+с\s+(?:ним|ней)[.!?]*$/iu.test(lastPlayer.text.trim().toLowerCase().replace(/ё/gu, "е")));
  if (!masterAskedForTopic && !playerJustRequestedNpcTopic) return null;
  const normalized = input.trim().toLowerCase().replace(/ё/gu, "е");
  // A social courtesy is not a topic fragment, even when it follows the
  // NPC's open "what would you like to discuss?" prompt. Let the Director
  // answer it as conversation instead of quoting "Спасибо" back as a topic.
  if (/^(?:спасибо|большое спасибо|огромное спасибо|благодарю|благодарствую|я благодарю(?: тебя| вас)?)[.!?…]*$/iu.test(normalized)) return null;
  const topicFragment = /^(?:о|об|про|насчет|касательно|по\s+поводу)\s+\S/iu.test(normalized);
  const explicitQuestion = (!topicFragment && /[?？]/u.test(normalized))
    || /^(?:а\s+)?(?:кто|что|где|куда|откуда|когда|почему|зачем|как|какой|какая|какое|какие|чей|чья|чье|чьи|сколько)(?=$|[^\p{L}\p{N}])/iu.test(normalized);
  if (replicaAsksQuestion(input) && explicitQuestion) return null;
  const intent = parseIntent(input);
  if ((intent.type === "ActionIntentCommand" && intent.operation !== "unknown") || intent.type === "InteractionCommand" || intent.type === "JourneyIntent") return null;
  const topic = input.trim().replace(/[\u0000-\u001f]/gu, " ").replace(/[«»"']/gu, "").replace(/\s+/gu, " ").slice(0, 120);
  if (!topic) return null;
  return {
    status: "conversation",
    text: "Понял: речь о «" + topic + "». Что ты уже знаешь об этом?",
    revision: { worldTime: snapshot.world.time, eventNumber: snapshot.world.eventNumber },
  };
}

function resolveDeterministicMeta(
  input: string,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome | null {
  const normalized = input.trim().toLowerCase().replace(/ё/gu, "е");
  for (const [operation, pattern] of DETERMINISTIC_META_PATTERNS) {
    if (!pattern.test(normalized)) continue;
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "deterministic_fast_path",
      outcome: "accepted",
      phase: "fast_path",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
      queryId: operation,
    });
    return {
      status: "plan",
      plan: Object.freeze({
        contextRevision: Object.freeze({ worldTime: snapshot.world.time, eventNumber: snapshot.world.eventNumber }),
        kind: "meta" as const,
        execution: null,
        postActionInquiries: Object.freeze([]),
        metaInquiry: Object.freeze({ type: "MetaRequest" as const, operation }),
        deferredClauses: Object.freeze([]),
        focus: Object.freeze([]),
        goal: null,
        conversationRelation: null,
      }),
      scene: snapshot.scene,
    };
  }
  return null;
}

/**
 * Routes the closed singular wardrobe question through the existing read-side
 * QuestionPlan pipeline. The server may use a recent focus only when the
 * focus stack resolves exactly one current person; it never asks the model
 * to choose the subject or invent appearance facts.
 */
function resolveFocusedAppearanceQuestion(
  input: string,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome | null {
  const match = /^(?:(?:а|и)\s+)?(?:что\s+на\s+(?<locative>нем|ней)\s+(?:надето|одето)|во\s+что\s+(?<nominative>он|она)\s+одет(?:а|о)?)(?:\s+и\s+как\s+(?:он|она)\s+себя\s+ведет)?[.!?]*$/iu.exec(
    input.trim().toLowerCase().replace(/ё/gu, "е").replace(/\s+/gu, " "),
  );
  if (!match) return null;
  const pronoun = match.groups?.["locative"] ?? match.groups?.["nominative"];
  if (!pronoun) return null;
  const bindingInput = match.groups?.["locative"] ? "на " + pronoun : "во что " + pronoun;
  const bindings = bindTurnPronouns(bindingInput, snapshot.conversation, snapshot.scene.context, snapshot.scene.references, {
    resolveUniqueLegacyTargetFocus: true,
  });
  if (bindings.length !== 1 || !bindings[0]!.classes.includes("person")) return null;
  const binding = bindings[0]!;
  if (binding.resolution === "missing") return null;
  let personRefs = binding.candidates.filter((ref) => snapshot.scene.references.get(ref)?.kind === "person");
  // An approach establishes a scene-relative focus even when an older or
  // legacy ConversationTurn did not persist a mention. Use it only to break
  // an otherwise ambiguous person binding, and only when the same target is
  // still observer-visible in this exact location. An explicit unique
  // conversation focus above remains authoritative.
  if (binding.resolution === "ambiguous") {
    const engagement = snapshot.world.sceneEngagement;
    if (engagement && engagement.locationId === snapshot.world.currentLocationId) {
      const engagedPerson = snapshot.scene.context.knownPeople.find((person) => {
        const reference = snapshot.scene.references.get(person.observerRef);
        return reference?.kind === "person" && reference.internalId === engagement.targetRef;
      });
      if (engagedPerson && personRefs.includes(engagedPerson.observerRef)) {
        personRefs = [engagedPerson.observerRef];
      }
    }
  }
  if (personRefs.length === 0) return null;
  const observerRef = personRefs.length === 1 ? personRefs[0] : undefined;
  const resolvedPerson = observerRef
    ? snapshot.scene.context.knownPeople.find((person) => person.observerRef === observerRef)
    : undefined;
  if (binding.resolution === "single" && !observerRef) return null;
  const hasReaction = /\s+и\s+как\s+(?:он|она)\s+себя\s+ведет/iu.test(match[0]);
  const parts: NonNullable<TurnProposalV2["questionPlan"]>["parts"] = [
    { id: "appearance", subjectRefs: ["focused-person"], aspect: "appearance", time: "current", purpose: "describe" },
    ...(hasReaction ? [{ id: "reaction", subjectRefs: ["focused-person"], aspect: "observed_reaction", time: "current", purpose: "describe" } as const] : []),
  ];
  const proposal: TurnProposalV2 = {
    schemaVersion: 2,
    kind: "inquiry",
    primaryIntent: null,
    supportingClauses: [],
    referents: [],
    questionPlan: {
      subjects: [{ id: "focused-person", surface: resolvedPerson?.label ?? pronoun, kind: "entity", ...(observerRef ? { observerRef } : {}) }],
      parts,
    },
    readings: [
      { partId: "appearance", source: "person" },
      ...(hasReaction ? [{ partId: "reaction", source: "scene" as const }] : []),
    ],
  };
  if (personRefs.length > 1) {
    const optionsForPerson: ClarificationOption[] = personRefs.slice(0, 3).map((ref, index) => {
      const person = snapshot.scene.context.knownPeople.find((entry) => entry.observerRef === ref)!;
      const duplicates = personRefs.filter((candidate) =>
        snapshot.scene.context.knownPeople.find((entry) => entry.observerRef === candidate)?.label === person.label,
      ).length > 1;
      const detail = person.portrait?.publicRole ?? person.portrait?.distinguishingFeatures[0];
      return {
        optionId: `candidate-${index + 1}`,
        label: duplicates && detail ? `${person.label} — ${detail}`.slice(0, 120)
          : duplicates ? `${person.label} — вариант ${index + 1}` : person.label,
        referentRefs: Object.freeze([ref]),
      };
    });
    optionsForPerson.push({ optionId: "rephrase", label: "Уточнить, о ком вопрос" });
    return {
      status: "clarification",
      question: "О ком ты спрашиваешь?",
      options: Object.freeze(optionsForPerson),
      framed: frameQuestionSubject(proposal, "focused-person", input, snapshot.scene.context.revision),
    };
  }
  return resolveReadOnlyPersonQuestion(proposal, input, snapshot, options);
}

/**
 * A deterministic compound plan wins over a model clarification for the SAME
 * replica: when every clause is understood (one safe primary + its questions),
 * answering them is exactly plan_9 §1 and never loses an understood part. A
 * clarification that the deterministic layer cannot resolve is kept as-is.
 */
function preferCompoundOverClarification(
  input: string,
  snapshot: MasterTurnSnapshot,
  options: MasterTurnGatewayOptions | undefined,
  clarification: MasterTurnGatewayOutcome,
): MasterTurnGatewayOutcome {
  const compound = resolveDeterministicCompound(input, snapshot, options);
  return compound && compound.status === "plan" ? compound : clarification;
}

type QuestionRoundBuild =
  | { readonly status: "ok"; readonly spec: QuestionRoundSpec | null }
  | {
    readonly status: "clarification";
    readonly question: string;
    readonly options: readonly ClarificationOption[];
    readonly framed?: FramedClarification | undefined;
  };

/**
 * Builds the bounded reading-round spec from an accepted proposal
 * (semantic-question-plan T3): server-side subject bindings resolved against
 * the scene, focus stack and conversation context; the mirrored
 * `actionIntent` taken from the already-validated execution so plan and
 * action can never disagree. Ambiguity asks the player BEFORE any reading
 * or action runs; a proposal without a `questionPlan` yields no spec.
 */
function buildQuestionRound(
  proposal: TurnProposalV2,
  plan: ValidatedMasterTurnPlan,
  snapshot: MasterTurnSnapshot,
  originalInput: string,
  options?: MasterTurnGatewayOptions,
): QuestionRoundBuild {
  if (!proposal.questionPlan) return { status: "ok", spec: null };
  const bound = resolveQuestionPlanBindings(proposal.questionPlan, snapshot.scene.context, snapshot.conversation, snapshot.scene.references);
  if (bound.status === "clarification") {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "question_plan_ambiguous",
      outcome: "clarification",
      phase: "routing",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    const subject = bound.subjectId
      ? proposal.questionPlan.subjects.find((entry) => entry.id === bound.subjectId)
      : undefined;
    const framed = bound.subjectId && subject?.kind === "entity"
      ? frameQuestionSubject(proposal, bound.subjectId, originalInput, snapshot.scene.context.revision)
      : undefined;
    return { ...bound, ...(framed ? { framed } : {}) };
  }
  const questionPlan: QuestionPlan = Object.freeze({
    subjects: bound.bindings,
    parts: proposal.questionPlan.parts,
    actionIntent: plan.execution?.intent ?? null,
  });
  const spec: QuestionRoundSpec = Object.freeze({
    questionPlan,
    readings: Object.freeze([...(proposal.readings ?? [])]),
    interpretationRevision: Object.freeze({ ...plan.contextRevision }),
  });
  return { status: "ok", spec };
}

/**
 * Runs the live Director before broad legacy classification. Its proposed
 * single-action/question plan uses the same semantic validator as legacy V2;
 * conversation drafts remain read-only. Unsupported shapes retain legacy
 * compatibility, and a dead provider falls back without a second network call.
 */
async function tryLiveGmDirector(
  input: string,
  snapshot: MasterTurnSnapshot,
  router: ModelRouter,
  options?: MasterTurnGatewayOptions,
): Promise<MasterTurnGatewayOutcome | null> {
  let bundle: GmContextBundle;
  try {
    bundle = options?.gmContextBundle ?? buildGmContext({
      scene: snapshot.scene.context,
      conversation: snapshot.conversation,
      sceneReferences: snapshot.scene.references,
      npcDossiers: snapshot.world.npcDossiers,
    });
  } catch {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "gm_director",
      outcome: "fallback",
      phase: "live",
      failureCategory: "context_build_failed",
      correlationId: "gm-" + createHash("sha256").update(input).digest("hex").slice(0, 24),
      worldTime: snapshot.world.time,
    });
    return null;
  }
  const scopedKey = options?.gmDirectorTurnKey
    ?? "gm-" + createHash("sha256")
      .update(snapshot.world.time + "|" + snapshot.world.eventNumber + "|" + input)
      .digest("hex").slice(0, 24);
  const diagnosticCorrelation = "gm-" + createHash("sha256").update(scopedKey).digest("hex").slice(0, 24);
  let result;
  try {
    result = await interpretGmDecision({
      input,
      context: bundle.context,
      handleKeys: [...bundle.handleToObserverRef.keys()],
      router,
      turnKey: scopedKey,
      timeoutMs: Math.min(options?.timeoutMs ?? gmDirectorLiveTimeoutMs(), gmDirectorLiveTimeoutMs()),
      ...(options?.gmDirectorFlight ? { flight: options.gmDirectorFlight } : {}),
    });
  } catch {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "gm_director",
      outcome: "fallback",
      phase: "live",
      failureCategory: "director_unexpected_error",
      correlationId: diagnosticCorrelation,
      worldTime: snapshot.world.time,
    });
    return null;
  }

  let bridged: MasterTurnGatewayOutcome | null = null;
  if (result.status === "decision") {
    const greeting = routeBareGreetingReadSide(input, bundle, snapshot);
    if (greeting) bridged = greeting;
    else if (result.decision.proposal) {
      const proposal = bindGmProposal(result.decision.proposal, bundle.handleToObserverRef);
      if (proposal) bridged = resolveProposedMasterTurn(proposal, input, snapshot, options, parseIntent(input));
    } else {
      bridged = applyGmDirectorDecision(result.decision, bundle, input, snapshot);
    }
  }
  const correctiveAction = recognizedActionAfterCorrection(input);
  const modelDroppedCorrectiveAction = correctiveAction !== null
    && (bridged === null
      || bridged.status === "inquiry"
      || bridged.status === "clarification"
      || bridged.status === "conversation"
      || (bridged.status === "plan" && bridged.plan.execution === null));
  if (modelDroppedCorrectiveAction) {
    // A closed corrective preamble is not a competing world action. If the
    // remaining replica is exactly one safe deterministic action, the Director
    // may not turn it into a read-only answer or lose it in a clarification.
    // The existing action resolver still revalidates target and capability.
    bridged = { status: "deterministic", intent: correctiveAction };
  }
  const modelAnswerContainsQuestionResponse = result.status === "decision"
    && result.decision.kind === "conversation"
    && Boolean(result.decision.response?.segments.some((segment) => segment.kind === "fact"
      || segment.kind === "npc_fact"
      || (segment.kind === "social" && (segment.act === "no_knowledge" || segment.act === "no_commitment"))));
  const modelDroppedQuestion = result.status === "decision"
    && replicaAsksQuestion(input)
    && bridged?.status !== "inquiry"
    && ((result.decision.kind === "conversation" && !modelAnswerContainsQuestionResponse)
      || ("proposal" in result.decision && Boolean(result.decision.proposal)
        && dropsEmbeddedQuestion(result.decision.proposal, input)));
  if (modelDroppedQuestion) bridged = null;
  const questionGuardFallback = !bridged
    && replicaAsksQuestion(input)
    && !(result.status === "fallback" && result.reason === "provider_error");
  if (questionGuardFallback) bridged = failClosedLiveDirectorFallback(input, options);
  const outcome = result.shared
    ? "shared"
    : result.status === "fallback" || questionGuardFallback || modelDroppedCorrectiveAction
      ? "fallback"
      : bridged
        ? "accepted"
        : "unbridged";
  const providerFailure = result.trace.providerFailure;
  emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "gm_director",
    outcome,
    phase: "live",
    correlationId: diagnosticCorrelation,
    worldTime: snapshot.world.time,
    durationMs: result.trace.totalLatencyMs,
    totalLatencyMs: result.trace.totalLatencyMs,
    providerLatencyMs: result.trace.providerLatencyMs,
    ...(result.trace.provider ? { provider: result.trace.provider } : {}),
    ...(result.trace.model ? { model: result.trace.model } : {}),
    ...(providerFailure ? {
      providerPhase: providerFailure.phase,
      httpStatus: providerFailure.httpStatus,
      gatewayHttpStatus: providerFailure.gatewayHttpStatus,
      providerCode: providerFailure.providerCode,
      providerTraceId: providerFailure.providerTraceId,
      retryAfterHeaderRaw: providerFailure.retryAfterHeaderRaw,
      retryAfterMsParsed: providerFailure.retryAfterMsParsed,
      retryAfterMsApplied: providerFailure.retryAfterMsApplied,
      providerRetryable: providerFailure.retryable,
    } : {}),
    ...(result.trace.decisionKind ? { decisionKind: result.trace.decisionKind } : {}),
    ...(result.trace.addresseeKind ? { addresseeKind: result.trace.addresseeKind } : {}),
    schemaValid: result.trace.schemaValid,
    rawSchemaValid: result.trace.rawSchemaValid,
    decisionAccepted: result.trace.decisionAccepted,
    ...(result.trace.replyShape ? { replyShape: result.trace.replyShape } : {}),
    ...(result.trace.validationErrors.length > 0 ? { validationErrors: result.trace.validationErrors.slice(0, 6).join(" | ") } : {}),
    ...(result.status === "fallback"
      ? { failureCategory: result.reason }
      : modelDroppedCorrectiveAction
        ? { failureCategory: "recognized_corrective_action_preserved" }
      : !bridged
        ? { failureCategory: "unsupported_bridge" }
        : {}),
    ...(bridged?.status === "inquiry" ? { queryId: bridged.inquiry.queryId } : {}),
  });
  if (!bridged && result.status === "fallback" && result.reason === "provider_error") {
    // A dead provider is not repaired by calling it again through legacy V2.
    const fallbackClassification = classifyPlayerInput(input, parseIntent);
    if (fallbackClassification.kind === "inquiry" && inquiryCoversWholeReplica(input)) {
      return { status: "inquiry", inquiry: fallbackClassification.inquiry };
    }
    const intent = parseIntent(input);
    if (replicaAsksQuestion(input)) {
      const addressedNpcFallback = fallbackForUnsupportedAddressedNpcQuestion(input, bundle, snapshot);
      if (addressedNpcFallback) return addressedNpcFallback;
      return fallbackAfterModelFailure(input, intent, snapshot, options);
    }
    const bareGreeting = routeBareGreetingReadSide(input, bundle, snapshot);
    if (bareGreeting) return bareGreeting;
    const bareGratitude = routeBareGratitudeReadSide(input, bundle, snapshot);
    if (bareGratitude) return bareGratitude;
    if ((intent.type === "ActionIntentCommand" && intent.operation === "speak")
      || /^(?:привет|здравствуй(?:те)?|добрый (?:день|вечер))(?:[\s,!?.]|$)/iu.test(input.trim())) {
      return {
        status: "conversation", text: "Сейчас не удаётся продолжить разговор. Попробуй ещё раз позже.",
        revision: { worldTime: snapshot.world.time, eventNumber: snapshot.world.eventNumber },
      };
    }
    return fallbackAfterModelFailure(input, intent, snapshot, options);
  }
  return bridged ?? failClosedLiveDirectorFallback(input, options);
}

/**
 * A live Director response that is malformed or cannot be bridged is not
 * handed to legacy V2 for a second model guess. Keep only a complete,
 * deterministic, read-only inquiry; otherwise ask for clarification. In
 * particular, do not execute a partially parsed action after an invalid
 * model response.
 */
function failClosedLiveDirectorFallback(
  input: string,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome {
  const clauses = classifyReplicaClauses(input, parseIntent);
  const classification = classifyPlayerInput(input, parseIntent);
  const deterministic = parseIntent(input);
  const actionSurfaces = clauses.actions
    .filter(({ intent }) => !(intent.type === "ActionIntentCommand" && intent.operation === "unknown"))
    .map(({ intent }) => intent.rawText.trim().slice(0, 160))
    .filter(Boolean);
  const inquirySurfaces = clauses.inquiries
    .map(({ inquiry }) => inquiry.rawText.trim().slice(0, 160))
    .filter(Boolean);
  if (replicaAsksQuestion(input)
    && deterministic.type === "ActionIntentCommand"
    && deterministic.utterance?.trim()) {
    inquirySurfaces.push(deterministic.utterance.trim().slice(0, 160));
  }
  if (actionSurfaces.length > 0 && inquirySurfaces.length > 0) {
    const actions = actionSurfaces.map((surface) => `«${surface}»`).join("; ");
    const inquiries = inquirySurfaces.map((surface) => `«${surface}»`).join("; ");
    return questionClarificationFallback(
      options,
      `Я распознал действие ${actions} и вопрос ${inquiries}, но не могу надёжно связать их в один результат. Ничего не выполнено. Уточни, пожалуйста, что сделать и что узнать.`,
    );
  }
  if (classification.kind === "inquiry"
    && inquiryCoversWholeReplica(input)
    && clauses.actions.length === 0
    && clauses.unknown.length === 0) {
    return { status: "inquiry", inquiry: classification.inquiry };
  }
  // A parser-detected compound keeps its specific fragments when the live
  // Director cannot produce a valid decision. The production failure was a
  // natural «подхожу к перевозчику и здороваюсь»: the model returned a
  // non-conversation decision with an illegal `response`, and the generic
  // fallback asked the player to rephrase the whole replica. The parser
  // already knows the two understandable actions; ask which one comes first.
  const deterministicClarification = clarificationFromDeterministic(deterministic);
  if (deterministicClarification?.status === "clarification") return deterministicClarification;
  return replicaAsksQuestion(input)
    ? questionClarificationFallback(options)
    : genericFallback(options);
}

/**
 * Returns the one deterministic action after a small, explicit discourse
 * correction prefix. The preamble itself is non-authoritative prose; only a
 * fully classified, structurally valid action tail may proceed.
 */
function recognizedActionAfterCorrection(input: string): ExecutableIntent | null {
  const normalized = input.trim().replace(/ё/giu, "е");
  const prefixes = [
    /^(?:нет\s*[,;:—–-]\s*)?(?:(?:я\s+)?передумал(?:а|и)?)\s*(?:[,;:—–-]\s*|\s+и\s+)(.+)$/iu,
    /^отменяю\s+(?:разговор|эту\s+тему|это)\s+(?:и\s*|[,;:—–-]\s*)(.+)$/iu,
  ] as const;
  const actionText = prefixes.map((pattern) => pattern.exec(normalized)?.[1]?.trim() ?? "").find(Boolean);
  if (!actionText) return null;

  const clauses = classifyReplicaClauses(actionText, parseIntent);
  if (clauses.actions.length !== 1 || clauses.inquiries.length !== 0 || clauses.unknown.length !== 0) return null;
  const intent = clauses.actions[0]!.intent;
  if (!isSafeDeterministic(intent) || !validateActionProposal(intent).ok) return null;
  return intent;
}

/**
 * A bare greeting is conversation, not an implicit world-changing speak
 * action. Bind a named recipient deterministically; do not trust a model-picked
 * speaker for this narrow read-side response.
 */
function routeBareGreetingReadSide(
  input: string,
  bundle: GmContextBundle,
  snapshot: MasterTurnSnapshot,
): MasterTurnGatewayOutcome | null {
  const normalized = input.trim().replace(/[.!]+$/gu, "");
  const match = /^(?:привет|здравствуй(?:те)?|добрый\s+(?:день|вечер))(?:\s*[,!]\s*|\s+)?(.*)$/iu.exec(normalized);
  if (!match || /[?;:—–]/u.test(normalized) || splitReplicaClauses(input).length !== 1) return null;
  const suffix = match[1]?.trim() ?? "";
  let addressee: GmTurnDecision["addressee"] = { kind: "gm" };
  if (suffix) {
    const bound = bindSceneSurface(suffix, snapshot.scene.context.knownPeople.map((person) => ({
      observerRef: person.observerRef, label: person.label, knownAs: person.knownAs,
      addressForms: person.portrait?.addressForms ?? [],
    })));
    if (bound.status === "ambiguous") {
      return {
        status: "clarification",
        question: "К кому именно ты обращаешься — " + bound.labels.join(" или ") + "?",
        options: bound.entries.map((entry, index) => ({
          optionId: "candidate-" + (index + 1), label: bound.labels[index] ?? entry.label,
          referentRefs: [entry.observerRef],
        })),
      };
    }
    if (bound.status !== "unique") {
      return { status: "clarification", question: "К кому ты обращаешься?", options: [{ optionId: "rephrase", label: "Уточнить адресата" }] };
    }
    const words = suffix.toLowerCase().replace(/ё/gu, "е").match(/[а-яa-z0-9]+/giu) ?? [];
    const nameWords = new Set([bound.entry.label, ...bound.entry.knownAs, ...(bound.entry.addressForms ?? [])]
      .flatMap((name) => name.toLowerCase().replace(/ё/gu, "е").match(/[а-яa-z0-9]+/giu) ?? [])
      .map(stemRussianToken).filter((word) => word.length >= 3));
    const recipientWords = words.map(stemRussianToken).filter((word) => word.length >= 3);
    if (!recipientWords.length || recipientWords.some((word) => !nameWords.has(word))) return null;
    const handle = [...bundle.handleToObserverRef].find(([, ref]) => ref === bound.entry.observerRef)?.[0];
    if (!handle) return { status: "clarification", question: "К кому ты обращаешься?", options: [{ optionId: "rephrase", label: "Уточнить адресата" }] };
    addressee = { kind: "npc", handle };
  }
  const greeting: GmTurnDecision = {
    schemaVersion: 2, addressee, kind: "conversation",
    response: { segments: [{ kind: "social", act: "greeting" }] },
  };
  return applyGmDirectorDecision(greeting, bundle, input, snapshot)
    ?? { status: "clarification", question: "Кому ты хочешь адресовать приветствие?", options: [{ optionId: "rephrase", label: "Уточнить адресата" }] };
}

/** Read-only courtesy fallback for a bare thanks when the live provider fails. */
function routeBareGratitudeReadSide(
  input: string,
  bundle: GmContextBundle,
  snapshot: MasterTurnSnapshot,
): MasterTurnGatewayOutcome | null {
  if (!/^(?:спасибо(?:\s+большое)?|большое\s+спасибо|благодарю)[.!?]*$/iu.test(input.trim())) return null;
  return applyGmDirectorDecision({
    schemaVersion: 2,
    addressee: { kind: "gm" },
    kind: "conversation",
    response: { segments: [{ kind: "social", act: "gratitude_acknowledgement" }] },
  }, bundle, input, snapshot);
}

/**
 * Interprets one replica outside the world queue.
 * Pure orchestration: fast path, V2 proposal, static + contextual validation.
 */
export async function interpretMasterTurn(
  input: string,
  snapshot: MasterTurnSnapshot,
  router: ModelRouter | null,
  options?: MasterTurnGatewayOptions,
): Promise<MasterTurnGatewayOutcome> {
  // Pending-clarification frame (review P0): an answer naming one of the
  // offered options resolves first-try; a standalone replica moves on.
  // Both run before the parser/LLM so a new question or action is never
  // trapped inside an old clarification route.
  if (!options?.suppressFrame) {
    const framed = await interpretFramedInput(input, snapshot, router, options);
    if (framed) return framed;
  }
  const multiPersonApproach = resolveMultiPersonApproach(input, snapshot);
  if (multiPersonApproach) return multiPersonApproach;
  const contextualApproach = resolveContextualPersonApproach(input, snapshot, options);
  if (contextualApproach) return contextualApproach;
  const topicAnswer = resolveConversationTopicAnswer(input, snapshot);
  if (topicAnswer) return topicAnswer;
  const meta = resolveDeterministicMeta(input, snapshot, options);
  if (meta) return meta;
  const targetedWithdraw = resolveTargetedWithdraw(input, snapshot);
  if (targetedWithdraw) return targetedWithdraw;
  const checkIn = resolveMasterConversationalCheckIn(input, options);
  if (checkIn) return checkIn;
  const disambiguated = resolveExplicitReferentStatement(input, snapshot, options);
  if (disambiguated) return disambiguated;
  const focusedAppearance = resolveFocusedAppearanceQuestion(input, snapshot, options);
  if (focusedAppearance) return focusedAppearance;
  const pronounTopic = resolvePronounConversationTopic(input, snapshot, options);
  if (pronounTopic) return pronounTopic;
  const addressedPastQuestion = resolveAddressedPastPerceptionQuestion(input, snapshot);
  if (addressedPastQuestion) return addressedPastQuestion;
  const visibleRoleQuestion = resolveVisibleRoleQuestion(input, snapshot, options);
  if (visibleRoleQuestion) return visibleRoleQuestion;
  const liveAvailable = router !== null && (options?.mode ?? readMode()) !== "off" && gmDirectorLiveEnabled();
  if (liveAvailable) {
    const exact = parseIntent(input);
    // A closed exact command may bypass interpretation, not free-form actions.
    if (!isSimpleSafeDeterministic(input, exact)
      || (exact.type === "ActionIntentCommand" && (exact.operation === "speak" || exact.operation === "call"))) {
      const live = await tryLiveGmDirector(input, snapshot, router, options);
      if (live) {
        const clauses = classifyReplicaClauses(input, parseIntent);
        const modelDroppedRecognizedAction = clauses.actions.length === 1
          && clauses.inquiries.length > 0
          && clauses.unknown.length === 0
          && (live.status === "inquiry"
            || live.status === "clarification"
            || (live.status === "plan" && !live.plan.execution));
        if (modelDroppedRecognizedAction) {
          // Keep the live route for interpretation, but do not accept a
          // question-only answer when a deterministic action clause was also
          // understood. Reuse the closed compound path; it either executes
          // the complete supported pair or clarifies an unavailable target.
          const compound = resolveDeterministicCompound(input, snapshot, options);
          if (compound) return compound;
          return questionClarificationFallback(options);
        }
        return live;
      }
      // P3 owns the single interpretation attempt. If it could not produce a
      // validated bridge, fail closed instead of falling through to legacy
      // V2 and possibly issuing a second model request.
      return failClosedLiveDirectorFallback(input, options);
    }
  }
  let classification = classifyPlayerInput(input, parseIntent);
  const modelUnavailable = (options?.mode ?? readMode()) === "off" || router === null;
  const liveDirectorAvailable = liveAvailable;
  // Deterministic compound (plan_9 §1): when no model is available, one safe
  // primary plus every understood question must still resolve — and this runs
  // before the whole-replica inquiry shortcut so a second question is never
  // dropped. A live model keeps owning compound interpretation.
  if (modelUnavailable || classification.kind === "inquiry") {
    const compound = resolveDeterministicCompound(input, snapshot, options);
    if (compound) return compound;
  }
  if (classification.kind === "inquiry") {
    // Preserve the deterministic read-only fast path unless P3 is explicitly
    // enabled. In live mode the Director sees the complete replica before
    // the legacy V2 proposal route.
    const coversWholeReplica = inquiryCoversWholeReplica(input);
    if (modelUnavailable || (coversWholeReplica && !liveDirectorAvailable)) {
      return { status: "inquiry", inquiry: classification.inquiry };
    }
    if (!coversWholeReplica) {
      emitMasterTurnDiagnostic(options?.diagnostics, {
        category: "inquiry_fast_path",
        outcome: "incomplete_replica",
        phase: "fast_path",
        correlationId: options?.correlationId,
        worldTime: options?.worldTime,
      });
    }
    classification = { kind: "inquiry_candidate", rawText: input };
  }
  let deterministic = classification.kind === "inquiry_candidate" ? parseIntent(input) : classification.intent;

  // Deterministic pronoun resolution before any model call: a single settled
  // binding rewrites the replica with its mention surface for the LLM prompt
  // (never the fast path, so validated plans keep focus/goal/ambiguity
  // metadata); an ambiguous binding asks a specific question naming scene
  // candidates; a missing binding asks specifically when the turn addresses
  // it. The original input stays untouched for transcript, rawText and
  // diagnostics; promptInput carries the resolved text into the LLM prompt.
  let promptInput = input;
  let pronounRewritten = false;
  const pronounStep = resolvePronounsDeterministic(input, classification, deterministic, snapshot, options);
  if (pronounStep.kind === "clarification") return pronounStep.outcome;
  if (pronounStep.kind === "inquiry") return { status: "inquiry", inquiry: pronounStep.inquiry };
  if (pronounStep.kind === "rewritten") {
    promptInput = pronounStep.input;
    classification = pronounStep.classification;
    deterministic = pronounStep.deterministic;
    pronounRewritten = true;
  }

  if (!pronounRewritten && classification.kind !== "inquiry_candidate" && isSimpleSafeDeterministic(promptInput, deterministic)) {
    if (deterministic.type === "ActionIntentCommand" || deterministic.type === "InteractionCommand" || deterministic.type === "JourneyIntent") {
      const structural = validateActionProposal(deterministic);
      if (!structural.ok) {
        return {
          status: "clarification",
          question: structural.clarification,
          options: [{ optionId: "rephrase", label: "Переформулировать действие" }],
        };
      }
      emitMasterTurnDiagnostic(options?.diagnostics, {
        category: "deterministic_fast_path",
        outcome: "accepted",
        phase: "fast_path",
        correlationId: options?.correlationId,
        worldTime: options?.worldTime,
      });
      return { status: "deterministic", intent: deterministic };
    }
  }


  if (deterministic.type === "UnsupportedButUnderstood" && (options?.mode ?? readMode()) === "off") {
    return { status: "unsupported", message: deterministic.message };
  }
  if ((options?.mode ?? readMode()) === "off" || router === null) {
    if ((deterministic.type === "ActionIntentCommand" || deterministic.type === "InteractionCommand" || deterministic.type === "JourneyIntent")
      && isSafeDeterministic(deterministic)
      && !deterministicHasUnresolvedPronoun(deterministic)) {
      const structural = validateActionProposal(deterministic);
      if (structural.ok) return { status: "deterministic", intent: deterministic };
    }
    if (deterministicHasUnresolvedPronoun(deterministic)) return pronounFallbackClarification();
    const speakBound = speakAddresseeFallback(deterministic, snapshot, options);
    if (speakBound) return speakBound;
    const mapped = mapLegacyFallback(fallbackForDeterministic(deterministic));
    if (mapped) return mapped;
    return genericFallback(options);
  }

  const startedAt = performance.now();
  emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "context_required",
    outcome: "accepted",
    phase: "routing",
    correlationId: options?.correlationId,
    worldTime: options?.worldTime,
  });
  emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "context_built",
    outcome: "built",
    phase: "snapshot",
    correlationId: options?.correlationId,
    worldTime: options?.worldTime,
    contextWorldTime: snapshot.world.time,
    contextEventNumber: snapshot.world.eventNumber,
  });
  const contextSummary = describeConversationContext(snapshot.conversation);
  emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "conversation_context",
    outcome: contextSummary.truncated ? "degraded" : "built",
    phase: "snapshot",
    correlationId: options?.correlationId,
    worldTime: options?.worldTime,
    contextWorldTime: snapshot.world.time,
    contextEventNumber: snapshot.world.eventNumber,
    messageCount: contextSummary.messageCount,
    mentionCount: contextSummary.mentionCount,
    hasPendingClarification: contextSummary.hasPendingClarification,
    hasGoal: contextSummary.hasGoal,
    hasDramaticThread: contextSummary.hasDramaticThread,
    truncated: contextSummary.truncated,
  });

  let raw: unknown;
  emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "turn_proposal_requested",
    outcome: "requested",
    phase: "request",
    correlationId: options?.correlationId,
    worldTime: options?.worldTime,
  });
  const budgetMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    raw = await withTimeout(
      requestProposal(router, promptInput, snapshot, options, budgetMs, startedAt, input, () => {
        emitMasterTurnDiagnostic(options?.diagnostics, {
          category: "proposal_repair_requested",
          outcome: "requested",
          phase: "response",
          correlationId: options?.correlationId,
          worldTime: options?.worldTime,
        });
      }),
      budgetMs,
    );
  } catch {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "deterministic_fallback",
      outcome: "fallback",
      phase: "fallback",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return fallbackAfterModelFailure(input, deterministic, snapshot, options, pronounRewritten);
  }

  let parsed: unknown;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== "object") throw new Error("proposal response was not JSON");
  } catch {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "proposal_schema_rejected",
      outcome: "invalid",
      phase: "response_decode",
      failureCategory: "shape:not_json",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return fallbackAfterModelFailure(input, deterministic, snapshot, options, pronounRewritten);
  }

  emitMasterTurnDiagnostic(options?.diagnostics, {
    category: "turn_proposal_received",
    outcome: "received",
    phase: "response",
    correlationId: options?.correlationId,
    worldTime: options?.worldTime,
    durationMs: Math.round(performance.now() - startedAt),
    // Closed-token structure of the ACCEPTED plan (T6 R1): which sources the
    // model actually declared — the last blind spot after a repair round
    // (round 1 fixed an unrelated key while keeping a scene-source appearance
    // part, which the live answer then honestly gapped).
    ...proposalStructureDims(parsed),
  });

  return resolveProposedMasterTurn(parsed, input, snapshot, options, deterministic, promptInput, pronounRewritten);
}

/** Both Director and legacy proposals pass exactly the same semantic gates. */
function personTargetConflictsWithPlayer(
  proposal: TurnProposalV2,
  input: string,
  snapshot: MasterTurnSnapshot,
): boolean {
  if ((proposal.kind !== "action" && proposal.kind !== "mixed") || !proposal.target) return false;
  const first = classifyReplicaClauses(input, parseIntent).actions[0]?.intent;
  if (!first || (first.type !== "InteractionCommand" && first.type !== "ActionIntentCommand")) return false;
  // The deterministic parser can retain a comma-delimited secondary
  // question/manner inside its raw target. Only the primary surface names the
  // target; comparing the tail would reject valid «к старосте, как он...?».
  const original = first.target?.raw.split(/[,;:—–]/u)[0]?.trim();
  if (!original || isUnresolvedFocusSurface(original)) return false;
  const people = snapshot.scene.context.knownPeople;
  const selected = proposal.target.observerRef
    ? people.find((person) => person.observerRef === proposal.target?.observerRef)
    : (() => {
      const bound = bindSceneSurface(proposal.target!.surface, people.map((person) => ({
        observerRef: person.observerRef, label: person.label, knownAs: person.knownAs,
        addressForms: person.portrait?.addressForms ?? [],
      })));
      return bound.status === "unique" ? people.find((person) => person.observerRef === bound.entry.observerRef) : undefined;
    })();
  if (!selected) return false;
  const words = (text: string) => text.toLowerCase().replace(/ё/gu, "е").match(/[а-яa-z0-9]+/giu) ?? [];
  const stopWords = new Set(["для", "это", "этот", "этого", "этой", "именно"]);
  const targetWords = words(original).filter((word) => word.length >= 3 && !stopWords.has(word));
  if (targetWords.length === 0) return false;
  const names = [selected.label, ...selected.knownAs, ...(selected.portrait?.addressForms ?? [])].flatMap(words);
  return !targetWords.every((word) => names.some((name) => sameRussianStem(word, name)));
}

function resolveProposedMasterTurn(
  parsed: unknown,
  input: string,
  snapshot: MasterTurnSnapshot,
  options: MasterTurnGatewayOptions | undefined,
  deterministic: ReturnType<typeof parseIntent>,
  promptInput = input,
  pronounRewritten = false,
): MasterTurnGatewayOutcome {
  // The model may hedge about a referent, but the SERVER owns referent
  // binding. When the current scene names exactly one candidate for the
  // unresolved slot, the hedge is resolved here instead of asking the
  // player to pick again ("к архивисту" names one visible person).
  const inputClass = classifyPlayerInput(input, parseIntent);
  const typedProposal = parseTurnProposal(parsed);
  // A valid scene handle only proves that a person exists, not that the
  // player named that person. Preserve the player's explicit target rather
  // than letting a model turn e.g. gates into their gatekeeper.
  if (typedProposal && personTargetConflictsWithPlayer(typedProposal, input, snapshot)) {
    return {
      status: "clarification",
      question: "Я не могу надёжно связать указанную цель с этим человеком. Уточни, что именно ты хочешь осмотреть или сделать.",
      options: [{ optionId: "rephrase", label: "Уточнить цель" }],
    };
  }
  // An unregistered free-form question cannot be converted into an unrelated
  // registered query just because the model knows that query's enum value.
  // Only a QuestionPlan can establish how its declared facts answer the
  // player's actual question; direct registered inquiries have already been
  // classified as inquiry and retain their closed deterministic mapping.
  if (inputClass.kind === "inquiry_candidate"
    && typedProposal?.kind === "inquiry"
    && typedProposal.primaryIntent?.kind === "inquiry"
    && classifyReplicaClauses(input, parseIntent).unknown.length > 0
    && !typedProposal.questionPlan) {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "proposal_schema_rejected",
      outcome: "invalid",
      phase: "question_replica_validation",
      failureCategory: "unregistered_question_alias",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return {
      status: "clarification",
      question: "Я не могу надёжно связать этот вопрос с наблюдениями. Уточни, что именно узнать.",
      options: [{ optionId: "rephrase", label: "Уточнить вопрос" }],
    };
  }
  const questionResolution = typedProposal
    ? resolveQuestionSubjectAmbiguity(typedProposal, input, snapshot)
    : null;
  if (questionResolution?.status === "clarification") {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "question_plan_ambiguous",
      outcome: "clarification",
      phase: "routing",
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return questionResolution.outcome;
  }
  const proposalForStatic = questionResolution?.status === "resolved"
    ? questionResolution.proposal
    : typedProposal ?? parsed;
  const serverResolved = proposalForStatic && typeof proposalForStatic === "object"
    && "ambiguity" in proposalForStatic && proposalForStatic.ambiguity
    ? resolveAmbiguityAgainstScene(proposalForStatic as TurnProposalV2, snapshot.scene)
    : null;
  // The server patch is used ONLY when the patched proposal still passes the
  // full static check. A patch that leaves the proposal without an
  // executable intent would turn a meaningful clarification into the generic
  // "rephrase" fallback — worse than the question the player can answer.
  const patchedCheck = serverResolved ? validateTurnProposal(serverResolved) : null;
  const staticCheck = serverResolved && patchedCheck?.status !== "accepted"
    ? validateTurnProposal(proposalForStatic)
    : validateTurnProposal(serverResolved ?? proposalForStatic);
  if (staticCheck.status === "clarification") {
    // Stamp the asking scene revision onto the structured candidate so an
    // exact answer revalidates without a second model call (review P1).
    return preferCompoundOverClarification(input, snapshot, options, {
      status: "clarification",
      question: staticCheck.question,
      options: staticCheck.options,
      ...(staticCheck.relation !== undefined ? { relation: staticCheck.relation } : {}),
      ...(staticCheck.framedProposal ? {
        framed: {
          slot: staticCheck.framedProposal.slot,
          proposal: staticCheck.framedProposal.proposal,
          revision: snapshot.scene.context.revision,
        },
      } : {}),
    });
  }
  if (staticCheck.status === "invalid") {
    // Sanitized rejected structure (T6 R1/R2): closed-token plan summary
    // plus boolean/count ambiguity summary — never surfaces, ids or free
    // text — so the log answers "model error vs over-strict contract"
    // without touching the privacy invariant.
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "proposal_schema_rejected",
      outcome: "invalid",
      phase: "schema_validation",
      failureCategory: shapeFailureCategory(staticCheck),
      ...proposalStructureDims(parsed),
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return fallbackAfterModelFailure(input, deterministic, snapshot, options, pronounRewritten);
  }

  // Hard stop for a question replica that STILL wants to act after the
  // repair round (T6): no action is created, no time moves — the honest
  // fallback clarifies instead. The addressing form («Спрошу перевозчика,
  // что он делает») classifies as speech and never reaches this guard.
  if (executesActionForQuestionReply(parsed) && isPureQuestionReplica(promptInput)) {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "proposal_schema_rejected",
      outcome: "invalid",
      phase: "question_replica_validation",
      failureCategory: "question_replica_action",
      ...proposalStructureDims(parsed),
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return fallbackAfterModelFailure(input, deterministic, snapshot, options, pronounRewritten);
  }

  // Question-safety hard stop (follow-up): a question-bearing replica whose
  // reply STILL drops the embedded question after the correction round must
  // not execute that reply — the degraded path runs the deterministic part
  // with a diagnostic instead of silently losing the question (live
  // variance: mixed replica answered as speech).
  if (replicaAsksQuestion(promptInput) && dropsEmbeddedQuestion(parsed, promptInput)) {
    emitMasterTurnDiagnostic(options?.diagnostics, {
      category: "proposal_schema_rejected",
      outcome: "invalid",
      phase: "question_replica_validation",
      failureCategory: "question_dropped",
      ...proposalStructureDims(parsed),
      correlationId: options?.correlationId,
      worldTime: options?.worldTime,
    });
    return fallbackAfterModelFailure(input, deterministic, snapshot, options, pronounRewritten);
  }

  const contextual = validateMasterTurnPlan({
    proposal: staticCheck.proposal,
    scene: snapshot.scene,
    world: snapshot.world,
    rawText: input,
    diagnostics: options?.diagnostics,
  });
  if (contextual.status === "accepted") {
    const bound = buildQuestionRound(staticCheck.proposal, contextual.plan, snapshot, input, options);
    if (bound.status === "clarification") {
      return preferCompoundOverClarification(input, snapshot, options, {
        status: "clarification",
        question: bound.question,
        options: bound.options,
        ...(bound.framed ? { framed: bound.framed } : {}),
      });
    }
    return {
      status: "plan",
      plan: contextual.plan,
      scene: snapshot.scene,
      ...(bound.spec ? { questionRound: bound.spec } : {}),
    };
  }
  if (contextual.status === "clarification") {
    return preferCompoundOverClarification(input, snapshot, options, {
      status: "clarification",
      question: contextual.question,
      options: contextual.options,
      ...(contextual.framed ? { framed: contextual.framed } : {}),
    });
  }
  return fallbackAfterModelFailure(input, deterministic, snapshot, options, pronounRewritten);
}

/**
 * Shared degraded-model fallback (plan_9 §2): pronoun-bound replicas ask
 * specifically; structurally broken proposals clarify through the same
 * structural validator the fast path uses (so a degraded model never
 * executes what the fast path would clarify, e.g. "ждать дверь"); safe
 * proposals execute; speak/call binds its addressee deterministically or
 * clarifies through the taxonomy; deterministic clarifications survive;
 * only the true remainder hits the generic last resort (diagnosed as a
 * defect).
 */
function fallbackAfterModelFailure(
  input: string,
  deterministic: ReturnType<typeof parseIntent>,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
  pronounRewritten = false,
): MasterTurnGatewayOutcome {
  if (deterministicHasUnresolvedPronoun(deterministic)) return pronounFallbackClarification();
  // A question-bearing replica cannot partially execute its action after the
  // model drops the question. Resolve only a fully supported compound;
  // otherwise clarify without advancing time.
  if (replicaAsksQuestion(input)) {
    const questionCompound = resolveDeterministicCompound(input, snapshot, options);
    if (questionCompound) return questionCompound;
    return questionClarificationFallback(options);
  }
  if (
    deterministic.type === "ActionIntentCommand"
    || deterministic.type === "InteractionCommand"
    || deterministic.type === "JourneyIntent"
  ) {
    const structural = validateActionProposal(deterministic);
    if (!structural.ok) {
      return {
        status: "clarification",
        question: structural.clarification,
        options: [{ optionId: "rephrase", label: "Переформулировать действие" }],
      };
    }
    // A settled pronoun rewrite already names its referent, so it stays
    // executable even when the rewritten parse is not "simple" enough for the
    // fast path. Without a model this is the only way a bound pronoun acts.
    if (isSafeDeterministic(deterministic) || pronounRewritten) {
      return { status: "deterministic", intent: deterministic };
    }
  }
  // A compound the model failed on still resolves deterministically rather
  // than falling to a generic answer (plan_9 §1).
  const compound = resolveDeterministicCompound(input, snapshot, options);
  if (compound) return compound;
  // Question-safety in the degraded path too (live control, replica 4): the
  // parser infers SPEAK from the question form («Подойду к старосте, как он
  // выглядит?» → operation speak, "inferred as speech from question form"),
  // and after a twice-failed model reply the speak-addressee fallback would
  // execute an addressed speech turn for a question-bearing replica —
  // bypassing the question-safety guard upstream. Clarify honestly instead.
  // (The action branch above narrowed the flow type; the runtime value can
  // still be an ActionIntentCommand — widen through an explicit assertion.)
  const deterministicWide = deterministic as ReturnType<typeof parseIntent>;
  if (
    replicaAsksQuestion(input)
    && deterministicWide.type === "ActionIntentCommand"
    && (deterministicWide.operation === "speak" || deterministicWide.operation === "call")
  ) {
    return genericFallback(options);
  }
  const deterministicClarification = clarificationFromDeterministic(deterministic);
  if (deterministicClarification) return mapLegacyFallback(deterministicClarification) ?? genericFallback(options);
  return speakAddresseeFallback(deterministic, snapshot, options) ?? genericFallback(options);
}

function mapLegacyFallback(result: { readonly status: string; readonly question?: string; readonly options?: readonly ClarificationOption[]; readonly message?: string; readonly intent?: ExecutableIntent }): MasterTurnGatewayOutcome | null {
  if (result.status === "clarification" && result.question) {
    return { status: "clarification", question: result.question, options: result.options ?? [{ optionId: "rephrase", label: "Уточнить намерение" }] };
  }
  if (result.status === "unsupported" && result.message) return { status: "unsupported", message: result.message };
  if (result.status === "unavailable" && result.message) return { status: "unavailable", message: result.message };
  return null;
}

/**
 * Safe failure category for a static rejection: a closed code plus, for a shape
 * failure, its sub-code and (only when it looks like a schema key) the
 * offending key name. Never a value, never player text.
 */
function shapeFailureCategory(check: { readonly code: string; readonly shapeCode?: string | undefined; readonly shapeKey?: string | undefined }): string {
  if (check.code !== "shape" || !check.shapeCode) return check.code;
  const key = typeof check.shapeKey === "string" && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(check.shapeKey) ? `:${check.shapeKey}` : "";
  return `shape:${check.shapeCode}${key}`;
}

/**
 * Sanitized structural dimensions of one proposal (T6 R1/R2): the
 * closed-token questionPlan summary plus the boolean/count ambiguity
 * summary — for REJECTED replies and for the accepted reply after a repair
 * round alike. Nothing here carries a surface, an id or any other free
 * text — the privacy invariant (no player text, prompts or provider
 * responses in diagnostics) is untouched, while the log answers "model
 * error vs over-strict contract" for both the plan and the ambiguity field.
 */
function proposalStructureDims(parsed: unknown): Pick<MasterTurnDiagnosticDimensions,
  "planSubjectKinds" | "planAspects" | "planSources" | "planSubjectCount" | "planPartCount"
  | "planReadingCount" | "planGroupWithoutMembers" | "planOrdinalWithoutList"
  | "planReadingsDangling" | "planOverLimits"
  | "ambKeyCount" | "ambKindValid" | "ambQuestionIsString" | "ambCandidateCount" | "ambCandidatesAllStrings"> {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const candidate = parsed as Record<string, unknown>;
  const plan = summarizeRejectedPlan(candidate.questionPlan, candidate.readings);
  const amb = candidate.ambiguity !== undefined ? summarizeRejectedAmbiguity(candidate.ambiguity) : null;
  const overLimits = ["subjects", "parts", "readings"].filter((key) =>
    (key === "subjects" && plan.subjectsOverLimit)
    || (key === "parts" && plan.partsOverLimit)
    || (key === "readings" && plan.readingsOverLimit));
  return {
    ...(plan.hasPlan ? {
      planSubjectKinds: plan.subjectKinds.join(","),
      planAspects: plan.aspects.join(","),
      planSources: plan.sources.join(","),
      planSubjectCount: plan.subjectCount,
      planPartCount: plan.partCount,
      planReadingCount: plan.readingCount,
      planGroupWithoutMembers: plan.groupWithoutMembers,
      planOrdinalWithoutList: plan.ordinalWithoutList,
      planReadingsDangling: plan.readingsDangling,
      ...(overLimits.length > 0 ? { planOverLimits: overLimits.join(",") } : {}),
    } : {}),
    ...(amb?.hasAmbiguity ? {
      ambKeyCount: amb.keyCount,
      ambKindValid: amb.kindValid,
      ambQuestionIsString: amb.questionIsString,
      ambCandidateCount: amb.candidateCount,
      ambCandidatesAllStrings: amb.candidatesAllStrings,
    } : {}),
  };
}

/** One repair decision: the note to the model plus its own diagnostic. */
interface RepairDecision {
  readonly note: string;
  readonly dims: MasterTurnDiagnosticDimensions;
}

/**
 * A PURE question replica: the deterministic classifier says inquiry and no
 * clause parses as an executable action («Что делает первый перевозчик?» —
 * yes; «Подойди и что здесь?» has an action clause — no; «Спрошу
 * перевозчика, что он делает» classifies as speech — no). For such a replica
 * a model proposal of kind speech/action/mixed would CREATE an action and
 * advance time for a question (T6 negative regression) — it is rejected in
 * BOTH rounds: first as a repairable note, then as a hard fallback. The
 * addressing form stays executable because its classification is speech.
 */
function isPureQuestionReplica(input: string): boolean {
  const classification = classifyPlayerInput(input, parseIntent);
  if (classification.kind !== "inquiry" && classification.kind !== "inquiry_candidate") return false;
  return classifyReplicaClauses(input, parseIntent).actions.length === 0;
}

/** The reply would execute something a question replica never asked for. */
function executesActionForQuestionReply(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const kind = (parsed as Record<string, unknown>).kind;
  return kind === "speech" || kind === "action" || kind === "mixed";
}

/** The replica itself carries a question (question-bearing, not necessarily pure). */
function replicaAsksQuestion(input: string): boolean {
  const classification = classifyPlayerInput(input, parseIntent);
  if (classification.kind === "inquiry" || classification.kind === "inquiry_candidate") return true;
  return /(?:^|[^\p{L}\p{N}_])(?:спрашиваю|спросить|спроси|спросите|спрошу|спросишь|спросит|спросим|спросил(?:а)?|расспросить|расспрошу|интересуюсь|поинтересуюсь|поинтересоваться|задаю\s+вопрос)(?:$|[^\p{L}\p{N}_])[^.!?]{0,160}(?:^|[^\p{L}\p{N}_])(?:кто|что|где|куда|откуда|когда|почему|зачем|как|какой|какая|какое|какие|чей|чья|чье|чьё|чьи|сколько|есть\s+ли)(?:$|[^\p{L}\p{N}_])/iu.test(input);
}

/**
 * The reply silently DROPS the replica's question (question-safety guard,
 * follow-up to the T6 question-replica work). Kinds speech/action/mixed
 * without a top-level `question`, without a supporting question clause and
 * without a questionPlan cannot answer it. Speech classification alone is
 * not evidence that the embedded question survived in the proposal.
 */
function dropsEmbeddedQuestion(parsed: unknown, input: string): boolean {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const proposal = parsed as Record<string, unknown>;
  const kind = proposal.kind;
  if (kind !== "speech" && kind !== "action" && kind !== "mixed") return false;
  if (proposal.question !== undefined) return false;
  // The semantic plan answers the embedded question (plan path, e.g. S7).
  if (proposal.questionPlan !== undefined) return false;
  const clauses = Array.isArray(proposal.supportingClauses) ? proposal.supportingClauses : [];
  if (clauses.some((entry) => !!entry && typeof entry === "object" && (entry as { kind?: unknown }).kind === "question")) return false;
  return kind !== "speech" || !speechCarriesQuestion(proposal, input);
}

function speechCarriesQuestion(proposal: Record<string, unknown>, input: string): boolean {
  const primary = proposal.primaryIntent;
  if (!primary || typeof primary !== "object" || !("utterance" in primary) || typeof primary.utterance !== "string") return false;
  const question = /(?:^|[^\p{L}\p{N}_])(кто|что|где|куда|откуда|когда|почему|зачем|как|какой|какая|какое|какие|чей|чья|чье|чьё|чьи|сколько|есть\s+ли)(?=$|[^\p{L}\p{N}_])[^.!?]{0,120}/iu.exec(input);
  if (!question) return false;
  const questionWords = question[0].toLowerCase().replace(/ё/gu, "е").split(/[^a-zа-я0-9]+/iu).filter(Boolean);
  const questionMarker = questionWords.find((word) => /^(кто|что|где|куда|откуда|когда|почему|зачем|как|какой|какая|какое|какие|чей|чья|чье|сколько|есть)$/u.test(word));
  if (!questionMarker) return false;
  const stopWords = new Set(["кто", "что", "где", "куда", "откуда", "когда", "почему", "зачем", "как", "какой", "какая", "какое", "какие", "чей", "чья", "чье", "чьё", "чьи", "сколько", "есть", "ли", "он", "она", "они", "его", "ее", "это", "этот", "эта", "этом", "на", "в", "у", "с", "по", "и"]);
  const contentWords = questionWords.filter((word) => word.length >= 4 && !stopWords.has(word));
  if (contentWords.length === 0) return true;
  const spokenWords = primary.utterance.toLowerCase().replace(/ё/gu, "е").split(/[^a-zа-я0-9]+/iu).filter(Boolean);
  const retained = contentWords.filter((word) => spokenWords.some((spoken) => sameRussianStem(word, spoken))).length;
  return retained >= Math.min(1, contentWords.length);
}

/**
 * Derives a repair note for one raw proposal, or null when the reply is
 * usable as-is. Two reply classes repair: a statically invalid reply, and
 * an accepted reply that would silently DROP a question-bearing replica's
 * question (question-safety). Each gets exactly one correction round with
 * closed vocabulary (never player text). Clarification replies never
 * repair. The decision carries the diagnostic for THAT reply — the
 * round-1 outcome must be visible in the log (T6 observability).
 */
function repairDecisionFor(raw: unknown, input: string): RepairDecision | null {
  let parsed: unknown;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return {
      note: "Your previous reply was not JSON. Return ONLY corrected TurnProposalV2 JSON.",
      dims: { category: "proposal_schema_rejected", outcome: "invalid", phase: "response_decode", failureCategory: "shape:not_json" },
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      note: "Your previous reply was not a JSON object. Return ONLY corrected TurnProposalV2 JSON.",
      dims: { category: "proposal_schema_rejected", outcome: "invalid", phase: "response_decode", failureCategory: "shape:not_object" },
    };
  }
  const check = validateTurnProposal(parsed);
  if (check.status === "invalid") {
    return {
      note: `Your previous reply was rejected (${check.code}: ${check.reason}). Return ONLY corrected TurnProposalV2 JSON with the exact top-level keys.`,
      dims: {
        category: "proposal_schema_rejected",
        outcome: "invalid",
        phase: "first_reply_validation",
        failureCategory: shapeFailureCategory(check),
        ...proposalStructureDims(parsed),
      },
    };
  }
  if (check.status === "accepted" && executesActionForQuestionReply(parsed) && isPureQuestionReplica(input)) {
    return {
      note: "Your previous reply tried to act on a question. This replica is a question: return kind inquiry with questionPlan plus readings (or a registered queryId) — never speech, action or mixed.",
      dims: {
        category: "proposal_schema_rejected",
        outcome: "invalid",
        phase: "question_replica_validation",
        failureCategory: "question_replica_action",
        ...proposalStructureDims(parsed),
      },
    };
  }
  if (check.status === "accepted" && replicaAsksQuestion(input) && dropsEmbeddedQuestion(parsed, input)) {
    return {
      note: "This replica contains a question the reply must carry: return kind mixed with the embedded question (or kind inquiry, or a supportingClauses entry of kind question, or a questionPlan) — never speech or action without it.",
      dims: {
        category: "proposal_schema_rejected",
        outcome: "invalid",
        phase: "question_replica_validation",
        failureCategory: "question_dropped",
        ...proposalStructureDims(parsed),
      },
    };
  }
  return null;
}

/**
 * Requests one proposal with at most one repair round. The repair reuses
 * the same snapshot and prompt plus the rejection note, squeezed into the
 * remaining overall budget. Validation afterwards is unchanged: a still
 * invalid reply follows the normal invalid path.
 */
async function requestProposal(
  router: ModelRouter,
  input: string,
  snapshot: MasterTurnSnapshot,
  options: MasterTurnGatewayOptions | undefined,
  budgetMs: number,
  startedAt: number,
  bindingSourceInput: string,
  onRepair: () => void,
): Promise<unknown> {
  const first = await proposeTurn(router, input, snapshot, options, bindingSourceInput);
  const decision = repairDecisionFor(first, input);
  if (!decision) return first;
  // The round-1 rejection is logged with its sanitized structural dims
  // before the correction round — the repair itself was previously a black
  // box (T6 R1/R2: what exactly did the model get wrong first?).
  emitMasterTurnDiagnostic(options?.diagnostics, {
    ...decision.dims,
    ...(options?.correlationId ? { correlationId: options.correlationId } : {}),
    ...(Number.isFinite(options?.worldTime) ? { worldTime: options!.worldTime } : {}),
  });
  onRepair();
  const remaining = Math.max(1, Math.floor(budgetMs - (performance.now() - startedAt)));
  return proposeTurn(router, input, snapshot, {
    ...options,
    repairNote: decision.note,
    assistantPrefill: typeof first === "string" ? first.slice(0, 2000) : null,
    timeoutMs: remaining,
  }, bindingSourceInput);
}

async function proposeTurn(
  router: ModelRouter,
  input: string,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions & {
    readonly repairNote?: string | undefined;
    readonly assistantPrefill?: string | null | undefined;
  },
  bindingSourceInput = input,
): Promise<unknown> {
  // Resolve bindings from the player's exact wording even when the gateway
  // gives the model a server-normalized pronoun surface. The validator and
  // execution queue revalidate every observerRef afterwards.
  const pronounBindings = bindTurnPronouns(bindingSourceInput, snapshot.conversation, snapshot.scene.context, snapshot.scene.references);
  const prompt = buildMasterTurnPrompt({
    playerText: input,
    scene: snapshot.scene.context,
    conversation: snapshot.conversation,
    pronounBindings,
  });
  const messages: ChatMessage[] = [
    { role: "system", content: MASTER_TURN_SYSTEM_PROMPT },
    { role: "user", content: prompt.user },
  ];
  // A correction turn anchors on the model's own prior reply: the note alone
  // tells it that the shape was wrong, the prefill shows what to correct.
  // The prefill is echoed model output, never persisted or logged.
  if (options?.repairNote) {
    if (options.assistantPrefill) messages.push({ role: "assistant", content: options.assistantPrefill });
    messages.push({ role: "user", content: options.repairNote });
  }
  const response = await router.chat("interpret", messages, {
    dataClass: "player_input",
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.diagnostics ? { diagnostics: options.diagnostics } : {}),
    ...(options?.correlationId ? { correlationId: options.correlationId } : {}),
    ...(Number.isFinite(options?.worldTime) ? { worldTime: options!.worldTime } : {}),
    priority: "interactive",
  });
  return response.text;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error("master turn interpretation timeout");
          error.name = "IntentTimeoutError";
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function observerSafeTargetSurfaceForRef(scene: MasterTurnSceneSnapshot, observerRef: string): string | null {
  const person = scene.context.knownPeople.find((entry) => entry.observerRef === observerRef);
  if (!person) return null;
  const folded = (value: string): string => value.trim().toLowerCase().replace(/ё/gu, "е");
  const sameLabel = scene.context.knownPeople.filter((entry) => folded(entry.label) === folded(person.label));
  if (sameLabel.length === 1) return person.label;
  const entries = scene.context.knownPeople.map((entry) => ({
    observerRef: entry.observerRef,
    label: entry.label,
    knownAs: entry.knownAs,
    addressForms: entry.portrait?.addressForms ?? [],
  }));
  for (const form of person.portrait?.addressForms ?? []) {
    const resolved = bindSceneSurface(form, entries);
    if (resolved.status === "unique" && resolved.entry.observerRef === observerRef) return form;
  }
  return null;
}

/**
 * Binds a closed, person-targeted approach (optionally followed by speech).
 * The existing proposal validator and rule engine still own the action; the
 * supported single primary may execute, and the speech must remain deferred.
 */
function resolveContextualPersonApproach(
  input: string,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome | null {
  const clauses = classifyReplicaClauses(input, parseIntent);
  const [first, ...deferred] = clauses.actions;
  const intent = first?.intent;
  if (!first || !intent || intent.type !== "ActionIntentCommand" || intent.operation !== "approach"
    || !intent.target || clauses.inquiries.length > 0 || clauses.unknown.length > 0
    || deferred.some(({ intent: action }) => action.type !== "ActionIntentCommand" || action.operation !== "speak")) return null;
  const people = snapshot.scene.context.knownPeople.map((person) => ({
    observerRef: person.observerRef, label: person.label, knownAs: person.knownAs,
    addressForms: person.portrait?.addressForms ?? [],
  }));
  const binding = bindSceneSurface(intent.target.raw, people);
  if (binding.status !== "ambiguous") return null;
  const selected = contextualPersonRef(snapshot, binding.entries.map((entry) => entry.observerRef));
  if (!selected) return null;
  const surface = observerSafeTargetSurfaceForRef(snapshot.scene, selected);
  if (!surface) return null;
  // Require the same exact person from the authoritative approach resolver;
  // the transient binding must not turn into an ambiguous action later.
  const approach = resolveApproachTarget(snapshot.world, surface);
  if (approach.kind !== "contact" || approach.ref !== snapshot.scene.references.get(selected)?.internalId) return null;
  const target = { role: "target" as const, observerRef: selected, surface };
  const proposal: TurnProposalV2 = {
    schemaVersion: 2,
    kind: deferred.length > 0 ? "mixed" : "action",
    primaryIntent: { kind: "legacy", operation: "approach", sourceText: first.text },
    target,
    referents: [target],
    supportingClauses: deferred.map(({ text }) => ({ kind: "deferred_action", summary: text })),
  };
  const outcome = resolveProposedMasterTurn(proposal, input, snapshot, options, parseIntent(input));
  return outcome.status === "plan" && outcome.plan.execution ? outcome : null;
}

function contentStems(text: string): ReadonlySet<string> {
  return new Set(text.toLowerCase().replace(/ё/gu, "е").split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 4)
    .map((word) => stemRussianToken(word))
    .filter((word) => word.length >= 4));
}

function peopleExplicitlyNamedInReplica(input: string, scene: MasterTurnSceneSnapshot): readonly MasterTurnSceneContext["knownPeople"][number][] {
  const inputWords = contentStems(input);
  const people = scene.context.knownPeople.map((person) => ({
    person,
    words: contentStems([person.label, ...person.knownAs, ...(person.portrait?.addressForms ?? [])].join(" ")),
  }));
  return Object.freeze(people.filter(({ words }, index) => {
    const exclusive = [...words].filter((word) =>
      !people.some((other, otherIndex) => otherIndex !== index && other.words.has(word)),
    );
    return exclusive.some((word) => inputWords.has(word));
  }).map(({ person }) => person));
}

function resolveMultiPersonApproach(input: string, snapshot: MasterTurnSnapshot): MasterTurnGatewayOutcome | null {
  const hasAnd = /(?:^|[^\p{L}\p{N}])и(?:$|[^\p{L}\p{N}])/iu.test(input);
  const hasApproachVerb = /(?<![\p{L}\p{N}])(?:подойду|подойти|подойди|подойдите|приближусь|приблизиться)(?![\p{L}\p{N}])/iu.test(input);
  if (!hasAnd || !hasApproachVerb) return null;
  const people = peopleExplicitlyNamedInReplica(input, snapshot.scene);
  if (people.length < 2) return null;
  const firstSurface = observerSafeTargetSurfaceForRef(snapshot.scene, people[0]!.observerRef);
  if (!firstSurface) return null;

  const options: ClarificationOption[] = people.slice(0, 3).map((person, index) => {
    const duplicates = people.filter((entry) => entry.label === person.label).length > 1;
    const detail = person.portrait?.publicRole ?? person.portrait?.distinguishingFeatures[0];
    return {
      optionId: `candidate-${index + 1}`,
      label: duplicates && detail ? `${person.label} — ${detail}`.slice(0, 120)
        : duplicates ? `${person.label} — вариант ${index + 1}` : person.label,
      referentRefs: Object.freeze([person.observerRef]),
    };
  });
  options.push({ optionId: "rephrase", label: "Уточнить намерение" });
  const framedIntent: ActionIntentCommand = Object.freeze({
    type: "ActionIntentCommand",
    mode: "relocate",
    operation: "approach",
    target: Object.freeze({ raw: firstSurface }),
    rawText: input,
    interpretation: Object.freeze({ source: "deterministic", confidence: 1, ambiguities: Object.freeze([]) }),
  });
  return {
    status: "clarification",
    question: "К кому подойти первым?",
    options: Object.freeze(options),
    framed: {
      slot: "target",
      intent: framedIntent,
      revision: Object.freeze({ worldTime: snapshot.world.time, eventNumber: snapshot.world.eventNumber }),
    },
  };
}

function resolveReadOnlyPersonQuestion(
  proposal: TurnProposalV2,
  input: string,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome | null {
  const staticCheck = validateTurnProposal(proposal);
  if (staticCheck.status !== "accepted") return null;
  const contextual = validateMasterTurnPlan({
    proposal: staticCheck.proposal,
    scene: snapshot.scene,
    world: snapshot.world,
    rawText: input,
  });
  if (contextual.status === "clarification") {
    return {
      status: "clarification",
      question: contextual.question,
      options: contextual.options,
      ...(contextual.framed ? { framed: contextual.framed } : {}),
    };
  }
  if (contextual.status !== "accepted") return null;
  const round = buildQuestionRound(staticCheck.proposal, contextual.plan, snapshot, input, options);
  if (round.status === "clarification") {
    return {
      status: "clarification",
      question: round.question,
      options: round.options,
      ...(round.framed ? { framed: round.framed } : {}),
    };
  }
  return round.spec
    ? { status: "plan", plan: contextual.plan, scene: snapshot.scene, questionRound: round.spec }
    : null;
}

function resolveAddressedPastPerceptionQuestion(
  input: string,
  snapshot: MasterTurnSnapshot,
): MasterTurnGatewayOutcome | null {
  const addressed = /^\s*(?<target>[^,?!]+),\s*(?<question>[\s\S]+)$/u.exec(input.trim());
  const target = addressed?.groups?.["target"]?.trim();
  const question = addressed?.groups?.["question"]?.trim().toLowerCase().replace(/ё/gu, "е");
  if (!target || !question) return null;
  const asksPastPerception = /^(?:что|где|когда)(?=$|[^\p{L}\p{N}])\s+ты\s+(?:видел|видела|заметил|заметила|слышал|слышала|наблюдал|наблюдала)(?=$|[^\p{L}\p{N}])/iu.test(question);
  const namesHistoricalFrame = /(?:^|[^\p{L}\p{N}])(?:до|перед|во\s+время|после)(?=$|[^\p{L}\p{N}])\s+\S/iu.test(question);
  if (!asksPastPerception || !namesHistoricalFrame) return null;
  const matches = peopleExplicitlyNamedInReplica(target, snapshot.scene);
  if (matches.length !== 1) return null;
  const person = matches[0]!;
  return {
    status: "conversation",
    text: "В доступных сведениях нет подтверждённого ответа на вопрос, что «" + person.label + "» видел в тот момент.",
    revision: { worldTime: snapshot.world.time, eventNumber: snapshot.world.eventNumber },
  };
}

function resolveVisibleRoleQuestion(
  input: string,
  snapshot: MasterTurnSnapshot,
  options?: MasterTurnGatewayOptions,
): MasterTurnGatewayOutcome | null {
  if (!/^\s*(?:а\s+)?кто(?=$|[^\p{L}\p{N}])/iu.test(input.trim().toLowerCase().replace(/ё/gu, "е"))) return null;
  const queryWords = contentStems(input);
  const matches = snapshot.scene.context.knownPeople.filter((person) => {
    const roleWords = person.portrait?.publicRole ? contentStems(person.portrait.publicRole) : new Set<string>();
    // The player's question may omit optional detail from the authored role
    // (for example, "Кто ведёт журнал проходов?" omits "у ворот"). Resolve
    // only when the question contributes at least two meaningful role words
    // and every one is supported by the observer-visible role. Requiring a
    // unique person below keeps shared/overlapping roles unresolved.
    return queryWords.size >= 2 && roleWords.size > 0 && [...queryWords].every((word) => roleWords.has(word));
  });
  if (matches.length !== 1) return null;
  const person = matches[0]!;
  return resolveReadOnlyPersonQuestion({
    schemaVersion: 2,
    kind: "inquiry",
    primaryIntent: null,
    supportingClauses: [],
    referents: [],
    questionPlan: {
      subjects: [{ id: "person", surface: person.label, kind: "entity", observerRef: person.observerRef }],
      parts: [{ id: "role", subjectRefs: ["person"], aspect: "identity_role", time: "current", purpose: "describe" }],
    },
    readings: [{ partId: "role", source: "person" }],
  }, input, snapshot, options);
}
