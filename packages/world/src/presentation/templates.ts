import type { DomainEvent } from "@skald/event-bus";
import type { PresentationTemplate, PresentationCandidate } from "./types.js";
import type { EpistemicClass } from "./types.js";
import { WORLD_WIDTH, WORLD_HEIGHT } from "../map.js";
import { consequenceLabel, observationLabel, relationTargetLabel, relationKindLabel, situationLabel, relationTargetLabelOrRaw, localizedPlayerText } from "../game-shell/player-facing.js";
import { actionFallbackText } from "./action-fallback.js";

const ACTION_REJECTION_TEXT: Readonly<Record<string, string>> = {
  no_such_target: "Ты не находишь здесь такого объекта.",
  target_not_accessible: "К этому сейчас нельзя добраться.",
  insufficient_time: "Ты пытаешься действовать слишком поздно — момент уже ушёл.",
  traveling: "Ты уже в пути — дорога ведёт тебя дальше, пока следующий этап не завершится.",
  missing_affordance: "У тебя нет подходящего способа это сделать.",
  container_closed: "Контейнер закрыт. Сначала нужно найти способ его открыть.",
  locked: "Контейнер заперт.",
  not_carrying: "У тебя нет этого предмета с собой.",
  blocked: "Путь или действие преграждено.",
  recipient_not_near: "Ты не рядом с этим человеком. Подойди ближе.",
};

function actionRejectionText(payload: { reason?: string; targetName?: string; objectName?: string; playerText?: string }): string {
  const reason = typeof payload.reason === "string" ? payload.reason : "";
  if (reason === "no_such_target" && payload.targetName) return "Ты не находишь здесь " + payload.targetName + ".";
  if (reason === "target_not_accessible" && payload.targetName) return "К " + payload.targetName + " сейчас нельзя добраться.";
  if (payload.playerText && reason === "player_facing") return payload.playerText;
  return ACTION_REJECTION_TEXT[reason] ?? actionFallbackText("действие", "rejection");
}

function commandRejectionText(payload: { reason?: string }): string {
  const reason = typeof payload.reason === "string" ? payload.reason : "";
  if (reason === "missing_journey_destination") return "Куда ты хочешь направиться? Назови место или направление.";
  if (reason === "missing_interaction_object") return "Что именно ты хочешь сделать?";
  if (reason === "unknown_interaction_verb") return "МАСТЕР не понял, какое действие ты хочешь совершить. Опиши его иначе.";
  if (reason === "missing_interaction_mode" || reason === "missing_operation") return "В этом действии не хватает цели.";
  if (reason === "invalid_command_type") return "МАСТЕР не понял, что ты хочешь сделать. Скажи это иначе.";
  return "МАСТЕР не понял, какое действие ты хочешь совершить. Опиши его иначе.";
}

function describeActionAttempt(payload: { operation: string; target?: { raw?: string; normalized?: string } | string | null }): string {
  const operation = payload.operation;
  const targetValue = typeof payload.target === "string" ? payload.target : payload.target?.normalized ?? payload.target?.raw;
  const target = targetValue ? relationTargetLabelOrRaw(targetValue) : "";
  if (operation === "observe" || operation === "inspect") return target ? "Ты внимательно осматриваешь " + target + "." : "Ты оглядываешься вокруг.";
  if (operation === "listen") return target ? "Ты прислушиваешься к " + target + "." : "Ты прислушиваешься к окружающим звукам.";
  if (operation === "open") return target ? "Ты пытаешься открыть " + target + "." : "Ты ищешь, что можно открыть.";
  if (operation === "speak" || operation === "call") return target ? "Ты обращаешься к «" + target + "»." : "Ты обращаешься к тем, кто рядом.";
  if (operation === "move" || operation === "travel" || operation === "journey") return target ? "Ты направляешься к " + target + "." : "Ты выбираешь направление.";
  if (operation === "wait") return "Ты даёшь времени пройти и наблюдаешь за изменениями.";
  return "Ты пытаешься совершить действие" + (target ? " " + target : "") + ".";
}

