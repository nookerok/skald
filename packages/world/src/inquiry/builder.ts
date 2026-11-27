import type { InquiryQueryId, InquiryRequest } from "@skald/intent-parser";
import { sameRussianStem } from "@skald/intent-parser";
import type { GameShellSnapshot } from "../game-shell/types.js";
import type { BackgroundNarrativeContext } from "../setup/background-context.js";
import type { MasterTurnSceneContext } from "../master-turn/observer-context.js";
import { getCharacterBackground } from "../setup/character-presets.js";
import type { InquiryAnswerDTO, InquiryReadContext, InquiryQueryHandler, InquiryShownList } from "./types.js";

/**
 * The hero's given arrival reason for a character profile, or null when the
 * background is unknown (T6 acceptance, series 1). Pure lookup over the
 * static background catalog — never inferred from the player's phrasing.
 */
export function arrivalReasonForProfile(profile: { readonly background_id?: string | null } | null): string | null {
  const backgroundId = profile?.background_id?.trim() ?? "";
  if (!backgroundId) return null;
  const reason = getCharacterBackground(backgroundId)?.reasonInRegion?.trim() ?? "";
  return reason.length > 0 ? reason : null;
}

function revision(shell: GameShellSnapshot): InquiryAnswerDTO["revision"] {
  return { ...shell.revision };
}

function answer(
  queryId: InquiryQueryId,
  text: string,
  shell: GameShellSnapshot,
  shownLists?: readonly InquiryShownList[],
): InquiryAnswerDTO {
  return Object.freeze({
    queryId,
    answer: text.trim(),
    revision: revision(shell),
    ...(shownLists !== undefined && shownLists.length > 0 ? { shownLists } : {}),
  });
}

function locationName(shell: GameShellSnapshot): string {
  return shell.world.locationName?.trim() || "место пока не получило названия в твоих наблюдениях";
}

function visibleRoutes(shell: GameShellSnapshot): readonly { label: string; detail?: string; status?: string }[] {
  if (shell.world.knownRoutes) return shell.world.knownRoutes;
  return (shell.world.connectedLocations ?? []).map((entry) => ({ label: entry.label, ...(entry.detail ? { detail: entry.detail } : {}) }));
}

function buildCurrentLocation(_request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell } = context;
  // Describe the place, not the routes: a "where am I" answer names the
  // location and what it looks like. Directions belong to available_routes.
  const parts = dedupeProse([shell.world.locationDescription, shell.currentSituation?.description]).slice(0, 2);
  const body = parts.length > 0 ? parts.join(" ") : "Это место пока не описано в твоих наблюдениях.";
  return answer("current_location", `Ты находишься у «${locationName(shell)}». ${body}`, shell);
}

/**
 * Drops exact-duplicate observer-safe lines (case/ё/whitespace-normalized)
 * while preserving order. The visible-scene answer legitimately draws from
 * several read-side sources that often share one line (the previous turn's
 * primary is usually the current location description), and repeating the
 * same sentence back-to-back reads as a defect.
 */
