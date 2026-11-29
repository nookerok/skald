/**
 * Tab-local recovery of an already submitted command until its receipt is
 * known. This is not an offline outbox: restoring it must never send a POST.
 */
export const PENDING_RECEIPT_GRACE_MS = 45000;
const MAX_AGE_MS = 30 * 60 * 1000;

function storageKey(worldId) {
  return "skald:pending-command:" + worldId;
}

/** Return only a valid, recent envelope belonging to this save. */
export function readPendingCommand(worldId, now = Date.now()) {
  if (!worldId) return null;
  try {
    const key = storageKey(worldId);
    const raw = globalThis.sessionStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (typeof value?.input === "string" && value.input.length > 0
      && typeof value.idempotencyKey === "string" && value.idempotencyKey.length >= 1 && value.idempotencyKey.length <= 128
      && Number.isSafeInteger(value.startedAt) && value.startedAt >= 0
      && now >= value.startedAt && now - value.startedAt <= MAX_AGE_MS) return value;
    globalThis.sessionStorage.removeItem(key);
  } catch {
    // Storage may be disabled; it must never derail an actual command.
  }
  return null;
}

/** Record the exact command identity before making the first network request. */
export function rememberPendingCommand(worldId, input, idempotencyKey) {
  if (!worldId) return false;
  try {
    globalThis.sessionStorage.setItem(storageKey(worldId), JSON.stringify({ input, idempotencyKey, startedAt: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

/** Clear only this receipt; a stale completion cannot erase a newer command. */
export function forgetPendingCommand(worldId, idempotencyKey) {
  if (readPendingCommand(worldId)?.idempotencyKey !== idempotencyKey) return;
  try {
    globalThis.sessionStorage.removeItem(storageKey(worldId));
  } catch {
    // Best-effort tab storage; the durable receipt still wins on reconnect.
  }
}