const OBSERVATION_TEXTS: Record<string, string> = {
  risk_taken: "Твой рискованный поступок не остался незамеченным.",
  wall_caution: "Повторяющиеся преграды оставляют след в твоём пути.",
  edge_awareness: "Граница мира становится для тебя всё очевиднее.",
  impatience: "Твоя поспешность начинает проявляться в поступках.",
  world_reaction_fear: "Мир отвечает на твои действия нарастающим страхом.",
};

function cand(
  id: string, kind: PresentationCandidate["kind"], importance: PresentationCandidate["defaultImportance"],
  rank: number, text: string, event: DomainEvent, groupKey?: string, threadKey?: string, threadLabel?: string,
  discoveryMark: PresentationCandidate["discoveryMark"] = null,
  epistemicClass: EpistemicClass = epistemicClassForEvent(event.type, kind),
): PresentationCandidate {
  return {
    templateId: id, kind, defaultImportance: importance, rank,
    discoveryMark, epistemicClass, text, timestamp: event.timestamp,
    sourceEventIds: [event.eventId], groupKey: groupKey ?? null,
    threadKey: threadKey ?? null, threadLabel: threadLabel ?? null,
  };
}

export const MOVEMENT_SUCCEEDED: PresentationTemplate = {
  id: "movement_succeeded", listens: ["MovementSucceeded"],
  present: (event, _world) => cand("movement_succeeded", "action", "primary", 100, "Ты проходишь дальше.", event),
};

export const MOVEMENT_BLOCKED_WALL: PresentationTemplate = {
  id: "movement_blocked_wall", listens: ["MovementBlocked"],
  present: (event, _world) => {
    const r = (event.payload as { reason: string }).reason;
    if (r === "wall") return cand("movement_blocked_wall", "action", "primary", 100, "Путь преграждает стена.", event);
    if (r === "boundary") return cand("movement_blocked_boundary", "action", "primary", 100, "Ты достиг края мира — дальше пути нет.", event);
    return cand("movement_blocked_unknown", "action", "primary", 100, "Ты не можешь пройти дальше.", event);
  },
};

export const ACTION_REJECTED: PresentationTemplate = {
  id: "action_rejected", listens: ["ActionRejected"],
  present: (event, world) => {
    const p = event.payload as { reason?: string; targetName?: string; objectName?: string; playerText?: string };
    if (p.reason === "traveling" && world.activeJourneyId) {
      const journey = world.journeys.get(world.activeJourneyId);
      if (journey?.status === "active") {
        const destination = world.locations.get(journey.toLocationId)?.name;
        const remaining = Math.max(0, journey.plannedTicks - journey.elapsedTicks);
        const progress = remaining === 1 ? "Остался последний этап." : "Осталось этапов: " + remaining + ".";
        return cand("action_rejected_traveling", "action", "primary", 120,
          destination
            ? "Ты уже в пути к «" + destination + "». " + progress
            : "Ты уже в пути. " + progress,
          event);
      }
    }
    return cand("action_rejected", "action", "primary", 120, actionRejectionText(p), event);
  },
};

export const COMMAND_REJECTED: PresentationTemplate = {
  id: "command_rejected", listens: ["CommandRejected"],
  present: (event, _world) => {
    const p = event.payload as { reason?: string };
    return cand("command_rejected", "action", "primary", 120, commandRejectionText(p), event);
  },
};

/** Publish player-owned access outcomes, never the attempted operation or another actor's state change. */
export const CONTAINER_ACCESS_OUTCOME: PresentationTemplate = {
  id: "container_access_outcome", listens: ["ContainerOpened", "ContainerClosed"],
  present: (event, world) => {
    const payload = event.payload as { subjectId?: string; containerId?: string } | null;
    if (payload?.subjectId !== "player") return null;
    const object = typeof payload.containerId === "string" ? world.objects.get(payload.containerId) : undefined;
    const label = object && object.state.hidden !== true ? localizedPlayerText(object.name, "") : "";
    const target = label ? "«" + label + "»" : "контейнер";
    const verb = event.type === "ContainerOpened" ? "открываешь" : "закрываешь";
    return cand("container_access_outcome", "action", "primary", 105, "Ты " + verb + " " + target + ".", event);
  },
};

