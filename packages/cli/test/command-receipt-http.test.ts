import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type StartedServer } from "../src/http-server.js";

let server: StartedServer;
let worldId = "";
let store: any;

async function api(path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const response = await fetch(server.url + path, init);
  return { status: response.status, body: await response.json() };
}

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "skald-command-receipt-"));
  server = await startServer({ host: "127.0.0.1", port: 0, dbPath: join(dir, "events.sqlite") });
  const created = await api("/api/worlds", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "receipt-world-create" },
    body: JSON.stringify({ characterName: "Receipt QA", backgroundId: "wanderer", entrypointId: "river_waystation_arrival" }),
  });
  expect(created.status).toBe(201);
  worldId = created.body.world.worldId;
  store = server.app.store;
  for (let index = 1; index <= 501; index += 1) {
    store.recordConversationTurn({
      worldId,
      correlationId: `receipt-correlation-${index}`,
      idempotencyKey: index === 501 ? "receipt-501" : `receipt-${index}`,
      requestHash: `receipt-hash-${index}`,
      playerText: `Реплика ${index}`,
      inputClass: "action",
      worldTimeBefore: 0,
      worldTimeAfter: 1,
      responseKind: "action_outcome",
      responseText: `Ответ ${index}`,
    });
  }
}, 20000);

afterAll(async () => {
  await server.close();
});