function dedupeProse(parts: readonly (string | undefined | null)[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    if (typeof part !== "string") continue;
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const key = trimmed.toLowerCase().replace(/ё/gu, "е").replace(/\s+/gu, " ");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * One present person as a current-scene clause. A known person is named and
 * may carry their public role; an unknown person is described only by the
 * observable portrait (appearance/features). The name and role never leak
 * merely because a contact entity exists in the projection.
 */
function visiblePersonClause(person: MasterTurnSceneContext["knownPeople"][number]): string {
  const known = person.known !== false;
  const name = known ? `«${person.label}»` : "незнакомый человек";
  const features = [
    ...(person.portrait?.visibleAppearance ?? []),
    ...(person.portrait?.distinguishingFeatures ?? []),
  ].map((value) => value.trim()).filter(Boolean);
  // A public role is remembered knowledge, not a visible feature. It is
  // shown only for someone the hero already knows.
  const role = known ? person.portrait?.publicRole?.trim() ?? "" : "";
  const details = [role, ...features].filter(Boolean);
  return details.length > 0 ? `${name} — ${details.join("; ")}` : name;
}

function buildVisibleScene(request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  if (request.focus) return buildFocusedScene(request, context);
  const { shell, scene } = context;
  // Only the current, perceivable scene: where the hero stands now, the
  // active situation (if it has been observed) and the objects/people the
  // scene adapter marks as present. Knowledge, topics, the previous answer and
  // the journal are deliberately NOT mixed in: memory has its own questions,
  // and repeating it here makes every look-around read like a recap.
  const location = scene?.currentLocation?.description?.trim() || shell.world.locationDescription?.trim() || "";
  const situation = scene?.currentSituation?.description?.trim() || shell.currentSituation?.description?.trim() || "";
  const parts = dedupeProse([location, situation]).slice(0, 2);
  const objects = (scene?.visibleObjects ?? []).slice(0, 3).map((object) => object.label.trim()).filter(Boolean);
  const people = (scene?.knownPeople ?? []).slice(0, 3).map(visiblePersonClause).filter(Boolean);
  const clauses: string[] = [];
  if (objects.length > 0) clauses.push(`В поле зрения: ${objects.map((label) => `«${label}»`).join(", ")}.`);
  if (people.length > 0) clauses.push(`Рядом: ${people.join("; ")}.`);
  const text = [parts.join(" "), ...clauses].filter((part) => part.length > 0).join(" ");
  return answer("visible_scene", text || "В твоих текущих наблюдениях нет ничего, что можно уверенно описать.", shell);
}

/**
 * Pronoun surfaces the builder must not guess at. They arrive resolved
 * (with an observerRef and a label surface) via validated proposals;
 * an unresolved pronoun is honestly unknown. Mirrors the parser-side
 * focus guard; kept local so the builder reads parser types only.
 */
const UNRESOLVED_FOCUS_SURFACES: ReadonlySet<string> = new Set([
  "он", "она", "оно", "они",
  "его", "ее", "их",
  "ему", "ей", "им", "ими",
  "нем", "ней",
  "него", "нее", "них", "ним", "ними", "нему",
  "это", "этот", "эта", "этом", "этим", "этой", "этого", "того",
  "такой", "такая", "такое", "такие",
  "туда", "сюда", "там", "здесь", "тут", "оттуда", "отсюда",
]);

function normalizeFocus(surface: string): string {
  return surface.toLowerCase().replace(/ё/gu, "е").trim();
}

/**
 * Derives a match key from an explicit-noun surface, or null when there is
 * nothing honest to match: pronouns, too-short or letterless surfaces.
 * One trailing declension vowel is stripped so "оградой" meets "ограда".
 */
function focusMatchKey(surface: string): string | null {
  const normalized = normalizeFocus(surface);
  if (UNRESOLVED_FOCUS_SURFACES.has(normalized)) return null;
  if (!/[а-яa-z]/iu.test(normalized)) return null;
  const stem = normalized.replace(/[аеиоуыэюяьй]$/, "");
  if (stem.length >= 3) return stem;
  return normalized.length >= 4 ? normalized : null;
}

/**
 * Observer-safe prose a focused current-scene question may quote. Only the
 * present location, the observed situation and present scene referents are
 * included. Journal answers and Knowledge entries are excluded: a question
 * about "this thing here" must not become a memory recap or reveal a distant
 * detail that was observed elsewhere.
 */
function currentSceneSearchTexts(
  shell: GameShellSnapshot,
  scene: MasterTurnSceneContext | null | undefined,
): readonly string[] {
  return dedupeProse([
    shell.world.locationDescription,
    shell.currentSituation?.description,
    scene?.currentLocation?.description,
    scene?.currentSituation?.description,
    ...(scene?.visibleObjects ?? []).flatMap((object) => [object.label, object.description]),
    ...(scene?.knownPeople ?? []).flatMap((person) => [
      person.label,
      ...person.knownAs,
      ...(person.portrait?.visibleAppearance ?? []),
      ...(person.portrait?.distinguishingFeatures ?? []),
    ]),
    ...(scene?.knownRoutes ?? []).flatMap((route) => [route.label]),
  ]).filter((value) => value.trim().length > 0);
}

/** Generic ways a player may refer to a present, still-unknown person. */
const GENERIC_PERSON_FOCUS_PREFIXES: readonly string[] = ["человек", "незнаком", "прохож", "кто"];

function isGenericPersonFocus(key: string): boolean {
  return GENERIC_PERSON_FOCUS_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function focusLabel(surface: string): string {
  const trimmed = surface.trim();
  return trimmed.length <= 120 ? trimmed : trimmed.slice(0, 120);
}

/**
 * Answers a focused scene question from observer-safe shell prose only.
 * Known (quoted) when shell texts mention the focus, honestly unknown
 * otherwise. Creates no Observation and moves no time; the builder stays
 * a pure read of the passed snapshot.
 */
function buildFocusedScene(request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell, scene } = context;
  const label = focusLabel(request.focus?.surface ?? "");
  const key = focusMatchKey(label);
  const presentPeople = (scene?.knownPeople ?? []).filter((candidate) => candidate.kind === "person");
  // A question about a present person is answered from the observer-safe
  // portrait: appearance and features are visible; the name, public role and
  // address forms only when the hero already knows the person. A generic
  // "this person" focus may describe the single unknown person by features.
  const knownPerson = key === null
    ? undefined
    : presentPeople.find((candidate) =>
      candidate.known !== false
      && [candidate.label, ...candidate.knownAs].some((name) => normalizeFocus(name).includes(key)));
  const unknownPeople = presentPeople.filter((candidate) => candidate.known === false);
  const genericPerson = key !== null && isGenericPersonFocus(key) && unknownPeople.length === 1
    ? unknownPeople[0]
    : undefined;
  const person = knownPerson ?? genericPerson;
  if (person) {
    const known = person.known !== false;
    const name = known ? `«${person.label}»` : "Незнакомый человек";
    const details = [
      ...(known && person.portrait?.publicRole ? [person.portrait.publicRole] : []),
      ...(person.portrait?.visibleAppearance ?? []),
      ...(person.portrait?.distinguishingFeatures ?? []),
    ].map((value) => value.trim()).filter(Boolean);
    const body = details.length > 0 ? details.join("; ") : "в твоих наблюдениях о нём пока нет подробностей";
    const acquaintance = known ? " Ты знаешь этого человека." : " Ты его не знаешь.";
    const address = known ? person.portrait?.addressForms ?? [] : [];
    const addressText = address.length > 0 ? ` К нему можно обратиться: ${address.map((form) => `«${form}»`).join(", ")}.` : "";
    return answer("visible_scene", `${name}: ${body}.${acquaintance}${addressText}`, shell);
  }
  // A present object answers from its own observed description, not from a
  // re-listing of the scene. This is current evidence, not Journal memory.
  const object = key === null
    ? undefined
    : (scene?.visibleObjects ?? []).find((candidate) =>
      [candidate.label, ...candidate.knownAs].some((name) => normalizeFocus(name).includes(key)));
  if (object) {
    const body = object.description?.trim();
    return answer("visible_scene", body ? `«${object.label}»: ${body}` : `Ты видишь «${object.label}».`, shell);
  }
  const matched = key === null ? [] : currentSceneSearchTexts(shell, scene)
    .filter((text) => normalizeFocus(text).includes(key))
    .slice(0, 2);
  if (matched.length > 0) {
    const known = `Про «${label}» в твоих наблюдениях есть: ${matched.join(" ")}`;
    const closer = request.relation === "behind" || request.relation === "beyond"
      ? " Что находится дальше — в твоих наблюдениях пока нет."
      : "";
    return answer("visible_scene", `${known}${closer}`, shell);
  }
  const unknown = (() => {
    switch (request.relation) {
      case "behind": return `Что за «${label}» — из твоих наблюдений пока не различить. Подойди ближе или осмотри окрестности действием.`;
      case "beyond": return `Что за «${label}» вдали — пока не различить.`;
      case "near": return `Что рядом с «${label}» — в твоих наблюдениях пока ничего различимого нет. Осмотрись действием.`;
      case "inside": return `Что внутри «${label}» — из текущих наблюдений не различить.`;
      default: return `Про «${label}» в твоих наблюдениях пока ничего нет.`;
    }
  })();
  return answer("visible_scene", unknown, shell);
}

function buildAuditoryScene(_request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell } = context;
  const signal = shell.lastTurn?.notable?.find((entry) => /звук|шум|гул|крик|шелест|треск/iu.test(entry.text));
  return answer("auditory_scene", signal?.text ?? "Отдельного звукового сигнала в твоих текущих наблюдениях нет. Прислушайся, если хочешь проверить это действием.", shell);
}

function buildCharacterIdentity(_request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell, background } = context;
  const parts = [`Ты — ${shell.character.displayName}.`];
  if (background?.title) parts.push(`Твоя предыстория: ${background.title}.`);
  if (shell.character.wound) parts.push(`С тобой осталось: ${shell.character.wound}`);
  if (shell.character.promise) parts.push(`Твоё обязательство: ${shell.character.promise}`);
  // Origin belongs to identity (T6 acceptance, series 1): an arrival-shaped
  // question is answered with the given reason, uniformly for every identity
  // phrasing — the reason comes from the background, never from a phrasing regex.
  const arrival = context.arrivalReason?.trim() ?? "";
  if (arrival.length > 0) parts.push(`Твой путь сюда: ${arrival}`);
  return answer("character_identity", parts.join(" "), shell);
}