export const RELATION_CHANGED: PresentationTemplate = {
  id: "relation_changed", listens: ["RelationChanged"],
  present: (event, _world) => {
    const { kind, to, delta } = event.payload as { kind: string; to: string; delta: number };
    const dir = delta > 0 ? "укрепились" : "ослабли";
    const target = relationTargetLabel(to);
    const kindLabel = relationKindLabel(kind);
    return cand("relation_changed", "relation", "primary", 90, "Ты решаешься обратиться к «" + target + "». Ваши связи " + dir + ": " + kindLabel + ".", event, undefined, "relation:" + to + ":" + kind, "Отношение: " + target);
  },
};

export const FOREST_FIRE_STARTED: PresentationTemplate = {
  id: "forest_fire_started", listens: ["ForestFireStarted"],
  present: (event, _world) => cand("forest_fire_started", "situation", "primary", 100, "В лесу разгорается пожар.", event, undefined, `situation:forest_fire`, `Лесной пожар`),
};

export const SITUATION_STARTED: PresentationTemplate = {
  id: "situation_started", listens: ["SituationStarted"],
  present: (event, _world) => {
    const { situationId, duration } = event.payload as { situationId: string; duration: number };
    return cand("situation_started", "situation", "notable", 70, `Мир вокруг тебя меняется: ${situationLabel(situationId)} (ещё ${duration} тиков).`, event, `sit:started:${situationId}`, `situation:${situationId}`, `Ситуация: ${situationLabel(situationId)}`);
  },
};

export const SITUATION_ENDED: PresentationTemplate = {
  id: "situation_ended", listens: ["SituationEnded"],
  present: (event, _world) => {
    const { situationId } = event.payload as { situationId: string };
    return cand("situation_ended", "situation", "notable", 60, `Ситуация ${situationLabel(situationId)} завершилась.`, event, `sit:ended:${situationId}`, `situation:${situationId}`, `Ситуация: ${situationLabel(situationId)}`);
  },
};

export const TREE_BURNED: PresentationTemplate = {
  id: "tree_burned", listens: ["TreeBurned"],
  present: (event, _world) => {
    const { treeIndex } = event.payload as { treeIndex: number };
    return cand("tree_burned", "situation", "notable", 60, `В огне погибло дерево #${treeIndex}.`, event, "forest_fire_tree", `situation:forest_fire`, `Лесной пожар`);
  },
};

export const AUDACITY_TRIGGERED: PresentationTemplate = {
  id: "audacity_triggered", listens: ["AudacityTriggered"],
  present: (event, _world) => cand("audacity_triggered", "consequence", "notable", 90, "Твоя дерзость не осталась без ответа — мир настороже.", event, undefined, "consequence:audacity", `Последствие: ${consequenceLabel("audacity")}`, "omen"),
};

export const CONSEQUENCE_CREATED: PresentationTemplate = {
  // ConsequenceCreated schedules an internal future effect and is not an
  // observer-visible fact (see observation/builder.ts). It must not surface
  // the consequence type or its trigger timing; the player learns of the
  // consequence through its manifestation (ConsequenceFired / AudacityTriggered).
  id: "consequence_created", listens: ["ConsequenceCreated"],
  present: (_event, _world) => null,
};

export const CONSEQUENCE_FIRED: PresentationTemplate = {
  id: "consequence_fired", listens: ["ConsequenceFired"],
  present: (event, _world) => {
    const p = event.payload as { consequenceType: string };
    const mark: PresentationCandidate["discoveryMark"] = p.consequenceType === "audacity" ? "echo" : null;
    const label = consequenceLabel(p.consequenceType);
    return cand("consequence_fired", "consequence", "notable", 80, `Последствие «${label}» сработало.`, event, `cons:fired:${p.consequenceType}`, `consequence:${p.consequenceType}`, `Последствие: ${label}`, mark);
  },
};

export const CONSEQUENCE_EXPIRED: PresentationTemplate = {
  id: "consequence_expired", listens: ["ConsequenceExpired"],
  present: (_event, _world) => null,
};

export const OBSERVATION_UPDATED: PresentationTemplate = {
  id: "observation_updated", listens: ["ObservationUpdated"],
  present: (event, _world) => {
    const { key } = event.payload as { key: string };
    const text = OBSERVATION_TEXTS[key];
    if (!text) return null;
    const mark: PresentationCandidate["discoveryMark"] = key === "risk_taken" ? "trace" : null;
    return cand("observation_updated", "observation", "notable", 70, text, event, `obs:${key}`, `observation:${key}`, `Наблюдение: ${observationLabel(key)}`, mark);
  },
};

