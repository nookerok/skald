# UX Acceptance

## Architecture

- No new source of truth is introduced.
- Production controls map to existing commands or read-only routes.
- LLM does not select facts, importance, actions or outcomes.
- Concept controls are visibly marked as non-functional.
- Developer data is absent from normal player presentation.

## Observation & Belief

- The normal Knowledge surface is driven only by BeliefModelDTO and current
  ObservationRecord data.
- Interpretation, confidence, freshness, evidence, hypotheses and
  contradictions are visible as separate concepts.
- No actual*, true* or real* field, raw Event payload or internal Event ID
  appears in normal player presentation.
- Empty, stale and unavailable belief states are distinct.
- Developer Diagnostics is separate and explicitly opened.

## Playability

- The player can read the consequence of the previous action.
- The Game Screen exposes a free-text composer as the primary action control.
- At 1280×720 and 390×844, both an empty transcript and a full transcript
  keep the input and Send visible and hit-testable without page scrolling.
  The transcript can scroll to the oldest and newest displayed exchange
  without moving the composer. Updating the journal while reading above the
  end preserves the reading position. At shorter heights reachability by
  document scrolling is required instead of forcing everything into view.
- No D-pad, direction buttons, action chips or permanent in-world command menu
  chooses an intention for the player.
- The composer action button only submits the text written by the player.
- Critical checks may explain stakes and results but do not replace the
  player's intention with a choice menu.
- Primary and notable presentation remain distinct.
- Journal and thread state survive reload.
- No mandatory scripted path is presented as an invariant of the world.

## Accessibility and performance

- Touch targets are at least 44x44px.
- Mobile body text is at least 16px.
- Keyboard focus, screen-reader announcements and `aria-busy` are defined.
- WCAG AA contrast is checked.
- `prefers-reduced-motion` disables non-essential animation.
- Returning players are not forced through a 3–5 second splash.
- Critical LAN UI becomes usable within an agreed performance budget.

## Validation

Before handoff run:

```bash
npm run validate
git diff --check
```

Browser-facing implementation changes additionally require browser smoke tests for
pending, retry, reload, journal filters and error recovery.

For dialogue layout changes, use the fixed browser runner and collect
`composer-in-viewport` separately from the generic horizontal viewport
check. Record measured `command-input` and `send-button` rectangles and hit
tests before any document scrolling. Measure the rendered Map, You and
Knowledge tabs on each viewport, including desktop: all three must meet
44×44 CSS px. CSS declarations and a passing horizontal check are not
substitutes for those measurements.
If the browser cannot resize the top-level viewport, a local read-only fixture
can show measured geometry from a real nested 390×844 browsing context.
Record the inner viewport and matching media query; this proves responsive
layout, not touch input or an on-screen keyboard on a mobile device.
Verify the delivery receipt and separately check the evidence against
`validateBrowserQaReport`. A receipt binds the report files to the job; it
does not establish that the required measurements were collected.

### Fixed runner: dialogue publication and mobile scroll

For a repeat use a new job ID/token; never change an old report or receipt.
For release acceptance the target is the device LAN URL and the verified
release SHA, not a local fixture. Keep a fixture's evidence separate.

- Use the read-only page function `captureDialogueQa` from
  `scripts/browser/dialogue-evidence.mjs` for the pending and ready snapshots.
  Match the current unique scratch-world input in
  `#chat-feed article.chat-intent[data-replica="player"] .chat-intent-text`,
  not in a master card. Compare the master turn keys before submit, while
  the composer is locked and waiting, and after ready. The pending
  snapshot must show the current player and waiting status together without a
  new master card. Reload-in-flight is a separate scenario: prove which
  request was accepted/dispatched before reloading instead of inferring it
  from a timed-out click or from a later journal row.
- Measure input and Send at the initial document position, including hit
  tests. When assessing the same latest master card, scroll only the
  transcript and collect two additional snapshots where its heading
  and its final rendered text line are reachable. Pass those snapshots
  to `assessDialogueReadability`. A reply taller than the feed requires
  distinct positions. It need not fit whole in the viewport; raw child
  bounds outside a clipping ancestor are not visible overlap with the
  composer. Record `composer-in-viewport` and the separate result for
  final-reply reachability in addition to the standard rendered-audit checks.
- If no screenshot is available, use the defined rendered audit and its
  pixel-appearance disclaimer. A missing console instrument remains
  `BLOCKED`, not zero errors. Before publishing draft JSON through the
  bridge, run `node --import tsx scripts/browser/validate-report.mjs <draft.json>`
  from the repository; if an HTTP status was not captured, omit it rather
  than inventing one. Semantic contract validation and artifact-hash
  verification are separate checks.
