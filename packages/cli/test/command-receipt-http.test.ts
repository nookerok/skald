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
    expect(latest.body.conversationTurn).toMatchObject({
      turnSeq: 501,
      idempotencyKey: "receipt-501",
      playerText: "Реплика 501",
      responseText: "Ответ 501",
    });
    expect(latest.body.masterTurn).toMatchObject({
      worldTimeBefore: 0,
      worldTimeAfter: 1,
      deterministicText: "Ответ 501",
    });
    expect(latest.body.narrationState).toBe("not_requested");

    // This key is outside the latest page, so it can only be found by its
    // world-scoped receipt, not by waiting for the transcript window.
    const older = await api(`/api/worlds/${worldId}/command-receipt?key=receipt-1`);
    expect(older.status).toBe(200);
    expect(older.body.conversationTurn).toMatchObject({
      turnSeq: 1,
      idempotencyKey: "receipt-1",
      playerText: "Реплика 1",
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
