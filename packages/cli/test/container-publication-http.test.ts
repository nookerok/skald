import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { DomainEvent } from "@skald/event-bus";
import type { ModelRouter } from "@skald/world";
import { handleWorldCommand } from "../src/http/world-handlers.js";
import { createMultiWorldStore } from "../src/persistence/sqlite-store.js";
import { WorldRuntimeManager } from "../src/runtime/world-runtime-manager.js";

const worldId = "container-publication";

function setupEvent(type: string, id: string, payload: DomainEvent["payload"]): DomainEvent {
  return { type, eventId: id, payload, schemaVersion: 1, timestamp: 0, correlationId: "bootstrap", causationId: null };
}

function createFixture(store: ReturnType<typeof createMultiWorldStore>, label: string, alias: string, location: string, fixtureKey: string, locked = false): string {
  const locationId = "fixture-room-" + fixtureKey;
  const containerId = "private-storage-" + fixtureKey;
  store.createWorld({
    worldId, idempotencyKey: "create", requestHash: "create", saveLabel: location, characterName: "Tester",
    characterPresetId: "wanderer", worldTemplateId: "old_tower", characterWound: "none",
    characterPromise: "observe", characterPrinciple: "care", characterProfileVersion: 1,
    bootstrapEvents: [
      setupEvent("PlayerSpawned", "spawn", { x: 0, y: 0 }),
      setupEvent("LocationDefined", "defined-room", { id: locationId, name: location, description: location, objectIds: [containerId], connections: {} }),
      setupEvent("PlayerLocationChanged", "initial-location", { locationId, locationName: location }),
      setupEvent("WorldObjectPlaced", "placed-container", {
        id: containerId, name: label, aliases: [alias], description: label, material: "wood",
        locationId, integrity: 100, temperature: 20, state: { open: false, locked, containerCapacityMass: 20 },
      }),
    ],
  });
  return containerId;
}

function parse(response: { statusCode: number; body: string }) {
  expect(response.statusCode, response.body).toBe(200);
  return JSON.parse(response.body);
}

