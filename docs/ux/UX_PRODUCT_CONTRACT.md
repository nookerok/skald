# UX Product Contract

Status: Iteration 15 baseline (Open Intent and durable critical checks live).

## Product promise

Skald is a living world whose laws the player discovers through actions and
observable consequences. The interface is a window into the world, not an
administration panel or a second source of truth.

The normal player UI is determined by the Observation & Belief contract:
docs/OBSERVATION_BELIEF_MODEL.md. It renders observer-scoped beliefs and
observations, not authoritative World state or an unfiltered Event Log.

The visual/runtime contract is anchored by the repository-root `DESIGN.md` and
its canonical runtime token layer at `packages/cli/public/tokens.css`. The
technical first-15-minute browser checks and the separate human evidence gate
are recorded in `docs/acceptance/golden-world.json` and
`docs/acceptance/first-15-minute-playtest.md`; automated checks must not be
reported as playtest evidence.

## Current player loop

```text
observe -> describe an intention in your own words -> submit text
-> receive an interpreted proposal or clarification
-> deterministic Rules resolve the authoritative world result
-> read presentation -> notice a new question or thread
-> describe the next intention
```

## Current production scope

Production UI exposes: Main Menu, Continue, multi-world persistence,
free-text intentions, deterministic clarification and rejection, movement,
wait, social and object interactions supported by current Rules, durable
critical checks, turn presentation, journal/thread filters, discovery cards,
onboarding guidance, state reload, diagnostics, responsive layout,
accessibility, reconnect and error recovery.

Character selection and world creation are implemented in UX-4.1
(New Game Flow). Deletion, renaming, archiving and export are deferred.

## Normative Observation & Belief UI contract

The Knowledge surface consumes only BeliefModelDTO and current
ObservationRecord data. It must show interpretation, confidence, freshness,
evidence, hypotheses and contradictions without silently collapsing uncertainty.
The browser does not classify facts, infer outcomes or choose actions. Raw
events and IDs belong only to explicitly opened Developer Diagnostics.

## Interaction contract

The text composer is the primary game control. The player chooses an action by
describing it in their own words. The interface must not replace that choice
with a D-pad, direction buttons, suggested-action chips or a permanent command
menu.

The only game-action button in the composer sends the current text. Buttons for
navigation, journal filters, diagnostics, accessibility, save management and
other interface operations are allowed because they do not express an
in-world intention.

The interface may help the player understand the world, the limits of a parsed
request or a clarification question. It must not silently rewrite the player's
meaning or select an action on their behalf.

One submitted turn has one master card. An accepted turn awaiting its server
narration keeps the player input and the composer's pending status visible,
but publishes no provisional answer. When settled, the card shows the final
reply or the durable deterministic fallback in the same typography. A
read-only reply with no narration is displayed immediately. Journey/status
readouts and connection messages are not part of the master's speech.

An in-flight command survives reload in the same tab and save until a matching
journal receipt is known. Reload only reads; it never resubmits the command.
After the bounded wait the player sees the unknown outcome and can explicitly
retry with the original key. A long answer opens at its beginning in the
transcript; the player can scroll to its end or use «К ответу» to return to it.

In a critical moment the system may display:

- the action and target inferred from the submitted text;
- the stakes of success and failure;
- difficulty and world-derived modifiers;
- the recorded dice roll and authoritative outcome.

This presentation explains how the world resolved the player's intention. It
does not introduce a replacement list of actions. If a materially different
choice is required, the player describes a new intention in words.

## Authority boundary

The deterministic backend Playability Selector chooses which existing facts are
player-facing and their importance. Narrative/LLM may rephrase selected facts;
it may not select facts, importance, actions or outcomes. The browser renders
server DTOs and sends external commands; it never becomes a world authority.

The intent interpreter proposes structure but does not decide outcomes or
mutate the world. Critical-check stakes, modifiers, rolls and results are
produced by the authoritative backend and recorded through the canonical event
flow.

World creation is an operational atomic transaction, not a Domain Event
or a Rule. Character presets and world templates are server-side static
allowlists.

### Single-region story onboarding

The player does not choose a world or template. The public start is one
authored region, Бассейн Речного Стража, with the sequence `character →
entrypoint → prologue → conversation`. `worldId`, `living_region`, generated
save labels and compatibility template fields remain internal. The browser
uses `/api/new-game/options` and a read-only prologue composer, then sends
`{ characterName, backgroundId, entrypointId }` to `POST /api/worlds` with
`Idempotency-Key`; the backend generates the world id, fixes `living_region`
and stages creation, first Presence acknowledge and the browser-session lease
before opening the Game Shell.
Existing worlds retain the return Presence flow; it is never shown as the first
screen of a new story.

The entry surface is checkpoint-driven. A missing checkpoint for an authored
living-region story receives an observer-safe FirstEntryDTO and renders
«Начало пути» with the CTA «Начать путь». A valid or incompatible checkpoint
renders «Возвращение» with the CTA «Вернуться». FirstEntryDTO contains only the
selected background, entrypoint, current observer-visible conditions, initial
testimony/knowledge and accessible inventory; it never creates events or
changes
world state.