export const HEAT_RADIATED: PresentationTemplate = {
  id: "heat_radiated", listens: ["HeatRadiated"],
  present: (event, world) => {
    const { x, y } = event.payload as { x: number; y: number };
    const player = world.player;
    const dist = Math.abs(x - player.x) + Math.abs(y - player.y);
    if (dist === 0) return cand("heat_radiated_near", "world", "notable", 80, "Жар ощущается совсем рядом, под ногами.", event, "heat", "world:heat", "Тепло");
    if (dist <= 2 && x >= 0 && x < WORLD_WIDTH && y >= 0 && y < WORLD_HEIGHT) {
      return cand("heat_radiated_near", "world", "notable", 60, "Тепло распространяется поблизости.", event, "heat", "world:heat", "Тепло");
    }
    return cand("heat_radiated_far", "world", "background", 30, "Где-то в мире разливается тепло.", event, "heat", "world:heat", "Тепло");
  },
};

export const TICK_PASSED: PresentationTemplate = {
  id: "tick_passed", listens: ["TickPassed"],
  present: (event, _world) => {
    const p = event.payload as { playerOffline?: boolean };
    if (p.playerOffline) return cand("tick_passed_offline", "time", "background", 10, "Время идёт без тебя...", event);
    return null;
  },
};

// ── Iteration 15 — Open Intent Templates ────────────────────────────

export const ACTION_ATTEMPTED: PresentationTemplate = {
  id: "action_attempted", listens: ["ActionAttempted"],
  present: (event, world) => {
    const p = event.payload as { operation: string; target?: { raw?: string; normalized?: string } | string | null };
    if (p.operation === "wait") {
      const journey = world.activeJourneyId ? world.journeys.get(world.activeJourneyId) : undefined;
      if (journey?.status === "active") {
        const destination = world.locations.get(journey.toLocationId)?.name ?? "следующей стоянке";
        const elapsed = Math.min(journey.elapsedTicks, journey.plannedTicks);
        const progress = journey.plannedTicks > 0
          ? "Пройдено " + elapsed + " из " + journey.plannedTicks + " этапов."
          : "Путь почти завершён.";
        return cand("journey_waited", "action", "primary", 106,
          "Ты выдерживаешь ещё один этап пути к «" + destination + "». " + progress,
          event, "journey:progress:" + journey.journeyId);
      }
      return cand("action_waited", "action", "primary", 100,
        "Ты даёшь времени пройти и внимательно следишь за тем, что меняется вокруг.", event);
    }
    return cand("action_attempted", "action", "primary", 100, describeActionAttempt(p), event);
  },
};

export const ACTION_RESOLVED: PresentationTemplate = {
  id: "action_resolved", listens: ["ActionResolved"],
  present: (event, _world) => {
    const p = event.payload as { result: string; description: string };
    const text = p.description || "Действие завершено, но подробностей пока не видно.";
    return cand("action_resolved", "action", "primary", 95, text, event);
  },
};

/** Describes a completed player handover without exposing recipient identity. */
export const ITEM_GIVEN: PresentationTemplate = {
  id: "item_given", listens: ["ItemMoved"],
  present: (event, world) => {
    const p = event.payload as {
      reason?: string;
      subjectId?: string;
      itemId?: string;
      from?: { kind?: string; holderId?: string };
      to?: { kind?: string; holderId?: string };
    };
    if (p.reason !== "given" || p.subjectId !== "player"
      || p.from?.kind !== "carried" || p.from.holderId !== "player"
      || p.to?.kind !== "carried" || typeof p.to.holderId !== "string"
      || p.to.holderId === "player") return null;
    const name = typeof p.itemId === "string" ? world.objects.get(p.itemId)?.name : undefined;
    const fallback = "Ты передаёшь предмет.";
    const text = name ? localizedPlayerText("Ты передаёшь «" + name + "».", fallback) : fallback;
    return cand("item_given", "action", "primary", 100, text, event);
  },
};

