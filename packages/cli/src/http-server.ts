import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createMultiWorldStore, type MultiWorldStore } from "./persistence/index.js";
import { WorldRuntimeManager } from "./runtime/index.js";
import { createLiveRouterConfiguration } from "./runtime/router-factory.js";
import { resolveRefreshIntervalMs } from "./runtime/discovery-refresh.js";
import { AIDiscoveryCoordinator } from "./admin/ai-discovery-coordinator.js";
import { readJsonBody } from "./http-body.js";
import {
  handleWorlds,
  handleContinue,
  handleCharacterPresets,
  handleNewGameOptions,
  handleNewGamePrologue,
  handleWorldTemplates,
  handleCreateWorld,
} from "./http/catalog-handlers.js";
import {
  handleWorldState,
  handleWorldCommand,
  handleWorldWait,
  handleOfflineCommand,
  handleWorldJournal,
  handleWorldCommandReceipt,
  handleWorldDiscoveries,
  handleWorldGuidance,
  handleWorldNarrative,
  handleWorldNarrativeLLM,
  handleWorldEvents,
  handleWorldGameShell,
  handleWorldBeliefModel,
  handleObserverSession,
  handleObserverThreads,
  handleWorldPresence,
  handleWorldMap,
  mapDetailIsAvailable,
  handlePresenceAcknowledge,
} from "./http/world-handlers.js";
import { LEGACY_WORLD_ID } from "./persistence/types.js";
import { getMapDetailAsset } from "./http/map-detail-catalog.js";
import { ProviderRequestError, type ModelRouter, type NarrationDiagnosticSink } from "@skald/world";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const PUBLIC_DIR = resolve(__dirname, "../public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".json": "application/json; charset=utf-8",
};

const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'";

export interface ServerApp {
  store: MultiWorldStore;
  runtimes: WorldRuntimeManager;
}

function secHeaders(corsOrigin?: string): Record<string, string> {
  const h: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": CSP,
    "Cache-Control": "no-store",
  };
  if (corsOrigin) h["Access-Control-Allow-Origin"] = corsOrigin;
  return h;
}

export interface StartedServer {
  readonly app: ServerApp;
  readonly server: Server;
  readonly url: string;
  close(): Promise<void>;
}

function serveStatic(pathname: string, res: ServerResponse, corsOrigin?: string): void {
  const safePath = pathname.replace(/\.\./g, "");
  const filePath = resolve(PUBLIC_DIR, safePath.startsWith("/") ? safePath.slice(1) : safePath);
  if (!filePath.startsWith(PUBLIC_DIR) || !existsSync(filePath)) {
    res.writeHead(404, secHeaders(corsOrigin));
    res.end("Not Found");
    return;
  }
  const ext = extname(filePath);
  res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream", ...secHeaders(corsOrigin) });
  res.end(readFileSync(filePath));
}

function parseContentType(raw: string | undefined): string {
  if (!raw) return "";
  return raw.split(";")[0]!.trim().toLowerCase();
}

function writeJson(res: ServerResponse, statusCode: number, data: unknown, corsOrigin?: string): void {
  res.writeHead(statusCode, { "Content-Type": "application/json", ...secHeaders(corsOrigin) });
  res.end(JSON.stringify(data));
}

function writeError(res: ServerResponse, statusCode: number, code: string, message: string, corsOrigin?: string): void {
  writeJson(res, statusCode, { ok: false, error: { code, message } }, corsOrigin);
}

const WORLD_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

function validateWorldId(id: string): boolean {
  return WORLD_ID_RE.test(id);
}

export function isLoopbackRequest(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress?.toLowerCase() ?? "";
  return address === "127.0.0.1"
    || address === "::1"
    || address === "::ffff:127.0.0.1"
    || address === "0:0:0:0:0:ffff:7f00:1";
}

type PoisonResponse = {
  readonly writableFinished?: boolean;
  readonly destroyed?: boolean;
  once(event: string, listener: () => void): unknown;
};

