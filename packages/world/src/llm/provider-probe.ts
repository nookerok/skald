import { createHash } from "node:crypto";
import { LLM_CONFIG, criticalRouteConfigIssues } from "./config.js";
import type { Category, ChatMessage, ProviderId, RouteCandidate } from "./types.js";
import type { ModelRouter } from "./router.js";
import type { LiveModelSelectionReport } from "./catalog.js";
import { buildAllowedAnswerMessages, verifyAllowedNarration } from "../narrative-llm.js";
import type { AllowedNarrativeFacts } from "../allowed-narrative-facts.js";

export type AIProbeRoute = "interpret" | "narrate";
export type RouteProbeStatus = "ok" | "failed" | "misconfigured" | "unavailable";

/** Sanitized reason for a route probe, safe to expose in readiness reports. */
export type RouteProbeCategory =
  | "ok"
  | "configuration"
  | "empty_response"
  | "invalid_json"
  | "schema_validation"
  | "fact_contract"
  | "model_selection"
  | "provider_error";

export interface RouteProbeResult {
  readonly route: AIProbeRoute;
  readonly provider: ProviderId;
  readonly model: string;
  readonly status: RouteProbeStatus;
  readonly category: RouteProbeCategory;
  readonly phase: string;
  readonly latencyMs: number;
  readonly httpStatus?: number;
  readonly providerCode?: string;
  /** Safe verification reason for a fact-contract rejection. */
  readonly contractCode?: string;
  /** Actual model reported by the provider when it differs from the candidate. */
  readonly actualModel?: string;
}

export interface AIReadinessReport {
  readonly status: "ready" | "degraded" | "unavailable" | "misconfigured";
  readonly checkedAt: string;
  readonly durationMs: number;
  readonly configFingerprint: string;
  readonly activeModel?: string;
  readonly backupModel?: string;
  readonly excludedModels?: readonly { model: string; reason: string }[];
  /** Full secret-free startup catalogue/probe report, when live discovery ran. */
  readonly modelSelection?: LiveModelSelectionReport;
  /**
   * Per-route aggregate: `ok` when at least one probed candidate passed,
   * `failed` otherwise (failed, misconfigured and missing slots all count
   * as not-ok). A route with no working candidate cannot serve gameplay,
   * even when the sibling route is healthy.
   */
  readonly routeStatus: {
    readonly interpret: "ok" | "failed";
    readonly narrate: "ok" | "failed";
  };
  /**
   * Deployment gate: true only when both routes have a working candidate.
   * `degraded` (one live model, no backup) is still accepted for deploy,
   * but a dead interpret route is not — without it free-form player input
   * is unintelligible and the master degrades to a command interface.
   */
  readonly playable: boolean;
  readonly routes: {
    readonly interpret: readonly RouteProbeResult[];
    readonly narrate: readonly RouteProbeResult[];
  };
}

const PROBE_TIMEOUT_MS = 10_000;
const PROVIDER_CODE_RE = /^[a-zA-Z0-9_.:-]{1,80}$/;

const INTERPRET_MESSAGES: readonly ChatMessage[] = Object.freeze([
  { role: "system", content: "Skald readiness probe. Return only JSON with schemaVersion 1 and probe true." },
  { role: "user", content: "Return exactly {\"schemaVersion\":1,\"probe\":true}." },
]);

/**
 * One synthetic, save-independent fact package for the narrator probe. The
 * mandatory engine result is closed; the cause is deliberately unknown. A
 * valid answer must cite the allowed facts, cover the mandatory result and add
 * nothing else.
 */
const NARRATE_PROBE_FACTS: AllowedNarrativeFacts = Object.freeze({
  question: null,
  facts: Object.freeze([
    Object.freeze({
      ref: "f1",
      content: "Ворота остались закрыты.",
      provenance: "observation" as const,
      assertion: "observed" as const,
      temporal: "now" as const,
      available: true,
    }),
    Object.freeze({
      ref: "f2",
      content: "Кто запер ворота, неизвестно.",
      provenance: "hypothesis" as const,
      assertion: "inferred" as const,
      temporal: "now" as const,
      available: true,
    }),
  ]),
  mandatory: Object.freeze(["Ворота остались закрыты."]),
  continuations: Object.freeze([]),
  gaps: Object.freeze([]),
  coverageComplete: true,
});

const NARRATE_MESSAGES: readonly ChatMessage[] = buildAllowedAnswerMessages(NARRATE_PROBE_FACTS, { exactFacts: true });
const NARRATE_PROBE_MAX_TOKENS = 256;
const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9_.:/-]{1,160}$/;
const SAFE_CONTRACT_CODES: ReadonlySet<string> = new Set([
  "invalid_json",
  "empty_narration",
  "internal_reference",
  "missing_claims",
  "invalid_claim",
  "unknown_ref",
  "invalid_assertion",
  "class_upgrade",
  "fact_mismatch",
  "negation_mismatch",
  "undeclared_content",
  "claim_not_in_narration",
  "missing_mandatory",
]);