export const ACTION_BLOCKED: PresentationTemplate = {
  id: "action_blocked", listens: ["ActionBlocked"],
  present: (event, _world) => {
    const p = event.payload as { reason?: string; objectName?: string };
    const objectName = p.objectName || "Путь";
    if (p.reason === "locked") return cand("action_blocked_locked", "action", "primary", 115, objectName + " заперт и не поддаётся.", event);
    // Contact approach re-check at execution (npc-close-approach phase 1):
    // absence of the named target, NOT a passage problem — never the
    // «нет свободного прохода» wording (review §7).
    if (p.reason === "contact_unavailable") return cand("action_blocked_contact_unavailable", "action", "primary", 115, "«" + objectName + "» сейчас не здесь.", event);
    if (p.reason === "target_not_near") return cand("action_blocked_target_not_near", "action", "primary", 115, "Сначала подойди ближе к " + objectName + ", чтобы рассмотреть.", event);
    if (p.reason === "whisper_requires_engagement") return cand("action_blocked_whisper", "action", "primary", 115, "Шёпот услышит только тот, кто рядом. Сначала подойди ближе и заговори.", event);
    if (p.reason === "wall" || p.reason === "blocked" || p.objectName) return cand("action_blocked_object", "action", "primary", 115, objectName + " преграждает путь.", event);
    return cand("action_blocked", "action", "primary", 115, "Перед тобой нет свободного прохода.", event);
  },
};

export const OBJECT_OBSERVED: PresentationTemplate = {
  id: "object_observed", listens: ["ObjectObserved"],
  present: (event, _world) => {
    const p = event.payload as { name: string; description: string; temperature: number; integrity: number };
    let text = p.description;
    if (p.temperature > 60) text += " Горячий на ощупь.";
    if (p.integrity < 40) text += " Выглядит повреждённым.";
    return cand("object_observed", "observation", "primary", 90, text, event, `obj:${p.name}`, undefined, "trace");
  },
};

export const ENTITY_EXAMINED: PresentationTemplate = {
  id: "entity_examined", listens: ["EntityExamined"],
  present: (event, _world) => {
    const { name, description } = event.payload as { name: string; description: string };
    return cand("entity_examined", "observation", "primary", 105,
      `Ты рассматриваешь ${name}. ${description}`, event, `entity:${name}`, undefined, "trace");
  },
};

export const RUMOR_HEARD: PresentationTemplate = {
  id: "rumor_heard", listens: ["RumorHeard"],
  present: (event, _world) => {
    const p = event.payload as { text?: string; sourceLabel?: string };
    const text = typeof p.text === "string" ? p.text : "Ты услышал неподтверждённый слух.";
    const source = typeof p.sourceLabel === "string" ? p.sourceLabel : "неизвестный источник";
    return cand("rumor_heard", "observation", "primary", 108, `${text} Источник: ${source}.`, event, "rumor:old-course", "rumor:old-course", "Слух о старом русле", "trace");
  },
};
export const SOUND_OBSERVED: PresentationTemplate = {
  id: "sound_observed", listens: ["SoundObserved"],
  present: (event, _world) => {
    const p = event.payload as { description: string };
    return cand("sound_observed", "observation", "notable", 85, p.description, event);
  },
};

export const ACTION_HAD_NO_OBSERVABLE_EFFECT: PresentationTemplate = {
  id: "action_had_no_observable_effect", listens: ["ActionHadNoObservableEffect"],
  present: (event, _world) => {
    const p = event.payload as { reason?: string };
    if (p.reason === "silence" || p.reason === "silent_target") {
      return cand("action_had_no_observable_effect", "observation", "background", 60,
        "Тихо. Слышно только собственное дыхание.", event);
    }
    const operation = (p as { operation?: string }).operation;
    const text = operation === "observe" || operation === "inspect"
      ? "Ты осматриваешься, но ничего нового не замечаешь."
      : operation === "listen"
        ? "Ты прислушиваешься, но кроме собственного дыхания ничего не слышишь."
        : operation === "touch"
          ? "Ты прикасаешься к предмету. Он не отвечает."
          : "Попытка не меняет ситуацию.";
    return cand("action_had_no_observable_effect", "observation", "background", 60, text, event);
  },
};

