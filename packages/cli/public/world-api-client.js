let currentWorldId = null;
// Director's accepted server budget reaches 30s, before commit and HTTP
// serialization. A shorter transport timeout cancels valid slow replies.
const COMMAND_TIMEOUT_MS = 45000;

export async function fetchWorlds() {
  try {
    const res = await fetch("/api/worlds");
    const body = await res.json();
    return body.worlds || [];
  } catch {
    return [];
  }
}

export async function fetchContinue() {
  try {
    const res = await fetch("/api/continue");
    const body = await res.json();
    return body.worldId || null;
  } catch {
    return null;
  }
}

export async function fetchPresenceSummary(worldId) {
  try {
    const res = await fetch(`/api/worlds/${encodeURIComponent(worldId)}/presence`, { signal: AbortSignal.timeout(5000) });
    const body = await res.json();
    return body && typeof body === "object" ? (body.summary || null) : null;
  } catch {
    return null;
  }
}

export async function fetchObserverSession(worldId) {
  try {
    const res = await fetch(`/api/worlds/${encodeURIComponent(worldId)}/observer-session`, { signal: AbortSignal.timeout(8000) });
    const body = await res.json();
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

export async function acknowledgePresence(worldId, key, worldTime, eventNumber) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`/api/worlds/${encodeURIComponent(worldId)}/presence/acknowledge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idempotencyKey: key, worldTime, eventNumber }),
      signal: controller.signal,
    });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } finally {
    clearTimeout(timeout);
  }
}

export function setCurrentWorld(worldId) {
  currentWorldId = worldId;
  try { sessionStorage.setItem("skald:worldId", worldId); } catch {}
}

export function getCurrentWorld() {
  if (currentWorldId) return currentWorldId;
  try { currentWorldId = sessionStorage.getItem("skald:worldId"); } catch {}
  return currentWorldId;
}

function apiBase() {
  const wid = currentWorldId || "legacy-world";
  return `/api/worlds/${wid}`;
}

export async function sendCommand(input, overrideKey) {
  const key = overrideKey || createRequestKey();
  if (!overrideKey) {
    retryKey = key;
    retryInput = input;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), COMMAND_TIMEOUT_MS);
  try {
    const res = await fetch(`${apiBase()}/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input, idempotencyKey: key }),
      signal: controller.signal,
    });
    const body = await res.json().catch((error) => {
      if (controller.signal.aborted) throw controller.signal.reason || error;
      return null;
    });
    return { status: res.status, body };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchCommandReceipt(worldId, idempotencyKey) {
  if (!worldId || !idempotencyKey) return { status: 0, body: null };
  try {
    const res = await fetch(
      `/api/worlds/${encodeURIComponent(worldId)}/command-receipt?key=${encodeURIComponent(idempotencyKey)}`,
      { signal: AbortSignal.timeout(5000) },
    );
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

export async function submitOfflineEnvelope(worldId, envelope) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`/api/worlds/${encodeURIComponent(worldId)}/offline-command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envelope),
      signal: controller.signal,
    });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchGameShell() {
  try {
    const res = await fetch(`${apiBase()}/game-shell`, { signal: AbortSignal.timeout(5000) });
    const body = await res.json();
    return { status: res.status, body };
  } catch { return { status: 0, body: null }; }
}

export async function fetchEvents() {
  try {
    const res = await fetch(`${apiBase()}/events?limit=100`, { signal: AbortSignal.timeout(5000) });
    const body = await res.json();
    return { status: res.status, body };
  } catch { return { status: 0, body: null }; }
}
export async function fetchState() {
  try {
    const res = await fetch(`${apiBase()}/state`, { signal: AbortSignal.timeout(5000) });
    const body = await res.json();
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

let retryKey = null;
let retryInput = null;
let fallbackKeySequence = 0;

export function createRequestKey(prefix = "web") {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  fallbackKeySequence += 1;
  return [prefix, Date.now().toString(36), fallbackKeySequence.toString(36), Math.random().toString(36).slice(2)].join("-");
}

export function retryLast() {
  if (retryKey && retryInput) {
    return sendCommand(retryInput, retryKey);
  }
  return null;
}