describe("world-scoped command receipt lookup", () => {
  it("returns the newest 500 transcript turns and pages backward without an empty cursor", async () => {
    const latest = await api(`/api/worlds/${worldId}/journal`);
    expect(latest.status).toBe(200);
    expect(latest.body.conversationTurns).toHaveLength(500);
    expect(latest.body.conversationTurns[0].turnSeq).toBe(2);
    expect(latest.body.conversationTurns.at(-1).turnSeq).toBe(501);
    expect(latest.body.conversationHasMore).toBe(true);
    expect(latest.body.conversationNextBefore).toBe(2);

    const older = await api(`/api/worlds/${worldId}/journal?conversationBefore=${latest.body.conversationNextBefore}`);
    expect(older.status).toBe(200);
    expect(older.body.conversationTurns.map((turn: any) => turn.turnSeq)).toEqual([1]);
    expect(older.body.conversationHasMore).toBe(false);
    expect(older.body.conversationNextBefore).toBeNull();
  });

  it("finds a committed turn by its exact key even when the journal page omits it", async () => {
    const firstPage = await api(`/api/worlds/${worldId}/journal?conversationLimit=1`);
    expect(firstPage.body.conversationTurns.map((turn: any) => turn.turnSeq)).toEqual([501]);

    const latest = await api(`/api/worlds/${worldId}/command-receipt?key=receipt-501`);
    expect(latest.status).toBe(200);
    expect(latest.body.receipt.statusCode).toBe(200);
    expect(latest.body.receipt.body.conversationTurn).toMatchObject({
      turnSeq: 501,
      idempotencyKey: "receipt-501",
      playerText: "Реплика 501",
      responseText: "Ответ 501",
    });
    expect(latest.body.receipt.body.masterTurn).toMatchObject({
      worldTimeBefore: 0,
      worldTimeAfter: 1,
      deterministicText: "Ответ 501",
    });
    expect(latest.body.receipt.body.narrationState).toBe("not_requested");

    // This key is outside the latest page, so it can only be found by its
    // world-scoped receipt, not by waiting for the transcript window.
    const older = await api(`/api/worlds/${worldId}/command-receipt?key=receipt-1`);
    expect(older.status).toBe(200);
    expect(older.body.receipt.body.conversationTurn).toMatchObject({
      turnSeq: 1,
      idempotencyKey: "receipt-1",
      playerText: "Реплика 1",
    });
  });

  it("publishes the filtered turn and narration fields, never the raw stored text", async () => {
    store.recordConversationTurn({
      worldId,
      correlationId: "receipt-filtered-correlation",
      idempotencyKey: "receipt-filtered",
      requestHash: "receipt-filtered-hash",
      playerText: "Осмотреться",
      inputClass: "action",
      worldTimeBefore: 0,
      worldTimeAfter: 1,
      responseKind: "action_outcome",
      responseText: "Секрет contact:secret и координаты (12, 34)",
    });
    const response = await api(`/api/worlds/${worldId}/command-receipt?key=receipt-filtered`);
    expect(response.status).toBe(200);
    const receipt = response.body.receipt.body;
    expect(receipt.conversationTurn.responseText).toBe("Подробности пока неясны.");
    expect(receipt.masterTurn.deterministicText).toBe("Подробности пока неясны.");
    expect(JSON.stringify(response.body)).not.toContain("contact:secret");
    expect(JSON.stringify(response.body)).not.toContain("(12, 34)");
  });

  it("publishes ready narration and the filtered turn through the receipt", async () => {
    store.recordConversationTurn({
      worldId,
      correlationId: "receipt-narrated-correlation",
      idempotencyKey: "receipt-narrated",
      requestHash: "receipt-narrated-hash",
      playerText: "Осмотреться",
      inputClass: "action",
      worldTimeBefore: 0,
      worldTimeAfter: 1,
      responseKind: "action_outcome",
      responseText: "Ты осматриваешься.",
    });
    store.saveTurnNarration(worldId, 1, {
      text: "Ты осматриваешься. Ветер шевелит траву.",
      model: "receipt-test",
      usedFallback: false,
      fallbackReason: null,
      latencyMs: 0,
    }, "receipt-narrated-correlation");
    const response = await api(`/api/worlds/${worldId}/command-receipt?key=receipt-narrated`);
    expect(response.status).toBe(200);
    expect(response.body.receipt.body.narrationState).toBe("ready");
    expect(response.body.receipt.body.narrationText).toBe("Ты осматриваешься. Ветер шевелит траву.");
    expect(response.body.receipt.body.masterTurn.narration).toEqual({
      status: "ready",
      text: "Ты осматриваешься. Ветер шевелит траву.",
    });
  });

  it("filters ready narration in both receipt fields", async () => {
    store.recordConversationTurn({
      worldId,
      correlationId: "receipt-leaky-narration-correlation",
      idempotencyKey: "receipt-leaky-narration",
      requestHash: "receipt-leaky-narration-hash",
      playerText: "Осмотреться",
      inputClass: "action",
      worldTimeBefore: 0,
      worldTimeAfter: 1,
      responseKind: "action_outcome",
      responseText: "Ты осматриваешься.",
    });
    store.saveTurnNarration(worldId, 1, {
      text: "Секрет contact:secret и координаты (12, 34)",
      model: "receipt-test",
      usedFallback: false,
      fallbackReason: null,
      latencyMs: 0,
    }, "receipt-leaky-narration-correlation");
    const response = await api(`/api/worlds/${worldId}/command-receipt?key=receipt-leaky-narration`);
    expect(response.status).toBe(200);
    expect(response.body.receipt.body.narrationState).toBe("ready");
    expect(response.body.receipt.body.narrationText).toBe("Подробности пока неясны.");
    expect(response.body.receipt.body.masterTurn.narration).toEqual({
      status: "ready",
      text: "Подробности пока неясны.",
    });
    expect(JSON.stringify(response.body)).not.toContain("contact:secret");
    expect(JSON.stringify(response.body)).not.toContain("(12, 34)");
  });

  it("returns the saved command envelope for advance outcomes without a dialogue turn", async () => {
    const command = await api(`/api/worlds/${worldId}/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: "advance 2", idempotencyKey: "receipt-advance" }),
    });
    expect(command.status).toBe(200);
    expect(command.body.ok).toBe(true);
    expect(command.body.conversationTurn).toBeUndefined();

    const response = await api(`/api/worlds/${worldId}/command-receipt?key=receipt-advance`);
    expect(response.status).toBe(200);
    expect(response.body.receipt.statusCode).toBe(200);
    expect(response.body.receipt.body).toMatchObject({ ok: true });
    expect(response.body.receipt.body.state).toBeDefined();
    expect(response.body.receipt.body.conversationTurn).toBeUndefined();
  });

  it("projects an already saved receipt state to the public DTO", async () => {
    store.saveCommandReplay(worldId, "receipt-legacy-state", "receipt-legacy-state-hash", 200,
      JSON.stringify({
        ok: true,
        state: {
          worldTime: 4,
          eventNumber: 7,
          lastActionTick: 4,
          routerAvailable: true,
          player: { x: 12, y: 34 },
          observations: { secret: true },
          relations: [{ from: "a", to: "b", kind: "trust", value: 1 }],
        },
      }));
    const response = await api(`/api/worlds/${worldId}/command-receipt?key=receipt-legacy-state`);
    expect(response.status).toBe(200);
    expect(response.body.receipt.body.state).toEqual({
      worldTime: 4,
      eventNumber: 7,
      lastActionTick: 4,
      routerAvailable: true,
    });
    expect(JSON.stringify(response.body)).not.toContain("observations");
    expect(JSON.stringify(response.body)).not.toContain("relations");
  });

  it("returns a saved 400 refusal as a definitive receipt, not a 404", async () => {
    store.saveCommandReplay(worldId, "receipt-refused", "receipt-refused-hash", 400,
      JSON.stringify({ ok: false, error: { code: "invalid_request", message: "Сохранённый отказ" } }));
    const response = await api(`/api/worlds/${worldId}/command-receipt?key=receipt-refused`);
    expect(response.status).toBe(200);
    expect(response.body.receipt.statusCode).toBe(400);
    expect(response.body.receipt.body).toMatchObject({
      ok: false,
      error: { code: "invalid_request", message: "Сохранённый отказ" },
    });
  });

  it("rejects an unknown key without touching the transcript", async () => {
    const before = await api(`/api/worlds/${worldId}/journal`);
    const missing = await api(`/api/worlds/${worldId}/command-receipt?key=missing-receipt`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("receipt_not_found");
    const after = await api(`/api/worlds/${worldId}/journal`);
    expect(after.body.conversationTurns).toEqual(before.body.conversationTurns);

    const invalid = await api(`/api/worlds/${worldId}/command-receipt?key=`);
    expect(invalid.status).toBe(400);
  });
});