export const OBJECT_TEMPERATURE_CHANGED: PresentationTemplate = {
  id: "object_temperature_changed", listens: ["ObjectTemperatureChanged"],
  present: (event, _world) => {
    const p = event.payload as { name: string; temperature: number; previousTemperature: number };
    if (p.temperature > p.previousTemperature) {
      if (p.temperature > 80) {
        return cand("object_temp_hot", "observation", "notable", 85, `${p.name} раскаляется.`, event, `temp:${p.name}`);
      }
      if (p.temperature > 50) {
        return cand("object_temp_warm", "observation", "notable", 75, `${p.name} нагревается.`, event, `temp:${p.name}`);
      }
      return cand("object_temp_slight", "observation", "background", 50, `${p.name} слегка тёплая.`, event, `temp:${p.name}`);
    }
    return null;
  },
};

export const SOUND_PRODUCED: PresentationTemplate = {
  id: "sound_produced", listens: ["SoundProduced"],
  present: (event, _world) => {
    const p = event.payload as { source: string; kind: string; intensity: string };
    if (p.intensity === "loud") {
      return cand("sound_loud", "observation", "notable", 80, `Громкий звук: ${p.source}.`, event, "sound", "world:sound", "trace");
    }
    return cand("sound_quiet", "observation", "background", 40, `Тихий звук: ${p.source}.`, event, "sound");
  },
};

export const CRITICAL_CHECK_REQUESTED: PresentationTemplate = {
  id: "critical_check_requested", listens: ["CriticalCheckRequested"],
  present: (event, _world) => {
    const p = event.payload as { stakes: { success: string; failure: string }; checkKind: string };
    return cand("critical_check", "action", "primary", 110,
      `Критический момент: ${p.stakes.success} Неудача: ${p.stakes.failure}`,
      event, "critical", "critical:check", "Критический момент");
  },
};

export const CRITICAL_CHECK_RESOLVED: PresentationTemplate = {
  id: "critical_check_resolved", listens: ["CriticalCheckResolved"],
  present: (event, _world) => {
    const p = event.payload as { outcome: string; total: number; difficulty: number };
    if (p.outcome === "success" || p.outcome === "critical_success") {
      return cand("critical_success", "action", "primary", 110,
        `Бросок ${p.total} (против ${p.difficulty}): Успех!`,
        event, "critical", "critical:check", "Критический момент");
    }
    return cand("critical_failure", "action", "primary", 110,
      `Бросок ${p.total} (против ${p.difficulty}): Неудача.`,
      event, "critical", "critical:check", "Критический момент");
  },
};

export const JOURNEY_REQUESTED: PresentationTemplate = {
  id: "journey_requested", listens: ["JourneyRequested"],
  present: (event, _world) => {
    const p = event.payload as { destination?: string };
    const destination = typeof p.destination === "string" && p.destination.trim() ? p.destination.trim() : "неизвестному месту";
    return cand("journey_requested", "action", "notable", 70, "Ты выбираешь путь к «" + destination + "».", event, "journey:request:" + destination);
  },
};

export const JOURNEY_STARTED: PresentationTemplate = {
  id: "journey_started", listens: ["JourneyStarted"],
  present: (event, world) => {
    const p = event.payload as { toLocationId?: string; plannedTicks?: number };
    const destination = p.toLocationId ? world.locations.get(p.toLocationId)?.name || p.toLocationId : "новому месту";
    const ticks = typeof p.plannedTicks === "number" ? p.plannedTicks : 0;
    return cand("journey_started", "action", "primary", 105,
      ticks > 0 ? "Ты отправляешься к «" + destination + "». Путь займёт время и несколько тяжёлых этапов." : "Ты отправляешься к «" + destination + "».",
      event, "journey:start:" + (p.toLocationId || destination));
  },
};

export const JOURNEY_BLOCKED: PresentationTemplate = {
  id: "journey_blocked", listens: ["JourneyBlocked"],
  present: (event, _world) => {
    const p = event.payload as { playerText?: string };
    return cand("journey_blocked", "action", "primary", 110, p.playerText || "Путь пока не складывается.", event);
  },
};

/**
 * A standing block restated without a new verdict: while the journey
 * stays blocked, further ticks emit no JourneyBlocked (dedup lives in
 * the progress rule), so this template voices the persisted obstacle
 * from projection state. Offline ticks stay silent.
 */