type PoisonSchedule = (callback: () => void, delay: number) => unknown;

export function createPoisonExitScheduler(
  exit: (code: number) => void = (code) => process.exit(code),
  schedule: PoisonSchedule = (callback, delay) => setTimeout(callback, delay),
): (res: PoisonResponse) => void {
  let scheduled = false;
  return (res) => {
    if (scheduled) return;
    scheduled = true;
    let queued = false;
    const exitAfterResponse = () => {
      if (queued) return;
      queued = true;
      schedule(() => exit(1), 0);
    };
    if (res.writableFinished || res.destroyed) exitAfterResponse();
    else {
      res.once("finish", exitAfterResponse);
      res.once("close", exitAfterResponse);
    }
  };
}

export async function startServer(options?: {
  host?: string;
  port?: number;
  dbPath?: string;
  corsOrigin?: string;
  /** Optional non-network router used by deterministic acceptance harnesses. */
  router?: ModelRouter | null;
  /** Enable legacy world-template creation only for tests/eval/admin harnesses. */
  allowLegacyWorldCreation?: boolean;
  /** Optional trusted sink for structured narration diagnostics. */
  diagnostics?: NarrationDiagnosticSink;
  /** Run live Zen catalogue discovery before accepting production requests. */
  discoverAI?: boolean;
  /** Optional discovery coordinator for deterministic admin API tests. */
  aiDiscoveryCoordinator?: AIDiscoveryCoordinator;
}): Promise<StartedServer> {
  const dbPath = options?.dbPath ?? process.env["SKALD_DB_PATH"] ?? "/home/nook/skald-data/events.sqlite";
  const store = createMultiWorldStore(dbPath);
  const discoverAI = options?.discoverAI ?? (process.env.SKALD_AI_REQUIRED === "1" && process.env.NODE_ENV !== "test");
  const routerConfiguration = options?.router === undefined && discoverAI
    ? await createLiveRouterConfiguration()
    : null;
  if (routerConfiguration?.prewarm) {
    const startedAt = Date.now();
    try {
      await routerConfiguration.prewarm();
      console.info(JSON.stringify({
        kind: "provider", category: "opencode_server_startup", outcome: "ready",
        provider: "opencode_server", durationMs: Math.max(0, Date.now() - startedAt),
      }));
    } catch (error) {
      const failure = error instanceof ProviderRequestError
        ? {
          phase: error.phase,
          ...(error.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
          ...(error.providerCode ? { providerCode: error.providerCode } : {}),
          retryable: error.retryable,
        }
        : { phase: "transport", retryable: true };
      console.warn(JSON.stringify({
        kind: "provider", category: "opencode_server_startup", outcome: "prewarm_failed",
        provider: "opencode_server", durationMs: Math.max(0, Date.now() - startedAt), ...failure,
      }));
    }
  }
  const runtimes = new WorldRuntimeManager(store, options?.router, options?.diagnostics, routerConfiguration);
  const aiDiscovery = options?.aiDiscoveryCoordinator ?? new AIDiscoveryCoordinator();
  const serverApp: ServerApp = { store, runtimes };
  // Daily live-model re-discovery keeps routing aligned with the provider
  // catalogue without restarts. It applies the fresh selection to the live
  // router (Zen-first, Ollama Cloud fallback); empty selections never empty
  // live routes (stale-while-revalidate).
  if (routerConfiguration?.selectionReport && routerConfiguration.router) {
    runtimes.startDiscoveryRefresh({
      intervalMs: resolveRefreshIntervalMs(process.env),
      onEvent: (event) => {
        console.info(`[ai-discovery] outcome=${event.outcome} status=${event.status ?? "-"} active=${event.activeModel ?? "-"} backup=${event.backupModel ?? "-"} durationMs=${event.durationMs}`);
      },
    });
  }
  const corsOrigin = options?.corsOrigin ?? process.env["SKALD_CORS_ORIGIN"] ?? "";
  const allowLegacyWorldCreation = options?.allowLegacyWorldCreation ?? process.env.NODE_ENV === "test";
  let closed = false;
  const schedulePoisonExit = process.env.NODE_ENV === "test"
    ? (_res: PoisonResponse): void => {}
    : createPoisonExitScheduler();

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const handle = (s: number, d: unknown) => writeJson(res, s, d, corsOrigin);
    const errHandle = (s: number, c: string, m: string) => writeError(res, s, c, m, corsOrigin);
    try {
      let url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      const method = req.method ?? "GET";

      if (corsOrigin && method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": corsOrigin,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Idempotency-Key",
          "Access-Control-Max-Age": "86400",
          ...secHeaders(corsOrigin),
        });
        res.end();
        return;
      }

      // Static files
      if (method === "GET") {
        if (url.pathname === "/" || url.pathname === "/index.html") { serveStatic("/index.html", res, corsOrigin); return; }
        const jsFiles = ["/app.js", "/api-client.js", "/world-api-client.js", "/offline-queue.js", "/pending-command.js", "/journal-view.js", "/ui-state.js", "/client-state.js", "/status-view.js", "/discovery-view.js", "/guidance-view.js", "/menu-view.js", "/new-game-view.js", "/new-game-state.js", "/game-shell-view.js", "/chat-feed-view.js", "/living-world-shell.js", "/dom-helpers.js", "/world-stage-view.js", "/world-sidebar-view.js", "/context-rail-view.js", "/threads-view.js", "/activity-view.js", "/causal-view.js", "/critical-check-view.js", "/turn-history-view.js", "/belief-view.js", "/known-worlds-view.js", "/presence-card-view.js", "/presence-entry-state.js", "/presence-entry-controller.js", "/presence-view.js", "/focus-view.js", "/presence-lease.js", "/presence-route.js", "/presence-exit-state.js", "/presence-exit-controller.js", "/map-view.js", "/map-presentation-view.js", "/presentation-map.js", "/map-layout.js", "/map-state.js", "/map-client.js", "/map-legend.js", "/map-accessibility.js", "/narration-poll.js", "/composer-state.js"];
        if (jsFiles.includes(url.pathname)) { serveStatic(url.pathname, res, corsOrigin); return; }
        const cssFiles = ["/tokens.css", "/styles.css", "/guidance.css", "/menu.css", "/new-game.css", "/game-shell.css", "/living-world.css", "/presence-entry.css", "/skald-aaa.css"];
        if (cssFiles.includes(url.pathname)) { serveStatic(url.pathname, res, corsOrigin); return; }
        if (url.pathname.startsWith("/assets/")) {
          // Region detail artwork is observer-scoped. Do not let a guessed
          // filename or public manifest bypass the map knowledge boundary.
          if (url.pathname === "/assets/maps/riverwatch-basin.manifest.json" || /riverwatch-basin-(central-valley|blackwood-crater|northern-pass|eastern-uplands|southern-borough)(?:\.png|\.manifest\.json)$/.test(url.pathname)) {
            res.writeHead(404, secHeaders(corsOrigin));
            res.end("Not Found");
            return;
          }
          serveStatic(url.pathname, res, corsOrigin); return;
        }
      }

      // Catalog
      if (method === "GET" && url.pathname === "/api/worlds") { const r = handleWorlds(runtimes); handle(r.statusCode, JSON.parse(r.body)); return; }
      if (method === "GET" && url.pathname === "/api/continue") { const r = handleContinue(runtimes); handle(r.statusCode, JSON.parse(r.body)); return; }
      if (method === "GET" && url.pathname === "/api/new-game/options") { const r = handleNewGameOptions(); handle(r.statusCode, JSON.parse(r.body)); return; }
      if (method === "POST" && url.pathname === "/api/new-game/prologue") { let body: unknown; try { body = await readJsonBody(req); } catch { errHandle(400, "invalid_request", "invalid body"); return; } const r = handleNewGamePrologue(body); handle(r.statusCode, JSON.parse(r.body)); return; }
      if (method === "GET" && url.pathname === "/api/character-presets") { const r = handleCharacterPresets(); handle(r.statusCode, JSON.parse(r.body)); return; }
      if (method === "GET" && url.pathname === "/api/world-templates") {
        if (!allowLegacyWorldCreation) { errHandle(404, "not_found", "world-template catalog is not part of the production API"); return; }
        const r = handleWorldTemplates(); handle(r.statusCode, JSON.parse(r.body)); return;
      }
      if (method === "GET" && url.pathname === "/api/health") {
        const poisoned = runtimes.isAnyPoisoned();
        handle(poisoned ? 503 : 200, { status: poisoned ? "poisoned" : "ok", uptimeSeconds: Math.floor(process.uptime()), persistence: "sqlite", multiWorld: true });
        return;
      }

      // Operational AI readiness is deliberately loopback-only and separate
      // from simulation liveness. It has no world route or player input.
      if (url.pathname === "/api/ops/ai-discovery") {
        if (!isLoopbackRequest(req)) { errHandle(404, "not_found", "not found"); return; }
        if (method !== "GET") { errHandle(405, "method_not_allowed", "method " + method + " not allowed"); return; }
        const snapshot = await aiDiscovery.store.snapshot();
        handle(200, {
          ok: true,
          discovery: snapshot,
          report: snapshot.latestRun?.report ?? null,
          operatorDecision: snapshot.latestDecision,
          taskEvaluation: snapshot.latestTaskEvaluation,
          servingRouteChanged: false,
        });
        return;
      }
      if (url.pathname === "/api/ops/ai-discovery/refresh") {
        if (!isLoopbackRequest(req)) { errHandle(404, "not_found", "not found"); return; }
        if (method !== "POST") { errHandle(405, "method_not_allowed", "method " + method + " not allowed"); return; }
        const idempotencyKey = req.headers["idempotency-key"];
        if (typeof idempotencyKey !== "string") {
          errHandle(400, "idempotency_key_required", "Idempotency-Key header is required"); return;
        }
        if (parseContentType(req.headers["content-type"]) !== "application/json") {
          errHandle(415, "unsupported_media_type", "Content-Type must be application/json"); return;
        }
        let body: unknown;
        try { body = await readJsonBody(req, 1024); } catch { errHandle(400, "invalid_request", "invalid body"); return; }
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0) {
          errHandle(400, "invalid_request", "manual discovery refresh does not accept player input"); return;
        }
        let reservation: { readonly created: boolean; readonly requestId: string; readonly shouldStart: boolean };
        try {
          reservation = await aiDiscovery.store.reserveManualRequest(idempotencyKey);
        } catch {
          errHandle(400, "invalid_idempotency_key", "Idempotency-Key must be 16 to 200 visible characters"); return;
        }
        if (reservation.shouldStart) void aiDiscovery.refresh("manual", reservation.requestId).catch(() => undefined);
        handle(202, {
          ok: true,
          state: reservation.created ? "accepted" : "already_requested",
          requestId: reservation.requestId,
          statusUrl: "/api/ops/ai-discovery",
        });
        return;
      }
      if (url.pathname === "/api/ops/ai-discovery/decision") {
        if (!isLoopbackRequest(req)) { errHandle(404, "not_found", "not found"); return; }
        if (method !== "POST") { errHandle(405, "method_not_allowed", "method " + method + " not allowed"); return; }
        const idempotencyKey = req.headers["idempotency-key"];
        if (typeof idempotencyKey !== "string") {
          errHandle(400, "idempotency_key_required", "Idempotency-Key header is required"); return;
        }
        if (parseContentType(req.headers["content-type"]) !== "application/json") {
          errHandle(415, "unsupported_media_type", "Content-Type must be application/json"); return;
        }
        let body: unknown;
        try { body = await readJsonBody(req, 2048); } catch { errHandle(400, "invalid_request", "invalid body"); return; }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          errHandle(400, "invalid_request", "invalid decision"); return;
        }
        const decision = body as Record<string, unknown>;
        const allowedKeys = ["runId", "reportSha256", "candidateId", "decision"];
        if (Object.keys(decision).some((key) => !allowedKeys.includes(key))
          || typeof decision.runId !== "string"
          || typeof decision.reportSha256 !== "string"
          || typeof decision.candidateId !== "string"
          || (decision.decision !== "nominate_for_task_evaluation" && decision.decision !== "reject")) {
          errHandle(400, "invalid_request", "invalid decision fields"); return;
        }
        try {
          const receipt = await aiDiscovery.store.recordDecision({
            runId: decision.runId,
            reportSha256: decision.reportSha256,
            candidateId: decision.candidateId,
            decision: decision.decision,
            idempotencyKey,
          });
          const taskEvaluation = receipt.decision === "nominate_for_task_evaluation"
            ? await aiDiscovery.startTaskEvaluation(receipt)
            : null;
          handle(receipt.decision === "nominate_for_task_evaluation" ? 202 : 201, {
            ok: true,
            decision: receipt,
            taskEvaluation,
            servingRouteChanged: false,
            nextStep: receipt.decision === "nominate_for_task_evaluation" ? "poll_task_evaluation" : "none",
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          const status = message === "discovery evidence mismatch"
            || message === "discovery evidence is stale"
            || message === "task evaluation evidence is stale"
            || message === "decision idempotency conflict"
            || message === "decision request already in progress" ? 409 : 400;
          errHandle(status, status === 409 ? "stale_discovery_evidence" : "decision_rejected", status === 409 ? "discovery evidence is stale or invalid" : "candidate is not eligible for this decision");
        }
        return;
      }
      if (url.pathname === "/api/ops/ai-probe") {
        if (!isLoopbackRequest(req)) { errHandle(404, "not_found", "not found"); return; }
        if (method !== "POST") { errHandle(405, "method_not_allowed", `method ${method} not allowed`); return; }
        let body: unknown = undefined;
        const contentLength = Number(req.headers["content-length"] ?? 0);
        const transferEncoding = req.headers["transfer-encoding"];
        const hasChunkedBody = typeof transferEncoding === "string" && transferEncoding.length > 0;
        if (contentLength > 0 || hasChunkedBody) {
          if (parseContentType(req.headers["content-type"]) !== "application/json") {
            errHandle(415, "unsupported_media_type", "Content-Type must be application/json"); return;
          }
          try { body = await readJsonBody(req); } catch { errHandle(400, "invalid_request", "invalid body"); return; }
        }
        if (body !== undefined && (!body || typeof body !== "object" || Object.keys(body as object).length > 0)) {
          errHandle(400, "invalid_request", "AI probe does not accept input"); return;
        }
        const report = await runtimes.aiReadiness();
        handle(report.status === "ready" ? 200 : 503, { ok: report.status === "ready", readiness: report });
        return;
      }
      if (url.pathname === "/api/ops/intent-probe") {
        if (!isLoopbackRequest(req)) { errHandle(404, "not_found", "not found"); return; }
        if (method !== "POST") { errHandle(405, "method_not_allowed", `method ${method} not allowed`); return; }
        const report = await runtimes.liveIntentContract();
        handle(report.pass ? 200 : 503, { ok: report.pass, contract: report });
        return;
      }
      if (url.pathname === "/api/ops/ai-readiness") {
        if (!isLoopbackRequest(req)) { errHandle(404, "not_found", "not found"); return; }
        if (method !== "GET") { errHandle(405, "method_not_allowed", `method ${method} not allowed`); return; }
        const report = runtimes.cachedAIReadiness();
        handle(report?.status === "ready" ? 200 : 503, { ok: report?.status === "ready", readiness: report });
        return;
      }

      // POST /api/worlds — create new world (before unscoped mapping)
      if (method === "POST" && url.pathname === "/api/worlds") {
        if (parseContentType(req.headers["content-type"]) !== "application/json") { errHandle(415, "unsupported_media_type", "Content-Type must be application/json"); return; }
        let body: unknown;
        try { body = await readJsonBody(req); } catch (err) {
          errHandle((err as any)?.message?.includes("too large") ? 413 : 400, "invalid_request", "invalid body"); return;
        }
        const idempotencyHeader = req.headers["idempotency-key"];
        const r = await handleCreateWorld(runtimes, body, { idempotencyKey: typeof idempotencyHeader === "string" ? idempotencyHeader : undefined, allowLegacy: allowLegacyWorldCreation });
        handle(r.statusCode, JSON.parse(r.body)); return;
      }

      // Mapping from unscoped paths to world-scoped sub-paths
      const defaultWorldId = store.getPrimaryWorldId() ?? LEGACY_WORLD_ID;
      const UNSCoped_PATH: Record<string, string> = {
        "/api/state": "/state", "/api/command": "/command", "/api/wait": "/wait",
        "/api/narrative": "/narrative", "/api/narrative-llm": "/narrative-llm",
        "/api/journal": "/journal", "/api/discoveries": "/discoveries",
        "/api/guidance": "/guidance", "/api/beliefs": "/beliefs", "/api/events": "/events",
      };
      const scopedSub = UNSCoped_PATH[url.pathname];
      if (scopedSub) {
        const newPath = `/api/worlds/${defaultWorldId}${scopedSub}`;
        url = new URL(newPath + url.search, `http://${req.headers.host ?? "localhost"}`);
      }

      // 405 for catalog GET-only endpoints with wrong method
      const catalogGets = ["/api/worlds", "/api/new-game/options", "/api/new-game/prologue", "/api/character-presets", "/api/world-templates", "/api/continue"];
      if (method !== "GET" && catalogGets.includes(url.pathname)) {
        errHandle(405, "method_not_allowed", `method ${method} not allowed`); return;
      }

      // World-scoped
      const m = url.pathname.match(/^\/api\/worlds\/([^/]+)(\/.*)?$/);
      if (m) {
        const worldId = m[1]!;
        const sub = m[2] ?? "";
        if (!validateWorldId(worldId)) { errHandle(400, "invalid_world_id", "world ID must be 1-128 chars"); return; }

        const successorWorldId = store.getWorldSuccessor(worldId);
        if (successorWorldId) {
          handle(410, { ok: false, error: { code: "world_superseded", message: "world has been superseded", replacementWorldId: successorWorldId } });
          return;
        }

        let runtime;
        try { runtime = await runtimes.get(worldId); } catch (err: any) {
          const status = err?.statusCode === 404 || err?.statusCode === 409 ? err.statusCode : 500;
          if (status === 500) console.error(`[runtime-load-error] world="${worldId}"`, err);
          errHandle(status, status === 500 ? "internal_error" : "world_not_found", status === 500 ? "internal error" : err.message); return;
        }

        if (method === "GET") {
          if (sub === "/state" || sub === "") { const r = handleWorldState(runtime); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/journal") { const r = handleWorldJournal(runtime, url); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/command-receipt") { const r = handleWorldCommandReceipt(runtime, url); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/discoveries") { const r = handleWorldDiscoveries(runtime); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/guidance") { const r = handleWorldGuidance(runtime); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/narrative") { const r = handleWorldNarrative(runtime); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/narrative-llm") { const r = await handleWorldNarrativeLLM(runtime, url); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/events") { const r = handleWorldEvents(runtime, url); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/game-shell") { const r = handleWorldGameShell(runtime, worldId); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/beliefs") { const r = handleWorldBeliefModel(runtime); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/observer-session") { const r = handleObserverSession(runtime, worldId); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/presence") { const r = handleWorldPresence(runtime, worldId); handle(r.statusCode, JSON.parse(r.body)); return; }
          if (sub === "/map") { const r = handleWorldMap(runtime); handle(r.statusCode, JSON.parse(r.body)); return; }
          const detailMatch = sub.match(/^\/map-details\/([^/]+)$/);
          if (detailMatch) {
            const asset = getMapDetailAsset(detailMatch[1]!);
            if (!asset || !mapDetailIsAvailable(runtime, asset.id)) {
              errHandle(404, "map_detail_locked", "map detail is not available to this observer"); return;
            }
            serveStatic(asset.src, res, corsOrigin); return;
          }
          if (sub === "/observer-threads") { const r = handleObserverThreads(runtime, worldId); handle(r.statusCode, JSON.parse(r.body)); return; }
        }

        if (method === "POST") {
          if (sub === "/command" || sub === "/wait") {
            if (parseContentType(req.headers["content-type"]) !== "application/json") {
              errHandle(415, "unsupported_media_type", "Content-Type must be application/json"); return;
            }
            let body: unknown;
            try { body = await readJsonBody(req); } catch (err) {
              errHandle((err as any)?.message?.includes("too large") ? 413 : 400, "invalid_request", "invalid body"); return;
            }
            const handler = sub === "/wait" ? handleWorldWait : handleWorldCommand;
            const r = await handler(runtime, body);
            handle(r.statusCode, JSON.parse(r.body)); return;
          }
          if (sub === "/presence/acknowledge") {
            if (parseContentType(req.headers["content-type"]) !== "application/json") {
              errHandle(415, "unsupported_media_type", "Content-Type must be application/json"); return;
            }
            let body: unknown;
            try { body = await readJsonBody(req); } catch (err) {
              errHandle((err as any)?.message?.includes("too large") ? 413 : 400, "invalid_request", "invalid body"); return;
            }
            const r = await handlePresenceAcknowledge(runtime, worldId, body);
            handle(r.statusCode, JSON.parse(r.body)); return;
          }
          if (sub === "/offline-command") {
            if (parseContentType(req.headers["content-type"]) !== "application/json") {
              errHandle(415, "unsupported_media_type", "Content-Type must be application/json"); return;
            }
            let body: unknown;
            try { body = await readJsonBody(req); } catch (err) {
              errHandle((err as any)?.message?.includes("too large") ? 413 : 400, "invalid_request", "invalid body"); return;
            }
            const r = await handleOfflineCommand(runtime, body);
            handle(r.statusCode, JSON.parse(r.body)); return;
          }
        }

        // Known sub-path but wrong method → 405
        const knownGetSubs = ["/state", "", "/journal", "/command-receipt", "/discoveries", "/guidance", "/beliefs", "/narrative", "/narrative-llm", "/events", "/game-shell", "/observer-session", "/presence", "/map", "/observer-threads"];
        const knownPostSubs = ["/command", "/wait", "/presence/acknowledge", "/offline-command"];
        if (knownGetSubs.includes(sub) && method !== "GET") { errHandle(405, "method_not_allowed", `method ${method} not allowed`); return; }
        if (knownPostSubs.includes(sub) && method !== "POST") { errHandle(405, "method_not_allowed", `method ${method} not allowed`); return; }
      }

      errHandle(404, "not_found", "not found");
    } catch (err) {
      console.error("[http-error]", err);
      errHandle(500, "internal_error", "internal error");
    } finally {
      if (runtimes.isAnyPoisoned()) schedulePoisonExit(res);
    }
  });

  return new Promise<StartedServer>((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(options?.port ?? 0, options?.host ?? "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolvePromise({
        app: serverApp,
        server,
        url: `http://${options?.host ?? "127.0.0.1"}:${port}`,
        close: () => new Promise((res, reject) => {
          if (closed) { res(); return; }
          closed = true;
          server.close(() => {
            void runtimes.close().then(() => {
              store.close();
              res();
            }, (error: unknown) => {
              store.close();
              reject(error);
            });
          });
        }),
      });
    });
  });
}