function buildKnownPlaceKnowledge(request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell } = context;
  const known = shell.knowledge.entries.map((entry) => entry.text).filter(Boolean);
  const focus = request.focus?.surface?.trim() ?? "";
  if (focus.length > 0) {
    // "Что я знаю о X?": answer from entries mentioning the named
    // subject, never from an unrelated dump. An empty match is an
    // honest unknown — not a hijack into another question.
    const focusWords = normalizeFocus(focus).split(/[^a-zа-я0-9]+/iu).filter((word) => word.length >= 4);
    const matched = known.filter((line) => {
      const lineWords = normalizeFocus(line).split(/[^a-zа-я0-9]+/iu).filter((word) => word.length > 0);
      return focusWords.some((focusWord) => lineWords.some((lineWord) => lineWord === focusWord || sameRussianStem(lineWord, focusWord)));
    });
    if (matched.length > 0) return answer("known_place_knowledge", matched.slice(0, 5).join(" "), shell);
    return answer("known_place_knowledge", `В твоих записях о «${focus}» пока ничего нет. Продолжай наблюдать и расспрашивать.`, shell);
  }
  return answer("known_place_knowledge", known.length > 0 ? known.slice(0, 5).join(" ") : `Ты знаешь только то, что видишь у «${locationName(shell)}» прямо сейчас.`, shell);
}

