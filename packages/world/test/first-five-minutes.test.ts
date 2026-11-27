import { describe, expect, it } from "vitest";
import type { DomainEvent } from "@skald/event-bus";
import { buildGameShellSnapshot } from "../src/game-shell/builder.js";
import { buildInquiryAnswer } from "../src/inquiry/index.js";
import { buildMasterTurnSceneContext } from "../src/master-turn/observer-context.js";
import { rebuildProjection } from "../src/projection.js";
import { buildBootstrapEvents } from "../src/setup/bootstrap-builder.js";
import { getCharacterBackground } from "../src/setup/character-presets.js";
import { getRegionEntrypoint } from "../src/setup/entrypoints.js";
import { buildAuthoredFirstEntry } from "../src/setup/prologue.js";
import { buildFirstEntryOpening, MAX_OPENING_TEXT } from "../src/presence/opening.js";

function event(type: string, eventId: string, timestamp: number, payload: Record<string, unknown>): DomainEvent {
  return { eventId, type, schemaVersion: 1, payload, timestamp, correlationId: eventId, causationId: null };
}

function shellAtCurrentPlace() {
  const events = [
    event("LocationDefined", "location", 0, {
      id: "southern_borough",
      name: "Южный посад",
      description: "Посад за стенами при изгибе реки.",
      objectIds: [],
      connections: {},
    }),
    event("PlayerLocationChanged", "position", 0, { locationId: "southern_borough" }),
  ];
  const world = rebuildProjection(events).getSnapshot();
  const shell = buildGameShellSnapshot(
    events,
    world,
    { display_name: "Ирден", wound: "Память архива", promise: "Сохранить запись", principle: "Не искажать свидетельства" },
    "first-five-minutes-world",
  );
  return { events, shell };
}

function openingFor(entrypointId: string, backgroundId: string, characterName = "Ирден") {
  const background = getCharacterBackground(backgroundId);
  const entrypoint = getRegionEntrypoint(entrypointId);
  if (!background || !entrypoint) throw new Error("missing authored start fixture");
  return buildFirstEntryOpening(buildAuthoredFirstEntry({ characterName, background, entrypoint }));
}

describe("first five minutes — authored opening", () => {
  it("opens the southern borough with place, sensory detail and one reachable person", () => {
    const opening = openingFor("southern_borough_arrival", "keeper");
    expect(opening.schemaVersion).toBe(1);
    expect(Object.isFrozen(opening)).toBe(true);
    expect(opening.text).toContain("речными телегами");
    expect(opening.text).toContain("пахнет зерном");
    expect(opening.text).toContain("Староста южного посада уже здесь");
    expect(opening.text).toContain("старых сваях");
    expect(opening.text.length).toBeLessThanOrEqual(MAX_OPENING_TEXT);
  });

  it("opens the waystation with the same data-driven shape", () => {
    const opening = openingFor("river_waystation_arrival", "wanderer");
    expect(opening.text).toContain("мокром настиле");
    expect(opening.text).toContain("Перевозчик у переправы уже здесь");
    expect(opening.text).toContain("перемены в воде");
  });

  it("does not turn the opening into biography or the presentation-only problem", () => {
    const background = getCharacterBackground("keeper")!;
    const opening = openingFor("southern_borough_arrival", "keeper");
    expect(opening.text).not.toContain(background.reasonInRegion);
    expect(opening.text).not.toContain(background.openingHook);
    expect(opening.text).not.toContain(background.obligation);
    // The southern opening problem is presentation_only in Canon.
    expect(opening.text).not.toMatch(/наводнен|затоплен|уровень реки меняется/i);
  });

  it("is identical for different backgrounds at the same start: one scene, not an anket", () => {
    expect(openingFor("southern_borough_arrival", "keeper").text)
      .toBe(openingFor("southern_borough_arrival", "wanderer").text);
    expect(openingFor("river_waystation_arrival", "keeper").text)
      .toBe(openingFor("river_waystation_arrival", "echo").text);
  });
});

