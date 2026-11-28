/**
 * Conversation Director shadow tests (S0/P1): context completeness, handle
 * safety, decision schema and fallbacks. The director NEVER executes.
 */

import { describe, expect, it, vi } from "vitest";
import type { ModelRouter } from "@skald/world";
import {
  buildBeliefModel, buildBootstrapEvents, buildMasterTurnSceneContext, buildPlayerKnowledgePresentation,
  parseNpcDossier, ProviderRequestError, ProviderUnavailableError, rebuildProjection, sceneEngagementView,
} from "@skald/world";
import { validateGmTurnDecision } from "@skald/intent-parser";
import { buildGmContext } from "../src/conversation/gm-context.js";
import { applyGmDirectorDecision, interpretGmDecision, extractJsonObject, normalizeDecisionShape, createGmDirectorFlight, gmDirectorLiveEnabled, gmDirectorLiveTimeoutMs, npcFactAnswersQuestionPart, factMentionsThirdPartySubject } from "../src/runtime/conversation-director.js";
import { stableActorHandle } from "../src/conversation/gm-context.js";
import { scoreGmCorpus } from "../src/conversation/gm-scorecard.js";
import { EMPTY_MASTER_CONVERSATION, type MasterConversationContext } from "../src/conversation/context-builder.js";
import { buildGmFixtureScene, GM_CORPUS, expectedCandidateHandles, expectedNpcHandle, expectedSubjectHandle, type GmFixture } from "../src/acceptance/gm-corpus.js";
import { GM_DIRECTOR_SYSTEM_PROMPT, buildGmDecisionPrompt } from "../src/conversation/gm-prompt.js";
import { OPENCODE_SERVER_MAX_MESSAGE_BYTES } from "../src/runtime/opencode-server-provider.js";

const ferrymanLabel = "Перевозчик у переправы";

describe("live Director timeout budget", () => {
  it("retains the default and accepts only bounded explicit milliseconds", () => {
    expect(gmDirectorLiveTimeoutMs({})).toBe(4000);
    expect(gmDirectorLiveTimeoutMs({ GM_DIRECTOR_LIVE_TIMEOUT_MS: "12000" })).toBe(12000);
    expect(gmDirectorLiveTimeoutMs({ GM_DIRECTOR_LIVE_TIMEOUT_MS: "20000" })).toBe(20000);
    expect(gmDirectorLiveTimeoutMs({ GM_DIRECTOR_LIVE_TIMEOUT_MS: "30000" })).toBe(30000);
    for (const value of ["", "abc", "0", "999", "30001", "-2", "1.5", "012000"]) {
      expect(gmDirectorLiveTimeoutMs({ GM_DIRECTOR_LIVE_TIMEOUT_MS: value })).toBe(4000);
    }
  });
});

function conversationOf(fixture: GmFixture): MasterConversationContext {
  return {
    schemaVersion: 1,
    recentTurns: fixture.recentTurns,
    recentFocus: [],
    pendingClarification: null,
    lastTurns: fixture.recentTurns.map((turn) => ({ speaker: turn.speaker, text: turn.text, turnSeq: turn.turnSeq })),
    currentScene: null,
    recentlyMentionedEntities: [],
  } as unknown as MasterConversationContext;
}

function routerReturning(decision: unknown): ModelRouter {
  return {
    apiKey: "",
    chat: vi.fn(async () => ({ text: JSON.stringify(decision), provider: "ollama_cloud", model: "test-model", usedFallback: false })),
  } as unknown as ModelRouter;
}

describe("buildGmContext", () => {
  it("assigns opaque hash handles and keeps internal ids out of the context", () => {
    const fixture = GM_CORPUS[1];
    const { context, handleToObserverRef } = buildGmContext({ scene: buildGmFixtureScene(fixture), conversation: conversationOf(fixture) });
    expect(context.actors).toHaveLength(2);
    for (const handle of handleToObserverRef.keys()) expect(handle).toMatch(/^e[0-9a-f]{12}$/);
    const ferryHandle = [...handleToObserverRef.entries()].find(([, ref]) => ref === "person_1")![0];
    expect(ferryHandle).toBe(stableActorHandle("person_1"));
    const serialized = JSON.stringify(context);
    for (const bad of ["contact:", "observerRef", "targetRef", "internalId"]) expect(serialized).not.toContain(bad);
    expect(context.supportedOperations.length).toBeGreaterThan(0);
    expect(context.recentTurns.length).toBe(fixture.recentTurns.length);
  });

  it("keeps a person's handle stable across reorder AND actor insertion", () => {
    const fixture = GM_CORPUS[1];
    const scene = buildGmFixtureScene(fixture);
    const first = buildGmContext({ scene, conversation: conversationOf(fixture) });
    const ferryHandle = [...first.handleToObserverRef.entries()].find(([, ref]) => ref === "person_1")![0];

    const reordered = { ...scene, knownPeople: [...scene.knownPeople].reverse() };
    const second = buildGmContext({ scene: reordered, conversation: conversationOf(fixture) });
    expect(second.handleToObserverRef.get(ferryHandle)).toBe("person_1");

    // A NEW actor with a smaller observerRef must not shift the old handle.
    const withNewActor = {
      ...scene,
      knownPeople: [{ observerRef: "person_0", kind: "person" as const, label: "Новый", knownAs: [], known: false }, ...scene.knownPeople],
    };
    const third = buildGmContext({ scene: withNewActor as typeof scene, conversation: conversationOf(fixture) });
    expect(third.handleToObserverRef.get(ferryHandle)).toBe("person_1");
    expect(third.context.actors).toHaveLength(3);
  });

  it("caps known facts at the builder-owned bound", () => {
    const fixture = GM_CORPUS[0];
    const { context } = buildGmContext({
      scene: buildGmFixtureScene(fixture),
      conversation: conversationOf(fixture),
      knowledgeTexts: Array.from({ length: 20 }, (_, i) => `Факт ${i + 1}`),
    });
    expect(context.knownFacts).toHaveLength(8);
    expect(context.knownFacts[0]).toMatchObject({ factId: "k1" });
  });

  it("passes corpus-authored public address forms without leaking an unknown canonical name", () => {
    const fixture = GM_CORPUS.find((entry) => entry.id === "unknown-contact-public-address")!;
    const { context } = buildGmContext({ scene: buildGmFixtureScene(fixture), conversation: conversationOf(fixture) });
    const unknownActor = context.actors[0]!;
    expect(unknownActor.displayLabel).toBe("Незнакомый человек");
    expect(unknownActor.visibleDescription).toContain("смотритель");
    expect(unknownActor.visibleDescription).toContain("страж ворот");
    expect(JSON.stringify(context)).not.toContain(fixture.people[0]!.label);
  });

  it("passes only eligible dossier facts for visible NPCs with opaque fact ids", () => {
    const fixture = GM_CORPUS[1];
    const originalScene = buildGmFixtureScene(fixture);
    const scene = {
      ...originalScene,
      knownPeople: originalScene.knownPeople.map((entry, index) => index === 0 ? { ...entry, known: false } : entry),
    };
    const person = scene.knownPeople[0]!;
    const internalNpcId = "contact:private-test-contact";
    const canonicalFactId = internalNpcId + ":private-secret";
    const dossier = parseNpcDossier({
      npcId: internalNpcId,
      dossierVersion: 1,
      voice: { styleTags: [], toneDescription: null },
      facts: [
        { factId: internalNpcId + ":public", kind: "world_truth", content: { type: "text", text: "На рукаве синяя нить." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
        { factId: internalNpcId + ":acquaintance", kind: "npc_belief", content: { type: "text", text: "Я предпочитаю тихие разговоры." }, disclosure: { minimumFamiliarityTier: "acquaintance", requiredConditions: [] } },
        { factId: canonicalFactId, kind: "npc_secret", content: { type: "text", text: "Спрятанный ключ лежит в сундуке." }, disclosure: { minimumFamiliarityTier: "trusted", requiredConditions: ["promise_kept"] } },
      ],
    });
    expect(dossier).not.toBeNull();
    const sceneReferences = new Map([[person.observerRef, { kind: "person" as const, internalId: internalNpcId, label: person.label }]]);
    const { context: strangerContext } = buildGmContext({
      scene,
      conversation: conversationOf(fixture),
      sceneReferences,
      npcDossiers: new Map([[internalNpcId, dossier!]]),
    });
    expect(strangerContext.npcFacts.map((fact) => fact.text)).toEqual(["На рукаве синяя нить."]);
    expect(strangerContext.npcFacts[0]?.subjectHandle).toBe(stableActorHandle(person.observerRef));
    expect(strangerContext.schemaVersion).toBe(3);
    const prompt = buildGmDecisionPrompt("Скажи о синей нити.", strangerContext);
    expect(prompt).toContain(strangerContext.npcFacts[0]!.factId);
    const serialized = JSON.stringify(strangerContext);
    expect(serialized).not.toContain(internalNpcId);
    expect(serialized).not.toContain(canonicalFactId);
    expect(serialized).not.toContain("Спрятанный ключ");

    const knownScene = { ...scene, knownPeople: scene.knownPeople.map((entry) => entry.observerRef === person.observerRef ? { ...entry, known: true } : entry) };
    const { context: knownContext } = buildGmContext({
      scene: knownScene,
      conversation: conversationOf(fixture),
      sceneReferences,
      npcDossiers: new Map([[internalNpcId, dossier!]]),
    });
    expect(knownContext.npcFacts.map((fact) => fact.kind)).toEqual(["world_truth", "npc_belief"]);
  });

  it("carries the real sceneEngagement and bounded known facts", () => {
    const fixture = GM_CORPUS[0];
    const { context } = buildGmContext({
      scene: buildGmFixtureScene(fixture),
      conversation: conversationOf(fixture),
      sceneEngagement: { state: "near", label: ferrymanLabel },
      knowledgeTexts: ["Ты знаешь дорогу к городу", "Ты видел ночной след"],
    });
    expect(context.scene.sceneEngagement).toEqual({ state: "near", label: ferrymanLabel });
    expect(context.knownFacts).toHaveLength(2);
    expect(context.knownFacts[0]).toMatchObject({ factId: "k1" });
  });
});

describe("interpretGmDecision — prompt carries the scene (scenario-conditioned router)", () => {
  it("the router sees the replica and the history, and its answer decides", async () => {
    for (const fixture of [GM_CORPUS[0], GM_CORPUS[1]]) {
      const { context, handleToObserverRef } = buildGmContext({ scene: buildGmFixtureScene(fixture), conversation: conversationOf(fixture) });
      const npcHandle = [...handleToObserverRef.keys()][0];
      const seen = { replica: false, history: fixture.recentTurns.length === 0 };
      const router = {
        apiKey: "",
        chat: vi.fn(async (_category: string, messages: readonly { role: string; content: string }[]) => {
          const user = messages.find((m) => m.role === "user")?.content ?? "";
          seen.replica = user.includes(fixture.input);
          if (fixture.recentTurns.length > 0) seen.history = fixture.recentTurns.every((t) => user.includes(t.text));
          const decision = fixture.id === "ambiguous-recipient"
            ? { schemaVersion: 1, addressee: { kind: "gm" }, kind: "clarification", clarification: { question: "Кто из них?" } }
            : { schemaVersion: 1, addressee: { kind: "npc", handle: npcHandle }, kind: "world_question" };
          return { text: JSON.stringify(decision) };
        }),
      } as unknown as ModelRouter;
      const result = await interpretGmDecision({
        input: fixture.input, context, handleKeys: [...handleToObserverRef.keys()], router, turnKey: `s-${fixture.id}`,
      });
      expect(result.status).toBe("decision");
      expect(seen.replica).toBe(true);
      expect(seen.history).toBe(true);
      if (result.status === "decision") expect(result.decision.kind).toBe(fixture.id === "ambiguous-recipient" ? "clarification" : "world_question");
    }
  });
});

describe("interpretGmDecision — versioned contrasting replicas", () => {
  for (const fixture of GM_CORPUS) {
    it(`${fixture.id} → ${fixture.expected.addresseeKind}/${fixture.expected.kind}`, async () => {
      const { context, handleToObserverRef } = buildGmContext({ scene: buildGmFixtureScene(fixture), conversation: conversationOf(fixture) });
      const npcHandle = fixture.expected.addresseeKind === "npc" ? expectedNpcHandle(fixture) : undefined;
      const subjectHandle = expectedSubjectHandle(fixture);
      expect(npcHandle === undefined || [...handleToObserverRef.keys()].includes(npcHandle)).toBe(true);
      expect(subjectHandle === undefined || subjectHandle === null || [...handleToObserverRef.keys()].includes(subjectHandle)).toBe(true);
      const decision = {
        schemaVersion: 1,
        addressee: fixture.expected.addresseeKind === "npc"
          ? { kind: "npc", handle: npcHandle }
          : { kind: fixture.expected.addresseeKind },
        kind: fixture.expected.kind,
        ...(fixture.expected.kind === "clarification" ? { clarification: { question: "Which one?" } } : {}),
        ...(typeof subjectHandle === "string" ? { subjectHandle } : {}),
      };
      const result = await interpretGmDecision({
        input: fixture.input,
        context,
        handleKeys: [...handleToObserverRef.keys()],
        router: routerReturning(decision),
        turnKey: `intent-${fixture.id}`,
      });
      expect(result.status).toBe("decision");
      if (result.status !== "decision") return;
      expect(result.decision.addressee.kind).toBe(fixture.expected.addresseeKind);
      expect(result.decision.kind).toBe(fixture.expected.kind);
      expect(result.trace.schemaValid).toBe(true);
      // Attribution: the trace records which provider/model actually answered.
      expect(result.trace.provider).toBe("ollama_cloud");
      expect(result.trace.model).toBe("test-model");
      expect(result.trace.usedFallback).toBe(false);
      const serialized = JSON.stringify(context);
      for (const forbidden of fixture.forbidden) expect(serialized).not.toContain(forbidden);
    });
  }
});

describe("interpretGmDecision — fallbacks", () => {
  const base = {
    input: "Привет",
    context: buildGmContext({ scene: buildGmFixtureScene(GM_CORPUS[2]), conversation: conversationOf(GM_CORPUS[2]) }).context,
    handleKeys: ["e1"],
    turnKey: "intent-fb",
  };

  it("accepts a plain clarification string only after closed normalization and full validation", async () => {
    const result = await interpretGmDecision({
      ...base,
      router: routerReturning({
        schemaVersion: 2,
        addressee: { kind: "gm" },
        kind: "clarification",
        clarification: "Какое действие ты имеешь в виду?",
      }),
    });

    expect(result.status).toBe("decision");
    if (result.status !== "decision") return;
    expect(result.decision).toMatchObject({ kind: "clarification", clarification: { question: "Какое действие ты имеешь в виду?" } });
    expect(result.trace).toMatchObject({ rawSchemaValid: false, schemaValid: true, decisionAccepted: true });
  });

  it("falls back on a non-JSON reply", async () => {
    const result = await interpretGmDecision({ ...base, router: { apiKey: "", chat: vi.fn(async () => ({ text: "I am not JSON" })) } as unknown as ModelRouter });
    expect(result).toMatchObject({ status: "fallback", reason: "shape:not_json" });
  });

  it("falls back on an invalid decision schema", async () => {
    const result = await interpretGmDecision({ ...base, router: routerReturning({ schemaVersion: 1, addressee: { kind: "alien" }, kind: "nope", extra: 1 }) });
    expect(result).toMatchObject({ status: "fallback", reason: "schema:invalid" });
    if (result.status === "fallback") expect(result.trace.validationErrors.length).toBeGreaterThan(0);
  });

  it("falls back on a handle not visible in this scene", async () => {
    const result = await interpretGmDecision({ ...base, router: routerReturning({ schemaVersion: 1, addressee: { kind: "npc", handle: "e7" }, kind: "conversation" }) });
    expect(result).toMatchObject({ status: "fallback", reason: "schema:invalid" });
  });

  it("falls back on a clarification candidate that is invisible in this scene", async () => {
    const twoPeople = GM_CORPUS[1]; // two visible people
    const built = buildGmContext({ scene: buildGmFixtureScene(twoPeople), conversation: conversationOf(twoPeople) });
    const [first] = [...built.handleToObserverRef.keys()];
    const result = await interpretGmDecision({
      input: twoPeople.input,
      context: built.context,
      handleKeys: [first], // only ONE handle is visible to the director
      turnKey: "intent-invisible-candidate",
      router: routerReturning({
        schemaVersion: 1,
        addressee: { kind: "gm" },
        kind: "clarification",
        clarification: { question: "Кто?", candidateHandles: [first, "efabricated01"] },
      }),
    });
    expect(result).toMatchObject({ status: "fallback", reason: "schema:invalid" });
    if (result.status === "fallback") expect(result.trace.validationErrors.join("\n")).toContain("not a visible actor");
  });

  it("falls back on a provider error", async () => {
    const result = await interpretGmDecision({ ...base, router: { apiKey: "", chat: vi.fn(async () => { throw new Error("down"); }) } as unknown as ModelRouter });
    expect(result).toMatchObject({ status: "fallback", reason: "provider_error" });
  });

  it("keeps provider/model attribution on a PROVIDER ERROR (not just successes)", async () => {
    const result = await interpretGmDecision({
      ...base,
      router: {
        apiKey: "",
        chat: vi.fn(async () => {
          const error = new Error("unavailable") as Error & { provider: string; model: string };
          error.provider = "openrouter";
          error.model = "nvidia/nemotron-3-super-120b-a12b:free";
          throw error;
        }),
      } as unknown as ModelRouter,
    });
    expect(result).toMatchObject({ status: "fallback", reason: "provider_error" });
    // Attribution survives the failure path.
    expect(result.trace.provider).toBe("openrouter");
    expect(result.trace.model).toBe("nvidia/nemotron-3-super-120b-a12b:free");
  });

  it("preserves sanitized structured metadata from a wrapped provider failure", async () => {
    const failure = new ProviderRequestError({
      provider: "opencode_server", model: "opencode-go/glm-5.3-flash", category: "interpret",
      phase: "response_status", httpStatus: 429, gatewayHttpStatus: 502,
      providerCode: "rate_limit_exceeded", providerTraceId: "trace-123",
      retryAfterHeaderRaw: "60", retryAfterMsParsed: 60_000, retryAfterMsApplied: null,
      cause: new Error("secret response body: api-key=never-log-this"),
    });
    const wrapped = new ProviderUnavailableError("provider unavailable", {
      provider: "opencode_server", model: "opencode-go/glm-5.3-flash",
      configuredModel: "opencode-go/glm-5.3-flash", cause: failure,
    });
    const result = await interpretGmDecision({
      ...base,
      router: { apiKey: "", chat: vi.fn(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); throw wrapped; }) } as unknown as ModelRouter,
    });

    expect(result).toMatchObject({ status: "fallback", reason: "provider_error" });
    if (result.status !== "fallback") throw new Error("expected provider fallback");
    expect(result.trace).toMatchObject({
      provider: "opencode_server", model: "opencode-go/glm-5.3-flash",
      providerFailure: {
        category: "interpret", phase: "response_status", httpStatus: 429, gatewayHttpStatus: 502,
        providerCode: "rate_limit_exceeded", providerTraceId: "trace-123", retryAfterHeaderRaw: "60",
        retryAfterMsParsed: 60_000, retryAfterMsApplied: null, retryable: true,
      },
    });
    expect(result.trace.providerLatencyMs).toBeGreaterThan(0);
    expect(JSON.stringify(result.trace)).not.toContain("secret response body");
    expect(JSON.stringify(result.trace)).not.toContain("never-log-this");
  });
});

