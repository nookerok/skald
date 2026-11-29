import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error The same self-contained JS function runs in the browser evaluator.
import { assessDialogueReadability, captureDialogueQa } from "../../../scripts/browser/dialogue-evidence.mjs";

type Box = { left: number; top: number; width: number; height: number };
const box = (left: number, top: number, width: number, height: number): Box => ({ left, top, width, height });
const containsPoint = (r: Box, x: number, y: number) => x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height;

class Node {
  parentElement: Node | null = null;
  textContent = "";
  disabled = false;
  clientLeft = 0;
  clientTop = 0;
  clientWidth = 0;
  clientHeight = 0;
  scrollTop = 0;
  scrollHeight = 0;
  overflow = "visible";
  attrs = new Map<string, string>();
  selectors = new Map<string, Node[]>();
  constructor(readonly getBoundingClientRect: () => Box) {}
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  querySelectorAll(selector: string) { return this.selectors.get(selector) ?? []; }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  contains(node: Node): boolean { return node === this || Boolean(node.parentElement && this.contains(node.parentElement)); }
}

// Raw report geometry (66c69ac7). The child card is taller than the feed
// and its raw rect initially intersects the dock, which is actually below
// the clipping scrollbox.
function fixture() {
  const feed = new Node(() => box(10.67, 324.69, 368.67, 138.68));
  feed.clientWidth = 369;
  feed.clientHeight = 139;
  feed.scrollTop = 1318;
  feed.scrollHeight = 1901;
  feed.overflow = "auto";
  const card = new Node(() => box(22.67, 513.89 - (feed.scrollTop - 1318), 314.58, 371.53));
  card.parentElement = feed;
  card.attrs.set("data-turn-key", "stable-test-turn");
  const heading = new Node(() => box(37, card.getBoundingClientRect().top + 14, 100, 21));
  heading.parentElement = card;
  const prose = new Node(() => box(37, card.getBoundingClientRect().top + 42, 285, 314));
  prose.textContent = "Это последнее предложение длинной карточки.";
  prose.parentElement = card;
  card.selectors.set(".chat-turn-header", [heading]);
  card.selectors.set(".chat-world-primary", [prose]);
  const player = new Node(() => box(30, 337, 280, 28));
  player.textContent = "А что вы пили?";
  player.parentElement = feed;
  const status = new Node(() => box(35, 40, 230, 20));
  status.textContent = "Мастер отвечает…";
  const composer = new Node(() => box(10, 476.03, 370, 339.09));
  composer.attrs.set("aria-busy", "true");
  const input = new Node(() => box(24.67, 522.9, 340.67, 82));
  input.parentElement = composer;
  const send = new Node(() => box(24.67, 611.9, 340.67, 44));
  send.parentElement = composer;
  const nodes = new Map([
    ["#chat-feed", feed], ["#status-text", status], ["#controls-section", composer],
    ["#command-input", input], ["#send-btn", send],
  ]);
  const playerSelector = 'article.chat-intent[data-replica="player"] .chat-intent-text';
  feed.selectors.set(playerSelector, [player]);
  feed.selectors.set('article.chat-turn[data-replica="master"]', [card]);
  const win = { scrollX: 0, scrollY: 0, getComputedStyle: (node: Node) => ({
    display: "block", visibility: "visible", opacity: "1", overflowX: node.overflow, overflowY: node.overflow,
  }) };
  vi.stubGlobal("document", {
    defaultView: win,
    documentElement: { clientWidth: 390, clientHeight: 844 },
    querySelector: (selector: string) => nodes.get(selector) ?? null,
    createRange: () => ({ selectNodeContents: vi.fn(), getClientRects: () => [box(37, prose.getBoundingClientRect().top + 287, 181, 23)] }),
    elementFromPoint: (x: number, y: number) => [send, input, status, ...(containsPoint(feed.getBoundingClientRect(), x, y) ? [heading, prose, card, player] : [])]
      .find((node) => containsPoint(node.getBoundingClientRect(), x, y)) ?? null,
  });
  return { feed, input, send, player, playerSelector, win };
}

afterEach(() => vi.unstubAllGlobals());

describe("fixed-runner dialogue measurement", () => {
  it("uses the latest player replica rather than a ready master card", () => {
    const { feed, input, send, player, playerSelector } = fixture();
    input.disabled = send.disabled = true;
    const sample = captureDialogueQa({ input: "А что вы пили?" });
    expect(sample.pending).toMatchObject({ playerReplicaVisible: true, waitingStatusVisible: true, composerLocked: true, masterCount: 1 });
    const later = new Node(player.getBoundingClientRect);
    later.textContent = "Что я вижу?";
    feed.selectors.set(playerSelector, [player, later]);
    expect(captureDialogueQa({ input: "А что вы пили?" }).pending.playerReplicaVisible).toBe(false);
  });

  it("clips the recorded false overlap and requires two measured scroll positions for a tall reply", () => {
    const { feed, win } = fixture();
    const initial = captureDialogueQa();
    expect(initial.reply.card.rect.y).toBe(513.89);
    expect(initial.reply.card.visible).toBe(false);
    expect(initial.reply.composerOverlapCssPx2).toBe(0);
    expect(assessDialogueReadability({ initial, head: initial, tail: initial })).toEqual({
      composerInViewport: true, noUnintendedOverlap: true, finalReplyReachable: false,
    });
    feed.scrollTop = 1500;
    const head = captureDialogueQa({ replyTurnKey: initial.reply.turnKey });
    feed.scrollTop = feed.scrollHeight - feed.clientHeight;
    const tail = captureDialogueQa({ replyTurnKey: initial.reply.turnKey });
    expect(head.reply.heading.fullyVisible).toBe(true);
    expect(head.reply.finalLine.fullyVisible).toBe(false);
    expect(tail.reply.heading.fullyVisible).toBe(false);
    expect(tail.reply.finalLine.fullyVisible).toBe(true);
    expect(assessDialogueReadability({ initial, head, tail })).toEqual({
      composerInViewport: true, noUnintendedOverlap: true, finalReplyReachable: true,
    });
    win.scrollY = 40;
    expect(assessDialogueReadability({ initial, head, tail: captureDialogueQa() }).finalReplyReachable).toBe(false);
  });
});