function buildAvailableRoutes(_request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell } = context;
  const routes = visibleRoutes(shell).slice(0, 5);
  if (!routes.length) return answer("available_routes", "Известного маршрута отсюда пока нет. Сначала осмотрись или спроси о дороге у того, кто её знает.", shell);
  const text = routes.map((route) => {
    const status = route.status === "blocked" ? "перекрыт" : route.status === "difficult" ? "труден" : "доступен";
    return `«${route.label}» — ${status}${route.detail ? `: ${route.detail}` : ""}`;
  }).join(" ");
  return answer("available_routes", `Из твоих наблюдений доступны такие направления: ${text}`, shell);
}

function buildRecentEvents(_request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell } = context;
  const entries = [shell.lastTurn?.primary?.text, ...shell.recentActivity.slice(0, 3).map((item) => item.text)]
    .filter((value): value is string => Boolean(value && value.trim()));
  return answer("recent_events", entries.length > 0 ? entries.slice(0, 4).join(" ") : "В доступной тебе хронике пока нет недавних событий.", shell);
}

function buildInventory(_request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell, background } = context;
  const items = background?.accessibleItems.filter(Boolean) ?? [];
  return answer("inventory", items.length > 0 ? `При тебе: ${items.join(", ")}.` : "В доступном тебе снаряжении сейчас нет предметов, которые можно уверенно назвать.", shell);
}

function buildKnownContacts(_request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell } = context;
  const contacts = shell.character.relations.map((relation) => `${relation.targetLabel} (${relation.relationLabel.toLowerCase()})`);
  return answer("known_contacts", contacts.length > 0 ? `Тебе известны: ${contacts.join(", ")}.` : "В доступных воспоминаниях нет подтверждённого знакомого рядом.", shell);
}

function buildMapPosition(_request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell } = context;
  return answer("map_position", `Маркер на карте показывает последнюю подтверждённую тобой позицию — «${locationName(shell)}». Неизвестные участки остаются скрыты туманом, пока у тебя нет наблюдения о них.`, shell);
}

