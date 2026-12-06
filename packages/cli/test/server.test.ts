import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createPoisonExitScheduler, isLoopbackRequest, startServer } from "../src/http-server.js";
import { decideAiAcceptance } from "../deploy/ai-acceptance.js";
import { decideIntentAcceptance } from "../deploy/intent-acceptance.js";
import { EventEmitter } from "node:events";
import { LEGACY_WORLD_ID } from "../src/persistence/types.js";
import { LLM_CONFIG } from "@skald/world";

let server: Awaited<ReturnType<typeof startServer>> | null = null;
const dbDir = mkdtempSync(join(tmpdir(), "skald-server-test-"));
const NARRATE_OK = JSON.stringify({
  narration: "Ворота остались закрыты. Кто запер ворота, неизвестно.",
  claims: [
    { text: "Ворота остались закрыты.", ref: "f1", assertion: "observed" },
    { text: "Кто запер ворота, неизвестно.", ref: "f2", assertion: "inferred" },
  ],
  coveredMandatory: ["Ворота остались закрыты."],
});

async function api(path: string, opts?: RequestInit) {
  const res = await fetch(`${server!.url}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  return { status: res.status, body: await res.json() as any };
}

describe("HTTP Server poison lifecycle", () => {
  it("schedules exactly one exit after the response finishes", () => {
    const exit = vi.fn();
    const schedule = vi.fn((callback: () => void) => {
      callback();
      return 0 as unknown as ReturnType<typeof setTimeout>;
    });
    const scheduleExit = createPoisonExitScheduler(exit, schedule);
    const response = new EventEmitter() as EventEmitter & { writableFinished: boolean; destroyed: boolean };
    response.writableFinished = false;
    response.destroyed = false;

    scheduleExit(response);
    response.emit("finish");
    response.emit("close");
    scheduleExit(response);

    expect(schedule).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(1);
  });
});

describe("HTTP Server", () => {
  beforeAll(async () => {
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      dbPath: join(dbDir, "events.sqlite"),
    });
  }, 10000);

  afterAll(async () => {
    if (server) await server.close();
  });

  it("GET / returns HTML", async () => {
    const res = await fetch(`${server!.url}/`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("<!DOCTYPE html>");
  });

  it("serves every browser module referenced by the presence entry path", async () => {
    const js = [
      "/known-worlds-view.js",
      "/presence-card-view.js",
      "/presence-entry-state.js",
      "/presence-entry-controller.js",
      "/presence-view.js",
      "/focus-view.js",
    ];
    for (const path of js) {
      const res = await fetch(`${server!.url}${path}`);
      expect(res.status, path).toBe(200);
      expect((await res.text()).length).toBeGreaterThan(50);
    }
    const css = await fetch(`${server!.url}/presence-entry.css`);
    expect(css.status).toBe(200);
    const premiumCss = await fetch(`${server!.url}/skald-aaa.css`);
    expect(premiumCss.status).toBe(200);
    expect(await premiumCss.text()).toContain(".conversation-surface");
    const tokensCss = await fetch(`${server!.url}/tokens.css`);
    expect(tokensCss.status).toBe(200);
    expect(tokensCss.headers.get("content-type")).toContain("text/css");
    expect(await tokensCss.text()).toContain("--aaa-gold: #d7aa52");
  });

  it("serves the whole app.js module graph (no 404 kills the boot)", async () => {
    const publicDir = resolve(import.meta.dirname, "../public");
    const srcCache = new Map<string, string>();
    const readSrc = (name: string): string => {
      const cached = srcCache.get(name);
      if (cached !== undefined) return cached;
      const text = readFileSync(join(publicDir, `${name}.js`), "utf-8");
      srcCache.set(name, text);
      return text;
    };
    const localImports = (name: string): string[] => {
      const matches = [...readSrc(name).matchAll(/from ["']\.\/([A-Za-z0-9_-]+)\.js["']/g)];
      return [...new Set(matches.map((m) => m[1]!))];
    };

    const seen = new Set<string>();
    const queue = ["app"];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const next of localImports(current)) queue.push(next);
    }

    expect(seen.size).toBeGreaterThan(5);
    for (const name of [...seen].sort()) {
      const res = await fetch(`${server!.url}/${name}.js`);
      expect(res.status, `/${name}.js should be served`).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/javascript");
      expect((await res.text()).length).toBeGreaterThan(50);
    }
  });

  it("GET /ui-state.js serves the pending-state browser module", async () => {
    const res = await fetch(`${server!.url}/ui-state.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/javascript");
    expect(await res.text()).toContain("export function setControlsBusy");
  });

  it("GET /api/state returns world state", async () => {
    const { status, body } = await api("/api/state");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.state).toEqual(expect.objectContaining({
      worldTime: expect.any(Number),
      eventNumber: expect.any(Number),
      lastActionTick: expect.any(Number),
      routerAvailable: expect.any(Boolean),
    }));
    expect(body.state).not.toHaveProperty("player");
    expect(body.state).not.toHaveProperty("walls");
    expect(body.state).not.toHaveProperty("heatMap");
  });

  it("keeps the legacy player-facing route matrix on safe read-side DTOs", async () => {
    const state = await api("/api/state");
    const command = await api("/api/command", {
      method: "POST",
      body: JSON.stringify({ input: "wait", idempotencyKey: "legacy-knowledge-command" }),
    });
    const wait = await api("/api/wait", {
      method: "POST",
      body: JSON.stringify({ count: 1, idempotencyKey: "legacy-knowledge-wait" }),
    });
    const discoveries = await api("/api/discoveries");

    for (const response of [state, command, wait]) {
      expect(response.status).toBe(200);
      const knowledge = response.body.knowledge ?? response.body.shellDelta?.knowledge;
      expect(knowledge?.schemaVersion).toBe(1);
      expect(Array.isArray(knowledge?.entries)).toBe(true);
      expect(response.body).not.toHaveProperty("beliefModel");
      expect(response.body).not.toHaveProperty("events");
      expect(response.body).not.toHaveProperty("tickEvents");
      expect(response.body).not.toHaveProperty("position");
      expect(response.body.state).not.toHaveProperty("player");
      expect(response.body.state).not.toHaveProperty("walls");
      expect(response.body.state).not.toHaveProperty("heatMap");
    }
    expect(discoveries.status).toBe(200);
    expect(discoveries.body.schemaVersion).toBe(1);
    expect(JSON.stringify(discoveries.body)).not.toMatch(/sourceEventIds|journalTurnId|subjectRef|observerId|confidence|freshness/);

    const narrative = await api("/api/narrative");
    expect(narrative.status).toBe(200);
    expect(narrative.body).not.toHaveProperty("playerPosition");
    expect(narrative.body.presentation).not.toHaveProperty("playerPosition");
    expect(JSON.stringify(narrative.body)).not.toMatch(/\(\s*-?\d+\s*,\s*-?\d+\s*\)/u);
    expect(JSON.stringify(narrative.body)).not.toMatch(/sourceEventIds|threadKey|threadLabel/);
    expect(narrative.body.entries.every((entry: any) => entry.kind !== "world")).toBe(true);
    const journal = await api("/api/journal?limit=50");
    expect(journal.status).toBe(200);
    expect(journal.body.turns.every((turn: any) => !Object.prototype.hasOwnProperty.call(turn.presentation, "playerPosition"))).toBe(true);
    expect(JSON.stringify(journal.body)).not.toMatch(/sourceEventIds|threadKey|threadLabel/);
  });

  it("clarifies malformed and observer-invisible targets without advancing the world", async () => {
    const before = await api("/api/state");
    const malformed = await api("/api/command", {
      method: "POST",
      body: JSON.stringify({ input: "осмотреть ...", idempotencyKey: "preflight-malformed-1" }),
    });
    expect(malformed.status).toBe(200);
    expect(malformed.body.ok).toBe(true);
    expect(malformed.body.status).toBe("clarification");

    const unknown = await api("/api/command", {
      method: "POST",
      body: JSON.stringify({ input: "осмотреть невидимую башню", idempotencyKey: "preflight-unknown-1" }),
    });
    expect(unknown.status).toBe(200);
    expect(unknown.body.ok).toBe(true);
    expect(unknown.body.status).toBe("clarification");

    // A compound replica names both parts instead of becoming one blob
    // target, and the world stays frozen (review P1, QA turn-6 class).
    const compound = await api("/api/command", {
      method: "POST",
      body: JSON.stringify({ input: "Осматриваю мокрый настил у самой воды и ищу следы", idempotencyKey: "preflight-compound-1" }),
    });
    expect(compound.status).toBe(200);
    expect(compound.body.ok).toBe(true);
    expect(compound.body.status).toBe("clarification");
    expect(compound.body.question).toContain("мокрый настил у самой воды");
    expect(compound.body.question).toContain("ищу следы");

    const after = await api("/api/state");
    expect(after.body.state.worldTime).toBe(before.body.state.worldTime);
    expect(after.body.state.eventNumber).toBe(before.body.state.eventNumber);
  });

  it("GET /api/beliefs returns a JSON-safe belief model", async () => {
    const { status, body } = await api("/api/beliefs");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.beliefModel.schemaVersion).toBe(2);
    expect(Array.isArray(body.beliefModel.beliefs)).toBe(true);
    expect(JSON.stringify(body.beliefModel)).not.toMatch(/actual|true|real/i);
  });

  it("POST /api/beliefs returns 405", async () => {
    const { status } = await api("/api/beliefs", { method: "POST" });
    expect(status).toBe(405);
  });

  it("POST /api/command with move north succeeds", async () => {
    const { status, body } = await api("/api/command", {
      method: "POST",
      body: JSON.stringify({ input: "move north", idempotencyKey: "test-cmd-1" }),
    });
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.position).toBeUndefined();
    expect(body.state.player).toBeUndefined();
  });

  it("POST /api/command missing key returns 400", async () => {
    const { status } = await api("/api/command", {
      method: "POST",
      body: JSON.stringify({ input: "move north" }),
    });
    expect(status).toBe(400);
  });

  it("duplicate idempotencyKey with identical input replays the saved envelope", async () => {
    const { status } = await api("/api/command", {
      method: "POST",
      body: JSON.stringify({ input: "move north", idempotencyKey: "test-cmd-dup" }),
    });
    expect(status).toBe(200);
    const second = await api("/api/command", {
      method: "POST",
      body: JSON.stringify({ input: "move north", idempotencyKey: "test-cmd-dup" }),
    });
    expect(second.status).toBe(200);
    expect((second.body as any).replayed).toBe(true);
  });

  it("duplicate idempotencyKey with different input is a conflict", async () => {
    const { status: conflict } = await api("/api/command", {
      method: "POST",
      body: JSON.stringify({ input: "move south", idempotencyKey: "test-cmd-dup" }),
    });
    expect(conflict).toBe(409);
  });

  it("POST /api/wait with valid count succeeds", async () => {
    const { status, body } = await api("/api/wait", {
      method: "POST",
      body: JSON.stringify({ count: 1, idempotencyKey: "test-wait-1" }),
    });
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
  });

  it("GET /api/health returns health info", async () => {
    const { status, body } = await api("/api/health");
    expect(status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.persistence).toBe("sqlite");
  });

  it("keeps simulation health independent from the loopback AI probe", async () => {
    const before = await api("/api/health");
    const probe = await api("/api/ops/ai-probe", { method: "POST", body: "{}" });
    expect(probe.status).toBe(503);
    expect(probe.body.ok).toBe(false);
    expect(probe.body.readiness.status).toBe("misconfigured");
    expect(JSON.stringify(probe.body)).not.toMatch(/prompt|response|key|worldId|eventId/i);
    const cached = await api("/api/ops/ai-readiness");
    expect(cached.status).toBe(503);
    expect(cached.body.readiness.status).toBe("misconfigured");
    const after = await api("/api/health");
    expect(after.status).toBe(before.status);
    expect(after.body.status).toBe("ok");
  });

  it("keeps the no-world probe read-only and accepts only loopback", async () => {
    const probeDbPath = join(dbDir, "ai-probe.sqlite");
    const probeRouter = {
      hasProviderKey: () => true,
      configFingerprint: () => "probe-config",
      routeCandidates: (category: "interpret" | "narrate") => LLM_CONFIG.routes[category].candidates.slice(0, 2),
      chatCandidate: vi.fn(async (category: "interpret" | "narrate", candidate: { model: string }) => ({
        text: category === "interpret" ? '{"schemaVersion":1,"probe":true}' : NARRATE_OK,
        responseModel: candidate.model,
      })),
    };
    const probeServer = await startServer({ host: "127.0.0.1", port: 0, dbPath: probeDbPath, router: probeRouter as any });
    try {
      const worldId = LEGACY_WORLD_ID;
      const runtime = await probeServer.app.runtimes.get(worldId);
      const before = {
        eventLogLength: probeServer.app.store.loadEvents(worldId).length,
        eventNumber: runtime.projection.getSnapshot().eventNumber,
        worldTime: runtime.projection.getSnapshot().time,
        conversationTurns: probeServer.app.store.listConversationTurns(worldId).length,
        turnNarrations: probeServer.app.store.getTurnNarrations(worldId).size,
      };

      const response = await fetch(`${probeServer.url}/api/ops/ai-probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(200);
      expect((await response.json() as any).readiness.status).toBe("ready");
      expect(probeRouter.chatCandidate).toHaveBeenCalledTimes(4);

      const after = {
        eventLogLength: probeServer.app.store.loadEvents(worldId).length,
        eventNumber: runtime.projection.getSnapshot().eventNumber,
        worldTime: runtime.projection.getSnapshot().time,
        conversationTurns: probeServer.app.store.listConversationTurns(worldId).length,
        turnNarrations: probeServer.app.store.getTurnNarrations(worldId).size,
      };
      expect(after).toEqual(before);

      const cached = await fetch(`${probeServer.url}/api/ops/ai-readiness`);
      expect(cached.status).toBe(200);
      expect(probeRouter.chatCandidate).toHaveBeenCalledTimes(4);
    } finally {
      await probeServer.close();
    }
  });

  it("feeds the live probe DTO into the deploy acceptance helper", async () => {
    // Contract bridge: the endpoint DTO shape and decideAiAcceptance must
    // never drift apart silently (a unit fixture can repeat either side's
    // mistake). A passing fake router yields an accepted verdict end to end.
    const acceptRouter = {
      hasProviderKey: () => true,
      configFingerprint: () => "probe-config",
      routeCandidates: (category: "interpret" | "narrate") => LLM_CONFIG.routes[category].candidates.slice(0, 2),
      chatCandidate: vi.fn(async (category: "interpret" | "narrate", candidate: { model: string }) => ({
        text: category === "interpret" ? '{"schemaVersion":1,"probe":true}' : NARRATE_OK,
        responseModel: candidate.model,
      })),
    };
    const acceptServer = await startServer({ host: "127.0.0.1", port: 0, dbPath: join(dbDir, "ai-acceptance.sqlite"), router: acceptRouter as any });
    try {
      const response = await fetch(`${acceptServer.url}/api/ops/ai-probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const body = await response.json() as unknown;
      expect(decideAiAcceptance(body)).toEqual({ accepted: true, status: "ready", playable: true });
    } finally {
      await acceptServer.close();
    }
  });

  it("gates the live intent contract on loopback and fails without a provider", async () => {
    const probeRouter = {
      chat: vi.fn(async (category: "interpret" | "narrate") => ({
        text: category === "narrate"
          ? "Тихая переправа ждёт рассвета."
          : JSON.stringify({ schemaVersion: 2, kind: "action", primaryIntent: { kind: "interaction", verb: "observe", sourceText: "осматриваюсь" }, supportingClauses: [], referents: [] }),
      })),
    };
    const contractServer = await startServer({ host: "127.0.0.1", port: 0, dbPath: join(dbDir, "intent-probe.sqlite"), router: probeRouter as any });
    try {
      const response = await fetch(`${contractServer.url}/api/ops/intent-probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(200);
      const body = await response.json() as any;
      expect(body.ok).toBe(true);
      expect(body.contract.phrases).toHaveLength(3);
      expect(decideIntentAcceptance(body).accepted).toBe(true);
      expect(JSON.stringify(body)).not.toMatch(/key|eventId|worldId/i);
    } finally {
      await contractServer.close();
    }

    const noModel = await startServer({ host: "127.0.0.1", port: 0, dbPath: join(dbDir, "intent-probe-none.sqlite"), router: null });
    try {
      const response = await fetch(`${noModel.url}/api/ops/intent-probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(503);
      const body = await response.json() as any;
      expect(body.ok).toBe(false);
      expect(decideIntentAcceptance(body).accepted).toBe(false);
    } finally {
      await noModel.close();
    }
  });

  it("recognizes loopback forms and rejects LAN addresses", () => {    const request = (remoteAddress: string) => ({ socket: { remoteAddress } }) as any;
    expect(isLoopbackRequest(request("127.0.0.1"))).toBe(true);
    expect(isLoopbackRequest(request("::1"))).toBe(true);
    expect(isLoopbackRequest(request("::ffff:127.0.0.1"))).toBe(true);
    expect(isLoopbackRequest(request("0:0:0:0:0:ffff:7f00:1"))).toBe(true);
    expect(isLoopbackRequest(request("192.168.0.5"))).toBe(false);
  });

  it("GET /api/narrative returns narrative entries", async () => {
    const { status, body } = await api("/api/narrative");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.entries)).toBe(true);
  });

  it("GET /api/events returns paginated events", async () => {
    const { status, body } = await api("/api/events?limit=5&offset=0");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.events)).toBe(true);
  });

  it("GET /api/journal pagination: limit and hasMore", async () => {
    // Create several turns via wait commands
    await api("/api/command", { method: "POST", body: JSON.stringify({ input: "wait", idempotencyKey: "page-test-w1" }) });
    await api("/api/command", { method: "POST", body: JSON.stringify({ input: "wait", idempotencyKey: "page-test-w2" }) });
    await api("/api/command", { method: "POST", body: JSON.stringify({ input: "wait", idempotencyKey: "page-test-w3" }) });

    const { body } = await api("/api/journal?limit=2");
    expect(body.ok).toBe(true);
    expect(body.turns.length).toBe(2);
    expect(body.hasMore).toBe(true);
    expect(body.nextBefore).toBeGreaterThan(0);

    // Second page
    const { body: body2 } = await api("/api/journal?limit=10&before=" + body.nextBefore);
    expect(body2.ok).toBe(true);
    expect(body2.turns.length).toBeGreaterThan(0);
    expect(body2.turns.every((t: any) => t.worldTime < body.nextBefore)).toBe(true);
  });

  it("GET /api/journal exact limit boundary: hasMore=false, nextBefore=null", async () => {
    const { body: all } = await api("/api/journal?limit=50");
    expect(all.ok).toBe(true);
    const total = all.turns.length;
    // Ensure at least 1 turn exists
    expect(total).toBeGreaterThan(0);
    // Request exactly total — should return all, hasMore=false
    const { body } = await api("/api/journal?limit=" + total);
    expect(body.ok).toBe(true);
    expect(body.turns.length).toBe(total);
    expect(body.hasMore).toBe(false);
    expect(body.nextBefore).toBeNull();
  });

  it("GET /api/journal with invalid before returns 400", async () => {
    const { status } = await api("/api/journal?before=10abc");
    expect(status).toBe(400);
  });

  it("POST /api/journal returns 405", async () => {
    const { status } = await api("/api/journal", { method: "POST" });
    expect(status).toBe(405);
  });

  it("404 for unknown routes", async () => {
    const { status } = await api("/api/unknown");
    expect(status).toBe(404);
  });

  it("unknown method returns 405", async () => {
    const { status } = await api("/api/state", { method: "POST" });
    expect(status).toBe(405);
  });

  it("GET /api/journal returns turns after commands", async () => {
    const { body } = await api("/api/journal");
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.turns)).toBe(true);
    expect(Array.isArray(body.threads)).toBe(true);
  });

  it("GET /api/journal with limit returns correct count", async () => {
    const { body } = await api("/api/journal?limit=1");
    expect(body.ok).toBe(true);
    expect(body.turns.length).toBeLessThanOrEqual(1);
  });

  it("GET /client-state.js serves the pure state machine module", async () => {
    const res = await fetch(`${server!.url}/client-state.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/javascript");
    const text = await res.text();
    expect(text).toContain("export const APP");
    expect(text).toContain("export function transition");
  });

  it("GET /status-view.js serves the status renderer module", async () => {
    const res = await fetch(`${server!.url}/status-view.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/javascript");
    expect(await res.text()).toContain("export function renderStatus");
  });

  it("GET /api/discoveries returns discovery cards", async () => {
    // Make some moves to collect risk_taken observations
    await api("/api/command", { method: "POST", body: JSON.stringify({ input: "move north", idempotencyKey: "disc-setup-1" }) });
    await api("/api/command", { method: "POST", body: JSON.stringify({ input: "move north", idempotencyKey: "disc-setup-2" }) });

    const { status, body } = await api("/api/discoveries");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.cards)).toBe(true);
    expect(body.worldTime).toBeGreaterThan(0);
    expect(Array.isArray(body.recentEvidence)).toBe(true);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toMatch(/sourceEventIds|journalTurnId|subjectRef|observerId|confidence|freshness/);
    expect(body.cards.every((card: any) => !Object.hasOwn(card, "discoveryId") && !Object.hasOwn(card, "definitionVersion"))).toBe(true);
    expect(body.cards.flatMap((card: any) => [card.title, card.question, card.summary, ...card.evidence.map((entry: any) => entry.text)])
      .join(" ")).not.toMatch(/[A-Za-z]{4,}/);
  });

  it("POST /api/discoveries returns 405", async () => {
    const { status } = await api("/api/discoveries", { method: "POST" });
    expect(status).toBe(405);
  });

  it("GET /api/discoveries on empty world returns cards: []", async () => {
    // Use a fresh server without moves
    const tmpDir2 = mkdtempSync(join(tmpdir(), "skald-disc-empty-"));
    const s2 = await startServer({ host: "127.0.0.1", port: 0, dbPath: join(tmpDir2, "events.sqlite") });
    try {
      const res = await fetch(`${s2.url}/api/discoveries`);
      const body = await res.json() as any;
      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.cards).toEqual([]);
      expect(body.recentEvidence).toEqual([]);
      expect(body.worldTime).toBe(0);
    } finally {
      await s2.close();
    }
  });

  it("SQLite restart returns identical DiscoveryJournal", async () => {
    const tmpDir3 = mkdtempSync(join(tmpdir(), "skald-disc-id-"));
    const dbPath = join(tmpDir3, "events.sqlite");
    const s3 = await startServer({ host: "127.0.0.1", port: 0, dbPath });
    // Make moves
    await fetch(`${s3.url}/api/command`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input: "move north", idempotencyKey: "disc-id-n1" }) });
    await fetch(`${s3.url}/api/command`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input: "move east", idempotencyKey: "disc-id-e2" }) });
    const { body: before } = await (await fetch(`${s3.url}/api/discoveries`)).json() as any;
    await s3.close();

    // Restart
    const s4 = await startServer({ host: "127.0.0.1", port: 0, dbPath });
    try {
      const { body: after } = await (await fetch(`${s4.url}/api/discoveries`)).json() as any;
      expect(after).toEqual(before);
    } finally {
      await s4.close();
    }
  });

  it("GET /discovery-view.js serves the discovery browser module", async () => {
    const res = await fetch(`${server!.url}/discovery-view.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/javascript");
    expect(await res.text()).toContain("export async function loadDiscoveries");
  });

  it("GET /api/guidance returns 200 with guidance DTO", async () => {
    const { status, body } = await api("/api/guidance");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.guidance).toBeDefined();
    expect(body.guidance.schemaVersion).toBe(2);
    expect(body.guidance.intentExamples).toBeInstanceOf(Array);
    expect(body.guidance.navigation).toBeInstanceOf(Array);
    expect(body.guidance.worldTime).toBeGreaterThanOrEqual(0);
  });

  it("POST /api/guidance returns 405", async () => {
    const { status } = await api("/api/guidance", { method: "POST" });
    expect(status).toBe(405);
  });

  it("fresh world returns first_action guidance", async () => {
    const tmpDirG = mkdtempSync(join(tmpdir(), "skald-guid-fresh-"));
    const sFresh = await startServer({ host: "127.0.0.1", port: 0, dbPath: join(tmpDirG, "events.sqlite") });
    try {
      const res = await fetch(`${sFresh.url}/api/guidance`);
      const body = await res.json() as any;
      expect(body.guidance.phase).toBe("first_action");
      expect(body.guidance.mode).toBe("onboarding");
    } finally {
      await sFresh.close();
    }
  });

  it("command response includes inline guidance", async () => {
    const { status, body } = await api("/api/command", {
      method: "POST",
      body: JSON.stringify({ input: "move north", idempotencyKey: "guidance-cmd-1" }),
    });
    expect(status).toBe(200);
    expect(body.guidance).toBeDefined();
    expect(body.guidance.worldTime).toBe(body.state.worldTime);
  });

  it("wait response includes inline guidance", async () => {
    const { status, body } = await api("/api/wait", {
      method: "POST",
      body: JSON.stringify({ count: 1, idempotencyKey: "guidance-wait-1" }),
    });
    expect(status).toBe(200);
    expect(body.guidance).toBeDefined();
  });

  it("guidance, state and presentation worldTime are consistent", async () => {
    const { body } = await api("/api/command", {
      method: "POST",
      body: JSON.stringify({ input: "move north", idempotencyKey: "guidance-cons-1" }),
    });
    expect(body.guidance.worldTime).toBe(body.state.worldTime);
    expect(body.presentation.worldTime).toBe(body.state.worldTime);
  });

  it("GET /guidance.css serves the guidance stylesheet", async () => {
    const res = await fetch(`${server!.url}/guidance.css`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/css");
  });

  it("GET /guidance-view.js serves the guidance browser module", async () => {
    const res = await fetch(`${server!.url}/guidance-view.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/javascript");
    expect(await res.text()).toContain("export async function loadGuidance");
  });

  it("SQLite restart returns identical guidance", async () => {
    const tmpDir4 = mkdtempSync(join(tmpdir(), "skald-guid-id-"));
    const dbPath = join(tmpDir4, "events.sqlite");
    const s5 = await startServer({ host: "127.0.0.1", port: 0, dbPath });
    await fetch(`${s5.url}/api/command`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input: "move north", idempotencyKey: "guid-restart-1" }) });
    const { body: before } = await (await fetch(`${s5.url}/api/guidance`)).json() as any;
    await s5.close();

    const s6 = await startServer({ host: "127.0.0.1", port: 0, dbPath });
    try {
      const { body: after } = await (await fetch(`${s6.url}/api/guidance`)).json() as any;
      expect(after).toEqual(before);
    } finally {
      await s6.close();
    }
  });

  it("invalid JSON body returns 400", async () => {
    const res = await fetch(`${server!.url}/api/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not json",
    });
    expect(res.status).toBe(400);
  });
  it("serves Visual Shell modules and presentation region artwork", async () => {
    const moduleResponse = await fetch(server!.url + "/living-world-shell.js");
    expect(moduleResponse.status).toBe(200);
    expect(moduleResponse.headers.get("content-type")).toContain("application/javascript");
    expect(await moduleResponse.text()).toContain("renderLivingWorld");
    const cssResponse = await fetch(server!.url + "/living-world.css");
    expect(cssResponse.status).toBe(200);
    expect(cssResponse.headers.get("content-type")).toContain("text/css");
    const imageResponse = await fetch(server!.url + "/assets/maps/riverwatch-basin-overview.png");
    expect(imageResponse.status).toBe(200);
    expect(imageResponse.headers.get("content-type")).toContain("image/png");
    const detailResponse = await fetch(server!.url + "/assets/maps/riverwatch-basin-northern-pass.png");
    expect(detailResponse.status).toBe(404);
  });

});
