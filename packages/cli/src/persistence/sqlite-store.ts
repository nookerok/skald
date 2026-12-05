import { mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { createRequire } from "node:module";
const _require = createRequire(import.meta.url);
import type { DomainEvent } from "@skald/event-bus";
import type { ObserverCheckpoint, TurnNarration } from "@skald/world";
import { narrationKey } from "@skald/world";
import { migrateV10ToV11, migrateV11ToV12, migrateV12ToV13, migrateV13ToV14, migrateV14ToV15, migrateV9ToV10 } from "./migrations.js";
import { configureDatabase, execSchemaV9 } from "./schema.js";
import { migrateV1ToV2, migrateV2ToV3, migrateV3ToV4, migrateV4ToV5, migrateV5ToV6, migrateV6ToV7, migrateV7ToV8, migrateV8ToV9, validateUserVersion, verifyIntegrity } from "./migrations.js";
import { LEGACY_WORLD_ID, type WorldId, type WorldRecord } from "./types.js";
import type { ConversationTurn, ConversationTurnDraft, ConversationTurnRecord } from "../conversation/types.js";
import { parseConversationMemoryMetadata, serializeConversationMemoryMetadata } from "../conversation/types.js";

export type { ConversationTurn, ConversationTurnDraft, ConversationTurnRecord };

export interface CommitOptions {
  readonly idempotencyKey: string | undefined;
  readonly requestKind: "command" | "wait" | undefined;
  readonly correlationId: string | undefined;
  readonly requestHash?: string | undefined;
  readonly worldTimeBefore?: number | undefined;
  readonly worldTimeAfter?: number | undefined;
  readonly conversationTurn?: ConversationTurnDraft | undefined;
}

export interface CharacterProfileRecord {
  display_name: string;
  wound: string;
  promise: string;
  principle: string;
  background_id: string | null;
}

export interface MultiWorldStore {
  loadEvents(worldId: WorldId): DomainEvent[];
  loadProcessedKeys(worldId: WorldId): Set<string>;
  hasProcessedKey(worldId: WorldId, key: string): boolean;
  /**
   * Durable command identity for lost-envelope recovery. Tick-only commands
   * (`wait`/`advance`) have no conversation turn. Their event IDs bound the
   * committed batch independently of timestamps or later processed requests.
   */
  getProcessedRequest(
    worldId: WorldId,
    key: string,
  ): {
    requestKind: string;
    correlationId: string;
    requestHash: string | null;
    worldTimeBefore: number | null;
    worldTimeAfter: number | null;
    firstEventId: string | null;
    lastEventId: string | null;
  } | null;
  commitBatch(worldId: WorldId, events: readonly DomainEvent[], options?: CommitOptions): void;
  listWorlds(): WorldRecord[];
  getWorldRecord(worldId: WorldId): WorldRecord | null;
  getPrimaryWorldId(): WorldId | null;
  getWorldSuccessor(worldId: WorldId): WorldId | null;
  setPrimaryWorld(worldId: WorldId): void;
  recordWorldSuccession(params: { fromWorldId: WorldId; toWorldId: WorldId; reason: string }): void;
  setWorldStatus(worldId: WorldId, status: WorldRecord["status"]): void;
  getCharacterProfile(characterId: string): CharacterProfileRecord | null;
  createWorld(params: CreateWorldParams): CreateWorldResult;
  createWorldAndPromote(params: CreateWorldParams, succession: { fromWorldId: WorldId; reason: string }): CreateWorldResult;
  getObserverCheckpoint(worldId: WorldId, observerId: "player"): ObserverCheckpoint | null;
  acknowledgeObserverCheckpoint(
    params: AcknowledgeObserverCheckpointParams,
  ): AcknowledgeObserverCheckpointResult;
  /** Idempotency replay lookup: the original result of a processed acknowledge. */
  getAcknowledgeReplay(
    worldId: WorldId,
    idempotencyKey: string,
  ): { requestHash: string; result: AcknowledgeObserverCheckpointResult } | null;
  /**
   * Saved idempotent response envelope (plan_9 §5): the original status code
   * plus the full response DTO of a processed command/wait/offline request.
   * The turn id, correlation and world times travel inside the saved DTO.
   */
  getCommandReplay(
    worldId: WorldId,
    idempotencyKey: string,
  ): { requestHash: string; statusCode: number; responseBody: string } | null;
  /** First write wins: replays never overwrite the original envelope. */
  saveCommandReplay(
    worldId: WorldId,
    idempotencyKey: string,
    requestHash: string,
    statusCode: number,
    responseBody: string,
  ): void;
  /** Persist one turn's non-authoritative literary narration (read-side). */
  saveTurnNarration(worldId: WorldId, worldTime: number, narration: TurnNarration, correlationId?: string): void;
  /** All stored narrations for a world, keyed by turn worldTime. Idempotent. */
  getTurnNarrations(worldId: WorldId): Map<number | string, TurnNarration>;
  /** Record a conversation turn (idempotent by world_id + idempotency_key). */
  recordConversationTurn(turn: ConversationTurnDraft): ConversationTurnRecord;
  /** Replay-safe lookup: returns the original turn + requestHash for a given idempotency key. */
  getConversationTurnReplay(worldId: WorldId, idempotencyKey: string): { requestHash: string; turn: ConversationTurnRecord } | null;
  /** Get a single conversation turn by idempotency key. */
  getConversationTurn(worldId: WorldId, idempotencyKey: string): ConversationTurnRecord | null;
  /** Get a single conversation turn by its stable sequence. */
  getConversationTurnBySeq(worldId: WorldId, turnSeq: number): ConversationTurnRecord | null;
  /** List conversation turns for a world, ordered by turn_seq ASC. */
  listConversationTurns(worldId: WorldId, opts?: { limit?: number; beforeTurnSeq?: number }): ConversationTurnRecord[];
  /**
   * List the most recent conversation turns, returned oldest-first.
   * Unlike listConversationTurns with limit (which returns the oldest rows),
   * this selects the newest rows first and re-orders them ASC for the caller.
   */
  listRecentConversationTurns(worldId: WorldId, opts?: { limit?: number; beforeTurnSeq?: number }): ConversationTurnRecord[];
  close(): void;
}

export interface CreateWorldParams {
  readonly worldId: WorldId;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly saveLabel: string;
  readonly characterName: string;
  readonly backgroundId?: string | undefined;
  readonly characterPresetId: string;
  readonly worldTemplateId: string;
  readonly entrypointId?: string | undefined;
  readonly characterWound: string;
  readonly characterPromise: string;
  readonly characterPrinciple: string;
  readonly characterProfileVersion: number;
  readonly bootstrapEvents: readonly DomainEvent[];
}

export interface CreateWorldResult {
  created: boolean;
  worldRecord: WorldRecord;
}

export interface AcknowledgeObserverCheckpointParams {
  readonly worldId: WorldId;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly correlationId: string;
  readonly observerId: "player";
  readonly lastPresenceWorldTime: number;
  readonly lastPresenceEventNumber: number;
  readonly beliefRevision: number;
}

export interface AcknowledgeObserverCheckpointResult {
  /** Whether the checkpoint row changed (same revision converges to false). */
  readonly changed: boolean;
  readonly checkpoint: ObserverCheckpoint;
}

interface SqliteHandle {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number };
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown | undefined;
  };
  close(): void;
}