/** Ordinals for same-named distinct people (at most five names render). */
const PERSON_ORDINALS: readonly string[] = ["первый", "второй", "третий", "четвёртый", "пятый"];

function normalizePersonLabel(label: string): string {
  return label.trim().toLowerCase().replace(/ё/gu, "е").replace(/\s+/gu, " ");
}

/**
 * Answers "who is nearby" from observer-safe scene people only: labels the
 * player already knows, never hidden entities. Falls back to background
 * relations only when no scene was passed (never invents presence).
 * One character arriving through several read-side sources renders once:
 * exact observerRef duplicates collapse, then normalized labels. Distinct
 * entities sharing one name are never silently merged — each keeps a
 * player-safe ordinal distinguisher.
 */
/** One present person's line: the name (only if known) plus the visible portrait. */
function personLine(
  person: MasterTurnSceneContext["knownPeople"][number],
  relationByLabel: ReadonlyMap<string, string>,
  ordinal?: string,
): string {
  // Backward-compatible: a person without an explicit `known` flag is treated
  // as known (legacy scene fixtures); only `known === false` withholds the name.
  const known = person.known !== false;
  const name = known ? `«${person.label}»` : "Незнакомый человек";
  const titled = ordinal ? `${name} (${ordinal})` : name;
  const parts: string[] = [];
  // A public role is remembered knowledge; an unknown person is described by
  // observable features only.
  if (known && person.portrait?.publicRole) parts.push(person.portrait.publicRole);
  if (person.portrait?.visibleAppearance.length) parts.push(person.portrait.visibleAppearance.join(", "));
  if (person.portrait?.distinguishingFeatures.length) parts.push(person.portrait.distinguishingFeatures.join(", "));
  // Without a portrait, fall back to the relation the player already has.
  if (parts.length === 0 && known) {
    const relation = relationByLabel.get(normalizePersonLabel(person.label));
    if (relation) parts.push(relation.toLowerCase());
  }
  return parts.length > 0 ? `${titled} — ${parts.join("; ")}` : titled;
}

function buildWhoIsNearby(_request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell } = context;
  const people = (context.scene?.knownPeople ?? []).filter((person) => person.kind === "person" && person.label.trim().length > 0);
  if (people.length === 0) {
    return answer("who_is_nearby", "Рядом с тобой сейчас никого различимого нет. Осмотрись действием — может, кто-то покажется.", shell);
  }
  const seenRefs = new Set<string>();
  const groups = new Map<string, { person: MasterTurnSceneContext["knownPeople"][number]; people: MasterTurnSceneContext["knownPeople"][number][]; count: number }>();
  const order: string[] = [];
  for (const person of people) {
    if (seenRefs.has(person.observerRef)) continue;
    seenRefs.add(person.observerRef);
    // Distinct unknown people never merge under one neutral label.
    const key = person.known === false ? `unknown:${person.observerRef}` : normalizePersonLabel(person.label);
    const group = groups.get(key);
    if (group) {
      group.count += 1;
      group.people.push(person);
    } else {
      groups.set(key, { person, people: [person], count: 1 });
      order.push(key);
    }
  }
  const lines: string[] = [];
  const members: string[] = [];
  const observerRefs: string[] = [];
  const relationByLabel = new Map(shell.character.relations.map((relation) => [normalizePersonLabel(relation.targetLabel), relation.relationLabel.trim()]));
  for (const key of order) {
    const group = groups.get(key)!;
    if (group.count === 1) {
      if (lines.length < 5) {
        lines.push(personLine(group.person, relationByLabel));
        members.push(group.person.label);
        observerRefs.push(group.person.observerRef);
      }
    } else {
      for (let index = 0; index < group.count && lines.length < 5; index += 1) {
        const person = group.people[index]!;
        lines.push(personLine(person, relationByLabel, PERSON_ORDINALS[index]));
        members.push(person.label);
        observerRefs.push(person.observerRef);
      }
    }
    if (lines.length >= 5) break;
  }
  // The shown list is recorded as structured data (T5): an ordinal later
  // points at THIS stored order by identity, never at a re-derived scene order.
  return answer(
    "who_is_nearby",
    `Рядом с тобой: ${lines.join("; ")}. Осмотрись или обратись к кому-то действием, чтобы узнать больше.`,
    shell,
    members.length > 0 ? [{ listRef: "scene_people", members, observerRefs }] : undefined,
  );
}

