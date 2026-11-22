/**
 * Unified Master response composer (ADR-0028, plan_6 Stage 10).
 *
 * A deterministic composer over already-validated, already-executed turn
 * parts: it assembles one player-facing answer and never invents facts.
 * For mixed turns the order is fixed: what happened, what is now
 * visible/known, which part stays undone. LLM narration may later enrich
 * the answer only from the backend-cleared facts (ADR-0037). It cannot
 * change outcomes. The conversation builders persist this response;
 * replay reads it back rather than composing a new answer.
 */

import type { DeferredClause, TurnKind } from "../runtime/master-turn-validator.js";
import { ensureGameMomentum } from "@skald/world";

/** Player-facing clarification option carried into the response. */
export interface MasterTurnResponseOption {
  readonly optionId: string;
  readonly label: string;
}

/** Validated prose parts of one turn. Prose arrives pre-built; the composer only orders and joins it. */
export interface MasterTurnResponseInput {
  readonly kind: TurnKind;
  /** Primary outcome prose with its rejection flag; null when nothing executed. */
  readonly actionPresentation: { readonly text: string; readonly rejected: boolean } | null;
  /** Post-action answer prose in proposal order; empty when the turn asks nothing. */
  readonly inquiryAnswers: readonly { readonly text: string }[];
  /** Speech reaction prose for speech turns; null otherwise. */
  readonly speechReaction: { readonly text: string } | null;
  /** Runtime-supplied meta answer prose; null when unavailable. */
  readonly metaAnswer: { readonly text: string } | null;
  readonly deferredClauses: readonly DeferredClause[];
  readonly clarification: { readonly question: string; readonly options: readonly MasterTurnResponseOption[] } | null;
  /**
   * Observer-safe continuation line (plan_9 §10 fourth part). When present
   * and the assembled answer does not already move the game (no question,
   * no next step), it is appended as the final line. Absent by default so
   * legacy callers keep byte-identical output.
   */
  readonly continuationHint?: string | null | undefined;
}

/** Unified response kinds. */
export type MasterTurnResponseKind =
  | "action_outcome"
  | "action_rejection"
  | "inquiry_answer"
  | "speech_reaction"
  | "mixed_outcome"
  | "meta_answer"
  | "clarification";

/** One unified Master answer. */
export interface MasterTurnResponse {
  readonly kind: MasterTurnResponseKind;
  readonly text: string;
  readonly options: readonly MasterTurnResponseOption[];
  /** True when forbidden internals were scrubbed from the assembled text. */
  readonly sanitized: boolean;
}

/**
 * Interpreter-internal markers that must never reach the player. Matched
 * case-insensitively against Latin identifiers and the one known technical
 * phrase; ordinary Russian prose cannot trigger them.
 */
const FORBIDDEN_MARKERS: readonly string[] = [
  "unknown",
  "confidence",
  "observerref",
  "observer_ref",
  "additionalclauses",
  "одна цель и одно действие",
  "entityid",
  "eventid",
  "sourceeventids",
  "turnproposal",
  "intentproposal",
  "schema",
  "schemaversion",
  "validateactionproposal",
  "intentgateway",
];

const SANITIZED_FALLBACK = "Мастер не расслышал намерение. Скажи иначе, что ты хочешь сделать.";
const UNAVAILABLE_ANSWER = "Об этой части нет доступных сведений.";
const UNAVAILABLE_UNDONE = "Часть реплики осталась невыполненной.";
const INTERNAL_REFERENCE = /(?<![\p{L}\p{N}_])(?:(?:person|object|route|location)_[a-z0-9_-]+|e[a-f0-9]{12})(?![\p{L}\p{N}_])/iu;

function freeze<T>(value: T): T {
  return Object.freeze(value);
}

function scrub(text: string): { readonly text: string; readonly sanitized: boolean } {
  const lowered = text.toLowerCase();
  if (INTERNAL_REFERENCE.test(text) || FORBIDDEN_MARKERS.some((marker) => lowered.includes(marker))) {
    return { text: SANITIZED_FALLBACK, sanitized: true };
  }
  return { text, sanitized: false };
}

function joinProse(parts: readonly (string | null | undefined)[]): string {
  return parts
    .map((part) => part?.trim() ?? "")
    .filter((part) => part.length > 0)
    .join(" ");
}

/**
 * Collapses exact-duplicate sentences (case/ё/whitespace-normalized) while
 * preserving order. A mixed turn's parts legitimately overlap — an ambient
 * observe outcome and the `visible_scene` answer are both the location line —
 * and repeating a sentence back-to-back reads as a defect to the player.
 */
function dedupeSentences(text: string): string {
  const sentences = text.split(/(?<=[.!?…])\s+/u).map((part) => part.trim()).filter((part) => part.length > 0);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const sentence of sentences) {
    const key = sentence.toLowerCase().replace(/ё/gu, "е").replace(/\s+/gu, " ");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sentence);
  }
  return out.join(" ");
}

function clarificationResponse(
  clarification: NonNullable<MasterTurnResponseInput["clarification"]>,
): MasterTurnResponse {
  const scrubbed = scrub(clarification.question);
  return freeze({
    kind: "clarification" as const,
    text: scrubbed.sanitized ? SANITIZED_FALLBACK : clarification.question,
    options: clarification.options,
    sanitized: scrubbed.sanitized,
  });
}

