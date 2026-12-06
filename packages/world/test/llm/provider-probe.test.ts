import { describe, expect, it, vi } from "vitest";
import { LLM_CONFIG } from "../../src/llm/config.js";
import { probeAIReadiness } from "../../src/llm/provider-probe.js";

const primaryModel = LLM_CONFIG.routes.interpret.candidates[0]!.model;
const backupModel = LLM_CONFIG.routes.interpret.candidates[1]!.model;
const narratePrimaryModel = LLM_CONFIG.routes.narrate.candidates[0]!.model;

const NARRATE_OK = JSON.stringify({
  narration: "Ворота остались закрыты. Кто запер ворота, неизвестно.",
  claims: [
    { text: "Ворота остались закрыты.", ref: "f1", assertion: "observed" },
    { text: "Кто запер ворота, неизвестно.", ref: "f2", assertion: "inferred" },
  ],
  coveredMandatory: ["Ворота остались закрыты."],
});

function fakeRouter(responses: Record<string, string | Error>) {
  const candidates = (category: "interpret" | "narrate") => LLM_CONFIG.routes[category].candidates;
  return {
    routeCandidates: candidates,
    configFingerprint: () => "test-fingerprint",
    hasProviderKey: () => true,
    chatCandidate: vi.fn(async (category: "interpret" | "narrate", candidate: { provider: string; model: string }) => {
      const key = `${category}:${candidate.model}`;
      const response = responses[key];
      if (response instanceof Error) throw response;
      return { text: response ?? (category === "interpret" ? '{"schemaVersion":1,"probe":true}' : NARRATE_OK) };
    }),
  } as any;
}