describe("container outcomes use the shared publication path", () => {
  it.each([
    ["Дорожный ларец", "ларец", "Мастерская", "workshop"],
    ["Смотровой ящик", "ящик", "Смотровая комната", "observatory"],
  ])("publishes opening and closing %s, independent of name and location, and replays after restart", async (label, alias, location, fixtureKey) => {
    vi.stubEnv("GM_DIRECTOR_LIVE", "0");
    vi.stubEnv("GM_DIRECTOR_SHADOW", "0");
    const dbPath = join(mkdtempSync(join(tmpdir(), "skald-container-outcome-")), "events.sqlite");
    let store = createMultiWorldStore(dbPath);
    try {
      const containerId = createFixture(store, label, alias, location, fixtureKey);
      let runtime = await new WorldRuntimeManager(store, null).get(worldId);
      const request = { input: "открыть " + alias, idempotencyKey: "open" };
      const opened = parse(await handleWorldCommand(runtime, request));
      const opening = "Ты открываешь «" + label + "».";
      expect(opened.presentation).toMatchObject({ primary: { text: opening } });
      expect(opened.masterTurn.deterministicText).toContain(opening);
      expect(opened.conversationTurn.responseText).toContain(opening);
      expect(JSON.stringify(opened)).not.toMatch(/private-storage|fixture-room|sourceEventIds|containerId/u);
      const committed = store.loadEvents(worldId);
      expect(committed.filter((event) => event.type === "ContainerOpened")).toEqual([
        expect.objectContaining({ payload: expect.objectContaining({ containerId, subjectId: "player" }) }),
      ]);
      expect(runtime.projection.getSnapshot().objects.get(containerId)?.state.open).toBe(true);

      store.close();
      store = createMultiWorldStore(dbPath);
      runtime = await new WorldRuntimeManager(store, null).get(worldId);
      expect(runtime.projection.getSnapshot().objects.get(containerId)?.state.open).toBe(true);
      const replay = parse(await handleWorldCommand(runtime, request));
      expect(replay.replayed).toBe(true);
      expect(replay.masterTurn).toEqual(opened.masterTurn);
      expect(store.loadEvents(worldId)).toEqual(committed);
      expect(store.listConversationTurns(worldId)).toHaveLength(1);

      const alreadyOpen = parse(await handleWorldCommand(runtime, { ...request, idempotencyKey: "already-open" }));
      expect(JSON.stringify(alreadyOpen)).not.toContain(opening);
      expect(store.loadEvents(worldId).filter((event) => event.type === "ContainerOpened")).toHaveLength(1);

      const closed = parse(await handleWorldCommand(runtime, { input: "закрыть " + alias, idempotencyKey: "close" }));
      const closing = "Ты закрываешь «" + label + "».";
      expect(closed.presentation).toMatchObject({ primary: { text: closing } });
      expect(closed.masterTurn.deterministicText).toContain(closing);
      expect(runtime.projection.getSnapshot().objects.get(containerId)?.state.open).toBe(false);
      expect(store.loadEvents(worldId).filter((event) => event.type === "ContainerClosed")).toHaveLength(1);
    } finally {
      store.close();
      vi.unstubAllEnvs();
    }
  });

  it("publishes a locked attempt as a refusal without an opening", async () => {
    vi.stubEnv("GM_DIRECTOR_LIVE", "0");
    vi.stubEnv("GM_DIRECTOR_SHADOW", "0");
    const store = createMultiWorldStore(":memory:");
    try {
      const containerId = createFixture(store, "Дорожный ларец", "ларец", "Мастерская", "locked", true);
      const runtime = await new WorldRuntimeManager(store, null).get(worldId);
      const refused = parse(await handleWorldCommand(runtime, { input: "открыть ларец", idempotencyKey: "refusal-key" }));
      expect(refused.presentation.primary.text).toBe("Контейнер заперт.");
      expect(refused.masterTurn).toMatchObject({ kind: "action_rejection", deterministicText: expect.stringContaining("заперт") });
      expect(JSON.stringify(refused)).not.toMatch(/private-storage|fixture-room|sourceEventIds|containerId|\blocked\b/u);
      expect(runtime.projection.getSnapshot().objects.get(containerId)?.state.open).toBe(false);
      expect(store.loadEvents(worldId).some((event) => event.type === "ContainerOpened")).toBe(false);
    } finally {
      store.close();
      vi.unstubAllEnvs();
    }
  });

  it("keeps a non-travel mixed outcome and its question together in the saved envelope", async () => {
    vi.stubEnv("GM_DIRECTOR_LIVE", "0");
    vi.stubEnv("GM_DIRECTOR_SHADOW", "0");
    const store = createMultiWorldStore(":memory:");
    const chat = vi.fn((_category: string) => { throw new Error("provider unavailable"); });
    try {
      const containerId = createFixture(store, "Смотровой ящик", "ящик", "Смотровая комната", "mixed");
      const runtime = await new WorldRuntimeManager(store, { apiKey: "test", chat } as unknown as ModelRouter).get(worldId);
      const request = { input: "открыть ящик, что я вижу?", idempotencyKey: "open-and-observe" };
      const response = parse(await handleWorldCommand(runtime, request));
      const opening = "Ты открываешь «Смотровой ящик».";
      expect(response.presentation.primary.text).toBe(opening);
      expect(response.masterTurn).toMatchObject({ kind: "mixed_outcome", narration: { status: "not_requested" } });
      expect(response.inquiryAnswers[0].answer).toContain("Смотровая комната");
      expect(response.masterTurn.deterministicText).toContain(opening);
      expect(response.masterTurn.deterministicText).toContain(response.inquiryAnswers[0].answer);
      expect(response.conversationTurn.responseText).toBe(response.masterTurn.deterministicText);
      expect(runtime.projection.getSnapshot().objects.get(containerId)?.state.open).toBe(true);
      const events = store.loadEvents(worldId);
      const calls = chat.mock.calls.length;
      expect(chat.mock.calls.every(([category]) => category === "interpret")).toBe(true);
      expect(events.filter((event) => event.type === "ContainerOpened")).toHaveLength(1);
      const replay = parse(await handleWorldCommand(runtime, request));
      expect(replay).toMatchObject({ replayed: true, masterTurn: response.masterTurn });
      expect(store.loadEvents(worldId)).toEqual(events);
      expect(store.listConversationTurns(worldId)).toHaveLength(1);
      expect(chat).toHaveBeenCalledTimes(calls);
    } finally {
      store.close();
      vi.unstubAllEnvs();
    }
  });
});
