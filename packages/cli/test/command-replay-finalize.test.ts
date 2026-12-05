/**
 * Replay finalize contract: the world commit and the conversation turn are
 * durable, but the response envelope write can still fail between them.
 * The failure must be diagnosed structurally (never swallowed), the
 * request must fail 500 without pinning, and the identical retry must
 * recover to 200 + replayed instead of 409 — with a frozen log, frozen
 * time, a single transcript turn and no repeated narration scheduling.
 */

import { describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildBootstrapEvents } from "@skald/world";
import type { DomainEvent } from "@skald/event-bus";
import { createMultiWorldStore } from "../src/persistence/sqlite-store.js";
import { conversationRequestHash } from "../src/conversation/builder.js";
import { WorldRuntimeManager } from "../src/runtime/world-runtime-manager.js";
import { handleWorldCommand, handleWorldCommandReceipt, handleWorldWait } from "../src/http/world-handlers.js";
import type { WorldRuntime } from "../src/runtime/world-runtime-manager.js";

function campEvent(type: string, eventId: string, payload: unknown): DomainEvent {
  return { eventId, type, schemaVersion: 1, payload, timestamp: 0, correlationId: "bootstrap", causationId: null };
}

describe("replay finalize contract", () => {
  it("fails 500 with a structured diagnostic, then recovers the retry to 200 + replayed", async () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), "skald-replay-finalize-")), "events.sqlite");
    const store = createMultiWorldStore(dbPath);
    try {
      const worldId = "replay-finalize";
      store.createWorld({
        worldId,
        idempotencyKey: `create-${worldId}`,
        requestHash: `hash-${worldId}`,
        saveLabel: "Replay finalize",
        characterName: "Tester",
        characterPresetId: "wanderer",
        worldTemplateId: "old_tower",
        characterWound: "none",
        characterPromise: "observe",
        characterPrinciple: "care",
        characterProfileVersion: 1,
        bootstrapEvents: [...buildBootstrapEvents("old_tower"), campEvent("PlayerSpawned", "boot-player-2", { x: 1, y: 1 })],
      });
      const diagnostics: unknown[] = [];
      const manager = new WorldRuntimeManager(store, null, ((event: unknown) => {
        diagnostics.push(event);
      }) as never);
      const runtime: WorldRuntime = await manager.get(worldId);

      const save = vi.spyOn(store, "saveCommandReplay").mockImplementationOnce(() => {
        throw new Error("disk fault between commit and envelope");
      });
      const first = await handleWorldCommand(runtime, { input: "Осмотреться.", idempotencyKey: "rk-fault" });
      expect(save).toHaveBeenCalledTimes(1);
      expect(first.statusCode).toBe(500);
      expect(JSON.parse(first.body)).toMatchObject({ ok: false, error: { code: "internal_error" } });

      const finalizeDiag = diagnostics.filter((event) => {
        const record = event as Record<string, unknown>;
        return record.category === "persistence_error" && typeof record.detail === "string"
          && (record.detail as string).includes("command_replay_save_failed");
      });
      expect(finalizeDiag).toHaveLength(1);
      const detail = (finalizeDiag[0] as Record<string, unknown>).detail as string;
      expect(detail).not.toContain("Осмотреться");
      expect(detail).not.toContain("rk-fault");
      expect((finalizeDiag[0] as Record<string, unknown>).worldId).toBe(worldId);

      // The world committed exactly once; the envelope row is absent.
      expect(store.getCommandReplay(worldId, "rk-fault")).toBeNull();
      expect(store.listConversationTurns(worldId)).toHaveLength(1);
      const eventsAfterFirst = runtime.bus.query().length;
      const timeAfterFirst = runtime.projection.getSnapshot().time;

      const retry = await handleWorldCommand(runtime, { input: "Осмотреться.", idempotencyKey: "rk-fault" });
      expect(retry.statusCode).toBe(200);
      const retryBody = JSON.parse(retry.body);
      expect(retryBody.replayed).toBe(true);
      expect(retryBody.recovered).toBe(true);
      expect(retryBody.conversationTurn).toMatchObject({ playerText: "Осмотреться.", inputClass: "action" });
      expect(typeof retryBody.masterTurn?.turnKey).toBe("string");

      // Frozen world, single transcript turn, no narration rescheduling.
      expect(runtime.bus.query().length).toBe(eventsAfterFirst);
      expect(runtime.projection.getSnapshot().time).toBe(timeAfterFirst);
      expect(store.listConversationTurns(worldId)).toHaveLength(1);
      expect(runtime.narration.pendingCount()).toBe(0);

      // The recovery pins: the next identical retry serves identical bytes.
      const again = await handleWorldCommand(runtime, { input: "Осмотреться.", idempotencyKey: "rk-fault" });
      expect(again.statusCode).toBe(200);
      expect(again.body).toBe(retry.body);

      // A reused key with a different payload still conflicts.
      const conflict = await handleWorldCommand(runtime, { input: "Другой текст.", idempotencyKey: "rk-fault" });
      expect(conflict.statusCode).toBe(409);
      expect(store.listConversationTurns(worldId)).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("recovers committed advance and wait without a dialogue replica", async () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), "skald-replay-ticks-")), "events.sqlite");
    const store = createMultiWorldStore(dbPath);
    try {
      const worldId = "replay-ticks";
      store.createWorld({
        worldId,
        idempotencyKey: `create-${worldId}`,
        requestHash: `hash-${worldId}`,
        saveLabel: "Replay ticks",
        characterName: "Tester",
        characterPresetId: "wanderer",
        worldTemplateId: "old_tower",
        characterWound: "none",
        characterPromise: "observe",
        characterPrinciple: "care",
        characterProfileVersion: 1,
        bootstrapEvents: [...buildBootstrapEvents("old_tower"), campEvent("PlayerSpawned", "boot-player-2", { x: 1, y: 1 })],
      });
      const manager = new WorldRuntimeManager(store, null, (() => {}) as never);
      const runtime: WorldRuntime = await manager.get(worldId);
      const save = vi.spyOn(store, "saveCommandReplay");

      // advance: the tick commit is durable, the envelope write is not.
      save.mockImplementationOnce(() => { throw new Error("disk fault after advance"); });
      const advance = await handleWorldCommand(runtime, { input: "advance 2", idempotencyKey: "rk-advance" });
      expect(advance.statusCode).toBe(500);
      expect(store.getCommandReplay(worldId, "rk-advance")).toBeNull();
      expect(store.getConversationTurn(worldId, "rk-advance")).toBeNull();
      expect(store.getProcessedRequest(worldId, "rk-advance")).toMatchObject({
        requestKind: "wait",
        requestHash: expect.any(String),
        worldTimeBefore: 0,
        worldTimeAfter: 2,
        firstEventId: expect.any(String),
        lastEventId: expect.any(String),
      });
      const timeAfterAdvance = runtime.projection.getSnapshot().time;
      const eventNumberAfterAdvance = runtime.projection.getSnapshot().eventNumber;

      // A different input with the same key must not harvest the original
      // command's receipt and pin its own hash.
      const substituted = await handleWorldCommand(runtime, { input: "wait", idempotencyKey: "rk-advance" });
      expect(substituted.statusCode).toBe(409);
      const invalid = await handleWorldCommand(runtime, { input: "advance 0", idempotencyKey: "rk-advance" });
      expect(invalid.statusCode).toBe(409);
      expect(store.getCommandReplay(worldId, "rk-advance")).toBeNull();
      expect(runtime.projection.getSnapshot().time).toBe(timeAfterAdvance);

      // A presence acknowledgement inserts an unrecognised processed key, and
      // an independent wait later moves the world. The original receipt must
      // still describe only its own 0→2 window.
      store.acknowledgeObserverCheckpoint({
        worldId,
        idempotencyKey: "rk-presence",
        requestHash: "presence-rk",
        correlationId: "ack-rk",
        observerId: "player",
        lastPresenceWorldTime: timeAfterAdvance,
        lastPresenceEventNumber: runtime.projection.getSnapshot().eventNumber,
        beliefRevision: 1,
      });
      // Zero-time commands can append events at the last tick of advance.
      const stop = await handleWorldCommand(runtime, { input: "остановиться", idempotencyKey: "rk-stop" });
      expect(stop.statusCode).toBe(200);
      expect(runtime.projection.getSnapshot().time).toBe(timeAfterAdvance);
      expect(runtime.projection.getSnapshot().eventNumber).toBeGreaterThan(eventNumberAfterAdvance);
      const later = await handleWorldWait(runtime, { count: 3, idempotencyKey: "rk-later" });
      expect(later.statusCode).toBe(200);
      expect(runtime.projection.getSnapshot().time).toBe(5);
      const eventsAfterLater = runtime.bus.query().length;

      const advanceReceipt = handleWorldCommandReceipt(runtime, new URL(`http://127.0.0.1/api/worlds/${worldId}/command-receipt?key=rk-advance`));
      expect(advanceReceipt.statusCode).toBe(200);
      const advanceReceiptBody = JSON.parse(advanceReceipt.body);
      expect(advanceReceiptBody.receipt.body.state).toEqual({
        worldTime: 2,
        eventNumber: eventNumberAfterAdvance,
        lastActionTick: expect.any(Number),
        routerAvailable: false,
      });
      expect(Object.keys(advanceReceiptBody.receipt.body.state).sort()).toEqual([
        "eventNumber", "lastActionTick", "routerAvailable", "worldTime",
      ]);
      expect(advanceReceiptBody.receipt.body.masterTurn.worldTimeBefore).toBe(0);
      expect(advanceReceiptBody.receipt.body.masterTurn.worldTimeAfter).toBe(2);

      const advanceRetry = await handleWorldCommand(runtime, { input: "advance 2", idempotencyKey: "rk-advance" });
      expect(advanceRetry.statusCode).toBe(200);
      const advanceBody = JSON.parse(advanceRetry.body);
      expect(advanceBody).toMatchObject({ ok: true, replayed: true, recovered: true });
      expect(advanceBody.state.worldTime).toBe(2);
      expect(advanceBody.conversationTurn).toBeUndefined();
      expect(runtime.projection.getSnapshot().time).toBe(5);
      expect(runtime.bus.query()).toHaveLength(eventsAfterLater);

      // wait: the receipt endpoint must recover even before the POST retry.
      save.mockImplementationOnce(() => { throw new Error("disk fault after wait"); });
      const wait = await handleWorldWait(runtime, { count: 2, idempotencyKey: "rk-wait" });
      expect(wait.statusCode).toBe(500);
      expect(store.getConversationTurn(worldId, "rk-wait")).toBeNull();
      expect(store.getProcessedRequest(worldId, "rk-wait")).toMatchObject({
        requestHash: expect.any(String),
        worldTimeBefore: 5,
        worldTimeAfter: 7,
      });
      const timeAfterWait = runtime.projection.getSnapshot().time;
      const eventsAfterWait = runtime.bus.query().length;

      const wrongTick = await handleWorldCommand(runtime, { input: "advance 2", idempotencyKey: "rk-wait" });
      expect(wrongTick.statusCode).toBe(409);
      const wrongRoute = await handleWorldCommand(runtime, { input: "wait:2", idempotencyKey: "rk-wait" });
      expect(wrongRoute.statusCode).toBe(409);
      expect(store.getCommandReplay(worldId, "rk-wait")).toBeNull();

      const receipt = handleWorldCommandReceipt(runtime, new URL(`http://127.0.0.1/api/worlds/${worldId}/command-receipt?key=rk-wait`));
      expect(receipt.statusCode).toBe(200);
      const receiptBody = JSON.parse(receipt.body);
      expect(receiptBody.receipt.statusCode).toBe(200);
      expect(receiptBody.receipt.body).toMatchObject({ ok: true, recovered: true });
      expect(receiptBody.receipt.body.state).toEqual({
        worldTime: timeAfterWait,
        eventNumber: expect.any(Number),
        lastActionTick: expect.any(Number),
        routerAvailable: false,
      });

      const waitRetry = await handleWorldWait(runtime, { count: 2, idempotencyKey: "rk-wait" });
      expect(waitRetry.statusCode).toBe(200);
      expect(JSON.parse(waitRetry.body)).toMatchObject({ ok: true, replayed: true, recovered: true });
      expect(runtime.projection.getSnapshot().time).toBe(timeAfterWait);
      expect(runtime.bus.query()).toHaveLength(eventsAfterWait);
      expect(runtime.narration.pendingCount()).toBe(0);

      // A completed legacy /wait receipt is still valid for the original
      // route; a literal /command input must not adopt that legacy hash.
      store.commitBatch(worldId, [], {
        idempotencyKey: "rk-legacy",
        requestKind: "wait",
        correlationId: "wait-1",
      });
      store.saveCommandReplay(worldId, "rk-legacy", conversationRequestHash("wait:2"), 200, '{"ok":true}');
      const legacyWrong = await handleWorldCommand(runtime, { input: "wait:2", idempotencyKey: "rk-legacy" });
      expect(legacyWrong.statusCode).toBe(409);
      const legacyReplay = await handleWorldWait(runtime, { count: 2, idempotencyKey: "rk-legacy" });
      expect(legacyReplay.statusCode).toBe(200);
      expect(JSON.parse(legacyReplay.body)).toMatchObject({ ok: true, replayed: true });

      store.commitBatch(worldId, [], {
        idempotencyKey: "rk-legacy-guessed",
        requestKind: "wait",
        correlationId: "wait-1",
      });
      store.saveCommandReplay(worldId, "rk-legacy-guessed", conversationRequestHash("wait:2"), 200, '{"ok":true,"recovered":true}');
      const guessed = handleWorldCommandReceipt(runtime, new URL("http://127.0.0.1/api/worlds/replay-ticks/command-receipt?key=rk-legacy-guessed"));
      expect(guessed.statusCode).toBe(503);
      expect((await handleWorldWait(runtime, { count: 2, idempotencyKey: "rk-legacy-guessed" })).statusCode).toBe(503);
      store.commitBatch(worldId, [], {
        idempotencyKey: "rk-legacy-false-conflict", requestKind: "wait", correlationId: "wait-1",
      });
      store.saveCommandReplay(worldId, "rk-legacy-false-conflict", conversationRequestHash("wait:2"), 409, '{"ok":false}');
      const falseConflict = handleWorldCommandReceipt(runtime, new URL("http://127.0.0.1/api/worlds/replay-ticks/command-receipt?key=rk-legacy-false-conflict"));
      expect(falseConflict.statusCode).toBe(503);
      expect((await handleWorldWait(runtime, { count: 2, idempotencyKey: "rk-legacy-false-conflict" })).statusCode).toBe(503);
      expect(runtime.bus.query()).toHaveLength(eventsAfterWait);
    } finally {
      store.close();
    }
  });

  it("keeps the wait receipt authoritative over a concurrent conflicting inquiry", async () => {
    const store = createMultiWorldStore(":memory:");
    try {
      const worldId = "replay-wait-inquiry-conflict";
      store.createWorld({
        worldId,
        idempotencyKey: `create-${worldId}`,
        requestHash: `hash-${worldId}`,
        saveLabel: "Replay wait/inquiry conflict",
        characterName: "Tester",
        characterPresetId: "wanderer",
        worldTemplateId: "living_region",
        characterWound: "none",
        characterPromise: "observe",
        characterPrinciple: "care",
        characterProfileVersion: 1,
        bootstrapEvents: buildBootstrapEvents("living_region"),
      });
      const runtime = await new WorldRuntimeManager(store, null, (() => {}) as never).get(worldId);
      const idempotencyKey = "rk-wait-inquiry-conflict";
      const timeBefore = runtime.projection.getSnapshot().time;

      // The inquiry starts first but yields while collecting its context.
      // Wait commits before the inquiry reaches its read-side write.
      const [inquiry, wait] = await Promise.all([
        handleWorldCommand(runtime, { input: "Где я?", idempotencyKey }),
        handleWorldWait(runtime, { count: 2, idempotencyKey }),
      ]);
      expect(wait.statusCode).toBe(200);
      expect(inquiry.statusCode).toBe(409);
      expect(store.getConversationTurn(worldId, idempotencyKey)).toBeNull();
      expect(runtime.projection.getSnapshot().time).toBe(timeBefore + 2);

      const eventCount = runtime.bus.query().length;
      const receipt = handleWorldCommandReceipt(runtime, new URL(
        `http://127.0.0.1/api/worlds/${worldId}/command-receipt?key=${idempotencyKey}`,
      ));
      expect(receipt.statusCode).toBe(200);
      expect(JSON.parse(receipt.body).receipt).toMatchObject({
        statusCode: 200,
        body: { ok: true, state: { worldTime: timeBefore + 2 } },
      });
      const retry = await handleWorldWait(runtime, { count: 2, idempotencyKey });
      expect(retry.statusCode).toBe(200);
      expect(JSON.parse(retry.body)).toMatchObject({ ok: true, replayed: true });
      expect(runtime.projection.getSnapshot().time).toBe(timeBefore + 2);
      expect(runtime.bus.query()).toHaveLength(eventCount);
    } finally {
      store.close();
    }
  });

  it("diagnoses a failed recovery pin without failing the recovered retry", async () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), "skald-replay-pin-")), "events.sqlite");
    const store = createMultiWorldStore(dbPath);
    try {
      const worldId = "replay-pin";
      store.createWorld({
        worldId,
        idempotencyKey: `create-${worldId}`,
        requestHash: `hash-${worldId}`,
        saveLabel: "Replay pin",
        characterName: "Tester",
        characterPresetId: "wanderer",
        worldTemplateId: "old_tower",
        characterWound: "none",
        characterPromise: "observe",
        characterPrinciple: "care",
        characterProfileVersion: 1,
        bootstrapEvents: [...buildBootstrapEvents("old_tower"), campEvent("PlayerSpawned", "boot-player-2", { x: 1, y: 1 })],
      });
      const diagnostics: unknown[] = [];
      const manager = new WorldRuntimeManager(store, null, ((event: unknown) => {
        diagnostics.push(event);
      }) as never);
      const runtime: WorldRuntime = await manager.get(worldId);

      // Fail the original save and the recovery pin alike: the retry must
      // still answer 200 + recovered, with both failures diagnosed.
      const save = vi.spyOn(store, "saveCommandReplay").mockImplementation(() => {
        throw new Error("disk fault");
      });
      const first = await handleWorldCommand(runtime, { input: "Осмотреться.", idempotencyKey: "rk-pin" });
      expect(first.statusCode).toBe(500);
      const retry = await handleWorldCommand(runtime, { input: "Осмотреться.", idempotencyKey: "rk-pin" });
      expect(retry.statusCode).toBe(200);
      expect(JSON.parse(retry.body)).toMatchObject({ replayed: true, recovered: true });
      expect(save).toHaveBeenCalledTimes(2);
      const pinDiags = diagnostics.filter((event) => {
        const record = event as Record<string, unknown>;
        return record.category === "persistence_error" && typeof record.detail === "string"
          && (record.detail as string).includes("command_replay_save_failed");
      });
      expect(pinDiags).toHaveLength(2);

      // The store heals: the next identical retry pins and converges.
      save.mockRestore();
      const healed = await handleWorldCommand(runtime, { input: "Осмотреться.", idempotencyKey: "rk-pin" });
      expect(healed.statusCode).toBe(200);
      expect(healed.body).toBe(retry.body);
      expect(store.listConversationTurns(worldId)).toHaveLength(1);
    } finally {
      store.close();
    }
  });
});