function validateEvent(raw: unknown, index: number): DomainEvent {
  if (!raw || typeof raw !== "object") throw new Error(`event ${index}: not an object`);
  const e = raw as Record<string, unknown>;
  if (typeof e.event_id !== "string") throw new Error(`event ${index}: missing event_id`);
  if (typeof e.type !== "string") throw new Error(`event ${index}: missing type`);
  if (typeof e.schema_version !== "number") throw new Error(`event ${index}: missing schema_version`);
  if (typeof e.timestamp !== "number" || !Number.isSafeInteger(e.timestamp))
    throw new Error(`event ${index}: invalid timestamp`);
  if (typeof e.correlation_id !== "string") throw new Error(`event ${index}: missing correlation_id`);
  let payload: unknown;
  try { payload = JSON.parse(e.payload_json as string); } catch { throw new Error(`event ${index}: invalid payload JSON`); }
  return {
    eventId: e.event_id as string,
    type: e.type as string,
    schemaVersion: e.schema_version as number,
    payload,
    timestamp: e.timestamp as number,
    correlationId: e.correlation_id as string,
    causationId: (e.causation_id as string | null) ?? null,
  };
}

export class DuplicateRequestError extends Error {
  readonly idempotencyKey: string;
  constructor(key: string) {
    super(`Duplicate request: ${key}`);
    this.name = "DuplicateRequestError";
    this.idempotencyKey = key;
  }
}