function safeProviderCode(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return PROVIDER_CODE_RE.test(value) ? value : undefined;
}

function safeModelId(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_MODEL_ID_RE.test(value) ? value : undefined;
}

function safeProviderId(value: unknown): ProviderId | undefined {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(LLM_CONFIG.providers, value)
    ? value as ProviderId
    : undefined;
}

function safeContractCode(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_CONTRACT_CODES.has(value) ? value : undefined;
}

function baseResult(
  route: AIProbeRoute,
  candidate: RouteCandidate,
  status: RouteProbeStatus,
  category: RouteProbeCategory,
  phase: string,
  startedAt: number,
): RouteProbeResult {
  return {
    route,
    provider: candidate.provider,
    model: candidate.model,
    status,
    category,
    phase,
    latencyMs: Math.round(performance.now() - startedAt),
  };
}

function errorFailure(error: unknown): {
  phase?: string;
  httpStatus?: number;
  providerCode?: string;
  provider?: ProviderId;
  model?: string;
} {
  if (!error || typeof error !== "object") return {};
  const value = error as {
    failure?: unknown;
    details?: unknown;
    phase?: unknown;
    httpStatus?: unknown;
    providerCode?: unknown;
    provider?: unknown;
    model?: unknown;
  };
  const nested = value.failure && typeof value.failure === "object" ? value.failure as Record<string, unknown> :
    value.details && typeof value.details === "object" ? value.details as Record<string, unknown> : value as Record<string, unknown>;
  const httpStatus = typeof nested.httpStatus === "number" && Number.isInteger(nested.httpStatus) ? nested.httpStatus : undefined;
  const phase = typeof nested.phase === "string" && /^[a-z_]{1,48}$/.test(nested.phase) ? nested.phase : undefined;
  const providerCode = safeProviderCode(nested.providerCode);
  const provider = safeProviderId(nested.provider) ?? safeProviderId(value.provider);
  const model = safeModelId(nested.model) ?? safeModelId(value.model);
  return {
    ...(phase ? { phase } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(providerCode ? { providerCode } : {}),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
  };
}

function routeCandidates(router: ModelRouter, category: AIProbeRoute): readonly RouteCandidate[] {
  // The probe must inspect the complete configured matrix, including
  // candidates whose provider key is missing. A runtime router may filter
  // unavailable providers for gameplay selection, but that would hide a
  // production misconfiguration from readiness.
  const candidateApi = router as unknown as { routeCandidates?: (category: Category) => readonly RouteCandidate[] };
  if (typeof candidateApi.routeCandidates === "function") return candidateApi.routeCandidates(category);
  const configured = LLM_CONFIG.routes[category]?.candidates;
  if (configured && configured.length > 0) return configured;
  const route = LLM_CONFIG.routes[category] as unknown as { candidates?: readonly RouteCandidate[] };
  return route.candidates ?? [];
}

function routerFingerprint(router: ModelRouter | null, override?: string): string {
  if (override) return override;
  const withFingerprint = router as unknown as { configFingerprint?: () => string };
  if (router && typeof withFingerprint.configFingerprint === "function") return withFingerprint.configFingerprint();
  const material = router ? ["router", ...(["interpret", "narrate"] as const).flatMap((category) => routeCandidates(router, category).map((candidate) => `${category}:${candidate.provider}:${candidate.model}:${candidate.protocol}:${candidate.tier}`))] : ["no-router"];
  return createHash("sha256").update(material.join("|"), "utf8").digest("hex");
}

function hasProviderKey(router: ModelRouter, provider: ProviderId): boolean {
  const keyApi = router as unknown as { hasProviderKey?: (provider: ProviderId) => boolean };
  if (typeof keyApi.hasProviderKey === "function") return keyApi.hasProviderKey(provider);
  const envName = LLM_CONFIG.providers[provider]?.apiKeyEnv;
  return Boolean(envName && process.env[envName]);
}

async function checkCandidate(router: ModelRouter, route: AIProbeRoute, candidate: RouteCandidate, timeoutMs: number): Promise<RouteProbeResult> {
  const startedAt = performance.now();
  if (!hasProviderKey(router, candidate.provider)) {
    return baseResult(route, candidate, "misconfigured", "configuration", "configuration", startedAt);
  }
  const messages = route === "interpret" ? INTERPRET_MESSAGES : NARRATE_MESSAGES;
  const maxTokens = route === "interpret" ? 64 : NARRATE_PROBE_MAX_TOKENS;
  try {
    const exact = router as unknown as {
      chatCandidate?: (
        category: Category,
        candidate: RouteCandidate,
        messages: readonly ChatMessage[],
        opts?: { timeoutMs?: number; maxTokens?: number; dataClass?: string },
      ) => Promise<{ text: string; responseModel?: string; provider?: ProviderId }>;
    };
    // One request per candidate. The narrator probe is a closed-fact scene,
    // never a free-form "say anything" test.
    const response = typeof exact.chatCandidate === "function"
      ? await exact.chatCandidate(route, candidate, messages, {
        timeoutMs,
        maxTokens,
        ...(route === "narrate" ? { dataClass: "project_context" } : {}),
      })
      : await router.chatOnce(candidate.model, messages, {
        provider: candidate.provider,
        maxTokens,
        timeoutMs,
        ...(route === "narrate" ? { category: "narrate" } : {}),
      });
    const text = typeof response?.text === "string" ? response.text.trim() : "";
    const provider = safeProviderId((response as { provider?: ProviderId } | undefined)?.provider) ?? candidate.provider;
    const actualModel = safeModelId(response?.responseModel);
    const withActual = {
      ...baseResult(route, candidate, "failed", "empty_response", "response_shape", startedAt),
      provider,
      ...(actualModel ? { actualModel } : {}),
    };
    if (!text) return withActual;
    if (actualModel && actualModel !== candidate.model) {
      return { ...withActual, category: "model_selection", phase: "model_selection" };
    }
    if (route === "interpret") {
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch {
        return { ...withActual, category: "invalid_json", phase: "response_decode" };
      }
      const valid = parsed !== null && typeof parsed === "object" && (parsed as Record<string, unknown>).schemaVersion === 1 && (parsed as Record<string, unknown>).probe === true;
      if (!valid) return { ...withActual, category: "schema_validation", phase: "schema_validation" };
      return { ...withActual, status: "ok", category: "ok", phase: "response_shape" };
    }

    const verification = verifyAllowedNarration(text, NARRATE_PROBE_FACTS, { exactFacts: true });
    if (!verification.ok) {
      const contractCode = safeContractCode(verification.reason);
      const category: RouteProbeCategory = contractCode === "invalid_json"
        ? "invalid_json"
        : contractCode === "empty_narration"
          ? "empty_response"
          : "fact_contract";
      return {
        ...withActual,
        category,
        phase: category === "invalid_json" ? "response_decode" : "response_shape",
        ...(contractCode ? { contractCode } : {}),
      };
    }
    return { ...withActual, status: "ok", category: "ok", phase: "response_shape" };
  } catch (error) {
    const failure = errorFailure(error);
    const result = baseResult(route, candidate, "failed", "provider_error", failure.phase ?? "request", startedAt);
    return {
      ...result,
      ...(failure.provider ? { provider: failure.provider } : {}),
      ...(failure.model ? { actualModel: failure.model } : {}),
      ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
      ...(failure.providerCode ? { providerCode: failure.providerCode } : {}),
    };
  }
}

function summarizeStatus(
  routes: readonly RouteProbeResult[],
  hasMissingRoute: boolean,
  configIssues: readonly string[],
): AIReadinessReport["status"] {
  if (configIssues.some((issue) => !issue.includes(":missing_"))) return "misconfigured";
  if (configIssues.length > 0) return "unavailable";
  if (routes.some((result) => result.status === "misconfigured")) return "misconfigured";
  if (hasMissingRoute) {
    // A single working model with no backup (e.g. the Ollama Cloud fallback)
    // is degraded, not dead. checkCandidate never emits status "unavailable"
    // itself — only the synthetic missing-slot entries below carry it — so
    // anything else keeps "unavailable".
    const okCount = routes.filter((result) => result.status === "ok").length;
    const restSynthetic = routes
      .filter((result) => result.status !== "ok")
      .every((result) => result.status === "unavailable");
    if (okCount > 0 && restSynthetic) return "degraded";
    return "unavailable";
  }
  const required = routes.filter((result) => result.status !== "misconfigured");
  if (required.length > 0 && required.every((result) => result.status === "ok")) return "ready";
  if (required.some((result) => result.status === "ok")) return "degraded";
  return "unavailable";
}

/**
 * Run a no-world readiness probe against the explicit primary and backup
 * candidates. This function only calls providers and returns sanitized
 * metadata; it has no access to a world, event log or persistence.
 */
export async function probeAIReadiness(router: ModelRouter | null, options?: {
  timeoutMs?: number;
  configFingerprint?: string;
  diagnostics?: (event: {
    kind: "probe";
    category: string;
    outcome: string;
    provider: string;
    model: string;
    probeCategory: RouteProbeCategory;
    phase: string;
    attempt: number;
    durationMs: number;
    timeoutMs: number;
    priority: "interactive";
    httpStatus?: number;
    providerCode?: string;
    contractCode?: string;
    actualModel?: string;
    correlationId?: string;
  }) => void;
  correlationId?: string;
  selectionReport?: LiveModelSelectionReport;
}): Promise<AIReadinessReport> {
  const startedAt = performance.now();
  const timeoutMs = Math.max(1, Math.floor(options?.timeoutMs ?? PROBE_TIMEOUT_MS));
  const checkedAt = new Date().toISOString();
  const failedRouteStatus = { interpret: "failed", narrate: "failed" } as const;
  if (!router) {
    return {
      status: options?.selectionReport?.status === "unavailable" ? "unavailable" : "misconfigured",
      checkedAt,
      durationMs: Math.round(performance.now() - startedAt),
      configFingerprint: routerFingerprint(null, options?.configFingerprint),
      ...(options?.selectionReport?.activeModel ? { activeModel: options.selectionReport.activeModel } : {}),
      ...(options?.selectionReport?.backupModel ? { backupModel: options.selectionReport.backupModel } : {}),
      ...(options?.selectionReport ? { excludedModels: options.selectionReport.excluded } : {}),
      ...(options?.selectionReport ? { modelSelection: options.selectionReport } : {}),
      routeStatus: { ...failedRouteStatus },
      playable: false,
      routes: { interpret: [], narrate: [] },
    };
  }
  const routeResults: { interpret: RouteProbeResult[]; narrate: RouteProbeResult[] } = { interpret: [], narrate: [] };
  for (const route of ["interpret", "narrate"] as const) {
    const candidates = routeCandidates(router, route).filter((candidate) => candidate.tier !== "free_emergency").slice(0, 2);
    const missing = candidates.length < 2;
    const results = await Promise.all(candidates.map((candidate) => checkCandidate(router, route, candidate, timeoutMs)));
    routeResults[route].push(...results);
    for (const result of results) {
      try {
        options?.diagnostics?.({
          kind: "probe",
          category: route,
          outcome: result.status,
          provider: result.provider,
          model: result.model,
          probeCategory: result.category,
          phase: result.phase,
          attempt: 1,
          durationMs: result.latencyMs,
          timeoutMs,
          priority: "interactive",
          ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
          ...(result.providerCode !== undefined ? { providerCode: result.providerCode } : {}),
          ...(result.contractCode !== undefined ? { contractCode: result.contractCode } : {}),
          ...(result.actualModel !== undefined ? { actualModel: result.actualModel } : {}),
          ...(options?.correlationId ? { correlationId: options.correlationId } : {}),
        });
      } catch { /* diagnostics are best effort */ }
    }
    if (missing) {
      routeResults[route].push({
        route,
        provider: candidates[0]?.provider ?? "opencode_zen",
        model: candidates[0]?.model ?? "",
        status: "unavailable",
        category: "configuration",
        phase: "configuration",
        latencyMs: 0,
      });
    }
  }
  const all = [...routeResults.interpret, ...routeResults.narrate];
  const routeStatus = summarizeStatus(
    all,
    routeResults.interpret.length < 2 || routeResults.narrate.length < 2,
    criticalRouteConfigIssues(),
  );
  // Live route results own the status. A stale startup selection must never
  // mask a live total failure (e.g. degraded startup + now-dead routes must
  // report unavailable). The selection report only contributes metadata below.
  const status = options?.selectionReport?.status === "misconfigured" && routeStatus !== "misconfigured"
    ? "misconfigured"
    : routeStatus;
  const routeOk = (results: readonly RouteProbeResult[]): boolean =>
    results.some((result) => result.status === "ok");
  const routeStatusBlock = {
    interpret: routeOk(routeResults.interpret) ? "ok" : "failed",
    narrate: routeOk(routeResults.narrate) ? "ok" : "failed",
  } as const;
  const playable = routeStatusBlock.interpret === "ok" && routeStatusBlock.narrate === "ok";
  return {
    status,
    checkedAt,
    durationMs: Math.round(performance.now() - startedAt),
    configFingerprint: routerFingerprint(router, options?.configFingerprint),
    ...(options?.selectionReport?.activeModel ? { activeModel: options.selectionReport.activeModel } : {}),
    ...(options?.selectionReport?.backupModel ? { backupModel: options.selectionReport.backupModel } : {}),
    ...(options?.selectionReport ? { excludedModels: options.selectionReport.excluded } : {}),
    ...(options?.selectionReport ? { modelSelection: options.selectionReport } : {}),
    routeStatus: { ...routeStatusBlock },
    playable,
    routes: { interpret: routeResults.interpret, narrate: routeResults.narrate },
  };
}
