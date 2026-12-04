/**
 * Mixed-turn execution (ADR-0028, plan_6 Stage 9; plan_9 §1 answers every
 * understood question).
 *
 * Runs one ValidatedMasterTurnPlan: at most one primary action through the
 * existing command cycle, then every read-only question against the
 * post-action observer snapshot. No CompositeCommand, no action chains —
 * deferred clauses are preserved verbatim and never auto-executed.
 *
 * Policy implemented here (the rest is validation-time):
 * - valid primary + valid questions → execute, answer all on post-state;
 * - rejected primary + valid questions → no silent loss: the questions are
 *   still answered from the actual post-action state, and the rejection is
 *   reported for the response composer (Stage 10);
 * - stale plan → nothing executes, natural clarification (Stage 8 check
 *   runs first, inside the same call);
 * - inquiry-only plans → no world change, questions answered on current state.
 *
 * One primary execution means at most one game tick; inquiries never
 * advance time. Conversation persistence belongs to the persistence stage;
 * HTTP response composition belongs to the response stage.
 */

import type { DomainEvent } from "@skald/event-bus";
import type { RuleEngine } from "@skald/rule-engine";
import {
  buildBackgroundNarrativeContext,
  buildGameShellSnapshot,
  buildInquiryAnswer,
  buildMasterTurnSceneContext,
  commandEventId,
  commandCorrelationId,
  planCommandTime,
  buildCommandDiagnostics,
  movementTargetKind,
  readOnlyCommandDiagnostics,
  handleCommand as worldHandleCommand,
  type AIDiagnosticSink,
  type CommandDiagnostics,
  type InquiryAnswerDTO,
  type MasterTurnSceneSnapshot,
  type ReadonlyWorld,
  type WorldProjector,
} from "@skald/world";
import { rollCriticalCheck } from "../dice-roller.js";
import { emitMasterTurnDiagnostic, emitCommandOutcome } from "./master-turn-diagnostics.js";
import { revalidateMasterTurnPlan } from "./master-turn-revalidation.js";
import type {
  DeferredClause,
  TurnKind,
  ValidatedMasterTurnPlan,
} from "./master-turn-validator.js";
import type { ConversationTurnDraft } from "../conversation/types.js";

/** Engine-level context for one execution. */
export interface MasterTurnExecutionContext {
  readonly engine: RuleEngine<ReadonlyWorld>;
  readonly projection: WorldProjector;
  /** Committed log before execution; post events derive from it. */
  readonly events: readonly DomainEvent[];
  /** Shell DTO owner, used for read models only. */
  readonly worldId: string;
  readonly diagnostics?: AIDiagnosticSink | undefined;
  /**
   * Optional atomic commit: when present, staged Events and the built
   * ConversationTurn commit in one durable batch (top-level invariant).
   * Without it the engine still commits Events; the caller persists the
   * transcript separately (tests, harnesses).
   */
  readonly commit?: {
    readonly idempotencyKey: string;
    readonly buildDraft: (
      staged: readonly DomainEvent[],
      projectedWorld: ReadonlyWorld,
      preEvents: readonly DomainEvent[],
    ) => ConversationTurnDraft;
  } | undefined;
}

/** World-changing outcome of one executed primary action. */
export interface ExecutedMasterTurn {
  readonly planKind: TurnKind;
  readonly executed: boolean;
  readonly actionRejected: boolean;
  readonly commandEvents: readonly DomainEvent[];
  readonly tickEvents: readonly DomainEvent[];
  readonly postEvents: readonly DomainEvent[];
  readonly inquiryAnswers: readonly InquiryAnswerDTO[];
  readonly deferred: readonly DeferredClause[];
  readonly revisionBefore: { readonly worldTime: number; readonly eventNumber: number };
  readonly revisionAfter: { readonly worldTime: number; readonly eventNumber: number };
  /** Sanitized command-outcome diagnostics (ADR-0039, T6); never player-facing. */
  readonly diagnostics: CommandDiagnostics;
}

/** Execution outcome. Stale plans execute nothing. */
export type MasterTurnExecutionResult =
  | {
      readonly status: "stale";
      readonly question: string;
      readonly options: readonly { readonly optionId: string; readonly label: string }[];
    }
  | ({ readonly status: "executed" } & ExecutedMasterTurn);

/** Committed rejections marking a runtime-invalid primary. */
const REJECTION_EVENTS: ReadonlySet<string> = new Set([
  "ActionRejected",
  "JourneyBlocked",
  "MovementBlocked",
]);

function freeze<T>(value: T): T {
  return Object.freeze(value);
}

/**
 * Executes one validated plan: revalidate, run at most one primary through
 * the existing command cycle, answer the questions on the post-action
 * snapshot. The engine and projection are the only writers; the inquiry is
 * a pure read and deferred clauses never execute.
 */