export function createMultiWorldStore(dbPath: string): MultiWorldStore {
  const dir = dirname(dbPath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  let DatabaseSync: any;
  try {
    DatabaseSync = (_require("node:sqlite") as any).DatabaseSync;
  } catch {
    throw new Error("node:sqlite is not available. Node.js 22.23.1+ required.");
  }
  const db = new DatabaseSync(dbPath) as SqliteHandle;
  configureDatabase(db);

  // Version-aware open
  const versionAction = validateUserVersion(db);

  if (versionAction === "fresh") {
    execSchemaV9(db);
    // Create legacy world record so FK constraints are satisfied
    db.prepare(
      "INSERT OR IGNORE INTO worlds (world_id, save_label, template_id, entrypoint_id, character_id, character_name_snapshot, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(LEGACY_WORLD_ID, "Первый мир", "legacy", null, null, null, "active", 0);
  } else if (versionAction === "migrate") {
    verifyIntegrity(db);
    const result = migrateV1ToV2(db);
    console.log(`[persistence] migrated v1→v2: ${result.eventCount} events, digest=${result.digestAfter.slice(0, 12)}`);
    verifyIntegrity(db);
    // Chain to v3 and v4
    migrateV2ToV3(db);
    console.log(`[persistence] migrated v2→v3: world_creation_requests table added`);
    migrateV3ToV4(db);
    console.log(`[persistence] migrated v3→v4: observer_checkpoints table added`);
    migrateV4ToV5(db);
    console.log(`[persistence] migrated v4→v5: turn_narrations table added`);
    migrateV5ToV6(db);
    console.log(`[persistence] migrated v5→v6: world entrypoints and successions added`);
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    console.log("[persistence] migrated v6->v7->v8->v9: conversation_turns table added");
  } else if (versionAction === "migrateV3") {
    verifyIntegrity(db);
    migrateV2ToV3(db);
    console.log(`[persistence] migrated v2→v3: world_creation_requests table added`);
    migrateV3ToV4(db);
    console.log(`[persistence] migrated v3→v4: observer_checkpoints table added`);
    migrateV4ToV5(db);
    console.log(`[persistence] migrated v4→v5: turn_narrations table added`);
    migrateV5ToV6(db);
    console.log(`[persistence] migrated v5→v6: world entrypoints and successions added`);
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    console.log("[persistence] migrated v6->v7->v8->v9: conversation_turns table added");
  } else if (versionAction === "migrateV4") {
    verifyIntegrity(db);
    migrateV3ToV4(db);
    console.log(`[persistence] migrated v3→v4: observer_checkpoints table added`);
    migrateV4ToV5(db);
    console.log(`[persistence] migrated v4→v5: turn_narrations table added`);
    migrateV5ToV6(db);
    console.log(`[persistence] migrated v5→v6: world entrypoints and successions added`);
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    console.log("[persistence] migrated v6->v7->v8->v9: conversation_turns table added");
  } else if (versionAction === "migrateV5") {
    verifyIntegrity(db);
    migrateV4ToV5(db);
    console.log(`[persistence] migrated v4→v5: turn_narrations table added`);
    migrateV5ToV6(db);
    console.log(`[persistence] migrated v5→v6: world entrypoints and successions added`);
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    console.log("[persistence] migrated v6->v7->v8->v9: conversation_turns table added");
  } else if (versionAction === "migrateV6") {
    verifyIntegrity(db);
    migrateV5ToV6(db);
    console.log(`[persistence] migrated v5→v6: world entrypoints and successions added`);
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    console.log("[persistence] migrated v6->v7->v8->v9: conversation_turns table added");
  } else if (versionAction === "migrateV7") {
    migrateV6ToV7(db);
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    console.log("[persistence] migrated v6->v7->v8->v9: conversation_turns table added");
  } else if (versionAction === "migrateV8") {
    migrateV7ToV8(db);
    migrateV8ToV9(db);
    console.log("[persistence] migrated v7->v8->v9: conversation_turns table added");
  } else if (versionAction === "migrateV9") {
    migrateV8ToV9(db);
    console.log("[persistence] migrated v8->v9: conversation_turns table added");
  } else if (versionAction === "migrateV11") {
    migrateV10ToV11(db);
    console.log("[persistence] migrated v10->v11: conversation turn classes widened");
  } else if (versionAction === "migrateV12") {
    migrateV11ToV12(db);
    console.log("[persistence] migrated v11->v12: conversation memory metadata column added");
  } else if (versionAction === "migrateV13") {
    migrateV12ToV13(db);
    console.log("[persistence] migrated v12->v13: command response envelopes added");
  } else if (versionAction === "migrateV14") {
    migrateV13ToV14(db);
    console.log("[persistence] migrated v13->v14: durable command identity columns added");
  } else {
    // Already v10+ — verify
    verifyIntegrity(db);
  }

  // All supported older paths converge at v9 before the read-side identity migration.
  if ((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version === 9) {
    migrateV9ToV10(db);
  }
  // Speech/mixed/meta turn classes arrive without touching stored rows.
  if ((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version === 10) {
    migrateV10ToV11(db);
    console.log("[persistence] migrated v10->v11: conversation turn classes widened");
  }
  // Transcript-memory metadata arrives as a nullable column; old rows stay NULL.
  if ((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version === 11) {
    migrateV11ToV12(db);
    console.log("[persistence] migrated v11->v12: conversation memory metadata column added");
  }
  // Saved idempotent response envelopes arrive as an empty table; old keys
  // keep the legacy conversation-turn fallback until recorded here.
  if ((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version === 12) {
    migrateV12ToV13(db);
    console.log("[persistence] migrated v12->v13: command response envelopes added");
  }
  if ((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version === 13) {
    migrateV13ToV14(db);
    console.log("[persistence] migrated v13->v14: durable command identity columns added");
  }
  if ((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version === 14) {
    migrateV14ToV15(db);
    console.log("[persistence] migrated v14->v15: exact command batch boundaries added");
  }

  // Prepared statements
  const loadEvents = db.prepare("SELECT * FROM events WHERE world_id = ? ORDER BY seq ASC");
  const loadKeys = db.prepare("SELECT idempotency_key FROM processed_requests WHERE world_id = ?");
  const checkKey = db.prepare("SELECT 1 FROM processed_requests WHERE world_id = ? AND idempotency_key = ?");
  const getProcessedRequestRow = db.prepare(
    "SELECT request_kind, correlation_id, request_hash, world_time_before, world_time_after, first_event_id, last_event_id FROM processed_requests WHERE world_id = ? AND idempotency_key = ?",
  );
  const insertEvent = db.prepare(
    "INSERT INTO events (world_id, event_id, type, schema_version, payload_json, timestamp, causation_id, correlation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const insertKey = db.prepare(
    "INSERT INTO processed_requests (world_id, idempotency_key, request_kind, correlation_id, request_hash, world_time_before, world_time_after, first_event_id, last_event_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const updateLastPlayed = db.prepare(
    "UPDATE worlds SET last_played_at = ? WHERE world_id = ?",
  );
  const listWorlds = db.prepare(
    "SELECT w.world_id, w.save_label, w.template_id, w.entrypoint_id, w.character_id, w.character_name_snapshot, w.status, w.created_at, w.last_played_at, (SELECT MAX(timestamp) FROM events WHERE world_id = w.world_id) AS world_time, (SELECT world_id FROM world_entrypoints WHERE entrypoint = 'primary') AS primary_world_id, (SELECT to_world_id FROM world_successions WHERE from_world_id = w.world_id) AS successor_world_id FROM worlds w ORDER BY CASE WHEN w.world_id = (SELECT world_id FROM world_entrypoints WHERE entrypoint = 'primary') THEN 0 ELSE 1 END, w.last_played_at DESC NULLS LAST, w.created_at DESC",
  );
  const getWorld = db.prepare(
    "SELECT w.world_id, w.save_label, w.template_id, w.entrypoint_id, w.character_id, w.character_name_snapshot, w.status, w.created_at, w.last_played_at, (SELECT MAX(timestamp) FROM events WHERE world_id = w.world_id) AS world_time, (SELECT world_id FROM world_entrypoints WHERE entrypoint = 'primary') AS primary_world_id, (SELECT to_world_id FROM world_successions WHERE from_world_id = w.world_id) AS successor_world_id FROM worlds w WHERE w.world_id = ?",
  );
  const getPrimary = db.prepare("SELECT world_id FROM world_entrypoints WHERE entrypoint = 'primary'");
  const getSuccessor = db.prepare("SELECT to_world_id FROM world_successions WHERE from_world_id = ?");
  const getCheckpoint = db.prepare(
    "SELECT world_id, observer_id, last_presence_world_time, last_presence_event_number, belief_revision, updated_at FROM observer_checkpoints WHERE world_id = ? AND observer_id = ?",
  );
  const checkAcknowledgeKey = db.prepare(
    "SELECT 1 FROM processed_requests WHERE world_id = ? AND idempotency_key = ?",
  );
  const getAcknowledgeRequest = db.prepare(
    "SELECT world_id, idempotency_key, request_hash, changed, last_presence_world_time, last_presence_event_number, belief_revision, updated_at FROM acknowledge_requests WHERE world_id = ? AND idempotency_key = ?",
  );
  const getCommandResponse = db.prepare(
    "SELECT request_hash, status_code, response_body FROM command_responses WHERE world_id = ? AND idempotency_key = ?",
  );
  const insertCommandResponse = db.prepare(
    "INSERT OR IGNORE INTO command_responses (world_id, idempotency_key, request_hash, status_code, response_body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const insertAcknowledgeRequest = db.prepare(
    "INSERT INTO acknowledge_requests (world_id, idempotency_key, request_hash, correlation_id, changed, last_presence_world_time, last_presence_event_number, belief_revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const upsertTurnNarration = db.prepare(
    "INSERT INTO turn_narrations (world_id, world_time, text, model, used_fallback, latency_ms, correlation_id) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(world_id, world_time, correlation_id) DO UPDATE SET text = excluded.text, model = excluded.model, used_fallback = excluded.used_fallback, latency_ms = excluded.latency_ms",
  );
  const listTurnNarrations = db.prepare(
    "SELECT world_time, correlation_id, text, model, used_fallback, latency_ms FROM turn_narrations WHERE world_id = ?",
  );

  const CONVERSATION_COLUMNS = "turn_seq, world_id, correlation_id, idempotency_key, request_hash, player_text, input_class, world_time_before, world_time_after, response_kind, response_text, created_at, conversation_context_json";
  const insertConversationTurn = db.prepare(
    "INSERT INTO conversation_turns (world_id, correlation_id, idempotency_key, request_hash, player_text, input_class, world_time_before, world_time_after, response_kind, response_text, created_at, conversation_context_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const getConversationTurnBySeq = db.prepare(
    `SELECT ${CONVERSATION_COLUMNS} FROM conversation_turns WHERE world_id = ? AND turn_seq = ?`,
  );
  const getConversationTurnByIdempotency = db.prepare(
    `SELECT ${CONVERSATION_COLUMNS} FROM conversation_turns WHERE world_id = ? AND idempotency_key = ?`,
  );
  const latestConversationCreatedAt = db.prepare(
    "SELECT created_at FROM conversation_turns WHERE world_id = ? ORDER BY turn_seq DESC LIMIT 1",
  );

  function mapAcknowledgeReplay(r: Record<string, unknown>): {
    requestHash: string;
    result: AcknowledgeObserverCheckpointResult;
  } {
    return {
      requestHash: r["request_hash"] as string,
      result: {
        changed: (r["changed"] as number) === 1,
        checkpoint: {
          worldId: r["world_id"] as string,
          observerId: "player",
          lastPresenceWorldTime: r["last_presence_world_time"] as number,
          lastPresenceEventNumber: r["last_presence_event_number"] as number,
          beliefRevision: r["belief_revision"] as number,
          updatedAt: new Date(r["updated_at"] as number).toISOString(),
        },
      },
    };
  }

  function mapCheckpoint(r: Record<string, unknown>): ObserverCheckpoint {
    return {
      worldId: r["world_id"] as string,
      observerId: "player",
      lastPresenceWorldTime: r["last_presence_world_time"] as number,
      lastPresenceEventNumber: r["last_presence_event_number"] as number,
      beliefRevision: r["belief_revision"] as number,
      updatedAt: new Date(r["updated_at"] as number).toISOString(),
    };
  }

  // Caller must hold BEGIN IMMEDIATE. Returns whether content changed.
  function upsertCheckpointLocked(
    worldId: string,
    observerId: "player",
    lastPresenceWorldTime: number,
    lastPresenceEventNumber: number,
    beliefRevision: number,
  ): boolean {
    const existing = getCheckpoint.get(worldId, observerId) as Record<string, unknown> | undefined;
    if (
      existing &&
      existing["last_presence_world_time"] === lastPresenceWorldTime &&
      existing["last_presence_event_number"] === lastPresenceEventNumber &&
      existing["belief_revision"] === beliefRevision
    ) {
      return false;
    }
    // updated_at is an infra timestamp; keep it monotonic so a content change
    // always bumps it (a checkpoint updated twice within the same millisecond
    // must still advance, otherwise the persistence test flakes).
    const now = Math.max(Date.now(), ((existing?.["updated_at"] as number) ?? 0) + 1);
    if (!existing) {
      db.prepare(
        "INSERT INTO observer_checkpoints (world_id, observer_id, last_presence_world_time, last_presence_event_number, belief_revision, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(worldId, observerId, lastPresenceWorldTime, lastPresenceEventNumber, beliefRevision, now);
    } else {
      db.prepare(
        "UPDATE observer_checkpoints SET last_presence_world_time = ?, last_presence_event_number = ?, belief_revision = ?, updated_at = ? WHERE world_id = ? AND observer_id = ?",
      ).run(lastPresenceWorldTime, lastPresenceEventNumber, beliefRevision, now, worldId, observerId);
    }
    return true;
  }

  function mapConversationTurn(r: Record<string, unknown>): ConversationTurnRecord {
    return {
      turnSeq: r["turn_seq"] as number,
      worldId: r["world_id"] as string,
      correlationId: r["correlation_id"] as string,
      idempotencyKey: r["idempotency_key"] as string,
      requestHash: r["request_hash"] as string,
      playerText: r["player_text"] as string,
      inputClass: r["input_class"] as ConversationTurnRecord["inputClass"],
      worldTimeBefore: r["world_time_before"] as number,
      worldTimeAfter: r["world_time_after"] as number,
      responseKind: r["response_kind"] as ConversationTurnRecord["responseKind"],
      responseText: r["response_text"] as string,
      createdAt: r["created_at"] as number,
      contextMetadata: parseConversationMemoryMetadata(r["conversation_context_json"] ?? null),
    };
  }

  function insertConversationTurnLocked(turn: ConversationTurnDraft): ConversationTurnRecord {
    const existing = getConversationTurnByIdempotency.get(turn.worldId, turn.idempotencyKey) as Record<string, unknown> | undefined;
    // A row inserted by another connection between our pre-read and this lock:
    // same hash → return the ORIGINAL (idempotent); different hash → conflict.
    if (existing) {
      if (existing["request_hash"] === turn.requestHash) return mapConversationTurn(existing);
      throw new DuplicateRequestError(turn.idempotencyKey);
    }
    const latest = latestConversationCreatedAt.get(turn.worldId) as { created_at?: number } | undefined;
    const createdAt = Math.max(Date.now(), (latest?.created_at ?? 0) + 1);
    try {
      insertConversationTurn.run(
        turn.worldId, turn.correlationId, turn.idempotencyKey, turn.requestHash,
        turn.playerText, turn.inputClass, turn.worldTimeBefore, turn.worldTimeAfter,
        turn.responseKind, turn.responseText, createdAt,
        serializeConversationMemoryMetadata(turn.contextMetadata ?? null),
      );
    } catch (insErr: unknown) {
      const msg = String(insErr);
      if (msg.includes("UNIQUE constraint")) throw new DuplicateRequestError(turn.idempotencyKey);
      throw insErr;
    }
    const row = getConversationTurnByIdempotency.get(turn.worldId, turn.idempotencyKey) as Record<string, unknown>;
    return mapConversationTurn(row);
  }

  return {
    loadEvents(worldId: WorldId): DomainEvent[] {
      const rows = loadEvents.all(worldId) as Record<string, unknown>[];
      return rows.map((r, i) => validateEvent(r, i));
    },

    loadProcessedKeys(worldId: WorldId): Set<string> {
      const rows = loadKeys.all(worldId) as { idempotency_key: string }[];
      return new Set(rows.map((r) => r.idempotency_key));
    },

    hasProcessedKey(worldId: WorldId, key: string): boolean {
      const row = checkKey.get(worldId, key) as { 1: number } | undefined;
      return !!row;
    },

    getProcessedRequest(worldId: WorldId, key: string) {
      const row = getProcessedRequestRow.get(worldId, key) as
        | {
          request_kind: string;
          correlation_id: string;
          request_hash: string | null;
          world_time_before: number | null;
          world_time_after: number | null;
          first_event_id: string | null;
          last_event_id: string | null;
        }
        | undefined;
      if (!row) return null;
      return {
        requestKind: row.request_kind,
        correlationId: row.correlation_id,
        requestHash: row.request_hash,
        worldTimeBefore: row.world_time_before,
        worldTimeAfter: row.world_time_after,
        firstEventId: row.first_event_id,
        lastEventId: row.last_event_id,
      };
    },

    commitBatch(worldId: WorldId, events: readonly DomainEvent[], options?: CommitOptions): void {
      if (events.length === 0 && !options?.idempotencyKey && !options?.conversationTurn) return;

      db.exec("BEGIN IMMEDIATE");
      try {
        for (const e of events) {
          try {
            insertEvent.run(
              worldId, e.eventId, e.type, e.schemaVersion,
              JSON.stringify(e.payload), e.timestamp,
              e.causationId ?? null, e.correlationId,
            );
          } catch (insErr: unknown) {
            const msg = String(insErr);
            if (msg.includes("UNIQUE constraint")) {
              throw Object.assign(new Error(`duplicate event: ${e.eventId}`), { code: "DUPLICATE_EVENT" });
            }
            throw insErr;
          }
        }
        if (options?.idempotencyKey && options?.correlationId) {
          try {
            insertKey.run(
              worldId, options.idempotencyKey,
              options.requestKind ?? "command",
              options.correlationId,
              options.requestHash ?? options.conversationTurn?.requestHash ?? null,
              options.worldTimeBefore ?? options.conversationTurn?.worldTimeBefore ?? null,
              options.worldTimeAfter ?? options.conversationTurn?.worldTimeAfter ?? null,
              events[0]?.eventId ?? null,
              events.at(-1)?.eventId ?? null,
            );
          } catch (insErr: unknown) {
            const msg = String(insErr);
            if (msg.includes("UNIQUE constraint")) {
              throw new DuplicateRequestError(options.idempotencyKey);
            }
            throw insErr;
          }
        }
        if (options?.conversationTurn) {
          const t = options.conversationTurn;
          try {
            insertConversationTurnLocked(t);
          } catch (insErr: unknown) {
            throw insErr;
          }
        }
        // Update last_played_at
        updateLastPlayed.run(Date.now(), worldId);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },

    listWorlds(): WorldRecord[] {
      const rows = listWorlds.all() as Record<string, unknown>[];
      return rows.map((r) => ({
        worldId: r["world_id"] as string,
        saveLabel: r["save_label"] as string,
        templateId: r["template_id"] as string,
        entrypointId: (r["entrypoint_id"] as string) ?? null,
        characterId: (r["character_id"] as string) ?? null,
        characterName: (r["character_name_snapshot"] as string) ?? null,
        status: r["status"] as "active" | "archived" | "corrupt",
        createdAt: r["created_at"] as number,
        lastPlayedAt: (r["last_played_at"] as number) ?? null,
        worldTime: (r["world_time"] as number) ?? 0,
        isPrimary: r["primary_world_id"] === r["world_id"],
        successorWorldId: (r["successor_world_id"] as string) ?? null,
      }));
    },

    getWorldRecord(worldId: WorldId): WorldRecord | null {
      const r = getWorld.get(worldId) as Record<string, unknown> | undefined;
      if (!r) return null;
      return {
        worldId: r["world_id"] as string,
        saveLabel: r["save_label"] as string,
        templateId: r["template_id"] as string,
        entrypointId: (r["entrypoint_id"] as string) ?? null,
        characterId: (r["character_id"] as string) ?? null,
        characterName: (r["character_name_snapshot"] as string) ?? null,
        status: r["status"] as "active" | "archived" | "corrupt",
        createdAt: r["created_at"] as number,
        lastPlayedAt: (r["last_played_at"] as number) ?? null,
        worldTime: (r["world_time"] as number) ?? 0,
        isPrimary: r["primary_world_id"] === r["world_id"],
        successorWorldId: (r["successor_world_id"] as string) ?? null,
      };
    },

    getPrimaryWorldId(): WorldId | null {
      const row = getPrimary.get() as { world_id?: string } | undefined;
      return row?.world_id ?? null;
    },

    getWorldSuccessor(worldId: WorldId): WorldId | null {
      const row = getSuccessor.get(worldId) as { to_world_id?: string } | undefined;
      return row?.to_world_id ?? null;
    },

    setPrimaryWorld(worldId: WorldId): void {
      const record = getWorld.get(worldId) as Record<string, unknown> | undefined;
      if (!record) throw new Error("world not found: " + worldId);
      if (record["status"] !== "active") throw new Error("world is not active: " + worldId);
      db.prepare("INSERT INTO world_entrypoints (entrypoint, world_id, updated_at) VALUES ('primary', ?, ?) ON CONFLICT(entrypoint) DO UPDATE SET world_id = excluded.world_id, updated_at = excluded.updated_at").run(worldId, Date.now());
    },

    recordWorldSuccession(params: { fromWorldId: WorldId; toWorldId: WorldId; reason: string }): void {
      if (params.fromWorldId === params.toWorldId) throw new Error("world succession cannot point to itself");
      const from = getWorld.get(params.fromWorldId) as Record<string, unknown> | undefined;
      const to = getWorld.get(params.toWorldId) as Record<string, unknown> | undefined;
      if (!from || !to) throw new Error("world succession references a missing world");
      if (to["status"] !== "active") throw new Error("successor world is not active: " + params.toWorldId);
      db.prepare("INSERT INTO world_successions (from_world_id, to_world_id, reason, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(from_world_id) DO UPDATE SET to_world_id = excluded.to_world_id, reason = excluded.reason, created_at = excluded.created_at").run(params.fromWorldId, params.toWorldId, params.reason, Date.now());
    },

    setWorldStatus(worldId: WorldId, status: WorldRecord["status"]): void {
      const result = db.prepare("UPDATE worlds SET status = ? WHERE world_id = ?").run(status, worldId);
      if (result.changes !== 1) throw new Error("world not found: " + worldId);
    },

    getCharacterProfile(characterId: string): CharacterProfileRecord | null {
      const row = db.prepare(
        "SELECT display_name, wound, promise, principle, background_id FROM character_profiles WHERE character_id = ?",
      ).get(characterId) as Record<string, string> | undefined;
      if (!row) return null;
      return {
        display_name: row["display_name"]!,
        wound: row["wound"]!,
        promise: row["promise"]!,
        principle: row["principle"]!,
        background_id: (row["background_id"] as string) ?? null,
      };
    },

    createWorldAndPromote(params: CreateWorldParams, succession: { fromWorldId: WorldId; reason: string }): CreateWorldResult {
      if (params.worldId === succession.fromWorldId) throw new Error("world succession cannot point to itself");
      const source = getWorld.get(succession.fromWorldId) as Record<string, unknown> | undefined;
      if (!source) throw new Error("world succession references a missing world");
      const existing = db.prepare("SELECT world_id, request_hash FROM world_creation_requests WHERE idempotency_key = ?").get(params.idempotencyKey) as Record<string, unknown> | undefined;
      const now = Date.now();
      db.exec("BEGIN IMMEDIATE");
      try {
        let record: Record<string, unknown> | undefined;
        let created = false;
        if (existing) {
          if (existing["request_hash"] !== params.requestHash) throw Object.assign(new Error("conflicting creation request for key"), { code: "CONFLICT" });
          record = getWorld.get(existing["world_id"]) as Record<string, unknown> | undefined;
          if (!record) throw new Error("existing creation record references missing world");
        } else {
          if (getWorld.get(params.worldId)) throw Object.assign(new Error("world already exists"), { code: "DUPLICATE_WORLD" });
          const characterId = `char-${params.worldId}`;
          db.prepare("INSERT INTO character_profiles (character_id, display_name, wound, promise, principle, profile_version, background_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(characterId, params.characterName, params.characterWound, params.characterPromise, params.characterPrinciple, params.characterProfileVersion, params.backgroundId ?? params.characterPresetId ?? null, now);
          db.prepare("INSERT INTO worlds (world_id, save_label, template_id, entrypoint_id, character_id, character_name_snapshot, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(params.worldId, params.saveLabel, params.worldTemplateId, params.entrypointId ?? null, characterId, params.characterName, "active", now);
          for (const e of params.bootstrapEvents) db.prepare("INSERT INTO events (world_id, event_id, type, schema_version, payload_json, timestamp, causation_id, correlation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(params.worldId, e.eventId, e.type, e.schemaVersion, JSON.stringify(e.payload), e.timestamp, e.causationId ?? null, e.correlationId);
          db.prepare("INSERT INTO world_creation_requests (idempotency_key, request_hash, world_id, created_at) VALUES (?, ?, ?, ?)").run(params.idempotencyKey, params.requestHash, params.worldId, now);
          record = getWorld.get(params.worldId) as Record<string, unknown>;
          created = true;
        }
        if (!record || record["status"] !== "active") throw new Error("successor world is not active: " + params.worldId);
        db.prepare("INSERT INTO world_successions (from_world_id, to_world_id, reason, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(from_world_id) DO UPDATE SET to_world_id = excluded.to_world_id, reason = excluded.reason, created_at = excluded.created_at").run(succession.fromWorldId, params.worldId, succession.reason, now);
        db.prepare("INSERT INTO world_entrypoints (entrypoint, world_id, updated_at) VALUES ('primary', ?, ?) ON CONFLICT(entrypoint) DO UPDATE SET world_id = excluded.world_id, updated_at = excluded.updated_at").run(params.worldId, now);
        db.exec("COMMIT");
        return { created, worldRecord: { worldId: record["world_id"] as string, saveLabel: record["save_label"] as string, templateId: record["template_id"] as string, entrypointId: (record["entrypoint_id"] as string) ?? null, characterId: (record["character_id"] as string) ?? null, characterName: (record["character_name_snapshot"] as string) ?? null, status: record["status"] as "active", createdAt: record["created_at"] as number, lastPlayedAt: (record["last_played_at"] as number) ?? null, worldTime: 0, isPrimary: true, successorWorldId: null } };
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },

    createWorld(params: CreateWorldParams): CreateWorldResult {
      const characterId = `char-${params.worldId}`;
      const now = Date.now();

      // Check idempotency first
      const existing = db.prepare("SELECT world_id, request_hash FROM world_creation_requests WHERE idempotency_key = ?").get(params.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) {
        if (existing["request_hash"] !== params.requestHash) {
          throw Object.assign(new Error("conflicting creation request for key"), { code: "CONFLICT" });
        }
        const record = getWorld.get(existing["world_id"]) as Record<string, unknown>;
        if (!record) throw new Error("existing creation record references missing world");
        return {
          created: false,
          worldRecord: {
            worldId: record["world_id"] as string,
            saveLabel: record["save_label"] as string,
            templateId: record["template_id"] as string,
            entrypointId: (record["entrypoint_id"] as string) ?? null,
            characterId: (record["character_id"] as string) ?? null,
            characterName: (record["character_name_snapshot"] as string) ?? null,
            status: record["status"] as "active",
            createdAt: record["created_at"] as number,
            lastPlayedAt: (record["last_played_at"] as number) ?? null,
            worldTime: 0,
            isPrimary: false,
            successorWorldId: null,
          },
        };
      }

      // Check worldId uniqueness
      const existingWorld = getWorld.get(params.worldId) as Record<string, unknown> | undefined;
      if (existingWorld) {
        throw Object.assign(new Error("world already exists"), { code: "DUPLICATE_WORLD" });
      }

      db.exec("BEGIN IMMEDIATE");
      try {
        // 1. Insert character profile
        db.prepare(
          "INSERT INTO character_profiles (character_id, display_name, wound, promise, principle, profile_version, background_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(characterId, params.characterName, params.characterWound, params.characterPromise, params.characterPrinciple, params.characterProfileVersion, params.backgroundId ?? params.characterPresetId ?? null, now);

        // 2. Insert world record
        db.prepare(
          "INSERT INTO worlds (world_id, save_label, template_id, entrypoint_id, character_id, character_name_snapshot, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(params.worldId, params.saveLabel, params.worldTemplateId, params.entrypointId ?? null, characterId, params.characterName, "active", now);

        // 3. Insert bootstrap events
        for (const e of params.bootstrapEvents) {
          db.prepare(
            "INSERT INTO events (world_id, event_id, type, schema_version, payload_json, timestamp, causation_id, correlation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          ).run(params.worldId, e.eventId, e.type, e.schemaVersion, JSON.stringify(e.payload), e.timestamp, e.causationId ?? null, e.correlationId);
        }

        // 4. Insert creation request
        db.prepare(
          "INSERT INTO world_creation_requests (idempotency_key, request_hash, world_id, created_at) VALUES (?, ?, ?, ?)",
        ).run(params.idempotencyKey, params.requestHash, params.worldId, now);

        db.exec("COMMIT");

        return {
          created: true,
          worldRecord: {
            worldId: params.worldId,
            saveLabel: params.saveLabel,
            templateId: params.worldTemplateId,
            entrypointId: params.entrypointId ?? null,
            characterId,
            characterName: params.characterName,
            status: "active",
            createdAt: now,
            lastPlayedAt: null,
            worldTime: 0,
            isPrimary: false,
            successorWorldId: null,
          },
        };
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },

    getObserverCheckpoint(worldId: WorldId, observerId: "player"): ObserverCheckpoint | null {
      const row = getCheckpoint.get(worldId, observerId) as Record<string, unknown> | undefined;
      return row ? mapCheckpoint(row) : null;
    },

    acknowledgeObserverCheckpoint(
      params: AcknowledgeObserverCheckpointParams,
    ): AcknowledgeObserverCheckpointResult {
      // Acknowledge idempotency: the acknowledge_requests row (key + request hash
      // + the original result) is the replay record. A key reused with a
      // different body is a conflict; the same body always reproduces the
      // original response, even if a later acknowledge changed the checkpoint.
      const ackRow = getAcknowledgeRequest.get(params.worldId, params.idempotencyKey) as
        | Record<string, unknown>
        | undefined;
      if (ackRow) {
        if (ackRow["request_hash"] !== params.requestHash) {
          throw new DuplicateRequestError(params.idempotencyKey);
        }
        return mapAcknowledgeReplay(ackRow).result;
      }
      if (checkAcknowledgeKey.get(params.worldId, params.idempotencyKey)) {
        throw new DuplicateRequestError(params.idempotencyKey);
      }

      db.exec("BEGIN IMMEDIATE");
      let changed = false;
      try {
        changed = upsertCheckpointLocked(
          params.worldId, params.observerId,
          params.lastPresenceWorldTime, params.lastPresenceEventNumber,
          params.beliefRevision,
        );
        const freshRow = getCheckpoint.get(params.worldId, params.observerId) as Record<string, unknown>;
        try {
          insertAcknowledgeRequest.run(
            params.worldId, params.idempotencyKey,
            params.requestHash, params.correlationId,
            changed ? 1 : 0,
            params.lastPresenceWorldTime, params.lastPresenceEventNumber,
            params.beliefRevision, freshRow["updated_at"] as number,
          );
          insertKey.run(
            params.worldId, params.idempotencyKey,
            "acknowledge",
            params.correlationId,
            null, null, null, null, null,
          );
        } catch (insErr: unknown) {
          const msg = String(insErr);
          if (msg.includes("UNIQUE constraint")) {
            throw new DuplicateRequestError(params.idempotencyKey);
          }
          throw insErr;
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }

      const fresh = getCheckpoint.get(params.worldId, params.observerId) as Record<string, unknown>;
      return { changed, checkpoint: mapCheckpoint(fresh) };
    },

    getAcknowledgeReplay(
      worldId: WorldId,
      idempotencyKey: string,
    ): { requestHash: string; result: AcknowledgeObserverCheckpointResult } | null {
      const row = getAcknowledgeRequest.get(worldId, idempotencyKey) as Record<string, unknown> | undefined;
      return row ? mapAcknowledgeReplay(row) : null;
    },

    getCommandReplay(
      worldId: WorldId,
      idempotencyKey: string,
    ): { requestHash: string; statusCode: number; responseBody: string } | null {
      const row = getCommandResponse.get(worldId, idempotencyKey) as Record<string, unknown> | undefined;
      if (!row) return null;
      return {
        requestHash: row["request_hash"] as string,
        statusCode: row["status_code"] as number,
        responseBody: row["response_body"] as string,
      };
    },

    saveCommandReplay(
      worldId: WorldId,
      idempotencyKey: string,
      requestHash: string,
      statusCode: number,
      responseBody: string,
    ): void {
      insertCommandResponse.run(worldId, idempotencyKey, requestHash, statusCode, responseBody, Date.now());
    },

    saveTurnNarration(worldId: WorldId, worldTime: number, narration: TurnNarration, correlationId?: string): void {
      upsertTurnNarration.run(
        worldId, worldTime, narration.text, narration.model,
        narration.usedFallback ? 1 : 0, narration.latencyMs, correlationId ?? "",
      );
    },

    getTurnNarrations(worldId: WorldId): Map<number | string, TurnNarration> {
      const rows = listTurnNarrations.all(worldId) as Record<string, unknown>[];
      const map = new Map<number | string, TurnNarration>();
      for (const r of rows) {
        map.set(narrationKey(r["world_time"] as number, r["correlation_id"] as string), {
          text: r["text"] as string,
          model: r["model"] as string,
          usedFallback: (r["used_fallback"] as number) === 1,
          fallbackReason: null,
          latencyMs: r["latency_ms"] as number,
        });
      }
      return map;
    },

    recordConversationTurn(turn: ConversationTurnDraft): ConversationTurnRecord {
      // Idempotent: if the idempotency_key already exists, replay the original.
      const existing = getConversationTurnByIdempotency.get(turn.worldId, turn.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) {
        if (existing["request_hash"] !== turn.requestHash) {
          throw new DuplicateRequestError(turn.idempotencyKey);
        }
        return mapConversationTurn(existing);
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        const recorded = insertConversationTurnLocked(turn);
        db.exec("COMMIT");
        return recorded;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },

    getConversationTurnReplay(
      worldId: WorldId,
      idempotencyKey: string,
    ): { requestHash: string; turn: ConversationTurnRecord } | null {
      const row = getConversationTurnByIdempotency.get(worldId, idempotencyKey) as Record<string, unknown> | undefined;
      if (!row) return null;
      return { requestHash: row["request_hash"] as string, turn: mapConversationTurn(row) };
    },

    getConversationTurn(worldId: WorldId, idempotencyKey: string): ConversationTurnRecord | null {
      const row = getConversationTurnByIdempotency.get(worldId, idempotencyKey) as Record<string, unknown> | undefined;
      return row ? mapConversationTurn(row) : null;
    },

    getConversationTurnBySeq(worldId: WorldId, turnSeq: number): ConversationTurnRecord | null {
      const row = getConversationTurnBySeq.get(worldId, turnSeq) as Record<string, unknown> | undefined;
      return row ? mapConversationTurn(row) : null;
    },

    listConversationTurns(worldId: WorldId, opts?: { limit?: number; beforeTurnSeq?: number }): ConversationTurnRecord[] {
      let sql = `SELECT ${CONVERSATION_COLUMNS} FROM conversation_turns WHERE world_id = ?`;
      const params: unknown[] = [worldId];
      if (opts?.beforeTurnSeq !== undefined) {
        sql += " AND turn_seq < ?";
        params.push(opts.beforeTurnSeq);
      }
      sql += " ORDER BY turn_seq ASC";
      if (opts?.limit !== undefined) {
        sql += " LIMIT ?";
        params.push(opts.limit);
      }
      const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
      return rows.map(mapConversationTurn);
    },

    listRecentConversationTurns(worldId: WorldId, opts?: { limit?: number; beforeTurnSeq?: number }): ConversationTurnRecord[] {
      let inner = `SELECT ${CONVERSATION_COLUMNS} FROM conversation_turns WHERE world_id = ?`;
      const params: unknown[] = [worldId];
      if (opts?.beforeTurnSeq !== undefined) {
        inner += " AND turn_seq < ?";
        params.push(opts.beforeTurnSeq);
      }
      inner += " ORDER BY turn_seq DESC";
      if (opts?.limit !== undefined) {
        inner += " LIMIT ?";
        params.push(opts.limit);
      }
      const rows = db.prepare(`SELECT * FROM (${inner}) ORDER BY turn_seq ASC`).all(...params) as Record<string, unknown>[];
      return rows.map(mapConversationTurn);
    },

    close(): void {
      try { db.close(); } catch { /* ignore double close */ }
    },
  };
}