describe("no-world AI readiness probe", () => {
  it("checks both required candidates for both routes", async () => {
    const router = fakeRouter({});
    const report = await probeAIReadiness(router);
    expect(report.status).toBe("ready");
    expect(report.routes.interpret).toHaveLength(2);
    expect(report.routes.narrate).toHaveLength(2);
    expect(router.chatCandidate).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(report)).not.toContain("schemaVersion");
    expect(JSON.stringify(report)).not.toContain("Ворота");
    expect(JSON.stringify(report)).not.toContain("SKALD_PROBE_OK");
  });

  it("reports degraded when the preferred primary fails but backup passes", async () => {    const router = fakeRouter({
      [`interpret:${primaryModel}`]: new Error("HTTP 503 (secret response body must not leak)"),
      [`narrate:${primaryModel}`]: new Error("HTTP 503 (secret response body must not leak)"),
    });
    const report = await probeAIReadiness(router);
    expect(report.status).toBe("degraded");
    const failures = [...report.routes.interpret, ...report.routes.narrate].filter((result) => result.status === "failed");
    expect(failures).toHaveLength(2);
    expect(JSON.stringify(report)).not.toContain("secret");
  });

  it("fails closed without a router or a provider key", async () => {
    const missing = await probeAIReadiness(null);
    expect(missing.status).toBe("misconfigured");
    const router = fakeRouter({});
    router.hasProviderKey = () => false;
    const report = await probeAIReadiness(router);
    expect(report.status).toBe("misconfigured");
    expect(report.routes.interpret.every((result: any) => result.phase === "configuration")).toBe(true);
  });

  it("classifies malformed interpret JSON without exposing response text", async () => {
    const router = fakeRouter({ [`interpret:${primaryModel}`]: "not-json" });
    const diagnostics: unknown[] = [];
    const report = await probeAIReadiness(router, { diagnostics: (event) => diagnostics.push(event) });
    expect(report.routes.interpret[0]).toMatchObject({ status: "failed", phase: "response_decode" });
    expect(diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "probe", model: primaryModel, phase: "response_decode" })]));
  });

  it("fails closed when a provider returns a different model id", async () => {
    const router = fakeRouter({});
    router.chatCandidate.mockImplementationOnce(async () => ({
      text: '{"schemaVersion":1,"probe":true}',
      responseModel: "unexpected-model",
    }));
    const report = await probeAIReadiness(router);
    expect(report.routes.interpret[0]).toMatchObject({ status: "failed", phase: "model_selection" });
    expect(report.status).toBe("degraded");
  });

  it("reports degraded for one working model with no backup instead of unavailable", async () => {
    const router = {
      routeCandidates: (_category: "interpret" | "narrate") => [{
        provider: "ollama_cloud",
        model: "gemma4:31b-cloud",
        protocol: "ollama_chat",
        tier: "live_primary",
      }],
      configFingerprint: () => "test-fingerprint",
      hasProviderKey: () => true,
      chatCandidate: vi.fn(async (_category: "interpret" | "narrate") => ({
        text: _category === "interpret" ? '{"schemaVersion":1,"probe":true}' : NARRATE_OK,
      })),
    } as any;
    const report = await probeAIReadiness(router);
    expect(report.routes.interpret).toHaveLength(2);
    expect(report.routes.interpret[0]).toMatchObject({ status: "ok", model: "gemma4:31b-cloud" });
    expect(report.routes.interpret[1]).toMatchObject({ status: "unavailable", phase: "configuration" });
    expect(report.status).toBe("degraded");
    expect(report.routeStatus).toEqual({ interpret: "ok", narrate: "ok" });
    expect(report.playable).toBe(true);
  });

  it("never masks a live total failure with a stale degraded selection", async () => {
    const router = {
      routeCandidates: (_category: "interpret" | "narrate") => [{
        provider: "ollama_cloud",
        model: "gemma4:31b-cloud",
        protocol: "ollama_chat",
        tier: "live_primary",
      }],
      configFingerprint: () => "test-fingerprint",
      hasProviderKey: () => true,
      chatCandidate: vi.fn(async () => {
        throw new Error("HTTP 500 (phase=response_status)");
      }),
    } as any;
    const staleDegraded = {
      provider: "ollama_cloud",
      status: "degraded",
      checkedAt: "2026-09-08T00:00:00.000Z",
      durationMs: 7,
      candidates: [],
      excluded: [],
      routes: { interpret: [], narrate: [] },
    } as any;
    const report = await probeAIReadiness(router, { selectionReport: staleDegraded });
    expect(report.status).toBe("unavailable");
    expect(report.modelSelection).toEqual(staleDegraded);
  });

  it("marks playable only when both routes have a working candidate", async () => {
    const router = fakeRouter({});
    const report = await probeAIReadiness(router);
    expect(report.status).toBe("ready");
    expect(report.routeStatus).toEqual({ interpret: "ok", narrate: "ok" });
    expect(report.playable).toBe(true);
  });

  it("rejects deployment when interpret is dead even though narrate answers", async () => {
    const router = fakeRouter({
      [`interpret:${primaryModel}`]: new Error("HTTP 400 (phase=response_status)"),
      [`interpret:${backupModel}`]: new Error("HTTP 400 (phase=response_status)"),
    });
    const report = await probeAIReadiness(router);
    expect(report.status).toBe("degraded");
    expect(report.routeStatus).toEqual({ interpret: "failed", narrate: "ok" });
    expect(report.playable).toBe(false);
  });

  it("accepts a closed-fact scene answer without a marker", async () => {
    const router = fakeRouter({});
    const report = await probeAIReadiness(router);
    const narrate = report.routes.narrate;
    expect(narrate).toHaveLength(2);
    expect(narrate.every((result: any) => result.status === "ok")).toBe(true);
    expect(narrate[0]).toMatchObject({ category: "ok", phase: "response_shape" });
    expect(router.chatCandidate).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(report)).not.toContain("Ворота");
  });

  it("distinguishes empty, malformed and fact-contract narrator failures", async () => {
    const cases = [
      { text: "", category: "empty_response", phase: "response_shape" },
      { text: "not json", category: "invalid_json", phase: "response_decode", contractCode: "invalid_json" },
      {
        text: JSON.stringify({
          narration: "Кто запер ворота, неизвестно.",
          claims: [{ text: "Кто запер ворота, неизвестно.", ref: "f2", assertion: "inferred" }],
          coveredMandatory: [],
        }),
        category: "fact_contract",
        phase: "response_shape",
        contractCode: "missing_mandatory",
      },
      {
        text: JSON.stringify({
          narration: "Ворота открылись.",
          claims: [{ text: "Ворота открылись.", ref: "f1", assertion: "observed" }],
          coveredMandatory: ["Ворота остались закрыты."],
        }),
        category: "fact_contract",
        phase: "response_shape",
        contractCode: "fact_mismatch",
      },
    ] as const;
    for (const entry of cases) {
      const router = fakeRouter({ [`narrate:${narratePrimaryModel}`]: entry.text });
      const report = await probeAIReadiness(router);
      expect(report.routes.narrate[0]).toMatchObject({
        status: "failed",
        category: entry.category,
        phase: entry.phase,
        ...(("contractCode" in entry) ? { contractCode: entry.contractCode } : {}),
      });
      expect(JSON.stringify(report)).not.toContain("Ворота открылись");
    }
  });

  it("records a different response model as a model-selection failure", async () => {
    const router = fakeRouter({});
    router.chatCandidate.mockImplementation(async (category: string, candidate: { model: string }) => ({
      text: category === "interpret" ? '{"schemaVersion":1,"probe":true}' : NARRATE_OK,
      responseModel: category === "narrate" && candidate.model === narratePrimaryModel ? "other-model" : candidate.model,
    }));
    const report = await probeAIReadiness(router);
    expect(report.routes.narrate[0]).toMatchObject({
      status: "failed",
      category: "model_selection",
      phase: "model_selection",
      actualModel: "other-model",
    });
  });

  it("keeps provider failures distinct and sanitized", async () => {
    for (const [status, phase] of [[401, "response_status"], [429, "response_status"], [503, "response_status"], [0, "transport"]] as const) {
      const error = Object.assign(new Error("HTTP failure with secret body"), {
        phase,
        ...(status > 0 ? { httpStatus: status } : {}),
        providerCode: status === 429 ? "rate_limited" : status === 503 ? "model_unavailable" : undefined,
      });
      const router = fakeRouter({ [`narrate:${narratePrimaryModel}`]: error });
      const report = await probeAIReadiness(router);
      expect(report.routes.narrate[0]).toMatchObject({
        status: "failed",
        category: "provider_error",
        phase,
      });
      if (status > 0) expect(report.routes.narrate[0]?.httpStatus).toBe(status);
      expect(JSON.stringify(report)).not.toContain("secret body");
    }
  });

  it("reports not playable without a router", async () => {
    const report = await probeAIReadiness(null);
    expect(report.playable).toBe(false);
    expect(report.routeStatus).toEqual({ interpret: "failed", narrate: "failed" });
  });
});