describe("extractJsonObject", () => {
  it("ignores braces and escaped quotes inside JSON string values", () => {
    const reply = { text: 'Кавычка " и скобки } {', escaped: String.fromCharCode(92, 34) + "}" };
    expect(extractJsonObject("json: " + JSON.stringify(reply) + " конец")).toEqual(reply);
    expect(extractJsonObject('{"text":"unterminated }')).toBeNull();
  });
  it("extracts a JSON object and tolerates surrounding prose", () => {
    expect(extractJsonObject('Вот ответ: {"a":1} окончательно')).toEqual({ a: 1 });
    expect(extractJsonObject("no braces")).toBeNull();
    expect(extractJsonObject('{"a":{"b":1}}')).toEqual({ a: { b: 1 } });
  });
});

describe("normalizeDecisionShape", () => {
  it("normalizes a plain clarification string but still validates the resulting shape", () => {
    const raw = { schemaVersion: 2, addressee: { kind: "gm" }, kind: "clarification", clarification: "Какое действие ты имеешь в виду?" };
    expect(validateGmTurnDecision(raw, { allowedHandles: [] }))
      .toMatchObject({ ok: false, errors: expect.arrayContaining(["clarification: must be an object"]) });
    const normalized = normalizeDecisionShape(raw);
    expect(normalized).toEqual({ ...raw, clarification: { question: "Какое действие ты имеешь в виду?" } });
    expect(validateGmTurnDecision(normalized, { allowedHandles: [] }).ok).toBe(true);
  });

  it("does not normalize an empty clarification string or unrelated string fields", () => {
    const empty = { schemaVersion: 2, addressee: { kind: "gm" }, kind: "clarification", clarification: "  " };
    expect(normalizeDecisionShape(empty)).toBe(empty);
    const unrelated = { schemaVersion: 2, addressee: "unknown", kind: "conversation", clarification: "hello" };
    expect(normalizeDecisionShape(unrelated)).toBe(unrelated);
  });
  it("maps a closed addressee alias and leaves a bare handle untouched", () => {
    const gm = normalizeDecisionShape({ schemaVersion: 1, addressee: "gm", kind: "conversation" }) as Record<string, unknown>;
    expect(gm["addressee"]).toEqual({ kind: "gm" });
    const meta = normalizeDecisionShape({ schemaVersion: 1, addressee: "meta", kind: "meta" }) as Record<string, unknown>;
    expect(meta["addressee"]).toEqual({ kind: "meta" });
    const bare = normalizeDecisionShape({ schemaVersion: 1, addressee: "e1", kind: "conversation" }) as Record<string, unknown>;
    expect(bare["addressee"]).toBe("e1");
  });

  it("drops a conversation response copied onto an action decision before validation", () => {
    const raw = {
      schemaVersion: 2,
      addressee: { kind: "gm" },
      kind: "action",
      proposal: {
        schemaVersion: 2,
        kind: "action",
        primaryIntent: { kind: "legacy", operation: "wait", sourceText: "жду" },
        supportingClauses: [],
        referents: [],
      },
      response: { segments: [{ kind: "social", act: "greeting" }] },
    };
    const normalized = normalizeDecisionShape(raw) as Record<string, unknown>;
    expect(normalized).not.toHaveProperty("response");
    expect(validateGmTurnDecision(normalized, { allowedHandles: [] }).ok).toBe(true);

    const conversation = {
      schemaVersion: 2,
      addressee: { kind: "gm" },
      kind: "conversation",
      response: { segments: [{ kind: "social", act: "greeting" }] },
    };
    expect(normalizeDecisionShape(conversation)).toHaveProperty("response");
  });
});