export const JOURNEY_STILL_BLOCKED: PresentationTemplate = {
  id: "journey_still_blocked", listens: ["TickPassed"],
  present: (event, world) => {
    const p = event.payload as { playerOffline?: boolean };
    if (p.playerOffline) return null;
    const journey = world.activeJourneyId ? world.journeys.get(world.activeJourneyId) : undefined;
    if (!journey || journey.status !== "blocked") return null;
    const to = world.locations.get(journey.toLocationId)?.name ?? journey.toLocationId;
    const cause = journey.blockedReason === "crossing_closed" ? "переправа закрыта" : "путь перекрыт";
    return cand("journey_still_blocked", "action", "primary", 106,
      `Путь к «${to}» всё ещё перекрыт: ${cause}.`, event, "journey:blocked:" + journey.journeyId);
  },
};

export const JOURNEY_COMPLETED: PresentationTemplate = {
  id: "journey_completed", listens: ["JourneyCompleted"],
  present: (event, world) => {
    const p = event.payload as { journeyId?: string };
    const journey = p.journeyId ? world.journeys.get(p.journeyId) : undefined;
    const destination = journey?.toLocationId ? world.locations.get(journey.toLocationId)?.name || journey.toLocationId : "новое место";
    return cand("journey_completed", "action", "primary", 120, "Ты добрался до «" + destination + "».", event, "journey:complete:" + (p.journeyId || destination));
  },
};

export const PLAYER_LOCATION_CHANGED: PresentationTemplate = {
  id: "player_location_changed", listens: ["PlayerLocationChanged"],
  present: (event, _world) => {
    const p = event.payload as { locationName: string };
    return cand("player_location_changed", "action", "notable", 82,
      "Мир узнаёт тебя в месте «" + p.locationName + "».",
      event, "location");
  },
};

export const ALL_TEMPLATES: PresentationTemplate[] = [
  MOVEMENT_SUCCEEDED,
  MOVEMENT_BLOCKED_WALL,
  ACTION_REJECTED,
  COMMAND_REJECTED,
  RELATION_CHANGED,
  FOREST_FIRE_STARTED,
  SITUATION_STARTED,
  SITUATION_ENDED,
  TREE_BURNED,
  AUDACITY_TRIGGERED,
  CONSEQUENCE_CREATED,
  CONSEQUENCE_FIRED,
  CONSEQUENCE_EXPIRED,
  OBSERVATION_UPDATED,
  HEAT_RADIATED,
  TICK_PASSED,
  // Iteration 15 — Open Intent templates
  JOURNEY_REQUESTED,
  JOURNEY_STARTED,
  JOURNEY_BLOCKED,
  JOURNEY_STILL_BLOCKED,
  JOURNEY_COMPLETED,
  ACTION_ATTEMPTED,
  ACTION_RESOLVED,
  CONTAINER_ACCESS_OUTCOME,
  ITEM_GIVEN,
  ACTION_BLOCKED,
  OBJECT_OBSERVED,
  ENTITY_EXAMINED,
  SOUND_OBSERVED,
  RUMOR_HEARD,
  ACTION_HAD_NO_OBSERVABLE_EFFECT,
  OBJECT_TEMPERATURE_CHANGED,
  SOUND_PRODUCED,
  CRITICAL_CHECK_REQUESTED,
  CRITICAL_CHECK_RESOLVED,
  PLAYER_LOCATION_CHANGED,
];

const EPISTEMIC_CLASS_BY_EVENT: Readonly<Record<string, EpistemicClass>> = {
  RumorHeard: "testimony",
  TestimonyReceived: "testimony",
  ObservationUpdated: "observed_fact",
  ObjectObserved: "observed_fact",
  EntityExamined: "observed_fact",
  SoundObserved: "observed_fact",
  PhenomenonObserved: "observed_fact",
};

function epistemicClassForEvent(eventType: string, kind: PresentationCandidate["kind"]): EpistemicClass {
  const explicit = EPISTEMIC_CLASS_BY_EVENT[eventType];
  if (explicit) return explicit;
  if (kind === "observation") return "observed_fact";
  return "established_fact";
}