describe("first five minutes — what I see", () => {
  it("uses only the current scene, never knowledge topics, the previous answer or last-turn memory", () => {
    const { shell } = shellAtCurrentPlace();
    const patched = {
      ...shell,
      knowledge: {
        ...shell.knowledge,
        entries: [{ category: "seen" as const, text: "Ты заметил связь между сваей и знаком.", origin: "Ты заметил это сам.", status: "current" as const, worldTime: 0 }],
      },
      lastTurn: {
        primary: { text: "Ты заметил связь между сваей и знаком.", discoveryMark: null, sourceEventIds: [], kind: "action_outcome", importance: "primary" as const, timestamp: 0 },
        notable: [{ text: "Далёкая кладка видна на уступе.", discoveryMark: null, sourceEventIds: [], kind: "action_outcome", importance: "notable" as const, timestamp: 0 }],
        background: [],
        worldTime: 0,
        causalChain: [],
        discoverySignals: [],
        turnId: "turn:0",
      },
    };
    const scene = {
      currentLocation: { name: "Южный посад", description: "Посад за стенами при изгибе реки." },
      currentSituation: null,
      visibleObjects: [{ observerRef: "object_1", kind: "object" as const, label: "Следы воды на сваях", knownAs: ["Следы воды на сваях"] }],
      knownPeople: [],
      knownRoutes: [],
      knownTopics: [{ observerRef: "topic_1", category: "inferred" as const, text: "Ты заметил связь между сваей и знаком.", status: "current" as const }],
      accessibleItems: [],
      availableActions: [],
      schemaVersion: 1 as const,
      revision: { worldTime: 0, eventNumber: 2 },
    };
    const result = buildInquiryAnswer(
      { type: "InquiryRequest", queryId: "visible_scene", rawText: "что я вижу?", confidence: 1, source: "deterministic" },
      { shell: patched as never, background: null, scene: scene as never },
    );
    expect(result.answer).toContain("Посад за стенами");
    expect(result.answer).toContain("Следы воды на сваях");
    expect(result.answer).not.toContain("Ты заметил связь");
    expect(result.answer).not.toContain("Далёкая кладка");
  });

  it("describes an unknown present person by observable features only", () => {
    const { shell } = shellAtCurrentPlace();
    const scene = {
      currentLocation: { name: "Южный посад", description: "Посад за стенами при изгибе реки." },
      currentSituation: null,
      visibleObjects: [],
      knownPeople: [{
        observerRef: "person_1",
        kind: "person" as const,
        label: "Незнакомый человек",
        knownAs: [],
        known: false,
        portrait: {
          visibleAppearance: ["в рваном плаще"],
          distinguishingFeatures: ["хромота"],
          publicRole: "просит подаяние",
          addressForms: ["бродяга"],
        },
      }],
      knownRoutes: [],
      knownTopics: [],
      accessibleItems: [],
      availableActions: [],
      schemaVersion: 1 as const,
      revision: { worldTime: 0, eventNumber: 2 },
    };
    const visible = buildInquiryAnswer(
      { type: "InquiryRequest", queryId: "visible_scene", rawText: "что я вижу?", confidence: 1, source: "deterministic" },
      { shell, background: null, scene: scene as never },
    );
    expect(visible.answer).toContain("рваном плаще");
    expect(visible.answer).toContain("хромота");
    expect(visible.answer).not.toContain("просит подаяние");
    expect(visible.answer).not.toContain("бродяга");

    const focused = buildInquiryAnswer(
      {
        type: "InquiryRequest",
        queryId: "visible_scene",
        rawText: "кто этот человек?",
        confidence: 1,
        source: "deterministic",
        focus: { surface: "человек" },
      },
      { shell, background: null, scene: scene as never },
    );
    expect(focused.answer).toContain("рваном плаще");
    expect(focused.answer).toContain("хромота");
    expect(focused.answer).not.toContain("просит подаяние");
    expect(focused.answer).not.toContain("бродяга");
  });

  it("answers a focused present object from its observed description", () => {
    const { shell } = shellAtCurrentPlace();
    const scene = {
      currentLocation: { name: "Южный посад", description: "Посад за стенами при изгибе реки." },
      currentSituation: null,
      visibleObjects: [{
        observerRef: "object_1",
        kind: "object" as const,
        label: "Следы воды на сваях",
        knownAs: ["следы воды", "сваи"],
        description: "На старых сваях видны тёмные отметки прежних подъёмов воды.",
      }],
      knownPeople: [],
      knownRoutes: [],
      knownTopics: [],
      accessibleItems: [],
      availableActions: [],
      schemaVersion: 1 as const,
      revision: { worldTime: 0, eventNumber: 2 },
    };
    const result = buildInquiryAnswer(
      {
        type: "InquiryRequest",
        queryId: "visible_scene",
        rawText: "что я вижу на сваях?",
        confidence: 1,
        source: "deterministic",
        focus: { surface: "сваях" },
      },
      { shell, background: null, scene: scene as never },
    );
    expect(result.answer).toContain("тёмные отметки прежних подъёмов воды");
  });
});

describe("first five minutes — scene locality", () => {
  it("does not carry an object observed at another location into the current scene", () => {
    const events = [
      ...buildBootstrapEvents("living_region"),
      event("ObjectObserved", "observe-marks", 1, { objectId: "water_trace_marks" }),
      event("ObjectObserved", "observe-masonry", 1, { objectId: "old_ruins_masonry" }),
    ];
    const world = rebuildProjection(events).getSnapshot();
    const scene = buildMasterTurnSceneContext(events, world).context;
    const labels = scene.visibleObjects.map((object) => object.label);
    expect(labels).toContain("Следы воды на настиле");
    expect(labels).not.toContain("Каменная кладка");
    const marks = scene.visibleObjects.find((object) => object.label === "Следы воды на настиле");
    expect(marks?.description).toContain("тёмные следы воды");
  });
});