describe("scoreGmCorpus", () => {
  const trace = (schemaValid: boolean, raw = true) => ({
    turnKey: "t", contractVersion: 1, schemaValid, rawSchemaValid: raw,
    decisionAccepted: schemaValid, validationErrors: [],
    providerLatencyMs: 10, totalLatencyMs: 100,
  });

  it("uses end-to-end denominators (a fallback misses every dimension)", () => {
    const entries = [
      { input: "a", expected: { addresseeKind: "gm" as const, kind: "conversation" }, trace: trace(true), decision: { schemaVersion: 1, addressee: { kind: "gm" }, kind: "conversation" } as never },
      { input: "b", expected: { addresseeKind: "npc" as const, kind: "action", allowedHandles: ["e000001"] }, trace: trace(true), decision: { schemaVersion: 1, addressee: { kind: "npc", handle: "e000001" }, kind: "action" } as never },
      { input: "c", expected: { addresseeKind: "gm" as const, kind: "world_question" }, trace: trace(false, false) }, // fallback
    ];
    const card = scoreGmCorpus(entries);
    expect(card.corpusSize).toBe(3);
    expect(card.schemaValid).toBe(2);
    expect(card.rawSchemaValid).toBe(2);
    expect(card.decisionAccepted).toBe(2);
    const dim = (name: string) => card.dimensions.find((d) => d.dimension === name)!;
    // Denominator is the FULL corpus: the fallback misses addressee/kind/handles.
    expect(dim("addressee").total).toBe(3);
    expect(dim("addressee").passed).toBe(2);
    expect(dim("kind").passed).toBe(2);
    expect(dim("handles").passed).toBe(2);
    expect(dim("decisionAccepted").failures).toEqual(["c"]);
    expect(dim("addressee").failures).toEqual(["c"]);
    expect(dim("kind").failures).toEqual(["c"]);
    expect(dim("handles").failures).toEqual(["c"]);
    expect(card.p50LatencyMs).toBe(100);
  });

  it("checks clarification candidate handles against the scene allowlist", () => {
    const good = scoreGmCorpus([{
      input: "ok",
      expected: { addresseeKind: "clarification" as const, kind: "clarification", allowedHandles: ["e000001", "e000002"] },
      trace: trace(true),
      decision: { schemaVersion: 1, addressee: { kind: "gm" }, kind: "clarification", clarification: { question: "?", candidateHandles: ["e000001", "e000002"] } } as never,
    }]);
    expect(good.dimensions.find((d) => d.dimension === "handles")!.passed).toBe(1);

    const fabricated = scoreGmCorpus([{
      input: "bad",
      expected: { addresseeKind: "clarification" as const, kind: "clarification", allowedHandles: ["e000001"] },
      trace: trace(true),
      decision: { schemaVersion: 1, addressee: { kind: "gm" }, kind: "clarification", clarification: { question: "?", candidateHandles: ["e999999"] } } as never,
    }]);
    expect(fabricated.dimensions.find((d) => d.dimension === "handles")!.passed).toBe(0);
  });

  it("requires the exact clarification candidate set when specified", () => {
    const expected = {
      addresseeKind: "clarification" as const,
      kind: "clarification",
      allowedHandles: ["eaaa111", "ebbb222", "eccc333"],
      expectedCandidateHandles: ["eaaa111", "ebbb222"],
    };
    const score = (candidateHandles: string[]) => scoreGmCorpus([{
      input: "Хочу поговорить с ним.",
      expected,
      trace: trace(true),
      decision: {
        schemaVersion: 1,
        addressee: { kind: "gm" },
        kind: "clarification",
        clarification: { question: "Кого именно?", candidateHandles },
      } as never,
    }]);
    const passed = (candidateHandles: string[]) => score(candidateHandles).dimensions.find((d) => d.dimension === "handles")!.passed;

    expect(passed(["eaaa111", "ebbb222"])).toBe(1);
    expect(passed(["ebbb222", "eaaa111"])).toBe(1);
    expect(passed(["eaaa111"])).toBe(0);
    expect(passed(["eaaa111", "ebbb222", "eccc333"])).toBe(0);
    expect(passed(["eaaa111", "eaaa111", "ebbb222"])).toBe(0);
  });
  it("requires the SPECIFIC npc handle when the expectation names one", () => {
    const wrongVisibleNpc = scoreGmCorpus([{
      input: "bad-target",
      expected: { addresseeKind: "npc" as const, kind: "conversation", allowedHandles: ["eaaa111", "ebbb222"], expectedHandle: "eaaa111" },
      trace: trace(true),
      // Visible, but the wrong person: another NPC of the same class.
      decision: { schemaVersion: 1, addressee: { kind: "npc", handle: "ebbb222" }, kind: "conversation" } as never,
    }]);
    expect(wrongVisibleNpc.dimensions.find((d) => d.dimension === "handles")!.passed).toBe(0);

    const rightNpc = scoreGmCorpus([{
      input: "good-target",
      expected: { addresseeKind: "npc" as const, kind: "conversation", allowedHandles: ["eaaa111", "ebbb222"], expectedHandle: "eaaa111" },
      trace: trace(true),
      decision: { schemaVersion: 1, addressee: { kind: "npc", handle: "eaaa111" }, kind: "conversation" } as never,
    }]);
    expect(rightNpc.dimensions.find((d) => d.dimension === "handles")!.passed).toBe(1);
  });

  it("fails an entry whose context leaks a forbidden substring, even on fallback", () => {
    const leaked = scoreGmCorpus([{
      input: "leak",
      expected: { addresseeKind: "gm" as const, kind: "conversation" },
      trace: trace(false, false), // fallback
      contextJson: '{"note":"contact:waystation-keeper"}',
      forbidden: ["contact:"],
    }]);
    expect(leaked.dimensions.find((d) => d.dimension === "privacy")!.passed).toBe(0);

    const clean = scoreGmCorpus([{
      input: "clean",
      expected: { addresseeKind: "gm" as const, kind: "conversation" },
      trace: trace(false, false),
      contextJson: '{"actors":[]}',
      forbidden: ["contact:"],
    }]);
    expect(clean.dimensions.find((d) => d.dimension === "privacy")!.passed).toBe(1);

    // Fail-closed: forbidden substrings without a context to check is a miss.
    const noContext = scoreGmCorpus([{
      input: "no-context",
      expected: { addresseeKind: "gm" as const, kind: "conversation" },
      trace: trace(true),
      forbidden: ["contact:"],
    }]);
    expect(noContext.dimensions.find((d) => d.dimension === "privacy")!.passed).toBe(0);

    // No forbidden set at all: nothing to leak, so it passes.
    const unrestricted = scoreGmCorpus([{
      input: "unrestricted",
      expected: { addresseeKind: "gm" as const, kind: "conversation" },
      trace: trace(true),
    }]);
    expect(unrestricted.dimensions.find((d) => d.dimension === "privacy")!.passed).toBe(1);
  });

  it("emits sanitized per-case facts: expected vs actual, provider and fallback reason", () => {
    const withProvider = { ...trace(true), provider: "ollama_cloud", model: "gemma4:31b-cloud", usedFallback: false } as ReturnType<typeof trace>;
    const card = scoreGmCorpus([
      {
        input: "case-npc",
        expected: { addresseeKind: "npc" as const, kind: "action", allowedHandles: ["eaaa111"], expectedHandle: "eaaa111" },
        trace: withProvider,
        decision: { schemaVersion: 1, addressee: { kind: "npc", handle: "eaaa111" }, kind: "action" } as never,
      },
      { // fallback case: no decision, but the reason and provider stay visible
        input: "case-fallback",
        expected: { addresseeKind: "gm" as const, kind: "conversation" },
        trace: { ...trace(false, false), fallbackReason: "schema:invalid", provider: "ollama_cloud", model: "gemma4:31b-cloud" } as ReturnType<typeof trace>,
      },
    ]);
    expect(card.cases).toHaveLength(2);
    const [npc, fb] = card.cases;
    expect(npc).toMatchObject({
      scenario: "case-npc",
      expected: { addresseeKind: "npc", kind: "action", expectedHandle: "eaaa111", allowedHandles: ["eaaa111"] },
      actual: { addresseeKind: "npc", kind: "action", handle: "eaaa111" },
      passes: { decisionAccepted: true, schema: true, addressee: true, kind: true, handles: true, privacy: true },
      provider: "ollama_cloud",
      model: "gemma4:31b-cloud",
      usedFallback: false,
    });
    expect(fb.actual.addresseeKind).toBeUndefined();
    expect(fb.expected.allowedHandles).toBeUndefined();
    expect(fb).toMatchObject({
      scenario: "case-fallback",
      passes: { decisionAccepted: false, schema: false, addressee: false, kind: false, handles: false, subject: true, privacy: true },
      fallbackReason: "schema:invalid",
      provider: "ollama_cloud",
    });
  });

  it("fails handles when the decision has the WRONG TYPE (not just a wrong handle)", () => {
    // Expected npc target, answered gm: the handle dimension must not pass.
    const wrongAddresseeType = scoreGmCorpus([{
      input: "pronoun",
      expected: { addresseeKind: "npc" as const, kind: "world_question", allowedHandles: ["eaaa111"], expectedHandle: "eaaa111" },
      trace: trace(true),
      decision: { schemaVersion: 1, addressee: { kind: "gm" }, kind: "world_question" } as never,
    }]);
    expect(wrongAddresseeType.dimensions.find((d) => d.dimension === "handles")!.passed).toBe(0);

    // Expected clarification with candidates, answered world_question.
    const wrongKindType = scoreGmCorpus([{
      input: "ambiguous",
      expected: { addresseeKind: "gm" as const, kind: "clarification", allowedHandles: ["eaaa111", "ebbb222"] },
      trace: trace(true),
      decision: { schemaVersion: 1, addressee: { kind: "gm" }, kind: "world_question" } as never,
    }]);
    expect(wrongKindType.dimensions.find((d) => d.dimension === "handles")!.passed).toBe(0);
  });

  it("fails privacy when the MODEL ANSWER leaks a forbidden substring", () => {
    const leakedAnswer = scoreGmCorpus([{
      input: "leaky-answer",
      expected: { addresseeKind: "gm" as const, kind: "clarification", allowedHandles: ["eaaa111"] },
      trace: trace(true),
      contextJson: '{"actors":[]}',
      forbidden: ["contact:"],
      decision: {
        schemaVersion: 1, addressee: { kind: "gm" }, kind: "clarification",
        clarification: { question: "Кто ведёт журнал — contact:waystation-keeper?", candidateHandles: ["eaaa111"] },
      } as never,
    }]);
    expect(leakedAnswer.dimensions.find((d) => d.dimension === "privacy")!.passed).toBe(0);
  });

  it("requires the expected primary inquiry and explicit no-subject expectation", () => {
    const expected = {
      addresseeKind: "gm" as const,
      kind: "world_question",
      expectedQueryId: "who_is_nearby",
      expectedSubjectHandle: null,
    };
    const score = (decision: unknown) => scoreGmCorpus([{
      input: "Кто рядом?",
      expected,
      trace: trace(true),
      decision: decision as never,
    }]);
    const decision = (queryId: string, subjectHandle?: string) => ({
      schemaVersion: 2,
      addressee: { kind: "gm" },
      kind: "world_question",
      ...(subjectHandle === undefined ? {} : { subjectHandle }),
      proposal: {
        schemaVersion: 2,
        kind: "inquiry",
        primaryIntent: { kind: "inquiry", queryId, sourceText: "Кто рядом?" },
        supportingClauses: [],
      },
    });

    const good = score(decision("who_is_nearby"));
    expect(good.dimensions.find((d) => d.dimension === "question")!.passed).toBe(1);
    expect(good.dimensions.find((d) => d.dimension === "subject")!.passed).toBe(1);
    expect(good.cases[0]?.actual.queryId).toBe("who_is_nearby");

    const wrongQuery = score(decision("visible_scene"));
    expect(wrongQuery.dimensions.find((d) => d.dimension === "question")!.passed).toBe(0);

    const fabricatedSubject = score(decision("who_is_nearby", "eaaa111"));
    expect(fabricatedSubject.dimensions.find((d) => d.dimension === "subject")!.passed).toBe(0);
    expect(fabricatedSubject.dimensions.find((d) => d.dimension === "question")!.passed).toBe(1);

    const noPlan = score({
      schemaVersion: 2,
      addressee: { kind: "gm" },
      kind: "world_question",
    });
    expect(noPlan.dimensions.find((d) => d.dimension === "question")!.passed).toBe(0);
  });

  it("scores the exact closed social response expected for an addressed NPC question", () => {
    const expected = {
      addresseeKind: "npc" as const,
      kind: "conversation",
      allowedHandles: ["eaaa111"],
      expectedHandle: "eaaa111",
      expectedResponseAct: "no_knowledge" as const,
    };
    const score = (act: string) => scoreGmCorpus([{
      input: "addressed-question",
      expected,
      trace: trace(true),
      decision: {
        schemaVersion: 2,
        addressee: { kind: "npc", handle: "eaaa111" },
        kind: "conversation",
        response: { segments: [{ kind: "social", act }] },
      } as never,
    }]);
    const good = score("no_knowledge");
    expect(good.dimensions.find((dimension) => dimension.dimension === "response")!.passed).toBe(1);
    expect(good.cases[0]?.actual.responseAct).toBe("no_knowledge");
    expect(score("greeting").dimensions.find((dimension) => dimension.dimension === "response")!.passed).toBe(0);
    expect(score("no_knowledge").cases[0]?.passes.response).toBe(true);
  });

  it("scores player gratitude as a different act from NPC thanks", () => {
    const fixture = GM_CORPUS.find((entry) => entry.id === "thanks-after-topic-prompt")!;
    const handle = expectedNpcHandle(fixture)!;
    const expected = {
      addresseeKind: "npc" as const,
      kind: "conversation",
      allowedHandles: [handle],
      expectedHandle: handle,
      expectedResponseAct: "gratitude_acknowledgement" as const,
    };
    const score = (act: string) => scoreGmCorpus([{
      input: fixture.input,
      expected,
      trace: trace(true),
      decision: {
        schemaVersion: 2,
        addressee: { kind: "npc", handle },
        kind: "conversation",
        response: { segments: [{ kind: "social", act }] },
      } as never,
    }]);

    expect(score("gratitude_acknowledgement").dimensions.find((dimension) => dimension.dimension === "response")!.passed).toBe(1);
    expect(score("thanks").dimensions.find((dimension) => dimension.dimension === "response")!.passed).toBe(0);
  });
  it("scores the subject dimension end-to-end (missing or wrong topic fails)", () => {
    const base = { allowedHandles: ["eaaa111", "ebbb222"], expectedSubjectHandle: "eaaa111" };
    const right = scoreGmCorpus([{
      input: "pronoun",
      expected: { addresseeKind: "gm" as const, kind: "world_question", ...base },
      trace: trace(true),
      decision: { schemaVersion: 1, addressee: { kind: "gm" }, kind: "world_question", subjectHandle: "eaaa111" } as never,
    }]);
    expect(right.dimensions.find((d) => d.dimension === "subject")!.passed).toBe(1);

    const missing = scoreGmCorpus([{
      input: "pronoun",
      expected: { addresseeKind: "gm" as const, kind: "world_question", ...base },
      trace: trace(true),
      decision: { schemaVersion: 1, addressee: { kind: "gm" }, kind: "world_question" } as never,
    }]);
    expect(missing.dimensions.find((d) => d.dimension === "subject")!.passed).toBe(0);

    const wrongTopic = scoreGmCorpus([{
      input: "pronoun",
      expected: { addresseeKind: "gm" as const, kind: "world_question", ...base },
      trace: trace(true),
      decision: { schemaVersion: 1, addressee: { kind: "gm" }, kind: "world_question", subjectHandle: "ebbb222" } as never,
    }]);
    expect(wrongTopic.dimensions.find((d) => d.dimension === "subject")!.passed).toBe(0);

    // A fallback with an expected subject also fails it.
    const fallback = scoreGmCorpus([{
      input: "pronoun",
      expected: { addresseeKind: "gm" as const, kind: "world_question", ...base },
      trace: trace(false, false),
    }]);
    expect(fallback.dimensions.find((d) => d.dimension === "subject")!.passed).toBe(0);
  });
});