export function executeMasterTurnPlan(
  plan: ValidatedMasterTurnPlan,
  scene: MasterTurnSceneSnapshot,
  context: MasterTurnExecutionContext,
): MasterTurnExecutionResult {
  const before = context.projection.getSnapshot();
  const revisionBefore = freeze({ worldTime: before.time, eventNumber: before.eventNumber });

  const revalidation = revalidateMasterTurnPlan({ plan, scene, world: before, diagnostics: context.diagnostics });
  if (revalidation.status === "stale") return revalidation;

  if (!plan.execution) {
    const postEvents = [...context.events];
    const inquiryAnswers = answerPostActionInquiries(plan, postEvents, before, context.worldId);
    for (const inquiryAnswer of inquiryAnswers) {
      emitMasterTurnDiagnostic(context.diagnostics, {
        category: "post_action_inquiry_answered",
        outcome: "answered",
        phase: "execution",
        turnKind: plan.kind,
        queryId: inquiryAnswer.queryId,
        contextWorldTime: plan.contextRevision.worldTime,
        contextEventNumber: plan.contextRevision.eventNumber,
        worldTime: before.time,
      });
    }
    emitCommandOutcome(
      context.diagnostics,
      readOnlyCommandDiagnostics({ worldTime: before.time, outcome: "none" }),
      { phase: "execution", turnKind: plan.kind },
    );
    return freeze({
      status: "executed" as const,
      planKind: plan.kind,
      executed: false,
      actionRejected: false,
      commandEvents: freeze([]),
      tickEvents: freeze([]),
      postEvents: freeze(postEvents),
      inquiryAnswers,
      deferred: plan.deferredClauses,
      revisionBefore,
      revisionAfter: revisionBefore,
      diagnostics: buildCommandDiagnostics({
        plan: { kind: "read_only", cost: 0, eventTimestamp: before.time, emitTickPassed: false, reason: "read_only" },
        worldTimeBefore: before.time,
        worldTimeAfter: before.time,
        tickPassedCount: 0,
        targetKind: "none",
        events: [],
      }),
    });
  }

  const intent = plan.execution.intent;
  const timeWorld = {
    time: before.time,
    eventNumber: before.eventNumber,
    activeJourneyId: before.activeJourneyId,
  };
  const timePlan = planCommandTime(intent, timeWorld);
  const targetKind = movementTargetKind(intent, before);
  const ts = timePlan.eventTimestamp;
  const correlationId = commandCorrelationId(timePlan, timeWorld);
  const firstEvent = worldHandleCommand(intent, correlationId, ts);
  const tickEvent: DomainEvent = {
    eventId: commandEventId(`tick-${ts}`, "TickPassed"),
    type: "TickPassed",
    schemaVersion: 1,
    payload: { delta: 1 },
    timestamp: ts,
    correlationId: `tick-${ts}`,
    causationId: null,
  };
  const preEvents = context.events;
  const commit = context.commit;
  const { committed } = context.engine.processSequence(timePlan.emitTickPassed ? [firstEvent, tickEvent] : [firstEvent], {
    deriveEvents: (staged) => staged
      .filter((event) => event.type === "CriticalCheckRequested" && event.correlationId === correlationId)
      .map((event) => rollCriticalCheck(event)),
    ...(commit
      ? {
          prepareCommitContext: (staged: readonly DomainEvent[], projectedWorld: ReadonlyWorld) => ({
            idempotencyKey: commit.idempotencyKey,
            requestKind: "command",
            correlationId,
            worldTimeBefore: before.time,
            worldTimeAfter: projectedWorld.time,
            conversationTurn: commit.buildDraft(staged, projectedWorld, preEvents),
          }),
        }
      : {}),
  });

  const after = context.projection.getSnapshot();
  const commandEvents = freeze(committed.filter((event) => event.correlationId === correlationId));
  const tickEvents = freeze(committed.filter((event) => event.correlationId === `tick-${ts}`));
  const postEvents = freeze([...context.events, ...committed]);
  const diagnostics = buildCommandDiagnostics({
    plan: timePlan,
    worldTimeBefore: before.time,
    worldTimeAfter: after.time,
    tickPassedCount: committed.filter((event) => event.type === "TickPassed").length,
    targetKind,
    events: committed,
  });
  const inquiryAnswers = answerPostActionInquiries(plan, postEvents, after, context.worldId);
  emitMasterTurnDiagnostic(context.diagnostics, {
    category: "primary_executed",
    outcome: commandEvents.some((event) => REJECTION_EVENTS.has(event.type)) ? "rejected" : "accepted",
    phase: "execution",
    turnKind: plan.kind,
    contextWorldTime: plan.contextRevision.worldTime,
    contextEventNumber: plan.contextRevision.eventNumber,
    worldTime: after.time,
  });
  emitCommandOutcome(context.diagnostics, diagnostics, {
    correlationId,
    phase: "execution",
    turnKind: plan.kind,
  });
  for (const inquiryAnswer of inquiryAnswers) {
    emitMasterTurnDiagnostic(context.diagnostics, {
      category: "post_action_inquiry_answered",
      outcome: "answered",
      phase: "execution",
      turnKind: plan.kind,
      queryId: inquiryAnswer.queryId,
      contextWorldTime: plan.contextRevision.worldTime,
      contextEventNumber: plan.contextRevision.eventNumber,
      worldTime: after.time,
    });
  }
  return freeze({
    status: "executed" as const,
    planKind: plan.kind,
    executed: true,
    actionRejected: commandEvents.some((event) => REJECTION_EVENTS.has(event.type)),
    commandEvents,
    tickEvents,
    postEvents,
    inquiryAnswers,
    deferred: plan.deferredClauses,
    revisionBefore,
    revisionAfter: freeze({ worldTime: after.time, eventNumber: after.eventNumber }),
    diagnostics,
  });
}

/** Answers every plan question on the given snapshot, in proposal order. */
function answerPostActionInquiries(
  plan: ValidatedMasterTurnPlan,
  events: readonly DomainEvent[],
  world: ReadonlyWorld,
  worldId: string,
): readonly InquiryAnswerDTO[] {
  if (plan.postActionInquiries.length === 0) return freeze([]);
  const shell = buildGameShellSnapshot(events, world, null, worldId, undefined);
  const background = buildBackgroundNarrativeContext(events, world, null);
  const scene = buildMasterTurnSceneContext(events, world).context;
  return freeze(plan.postActionInquiries.map((inquiry) => buildInquiryAnswer(inquiry, { shell, background, scene })));
}
