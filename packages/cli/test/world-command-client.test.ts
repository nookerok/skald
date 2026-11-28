// @ts-nocheck
import { afterEach, describe, expect, it, vi } from "vitest";
import { sendCommand, setCurrentWorld } from "../public/world-api-client.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("command transport receipt", () => {
  it("accepts a valid response after 20 seconds with the same idempotency key", async () => {
    vi.useFakeTimers();
    setCurrentWorld("isolated-world");
    const fetch = vi.fn((_url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
      setTimeout(() => resolve({ status: 200, json: async () => ({ ok: true }) }), 20000);
    }));
    vi.stubGlobal("fetch", fetch);
    const receipt = sendCommand("Что я вижу?", "same-key");
    const accepted = expect(receipt).resolves.toEqual({ status: 200, body: { ok: true } });
    await vi.advanceTimersByTimeAsync(20000);
    await accepted;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe("/api/worlds/isolated-world/command");
    expect(JSON.parse(fetch.mock.calls[0][1].body).idempotencyKey).toBe("same-key");
  });

  it("still rejects a stalled receipt with AbortError so the same-key retry remains available", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
    })));
    const timedOut = expect(sendCommand("Что я вижу?", "same-key")).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(45000);
    await timedOut;
  });
});