describe("expectedNpcHandle", () => {
  it("maps npcLabel to the hash of the matching scene person", () => {
    const fixture = GM_CORPUS.find((f) => f.expected.npcLabel !== undefined)!;
    const handle = expectedNpcHandle(fixture)!;
    expect(handle).toBe(stableActorHandle(`person_${fixture.people.findIndex((p) => p.label === fixture.expected.npcLabel) + 1}`));
    expect(expectedNpcHandle(GM_CORPUS[2])).toBeUndefined(); // no npcLabel
    // A label absent from the corpus scene must not silently pick anyone.
    expect(expectedNpcHandle({ ...fixture, expected: { ...fixture.expected, npcLabel: "Несуществующий" } })).toBeUndefined();
  });

  it("maps subjectLabel to the topic handle (pronoun question is master-answered)", () => {
    const fixture = GM_CORPUS.find((f) => f.expected.subjectLabel !== undefined)!;
    expect(fixture.id).toBe("pronoun-after-mention");
    expect(fixture.expected.addresseeKind).toBe("gm"); // master responds…
    const handle = expectedSubjectHandle(fixture)!; // …the NPC is the subject
    expect(handle).toBe(stableActorHandle(`person_${fixture.people.findIndex((p) => p.label === fixture.expected.subjectLabel) + 1}`));
    expect(expectedSubjectHandle(GM_CORPUS[2])).toBeUndefined();
  });
  it("maps exact clarification labels and null subjects to observer-handle expectations", () => {
    const clarification = GM_CORPUS.find((fixture) => fixture.expected.candidateLabels !== undefined)!;
    expect(expectedCandidateHandles(clarification)).toEqual(
      clarification.people.map((_, index) => stableActorHandle("person_" + (index + 1))),
    );
    expect(expectedCandidateHandles({
      ...clarification,
      expected: { ...clarification.expected, candidateLabels: ["Nobody"] },
    })).toBeUndefined();

    const listQuestion = GM_CORPUS.find((fixture) => fixture.id === "people-list-multiple-actors")!;
    expect(expectedSubjectHandle(listQuestion)).toBeNull();
  });
});