function deferredNote(deferred: readonly DeferredClause[]): string | null {
  if (deferred.length === 0) return null;
  return `Пока осталось невыполненным: ${deferred.map((clause) => clause.text).join("; ")}.`;
}

/**
 * Appends the observer-safe continuation hint when the assembled answer
 * does not already move the game. Clarification turns never reach here:
 * their question is the momentum. Pure and total.
 */
function applyMomentum(text: string, hint: MasterTurnResponseInput["continuationHint"]) {
  const checked = hint?.trim() ? scrub(hint.trim()) : null;
  if (!checked || checked.sanitized) return { text, sanitized: checked?.sanitized ?? false };
  return { text: ensureGameMomentum(text, checked.text), sanitized: false };
}

function actionPart(action: NonNullable<MasterTurnResponseInput["actionPresentation"]>) {
  const checked = scrub(action.text);
  if (!checked.sanitized) return checked;
  return {
    text: action.rejected ? "Действие не удалось; подробности недоступны." : "Подробности результата действия недоступны.",
    sanitized: true,
  };
}

/**
 * Composes one unified Master answer from validated parts. Total: never
 * throws and never leaks interpreter internals; missing parts fall back to
 * a safe clarification instead of an empty answer.
 */
export function composeMasterTurnResponse(input: MasterTurnResponseInput): MasterTurnResponse {
  if (input.clarification && !input.actionPresentation && input.inquiryAnswers.length === 0 && !input.speechReaction && !input.metaAnswer) {
    return clarificationResponse(input.clarification);
  }

  switch (input.kind) {
    case "inquiry": {
      if (input.inquiryAnswers.length === 0) return clarificationResponse(fallbackClarification());
      const answers = input.inquiryAnswers.map(({ text }) => scrub(text.trim()));
      const text = joinProse(answers.map((answer) => answer.sanitized ? UNAVAILABLE_ANSWER : answer.text));
      if (!text) return clarificationResponse(fallbackClarification());
      const moved = applyMomentum(text, input.continuationHint);
      return freeze({
        kind: "inquiry_answer" as const,
        text: moved.text,
        options: freeze([]),
        sanitized: moved.sanitized || answers.some((answer) => answer.sanitized),
      });
    }
    case "speech": {
      if (!input.speechReaction) return clarificationResponse(fallbackClarification());
      const checked = scrub(input.speechReaction.text);
      const moved = applyMomentum(checked.text, input.continuationHint);
      return freeze({
        kind: "speech_reaction" as const,
        text: moved.text,
        options: freeze([]),
        sanitized: checked.sanitized || moved.sanitized,
      });
    }
    case "meta": {
      if (!input.metaAnswer) return clarificationResponse(fallbackClarification());
      const checked = scrub(input.metaAnswer.text);
      const moved = applyMomentum(checked.text, input.continuationHint);
      return freeze({
        kind: "meta_answer" as const,
        text: moved.text,
        options: freeze([]),
        sanitized: checked.sanitized || moved.sanitized,
      });
    }
    case "mixed": {
      // A bad optional part is not grounds to discard an already-committed
      // action, or any independently valid answer in the same turn.
      const action = input.actionPresentation && actionPart(input.actionPresentation);
      const answers = input.inquiryAnswers.map(({ text }) => scrub(text));
      const deferred = input.deferredClauses.map((clause) => ({ clause, checked: scrub(clause.text) }));
      const clarification = input.clarification && scrub(input.clarification.question);
      const deferredSanitized = deferred.some(({ checked }) => checked.sanitized);
      const text = dedupeSentences(joinProse([
        action?.text,
        ...answers.map((answer) => answer.sanitized ? UNAVAILABLE_ANSWER : answer.text),
        deferredNote(deferred.filter(({ checked }) => !checked.sanitized).map(({ clause }) => clause)),
        deferredSanitized ? UNAVAILABLE_UNDONE : null,
        clarification?.text,
      ]));
      if (!text) return clarificationResponse(fallbackClarification());
      const moved = applyMomentum(text, input.continuationHint);
      return freeze({
        kind: "mixed_outcome" as const,
        text: moved.text,
        options: clarification && !clarification.sanitized ? input.clarification!.options : freeze([]),
        sanitized: Boolean(action?.sanitized || clarification?.sanitized || moved.sanitized
          || deferredSanitized || answers.some((answer) => answer.sanitized)),
      });
    }
    case "action":
    default: {
      if (!input.actionPresentation) return clarificationResponse(fallbackClarification());
      const action = actionPart(input.actionPresentation);
      const moved = applyMomentum(action.text, input.continuationHint);
      return freeze({
        kind: input.actionPresentation.rejected ? "action_rejection" as const : "action_outcome" as const,
        text: moved.text,
        options: freeze([]),
        sanitized: action.sanitized || moved.sanitized,
      });
    }
  }
}

function fallbackClarification(): NonNullable<MasterTurnResponseInput["clarification"]> {
  return freeze({
    question: "Мастер не понял намерение. Скажи иначе, чего ты хочешь добиться.",
    options: freeze([{ optionId: "rephrase", label: "Уточнить намерение" }]),
  });
}
