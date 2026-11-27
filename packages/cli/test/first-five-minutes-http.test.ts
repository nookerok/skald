/**
 * First-five-minutes acceptance at the HTTP handler boundary.
 *
 * One authored opening line in the dialogue, a current-scene-only
 * "what do I see?" answer, no automatic biography/continuation hint, and one
 * reachable local contact on each of the two authored starts. All opening
 * reads are pure: no Event, no world time and no player transcript.
 */

import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { buildBootstrapEvents } from "@skald/world";
import { createMultiWorldStore } from "../src/persistence/sqlite-store.js";
import { WorldRuntimeManager } from "../src/runtime/world-runtime-manager.js";
import {
  handleWorldCommand,
  handleWorldJournal,
  handleWorldMap,
  handleWorldState,
} from "../src/http/world-handlers.js";
import type { WorldRuntime } from "../src/runtime/world-runtime-manager.js";

function deadRouter() {
  return { apiKey: "", chat: () => { throw new Error("model down"); } } as any;
}

async function freshRuntime(
  tag: string,
  worldId: string,
  entrypointId: string,
  backgroundId: string,
): Promise<{ store: ReturnType<typeof createMultiWorldStore>; runtime: WorldRuntime }> {
  const store = createMultiWorldStore(join(mkdtempSync(join(tmpdir(), `skald-first-five-${tag}-`)), "events.sqlite"));
  store.createWorld({
    worldId,
    idempotencyKey: `create-${worldId}`,
    requestHash: `hash-${worldId}`,
    saveLabel: "First five minutes",
    characterName: "Ирден",
    characterPresetId: backgroundId,
    backgroundId,
    worldTemplateId: "living_region",
    entrypointId,
    characterWound: "none",
    characterPromise: "observe",
    characterPrinciple: "care",
    characterProfileVersion: 1,
    bootstrapEvents: buildBootstrapEvents({ templateId: "living_region", entrypointId, backgroundId }),
  });
  const runtime = await new WorldRuntimeManager(store, deadRouter()).get(worldId);
  return { store, runtime };
}

function parse(response: { statusCode: number; body: string }): any {
  if (response.statusCode !== 200) throw new Error(`expected 200 got ${response.statusCode}: ${response.body}`);
  return JSON.parse(response.body);
}

function journal(runtime: WorldRuntime, query = ""): any {
  return parse(handleWorldJournal(runtime, new URL(`http://localhost/journal${query}`)));
}

async function command(runtime: WorldRuntime, input: string, key: string): Promise<any> {
  return parse(await handleWorldCommand(runtime, { input, idempotencyKey: key }));
}

