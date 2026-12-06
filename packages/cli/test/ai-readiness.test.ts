import { describe, expect, it, vi } from "vitest";
import { AIReadinessService, AI_READINESS_CACHE_MAX_AGE_MS, AI_READINESS_PROBE_TIMEOUT_MS } from "../src/runtime/ai-readiness.js";
import { LLM_CONFIG } from "@skald/world";

const NARRATE_OK = JSON.stringify({
  narration: "Ворота остались закрыты. Кто запер ворота, неизвестно.",
  claims: [
    { text: "Ворота остались закрыты.", ref: "f1", assertion: "observed" },
    { text: "Кто запер ворота, неизвестно.", ref: "f2", assertion: "inferred" },
  ],
  coveredMandatory: ["Ворота остались закрыты."],
});

describe("AIReadinessService", () => {
  it("serializes concurrent probes and returns the cached report during cooldown", async () => {
    let now = 100;
    const resolvers: Array<(value: { text: string }) => void> = [];
    const router = {
      routeCandidates: (category: "interpret" | "narrate") => LLM_CONFIG.routes[category].candidates,
      hasProviderKey: () => true,
      chatCandidate: vi.fn((_category: "interpret" | "narrate") => new Promise<{ text: string }>((resolve) => {
        resolvers.push((value) => resolve(value));
      })),
    } as any;
    const service = new AIReadinessService(router, { now: () => now, cooldownMs: 1_000 });
    const first = service.probe();
    const second = service.probe();
    expect(router.chatCandidate).toHaveBeenCalledTimes(2);
    expect(resolvers).toHaveLength(2);
    for (let i = 0; i < 2; i += 1) {
      resolvers[i]!({ text: '{"schemaVersion":1,"probe":true}' });
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(router.chatCandidate).toHaveBeenCalledTimes(4);
    expect(resolvers).toHaveLength(4);
    for (let i = 2; i < resolvers.length; i += 1) {
      resolvers[i]!({ text: NARRATE_OK });
    }
    const firstReport = await first;
    await expect(second).resolves.toEqual(firstReport);
    expect(firstReport.status).toBe("ready");
    now = 500;
    await expect(service.probe()).resolves.toEqual(firstReport);
    expect(router.chatCandidate).toHaveBeenCalledTimes(4);
  });

  it("exposes no cached report before the first probe", () => {
    const service = new AIReadinessService(null);
    expect(service.cached()).toBeNull();
    expect(service.isProbing()).toBe(false);
  });

  it("expires readiness after the cache TTL and invalidates it when routes change", async () => {
    let now = 10_000;
    let fingerprint = "routes-a";
    const router = {
      routeCandidates: () => LLM_CONFIG.routes.interpret.candidates,
      configFingerprint: () => fingerprint,
      hasProviderKey: () => true,
      chatCandidate: async (category: "interpret" | "narrate") => ({
        text: category === "interpret" ? '{"schemaVersion":1,"probe":true}' : NARRATE_OK,
      }),
    } as any;
    const service = new AIReadinessService(router, { now: () => now });
    const report = await service.probe();
    expect(service.cached()).toEqual(report);
    fingerprint = "routes-b";
    expect(service.cached()).toBeNull();
    now += AI_READINESS_CACHE_MAX_AGE_MS + 1;
    expect(service.cached()).toBeNull();
  });

  it("budgets slow local transports with a 25s per-candidate probe timeout", async () => {
    // One `opencode run` roundtrip needs ~22s wall on Pi-class hosts
    // (startup plus inference plus session cleanup); the probe must not fail
    // a healthy backup on startup time alone.
    expect(AI_READINESS_PROBE_TIMEOUT_MS).toBe(25_000);
    const chatCandidate = vi.fn(async (category: "interpret" | "narrate", _candidate: unknown, _messages: unknown, _opts: unknown) => ({
      text: category === "interpret" ? '{"schemaVersion":1,"probe":true}' : NARRATE_OK,
    }));
    const router = {
      routeCandidates: () => [{ provider: "opencode_run", model: "m", protocol: "opencode_run", tier: "catalog_candidate" }],
      hasProviderKey: () => true,
      chatCandidate,
    } as any;
    const service = new AIReadinessService(router);
    await service.probe();
    expect(chatCandidate).toHaveBeenCalled();
    for (const call of chatCandidate.mock.calls) {
      const opts = call[3] as { timeoutMs?: number; maxTokens?: number };
      expect(opts).toMatchObject({ timeoutMs: AI_READINESS_PROBE_TIMEOUT_MS });
      expect([64, 256]).toContain(opts.maxTokens);
    }
  });

  it("retains the factory fingerprint even when no router is available", async () => {
    const service = new AIReadinessService(null, { configFingerprint: "factory-missing-keys" });
    const report = await service.probe();
    expect(report.configFingerprint).toBe("factory-missing-keys");
  });

  it("returns the sanitized startup selection in the readiness report", async () => {
    const selectionReport = {
      provider: "opencode_zen" as const,
      status: "misconfigured" as const,
      checkedAt: "2026-09-03T00:00:00.000Z",
      durationMs: 12,
      catalog: { provider: "opencode_zen" as const, status: "auth_failure" as const, phase: "response_status" as const, modelIds: [], httpStatus: 401 },
      candidates: [],
      excluded: [{ model: "big-pickle", reason: "catalog_auth_failure" as const }],
      routes: { interpret: [], narrate: [] },
    };
    const service = new AIReadinessService(null, { selectionReport });
    const report = await service.probe();
    expect(report.modelSelection).toEqual(selectionReport);
    expect(report.excludedModels).toEqual(selectionReport.excluded);
  });

  it("prefers the router live selection over the stale startup snapshot", async () => {
    const staleSelection = {
      provider: "opencode_zen" as const,
      status: "unavailable" as const,
      checkedAt: "2026-09-06T00:00:00.000Z",
      durationMs: 5,
      candidates: [],
      excluded: [{ model: "big-pickle", reason: "model_unavailable" as const }],
      routes: { interpret: [], narrate: [] },
    };
    const liveSelection = {
      provider: "ollama_cloud" as const,
      status: "degraded" as const,
      checkedAt: "2026-09-08T00:00:00.000Z",
      durationMs: 7,
      candidates: [],
      excluded: [],
      routes: { interpret: [], narrate: [] },
    };
    const router = {
      routeCandidates: (_category: "interpret" | "narrate") => [{
        provider: "ollama_cloud",
        model: "gemma4:31b-cloud",
        protocol: "ollama_chat",
        tier: "live_primary",
      }],
      configFingerprint: () => "live-fingerprint",
      liveModelSelection: () => liveSelection,
      hasProviderKey: () => true,
      chatCandidate: vi.fn(async (category: "interpret" | "narrate") => ({
        text: category === "interpret" ? '{"schemaVersion":1,"probe":true}' : NARRATE_OK,
      })),
    } as any;
    const service = new AIReadinessService(router, {
      configFingerprint: "stale-fingerprint",
      selectionReport: staleSelection,
    });
    const report = await service.probe();
    expect(report.modelSelection).toEqual(liveSelection);
    expect(report.configFingerprint).toBe("live-fingerprint");
    expect(report.status).toBe("degraded");
  });
});
