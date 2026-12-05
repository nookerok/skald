# OpenCode Go: account catalogue, 2026-12-05

Read-only observation at 21:26:56 Europe/Moscow (18:26:56 UTC) from the
Orange Pi with the same credential as the running Skald OpenCode child.
The authenticated Go model and usage endpoints both returned HTTP 200.
The 37 IDs below match the earlier same-day observation. No inference was
requested to take this snapshot, and no model was selected or activated.

- Transport for runtime probes: Skald → loopback OpenCode Server → OpenCode Go.
- Existing production pin: `opencode-go/glm-5.3-flash`.
- Go monthly included allowance: **100% used**; reported reset
  2026-12-13 21:25:57 Europe/Moscow. Extra Usage was not tested or enabled.
- `opencode-go/iceman-contributor-free`: zero input/output prices;
  under 2.3.0 previously returned the synthetic marker (13.0 s) and short
  Russian prose (9.9 s) with reported cost $0. Model-backed interpretation
  of the mixed turn was **not confirmed**; deterministic clarification does
  not count. Contributor requests may be used for model improvement; do
  not route live player text there based on this evidence.
- The other IDs below are **listed, not confirmed callable**. The list
  includes embeddings and is not a list of playable chat models.

Source: [OpenCode model list API](https://opencode.ai/docs/console/api/models)
and [Go usage and privacy](https://opencode.ai/docs/console/go/).

## OpenCode 2.4.5 on the Orange Pi: staged only

The official Linux ARM64 archive matched SHA-256
`d9728b00903624972871c9c19d5c66a1851f8499d532c93666acf5a465454a5e`.
The extracted binary reported `opencode v2.4.5` and matched SHA-256
`13b0607f3bf1f062866a84e657d8654e82c534c3e0c45cb39e5f72858e607a4e`.
The compatibility probe ran it with isolated HOME/XDG directories, using
the production 2.3.0 adapter with only its expected server version overridden.

Both cold reads of `/api/model` returned 200 with an empty catalogue;
a bounded follow-up read returned 114 chat entries (31 with provider ID
`opencode-go`). Both exact tested models were enabled and active:

| Model | Input / output USD per 1M tokens | Returned context / output limit |
|---|---:|---:|
| `opencode-go/glm-5.3-flash` | 0.15 / 0.50 | 1,000,000 / 131,072 |
| `opencode-go/iceman-contributor-free` | 0 / 0 | 262,144 / 131,072 |

Neither met Skald's configured 32,768 context / 512 output boundary. The
adapter rejected both before creating a session; **no 2.4.5 generation was
made**. This is separate from the paid quota. A catalogue 200 is not an
AI readiness pass.

The [2.4.5 request builder](https://github.com/anomalyco/opencode/blob/v2.4.5/packages/core/src/session/model-request.ts)
also leaves transient generation at the provider default unless an explicit
request control supplies a bound. Do not equate catalogue metadata with
enforcement. Before cutover, verify the outbound token bound against an
isolated test endpoint and both live routes under an approved model and budget.
The production launcher, model pin, database and Skald service were not changed.

The exact release code `3c3e4a9d304a531d70c3bd28fffbff9045fab75a` was
then cloned and installed under a private Pi staging directory with
`@opencode/client@2.4.5`. Its own prewarm retried a 200/empty catalogue
and found the GLM pin on the second 200. The same daemon returned
32,768/512 for that pin in the normalized `/api/config`, but
1,000,000/131,072 in `/api/model`. The adapter ended at
`model_selection`; the diagnostic allowed no session or generation
request. This rules out a missing config file and confirms the cutover
blocker on the exact candidate, not just the preceding adapter.

## Synthetic wire-cap acceptance

The opt-in `scripts/opencode-wire-cap-probe.mjs` uses OpenCode 2.4.5 with
fresh XDG state, a fake credential and an OpenAI-compatible loopback
upstream. It never uses the production Go credential. A local `generate`
hook sets the output budget; a separate `http.request` hook checks the
serialized request before it can reach the mock. The request guard denies
unrecognized targets and a second send from the same transient session.

| Fixture | Mock POSTs | Result |
|---|---:|---|
| Correct cap | 1 | Received `max_completion_tokens: 512`; returned the marker |
| Absent cap | 0 | Blocked before send |
| 513 tokens | 0 | Blocked before send |
| Mock returns 503 | 1 | First send bounded at 512, second send blocked |

This proves capability on the binary and the mock transport only. Before
shipping a production guard, test the actual native Go request shape and
prove that a missing or inactive guard cannot allow a real upstream send.
Do not treat `/api/plugin` activity or a catalogue limit as that proof.

```text
beam-contributor
claude-haiku-5-5
deepseek-v4-pro
deepseek-v4.1-flash
gemini-4-argon
gemini-decision-1
gemini-embedding-2
glm-5.3
glm-5.3-flash
glm-5.4
gpt-5.6-luna
gpt-6-luna
gpt-6-luna-decision
grok-4.7
hy3
hy4
hy4-flash
hy4-preview
iceman-contributor-free
jev-1.14
kimi-k3
kimi-k3.1-pro
longcat-2.5
mimo-v2.6-flash
mimo-v2.6-pro
minimax-m3
minimax-m3.1-flash
minimax-m4
muse-spark-1.2-contributor
muse-spark-1.3-contributor
qwen3-embedding-8b
qwen3.7-plus
qwen3.8-flash
qwen3.8-max
qwen4-max
step-5
text-embedding-3-small
```