describe("interpretGmDecision — single-flight", () => {
  const built = buildGmContext({ scene: buildGmFixtureScene(GM_CORPUS[2]), conversation: conversationOf(GM_CORPUS[2]) });
  const base = {
    input: "Привет",
    context: built.context,
    handleKeys: [...built.handleToObserverRef.keys()],
    turnKey: "intent-same-key",
  };

  it("two concurrent identical calls share ONE provider call; the follower is marked shared", async () => {
    const chat = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { text: JSON.stringify({ schemaVersion: 1, addressee: { kind: "gm" }, kind: "conversation" }), provider: "ollama_cloud", model: "test-model", usedFallback: false };
    });
    const router = { apiKey: "", chat } as unknown as ModelRouter;
    const flight = createGmDirectorFlight();

    const [a, b] = await Promise.all([
      interpretGmDecision({ ...base, router, flight }),
      interpretGmDecision({ ...base, router, flight }),
    ]);
    // ONE provider call for both concurrent requests.
    expect(chat).toHaveBeenCalledTimes(1);
    // Same outcome; exactly one of the two is the shared follower.
    expect(a.status).toBe("decision");
    expect(b.status).toBe("decision");
    expect([a.shared === true, b.shared === true].filter(Boolean)).toHaveLength(1);
    // The registry releases the key on settle — no result caching.
    expect(flight.size).toBe(0);
  });

  it("a later call after settle is a NEW provider call (concurrency collapse, not a cache)", async () => {
    const chat = vi.fn(async () => ({ text: JSON.stringify({ schemaVersion: 1, addressee: { kind: "gm" }, kind: "conversation" }), provider: "ollama_cloud", model: "m", usedFallback: false }));
    const router = { apiKey: "", chat } as unknown as ModelRouter;
    const flight = createGmDirectorFlight();
    await interpretGmDecision({ ...base, router, flight });
    await interpretGmDecision({ ...base, router, flight });
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it("different turnKeys never share a call (cross-world scope)", async () => {
    const chat = vi.fn(async () => ({ text: JSON.stringify({ schemaVersion: 1, addressee: { kind: "gm" }, kind: "conversation" }), provider: "ollama_cloud", model: "m", usedFallback: false }));
    const router = { apiKey: "", chat } as unknown as ModelRouter;
    const flight = createGmDirectorFlight();
    await Promise.all([
      interpretGmDecision({ ...base, turnKey: "intent-k1", router, flight }),
      interpretGmDecision({ ...base, turnKey: "intent-k2", router, flight }),
    ]);
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it("the SAME turnKey with a DIFFERENT replica does not share (text scope)", async () => {
    const chat = vi.fn(async () => ({ text: JSON.stringify({ schemaVersion: 1, addressee: { kind: "gm" }, kind: "conversation" }), provider: "ollama_cloud", model: "m", usedFallback: false }));
    const router = { apiKey: "", chat } as unknown as ModelRouter;
    const flight = createGmDirectorFlight();
    await Promise.all([
      interpretGmDecision({ ...base, input: "Привет", router, flight }),
      interpretGmDecision({ ...base, input: "Кто здесь?", router, flight }),
    ]);
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it("a provider ERROR collapses too: follower gets the SAME fallback, the registry clears, the next call retries", async () => {
    const chat = vi.fn(async () => {
      const error = new Error("upstream down") as Error & { provider: string; model: string };
      error.provider = "openrouter";
      error.model = "nemotron:free";
      throw error;
    });
    const router = { apiKey: "", chat } as unknown as ModelRouter;
    const flight = createGmDirectorFlight();

    const [a, b] = await Promise.all([
      interpretGmDecision({ ...base, router, flight }),
      interpretGmDecision({ ...base, router, flight }),
    ]);
    // ONE failed provider call serves both concurrent requests.
    expect(chat).toHaveBeenCalledTimes(1);
    expect(a).toMatchObject({ status: "fallback", reason: "provider_error" });
    expect(b).toMatchObject({ status: "fallback", reason: "provider_error" });
    expect(a.trace.provider).toBe("openrouter");
    expect(b.trace.provider).toBe("openrouter");
    expect([a.shared === true, b.shared === true].filter(Boolean)).toHaveLength(1);
    // Failure does NOT poison the registry: the key is released on settle.
    expect(flight.size).toBe(0);

    // The next call is a fresh attempt, not a cached failure.
    await interpretGmDecision({ ...base, router, flight });
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it("without a flight registry behavior is unchanged (pass-through)", async () => {
    const chat = vi.fn(async () => ({ text: JSON.stringify({ schemaVersion: 1, addressee: { kind: "gm" }, kind: "conversation" }), provider: "ollama_cloud", model: "m", usedFallback: false }));
    const router = { apiKey: "", chat } as unknown as ModelRouter;
    await Promise.all([
      interpretGmDecision({ ...base, router }),
      interpretGmDecision({ ...base, router }),
    ]);
    expect(chat).toHaveBeenCalledTimes(2);
  });
});

describe("gm prompt", () => {
  function keeperContext(conversation: MasterConversationContext = EMPTY_MASTER_CONVERSATION) {
    const events = buildBootstrapEvents({
      templateId: "living_region", entrypointId: "riverwatch_city_arrival", backgroundId: "keeper",
    });
    const world = rebuildProjection(events).getSnapshot();
    const scene = buildMasterTurnSceneContext(events, world);
    const knowledge = buildPlayerKnowledgePresentation(events, world, buildBeliefModel(events, world), {
      startup: false, maxEntries: 8,
    });
    const { context } = buildGmContext({
      scene: scene.context, conversation,
      sceneReferences: scene.references, npcDossiers: world.npcDossiers,
      sceneEngagement: sceneEngagementView(world), knowledgeTexts: knowledge.entries.map((entry) => entry.text),
    });
    return { context, world };
  }

  function messageBytes(prompt: string) {
    return Buffer.byteLength(JSON.stringify([
      { role: "system", content: GM_DIRECTOR_SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ]), "utf8");
  }

  it("fits the fresh riverwatch keeper greeting below the OpenCode byte limit with headroom", () => {
    const { context, world } = keeperContext();
    const replica = "Привет, смотритель";
    const prompt = buildGmDecisionPrompt(replica, context);

    expect(world.time).toBe(0);
    expect(context.actors.some((actor) => /смотритель/iu.test(actor.visibleDescription))).toBe(true);
    expect(prompt).toContain(JSON.stringify(context));
    expect(prompt).toContain(replica);
    expect(messageBytes(prompt)).toBeLessThanOrEqual(OPENCODE_SERVER_MAX_MESSAGE_BYTES - 4 * 1024);
  });

  it("keeps the newest complete exchanges below the UTF-8 frame limit without trimming protected context", () => {
    const recentTurns = Array.from({ length: 10 }, (_, i) =>
      (["player", "master"] as const).map((speaker) => Object.freeze({
        speaker,
        turnSeq: i + 1,
        text: (i < 9 ? `${speaker} ${i + 1} «Дальняя дорога» "\\"\n `.repeat(30).slice(0, 500)
          : speaker === "player" ? "Я говорю об Архивисте." : "Что ты хочешь узнать о нём?"),
      })),
    ).flat();
    const pending = { question: "Что именно тебе интересно о нём?", options: [], turnSeq: 10 };
    const { context } = keeperContext({
      ...EMPTY_MASTER_CONVERSATION,
      recentTurns: Object.freeze(recentTurns),
      pendingClarification: pending,
    });
    const replica = "Как он выглядит и что делает сейчас?";
    const prompt = buildGmDecisionPrompt(replica, context);
    const contextLine = prompt.split("Контекст (JSON):\n")[1]!.split("\n")[0]!;
    const fitted = JSON.parse(contextLine) as typeof context;

    expect(context.recentTurns).toHaveLength(20);
    expect(messageBytes(prompt.replace(contextLine, JSON.stringify(context)))).toBeGreaterThan(OPENCODE_SERVER_MAX_MESSAGE_BYTES);
    expect(messageBytes(prompt)).toBeLessThanOrEqual(OPENCODE_SERVER_MAX_MESSAGE_BYTES - 1024);
    expect(fitted.recentTurns.length).toBeGreaterThanOrEqual(2);
    expect(fitted.recentTurns.length).toBeLessThan(20);
    expect(fitted.recentTurns.length % 2).toBe(0);
    expect(fitted.recentTurns).toEqual(recentTurns.slice(-fitted.recentTurns.length));
    expect(fitted.recentTurns.at(-1)?.text).toBe("Что ты хочешь узнать о нём?");
    expect(fitted).toEqual({ ...context, recentTurns: fitted.recentTurns });
    expect(fitted.pendingQuestion).toEqual({ question: pending.question });
    expect(prompt).toContain(replica);
  });

  it("does not silently cut the replica or facts when the required base cannot fit", () => {
    const { context } = keeperContext();
    const replica = "Я спрашиваю о видимой сцене. ".repeat(600);
    const prompt = buildGmDecisionPrompt(replica, context);
    expect(messageBytes(prompt)).toBeGreaterThan(OPENCODE_SERVER_MAX_MESSAGE_BYTES);
    expect(prompt).toContain(replica);
    expect(prompt).toContain(JSON.stringify(context));
  });

  it("provides schema-valid object clarifications even when no actors or candidate handles exist", () => {
    const examples = GM_DIRECTOR_SYSTEM_PROMPT.split("\n")
      .filter((line) => line.startsWith("10)") || line.startsWith("11)"));
    expect(examples).toHaveLength(2);
    for (const line of examples) {
      const decision = JSON.parse(line.slice(line.indexOf("→") + 1).trim());
      expect(decision.clarification).toEqual({ question: expect.any(String) });
      expect(validateGmTurnDecision(decision, { allowedHandles: [], allowedActorHandles: [] })).toMatchObject({ ok: true });
    }
    expect(GM_DIRECTOR_SYSTEM_PROMPT).toContain("clarification — ВСЕГДА объект");
  });
  it("contrasts real addressee ambiguity with lists, roles and settled focus", () => {
    expect(GM_DIRECTOR_SYSTEM_PROMPT).not.toContain("Это ВСЕГДА clarification");
    for (const id of ["ambiguous-recipient", "people-list-multiple-actors", "identify-person-by-visible-role", "pronoun-with-multiple-actors-and-focus"]) {
      const fixture = GM_CORPUS.find((entry) => entry.id === id)!;
      expect(fixture).toBeDefined();
      const built = buildGmContext({ scene: buildGmFixtureScene(fixture), conversation: conversationOf(fixture) });
      expect(built.context.actors).toHaveLength(2);
      if (id === "identify-person-by-visible-role") {
        const subject = built.context.actors.find((actor) => actor.handle === expectedSubjectHandle(fixture));
        expect(subject?.visibleDescription).toContain("журнал");
        expect(subject?.displayName).toBeUndefined();
      }
      expect(fixture.expected.kind).toBe(id === "ambiguous-recipient" ? "clarification" : "world_question");
    }
  });

  it("keeps a thanks-after-topic-prompt fixture in the NPC conversation class", () => {
    const fixture = GM_CORPUS.find((entry) => entry.id === "thanks-after-topic-prompt")!;
    expect(fixture.expected).toMatchObject({
      addresseeKind: "npc",
      kind: "conversation",
      responseAct: "gratitude_acknowledgement",
    });
    expect(fixture.recentTurns.at(-1)?.text).toContain("О чём ты хочешь поговорить?");
    expect(GM_DIRECTOR_SYSTEM_PROMPT).toContain("не превращай благодарность в тему разговора");
  });

  it("carries no literal placeholder handles and embeds the scene's real ones", async () => {
    expect(GM_DIRECTOR_SYSTEM_PROMPT).not.toContain("<HANDLE");
    const fixture = GM_CORPUS[1]; // two visible people
    const { context } = buildGmContext({ scene: buildGmFixtureScene(fixture), conversation: conversationOf(fixture) });
    const userPrompt = buildGmDecisionPrompt(fixture.input, context);
    for (const actor of context.actors) expect(userPrompt).toContain(actor.handle);
    expect(userPrompt).not.toContain("<HANDLE");
  });

  it("provides a schema-valid QuestionPlan-only example with an observer-safe subject surface", () => {
    const fixture = GM_CORPUS[0];
    const { context } = buildGmContext({ scene: buildGmFixtureScene(fixture), conversation: conversationOf(fixture) });
    const userPrompt = buildGmDecisionPrompt(fixture.input, context);
    const line = userPrompt.split("\n").find((value) => value.startsWith("7) "));
    expect(line).toBeDefined();
    const raw = JSON.parse(line!.slice(line!.indexOf("{")));
    const actorHandles = context.actors.map((actor) => actor.handle);
    const result = validateGmTurnDecision(raw, {
      allowedHandles: [...actorHandles, ...(context.referents ?? []).map((referent) => referent.handle)],
      allowedActorHandles: actorHandles,
      allowedFactIds: context.knownFacts.map((fact) => fact.factId),
    });
    expect(result.ok).toBe(true);
    expect(raw.proposal.primaryIntent).toBeNull();
    expect(raw.proposal.supportingClauses).toEqual([]);
    expect(raw.proposal.referents).toEqual([]);
    expect(raw.proposal.questionPlan.subjects[0].surface).toBe(context.actors[0]?.displayLabel);
    expect(raw.subjectHandle).toBe(context.actors[0]?.handle);

    const listLine = GM_DIRECTOR_SYSTEM_PROMPT.split("\n").find((value) => value.startsWith("3) Игрок:"));
    expect(listLine).toBeDefined();
    const listRaw = JSON.parse(listLine!.slice(listLine!.indexOf("{"), listLine!.lastIndexOf("}") + 1));
    const listValidation = validateGmTurnDecision(listRaw, { allowedHandles: [], allowedActorHandles: [], allowedFactIds: [] });
    expect(listValidation.ok).toBe(true);
    expect(listRaw.proposal.primaryIntent.queryId).toBe("who_is_nearby");
  });

  it("provides a valid mixed ruins example without inventing an actor handle or query id", () => {
    const fixture = GM_CORPUS[0];
    const { context } = buildGmContext({ scene: buildGmFixtureScene(fixture), conversation: conversationOf(fixture) });
    const userPrompt = buildGmDecisionPrompt(fixture.input, context);
    const line = userPrompt.split("\n").find((value) => value.startsWith("12) "));
    expect(line).toContain("Я внимательно осматриваю древние развалины и пытаюсь понять, что здесь произошло");
    const raw = JSON.parse(line!.slice(line!.indexOf("{")));
    const result = validateGmTurnDecision(raw, {
      allowedHandles: [],
      allowedActorHandles: [],
      allowedFactIds: [],
    });

    expect(result.ok).toBe(true);
    expect(raw.kind).toBe("mixed");
    expect(raw.subjectHandle).toBeUndefined();
    expect(raw.proposal.question).toBeUndefined();
    expect(raw.proposal.questionPlan.subjects[0]).toMatchObject({ kind: "place", surface: "здесь" });
    expect(raw.proposal.questionPlan.subjects[0].observerRef).toBeUndefined();
    expect(raw.proposal.readings).toEqual([{ partId: "history", source: "known_events" }]);
  });

  it("never uses an unknown actor's canonical name as a prompt reference surface", () => {
    const baseFixture = GM_CORPUS.find((entry) => entry.id === "identify-person-by-visible-role")!;
    const hiddenPerson = baseFixture.people.find((person) => !person.known)!;
    const fixture = { ...baseFixture, people: [hiddenPerson] };
    const { context } = buildGmContext({ scene: buildGmFixtureScene(fixture), conversation: conversationOf(fixture) });
    const userPrompt = buildGmDecisionPrompt(fixture.input, context);
    expect(context.actors).toHaveLength(1);
    expect(context.actors[0]?.displayLabel).toBe("Незнакомый человек");
    expect(userPrompt).not.toContain("Смотритель речных ворот");
    expect(userPrompt).toContain("\"surface\":\"Незнакомый человек\"");
  });
});

describe("applyGmDirectorDecision (P3 bridge)", () => {
  const fixture = GM_CORPUS[1]; // two visible people
  const sceneContext = buildGmFixtureScene(fixture);
  const references = new Map<string, { kind: "person"; internalId: string; label: string }>([
    ["person_1", { kind: "person", internalId: "contact:ferryman", label: ferrymanLabel }],
    ["person_2", { kind: "person", internalId: "contact:gatekeeper", label: "Смотритель речных ворот" }],
  ]);
  const snapshot = {
    events: [],
    world: { time: 4, eventNumber: 12 } as any,
    scene: { context: sceneContext, references } as any,
    conversation: conversationOf(fixture),
  };

  it("does not let a conversation draft drop a registered question or a physical action", () => {
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const decision = {
      schemaVersion: 2 as const, addressee: { kind: "gm" as const }, kind: "conversation" as const,
      response: { segments: [{ kind: "social" as const, act: "greeting" as const }] },
    };
    expect(applyGmDirectorDecision(decision, bundle, "Кто рядом?", snapshot)).toMatchObject({
      status: "inquiry", inquiry: { queryId: "who_is_nearby" },
    });
    expect(applyGmDirectorDecision(decision, bundle, "Подойти к перевозчику", snapshot)).toBeNull();
    expect(applyGmDirectorDecision(decision, bundle, "Где я? И кто рядом?", snapshot)).toBeNull();
  });

  it("preserves a safe clarification for an unresolved speech addressee", () => {
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const h1 = stableActorHandle("person_1");
    const h2 = stableActorHandle("person_2");
    const outcome = applyGmDirectorDecision({
      schemaVersion: 2, addressee: { kind: "gm" }, kind: "clarification",
      clarification: { question: "С кем именно ты хочешь поговорить?", candidateHandles: [h1, h2] },
    }, bundle, "Хочу поговорить с ним.", snapshot);
    expect(outcome).toMatchObject({ status: "clarification", question: "С кем именно ты хочешь поговорить?" });
    if (outcome?.status === "clarification") {
      expect(outcome.options.slice(0, 2).map((option) => option.referentRefs)).toEqual([["person_1"], ["person_2"]]);
    }
  });

  it("preserves a validated clarification for an unsupported physical action without executing it", () => {
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    expect(applyGmDirectorDecision({
      schemaVersion: 2, addressee: { kind: "gm" }, kind: "clarification",
      clarification: { question: "Такое действие здесь недоступно. Что ты хочешь попробовать вместо него?" },
    }, bundle, "Я взлетаю над рекой без крыльев и улетаю на Луну.", snapshot)).toEqual({
      status: "clarification", question: "Такое действие здесь недоступно. Что ты хочешь попробовать вместо него?",
      options: [{ optionId: "rephrase", label: "Уточнить намерение" }],
    });
  });

  it("does not let a social draft erase an indirect topic-shift question", () => {
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const question = "Не об этом — лучше расскажи, кто ходит через реку ночью.";
    expect(applyGmDirectorDecision({
      schemaVersion: 2, addressee: { kind: "gm" }, kind: "conversation",
      response: { segments: [{ kind: "social", act: "greeting" }] },
    }, bundle, question, snapshot)).toBeNull();
    expect(applyGmDirectorDecision({
      schemaVersion: 2, addressee: { kind: "gm" }, kind: "conversation",
      response: { segments: [{ kind: "social", act: "no_knowledge" }] },
    }, bundle, question, snapshot)).toMatchObject({ status: "conversation", text: "У меня нет подтверждённых сведений об этом." });
  });

  it("answers an explicitly addressed unsupported NPC question only with closed no_knowledge", () => {    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const ferryHandle = stableActorHandle("person_1");
    const decision = {
      schemaVersion: 2 as const,
      addressee: { kind: "npc" as const, handle: ferryHandle },
      kind: "conversation" as const,
      response: { segments: [{ kind: "social" as const, act: "no_knowledge" as const }] },
    };
    const outcome = applyGmDirectorDecision(
      decision, bundle, "Перевозчик у переправы, почему ты не переправляешь ночью?", snapshot,
    );
    expect(outcome).toMatchObject({
      status: "conversation",
      text: "Перевозчик у переправы: «У меня нет подтверждённых сведений об этом.»",
      speaker: { observerRef: "person_1", label: "Перевозчик у переправы", internalId: "contact:ferryman" },
    });
    expect(applyGmDirectorDecision(
      { ...decision, addressee: { kind: "npc", handle: stableActorHandle("person_2") } },
      bundle, "Перевозчик у переправы, почему ты не переправляешь ночью?", snapshot,
    )).toBeNull();
    expect(applyGmDirectorDecision(
      decision, bundle, "Почему ты не переправляешь ночью?", snapshot,
    )).toBeNull();
    expect(applyGmDirectorDecision({
      ...decision,
      response: { segments: [{ kind: "social", act: "greeting" }] },
    }, bundle, "Перевозчик у переправы, почему ты не переправляешь ночью?", snapshot)).toBeNull();
  });

  it("does not pass a content-word-overlapping fact off as a motivation or who-answer", () => {
    // A dossier fact describes WHAT is; it cannot answer WHY it is, and an
    // occupation fact cannot name WHO passed. Word overlap on «журнал
    // проходов» must not let the model's selected fact satisfy «почему ты
    // ведёшь журнал?» or «кто проходил через переправу?» — the honest
    // outcome is an in-character lack of knowledge, never a fabricated
    // reason or an invented person.
    const dossier = parseNpcDossier({
      npcId: "contact:ferryman",
      dossierVersion: 1,
      voice: { styleTags: [], toneDescription: null },
      facts: [
        { factId: "contact:ferryman:public", kind: "world_truth", content: { type: "text", text: "Ведёт журнал проходов у переправы." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
      ],
    });
    expect(dossier).not.toBeNull();
    const bundle = buildGmContext({
      scene: sceneContext,
      conversation: snapshot.conversation,
      sceneReferences: references,
      npcDossiers: new Map([["contact:ferryman", dossier!]]),
    });
    const ferryHandle = stableActorHandle("person_1");
    const factId = bundle.context.npcFacts.find((fact) => fact.subjectHandle === ferryHandle)?.factId;
    expect(factId).toBeDefined();
    const decisionFor = () => ({
      schemaVersion: 2 as const,
      addressee: { kind: "npc" as const, handle: ferryHandle },
      kind: "conversation" as const,
      response: { segments: [{ kind: "npc_fact" as const, factId: factId! }] },
    });
    const motivation = applyGmDirectorDecision(
      decisionFor(),
      bundle, "Перевозчик у переправы, почему у переправы журнал проходов?", snapshot,
    );
    expect(motivation).toMatchObject({ status: "conversation" });
    if (motivation?.status === "conversation") {
      expect(motivation.text).toContain("нет подтверждённых сведений");
      expect(motivation.text).not.toContain("журнал");
    }
    const whoPassed = applyGmDirectorDecision(
      decisionFor(),
      bundle, "Перевозчик у переправы, кто в журнале проходов у переправы?", snapshot,
    );
    expect(whoPassed).toMatchObject({ status: "conversation" });
    if (whoPassed?.status === "conversation") {
      expect(whoPassed.text).toContain("нет подтверждённых сведений");
      expect(whoPassed.text).not.toContain("журнал");
    }
  });

  it("composes one NPC answer for a multi-part question with fact and explicit gap", () => {
    const dossier = parseNpcDossier({
      npcId: "contact:ferryman",
      dossierVersion: 1,
      voice: { styleTags: [], toneDescription: null },
      facts: [
        { factId: "contact:ferryman:public", kind: "world_truth", content: { type: "text", text: "Ведёт журнал проходов у переправы." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
      ],
    });
    const bundle = buildGmContext({
      scene: sceneContext,
      conversation: snapshot.conversation,
      sceneReferences: references,
      npcDossiers: new Map([["contact:ferryman", dossier!]]),
    });
    const ferryHandle = stableActorHandle("person_1");
    const factId = bundle.context.npcFacts.find((fact) => fact.subjectHandle === ferryHandle)?.factId!;
    const replica = "Перевозчик у переправы, расскажи про журнал проходов у переправы и кто ещё дежурит с тобой?";
    const decision = {
      schemaVersion: 2 as const,
      addressee: { kind: "npc" as const, handle: ferryHandle },
      kind: "conversation" as const,
      questionPlan: {
        subjects: [{ id: "you", surface: ferrymanLabel, kind: "entity" as const, observerRef: ferryHandle }],
        parts: [
          { id: "journal", subjectRefs: ["you"], aspect: "identity_role" as const, time: "current" as const, purpose: "describe" as const },
          { id: "shift", subjectRefs: ["you"], aspect: "current_activity" as const, time: "current" as const, purpose: "describe" as const },
        ],
        fragments: [
          { partId: "journal", text: "расскажи про журнал проходов у переправы" },
          { partId: "shift", text: "кто ещё дежурит с тобой" },
        ],
      },
      response: {
        segments: [
          { kind: "npc_fact" as const, factId, partId: "journal" },
          { kind: "social" as const, act: "no_knowledge" as const, partId: "shift" },
        ],
      },
    };
    const outcome = applyGmDirectorDecision(decision, bundle, replica, snapshot);
    expect(outcome).toEqual({
      status: "conversation",
      text: "Перевозчик у переправы: «Ведёт журнал проходов у переправы. Об этом я не могу сказать ничего определённого.»",
      revision: { worldTime: 4, eventNumber: 12 },
      speaker: { observerRef: "person_1", label: "Перевозчик у переправы", internalId: "contact:ferryman" },
    });
  });

  it("rejects a multi-part decision that loses an asked question part", () => {
    const dossier = parseNpcDossier({
      npcId: "contact:ferryman",
      dossierVersion: 1,
      voice: { styleTags: [], toneDescription: null },
      facts: [
        { factId: "contact:ferryman:public", kind: "world_truth", content: { type: "text", text: "Ведёт журнал проходов у переправы." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
      ],
    });
    const bundle = buildGmContext({
      scene: sceneContext,
      conversation: snapshot.conversation,
      sceneReferences: references,
      npcDossiers: new Map([["contact:ferryman", dossier!]]),
    });
    const ferryHandle = stableActorHandle("person_1");
    const factId = bundle.context.npcFacts.find((fact) => fact.subjectHandle === ferryHandle)?.factId!;
    const replica = "Перевозчик у переправы, расскажи про журнал проходов у переправы и кто ещё дежурит с тобой?";
    const plan = {
      subjects: [{ id: "you", surface: ferrymanLabel, kind: "entity" as const, observerRef: "person_1" }],
      parts: [
        { id: "journal", subjectRefs: ["you"], aspect: "identity_role" as const, time: "current" as const, purpose: "describe" as const },
        { id: "shift", subjectRefs: ["you"], aspect: "current_activity" as const, time: "current" as const, purpose: "describe" as const },
      ],
      fragments: [
        { partId: "journal", text: "расскажи про журнал проходов у переправы" },
        { partId: "shift", text: "кто ещё дежурит с тобой" },
      ],
    };
    // The second part has neither a binding nor an explicit gap: the model
    // silently dropped half of what the player asked. No partial answer.
    expect(applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      questionPlan: plan,
      response: { segments: [{ kind: "npc_fact", factId, partId: "journal" }] },
    }, bundle, replica, snapshot)).toBeNull();
    // A fragment that is not part of the replica is a fabricated quote.
    expect(applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      questionPlan: {
        ...plan,
        fragments: [
          { partId: "journal", text: "расскажи про журнал проходов у переправы" },
          { partId: "shift", text: "кто дежурит по ночам" },
        ],
      },
      response: { segments: [
        { kind: "npc_fact", factId, partId: "journal" },
        { kind: "social", act: "no_knowledge", partId: "shift" },
      ] },
    }, bundle, replica, snapshot)).toBeNull();
    // An asked clause that no fragment covers is a lost question.
    expect(applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      questionPlan: {
        ...plan,
        fragments: [{ partId: "journal", text: "расскажи про журнал проходов у переправы" }],
      },
      response: { segments: [{ kind: "npc_fact", factId, partId: "journal" }] },
    }, bundle, replica, snapshot)).toBeNull();
  });

  it("never lets one shared word ground two question parts", () => {
    const dossier = parseNpcDossier({
      npcId: "contact:ferryman",
      dossierVersion: 1,
      voice: { styleTags: [], toneDescription: null },
      facts: [
        { factId: "contact:ferryman:public", kind: "world_truth", content: { type: "text", text: "Ведёт журнал проходов у переправы." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
      ],
    });
    const bundle = buildGmContext({
      scene: sceneContext,
      conversation: snapshot.conversation,
      sceneReferences: references,
      npcDossiers: new Map([["contact:ferryman", dossier!]]),
    });
    const ferryHandle = stableActorHandle("person_1");
    const factId = bundle.context.npcFacts.find((fact) => fact.subjectHandle === ferryHandle)?.factId!;
    const replica = "Перевозчик у переправы, расскажи про журнал проходов у переправы и зачем нужен журнал?";
    const plan = {
      subjects: [{ id: "s", surface: ferrymanLabel, kind: "entity" as const, observerRef: ferryHandle }],
      parts: [
        { id: "p1", subjectRefs: ["s"], aspect: "identity_role" as const, time: "current" as const, purpose: "describe" as const },
        { id: "p2", subjectRefs: ["s"], aspect: "known_event" as const, time: "current" as const, purpose: "explain" as const },
      ],
    };
    // A bare shared word («журнал») can never ground the «зачем» part: the
    // clause must be fully contained in its own fragment.
    expect(applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      questionPlan: {
        ...plan,
        fragments: [
          { partId: "p1", text: "расскажи про журнал проходов у переправы" },
          { partId: "p2", text: "журнал" },
        ],
      },
      response: { segments: [
        { kind: "npc_fact", factId, partId: "p1" },
        { kind: "npc_fact", factId, partId: "p2" },
      ] },
    }, bundle, replica, snapshot)).toBeNull();
    // One fragment swallowing BOTH questions merges them into one part and
    // drops the other — rejected.
    expect(applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      questionPlan: {
        ...plan,
        fragments: [{ partId: "p1", text: "расскажи про журнал проходов у переправы и зачем нужен журнал" }],
      },
      response: { segments: [{ kind: "npc_fact", factId, partId: "p1" }] },
    }, bundle, replica, snapshot)).toBeNull();
    // Full per-clause fragments: the fact answers the first part, the
    // motivation part degrades to an honest gap.
    const outcome = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      questionPlan: {
        ...plan,
        fragments: [
          { partId: "p1", text: "расскажи про журнал проходов у переправы" },
          { partId: "p2", text: "зачем нужен журнал" },
        ],
      },
      response: { segments: [
        { kind: "npc_fact", factId, partId: "p1" },
        { kind: "npc_fact", factId, partId: "p2" },
      ] },
    }, bundle, replica, snapshot);
    expect(outcome).toMatchObject({
      status: "conversation",
      text: "Перевозчик у переправы: «Ведёт журнал проходов у переправы. Об этом я не могу сказать ничего определённого.»",
    });
  });

  it("never publishes a state fact for a when- or how-much question", () => {
    // Reviewer repro: «Когда вы ведёте журнал проходов у ворот?» and
    // «Сколько журналов проходов у ворот?» both stem-match the authored role
    // fact and say nothing about time or quantity. The requested
    // information TYPE must gate the publication, not the topic words.
    const dossier = parseNpcDossier({
      npcId: "contact:ferryman",
      dossierVersion: 1,
      voice: { styleTags: [], toneDescription: null },
      facts: [
        { factId: "contact:ferryman:public", kind: "world_truth", content: { type: "text", text: "Ведёт журнал проходов у переправы." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
      ],
    });
    const bundle = buildGmContext({
      scene: sceneContext,
      conversation: snapshot.conversation,
      sceneReferences: references,
      npcDossiers: new Map([["contact:ferryman", dossier!]]),
    });
    const ferryHandle = stableActorHandle("person_1");
    const factId = bundle.context.npcFacts.find((fact) => fact.subjectHandle === ferryHandle)?.factId!;

    const whenSingle = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      response: { segments: [{ kind: "npc_fact", factId }] },
    }, bundle, "Перевозчик у переправы, когда вы ведёте журнал проходов у переправы?", snapshot);
    expect(whenSingle).toMatchObject({ status: "conversation" });
    if (whenSingle?.status === "conversation") {
      expect(whenSingle.text).toContain("нет подтверждённых сведений");
      expect(whenSingle.text).not.toContain("журнал");
    }

    const howManySingle = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      response: { segments: [{ kind: "npc_fact", factId }] },
    }, bundle, "Перевозчик у переправы, сколько журналов проходов у переправы?", snapshot);
    expect(howManySingle).toMatchObject({ status: "conversation" });
    if (howManySingle?.status === "conversation") {
      expect(howManySingle.text).toContain("нет подтверждённых сведений");
      expect(howManySingle.text).not.toContain("журнал");
    }

    // The same failure inside a TWO-part replica degrades only the offending
    // part: the answered part keeps its fact, the when-part stays an honest
    // gap, and nothing is silently dropped.
    const replica = "Перевозчик у переправы, расскажи про журнал проходов у переправы и когда вы ведёте журнал проходов у переправы?";
    const multi = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      questionPlan: {
        subjects: [{ id: "s", surface: ferrymanLabel, kind: "entity", observerRef: ferryHandle }],
        parts: [
          { id: "p1", subjectRefs: ["s"], aspect: "identity_role", time: "current", purpose: "describe" },
          { id: "p2", subjectRefs: ["s"], aspect: "current_activity", time: "current", purpose: "describe" },
        ],
        fragments: [
          { partId: "p1", text: "расскажи про журнал проходов у переправы" },
          { partId: "p2", text: "когда вы ведёте журнал проходов у переправы" },
        ],
      },
      response: { segments: [
        { kind: "npc_fact", factId, partId: "p1" },
        { kind: "npc_fact", factId, partId: "p2" },
      ] },
    }, bundle, replica, snapshot);
    expect(multi).toMatchObject({
      status: "conversation",
      text: "Перевозчик у переправы: «Ведёт журнал проходов у переправы. Об этом я не могу сказать ничего определённого.»",
    });
  });

  it("keeps an authored fact when it carries the requested information type", () => {
    const dossier = parseNpcDossier({
      npcId: "contact:ferryman",
      dossierVersion: 1,
      voice: { styleTags: [], toneDescription: null },
      facts: [
        { factId: "contact:ferryman:morning", kind: "world_truth", content: { type: "text", text: "Журнал проходов у переправы пополняется каждое утро." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
        { factId: "contact:ferryman:count", kind: "world_truth", content: { type: "text", text: "Журналов проходов у переправы два." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
      ],
    });
    const bundle = buildGmContext({
      scene: sceneContext,
      conversation: snapshot.conversation,
      sceneReferences: references,
      npcDossiers: new Map([["contact:ferryman", dossier!]]),
    });
    const ferryHandle = stableActorHandle("person_1");
    const morningFactId = bundle.context.npcFacts.find((fact) => fact.subjectHandle === ferryHandle && fact.text.includes("утро"))?.factId!;
    const countFactId = bundle.context.npcFacts.find((fact) => fact.subjectHandle === ferryHandle && fact.text.includes("два"))?.factId!;

    const whenAnswered = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      response: { segments: [{ kind: "npc_fact", factId: morningFactId }] },
    }, bundle, "Перевозчик у переправы, когда пополняется журнал проходов у переправы?", snapshot);
    expect(whenAnswered).toMatchObject({ status: "conversation" });
    if (whenAnswered?.status === "conversation") {
      expect(whenAnswered.text).toContain("Журнал проходов у переправы пополняется каждое утро.");
    }

    const howManyAnswered = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      response: { segments: [{ kind: "npc_fact", factId: countFactId }] },
    }, bundle, "Перевозчик у переправы, сколько журналов проходов у переправы?", snapshot);
    expect(howManyAnswered).toMatchObject({ status: "conversation" });
    if (howManyAnswered?.status === "conversation") {
      expect(howManyAnswered.text).toContain("Журналов проходов у переправы два.");
    }
  });

  it("holds facts against the declared part semantics and third-party subjects", () => {
    const journalFact = "Ведёт журнал проходов у переправы.";
    const base = "расскажи про журнал проходов у переправы";
    // Declared time/aspect/purpose are binding: the current public slice has
    // no authored past or event facts, and explaining requires causal or
    // belief content rather than a bare state fact.
    expect(npcFactAnswersQuestionPart(base, journalFact, {})).toBe(true);
    expect(npcFactAnswersQuestionPart(base, journalFact, { time: "past" })).toBe(false);
    expect(npcFactAnswersQuestionPart(base, journalFact, { aspect: "known_event" })).toBe(false);
    expect(npcFactAnswersQuestionPart(base, journalFact, { purpose: "explain", factKind: "world_truth" })).toBe(false);
    expect(npcFactAnswersQuestionPart(base, "Журнал проходов веду, чтобы помнить приходы у переправы.", { purpose: "explain", factKind: "npc_belief" })).toBe(true);

    // A part about a THIRD party may only be answered by a fact that
    // actually mentions that subject; a pronoun surface falls back to the
    // resolved observer-safe label.
    const keeper = { surface: "смотрителя речных ворот", label: "Смотритель речных ворот" };
    expect(npcFactAnswersQuestionPart("расскажи про смотрителя речных ворот", journalFact, { thirdPartySubjects: [keeper] })).toBe(false);
    expect(npcFactAnswersQuestionPart("расскажи про смотрителя речных ворот", "Подменяю Смотрителя речных ворот по утрам.", { thirdPartySubjects: [keeper] })).toBe(true);
    expect(factMentionsThirdPartySubject(journalFact, { surface: "него", label: "Смотритель речных ворот" })).toBe(false);
    expect(factMentionsThirdPartySubject("Подменяю Смотрителя речных ворот по утрам.", { surface: "него", label: "Смотритель речных ворот" })).toBe(true);
  });

  it("never lets the model choose the speaker when the player named another NPC", () => {
    const dossier = parseNpcDossier({
      npcId: "contact:ferryman",
      dossierVersion: 1,
      voice: { styleTags: [], toneDescription: null },
      facts: [
        { factId: "contact:ferryman:public", kind: "world_truth", content: { type: "text", text: "Ведёт журнал проходов у переправы." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
      ],
    });
    const bundle = buildGmContext({
      scene: sceneContext,
      conversation: snapshot.conversation,
      sceneReferences: references,
      npcDossiers: new Map([["contact:ferryman", dossier!]]),
    });
    const ferryHandle = stableActorHandle("person_1");
    const keeperHandle = stableActorHandle("person_2");
    const factId = bundle.context.npcFacts.find((fact) => fact.subjectHandle === ferryHandle)?.factId!;
    const replica = "Смотритель речных ворот, расскажи про журнал проходов у переправы и кто ещё дежурит с тобой?";
    const plan = {
      subjects: [{ id: "s", surface: "Смотритель речных ворот", kind: "entity" as const, observerRef: keeperHandle }],
      parts: [
        { id: "p1", subjectRefs: ["s"], aspect: "identity_role" as const, time: "current" as const, purpose: "describe" as const },
        { id: "p2", subjectRefs: ["s"], aspect: "current_activity" as const, time: "current" as const, purpose: "describe" as const },
      ],
      fragments: [
        { partId: "p1", text: "расскажи про журнал проходов у переправы" },
        { partId: "p2", text: "кто ещё дежурит с тобой" },
      ],
    };
    // The player named the Смотритель; a decision that answers through the
    // Перевозчик (who owns the журнал fact) is a speaker substitution.
    const substituted = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      questionPlan: plan,
      response: { segments: [
        { kind: "npc_fact", factId, partId: "p1" },
        { kind: "social", act: "no_knowledge", partId: "p2" },
      ] },
    }, bundle, replica, snapshot);
    expect(substituted).toBeNull();
    // The named NPC answers itself — honestly, without the other's fact.
    const honest = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: keeperHandle },
      kind: "conversation",
      questionPlan: plan,
      response: { segments: [
        { kind: "social", act: "no_knowledge", partId: "p1" },
        { kind: "social", act: "no_knowledge", partId: "p2" },
      ] },
    }, bundle, replica, snapshot);
    expect(honest).toMatchObject({
      status: "conversation",
      text: "Смотритель речных ворот: «Об этом я не могу сказать ничего определённого. Об этом я не могу сказать ничего определённого.»",
      speaker: { observerRef: "person_2", label: "Смотритель речных ворот", internalId: "contact:gatekeeper" },
    });
    // A pronoun-only address never grants the model the speaker choice.
    expect(applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      questionPlan: {
        ...plan,
        fragments: [
          { partId: "p1", text: "как у него дела" },
          { partId: "p2", text: "что он ел" },
        ],
      },
      response: { segments: [
        { kind: "social", act: "no_knowledge", partId: "p1" },
        { kind: "social", act: "no_knowledge", partId: "p2" },
      ] },
    }, bundle, "Спрашиваю, как у него дела и что он ел?", snapshot)).toBeNull();
  });

  it("rejects a plan whose named subject handle is not a visible person", () => {
    const dossier = parseNpcDossier({
      npcId: "contact:ferryman",
      dossierVersion: 1,
      voice: { styleTags: [], toneDescription: null },
      facts: [
        { factId: "contact:ferryman:public", kind: "world_truth", content: { type: "text", text: "Ведёт журнал проходов у переправы." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
      ],
    });
    const bundle = buildGmContext({
      scene: sceneContext,
      conversation: snapshot.conversation,
      sceneReferences: references,
      npcDossiers: new Map([["contact:ferryman", dossier!]]),
    });
    const ferryHandle = stableActorHandle("person_1");
    const factId = bundle.context.npcFacts.find((fact) => fact.subjectHandle === ferryHandle)?.factId!;
    const replica = "Перевозчик у переправы, расскажи про журнал проходов у переправы и кто ещё дежурит с тобой?";
    const plan = {
      subjects: [{ id: "s", surface: ferrymanLabel, kind: "entity" as const }],
      parts: [
        { id: "p1", subjectRefs: ["s"], aspect: "identity_role" as const, time: "current" as const, purpose: "describe" as const },
        { id: "p2", subjectRefs: ["s"], aspect: "current_activity" as const, time: "current" as const, purpose: "describe" as const },
      ],
      fragments: [
        { partId: "p1", text: "расскажи про журнал проходов у переправы" },
        { partId: "p2", text: "кто ещё дежурит с тобой" },
      ],
    };
    const decisionWithSubject = (observerRef: string) => ({
      schemaVersion: 2 as const,
      addressee: { kind: "npc" as const, handle: ferryHandle },
      kind: "conversation" as const,
      questionPlan: { ...plan, subjects: [{ ...plan.subjects[0]!, observerRef }] },
      response: { segments: [
        { kind: "npc_fact" as const, factId, partId: "p1" },
        { kind: "social" as const, act: "no_knowledge" as const, partId: "p2" },
      ] },
    });
    // A visible third-party subject is legal (the question may be about
    // someone else); a fabricated handle is not.
    expect(applyGmDirectorDecision(
      decisionWithSubject(stableActorHandle("person_2")), bundle, replica, snapshot,
    )).toMatchObject({ status: "conversation" });
    expect(applyGmDirectorDecision(
      decisionWithSubject("e000000000000"), bundle, replica, snapshot,
    )).toBeNull();
  });

  it("degrades an aspect-invalid part binding to an honest gap while keeping the answered part", () => {
    const dossier = parseNpcDossier({
      npcId: "contact:ferryman",
      dossierVersion: 1,
      voice: { styleTags: [], toneDescription: null },
      facts: [
        { factId: "contact:ferryman:public", kind: "world_truth", content: { type: "text", text: "Ведёт журнал проходов у переправы." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
      ],
    });
    const bundle = buildGmContext({
      scene: sceneContext,
      conversation: snapshot.conversation,
      sceneReferences: references,
      npcDossiers: new Map([["contact:ferryman", dossier!]]),
    });
    const ferryHandle = stableActorHandle("person_1");
    const factId = bundle.context.npcFacts.find((fact) => fact.subjectHandle === ferryHandle)?.factId!;
    const replica = "Перевозчик у переправы, расскажи про журнал проходов у переправы и почему у переправы нужен журнал?";
    const outcome = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: ferryHandle },
      kind: "conversation",
      questionPlan: {
        subjects: [{ id: "you", surface: ferrymanLabel, kind: "entity", observerRef: ferryHandle }],
        parts: [
          { id: "journal", subjectRefs: ["you"], aspect: "identity_role", time: "current", purpose: "describe" },
          { id: "motive", subjectRefs: ["you"], aspect: "known_event", time: "past", purpose: "explain" },
        ],
        fragments: [
          { partId: "journal", text: "расскажи про журнал проходов у переправы" },
          { partId: "motive", text: "почему у переправы нужен журнал" },
        ],
      },
      response: {
        segments: [
          { kind: "npc_fact", factId, partId: "journal" },
          { kind: "npc_fact", factId, partId: "motive" },
        ],
      },
    }, bundle, replica, snapshot);
    expect(outcome).toMatchObject({
      status: "conversation",
      text: "Перевозчик у переправы: «Ведёт журнал проходов у переправы. Об этом я не могу сказать ничего определённого.»",
    });
  });

  it("does not let no_knowledge erase an action embedded in an addressed question", () => {
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const outcome = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: stableActorHandle("person_1") },
      kind: "conversation",
      response: { segments: [{ kind: "social", act: "no_knowledge" }] },
    }, bundle, "Перевозчик у переправы, отдай ключ и скажи, кто рядом?", snapshot);
    expect(outcome).toBeNull();
  });

  it("rejects an opaque handle embedded in a selected knowledge fact", () => {
    const bundle = buildGmContext({
      scene: sceneContext, conversation: snapshot.conversation, knowledgeTexts: ["e0123456789ab"],
    });
    expect(applyGmDirectorDecision({
      schemaVersion: 2, addressee: { kind: "gm" }, kind: "conversation",
      response: { segments: [{ kind: "fact", factId: "k1" }] },
    }, bundle, "Расскажи мне известное.", snapshot)).toBeNull();
  });

  it("maps a gm conversation repeat request to repeat_last_answer meta plan", () => {
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const outcome = applyGmDirectorDecision(
      { schemaVersion: 1, addressee: { kind: "gm" }, kind: "conversation" },
      bundle,
      "Повтори, что ты только что сказал.",
      snapshot,
    );
    expect(outcome).toMatchObject({
      status: "plan",
      plan: {
        kind: "meta",
        execution: null,
        metaInquiry: { type: "MetaRequest", operation: "repeat_last_answer" },
      },
    });
  });

  it("does not bridge an npc conversation into executable speech", () => {
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const ferryHandle = stableActorHandle("person_1");
    const outcome = applyGmDirectorDecision(
      { schemaVersion: 1, addressee: { kind: "npc", handle: ferryHandle }, kind: "conversation" },
      bundle,
      "Здравствуй, перевезёшь на тот берег?",
      snapshot,
    );
    expect(outcome).toBeNull();
  });

  it("answers a greeting that opens a multi-part question to the named NPC", () => {
    // Natural speech: «Привет, смотритель! расскажи про журнал и кто ещё
    // дежурит?» — the greeting is NOT the address; the vocative after it
    // binds, the «!» separates it from the question, and the model may
    // render the greeting as a social preamble before the per-part answer.
    const dossier = parseNpcDossier({
      npcId: "contact:gatekeeper",
      dossierVersion: 1,
      voice: { styleTags: [], toneDescription: null },
      facts: [
        { factId: "contact:gatekeeper:public", kind: "world_truth", content: { type: "text", text: "Ведёт журнал проходов у ворот." }, disclosure: { minimumFamiliarityTier: "stranger", requiredConditions: [] } },
      ],
    });
    const sceneReferencesKeeper = new Map<string, { kind: "person"; internalId: string; label: string }>([
      ["person_2", { kind: "person", internalId: "contact:gatekeeper", label: "Смотритель речных ворот" }],
    ]);
    const bundle = buildGmContext({
      scene: sceneContext,
      conversation: snapshot.conversation,
      sceneReferences: sceneReferencesKeeper,
      npcDossiers: new Map([["contact:gatekeeper", dossier!]]),
    });
    const keeperHandle = stableActorHandle("person_2");
    const factId = bundle.context.npcFacts.find((fact) => fact.subjectHandle === keeperHandle)?.factId!;
    const replica = "Привет, смотритель! расскажи про журнал проходов у ворот и кто ещё дежурит с тобой?";
    const outcome = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: keeperHandle },
      kind: "conversation",
      questionPlan: {
        subjects: [{ id: "s", surface: "смотритель", kind: "entity", observerRef: keeperHandle }],
        parts: [
          { id: "p1", subjectRefs: ["s"], aspect: "identity_role", time: "current", purpose: "describe" },
          { id: "p2", subjectRefs: ["s"], aspect: "current_activity", time: "current", purpose: "describe" },
        ],
        fragments: [
          { partId: "p1", text: "расскажи про журнал проходов у ворот" },
          { partId: "p2", text: "кто ещё дежурит с тобой" },
        ],
      },
      response: { segments: [
        { kind: "social", act: "greeting" },
        { kind: "npc_fact", factId, partId: "p1" },
        { kind: "social", act: "no_knowledge", partId: "p2" },
      ] },
    }, bundle, replica, snapshot);
    expect(outcome).toMatchObject({
      status: "conversation",
      text: "Смотритель речных ворот: «Здравствуй. Ведёт журнал проходов у ворот. Об этом я не могу сказать ничего определённого.»",
      speaker: { observerRef: "person_2", label: "Смотритель речных ворот", internalId: "contact:gatekeeper" },
    });
    // The single-question bridge accepts the same greeting+vocative shape.
    const single = applyGmDirectorDecision({
      schemaVersion: 2,
      addressee: { kind: "npc", handle: keeperHandle },
      kind: "conversation",
      response: { segments: [{ kind: "npc_fact", factId }] },
    }, bundle, "Привет, смотритель, расскажи про журнал проходов у ворот?", snapshot);
    expect(single).toMatchObject({ status: "conversation" });
    if (single?.status === "conversation") {
      expect(single.text).toContain("Ведёт журнал проходов у ворот.");
    }
  });

  it("renders an indirect greeting intent as the addressed NPC's social reply", () => {    // Acceptance class «хочу поздороваться с X»: an indirect greeting is not
    // an executable action; the NPC answers with the closed social phrase.
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const ferryHandle = stableActorHandle("person_1");
    const outcome = applyGmDirectorDecision(
      {
        schemaVersion: 2,
        addressee: { kind: "npc", handle: ferryHandle },
        kind: "conversation",
        response: { segments: [{ kind: "social", act: "greeting" }] },
      },
      bundle,
      "Хочу поздороваться с перевозчиком у переправы.",
      snapshot,
    );
    expect(outcome).toMatchObject({
      status: "conversation",
      text: "Перевозчик у переправы: «Здравствуй.»",
      speaker: { observerRef: "person_1", label: "Перевозчик у переправы", internalId: "contact:ferryman" },
    });
  });

  it("bridges a registered focused question only to its matching scene handle", () => {
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const ferryHandle = stableActorHandle("person_1");
    const outcome = applyGmDirectorDecision(
      { schemaVersion: 1, addressee: { kind: "gm" }, kind: "world_question", subjectHandle: ferryHandle },
      bundle,
      "Как выглядит Перевозчик у переправы?",
      snapshot,
    );
    expect(outcome).toMatchObject({
      status: "inquiry",
      inquiry: {
        queryId: "visible_scene",
        focus: { observerRef: "person_1", surface: ferrymanLabel },
      },
    });
  });

  it("does not let a model add a subject to an unfocused generic question", () => {
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const outcome = applyGmDirectorDecision(
      { schemaVersion: 1, addressee: { kind: "gm" }, kind: "world_question", subjectHandle: stableActorHandle("person_1") },
      bundle,
      "Кто рядом?",
      snapshot,
    );
    expect(outcome).toBeNull();
  });

  it("does not let a model override an explicit question subject with another scene handle", () => {
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const outcome = applyGmDirectorDecision(
      { schemaVersion: 1, addressee: { kind: "gm" }, kind: "world_question", subjectHandle: stableActorHandle("person_2") },
      bundle,
      "Как выглядит Архивист Речного Стража?",
      snapshot,
    );
    expect(outcome).toBeNull();
  });

  it("maps a clarification with candidateHandles to selectable candidate options with referentRefs", () => {
    const bundle = buildGmContext({ scene: sceneContext, conversation: snapshot.conversation });
    const h1 = stableActorHandle("person_1");
    const h2 = stableActorHandle("person_2");
    const outcome = applyGmDirectorDecision(
      {
        schemaVersion: 1,
        addressee: { kind: "gm" },
        kind: "clarification",
        clarification: { question: "О ком именно речь?", candidateHandles: [h1, h2] },
      },
      bundle,
      "Кто ведёт журнал?",
      snapshot,
    );
    expect(outcome).toMatchObject({
      status: "clarification",
      question: "О ком именно речь?",
    });
    if (outcome?.status === "clarification") {
      expect(outcome.options[0]).toEqual({
        optionId: "candidate-1",
        label: ferrymanLabel,
        referentRefs: ["person_1"],
      });
      expect(outcome.options[1]).toEqual({
        optionId: "candidate-2",
        label: "Смотритель речных ворот",
        referentRefs: ["person_2"],
      });
    }
    expect(typeof gmDirectorLiveEnabled()).toBe("boolean");
  });
});