describe("first five minutes — opening", () => {
  it("opens the southern borough once and rebuilds the same line on reload", async () => {
    const { store, runtime } = await freshRuntime("south", "ff-south", "southern_borough_arrival", "keeper");
    try {
      const eventsBefore = runtime.bus.query().length;
      const timeBefore = runtime.projection.getSnapshot().time;
      const first = journal(runtime);
      expect(first.opening).toMatchObject({ schemaVersion: 1 });
      expect(first.opening.text).toContain("речными телегами");
      expect(first.opening.text).toContain("пахнет зерном");
      expect(first.opening.text).toContain("Староста южного посада уже здесь");
      expect(first.opening.text).toContain("старых сваях");
      expect(first.opening.openingKey).toMatch(/^[a-f0-9]{64}$/);

      const second = journal(runtime);
      expect(second.opening).toEqual(first.opening);
      expect(runtime.bus.query().length).toBe(eventsBefore);
      expect(runtime.projection.getSnapshot().time).toBe(timeBefore);
      expect(store.listConversationTurns(runtime.worldId)).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("uses the same composition at the waystation without a location branch", async () => {
    const { store, runtime } = await freshRuntime("way", "ff-way", "river_waystation_arrival", "wanderer");
    try {
      const opening = journal(runtime).opening;
      expect(opening.text).toContain("мокром настиле");
      expect(opening.text).toContain("Перевозчик у переправы уже здесь");
      expect(opening.text).toContain("перемены в воде");
      expect(opening.text).not.toContain("по следу неверно установленного");
    } finally {
      store.close();
    }
  });

  it("keeps the opening at its place: absent from a later page, present on the full page", async () => {
    const { store, runtime } = await freshRuntime("page", "ff-page", "southern_borough_arrival", "keeper");
    try {
      await command(runtime, "осмотреться", "ff-page-1");
      await command(runtime, "Подойти к старосте", "ff-page-2");
      const latestPage = journal(runtime, "?limit=1");
      expect(latestPage.hasMore).toBe(true);
      expect(latestPage.opening).toBeUndefined();
      const fullPage = journal(runtime, "?limit=50");
      expect(fullPage.hasMore).toBe(false);
      expect(fullPage.opening?.text).toContain("Староста южного посада уже здесь");
    } finally {
      store.close();
    }
  });
});

describe("first five minutes — observation and rhythm", () => {
  it("answers what I see from the current scene only, at zero time and zero Events", async () => {
    const { store, runtime } = await freshRuntime("see", "ff-see", "southern_borough_arrival", "keeper");
    try {
      const identity = await command(runtime, "Кто я?", "ff-see-identity");
      expect(identity.inquiry?.queryId).toBe("character_identity");
      const eventsBefore = runtime.bus.query().length;
      const timeBefore = runtime.projection.getSnapshot().time;

      const visible = await command(runtime, "Что я вижу?", "ff-see-visible");
      expect(visible.inquiry?.queryId).toBe("visible_scene");
      expect(visible.inquiry?.answer).toContain("Посад за стенами");
      expect(visible.inquiry?.answer).toContain("Староста южного посада");
      expect(visible.inquiry?.answer).not.toContain("Твоя предыстория");
      expect(visible.inquiry?.answer).not.toContain("Перед пожаром из архива");
      expect(runtime.bus.query().length).toBe(eventsBefore);
      expect(runtime.projection.getSnapshot().time).toBe(timeBefore);
    } finally {
      store.close();
    }
  });

  it("does not append the old automatic continuation hint to an action answer", async () => {
    const { store, runtime } = await freshRuntime("hint", "ff-hint", "river_waystation_arrival", "wanderer");
    try {
      const response = await command(runtime, "осмотреться", "ff-hint-1");
      const answer = response.masterTurn?.deterministicText ?? response.conversationTurn?.responseText ?? "";
      expect(answer.length).toBeGreaterThan(0);
      expect(answer).not.toMatch(/Можно расспросить|проверить путь|Можно проверить/i);
    } finally {
      store.close();
    }
  });

  it("makes the opening hook reachable on both starts", async () => {
    const south = await freshRuntime("reach-south", "ff-reach-south", "southern_borough_arrival", "keeper");
    try {
      const before = south.runtime.projection.getSnapshot().time;
      const response = await command(south.runtime, "Подойти к старосте", "ff-reach-south-1");
      expect(response.shellDelta?.sceneEngagement).toEqual({ state: "near", label: "Староста южного посада" });
      expect(south.runtime.projection.getSnapshot().time).toBe(before + 1);
      const eventsAfter = south.runtime.bus.query().length;
      const replay = await command(south.runtime, "Подойти к старосте", "ff-reach-south-1");
      expect(replay.replayed).toBe(true);
      expect(south.runtime.bus.query().length).toBe(eventsAfter);
      expect(south.runtime.projection.getSnapshot().time).toBe(before + 1);
    } finally {
      south.store.close();
    }

    const way = await freshRuntime("reach-way", "ff-reach-way", "river_waystation_arrival", "wanderer");
    try {
      const before = way.runtime.projection.getSnapshot().time;
      const response = await command(way.runtime, "Подойти к перевозчику", "ff-reach-way-1");
      expect(response.shellDelta?.sceneEngagement).toEqual({ state: "near", label: "Перевозчик у переправы" });
      expect(way.runtime.projection.getSnapshot().time).toBe(before + 1);
    } finally {
      way.store.close();
    }
  });

  it("keeps Knowledge and the observer map available", async () => {
    const { store, runtime } = await freshRuntime("knowledge", "ff-knowledge", "southern_borough_arrival", "keeper");
    try {
      const state = parse(handleWorldState(runtime));
      const knowledgeText = JSON.stringify(state.knowledge);
      expect(knowledgeText).toContain("копирования старой надписи");
      const map = parse(handleWorldMap(runtime));
      expect(map.ok).toBe(true);
      expect(map.map).toBeDefined();
    } finally {
      store.close();
    }
  });
});
