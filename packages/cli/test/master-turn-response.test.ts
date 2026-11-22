import { describe, expect, it } from "vitest";
import { composeMasterTurnResponse } from "../src/conversation/master-turn-response.js";
import type { MasterTurnResponseInput } from "../src/conversation/master-turn-response.js";

function input(overrides: Partial<MasterTurnResponseInput> = {}): MasterTurnResponseInput {
  return {
    kind: "action",
    actionPresentation: null,
    inquiryAnswers: [],
    speechReaction: null,
    metaAnswer: null,
    deferredClauses: [],
    clarification: null,
    ...overrides,
  };
}

describe("master turn response composer", () => {
  it("composes each turn kind", () => {
    expect(composeMasterTurnResponse(input({
      actionPresentation: { text: "Ты подходишь к ограде.", rejected: false },
    }))).toMatchObject({ kind: "action_outcome", text: "Ты подходишь к ограде.", sanitized: false });

    expect(composeMasterTurnResponse(input({
      kind: "inquiry",
      inquiryAnswers: [{ text: "Виден пустой двор." }],
    }))).toMatchObject({ kind: "inquiry_answer", text: "Виден пустой двор." });

    expect(composeMasterTurnResponse(input({
      kind: "speech",
      speechReaction: { text: "Перевозчик кивает." },
    }))).toMatchObject({ kind: "speech_reaction", text: "Перевозчик кивает." });

    expect(composeMasterTurnResponse(input({
      kind: "meta",
      metaAnswer: { text: "Доступно: осмотреться, подойти, спросить." },
    }))).toMatchObject({ kind: "meta_answer" });

    const clarification = composeMasterTurnResponse(input({
      clarification: { question: "Что именно сделать?", options: [{ optionId: "rephrase", label: "Уточнить" }] },
    }));
    expect(clarification).toMatchObject({ kind: "clarification", text: "Что именно сделать?" });
    expect(clarification.options).toEqual([{ optionId: "rephrase", label: "Уточнить" }]);
  });

  it("orders mixed answers as outcome, knowledge, undone part", () => {
    const response = composeMasterTurnResponse(input({
      kind: "mixed",
      actionPresentation: { text: "Ты подходишь к ограде.", rejected: false },
      inquiryAnswers: [{ text: "За жердями виден пустой двор." }],
      deferredClauses: [{ text: "осмотреть двор", reason: "secondary_action" }],
    }));

    expect(response.kind).toBe("mixed_outcome");
    expect(response.text).toBe(
      "Ты подходишь к ограде. За жердями виден пустой двор. Пока осталось невыполненным: осмотреть двор.",
    );
    expect(response.options).toEqual([]);
  });

  it("joins every understood question into one mixed answer (plan_9 §1)", () => {
    const response = composeMasterTurnResponse(input({
      kind: "mixed",
      actionPresentation: { text: "Ты осматриваешь переправу.", rejected: false },
      inquiryAnswers: [
        { text: "Из твоих наблюдений доступны такие направления: «Речной Страж»." },
        { text: "Что подсказывает округа: переправа трудна." },
      ],
      deferredClauses: [],
    }));

    expect(response.kind).toBe("mixed_outcome");
    expect(response.text).toBe(
      "Ты осматриваешь переправу. Из твоих наблюдений доступны такие направления: «Речной Страж». Что подсказывает округа: переправа трудна.",
    );
  });

  it("never repeats an identical sentence in one mixed answer", () => {
    const response = composeMasterTurnResponse(input({
      kind: "mixed",
      actionPresentation: { text: "Посад за стенами при изгибе реки.", rejected: false },
      inquiryAnswers: [
        { text: "Посад за стенами при изгибе реки. Вода поднялась. Посад за стенами при изгибе реки." },
      ],
      deferredClauses: [],
    }));

    expect(response.text).toBe("Посад за стенами при изгибе реки. Вода поднялась.");
  });

  it("keeps rejected actions inside mixed answers", () => {
    const response = composeMasterTurnResponse(input({
      kind: "mixed",
      actionPresentation: { text: "Подойти не вышло.", rejected: true },
      inquiryAnswers: [{ text: "Со своего места видно немногое." }],
      deferredClauses: [],
    }));

    expect(response.kind).toBe("mixed_outcome");
    expect(response.text).toBe("Подойти не вышло. Со своего места видно немногое.");
  });

  it("publishes the engine rejection as a rejection, not a successful action or a clarification", () => {
    const response = composeMasterTurnResponse(input({
      actionPresentation: { text: "Ларец заперт.", rejected: true },
      continuationHint: "Подойди к object_hidden.",
    }));
    expect(response).toMatchObject({ kind: "action_rejection", text: "Ларец заперт.", sanitized: true });
  });

  it("keeps the result and the independent answer when another part is rejected by the publication guard", () => {
    const response = composeMasterTurnResponse(input({
      kind: "mixed",
      actionPresentation: { text: "Ты открываешь ларец.", rejected: false },
      inquiryAnswers: [{ text: "Внутри видна медная печать." }, { text: "Запись о location_hidden." }],
      deferredClauses: [{ text: "поднять object_hidden", reason: "secondary_action" }],
    }));
    expect(response).toMatchObject({ kind: "mixed_outcome", sanitized: true });
    expect(response.text).toBe("Ты открываешь ларец. Внутри видна медная печать. Об этой части нет доступных сведений. Часть реплики осталась невыполненной.");
  });

  it("keeps valid question answers and leaves an explicit gap for an unsafe part", () => {
    const response = composeMasterTurnResponse(input({
      kind: "inquiry",
      inquiryAnswers: [{ text: "На полке видна чаша." }, { text: "Спроси у person_hidden." }],
    }));
    expect(response).toMatchObject({
      kind: "inquiry_answer", text: "На полке видна чаша. Об этой части нет доступных сведений.", sanitized: true,
    });
  });

  it("omits the undone note without deferred clauses", () => {
    const response = composeMasterTurnResponse(input({
      kind: "mixed",
      actionPresentation: { text: "Ты подходишь к ограде.", rejected: false },
      inquiryAnswers: [{ text: "Виден двор." }],
      deferredClauses: [],
    }));

    expect(response.text).toBe("Ты подходишь к ограде. Виден двор.");
  });

  it("scrubs every forbidden marker into a safe fallback", () => {
    const markers = [
      "operation unknown",
      "model confidence 0.5",
      "see observerRef person_1",
      "bad schema here",
      "with additionalClauses",
      "одна цель и одно действие",
      "validateActionProposal failed",
      "entityId hidden_tower",
    ];
    for (const marker of markers) {
      const response = composeMasterTurnResponse(input({
        actionPresentation: { text: `Ты действуешь, ${marker}.`, rejected: false },
      }));
      expect(response.sanitized).toBe(true);
      expect(response.text).not.toContain(marker);
    }
  });

  it("keeps honest Russian prose untouched", () => {
    const response = composeMasterTurnResponse(input({
      kind: "mixed",
      actionPresentation: { text: "Ты подходишь к ограде.", rejected: false },
      inquiryAnswers: [{ text: "Схема двора проста: забор, сарай, плеск воды." }],
      deferredClauses: [],
    }));

    expect(response.sanitized).toBe(false);
    expect(response.text).toContain("Схема двора");
  });

  it("falls back to clarification instead of empty answers", () => {
    for (const partial of [
      input({ kind: "action" }),
      input({ kind: "inquiry" }),
      input({ kind: "speech" }),
      input({ kind: "meta" }),
      input({ kind: "mixed" }),
    ]) {
      const response = composeMasterTurnResponse(partial);
      expect(response.kind).toBe("clarification");
      expect(response.text.length).toBeGreaterThan(0);
    }
  });

  it("freezes the composed response", () => {
    const response = composeMasterTurnResponse(input({
      actionPresentation: { text: "Ты действуешь.", rejected: false },
    }));

    expect(Object.isFrozen(response)).toBe(true);
    expect(Object.isFrozen(response.options)).toBe(true);
  });
});