/** Default water/river keywords when the question names no focus. */
const INDICATION_KEYWORDS: readonly string[] = [
  "вода", "река", "течение", "волна", "берег", "ручей",
];

function indicationKeywords(surface: string | undefined): readonly string[] {
  if (surface) {
    const words = normalizeFocus(surface).split(/[^a-zа-я0-9]+/iu).filter((word) => word.length >= 3);
    if (words.length > 0) return words;
  }
  return INDICATION_KEYWORDS;
}

function mentionsIndication(text: string, keywords: readonly string[]): boolean {
  const words = normalizeFocus(text).split(/[^a-zа-я0-9]+/iu).filter((word) => word.length > 0);
  return keywords.some((keyword) => words.some((word) => word === keyword || sameRussianStem(word, keyword)));
}

/**
 * Answers what the environment signals (plan_9 §1 "что подсказывает вода?").
 * Route conditions first — a difficult crossing IS the water speaking —
 * then location-description and recent notable sentences mentioning the
 * focus (default: water words). Shell prose only, never hidden hydrology
 * numbers; creates no Observation and moves no time.
 */
function buildEnvironmentalIndication(request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell } = context;
  const keywords = indicationKeywords(request.focus?.surface);
  const lines: string[] = [];
  for (const route of visibleRoutes(shell)) {
    if (route.status !== "difficult" && route.status !== "blocked") continue;
    const state = route.status === "blocked" ? "перекрыт" : "труден";
    lines.push(`«${route.label}» — ${state}${route.detail ? `: ${route.detail}` : ""}.`);
  }
  for (const sentence of (shell.world.locationDescription ?? "").split(/(?<=[.?!])\s+/u)) {
    const trimmed = sentence.trim();
    if (trimmed.length > 0 && mentionsIndication(trimmed, keywords)) lines.push(trimmed);
  }
  for (const entry of shell.lastTurn?.notable.slice(0, 2).map((item) => item.text) ?? []) {
    const trimmed = entry.trim();
    if (trimmed.length > 0 && mentionsIndication(trimmed, keywords)) lines.push(trimmed);
  }
  const unique = [...new Set(lines)].slice(0, 4);
  if (unique.length === 0) {
    return request.focus
      ? answer("environmental_indication", `Про «${focusLabel(request.focus.surface)}» округа сейчас ничего особенного не говорит. Прислушайся или осмотрись действием — и спроси снова.`, shell)
      : answer("environmental_indication", "Вода и округа сейчас ничего особенного не подсказывают. Прислушайся или осмотрись действием — и спроси снова.", shell);
  }
  return answer("environmental_indication", `Что подсказывает округа: ${unique.join(" ")}`, shell);
}

/**
 * A reaction question ("как он на меня смотрит?") is answered only from an
 * authored, observable reaction fact. None is authored yet, so the honest
 * answer is that the reaction cannot be read — never invented goodwill or
 * suspicion (contact-identity T5).
 */
function buildObservedReaction(_request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  const { shell } = context;
  return answer(
    "observed_reaction",
    "Ты не можешь понять по его лицу, что он о тебе думает: явной реакции в твоих наблюдениях нет.",
    shell,
  );
}

export const INQUIRY_QUERY_HANDLERS: Readonly<Record<InquiryQueryId, InquiryQueryHandler>> = Object.freeze({
  current_location: buildCurrentLocation,
  visible_scene: buildVisibleScene,
  auditory_scene: buildAuditoryScene,
  character_identity: buildCharacterIdentity,
  known_place_knowledge: buildKnownPlaceKnowledge,
  available_routes: buildAvailableRoutes,
  recent_events: buildRecentEvents,
  inventory: buildInventory,
  known_contacts: buildKnownContacts,
  map_position: buildMapPosition,
  who_is_nearby: buildWhoIsNearby,
  observed_reaction: buildObservedReaction,
  environmental_indication: buildEnvironmentalIndication,
});

/** Resolves a registered query against the already-built observer read model. */
export function buildInquiryAnswer(request: InquiryRequest, context: InquiryReadContext): InquiryAnswerDTO {
  return INQUIRY_QUERY_HANDLERS[request.queryId](request, context);
}

export type { BackgroundNarrativeContext };
