/**
 * Read-only page evaluator for the fixed Skald browser QA job. Run this
 * function in the page at each measured position (do not scroll from it).
 * It is self-contained so it can be passed to a browser evaluate call.
 */
export function captureDialogueQa({ input = "", replyTurnKey = null } = {}) {
  const doc = document;
  const win = doc.defaultView;
  const view = win.visualViewport;
  const bounds = (x, y, width, height) => ({ x, y, width, height });
  const viewport = bounds(view?.offsetLeft ?? 0, view?.offsetTop ?? 0,
    view?.width ?? doc.documentElement.clientWidth, view?.height ?? doc.documentElement.clientHeight);
  const fromDom = (box) => bounds(box.left, box.top, box.width, box.height);
  const intersect = (a, b, x = true, y = true) => {
    const left = x ? Math.max(a.x, b.x) : a.x;
    const top = y ? Math.max(a.y, b.y) : a.y;
    const right = x ? Math.min(a.x + a.width, b.x + b.width) : a.x + a.width;
    const bottom = y ? Math.min(a.y + a.height, b.y + b.height) : a.y + a.height;
    return bounds(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
  };
  const area = ({ width, height }) => width * height;
  const clips = (axis) => ["hidden", "clip", "auto", "scroll", "overlay"].includes(axis);
  function measure(node, textBox = null) {
    if (!node) return null;
    const rect = fromDom(textBox ?? node.getBoundingClientRect());
    let visibleRect = intersect(rect, viewport);
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
      const style = win.getComputedStyle(ancestor);
      if (style.display === "none" || ["hidden", "collapse"].includes(style.visibility) || Number(style.opacity) === 0) {
        visibleRect = bounds(visibleRect.x, visibleRect.y, 0, 0);
        break;
      }
      if ((ancestor !== node || textBox) && (clips(style.overflowX) || clips(style.overflowY))) {
        const raw = ancestor.getBoundingClientRect();
        const client = bounds(raw.left + ancestor.clientLeft, raw.top + ancestor.clientTop,
          ancestor.clientWidth, ancestor.clientHeight);
        visibleRect = intersect(visibleRect, client, clips(style.overflowX), clips(style.overflowY));
      }
    }
    const visible = area(visibleRect) > 0;
    const fullyVisible = visible && rect.width - visibleRect.width <= 0.5 && rect.height - visibleRect.height <= 0.5;
    const hit = visible && doc.elementFromPoint(visibleRect.x + visibleRect.width / 2, visibleRect.y + visibleRect.height / 2);
    return { rect, visibleRect, visible, fullyVisible, hit: Boolean(hit && node.contains(hit)) };
  }
  const normalize = (text) => String(text ?? "").trim().replace(/\s+/gu, " ");
  const find = (selector) => doc.querySelector(selector);
  const feed = find("#chat-feed");
  const players = [...(feed?.querySelectorAll('article.chat-intent[data-replica="player"] .chat-intent-text') ?? [])];
  const currentPlayer = players.at(-1);
  const masters = [...(feed?.querySelectorAll('article.chat-turn[data-replica="master"]') ?? [])];
  const keyOf = (node) => node?.getAttribute("data-turn-key") ?? null;
  const reply = replyTurnKey === null ? masters.at(-1) : masters.find((node) => keyOf(node) === replyTurnKey);
  const heading = reply?.querySelector(".chat-turn-header");
  const lastParagraph = [...(reply?.querySelectorAll(".chat-world-primary") ?? [])].at(-1);
  let finalLine = null;
  if (lastParagraph && normalize(lastParagraph.textContent)) {
    const range = doc.createRange();
    range.selectNodeContents(lastParagraph);
    finalLine = [...range.getClientRects()].filter((box) => box.width > 0 && box.height > 0).at(-1) ?? null;
  }
  const status = find("#status-text");
  const control = find("#controls-section");
  const commandInput = find("#command-input");
  const send = find("#send-btn");
  const composer = measure(control);
  const card = measure(reply);
  const overlap = card && composer && area(intersect(card.visibleRect, composer.visibleRect));
  return {
    viewport,
    documentScroll: { x: win.scrollX, y: win.scrollY },
    feed: feed ? { scrollTop: feed.scrollTop, clientHeight: feed.clientHeight, scrollHeight: feed.scrollHeight, ...measure(feed) } : null,
    pending: {
      // Use a unique scratch input. An older matching input cannot stand in
      // for the most recent player replica.
      playerReplicaVisible: Boolean(normalize(input) && currentPlayer
        && normalize(currentPlayer.textContent) === normalize(input) && measure(currentPlayer)?.visible),
      waitingStatusVisible: Boolean(/^мастер отвечает(?:…|\.{3})$/iu.test(normalize(status?.textContent)) && measure(status)?.visible),
      composerLocked: Boolean(control?.getAttribute("aria-busy") === "true" && commandInput?.disabled && send?.disabled),
      masterCount: masters.length,
      masterTurnKeys: masters.map(keyOf),
    },
    composer: {
      input: commandInput ? { ...measure(commandInput), enabled: !commandInput.disabled } : null,
      send: send ? { ...measure(send), enabled: !send.disabled } : null,
    },
    reply: card ? {
      turnKey: keyOf(reply),
      card,
      heading: measure(heading),
      finalLine: finalLine ? measure(lastParagraph, finalLine) : null,
      // Compare pixels that can be painted, not raw off-scrollbox bounds.
      composerOverlapCssPx2: composer ? overlap : null,
    } : null,
  };
}

/** Score three measured snapshots; scroll is performed by the QA operator. */
export function assessDialogueReadability({ initial, head, tail }) {
  const samples = [initial, head, tail];
  const sameReply = Boolean(head?.reply?.turnKey && head.reply.turnKey === tail?.reply?.turnKey
    && samples.every((s) => s?.reply?.turnKey === head.reply.turnKey));
  const fixedContext = samples.every((s) => s?.feed && s.viewport.width === initial.viewport.width
    && s.viewport.height === initial.viewport.height && Math.abs(s.documentScroll.y - initial.documentScroll.y) <= 0.5
    && Math.abs(s.documentScroll.x - initial.documentScroll.x) <= 0.5);
  const composerInViewport = [initial?.composer?.input, initial?.composer?.send].every((el) => el?.enabled && el.fullyVisible && el.hit);
  const noUnintendedOverlap = samples.every((s) => s?.reply?.composerOverlapCssPx2 === 0);
  const tall = sameReply && fixedContext && head.reply.card.rect.height > head.feed.clientHeight + 0.5;
  const scrollWitness = !tall || tail.feed.scrollTop - head.feed.scrollTop > 0.5;
  const finalReplyReachable = sameReply && fixedContext && scrollWitness
    && Boolean(head.reply.heading?.fullyVisible && head.reply.heading.hit && tail.reply.finalLine?.fullyVisible && tail.reply.finalLine.hit);
  return { composerInViewport, noUnintendedOverlap, finalReplyReachable };
}
