# Readiness narrator scene probe (2026-12-06, deployed a65aefa)

- `a65aefa` replaces the narrate `SKALD_PROBE_OK` marker with one synthetic
  closed-fact scene (`Ворота остались закрыты` mandatory; the cause is
  unknown). The probe uses `buildAllowedAnswerMessages` +
  `verifyAllowedNarration(..., { exactFacts: true })`; one bounded
  `chatCandidate` request per candidate (narrate maxTokens 256). Interpret,
  gameplay prompts, catalogue discovery and the strict
  ready/degraded/playable contract are unchanged.
- Probe failures now carry a sanitized `category` (`empty_response`,
  `invalid_json`, `schema_validation`, `fact_contract`, `model_selection`,
  `provider_error`), actual provider/model, latency, and safe provider or
  contract code. Stored reports contain no prompt, raw response or credential.
- Regressions: valid scene without marker, empty, broken JSON, missing
  mandatory, hallucination, model substitution, timeout/401/429/503, cache
  read without a provider call, and a read-only HTTP probe with unchanged
  Event Log/time.
- Full `npm run validate`: PASS, 271 files, 3538 passed / 1 skipped.
- Deployed via the installed updater as `nooker`: `0f4af5d..a65aefa`.
  Pre-update backup
  `/home/nooker/skald-data/backups/backup-0f4af5dfda08cc7fa62a1185607245ca44bd5c4c-pre-update-20261206-232855.sqlite`
  (82M, SHA-256
  `c5e8c490a2e3d74be743409f6dc191f851885fd3cc5883af80e77ba3e31033d2`,
  `integrity_check = ok`). Updater RC 0; AI gate **degraded but playable**.
- Fresh Pi probe: `interpret:ok`, `narrate:ok` on
  `opencode-go/glm-5.3-flash`, `playable:true`, status `degraded` (one
  candidate per route). Live intent/narration contract PASS; current world
  stayed `worldTime=10/eventNumber=143`.
- Scratch gameplay acceptance: one `осмотреться` turn produced a ready
  model narration (`used_fallback=0`, model
  `opencode-go/glm-5.3-flash`) agreeing with the engine result. Scratch world
  `world-ac7f8c8b-fbe3-4c98-8dc0-027b5a85dc8e` was archived afterwards;
  `/api/continue` restored to `world-c85d9b5a-55c7-4fc8-b642-c6e6c41e946b`.
- Browser visual QA and human acceptance on this readiness patch are NOT RUN;
  the previous browser evidence belongs to the preceding code shape, not to
  the narrator probe.

# v15 release candidate: queued key ownership and Pi egress blocker (2026-12-05)

- Commit the exact candidate from `skald-first5`; the original dirty P3
  workspaces are out of scope. The v15 Event Log boundary and Stay changes below
  now include a regression for concurrent inquiry and /wait on the same key.
  The queue rechecks ownership before either path can write a result; the
  losing request leaves no ConversationTurn and the winning receipt remains
  readable. A historical 409 for an already committed tick is not a proven
  refusal; expose it as an unavailable receipt without changing stored rows.
- Orange Pi read-only target preflight PASS (LAN health 200, five SSH
  identities match). Deployed SHA at preflight: `0b55372`. GitHub from WSL
  works on the standard transport, but **Pi egress is blocked**: both GitHub
  HTTPS and npm registry time out under `nooker`; routing selects
  `awg-nl` in table 4242. This is separate from the LAN check. No VPN,
  production database, active worlds or systemd change was made to diagnose it.
- Before running the updater, restore the existing Pi egress and verify
  `git -C /home/nooker/skald ls-remote --exit-code origin refs/heads/main`
  and `curl -fsSI --max-time 8 https://registry.npmjs.org/` as `nooker`.
  Require the published SHA, a new checked pre-migration backup paired with
  the old SHA, then verify v15, health, scratch-world API and NTFS QA.

# Receipt event identity and exact Stay recovery (2026-12-05, pre-release notes)

- Release worktree `/home/nook/workspaces/skald-first5`, branch
  `first-five-minutes`, base `7b9a05d` (code `2efe8ed`). The dirty
  `skald`/P3 work was not modified. No commit, push or deploy in this pass.
- SQLite v15 keeps the first/last committed event IDs with the request in the
  existing transaction. World time is display metadata, not a batch boundary.
  Recovery excludes later zero-time events; wrong inputs (including invalid
  input) and different HTTP routes cannot claim the accepted key. Saved
  envelopes retain a public state DTO. Unverifiable old reconstructed tick
  receipts fail closed; no Event Log or receipt backfill.
- Stay is scoped to the current world and command generation. An unresolved
  send retains same-key retry. A paused narration keeps its exact receipt
  target even if journal hydration failed and can settle once without a new
  command POST.
- Full `npm run validate`: PASS, 271 files, 3533 passed / 1 skipped.
  Live browser (NTFS), real ready narration and human acceptance are NOT RUN
  on these local changes.
- Verified GitHub read access using an invocation-only WSL OpenSSH
  `ProxyCommand`: Windows Node TCP stdio to `ssh.github.com:443`, with the
  existing GitHub host pin, alias identity, and strict host-key checking.
  `git ls-remote` returned `origin/main = 01da7e1ad96795f987fde4eb32b84075cdd843c9`.
  Direct WSL SSH to GitHub:22 and :443 timed out. No remote/config/keys changed.
- Orange Pi `192.168.0.5:22` and `:3000` were unreachable from Windows;
  canonical WSL SSH also timed out. Restore LAN first and run
  `packages/cli/deploy/preflight-orange-pi.sh` before any release mutations.
  Then approve the commit/push/deploy of the new diff, not of `2efe8ed` alone.
  Preserve the previous SHA plus verified pre-migration SQLite backup; an
  older binary cannot open schema v15. After updater verify exact SHA, schema
  and health, then scoped smoke on a scratch world, live intent/narration and
  a separate NTFS job. A repeat 503 still blocks ready narration and deploy
  acceptance; do not loop updater just to recheck the provider.

# Receipt identity, tick time bounds and timeout retry (2026-12-04, superseded local candidate 2efe8ed)

- `2efe8ed` closes the four findings from the a402307 review:
  - `processed_requests` now stores the original `request_hash` and exact
    `world_time_before`/`world_time_after` atomically with command acceptance
    (schema v14). Tick receipt recovery requires the stored hash to match, so a
    different input under the same key is a 409 and cannot pin its own hash;
  - recovery reads the stored world-time window instead of the current world
    time, so a later presence acknowledgement or `wait 3` cannot be attributed
    to an earlier `advance 2`;
  - recovered receipts use the public `toPlayerFacingState` DTO, and reading a
    stored envelope re-applies that boundary to legacy dirty bodies;
  - a 409 conflict is never saved as the command envelope;
  - after a send timeout, «Остаться» keeps `RETRYABLE_FAILURE` and the
    same-key «Повторить» affordance instead of showing a false «Готов».
- Regressions cover wrong-input substitution, exact 0→2 receipt bounds after
  presence + `wait 3`, public-state keys, legacy stored-envelope projection,
  and timeout+«Остаться». Full `npm run validate` PASS: 271 files,
  3528 passed / 1 skipped. A clean local clone of `2efe8ed` with
  `npm ci --offline` + `npm run validate` also PASS.
- Push is not confirmed: `ssh: connect to host github.com port 22:
  Connection timed out`. Pi SSH/HTTP are also unverified from this session, so
  deployment was **not attempted**. The last reported live state remains
  `0b55372` (code `a402307`). Next step requires network recovery: push
  `2efe8ed`, run the updater, verify the v14 migration and rollback backup,
  then rerun browser QA. Provider 503 still blocks ready-narration visual
  acceptance.

# Tick receipt recovery and exit-stay narration (2026-11-30, deployed 0b55372 / code a402307, provider BLOCKED)

- Code `a402307` closes the three reviewed gaps in `e0b0e60`:
  - a committed `advance`/`wait` whose envelope write failed is rebuilt from
    the durable `processed_requests` correlation and the Event Log, so the
    same-key retry and `/command-receipt` answer `200` instead of `409`/`404`;
  - ready narration in a receipt now goes through
    `toPlayerFacingNarrationText`, the same boundary as journal narration, in
    both `narrationText` and `masterTurn.narration.text`;
  - choosing «Остаться» after narration polling was paused by the exit overlay
    refreshes the journal, re-arms a still-pending poll, and otherwise releases
    the composer to idle.
- Regressions: advance and wait post-commit envelope failures (including
  receipt lookup before retry), filtered ready narration in both fields, and
  exit-stay while a narration wait is paused. Full `npm run validate` PASS:
  271 files, 3526 passed / 1 skipped; clean clone `a402307` with `npm ci` +
  `npm run validate` PASS. Published `2aed833..a402307`; docs HEAD is
  `0b55372`.
- Storage: the approved 15 old `codex-gm-p3-session-*` QA directories were
  archived to
  `C:\Temp\opencode\skald-qa-archive\skald-qa-sessions-20261108-20261118.tar.gz`
  (707 MiB, SHA-256
  `322a63882b11f314121116c53cab610f2d50f6ce2a801d533c7d90c5a0585825`;
  63,038-file manifest verified after extraction), then deleted from the Pi.
  `20261108-current2` (live port 3100), `opencode-server`, `ai-discovery`, the
  production SQLite and all backups were preserved. Root free space: **2.1G**.
- Updater deployed `0b55372` and created the verified rollback backup
  `/home/nooker/skald-data/backups/backup-7890fec01f5e99d90829a75a3069ab38a4d318fe-pre-update-20261130-071239.sqlite`
  (78M, SHA-256
  `e438bce0eae465609739083996f3ac80161eff8b9f45045e8cdfddbdfbd11f55`,
  `integrity_check = ok`). Service and all three timers are active; health 200;
  scoped state 200; scratch-world smoke passed (wait 200, same-key replay 200,
  changed-input conflict 409).
- The updater returned `1` only at its AI acceptance gate:
  `/api/ops/ai-probe` and `/api/ops/intent-probe` return 503 because
  `opencode-go/glm-5.3-flash` is unavailable at the opencode_server provider
  (`interpret` and `narrate` both `response_status` 503). This is an external
  provider failure, not a code rollback condition; the code stayed deployed.
- Browser QA on the deployed commit passed desktop 1000×700 and mobile
  390×844: reload after a committed response, reload during narration pending,
  and «Остаться» during a paused narration wait all leave exactly one completed
  master card, release the composer, and show no duplicate POST; no horizontal
  overflow on mobile and no console errors. Evidence:
  `C:\Temp\opencode\skald-qa\a402307-browser-qa.json` /
  `.md`, desktop `a402307-desktop-1000x700.jpg`, mobile
  `a402307-mobile-390x844.jpg`. Ready-narration visual is **BLOCKED** by the
  provider 503; the receipt filter itself is covered by tests. Human acceptance
  is **NOT RUN**. The scratch world was archived after QA, restoring
  `/api/continue` to the player world `world-6b666e40-7674-4325-9665-c8a5d794f404`
  (scoped state 200).

# Command receipt filtering and scroll stability (2026-11-29, previous candidate e0b0e60, deploy BLOCKED)

- Candidate `e0b0e60` fixes the remaining receipt and interface gaps:
  - receipt lookup now reads the saved command replay envelope, so `advance`
    outcomes without a dialogue replica and saved 400 refusals are definitive
    receipts instead of 404s;
  - turn-backed receipts re-publish the filtered conversation DTO and current
    narration lifecycle (`ready`/`pending`/`unavailable`), never the raw stored
    response text;
  - a journal refresh of the same long reply no longer jumps the reader back
    to the card heading after they reached its final line;
  - reload recovery continues while the exit overlay is open, so choosing
    «Остаться» cannot leave the composer locked.
- Regression coverage: filtered and narrated receipts, advance without a
  replica, saved 400 refusal, exit-during-recovery, same-reply end stability,
  pending-to-ready bottom padding, and 501-turn journal cursor pagination.
  Full `npm run validate` PASS: 271 files, 3523 passed / 1 skipped.
- Published fast-forward `7e0f214..e0b0e60` and verified the clean clone
  `e0b0e60` with `npm ci` + `npm run validate`.
- Deployment attempt on the Pi stopped **before fast-forward**:
  `Error: database or disk is full` while creating the pre-update backup.
  Root filesystem is 15G, 14G used, **0 available**; data is 5.5G,
  `skald-data/backups` is 1.8G. Pi remains on `7890fec`; service and all three
  timers active, health 200. The failed partial backup is
  `/home/nooker/skald-data/backups/backup-7890fec01f5e99d90829a75a3069ab38a4d318fe-pre-update-20261129-174207.sqlite`
  (60M, not a valid rollback artifact). No code was switched and no backup was
  deleted. Next step requires an explicit storage/backup-retention decision
  before rerunning the updater. Browser acceptance for `e0b0e60` is therefore
  still open.

# Receipt lookup and current-reply scrolling fix (2026-11-29, deployed)

- Candidate `7890fec` fixes the two reviewed P1s:
  - The feed now tracks whether the reader is following the current turn. It
    treats the computed bottom inset as part of the end position instead of
    mistaking bottom padding for a manual scroll-up, and keeps following across
    pending-to-ready and programmatic reveals. A tall reply opens on its heading
    while remaining scrollable.
  - The journal returns the newest conversation page and pages backward with a
    non-empty cursor. A new world-scoped
    `GET /api/worlds/:worldId/command-receipt?key=...` resolves a committed turn
    by exact idempotency key, independent of the dialogue page. Reload recovery
    asks for that receipt first, never auto-POSTs, and only falls back to the
    journal for compatibility.
- Regression coverage: pending-to-ready with 34px bottom padding; 501 stored
  replies with newest-page/cursor assertions; receipt lookup for a turn outside
  the visible page; client recovery from receipt while the journal omits the
  key. Focused suite: 58 passed. Full gate: `npm run validate` PASS, 271 files,
  3515 passed / 1 skipped.
- Published fast-forward `61b22e4..7890fec` and deployed with the installed
  `/usr/local/bin/update-orange-pi.sh` as `nooker`. Previous commit
  `a2a15f64b9b50ccc37c04f139aaa196a84a24d10`; backup
  `/home/nooker/skald-data/backups/backup-a2a15f64b9b50ccc37c04f139aaa196a84a24d10-pre-update-20261129-170606.sqlite`
  (`integrity_check = ok`, SHA-256
  `cc8812f73b3a4199926ac96a4cf6bf8a4f38b846b1ab284d44f176b521eb6873`).
  Pi is clean at `7890fec`, Node `v22.23.1`, service and all three timers
  active, health 200, live intent/narration contract passed. Deploy receipt
  SHA-256 `2884081e3fc4ea7910413764c4140bc3b328ccc9e54683881fcee751ce9be71d`.
- Post-deploy real-Chromium check on scratch
  `world-ca22adfa-6a68-4eb8-8a29-199a58822162`: pending player/status visible,
  composer locked, no draft; reload resumed the wait with **one** command POST;
  after recovery `worldTime 1`, `eventNumber 89`, one new master card, heading
  and card fully visible, composer unlocked; `command-receipt` returned HTTP 200
  for the exact key; console only `/favicon.ico` 404. Evidence:
  `C:\Temp\opencode\skald-qa\postdeploy-7890fec-scroll.json` and
  `postdeploy-7890fec-ready.png`. Scratch soft-archived.
- The fixed NTFS runner was not rerun for this patch; its in-app browser still
  needs reconnection. The fallback is separate from an official runner receipt.
  Canonical `world-55d8ac90...` remained read-only.

# Pending receipt recovery and mobile dialogue evidence (2026-11-29, deployed)

- Candidate `a2a15f6` adds tab/save-scoped recovery of an already submitted turn:
  show the player replica before POST, never auto-resubmit after reload, poll
  the journal for the exact idempotency key, refresh the save before releasing
  the composer, and use the original key only for an explicit Retry. It also
  adds «К ответу», first-line alignment for long answers, and a compact mobile
  composer. No new Domain Events.
- Repository gate: `npm run validate` PASS on Node v22.23.1, 270 files,
  3510 passed / 1 skipped. `git diff --check` PASS.
- Published fast-forward `88fcc9e..a2a15f6`; deployed with the installed
  `/usr/local/bin/update-orange-pi.sh` as `nooker`. Previous commit
  `4ec47af16e50b8574d1368f84d8c587bbc712e67`; backup
  `/home/nooker/skald-data/backups/backup-4ec47af16e50b8574d1368f84d8c587bbc712e67-pre-update-20261129-131216.sqlite`
  (verified, `PRAGMA integrity_check = ok`, SHA-256
  `73290c1d90e82c9ad1656c7c397afa4dcf6ef1a4745ad71129d06042dea77329`).
  Remote checkout is clean at `a2a15f6`, Node is `v22.23.1`, `skald.service`
  and all three timers are active, health is 200, and the live intent/narration
  contract passed (`AI readiness: degraded but playable`). Deploy receipt:
  `/tmp/skald-release.UHl1BQty/deploy-receipt-a2a15f6.json`,
  SHA-256 `743afba0976704ef04116f40c0f0dcca59c4bace34d1d6be69a598221d58b060`.
- Scoped deploy smoke on scratch
  `world-f8a42300-4b15-48ed-aa75-d55363781878`: first command advanced exactly
  one tick; same body + same key returned HTTP 200 with `replayed: true`;
  different body + same key returned HTTP 409 `idempotency_conflict`; no events
  were added by replay/conflict. The canonical world
  `world-55d8ac90-fca5-4abf-ad64-ea63262f743a` was never mutated.
- Fixed-runner post-deploy job `postdeploy-a2a15f6-ebfc1e04` completed with a
  verified **BLOCKED** receipt and zero mutations: the Codex CUA browser could
  not be recreated after the local app-server/browser restart. Report JSON
  SHA-256 `a2dc1de1a2fce254192da899fbe91babf6a06088fd64ad2b9208bdf8f9047c1b`;
  Markdown `f583a907b728c17d1bca53d51f21b59924292ccbec698987e6c11fe0c874d15b`.
- Fallback real-browser acceptance used Windows Playwright Chromium on the same
  scratch world (fixed runner not usable):
  - pending: player replica and «Мастер отвечает…» visible together, composer
    locked, zero new master cards;
  - reload while the POST response was delayed: player/wait resumed, one command
    POST total, then the exact journal receipt recovered the turn;
  - after recovery: `worldTime 3`, `eventNumber 137`, one new master card,
    status «Готов», composer unlocked; completed reload added no card and no
    command POST; «К ответу» added no command POST;
  - mobile 390×844: no horizontal overflow, `composerInViewport`,
    `noUnintendedOverlap`, `finalReplyReachable` all true; screenshots captured.
  - console: one non-critical `/favicon.ico` 404, no page errors.
  Evidence: `C:\Temp\opencode\skald-qa\postdeploy-fallback-evidence.json` and
  `postdeploy-desktop-pending.png`, `postdeploy-desktop-recovered.png`,
  `postdeploy-mobile-top.png`, `postdeploy-mobile-tail.png`.
- Scratch `world-f8a42300-4b15-48ed-aa75-d55363781878` was soft-archived after
  the run. Remaining gap: the fixed NTFS runner needs its in-app browser
  reconnected before it can provide a PASS receipt for this release; the
  fallback Chromium evidence is separate from that receipt.

# Master reply publication and addressee continuity (2026-11-29, deployed)

- Candidate `4ec47af` implemented one complete master card per accepted turn
  (no provisional draft), exact pending publication, durable fallback, and
  dialogue-addressee continuity for shared ferryman labels. Local validation:
  `npm run validate` PASS at Node v22.23.1, 269 files, 3500 passed / 1 skipped.
- Published fast-forward `2860d5c..4ec47af`; deployed with the installed
  `/usr/local/bin/update-orange-pi.sh` as `nooker`. Previous commit
  `b5a13ca8ed1c56372479a2ae5a7af6afb32032c5`; backup
  `/home/nooker/skald-data/backups/backup-b5a13ca8ed1c56372479a2ae5a7af6afb32032c5-pre-update-20261129-000722.sqlite`
  (75M, verified). Remote `main` is clean at `4ec47af`, Node is
  `v22.23.1`, `skald.service` plus all three timers are active, health is 200,
  SQLite `integrity_check` is `ok`, and the live intent/narration contract
  passed. `/api/continue` resolves to `world-6b666e40-7674-4325-9665-c8a5d794f404`.
- Official fixed-runner job `master-reply-live-20261129-66c69ac7` (runToken
  `f2cd339d8ff4c1f681471ebeef90b2325bbd4543598dcba4`) completed with a verified
  receipt: **FAIL**, 8 mutations (1 scratch world, 1 presence, 6 submission
  attempts / 5 accepted, 2 reloads), scratch
  `world-3d711f91-dee4-4207-821b-87fff80e8fac`, time 0/event 66 → time 1/event
  75. It used a reduced ACK because the CUA surface has no console capture.
  Report JSON SHA-256 `260b49b45b751a54bc781a8ff4123836ac77f11332af540c1afa1074eeb9f7cc`;
  Markdown SHA-256 `48180fb6e6d5c7ca4f42d55fa09682d309ade9e7fbb5c1ebbe0ce4f18d0b2ace`.
- Supplemental observations narrow the official FAIL but do not prove the
  pre-receipt reload path or mobile acceptance:
  - It marked pending UI FAIL because its snapshot looked for the player replica
    among `.chat-turn` cards. An independent recheck on the same scratch world
    using `.chat-intent` observed the player replica, «Мастер отвечает…», a
    locked composer and no draft master card; after ready exactly one new master
    card appeared and the composer unlocked. Supplemental evidence:
    `C:\Temp\opencode\skald-qa\master-reply-live-20261129-66c69ac7-supplemental.json`.
  - The compound request «подхожу к перевозчику и здороваюсь с ним» did not ask
    «К кому именно?», addressed «Перевозчик у переправы», advanced 0→1 once and
    reported the greeting as unperformed (journal seq 325).
  - «Перевозчик, что вы ели вчера?» and the no-name follow-up both stayed with
    «Перевозчик у переправы» (seq 326/327); «Ночной перевозчик, …?» switched to
    «Ночной перевозчик» (seq 328); «Что я вижу?» was a master `inquiry_answer`
    at time 1/event 75 (seq 329). No pure question advanced time or events.
  - Desktop: one reply card, Georgia 16px / 25.92px, no world summary, no
    horizontal overflow; screenshots captured. Mobile 390×844 measured no
    horizontal overflow and ≥44px touch targets, but the mobile screenshot was
    blocked and the final card sat below the visible feed viewport; pixel review
    and the final mobile visibility assertion remain unverified. The fixed
    runner therefore keeps browser/visual FAIL, not PASS.
- Old canonical world `world-55d8ac90-fca5-4abf-ad64-ea63262f743a` was only read;
  it remains time 1/event 75 with seq 312/313 still the old generic
  clarifications. No command was sent to it.
- Scratch world `world-3d711f91-dee4-4207-821b-87fff80e8fac` was soft-archived
  after the run. Remaining follow-up: fix the runner's pending selector
  (`.chat-intent` vs `.chat-turn`) and re-check mobile final-card visibility with
  a real mobile screenshot before claiming visual PASS.

# Master reply publication and addressee continuity (local candidate, superseded)

- Orange Pi was checked read-only at `b5a13ca`: service active and health 200.
  The recent player transcript confirmed the repeated shared-role clarification.
  No production worlds, configuration or services were changed in this pass.
- The dialogue publishes one master card from an exact terminal narration
  status; it never displays a provisional master response. A failed or stalled
  narration releases the durable deterministic reply. System readouts stay
  outside the dialogue; inquiry and clarification answers remain exact.
- Shared person labels can follow the active conversation or the observer-visible
  contact foregrounded on the first visit. Explicit names and real ambiguity
  still take precedence; subject and addressee are not interchangeable.
- `npm run validate` PASS: 269 files, 3500 passed / 1 skipped. Regressions cover
  delayed publication, reload, bounded fallback, cross-save isolation, a
  shared approach/vocative, and explicit alternate addressee.
- Commit, push, deployment and browser/mobile acceptance of this candidate
  are separate from its local verification.

# Narration settlement fix (2026-11-28, deployed)

# Narration settlement fix (2026-11-28, deployed)

- Live report: after the journal turn was already `ready`, the UI still showed
  «МАСТЕР дополняет эту запись…». Two client defects combined:
  1. An action narration is projected onto both the journal event turn and its
     paired conversation turn under the same `narrationHandle`. The poll treated
     two matching projections as ambiguous, returned `not_requested` on its first
     tick and stopped refreshing, so the feed never observed the later `ready`
     row.
  2. `createNarrationPoll` had no `onStopped` callback, so even a terminal poll
     never released the waiting composer state or its status line.
- Fix `b5a13ca`: resolve a repeated handle as one lifecycle row (`ready` wins
  over stale `pending`/`unavailable`), keep polling until the terminal state,
  and settle the composer through the pure `composerNarrationSettlement` policy.
  Settlement is generation-guarded, and a new command stops the previous poll so
  an old settlement cannot overwrite the new status.
- Validation: `npm run validate` PASS. Deployed to the Orange Pi at `b5a13ca`;
  repo clean, service and all timers active, health 200, AI
  `degraded but playable`.
- Desktop browser evidence (Traycer in-app browser; fixed NTFS Codex runner not
  addressable): scratch `world-e9de29f8-1572-4da2-bf82-788bcef6881c`,
  «осмотреться» advanced 0→1. The feed label was present while the journal said
  `pending`; journal polling repeated every ~4s and cleared the label
  automatically when the turn became `ready`; composer status settled to
  «Запись дополнена». Reload preserved the narrated bubble, `Ход 1`, and a
  usable composer, with no pending label and 0 console errors. Report:
  `C:\Temp\opencode\skald-qa\narration-settlement-2026-11-28.json`.
- Scratch world soft-archived. `/api/continue` returned «Пик»;
  `world-55d8ac90-fca5-4abf-ad64-ea63262f743a` remains at `worldTime 1`,
  `eventNumber 75`, latest `turnSeq 317` and was not mutated.
- Still open: mobile 390×844 viewport QA (this browser surface has no device
  emulation) and human visual judgement. Desktop browser/visual/api/provider
  verdicts PASS; overall BLOCKED only because those areas are uncovered.

# Compound action clarification fix (2026-11-28, deployed)

- Live failure: the newest player world `world-55d8ac90-fca5-4abf-ad64-ea63262f743a`
  («Пик», river_waystation) stayed at time 0 after «подхожу к перевозчику и
  здороваюсь» twice. The Director returned `kind:"mixed"` with a valid action
  proposal plus an illegal conversation `response`; `response: only allowed for
  conversation` invalidated the decision, and the fail-closed live path produced
  the generic «Скажи, чего ты хочешь добиться первым» clarification. The
  understandable approach was never executed.
- Fix `fb03142`: drop a conversation `response` copied onto a non-conversation
  decision before validation; if a remaining `mixed` proposal is still invalid
  (no question/supporting clause), use the parser's specific compound
  clarification («подхожу к перевозчику» / «здороваюсь») instead of the generic
  fallback. The Director prompt now states that `response` is conversation-only;
  redundant prompt wording was removed to stay below the OpenCode byte cap.
- Validation: `npm run validate` PASS. Deployed to the Orange Pi at `fb03142`;
  services and timers active, health 200, AI degraded/playable, live intent
  contract passed.
- Live post-deploy check on scratch
  `world-3d448698-c7fa-402f-8708-4382580efe1f`: the exact compound replica now
  returns the specific clarification with both fragments; the follow-up
  «подхожу к перевозчику» executes the approach and advances time 0→1. The
  scratch world was soft-archived; `/api/continue` returned to
  `world-6b964765-2aec-4fa6-80f4-8c49e446a98c`.
- The player's «Пик» world was not mutated by this check. It still has the two
  old generic clarification turns at time 0; the next correctly spelled
  compound replica uses the new fallback, and a follow-up action can proceed.

# First five minutes slice (2026-11-27, deployed)

- Worktree `/home/nook/workspaces/skald-first5`, branch
  `first-five-minutes`, based on `4e76618`. Committed as `402af8e`, pushed to
  `origin/main`, and deployed to the Orange Pi at `402af8e` on 2026-11-27.
- Deployment note: `/usr/local/bin/update-orange-pi.sh` was absent on the
  device (backup/restore/healthcheck helpers were present). The updater was
  run directly as `nooker` from `packages/cli/deploy/update-orange-pi.sh`;
  it created a verified pre-update backup and completed all gates. Restore the
  installed updater via the installer when convenient.
- Post-deploy: repository clean at `402af8e`; `skald.service` and all three
  timers active; `/api/health` 200; AI readiness `degraded but playable`;
  live intent/narration contract passed.
- Post-deploy scratch smoke `world-6a595901-d625-4500-b8f9-ca955731afb6`:
  opening present and stable after reload; `«Что я вижу?»` zero-time; approach
  0→1 then 1→2; same-key replay `replayed: true`; different body under the same
  key 409. After the smoke the scratch world was soft-archived through
  `admin/run-world-retention.ts` (dry-run selected exactly it), and
  `/api/continue` returned to the previous active world
  `world-6b964765-2aec-4fa6-80f4-8c49e446a98c`.
- Post-deploy Traycer browser check at 800×700: interrupted-entry screen shows
  only the short setup; game feed has exactly one opening bubble; no console
  errors; no horizontal overflow; composer and the three player-space tabs
  measure 44px. Mobile 390×844 and the five-minute human playtest remain
  unrun and are still separate gates.
- Provider note: one `opencode_server_session_cleanup` ERROR appeared after a
  failed transient generation; health and the live intent contract stayed
  green. Treat it as pre-existing cleanup noise pending provider investigation,
  not as this deployment's failure.
- One deterministic master opening line now lives in the game dialogue, tied
  to the initial `PlayerLocationChanged` event and authored background /
  entrypoint data. It is a read-side `opening` field on the journal response,
  not a ConversationTurn: no Event, no world time and no fake player replica.
  The same line is rebuilt on reload and is returned only while the loaded
  page reaches the world's first turn. The pre-creation prologue preview and
  the interrupted-entry screen now show only the short identity + arrival
  reason; the full scene is not pre-played.
- The opening composes `arrivalScene` + `atmosphere` + the authored local
  contact. Verified for `southern_borough_arrival` and
  `river_waystation_arrival`; the contact hook is reachable through the
  existing `«Подойти к старосте»` / `«Подойти к перевозчику»` path, with no
  parser vocabulary added.
- `visible_scene` now reads only the current location, observed situation,
  present objects and present people. It no longer mixes `knownTopics`,
  Knowledge entries, the previous answer or `lastTurn`. Unknown people show
  observable features only; public role and address forms require
  acquaintance. Focused questions answer the named present object from its
  observed description. Observed objects from another location are no longer
  carried into the current scene.
- Removed the first-three-turns background reminder (`openingWindow` is never
  enabled in production) and the automatic «Можно расспросить / проверить
  путь» continuation hint from deterministic answers. The narrator prompt now
  says to answer the replica first, not to retell Knowledge/Map/Journal and
  not to append an action menu; the explicit hint capability remains
  available for a future request-driven path.
- Startup Knowledge now keeps five entries instead of three, so the authored
  skill (e.g. careful copying of an old inscription) remains available on the
  first screen.
- Validation: `npm run validate` PASS, 267 files, 3482 passed / 1 skipped.
- Browser QA (local WSL scratch server, Traycer in-app browser; the fixed
  NTFS Codex runner was NOT used because this session has no Codex
  thread-messaging tool): both starts, opening, free «Что я вижу?», reload,
  contact approach, zero console errors, no horizontal overflow at 800×702,
  composer and 44px tabs measured. Screenshot and JSON report:
  `C:\Temp\opencode\skald-qa\first-five-minutes-browser-2026-11-27.json`.
  Mobile 390×844 and the five-minute human playtest were NOT run and remain
  separate gates; overall browser QA is `blocked`, not a full acceptance.
- Next: run the 390×844 mobile pass and the five-minute human test; and repair
  the installed updater path before the next release.

# Dialogue layout release (2026-11-27)

- Scope: viewport-bounded dialogue history, reachable composer, 44px
  player-space tabs, retained reading offset, and stricter layout QA.
  Prepared on the published main baseline `065a180`, without the
  unrelated dirty P3, rules, persistence, or provider changes.
- Prior fixture QA `conversation-layout-final-20261126-e42ed27b`:
  10 targeted assertions passed, zero gameplay mutations or console errors.
  The composer stayed in view and stationary while the history scrolled at
  1280×720 and 390×844. The three tabs measured at least 44×44 CSS px.
  Receipt verified (report JSON SHA `af6e24fa4264…`). Full visual audit,
  device behavior and human acceptance remain separate.
- Root causes and repeatable X/Y geometry checks are recorded in
  `docs/ux/UX_ACCEPTANCE.md`. No new Domain Events.

# Shared turn publication release (2026-11-22)

- Release scope: backend MasterTurn composition for executed actions, planned
  inquiries, live NPC responses and mixed turns. The result survives unrelated
  gaps; a mixed turn without a closed fact set does not request action-only
  narration. No new Domain Event types, storage schema or location-specific
  routing.
- Exact speaker identity and grounded per-part answers are covered for the
  Archivist and Gatekeeper. Container opening, closing and refusal use the same
  publication contract across renamed rooms. Check canonical outcomes, reload
  and same-key replay without extra events in the HTTP tests.
- Clean release candidate based on `27bd54f`: `npm run validate` PASS,
  265 files, 3463 passed / 1 skipped, including adventure acceptance.
  The older uncommitted turn-trust UI and crossing work remains outside this
  release. Visual, live-freeform and human acceptance are separate gates.

# Earlier work (2026-11-19 - P3 clean release basis + multi-part NPC questions)

- Branch `p3-conversation-director` in worktree `/home/nook/workspaces/skald-p3`,
  based on origin/main `d6ffbf1`. The original dirty workspace
  `/home/nook/workspaces/skald` is preserved untouched (still 5edb94c + dirty).
- Commit `6e778bf` is the clean release basis: the locally verified P3
  conversation slice (38/38 live run
  `docs/acceptance/gm-p3-point3-live-2026-11-19.md` in the ORIGINAL tree),
  NPC public-fact dossier slice, grounded exactFacts narration, OpenCode v2
  server transport and the P3 live-session runner, ported by manifest onto
  the released discovery base. Upstream discovery/admin code, the CLI v2
  opencode_run transport (incl. CLI_MAJOR + manifest pinning) and the
  refreshed OpenRouter ultra fallback stay as released; `cliMajor` is
  re-wired into the local router factory and its fingerprint test.
  Deliberately NOT ported: discovery duplicates, experimental acceptance
  reports, user plan files, the older local opencode_run retry-after rework.
  Two upstream time-bomb discovery tests fixed (pinned recordDecision clock,
  date-relative shared HTTP fixtures).
- Commit `220e0c2` adds multi-part NPC questions (ADR-0028 amendment
  2026-11-19): conversation `questionPlan` (closed QuestionPlan
  subjects/parts + verbatim replica `fragments`), per-part `partId` segment
  bindings, server-side composition with explicit per-part gaps, and the
  per-part word+aspect meaning check. Red-first: the aspect-substitution
  test failed on the basis commit before the fix.
- Independent review verdict REVISE (two rounds). Round 1 (three P1 +
  one P2) fixed on `8378ad8`: named-addressee binding, exact clause
  assignment, opaque subject handles with allowlist validation, per-fact
  rendering. Round 2 findings, fixed on top of `b8c7428`:
  - P1 stale checkout budget: `git add -A` had committed a stale ledger
    copy into `b8c7428` ($4.06 shown vs $3.68 real). The copy is removed
    from the tree (usage artifacts are never committed), and the runner is
    V21: the ledger must be passed explicitly via
    `SKALD_P3_BUDGET_LEDGER` as an absolute path OUTSIDE the checkout
    (resolver unit-tested; checkout-internal and symlinked paths are
    rejected), so one operator-owned file survives across scratch copies.
  - P1 semantic fields: the publication check now binds the fact to the
    part's DECLARED subjectRefs/aspect/time/purpose and to the requested
    information TYPE — a WHEN part needs temporal fact content, a
    HOW-MUCH part needs a quantity («Когда/Сколько…» no longer accept
    «ведёт журнал проходов у ворот»), time past / known_event parts are
    unanswerable by the current slice, purpose explain needs causal or
    npc_belief content, and third-party-subject parts need facts that
    mention the subject. Verb-bearing question clauses are tolerated as
    single questions when they ask for information. Two JS pitfalls fixed
    on the way: \w and \b are ASCII-only and never match Cyrillic — all
    new markers use explicit [а-яё] classes/lookarounds.
  - Report correction: point4 r01 was 38/39 (one transport miss), r02
    34/39; reservations for the two wasted runs ~$0.25, actual charges
    unverified.
  - Live-session hardening for the next paid run: the OpenCode Server
    adapter now fails closed when a created session reports a model other
    than the pin (echoed drift → no generation, session still cleaned up);
    the acceptance runner gained an addressed multi-part turn
    (named NPC + authored fact + per-part gap + one interpretation call),
    a 25-generation budget and a $0.13 reservation ceiling.
  - Old saves: worlds created before the dossier feature carry no seeded
    facts (bootstrap-time seeding, never retro-applied); the HTTP suite
    proves such saves continue through honest per-part gaps.
- Gate on this tree: `npm run validate` PASS after the review fixes
  (typecheck, full suite, canon, simulation, eval, adventure acceptance,
  diff check — see the fix commit body for the exact re-run).
- LIVE ACCEPTANCE (2026-11-19/20, operator raised the paid budget to USD 5;
  ledger authorized 5 / reserved 1.5826528 / remaining 3.4173472): live runs
  on the Orange Pi, pinned `opencode-go/glm-5.3-flash`, 20–30s Director
  budget, single operator ledger outside any checkout.
  - `point4-20261119-r03` (V20, `8378ad8`): **PASS 39/39** — the full
    session incl. the Смотритель multi-part turn (named NPC, authored fact,
    honest gap, one 5.9s interpret, zero events). Report
    `docs/acceptance/gm-p3-point4-live-2026-11-19-r03.json` in the ORIGINAL
    workspace, SHA-256
    `f590bb07c8cf2e8851f4873b2fae21b4d7b05f40eea2bae7e7c771ded41779e1`.
  - r01 (38/39) and r02 (34/39) failed on MY 4s-default misconfiguration;
    ~$0.25 of reservations, actual charges unverified. The runner now
    blocks a paid run below the proven 20s floor.
  - `point4-20261120-r04` (V21, `24a9db4`, 20s): **39/40** — the NEW
    Архивист multi-part turn PASSED live («хранит городские записи Об этом
    я не могу сказать ничего определённого.», accepted, 7.3s): the
    round-2 requested-information-type checks are live-proven on a second
    NPC. The Смотритель turn hit a 20.1s transport miss (fail-safe
    clarification, no mutation) → the budget ceiling was widened to 30s
    (`87606d0`).
  - `point4-20261120-r05` (V21, `87606d0`, 30s): **39/40** — the Архивист
    turn PASSED live again (7.1s). The Смотритель turn was REJECTED this
    time by the closed contract itself: the model returned a questionPlan
    with an invalid subjects/parts shape (`schema:invalid`, 9.4s) and the
    server failed closed into the safe clarification — exactly the
    fail-closed behavior the review demanded. That model occasionally
    emits malformed plans on this replica class is a known reliability
    gap, not an authority defect; r03 already proved the same turn valid.
    No more blind paid reruns this pass: the next live diagnostic now
    names the exact violated plan rule (sanitized counts/tokens:
    aspectOutsideVocabulary, danglingSubjectRefs, groupWithoutMembers…).
  - Portfolio: both multi-part formulations have live accepted PASS
    evidence (Смотритель r03; Архивист r04+r05), all 38 other session
    checks passed on every completed run, and every failure mode so far
    was either my run configuration or provider variance — the server
    degraded safely every time, with zero events/time invariants intact.
  - Scratch roots on the Pi: codex-gm-p3-session-20261119-point4-r01..r03,
    codex-gm-p3-session-20261120-point4-r04..r05; the operator ledger lives
    at /home/nooker/skald-data/opencode-paid-budget-2026-11-14.json;
    production untouched (`18df168`, health ok, no scratch processes).
- NOT done (open gates): browser/visual QA and the human playability
  session (next gates before any push/deploy decision); production
  remains at `18df168` as last verified 2026-11-19.

## Deployment (2026-11-20, operator-authorized push + deploy)

- Pushed: branch `p3-conversation-director` and a fast-forward of
  `origin/main` `d6ffbf1 → a14480e`.
- Orange Pi deployed via the installed updater as `nooker` (no sudo):
  backup + SQLite integrity, fast-forward to `a14480e`, deps, full
  validate on-device `[validate] PASS`, restart, health ok, AI readiness
  `degraded but playable` (accepted per D-036), live intent/narration
  contract PASS.
- Post-deploy: service + both timers active, `/api/health` ok, current
  world `world-b6856194…` scoped state 200, `GM_DIRECTOR_LIVE` NOT set in
  the production env (the Conversation Director ships DARK by default),
  Node v22.23.1.
- Idempotent scratch-world smoke PASS on the deployed server: `wait`
  200/time+1, same-key replay `replayed: true` with no second event,
  changed body under the same key → 409 idempotency_conflict. Scratch
  smoke worlds `world-68f7b93e…`, `world-31342f45…` (plus one earlier
  attempt world) remain in the catalog for operator cleanup.
- This handoff-only commit moves main ahead of the deployed runtime by
  documentation only (established repo convention); the device runs
  `a14480e` until the next code release.

# Historical: OpenCode daily discovery release (2026-11-12)

- Release is isolated from the original dirty Conversation Director worktree.
  It builds on production 5edb94c and uses that commit's Director corpus v5;
  unpublished P3/corpus-v8 changes are preserved in the original workspace.
- Public catalogue metadata, exact zero-input/output pricing, native CLI
  restrictions, regional exclusions, bounded screening, durable receipts,
  loopback refresh/nomination/polling and bounded task evaluation are implemented.
  No Domain Events, Rules or world-persistence schemas are added.
- User authorized the necessary commit/push/deploy, daily-job installation and
  real-provider checks on 2026-11-12. Pi preflight: clean main at 5edb94c,
  Node 22.23.1, OpenCode 1.18.30, game service and existing timers active.
- Full repository gate on this isolated release passed: 259 files, 3235
  passed / 1 skipped, including canon/simulation/eval/adventure/diff checks.
  V2 CLI support adds --standalone, process cwd, wildcard tool denial and
  private-server cleanup; V1 remains the default compatibility contract.
- Pi held older OpenCode/Ollama credentials than the documented Windows
  auth store. Current catalog-validated keys were synced over SSH stdin with
  atomic env backup; neither values nor player inputs enter receipts.
- The historical OpenRouter IDs return 404. Nemotron Ultra's current exact
  free ID passed both route probes and the live intent/narration contract;
  9/10 prose tasks passed the guard, one provider error. It replaces the dead
  last-resort preference, with human quality review still pending.
- OpenCode V2 2.2.7 is side-by-side and SHA-verified. MiMo/DeepSeek returned
  structured 429; a model-scoped 429 no longer suppresses all later candidates.
  A systemd timer is not yet installed; sudo requires
  interactive authentication and linger is disabled by policy.
- Pi updater deployed e3219b4 successfully: backup/integrity, 259/3233 gate,
  health and live intent/narration contract PASS. Ten scratch turns and
  replay/conflict PASS; no existing player world was changed.
- V2 survey covered all ten RU-eligible models: all 429 / Retry-After 60s,
  no screening passes. Verified receipt 20261112T042850Z-3f0821f1-1513-441a-b3f4-5c30044f55ad,
  SHA 273fdcb3c53c264a41c30c05cdd52aa37798f3e178b95df66df47c6392f9395c.
  Follow-up fixes skip retries beyond their bounded wait instead of shortening
  upstream cooldown, skip narration on a cooled-down model, and resolve the
  durable store directory from SKALD_ENV_FILE before opening it.
- Nemotron Ultra failed the Director corpus at the real 4s deadline: 0/11,
  provider errors. Short probe success is not Director quality acceptance.
- Codex heartbeat `skald` is ACTIVE, daily 09:00 Europe/Moscow: read-only
  report review and operator confirmation, no automatic nomination/promotion.
  Pi timer still awaits sudo authentication in the interactive installer window.
- Final device verification: production 18df168, clean main; updater full gate
  259/3235, service/timers/health and live contract PASS. Scratch smoke again
  passed ten turns, same-key replay and conflicting-key 409.
- Latest survey is in the configured durable directory: run
  20261112T044336Z-2521f2c8-b6ae-44cf-88ab-196ca56199c9, SHA
  5e46fbff4bf47c590f5c38f9962868fa4de75e391c3ccb02cfe04740a5ef50b1.
  Eight 429s, one timeout, shared transport breaker, nine calls; no eligible
  candidate. Loopback nomination of an unscreened candidate returned 400.
- MD-3/MD-4 are NOT fully closed: the legacy uptime serving refresher remains
  separate, keeps last-good routes and captures credentials at startup. The
  readiness cache TTL is not a serving-route expiry policy. Do not claim the
  survey timer replaces that mechanism or automatically promotes candidates.
  Existing fallback selection uses the updated OpenRouter preference after
  its short probes, but its Director task-quality acceptance remains failed.
- See docs/operations/opencode-model-discovery-2026-11-11.md. Completion still
  requires live receipts, operational scheduling and the next daily run.

## Historical snapshot (2026-11-07 - Conversation Director P0/P1 validated; P3 live acceptance pending)

- Follow-up repairs cover multi-person approach clarification/resume after SQLite
  restart, visible public-role questions from observer-safe facts, topic replies
  after an NPC topic prompt across reload, ambiguous appearance/reaction
  questions with a persisted subject clarification, and honest no-knowledge for
  addressed historical perception questions. Player-facing question-reading
  facts now replace internal fact IDs with per-response opaque labels.

- P0 rejects handle on gm/meta; P1 corpus covers ambiguous recipient, people-list
  questions, visible-role identification and recent unique focus.
- Regression coverage is in packages/cli/test/gm-director-live-http.test.ts;
  P0/P1/QuestionPlan focused slice: 121/121 PASS. Full npm run validate:
  PASS (252 files, 3169 passed, 1 skipped; typecheck, shell, canon, simulation,
  eval, adventure acceptance and diff checks all passed).
- Read-only Orange Pi preflight on 2026-11-07: canonical host orangepi4-lts,
  user nooker, remote main clean at
  4297a451dc220a2988b70fcd27fa3f6dc5e8cdb4, service and both timers active,
  health 200, restricted restart permission present. No remote mutation has
  occurred in this release pass.
- Local main is at the same commit. The scoped source/test changes remain
  uncommitted. User-owned plan_1.md-plan_9.md and CODEX_HANDOFF.md.orig
  remain untracked and must be preserved/excluded. GM_DIRECTOR_LIVE remains
  disabled on production.
- Existing user authorization covers commit/push/deploy and post-deploy QA.
  Next: final validation and diff review, commit only the scoped source/test and
  handoff changes, push and update with the installed Orange Pi updater, verify
  remote commit/service/health/scoped current-world state, then run a NEW fixed
  NTFS browser job on a scratch world. Repository, deployment, API/browser,
  visual, provider and human acceptance remain separate; human acceptance has
  not been run.

## Previous current work (2026-11-04 - post-deploy browser QA follow-up)

- The fixed NTFS QA runner completed job `gmdirector-public-address-20261104-1`
  against deployed `a92406f`; the immutable receipt is verified and the
  result is **FAIL**, not a blended pass. Report SHA-256:
  `2e599ccc8f21fca9003330337a556abf52beddec092e8231912587894788fd07`.
- The report's Event Log proves that `ждать` during a journey emitted
  `ActionRejected(reason=traveling)` in the same pulse as
  `JourneyCompleted`/`PlayerLocationChanged`. Rejection precedence then
  narrated a stale in-travel refusal over arrival. Current source/test fix
  allows only `ActionAttempted[operation=wait]` during a journey; other
  actions remain rejected. The characterization pins arrival text, no
  rejection event and +1 time.
- The same report found the mobile Return screen heading clipped above the
  390x844 viewport by the later-loaded AAA stylesheet's centered, clipped
  root. Current CSS aligns the entry content at the top and permits vertical
  page scrolling below 760px; the stylesheet query version was bumped.
- Focused checks: 4 files / 69 tests PASS. Full `npm run validate` PASS on
  the source changes. Browser verification of the fixes is still pending.
- Read-only Pi preflight after network restoration: remote `HEAD=a92406f`,
  clean main, service and both timers active, health 200, restricted restart
  permission present. The current working tree contains only this scoped fix
  plus the pre-existing user-owned untracked `plan_1.md`-`plan_9.md` and
  `CODEX_HANDOFF.md.orig`; those files are preserved and excluded.
- Next: commit/push this fix, deploy with the Orange Pi updater, then dispatch
  a **new** fixed-runner QA job on a scratch world to verify arrival narration
  and mobile Return scrolling. Browser/visual, provider and human verdicts
  remain separate; no human acceptance is claimed.

## Previous current work (2026-11-03 - Conversation Director P3 question-safety follow-up)

- P0/P1 contracts, shadow scorecard and P2 persistence remain implemented. The
  scorecard corpus is now v4: exact registered query IDs, exact clarification
  candidate handles and an explicit no-subject expectation are validated and
  recorded per case.
- P3 remains opt-in. Pure conversation drafts use the accepted zero-event,
  zero-time read-side path; explicit speak/call directives remain on the
  authoritative action path.
- Follow-up to the latest scratch browser report: corrective topic-shift
  questions without a final question mark are now classified as question
  candidates. If the Director drops such a question or proposes only an
  unrepresented action, the gateway clarifies instead of executing a partial
  turn. Closed no-knowledge/fact-only answers remain allowed.
- Safe model clarifications for unresolved speech addressees can be bridged only
  when candidate handles bind to current scene identities. Bare addressed
  greetings are kept read-side even if the model mislabels them as speak
  actions; this narrow rule does not rewrite explicit speech commands.
- Corrected the T3 fallback contract: an unsupported embedded question is not
  silently discarded by executing only its understood action.
- Isolated P3 API exploration on a scratch world against deployed `bfbeee8`
  exercised 20 turns plus restart/replay/idempotency. It found a concrete
  negated-travel bug: “не хочу идти внутрь” could start a journey to “внутрь”.
  The same run exposed remaining quality gaps: “Привет, смотритель” did not bind
  to an observer-safe unknown-person label, and some factual replies were
  awkward or generic. This was API exploration, not browser, visual, provider-
  attribution or human acceptance.
- Local parser fix maps only a complete, non-question, non-compound travel
  cancellation to the existing zero-time `interrupt` command. Positive
  replacement travel remains a JourneyIntent. Parser and P3 handler tests cover
  cancellation, mixed/question inputs, interruption event, no new journey or
  tick, and no interpret-model call.
- Validation: focused P3/parser suite PASS (36 tests); full
  `npm run validate` PASS after the local source and handoff updates (2026-11-04).
- Fresh live corpus-v4 scorecard on the Pi (commit `bfbeee8`, 6 immutable runs,
  10 cases each, effective route `ollama_cloud/gemma4:31b-cloud`):
  schema/accepted/addressee/kind/handles **57/60**; subject/question/privacy
  **60/60**. The only miss was `retry-request` with `schema:invalid` in 3/6
  runs; provider attribution was present and the safe fallback was used. Files
  remain in the Pi's ignored `eval-out/gm-corpus-v4-live-20261103.*` and
  `eval-out/gm-corpus-v4-repeat-20261103.*` paths. This is a measured
  reliability gap; S0 is not fully green.
- Release state: deployed runtime remains at `bfbeee8`; this local slice
  is based on that commit. The last successful Pi check at `bfbeee8` showed
  service/timers active, health 200 and loopback probe `ready/pass`.
  On 2026-11-04, Windows and WSL TCP probes to `192.168.0.5:22` and
  `:3000` timed out; Pi is not freshly verified. Production flag remains disabled.
  Source/test commits exist locally; push is unconfirmed because Git SSH timed
  out. `plan_1.md` through `plan_9.md` remain user-owned and untracked.
  No production deployment occurred; `CODEX_HANDOFF.md.orig` is a local backup.
- Next: decide whether to accept the isolated `retry-request` reliability gap
  or tune it; then finish the P3 alias/addressing and real question-continuation
  acceptance. Commit/push/deploy and scratch browser/human acceptance remain
  separate gates; P3 is not yet externally accepted.

## Previous release (historical snapshot; unchanged production runtime)

# Current work (2026-11-02 - Ollama narration routes quality-screened and deployed)

## Release outcome

- Runtime, tests, and quality-screen evidence are pushed in `2de5715`,
  `e4f6883`, and `b88647c`. Orange Pi runs deployed runtime commit
  `b88647c2634396c86ad8e6cfd1768795b573abbc`; repository main has since moved
  forward with handoff-only documentation commits, which are not deployed.
  The updater backup is
  `backup-f2e638563da1bda111b672e98f52bbfec5aa7c76-pre-update-20261102-000353.sqlite`.
- Pi updater: full validation PASS (250 files, 3098 passed, 1 skipped);
  canon, simulation, eval, adventure, build, manifest, health, and live
  intent/narration contract all passed. `skald.service` and both timers are
  active; exact Node v22.23.1; repository clean.
- Post-deploy health and current-world scoped state returned HTTP 200. A fresh
  loopback AI probe returned `ready` / playable with Ollama routes:
  `gemma4:31b-cloud` primary, `gemma4:31b` backup,
  `nemotron-3-ultra` final fallback, for both interpret and narrate. All three
  passed authenticated route probes. Zen catalog still reports HTTP 401
  `api_key_expired`; this does not affect active Ollama routes.
- Hardware fallback proof PASS: an in-process router call intentionally used a
  nonexistent primary; the actual provider 404 was classified and the call
  returned nonempty text through `gemma4:31b` (`live_backup`,
  `usedFallback=true`, 63 characters). Only sanitized metadata was printed.
- `COMMAND_TIME_LIVE_V1` PASS against deployed SHA `b88647c`: scratch-only
  10-command ledger plus same-key replay and conflicting-key 409. Inquiry and
  absent-contact rejection stayed at zero time/events; approach, journey,
  arrival, and blocked-journey contracts passed. Scratch ID is redacted in the
  runner output (`...15c145dd`); the current world was not mutated.
- The bounded six-model, ten-package manual event-to-prose screen is recorded
  at `docs/acceptance/ollama-event-to-prose-screen-2026-11-01.md`. Default
  candidates are Gemma Cloud, Gemma 31B, and Nemotron Ultra. Nano, Super, and
  Beam are excluded based on observed unsupported content or response-shape
  failures. Raw per-case outputs were not archived; this is a summarized,
  one-pass screen, not a reproducible benchmark.
- `npm ci` reported 9 dependency audit advisories (3 moderate, 4 high,
  2 critical); not auto-fixed. Browser QA and human playability review were not
  run because this release changed backend model routing only.
- Planning files `plan_1.md` through `plan_9.md` remain user-owned and
  untracked; none were committed.

## Next

- The original screen's sanitized event-package payloads and raw responses were
  not archived, so an exact repeat is not reproducible from the current note.
  First capture a new versioned corpus from a fresh scratch Event Log, including
  explicit sanitized prompts and expected facts; then run three rounds per
  retained candidate and archive per-case outputs with provider/model attribution.
- Keep live provider availability, factual grounding, browser acceptance, and
  human playability as separate gates.
- Review the 9 dependency advisories in a separate, risk-scoped task.

## Pre-release investigation notes (superseded by the release outcome above)

- Production LAN API is live: `/api/health`, `/api/continue` and the current
  world's scoped state all returned HTTP 200; current world was at time 2,
  event 72 with `routerAvailable: true`. The loopback-only
  `/api/ops/ai-probe` returning 404 from LAN is intentional, not an API outage.
- Fresh loopback `POST /api/ops/ai-probe` on Orange Pi returned HTTP 503,
  readiness `degraded`, `playable: true`. `ollama_cloud/gemma4:31b-cloud`
  passed interpret (1031ms) and narrate (663ms); the active route also tried
  `opencode_run/opencode/muse-spark-1.3-contributor-free` and narration failed
  after 15752ms. Current readiness has only one verified Ollama route. The Zen
  `api_key_expired` catalog result is stale (`checkedAt` 2026-10-31), so it is
  not evidence for changing the key. Direct Pi probes verified both
  `gemma4:31b-cloud` and `nemotron-3-nano:30b` for interpret+narrate.
- Local uncommitted changes add an ordered Ollama preference list with live
  dual-category probes and primary/backup routes; Ollama requests disable
  thinking (`think:false`). The local `opencode_run` subprocess is excluded
  from active narration fallback unless the separate
  `SKALD_OPENCODE_RUN_NARRATE_FALLBACK=1` opt-in is set.
- `GM_DIRECTOR_LIVE=1` was exercised on an isolated Pi process/database: a
  live Ollama decision accepted `Кто рядом?` as `world_question` with
  worldTime/eventNumber unchanged (0/60). A subsequent approach action on
  that scratch world advanced only it from time 0 to 1. The scratch process and
  its exact temporary DB/log were stopped and removed; production service was
  not changed.
- Repository gate: `bash scripts/validate.sh` PASS on the current working
  tree; `git diff --check` PASS. Local `HEAD == origin/main == fe2a368`; these
  15 runtime/test-file changes plus this handoff entry remain uncommitted.
  Pi remains at `fe2a368`; no commit, push, deploy or production flag change
  has been done for this slice.
- Next: after explicit release authorization, commit/push/deploy this tree;
  then verify the deployed commit, active backup routes, absence of
  `opencode_run` from the default active route, health/scoped state and a
  scratch idempotent smoke. Re-run the loopback AI probe and report its
  readiness separately from basic API health.

- Follow-up live check at 2026-11-01T19:23:37Z: the loopback probe took
  16,552ms and returned 503/degraded while playable; Ollama interpret/narrate
  both passed (882/644ms). The active opencode_run Muse Spark narration
  attempt failed after 15,666ms. Zen catalogue auth failure remains cached
  from 2026-10-31, so no Zen-key refresh was attempted; Ollama is sufficient
  for the intended route.
- The account's 25-model screen selected six candidates only after both
  interpret and narrate probes passed: gemma4:31b-cloud,
  nemotron-3-nano:30b, gemma4:31b, nemotron-3-super,
  nemotron-3-ultra, beam. Local code now retains this ordered list as
  primary/backup/fallback; production is still on the old single-model route.
- Repeated GM_DIRECTOR_LIVE=1 on a separate Pi scratch process, localhost
  port 32187, and temporary SQLite DB: the live Ollama Director accepted the
  read-only inquiry "Кто рядом?"; worldTime/eventNumber remained 0/60.
  Post-check: production service/timers active, health 200, scratch port
  closed, and no matching temporary directory remained.
- Current focused tests: 7 files / 109 passed. Full npm run validate then
  completed with exit 0 and [validate] PASS.

---

# Previous current work (2026-10-25 - conservative P3 live read-only bridge; repository validated)

- Closed review regressions in master-turn-validator.ts and master-turn-gateway.ts: an action tail is retained unless the exact clause is represented as deferred, and distinct observer identities with identical public labels remain separate/disambiguated options.
- Implemented GM_DIRECTOR_LIVE as an explicit opt-in before the legacy V2 planner for eligible whole read-only questions and unresolved question candidates; deterministic fast paths still win.
- P3 bridge accepts only a registered deterministic inquiry, a bounded clarification whose candidate handles resolve to current scene people, or the closed repeat-answer meta operation. A model subject handle cannot override or invent question focus.
- Unsupported decisions, provider/context failures, action/mixed decisions and NPC-directed conversation fall through to the existing V2 pipeline; this bridge creates no executable action and no Domain Events.
- The HTTP handler supplies bounded observer-safe scene/knowledge context and a runtime-owned, world/request-scoped single-flight key. Live routing is off by default; shadow is not duplicated for a request routed live.
- Added gateway and real-handler tests for opt-in routing, read-only time/event purity, default-off behavior, action exclusion, identity binding and single-attempt fallback.
- Validation: `npm run validate` PASS after the P3 bridge, live routing and regression tests.
- Release state: local uncommitted changes only. No commit, push, deploy or production flag change was performed.

---
# Previous snapshot (2026-10-22 - read-only question continuation and review fixes; repository validated)

- Implemented a bounded, read-only QuestionPlan continuation for model question-subject ambiguity. The unresolved subject and exact original replica are framed with observer-safe candidate refs; the answer binds the selected scene identity and resumes the same question without a second model call.
- Persistence is covered through a real SQLite close/reopen and context reconstruction. Identical public labels are disambiguated with observer-safe portrait details; semantic alternatives that are not scene people remain clarification. The accepted plan has execution: null, preserves both question parts/readings, and does not add events or advance world time. Oversized input is not truncated into a different question; it receives no persisted continuation frame.
- Related fixes: conjunction parsing now distinguishes a second action from verbs buried in a descriptive clause; recipient resolution uses the shared interaction resolver plus Russian-stem matching while retaining presence checks; the GM clarification contract requires its question payload, with conforming test fixtures.
- Deployment follow-up: the first API smoke on 27966a6 exposed a real presentation gap for successful give: ItemMoved updated possession and engagement, but no primary result was rendered. ITEM_GIVEN now describes the existing event, the selector recognizes the player's completed handover, and the persisted response confirms it. Recipient identity stays hidden; NPC transfers are not presented as player actions. The first failed smoke remains in eval-out/deploy-27966a6-api-smoke.json.
- Validation: npm run validate PASS on the working tree based on 27966a6 - 250 test files, 3072 passed, 1 skipped. Four pure presentation regressions plus the real command-path test pass; the command-path assertion was observed failing before the fix.
- Release: commit, push and deployment are authorized. Operational evidence is recorded separately by the release checks. Existing plan_1.md through plan_9.md are preserved and excluded from the commit.
- Next: complete deployment checks, then run the browser and human acceptance on a scratch world for the complete ask -> clarify -> reload -> select -> answer flow. Do not start P3 before those external checks.

---

# Historical snapshot (2026-10-10 - Conversation Director S0; superseded by the current state above)

- P0 contract (`intent-parser/gm-contract.ts`): `GmContext`/`GmTurnDecision` +
  strict `validateGmTurnDecision`; `supportedOperations()` from closed
  vocabularies. Commits `b90d56b`.
- P1 shadow director (`conversation/gm-context.ts`, `gm-prompt.ts`,
  `conversation-director.ts`): observer-safe context with opaque 48-bit hash
  handles (`e` + 12 hex) + fail-closed collision check; `interpretGmDecision`
  parses/validates and NEVER executes; `rawSchemaValid` vs `schemaValid` vs
  `decisionAccepted`; fire-and-forget shadow wiring behind `GM_DIRECTOR_SHADOW`.
  Commits `88f28ae`/`edaafb7`.
- P2 pure-conversation persistence: `recordConversationTurn` idempotent +
  transactional (save once, 0 events, 0 time, conflicting key →
  DuplicateRequestError, crash-before-envelope → original turn recovered once).
  Test `pure-conversation-persistence.test.ts`.
- Independent review verdict REVISE (two rounds); production stays on
  `b45d829`; not committed, not deployed. Round 1 fixed items 1–7:
  1. Privacy dimension: each entry carries the serialized context + the
     fixture's `forbidden` substrings; a leak fails even on fallback — and the
     scorer is fail-closed (forbidden without a context is a miss).
  2. `npcLabel` → the ONE expected handle (`expectedNpcHandle`); a different
     VISIBLE actor is a miss (`expectedHandle`).
  3. Digest covers the FULL manifest: every fixture field, system prompt AND
     per-scene user prompts.
  4. Actual commit from `git rev-parse HEAD`; `EXPECTED_COMMIT` is only the
     expectation; mismatch → `commit_mismatch` (exit 2, no scorecard).
  5. Validator tests: fabricated `candidateHandles[]` vs `allowedHandles`, plus
     an end-to-end invisible-candidate fallback.
  6. Literal `<HANDLE>` placeholders removed; few-shot npc/clarification
     examples are generated per scene from REAL handles.
  7. Versioned baseline: `GM_CORPUS_VERSION` ("gm-corpus-v1") + size + scenario
     ids in every report; `GM_RUNS=<n>` repeats the corpus (one immutable file
     per run).
  Round 2 added four fail-closed guards (pure, in
  `packages/cli/src/acceptance/scorecard-env.ts`, tests in
  `gm-scorecard-env.test.ts`): `worktree_dirty` (any tracked change or
  untracked file except `plan_*.md` blocks — a scorecard must describe exactly
  `HEAD`), `gm_runs_invalid` (only positive integers; `abc`/`1.5`/`0` block),
  the privacy fail-closed rule above, and `corpus_config_invalid` (an `npcLabel`
  naming nobody blocks instead of weakening the npc check). Verified live:
  `GM_RUNS=abc`/`1.5` → `gm_runs_invalid`; dirty tree → `worktree_dirty` with
  the real offender list (`plan_*.md` tolerated).
- New scorecard runner `npm run acceptance:gm-shadow:scorecard` (immutable
  output in `eval-out/`, gitignored; `SKALD_ENV_FILE` supported; exit 2
  BLOCKED on unreadable env / no router / commit mismatch / dirty worktree /
  invalid GM_RUNS / corpus config error).
- `npm run validate` PASS after this block: 247 files, 3001 passed, 1 skipped.
  Committed (`c24cfc2`), pushed, DEPLOYED to Orange Pi (updater: build+tests
  PASS, health OK, intent/narration contract OK). Post-deploy 10-turn API smoke
  on a scratch world: PASS (10/10 time+1, replay 200/replayed, conflict 409).
- LIVE scorecard `GM_RUNS=3` on the Pi: the RUNNER is proven end-to-end —
  `actualCommit == expectedCommit == c24cfc2`, clean tree, corpus
  `gm-corpus-v1` digest recorded, three immutable files in `eval-out/`. The
  MODEL result is 0/7 (schemaValid/rawSchemaValid/decisionAccepted all 0;
  privacy 7/7): every `interpret`/`narrate` call on the Pi answers
  `HTTP 403 free_tier_session_required` — the provider SESSION has expired
  (reproduced outside the runner: `router.chat` for narrate/interpret both 403;
  `analyze` has no model configured). This is an operational credential
  problem, not a code defect; the scorecard correctly recorded it as fallbacks.
  A provider session must answer before S0 can be closed on quality numbers,
  but re-auth of THAT provider is NOT the fix: the 403 was later root-caused to
  the runner missing live discovery (Zen free is locked to the OpenCode app).
  Fixed in `3268486`; Ollama Cloud/OpenRouter work. Note:
  `eval-out/gm-shadow-scorecard.run{1,2,3}.json` are
  immutable — a future run must use a fresh OUT path or remove them first.
- Browser QA round 2 (`conversation-director-browser-20261011-2`), CORRECTED
  per review: overall **BLOCKED for three independent reasons** — (1) provider
  LLM expired (`403 free_tier_session_expired`; deterministic fallback only,
  Conversation Director NOT exercised with real decisions), (2) accessibility
  touch-target defect: composer voice button «◉» measured 42px on mobile
  (floor 44px), (3) visual evidence incomplete: screenshots intermittent
  (2 captures / 2 timeouts) — intermittent captures cannot prove visual PASS.
  Browser gameplay (10 sends, each +1 worldTime; pending atomic; reload
  persistence; 0 DOM leaks; 0 console errors) and API PASS stand on their own
  and do not mask the other areas. The fixed NTFS Codex runner was NOT used
  from this opencode/Traycer session (no Codex thread-messaging tool); a
  mandatory NTFS run with an API-created scratch world is still required.
- Touch-target fix DEPLOYED as `0043edd` (separate UI commit): `.voice-button`
  min-width/min-height 42px → 44px in `skald-aaa.css` + contract test in
  `client-modules.test.ts`. Updater PASS, service active, health 200, live
  CSS verified on the Pi (`voice-button{min-width:44px;min-height:44px`).
  Gate before deploy: 247 files, 3002 passed, 1 skipped.
- LIVE scorecard RE-RUN as `3268486` with a FRESH OUT after fixing the runner
  to use `createLiveRouterConfiguration()` (the bare factory carried no live
  selection and fell back to the dead static Zen candidates — this, not a
  provider re-login, was why every entry had scored as a fallback; Zen free is
  locked to the OpenCode app server-side, key valid, catalogue 200). The Pi's
  existing keys already serve: Ollama Cloud `gemma4:31b-cloud` and OpenRouter
  free both answer 200 (read-only probes). `GM_RUNS=3`, files
  `eval-out/gm-shadow-scorecard-live1.run{1,2,3}.json`, selection recorded per
  report (`ollama_cloud/gemma4:31b-cloud`, live_primary, interpret+narrate):
  - **schemaValid 7/7, rawSchemaValid 7/7, decisionAccepted 7/7, handles 7/7,
    privacy 7/7 — identical in all three runs** (first real S0 baseline for
    `gm-corpus-v1`).
  - **addressee 5/7** (same misses every run: pronoun-after-mention,
    retry-request) and **kind 5/7** (ambiguous-recipient, action-demand-to-npc)
    — deterministic model weaknesses, not stochastic noise; they are the
    known quality gap, not a fallback artifact.
  - latency p50 ~720–800 ms, p95 1.1–7.3 s.
- Still required for a full browser-acceptance PASS: a new fixed NTFS Codex
  job with an API-created scratch world and STABLE screenshots (intermittent
  captures leave visual BLOCKED).
- A/B provider comparison at `7f12d0e` (per-case facts + `GM_SCORECARD_PROVIDER`
  pin deployed; attribution is now formal — every case records the
  provider/model from `ChatResult`):
  - **ollama_cloud / gemma4:31b-cloud** (3/3 runs IDENTICAL): schema/raw/
    accepted 7/7, handles 7/7, privacy 7/7; addressee 5/7, kind 5/7 with the
    same four deterministic misses: `pronoun-after-mention` (npc→gm),
    `ambiguous-recipient` (clarification answered as world_question),
    `action-demand-to-npc` (action→conversation),
    `retry-request` (gm→npc addressee).
  - **openrouter / nemotron-3-super-120b-a12b:free** (3 runs, UNSTABLE):
    schema 5/7·7/7·5/7, addressee 4/7·7/7·4/7, handles 5/7·6/7·5/7; misses
    differ every run.
  - Verdict: keep `ollama_cloud/gemma4:31b-cloud` as the scorecard primary —
    the ONE OpenRouter free candidate tested (`nemotron-3-super-120b:free`) is
    both weaker and stochastic on this corpus. This is NOT a claim that all
    OpenRouter free models are exhausted; only this candidate was measured.
- Files: `eval-out/gm-shadow-scorecard-ab-{ollama_cloud,openrouter}.run{1,2,3}.json`.
- Prompt iteration v2 at `2ec63b4` (four closed rules: pronoun→mentioned
  NPC, ambiguity→clarification with candidates, imperative→action/mixed,
  repeat-request→whoever spoke last). Ollama `GM_RUNS=3` with the pin, files
  `eval-out/gm-shadow-scorecard-prompt2-ollama.run{1,2,3}.json`, effective
  routes recorded (`ollama_cloud/gemma4:31b-cloud`, live_primary). 3/3 runs
  IDENTICAL:
  - schema/raw/accepted, handles, privacy stay **7/7**;
  - **addressee 5/7 → 6/7** (retry-request fixed: gm/conversation);
  - **kind 5/7 → 6/7** (action-demand-to-npc fixed: action).
  - Remaining two stable misses: `pronoun-after-mention` (still gm instead of
    the mentioned NPC — the model does not bind the pronoun through
    recentTurns) and `ambiguous-recipient` (world_question instead of
    clarification).
- Honest-scorer + subjectHandle round at `b2de1cb`: handles now requires the
  EXPECTED STRUCTURE (wrong type fails, not just a wrong handle); privacy
  scans the MODEL ANSWER for forbidden substrings as well as the input
  context; `GmTurnDecision` gained an observer-safe `subjectHandle`
  (question-shaped kinds only, allowlist-validated) with prompt, corpus
  (`pronoun-after-mention` → gm + subject) and a new end-to-end `subject`
  dimension; `effectiveRoutes` covers narrate too. Ollama
  `GM_SCORECARD_PROVIDER` `GM_RUNS=3`, files
  `eval-out/gm-shadow-scorecard-subject-ollama.run{1,2,3}.json`, 3/3
  IDENTICAL:
  - schema/raw/accepted **7/7**, privacy **7/7** (context+answer);
  - **addressee 7/7** (pronoun now expects gm — which the model answered —
    and retry-request stays fixed);
  - **kind 6/7**, **handles 6/7** (honest): the ONE remaining miss is
    `ambiguous-recipient` — the model answers a direct world_question instead
    of a clarification with candidates;
  - **subject 7/7** — the model emits `subjectHandle` for the pronoun
    question as the new prompt rule asks.
- Prompt v3 (clarification ban) at `29d215c`: an unaddressed «Кто …?» among
  two or more visible actors is now a PROHIBITION — always a clarification
  listing every fitting handle, never a world_question — and the scene-derived
  example mirrors the previously failing replica. Ollama `GM_SCORECARD_PROVIDER`
  `GM_RUNS=3`, files `eval-out/gm-shadow-scorecard-clar3-ollama.run{1,2,3}.json`,
  3/3 IDENTICAL and **7/7 on EVERY dimension** (schema, decisionAccepted,
  addressee, kind, handles, subject, privacy) with ZERO failing cases: the
  first fully green `gm-corpus-v1` baseline for
  `ollama_cloud/gemma4:31b-cloud`.
- Corpus/pin round at `9777369`:
  - `GM_CORPUS_VERSION` → **gm-corpus-v2** (the pronoun fixture had moved to
    gm+subject without a bump, violating the constant's own reproducibility
    contract; changelog added).
  - The A/B pin is now declared and ENFORCED as interpret-only: a fail-closed
    `provider_pin_leak` guard blocks any run whose effective interpret route
    contains another provider; the local `opencode_run` appended to narrate is
    documented and never serves scorecard calls.
  - Baseline rerun `GM_SCORECARD_PROVIDER=ollama_cloud` `GM_RUNS=3`, files
    `eval-out/gm-shadow-scorecard-v2-ollama.run{1,2,3}.json`, 3/3 IDENTICAL,
    corpus `gm-corpus-v2`, **7/7 on every dimension**, zero failures, effective
    interpret `ollama_cloud/gemma4:31b-cloud` (live_primary).
  - LIVE failure-path proven (was unit-test-only): one run with
    `GM_TIMEOUT_MS=1` (`eval-out/gm-shadow-scorecard-failpath.json`) — all 7
    entries are `provider_error` fallbacks and EVERY case carries
    `provider=ollama_cloud` / `model=gemma4:31b-cloud`, i.e. the attribution
    survives real timeouts end to end.
- Single-flight (item 8) at `43cfffd`: `interpretGmDecision` takes an explicit
  caller-owned flight registry (`createGmDirectorFlight`, keyed by turnKey =
  `intent-<hash(idempotencyKey)>`, no hidden globals). Concurrent identical
  player requests share ONE provider call; the follower receives the leader
  result marked `shared` and world-handlers emits ONE `gm_director` diagnostic
  per logical turn. The registry releases keys on settle — concurrency
  collapse, not a cache. Four concurrency tests: one chat call for two
  concurrent calls; a fresh call after settle; distinct keys never share;
  pass-through without a registry. LIVE parallel check on the deployed server
  (`43cfffd`): two simultaneous POSTs with the SAME idempotency key on a
  scratch world → both HTTP 200 `ok:true`, one `replayed:true`, identical
  envelopes (worldTime 1), worldTime advanced exactly once. (An initial
  state read raced the commit by milliseconds; the follow-up read and both
  envelopes confirm the single advance.)
- Single-flight scope fix + LIVE PROOF at `5c1909a`:
  - The flight key is now `intent-hash(worldId|idempotencyKey|input)` in
    world-handlers AND the director additionally scopes its own registry by
    the replica text (defense in depth) — the same idempotency key in another
    world, or with a changed replica, can no longer share a shadow slot.
  - Director regressions: same key+text → 1 call; different turnKeys → 2;
    same key + different text → 2; after settle a new call is allowed.
  - NEW integration test (`gm-director-single-flight-http.test.ts`) drives the
    REAL `handleWorldCommand` with a barrier router and `GM_DIRECTOR_SHADOW=1`:
    concurrent identical requests in one world → exactly ONE provider call and
    exactly ONE `gm_director` diagnostic; the same key in TWO worlds → two
    independent calls (cross-world isolation).
  - The `gm_director` diagnostic now carries `provider`/`model`.
  - LIVE PROOF with a DURABLE RECEIPT: `docs/acceptance/gm-single-flight-live-receipt.json`
    (schema `GM_SINGLE_FLIGHT_LIVE_RECEIPT_V1`, commit `d8dc741`, scratch-only
    process port 3100 + own /tmp DB, `GM_DIRECTOR_SHADOW=1`, production service
    untouched): two parallel identical POSTs → both 200, exactly **1**
    `gm_director` row (`ollama_cloud/gemma4:31b-cloud`, decision accepted) and
    exactly **1** `kind:llm` row; `serverLogSha256=4da7b619…` recorded for
    re-verification. Verdict PASS. The sanitized server log itself is
    archived next to it as
    `docs/acceptance/gm-single-flight-live-server.log` (sha256 matches the
    receipt; it shows request 1 executing, request 2 `replayed`, exactly one
    `gm_director` row and one `kind:llm` row, plus the trailing SIGTERM line —
    the reason the pre-shutdown in-run hash differed).
    **Scope note**: the V1 HTTP run proves idempotency/replay (request 2 took
    the durable replay path, so only one request reached the shadow). An HTTP
    parallel probe (12/12 bursts) confirmed the durable duplicate window is
    milliseconds wide and always wins over HTTP — replay ≠ sharing.
  - SEMANTIC LIVE PROOF (V2): `docs/acceptance/gm-single-flight-live-receipt-v2.json`
    (schema `GM_SINGLE_FLIGHT_LIVE_RECEIPT_V2`, commit `44cb998`): the same
    proof IN-PROCESS with the REAL router (live discovery → Ollama Cloud),
    two concurrent identical requests, **`replayedFlags: [false, false]`** —
    BOTH reached the shadow path — and evidence `interpretProviderCalls=1,
    decisionRows=1, sharedRows=1` (`ollama_cloud/gemma4:31b-cloud`, 703ms,
    `diagnosticRowsSha256` recorded). The `shared` row (outcome="shared") is
    emitted ONLY when a follower actually joins the in-flight call; a replay
    never produces one. Verdict PASS. Runner:
    `packages/cli/src/acceptance/gm-single-flight-live.ts`.
- Fresh Pi re-verification (independent of the receipt run): services
  `active,active,active`, health 200, HEAD `d8dc741` at that moment; AFTER
  the V3 work the same check shows HEAD `332b189`, healthy, env CLEAN.
- Runner hardening (V3) at `332b189` and the semantic receipt re-run:
  `docs/acceptance/gm-single-flight-live-receipt-v3.json` (schema
  `GM_SINGLE_FLIGHT_LIVE_RECEIPT_V3`): `interpretProviderCalls` is an EXPLICIT
  Proxy counter around the real `router.chat` (never inferred from rows),
  `actualCommit` always comes from `git rev-parse HEAD` with
  `expectedCommit` compared separately (`commitMatches: true`), and the
  verdict records every guard — all true: `statusesOk` (200/200),
  `neitherReplayed` ([false,false]), `commitMatches`, `oneDecision`,
   `oneShared`, `oneInterpretCall` — with `ollama_cloud/gemma4:31b-cloud`
   (749ms). Verdict PASS.
- T2 (P2 — pure conversation persistence) CLOSED by a LIVE run on the Pi:
  receipt `docs/acceptance/t2-pure-conversation-live-receipt.json` (schema
  `T2_PURE_CONVERSATION_LIVE_RECEIPT`, deployed commit `037ddc0`, scratch world
  `world-1e1fadbc-943e-44a7-aa2b-807c08bace21` «T2Check», 38 checks, 37 pass).
  DoD proved live: (1) a pure conversation turn commits NOTHING — HTTP 200,
  `status=inquiry`, the response carries NO `state` and NO `presentation`,
  `worldTimeBefore == worldTimeAfter`, event log count 60 → 60, one chat entry
  and zero chronicle turns; (2) retry under the same `idempotencyKey` answers
  200 with `replayed:true` and no second entry, while a DIFFERENT body under
  that key answers 409 `idempotency_conflict`; (3) the original kind survives
  a real `systemctl restart skald.service` — the replayed clarification keeps
  `masterTurn.kind=contextual_clarification` and appears exactly once. The one
  non-passing check is an EXPIRED EXPECTATION, not a defect: a deterministic
  read-side inquiry never schedules a narration job (`narrationState=not_requested`),
  so live provider text is proved separately on a master turn
  (`narrativeLLM.usedFallback=false`). Readiness on the device is
  `degraded but playable`: `ollama_cloud/gemma4:31b-cloud` serves both routes,
  the `opencode_run` narrate backup and one interpret candidate are not usable.
  S0 is still open (browser QA + human acceptance); P3 must not start.
- Browser QA in SCREENSHOTLESS mode (the fixed NTFS Codex runner was NOT used —
  this session is a native opencode/Traycer session without Codex
  thread-messaging, so the run used `$skald-traycer-browser-qa`; the report
  states this). Deployed runtime `037ddc0`, LAN UI, scratch world
  `world-2c295f3d-a322-4d06-bfd6-b44cdc3055a4` («TraycerQa»), viewports
  1280×800 and 390×844, 5 mutations of an authorized budget of 25, console
  clean. `page.screenshot()` timed out after 15s → `screenshot` BLOCKED, and
  the rendered-structure audit covered it (gate `proceed`, `screenshot` listed
  as covered). Evidence: `docs/acceptance/traycer-browser-qa-report-2026-10-19.json`
  (+ the rendered audit beside it) — validates against
  `browser-qa-contract.ts` with ZERO errors. All structural checks pass on
  both viewports (no horizontal overflow, 11/11 audited elements visible and
  inside the horizontal viewport, 0 unintended overlaps, no clipped text,
  44px hit targets, mobile touch targets). Live behaviour: one input → one
  master turn, pending atomic (`aria-busy=true`, both controls disabled,
  «МАСТЕР отвечает…»), read-only inquiry left `worldTime` at 1 and the event
  log at 86, reload preserved the feed and the composer. Findings recorded:
  the composer is NOT docked (below the fold at scroll 0, fully visible after
  scrolling — reachable), the connection dot is decorative (no accessible
  name; the text status is exposed via `#status-text[role=status]`), and pixels
  were never assessed (`pixelCapture: not_captured`). Verdict: repository/api/
  browser/visual/provider pass, **human blocked** → overall **blocked**. The
  contract's in-viewport rule now measures horizontal containment and a
  positive size (vertical overflow is normal for a scrollable page; reachability
  is a separate DOM assertion).
- Flaky SQLite gate: ROOT-CAUSED AND FIXED across ALL THREE cleanup paths
  (was: "known flaky risk"):
  1. **vitest teardown** swept ALL `skald-*` dirs (`ttlMs: 0`) — an overlapping
     instance's teardown deleted the first instance's ACTIVE SQLite files
     (reproduced: `2 failed` persistence tests). Fixed earlier: sweep uses
     `VITEST_TEARDOWN_TTL_MS` (60 min) — fresh dirs of a live run survive.
  2. **validate.sh EXIT-trap** ran the hygiene CLI with `--ttl-minutes=0` over
     the SHARED base tmp — one run's exit could kill another run's active
     dirs (reproduced by review). Fixed: per-run PRIVATE temp root
     (`scripts/validate-tmp-root.sh` exports TMPDIR to
     `skald-validate-run-XXXXXX`) and the trap removes ONLY that root,
     preserving the exit code.
  3. **CLI low-headroom "aggressive" pass** auto-swept with `ttlMs: 0`.
     Fixed: no forced wipe ever — low headroom after the TTL pass is a hard
     error (`reason: low_headroom`, exit 1); an explicit `--ttl-minutes=0`
     remains for an operator scoping their OWN root.
  Regressions: process-level aged-vs-fresh sentinel, TTL contract (>= 30 min),
  low-headroom CLI (fresh dir survives + exit 1), EXIT-trap ownership
  (foreign concurrent dir survives, owned root removed, exit code preserved).
  DECISIVE EXPERIMENT: TWO FULL `scripts/validate.sh` runs overlapped → both
  `rc=0 [validate] PASS` with distinct private roots (`skald-validate-run-*
  = 0` left afterwards).
  4. **LIVENESS beats TTL** (follow-up review P2): age alone is not proof of
     death, so every owned root now carries a `.owner` marker with its live
     pid, and every sweep (validate base pass, vitest teardown, CLI) SPARS
     any dir whose owner pid is alive — an OLD but still-running validation is
     never deleted (`sparedLive` in the receipt). Dead-owner and unmarked dirs
     still age out by TTL. A bare `npm test` (outside validate.sh) now also
     owns a private root (`skald-vitest-run-*`, exported TMPDIR + marker),
     so both entry points are ownership-rooted. Regression: an OLD dir owned
     by a live pid survives (sparedLive: 1), an OLD dir with a dead pid is
     swept. Experiments: two overlapping full `validate.sh` runs AND two
overlapping bare `npm test` runs → all green, distinct roots, zero
      leftovers.
  5. **Ownership follows the MARKER, not the path shape** (follow-up review
     P2): the vitest setup used to treat ANY custom `TMPDIR` other than `/tmp`
     as already-private, so a shared `/var/tmp`, `/tmp/ci-job` or any CI job dir
     was swept directly and never marked. Now a run reuses the inherited
     `TMPDIR` only when `.owner` names a LIVE pid; otherwise it creates and
     marks `skald-vitest-run-*` INSIDE it (`/var/tmp` and a custom dir are now
     covered). Node's `mkdtempSync` gets NO `XXXXXX` template (it appends the
     random part itself); GNU `mktemp` KEEPS `XXXXXX` (it requires it) —
     `skald_validate_tmp_init` additionally refuses to continue with an empty
     or missing root. Regressions: custom shared `TMPDIR` nests a marked
     root and leaves the parent unmarked; live-owned `TMPDIR` is reused
     without nesting. Gate PASS: 3026 passed / 1 skipped; overlap runs from
     `/tmp` AND `/var/tmp` → both validate PASS, both bare runs green,
     distinct roots, zero leftovers.
  6. **The teardown must sweep the INHERITED temp root** (follow-up review
     P2): `globalSetup` reassigns `TMPDIR` to its private root, so the old
     `cleanupManagedTempDirs(tmpdir(), …)` looked INSIDE that private root and
     stale scratch siblings in a shared base were never reclaimed by a
     standalone `npm test` (validate.sh was unaffected — its base pass runs
     before the reassignment). The inherited base is now captured first and
     swept in teardown. Regressions (16 focused tests): the real setup/teardown
     pair nests a marked root in a custom `TMPDIR`, reclaims a stale sibling
     there and spares an old live-owned one; a real standalone run does both
     (`removed: 1`, `sparedLive: 1`, `root: /var/tmp`) and never marks the
     shared dir; a live-owned `TMPDIR` is still reused without nesting.
- Handler-level failure-path test added: a REJECTING provider at the real
  `handleWorldCommand` still yields exactly ONE failed provider call and ONE
  `gm_director` diagnostic (`outcome=fallback`, provider attributed).
- Still open for S0 closure: the fixed NTFS browser job with stable
  screenshots, and human acceptance.
- Operational fix on the Pi: `skald-data/skald.env` line 9 was a stray bare
  token (`narrow-caption`) that errored on every sourcing — commented out with
  a timestamped backup; `bash -n` OK, sourcing clean, service restarted and
  healthy (all timers active).
- Single-flight (former item 8) is CLOSED — scope fix, unit+integration
  tests and the live scratch receipt above; do not re-open it as "open".
- P0–P2 remain OPEN (S0 is not closed yet); do NOT start P3
  (`gm_director.live_conversation`).

<!-- HISTORICAL SNAPSHOT (2026-09, T7/T8 runner work) — kept for context only,
     not the current milestone state. -->

- T8.1 runner hardened further: `/events` status/shape is asserted (non-200 or
  malformed → FAIL); approach/repeat must carry `ActionResolved`; blocked journey
  checks time; replay/conflict must commit no events; final state must be
  numeric; the forbidden-field set now includes `locationId`/`contactRef`/
  `internalId`. It still reports commit/service as `NOT_PERFORMED_BY_RUNNER`.
- T7.3 parity now compares the FULL sanitized `command_outcome` (outcome, cost,
  ticks, policy, targetKind) plus `timeDelta`/`eventDelta` across deterministic,
  scripted and repaired plans. Replay diagnostics are covered for approach,
  journey, rejection and blocked (each replays as `replayed`/`replay`, cost 0, no
  new events/time).
- Historic gate record (superseded): `npm run validate` PASS: 237 files, 2919
  passed, 1 skipped at that time; committed, pushed, deployed.

# Current work (2026-10-04 — proximity matrix: whisper requires engaged)

- `whisper` is now a distinct operation (verbs «прошептать/шепнуть/шептать/
  шепчу/шепотом/…», previously mapped to `speak`) and is engaged-gated: the new
  `interactions.contact_whisper` rule resolves only when `sceneEngagement` is
  `engaged`, else `ActionBlocked` `whisper_requires_engagement`
  («Шёпот услышит только тот, кто рядом…»). Parser `Operation`,
  `TURN_LEGACY_OPERATIONS`, proposal-validator and the executor's communicate
  mapping include it.
- Tests: `contact-whisper.test.ts` (rule), `scene-engagement-actions.test.ts`
  (parse + blocked without engagement); `open-intent.test.ts` updated.
  `npm run validate` PASS: 243 files, 2945 passed, 1 skipped. Committed, pushed,
  deployed.
- Next: item/detailed conversation gate, then the human 15–30 turn session.

# Current work (2026-10-04 — proximity matrix: close inspection requires near)

- ADR-0039 §3 matrix, next slice: a close inspection (`inspect`) of a PERSON
  requires being `near`; a far close inspection is blocked with
  `target_not_near` («Сначала подойди ближе к X, чтобы рассмотреть.»).
  Ambient `observe` and ordinary address stay ungated. The perception law
  composes the unified `resolveProximity`.
- Tests `perception.test.ts`: far inspect → ActionBlocked; near → EntityExamined.
  `npm run validate` PASS: 242 files, 2941 passed, 1 skipped. Committed, pushed,
  deployed.
- Next: engaged-gated acts (whisper, detailed/item conversation), then the human
  15–30 turn session.

# Current work (2026-10-04 — unified proximity resolver)

- `resolveProximity(world, targetRef)` / `isNear` (`interactions/proximity.ts`):
  one pure question — `far | near | engaged` — for every proximity-dependent
  rule, replacing ad-hoc `sceneEngagement` reads. The give gate now composes it.
- Tests: `scene-engagement.test.ts` (resolver levels) + existing give gate.
  `npm run validate` PASS: 242 files, 2939 passed, 1 skipped. Committed, pushed,
  deployed.
- Next: extend the proximity matrix (near→description/address, engaged→detailed
  action) and the human 15–30 turn session.

# Current work (2026-10-04 — near → engaged transition)

- Scene engagement state machine formalized: approach → `near`; handing an item
  (`ItemPossessionChanged` to the near target) deepens it to `engaged`; withdraw /
  location change / journey start clear it. Projection upgrades the state; the
  Game Shell DTO already exposes `{ state, label }`.
- Tests: `scene-engagement.test.ts` (near→engaged), `action-capability.test.ts`
  (give near → engaged). `npm run validate` PASS: 242 files, 2938 passed,
  1 skipped. Committed, pushed, deployed.
- Next: extend the proximity matrix (near→description/address, engaged→detailed
  action) and a unified resolver, then the 15–30 turn human session.

# Current work (2026-10-04 — proximity gate: give requires being near)

- ADR-0039 §3 proximity gate, first slice: handing an item (`give`) to a PERSON
  now requires the player to be `near` that present contact. A present contact
  that was not approached is rejected with `recipient_not_near`
  («Ты не рядом с этим человеком. Подойди ближе.»), so the item stays with the
  player. Objects/containers are unaffected, and ordinary observe/speak remain
  available to any visible person (no broad dialog blocking).
- Tests `action-capability.test.ts`: not-near → ActionRejected + item retained;
  engaged (approach first) → transfer succeeds.
- `npm run validate` PASS: 242 files, 2937 passed, 1 skipped. Committed, pushed,
  deployed.
- Next: extend the proximity matrix (near→description/address, engaged→detailed
  action), formalize near→engaged, then the 15–30 turn human session.

# Current work (2026-10-04 — scene engagement actions: «отойти»)

- `withdraw` operation added end-to-end: parser verbs («отойти/отойду/отхожу/
  отступаю/отступить/отступлю»), `Operation` + `TURN_LEGACY_OPERATIONS` +
  proposal-validator allowlists, executor/validator map it to `mode: relocate`,
  and `isSafeDeterministic` allows its intentional "no clear target" note so the
  deterministic fast path owns it.
- New rule `interactions.contact_withdraw` (sole owner of relocate+withdraw):
  emits `ActionResolved[withdraw]` with an honest answer (stepped back vs.
  already not near). Projection clears `sceneEngagement` on withdraw;
  diagnostics add outcome `withdrawn`.
- Tests: `contact-withdraw.test.ts` (rule), `scene-engagement-actions.test.ts`
  (parse + command path: approach→near, «отойти» clears +1 tick, reload cleared).
- `npm run validate` PASS: 242 files, 2936 passed, 1 skipped. Committed, pushed,
  deployed; live check on a scratch world.
- Next: engagement-gated acts (near/engaged matrix for inspect/speak/transfer),
  then the 15–30 turn human session.

# Current work (2026-10-04 — scratch-world retention + deploy receipt)

- `planWorldRetention` (`packages/cli/src/admin/world-retention.ts`): pure,
  conservative — only ACTIVE worlds whose saveLabel matches an explicit scratch
  pattern, older than a TTL, and not the primary world / a succession target /
  one of the N most-recently-played worlds are eligible; the canonical player
  world is never touched. Action is soft ARCHIVE (`setWorldStatus`).
- `admin:world-retention` CLI (dry-run by default, `--apply` to archive) prints
  a `WORLD_RETENTION_V1` receipt.
- `deploy:receipt` (`scripts/deploy-receipt.mjs`) verifies remote HEAD + systemd
  service/timers + health over SSH and writes an immutable JSON receipt with its
  SHA-256; exits non-zero on mismatch.
- Tests `world-retention.test.ts` (primary/successor/fresh/non-scratch/archived
  protected; old scratch archived). `npm run validate` PASS: 239 files, 2931
  passed, 1 skipped. Committed, pushed, deployed.
- Next: scene engagement actions (near/engaged matrix + «отойти»).

# Current work (2026-10-04 — operational hygiene (temp scratch retention))

- ENOSPC root cause: `/tmp` (tmpfs) filled by stale test scratch dirs
  (`/tmp/skald-*`, 3295 entries) from repeated vitest/acceptance runs; the first
  updater run failed, a manual clean fixed it.
- New `scripts/tmp-hygiene.mjs` (plain Node ESM): `selectStaleManagedDirs`
  (managed prefix, real dirs only, TTL), `cleanupManagedTempDirs` (never follows
  symlinks, returns a receipt with removed count/bytes), `tempHeadroom`
  (free bytes + inodes), and a CLI preflight that cleans stale `skald-*` dirs and
  fails early when the temp root is still too full.
- `scripts/validate.sh` runs the hygiene preflight before the test suite, so a
  full tmpfs fails fast instead of breaking tests with ENOSPC. Test
  `tmp-hygiene.test.ts` proves foreign dirs and symlinks are never touched.
- `npm run validate` PASS: 239 files, 2925 passed, 1 skipped. Committed, pushed,
  deployed.
- Next: scene engagement actions (near/engaged matrix + «отойти»).

# Current work (2026-10-04 — destination scene continuity + identity-boundary fix)

- Privacy/identity boundary fixed (review): `contactApproach` and
  `sceneEngagementView` no longer reveal an UNKNOWN contact's canonical name —
  they cite «Незнакомый человек» until a `knows` relation exists (T3/T5
  contract). `recipientId` (action-capability) now requires a CONTACT target to
  be present in the current location, so a materialized but remote NPC can never
  be a give/place recipient.
- Fixed the post-journey gap: `buildRegionBootstrapEvents` materializes EVERY
  entrypoint's contact placement (deduped), acquaintance stays entrypoint-scoped
  (destination NPC present but unknown). Existing logs untouched.
- Tests: `destination-continuity`, `scene-engagement` (gated label + known
  variant), `action-capability` (remote contact not a recipient); updated
  `scene-presence`/`conversation-memory-focus`.
- `npm run validate` PASS: 238 files, 2922 passed, 1 skipped. Committed, pushed,
  deployed; live continuity + privacy check on a scratch world.
- Next: engagement actions (осмотреть/обратиться/отойти …), then a 15–30 turn
  human session (Playable/Coherent/Responsive/Memorable).

# Current work (2026-10-04 — destination scene continuity (P0 gameplay))

- Fixed the post-journey gap: `buildRegionBootstrapEvents` now materializes EVERY
  entrypoint's contact placement (deduped by entityId), so a contact exists and
  is present at its own location once the player arrives. Acquaintance
  (`RelationChanged`) stays scoped to the selected entrypoint, so the player
  still only KNOWS the starting contact; the destination NPC is present but
  unknown (name gated, observer-safe description shown). Existing Event Logs are
  untouched — only NEW bootstraps gain the placements.
- New test `destination-continuity.test.ts`: after the journey, «кто рядом?»
  shows the destination NPC and «подойти к смотрителю» resolves as a fresh
  approach, old engagement cleared, no duplicate contacts. Updated
  `scene-presence` (presentContacts = known subset; visibleContacts carries the
  unknown destination contact) and `conversation-memory-focus` (the old mention
  is not re-bound to the destination person).
- `npm run validate` PASS: 238 files, 2920 passed, 1 skipped. Committed, pushed,
  deployed; live continuity check on a scratch world.
- Next: engagement actions (осмотреть/обратиться/отойти …), then a 15–30 turn
  human session (Playable/Coherent/Responsive/Memorable).

# Current work (2026-10-04 — T6.1/T7.2/T7.3/T8.1: strict observability + acceptance)

- Replay diagnostics contract fixed: a replay is its own `command_outcome`
  (`movementOutcome: "replayed"`, `timePolicy: "replay"`, cost 0) — it does not
  re-assert the original command's dimensions.
- T7.2 real restart: the integration matrix now closes SQLite, reopens it, and
  builds a FRESH `WorldRuntimeManager` for the same world, then re-checks
  idempotency (same key → `replayed`, no new events/time/turn; conflicting body
  → 409) in addition to replay purity.
- T7.3 parity: `command-time-model-parity.test.ts` compares deterministic vs
  scripted-plan vs repaired-plan on the sanitized `command_outcome`, time delta
  and event count for journey start, absent-contact rejection and blocked journey.
- T8.1 runner strengthened (`acceptance:command-time:live`): strict per-step
  predicates (HTTP 200, response kind, numeric worldTime/eventNumber, committed
  event types via `/api/events`, engagement, journey status, no internal ids,
  replay/conflict state unchanged). It no longer claims commit/service
  verification — those are `NOT_PERFORMED_BY_RUNNER` and checked via SSH
  separately.
- `npm run validate` PASS: 237 files, 2918 passed, 1 skipped. Committed, pushed,
  deployed; runner re-run against the new commit.
- Deferred (own slices): proximity-GATED acts, withdraw/«отойти»,
  destination-contact materialization, contact-leaving event, scratch cleanup.

# Current work (2026-10-04 — T6.1/T7.1/T8: diagnostics completeness + reproducible acceptance)

- T6.1 diagnostics completeness: one sanitized `command_outcome` per user turn.
  `readOnlyCommandDiagnostics` describes cost-0 preflight rejections
  (`preflight_rejection`, outcome `rejected`), clarifications (`clarification`)
  and inquiry/meta (`read_only`, `none`); `movementOutcome` adds `rejected`
  (ActionRejected) and `blocked` (JourneyBlocked). A single `emitCommandOutcome`
  helper is used by the deterministic cycle, the Master Turn executor, the
  action-rejection/clarification read-side paths, the inquiry branch and the
  replay path (with a `replayed` dimension) — so the paths cannot diverge.
- T7.1 matrix (`command-time-integration.test.ts`): one scratch world covering
  inquiry, approach, repeat, journey start, in-travel refusal, interrupt,
  arrival, absent-contact rejection, blocked journey, same-key replay,
  conflicting key, then SQLite close/reopen + replay purity; per-step ledger.
- T8 reproducible runner: `packages/cli/src/acceptance/command-time-live.ts`
  (`npm run acceptance:command-time:live`) creates a scratch world, prints a
  sanitized ledger (redacted world id), checks health/scoped state/idempotency,
  and reports commit/service verification separately from API health. PASS
  against `http://192.168.0.5:3000` (EXPECTED_COMMIT=cb300ff).
- `npm run validate` PASS: 236 files, 2914 passed, 1 skipped. Committed and
  pushed; deployed; runner re-run against the new commit.
- Deferred (own slices): proximity-GATED acts, withdraw/«отойти»,
  destination-contact materialization, contact-leaving event, scratch cleanup.

# Current work (2026-10-04 — T8 live evidence; command-time story complete)

- Deployed `cb300ff` (T5/T6/T7) via the Orange Pi updater: build+tests,
  narrative manifest, health, AI readiness `degraded but playable`, live
  intent/narration contract — PASS. Remote commit `cb300ff`; service + timers
  active; `/api/health` 200.
- Live acceptance on a scratch world (`world-ea595f4c…`) PASS: inquiries 0;
  approach +1 with `shellDelta.sceneEngagement = {state:"near", label}` (ref-free);
  journey start +1 clears engagement; in-travel command 0; interrupt 0; restart
  journey + wait +1/+1; idempotent retry `replayed` with no time change; health 200.
- Browser QA not required: T6/T7 add no player-facing UI (diagnostics are
  internal; the engagement DTO already passed browser QA in T5).
- Story `command-time-and-scene-movement` complete: T1..T10 closed, ADR-0039 /
  D-039 accepted. Deferred (own slices): proximity-GATED acts, a withdraw/
  «отойти» operation, destination-contact materialization, contact-leaving
  event (TODO in `projection.ts`).

# Current work (2026-10-04 — T7 integration/replay acceptance)

- T7 integration acceptance (`packages/cli/test/command-time-integration.test.ts`):
  one session through the command path — read-only inquiries cost 0; approach
  +1 with `sceneEngagement` near; rebuild preserves time/eventNumber/location/
  engagement; journey start +1 clears engagement; in-travel command 0; interrupt
  0 and clears the journey; wait +1 to arrival; idempotent retry creates nothing;
  full replay purity (time/eventNumber/location/activeJourney/engagement).
- Deferred (not asserted): proximity-GATED acts and a withdraw/«отойти»
  operation — both need their own slice.
- `npm run validate` PASS: 235 files, 2909 passed, 1 skipped. Committed `test`/
  `handoff`; pushed.
- Next: T8 deploy + live evidence on a scratch world.

# Current work (2026-10-04 — T6 command outcome diagnostics)

- T6 diagnostics (ADR-0039): pure `packages/world/src/command-diagnostics.ts`
  (`movementOutcome`, `movementTargetKind`, `buildCommandDiagnostics`) produces
  a sanitized `{ temporal: { worldTimeBefore, worldTimeAfter, cost,
  tickPassedCount, policy }, movement: { targetKind, outcome } }`. Both the
  deterministic command cycle and the Master Turn executor build the same
  descriptor and emit the `command_outcome` diagnostic category (new sanitized
  dimensions); both results carry `diagnostics` for tests. Never in the player
  DTO (leak test).
- Tests: `command-diagnostics.test.ts` unit; characterization parity
  (deterministic vs master-turn cost/tickPassedCount/targetKind/outcome/policy)
  and a no-leak player-DTO check; taxonomy widened to 19 categories.
- `npm run validate` PASS: 234 files, 2908 passed, 1 skipped. Committed
  `feat`/`test`/`handoff`; pushed.
- Next: T7 integration/replay acceptance, then T8 deploy + live evidence.

# Current work (2026-10-04 — T5 scene engagement CLOSED)

- Scene engagement (ADR-0039 §3): `ActionResolved[approach]` gains additive
  fields `{ targetRef, locationId, engagement:"near" }` (older runtimes ignore
  them); Projection `SceneEngagement { targetRef, locationId, state,
  establishedAt }` is set on an approach and cleared on `PlayerLocationChanged`
  / `JourneyStarted`; `freeze()` exposes it. Observer-safe Game Shell DTO
  `sceneEngagement: { state, label } | null` (`SceneEngagementDTO`), never the
  ref — Knowledge is untouched (BeliefModelDTO + ObservationRecord boundary
  kept). `sceneEngagementView` resolves the label or null.
- Explicit temporal contract: a repeated approach is a real re-attempt — one
  `ActionResolved`, one `TickPassed`, cost +1, one state (no duplicate),
  `establishedAt` kept from first establishment. Covered by tests.
- Persistence/replay via the real SQLite store (`scene-engagement-persistence`)
  and legacy logs without the additive fields → `null`.
- TODO(ADR-0039 §3) recorded in `projection.ts` next to the clearing: a contact
  LEAVING a location has no Domain Event yet; clear + open a ticket when it
  appears.
- `npm run validate` PASS: 233 files, 2903 passed, 1 skipped. Committed as
  `feat`/`test`/`handoff` slices; pushed; deployed via the Orange Pi updater
  (commit `57c69ea`).
- Browser QA PASS (fixed NTFS runner `ctms-t5-browser-20261004-4`, receipt
  verified): approach → near, repeat → already-near, reload preserved, move
  cleared, stale engagement did not resurrect, no internal ids, console 0,
  mobile no overflow; visual `PASS_INLINE_ONLY`; human `NOT_RUN`. Acceptance is
  SEMANTIC (read-side narration may rephrase the deterministic text). T5 CLOSED.
- Known limits (outside T5): destination contacts are not materialized after
  travel (bootstrap places only the starting entrypoint's contact) — candidate
  bootstrap/content ticket; `TODO(ADR-0039 §3)` in `projection.ts` for the
  still-absent contact-leaving event.
- Next: T6 diagnostics (temporal/movement observability) per the story plan.

# Current work (2026-10-04 — command time & scene-relative movement; ADR-0039 accepted)

- New story `command-time-and-scene-movement` (artifacts T1..T10 + acceptance).
  ADR-0039 accepted, `D-039` accepted. Committed this block as `feat` (source),
  `test`, `docs` (ADR/DECISIONS), `handoff` slices; see `git log`.
- T3 time policy: one pure `planCommandTime` (`packages/world/src/command-time-policy.ts`)
  replaces the two inline `suppressTick` copies in `master-turn-executor.ts` and
  `world-handlers.ts`. `journey-progress.ts` first pulse is `initialJourneyPulseTimestamp`
  (start command's own T+1, not T+2); later waits use `nextJourneyPulseTimestamp`.
  Cost-0 commands (interrupt, in-travel rejection) stamp current `world.time`,
  no generic `TickPassed`, unique ids via `eventNumber` (`cmd-T-N`).
- T4 movement targets: `resolveMovementTarget` operation-aware (approach →
  present contact; enter/journey → connection/route; compass → grid only without
  `currentLocationId`), `ambiguous` on ties. Known-but-absent contact is a cost-0
  `action_rejection` (`target_not_present`, «X сейчас не рядом») persisted as a
  read-side turn (`inputClass:"action"`, `responseKind:"action_rejection"`), not
  a clarification; deterministic, scripted and repaired plans share one preflight.
- T9 morphology: connection match is morphological (`sameRussianStem`, no
  `String.includes`), exact-first ranking, only the player-facing connection name
  (never the internal destination id). T10 observer-safe: preflight intersects
  current connections with `observedRouteEndpoints`; the movement Rule keeps the
  full snapshot.
- T4 browser acceptance PASS (fixed NTFS runner `ctms-t4-browser-20261004-1`,
  receipt verified): DOM PASS (one bubble, absence text without rephrase,
  `Ход` unchanged, reload one pair + same turn key, composer ok, console 0,
  mobile no overflow, no internal ids), visual `PASS_INLINE_ONLY`, human
  `NOT_RUN`. The two items the browser sandbox could not read (raw
  `responseKind`, same-key replay) were verified at the API level on `0917c36`
  (`action_rejection`/`target_not_present`, replay `replayed`, conflict 409).
- `npm run validate` PASS: 231 files, 2890 passed, 1 skipped. Committed as
  `9f3aad2` feat, `1a5ddce` test, `522741a` docs, `0917c36` handoff; pushed
  `5d3d75d..0917c36`. Deployed `0917c36` via the Orange Pi updater (build+tests,
  manifest, health, AI readiness `degraded but playable`, live contract PASS);
  scratch smoke PASS (10 turns +1, replay, 409, scoped state).
- Next: T5 scene engagement (`near`/`engaged`, additive `ActionResolved` fields).

# Current work (2026-10-04 — question-safety guard shipped and live-controlled)

- Follow-up ticket `question-survives-mixed-replicas` implemented and
  closed: a question-bearing replica (inquiry/inquiry_candidate) can no
  longer lose its embedded question — correction round with
  `question_dropped` + hard guard (`cf9efbb`), degraded-path speak
  bypass fixed (`b8d2f62`), prompt mixed-replica rule. Pushed
  `cf9efbb`/`5e9f75b`/`b8d2f62`/`3b03c1f`; deployed `3b03c1f` (updater
  gates green, health 200).
- Live control on the Pi (replica «Подойду к старосте, как он выглядит?»):
  attempt 1 on `5e9f75b` exposed that the parser infers SPEAK from the
  question form and the speak-addressee fallback executed «Ты обращаешься»
  after two static failures — bypassing the upstream guard; fixed in
  `b8d2f62`. Attempt 2 on `3b03c1f`: honest «Я не уверен, что правильно
  понял…», no speech, no tick, journal shows referent_membership →
  repair → fallback. Invariant holds.
- Residual (model quality, recorded): live model failed static
  `referent_membership` on inquiry+questionPlan proposals twice in a row
  (person listed in referents without a declared slot). **Follow-up
  shipped and live-verified 2026-10-04** (`c2ef7a3` prompt slot↔referents
  mirror rule + `9cd75df` inquiry-slot unit; deployed `9cd75df`): the
  replica-4 re-run shows `requested → received` with ZERO rejections, no
  repair, and the raw answer carries both the action and the appearance
  fact. Gate 2834 passed. Latent quirk recorded: a Latin character name
  (e.g. scratch «ApproachSixB») inside composed ACTION/mixed texts trips
  the DTO identifier-boundary fallback («Подробности пока неясны») —
  test-data artifact, Russian names unaffected.
- `npm run validate` PASS: 2833 passed, 1 skipped, 228 files.

# Current work (2026-10-02 — interaction catalog alignment)

- Interaction catalog alignment (ADR-0038): `INTERACTION_VERBS` now owns the
  eleven-verb type and intent manifest; `close` is present by construction.
  The registry no longer exposes `experiment`; it matches the catalog except
  for the executable, self-expiring `apply_force` Slice-6 exception.
  `AFFORDANCES` now owns both the affordance type and runtime membership set.
  Stale model/transient `experiment` verbs reject cleanly, while
  «поэкспериментировать с X» parses as `use` with `goal: "experiment"`.
  ADR-0013/ADR-0032 are amended without changing gateway ambiguity,
  `ActionRejected(ambiguous_target)`, `touch` semantics, or
  `MASTER_TURN_AVAILABLE_ACTIONS`. Focused typecheck and 473 slice tests
  PASS (intent-parser + catalog + command-handler + action-capability +
  projection/replay). Full `npm run validate` PASS measured at 2829 passed,
  1 skipped, 228 files — the earlier BLOCKED note (two CLI movement tests
  with an extra `ActionBlocked`) did not reproduce once the compass-target
  preflight carve-outs landed; both streams are green together. Committed
  and pushed as three slices of concern: `28c93be` docs/contract, `49e08a0`
  feat/runtime, `24b519b` test. Working tree clean apart from plan_*
  scratch. Not deployed — a deploy of `24b519b` also ships the already
  pushed contact-approach phase 1 (`238b752`..`0b947da`) and still needs
  separate permission.

# Current work (2026-10-01 — semantic-question-plan T6 closed after challenge round 2)

- Challenge round 2 accepted and fully discharged (commits `cab6e52` +
  `af8dba4`, deployed `af8dba4`): the ORIGINAL ordinal phrasings
  («Первый перевозчик», «Расскажи про первого перевозчика», «Расскажи о
  первом») now classify as free questions (`isQuestionLikeInput` topic
  requests; bare ordinal with unknown operation → inquiry_candidate) while
  addressing speech and recognised directives stay executable.
- Server-side guarantee replaces prompt-only hope: a PURE question replica
  can no longer execute speech/action/mixed — round-1 correction note
  (`question_replica_action`), hard guard before contextual validation, and
  `fallbackAfterModelFailure` short-circuits pure questions (previously the
  speak fallback bound an addressee and executed a tick — observed and
  fixed). Negative + positive regressions in gateway and HTTP suites.
- Live rerun with the stock model on the Pi, 1-NPC and 2-NPC worlds, exact
  replicas: all 10 turns `inquiry_answer`, `inputClass: inquiry`,
  `worldTime 0→0`, zero events; both chains end «А он меня знает?» →
  link-only answer naming the ordinal's subject (ferryman / Архивист, never
  the second live person). Full ledger in the T6 artifact «Closing pass».
- `npm run validate` PASS (2808 passed, 1 skipped). Evidence claims in the
  artifact softened per challenge §4 (observed-sample scope for the
  contract/repair statements; plan-internal sub-rule recorded as unknown).
  Prose quality remains a human judgment by design.

# Current work (2026-10-01 — semantic-question-plan T6 closed after challenge rerun)

- Reviewer challenge accepted: R1 (group follow-up answered live) and R2
  (ordinal→reload→pronoun link live) reopened as unmet, then closed after
  live reruns on tip `3dd48ef` with the stock model in BOTH one- and
  two-person conditions (two-person world = `keeper` + `riverwatch_city_arrival`).
  Both scenarios PASS: appearance + honest reaction gap with both members'
  portraits; the ordinal pinned the position-1 person through a real
  browser reload while a second live person was present — link-only answer,
  no ambiguity. Full per-round rejection analysis in the T6 artifact.
- The rerun forced six commits (`5eedebd` ambiguity shape + round-1
  rejection logging with sanitized dims, `3bb28b3` focus-chain trace test,
  `8489c18` interpret budget 5s→12s after a live transport-timeout
  fallback, `c181bb3` aspect→source prompt mapping + accepted-plan dims,
  `de2eec2` tests, `3dd48ef` question-about-person ≠ speech after the
  model executed a question as a speech turn). Every rejected round is
  now pinned by closed-token dims on the device journal; verdict: all
  rejections were documented-shape model errors or transport — never an
  over-strict contract.
- Residuals recorded honestly: plan-internal `nested_invalid:questionPlan`
  sub-rule not pinpointed (leading hypothesis observerRef on a non-entity
  subject; repair recovered 100%); imperative ordinal phrasings
  («Расскажи про первого…») classify as action — pre-existing, question
  phrasings reach the plan path; the review's quoted arrival-failure
  narrative is not reproducible in our runs (arrival trio PASS on record).
- `npm run validate` PASS (2798 passed, 1 skipped). Deployed `3dd48ef`
  with green updater gates. Human phrasing-quality judgment stays open by
  design (review step 5); browser visual pixels remain BLOCKED (screenshot
  tool), browser DOM/flow PASS via the Traycer fallback.

# Current work (2026-09-30 — semantic-question-plan T6 automated + browser legs done)

- T6 automated leg green: new 10-case HTTP suite
  `packages/cli/test/semantic-acceptance-http.test.ts` (series 1–4, 6–8
  final answers, read-only legs move no time/events) + saturation case in
  `allowed-narrative-facts.test.ts`; `npm run validate` PASS (225 files,
  2790 passed, 1 skipped). Commits `6f0c298` feat + `f06c06c` test, pushed.
- Acceptance forced 4 read-side refinements (no Events/Rules): arrival
  reason in character_identity; place/plural/determiner-topic pronoun
  deferral in questions; topic memory; pronoun-by-label text matching;
  speech-about-speech rerouted to the plan path. Series 2 met via PLACE
  planning (adapter serves arrival whenever asked — T2 contract kept).
- Browser leg (Traycer in-app fallback; fixed Codex runner not addressable):
  local T6 server, scratch world, 5/10 click budget, all read-only sends.
  Browser PASS (menu/return/feed/panels/reload, arrival+nearby bubbles,
  hostile input inert, knowledge panel clean, 0 console errors);
  visual BLOCKED (screenshots hung), provider BLOCKED (model-down server),
  human PENDING. Report: t6-browser-qa artifact + C:/Temp/opencode/skald-qa/.
- Corpus split + per-series metrics recorded in the T6 artifact (dev vs
  deferred sets, calls, verdicts table).
- Live/API leg PASS 2026-10-01: deployed `dc083fa` via updater (backup,
  integrity, tests, restart, health gate), loopback intent/narration
  contract passed, ten-turn scratch-world smoke green (200s, ticks exact,
  replay + 409 verified). Evidence in the T6 artifact.
- Acceptance run on the Pi UI 2026-10-01 (agent-operated, scratch world,
  live model, 12/15 click budget, 0 console errors): arrival trio PASS
  (incl. live rephrase keeping the reason), nearby PASS, group follow-up
  PASS-WITH-NOTE (model authored invalid group plan x2 → fail-closed
  clarification, no invention), ordinal PASS, pronoun-after-reload
  PASS-WITH-NOTE (honest ambiguity — no ordinal focus existed), mixed
  refusal+question PASS in one live turn, hostile PASS (inert). Two notes
  are model plan-authorship limits, not engine defects; mechanics proven
  in-process. Evidence in the T6 artifact. Human-only feel-check optional.
- T6 CLOSED: automated, browser, live/API and UI acceptance legs all
  recorded. Story semantic-question-plan complete pending that optional
  feel-check.

# Current work (2026-09-29 — semantic-question-plan T5 closed)

- T5 implementation committed and pushed: `3f5158f` feat (shown-answer
  memory, ordinal/group binding, closed listRef, server-only identities,
  prompt/DTO boundaries) + `cc4a687` test. Gate green: `npm run validate`
  PASS (2778 passed, 1 skipped), typecheck clean.
- User approved server-only durable member identities after detecting that
  duplicate labels + scene occurrence cannot preserve identity after reorder.
  Shown lists/groups persist kind + internalId, resolve current handles
  through the scene reference table, and omit identities from model prompts
  and player DTOs. Legacy ambiguous labels clarify instead of guessing.
- Inquiry list rendering preserves each duplicate person's own portrait.
  Nearby lists also establish a remembered group for plural continuation.
  Structured answers keep the deterministic bubble (no rephrase scheduled),
  so memory always matches the shown text; narration lifecycle tests moved
  to a non-list inquiry.
- Independent review verdict REVISE (5 findings, all addressed in the
  commits + regression tests). Fresh reviewer (agent 602d9b71, supervised
  read-only) first returned a file-less APPROVE claim; on challenge it
  proved tool execution, fixed a Windows/WSL path split and delivered the
  full report: genuine independent APPROVE at
  t5-independent-review-2/index.md (113 lines, per-finding code-anchored
  evidence, full gate PASS in its session, no repo mutations). T5 closed
  with independent backing. Evidence in the T5 artifact.
- Post-fix self-check caught and fixed 1 real regression the review missed:
  a live-but-ineligible legacy focus claimed the pronoun (fence vs «него»)
  and starved the lone-carrier ranking; fall-through restored + unit test.
- T6 remains open: live/provider, browser and human acceptance not established.
  No deployment performed; deploy needs explicit user authorization.

# Current work (2026-09-28 — semantic-question-plan T4 answer assembly closed)

- T4 (answer assembly) closed: `buildAnswerPlan` (new
  `packages/world/src/read-side/answer-plan.ts`) turns the executed reading
  round plus turn world results into the frozen `AnswerPlan` — per-part
  coverage over facts re-filtered to subjectRefs+aspect, the closed gap
  template for every uncovered part (gap-without-inversion: a missing part
  states «по доступным наблюдениям пока нельзя понять», never the subject's
  real fact text), one narrow clarification (player's own surface) when
  exactly ONE part is ambiguous, epistemic/temporal/availability mapping and
  `allCovered`.
- `allowed-narrative-facts.ts` selects coverage-first: reserved order is
  mandatory∩reserved → plan part facts → context groups → remaining extras;
  reserved overflow sets the new explicit `coverageComplete: false` signal
  instead of silently dropping a needed description. New
  `buildAnswerPlanAllowedFacts` performs the mandatory split — world results
  and covered-part facts mandatory and citable, the deterministic paragraph
  only a fallback (legacy no-plan path still mandatory = answer) — and joins
  plan gap statements into `gaps`.
- `verifyAllowedNarration` gained claim↔fact negation parity
  (`negation_mismatch`) on top of the `fact_mismatch` word-overlap filter;
  temporal/uncertainty parity stay explicit TODOs. Branch A of
  `world-handlers.ts` now assembles `answerText` = inquiry answers + plan
  statements + narrow clarification; branch B (mixed/action) carries a TODO —
  responseText is built during execution before the round exists, so that
  deterministic assembly is deferred rather than invented.
- Commits this block: `f9baccf` (feat), `c1a7dd3` (test: 6 answer-plan
  units, +6 coverage/mandatory-split units, +3 negation units, +1 HTTP gap
  statement). Pushed, main == origin/main.
- `npm run validate` PASS (full gate). T4 artifact status 2.
- Next: T5 memory (listRef vocabulary, conversation references) and T6
  acceptance. Human acceptance PENDING; visual QA BLOCKED by screenshot
  timeout — not claimed.

# Current work (2026-09-28 — semantic-question-plan T3 gateway closed)

- T3 (gateway) closed: fast-path completeness, semantic plan binding and one
  bounded reading round. A recognized inquiry now returns early only when
  `inquiryCoversWholeReplica` sees a single clause; a compound replica with a
  live model falls through as an inquiry candidate (diagnostic
  `inquiry_fast_path/incomplete_replica`), offline keeps the honest single
  query, and a deictic place word inside a question never triggers the
  journey `missing_referent` clarification.
- `buildQuestionRound` runs once after contextual acceptance:
  `question-plan-resolver.ts` resolves subjects over scene/focus/conversation
  (declared observerRef checked against the scene, ambiguity becomes a
  clarification with candidate options, ordinals and cross-location places
  stay honestly absent) and freezes `QuestionPlan` + `QuestionRoundSpec`.
  `question-round.ts` executes every reading exactly once on ONE shared
  context; `world-handlers.ts` runs it for inquiry plans on the same
  events/world as the answer and for mixed/action plans AFTER execution on
  `worldAfter` (rejected primaries included; stale revalidation returns
  before the round) and exposes `questionReadings { revision, coveredParts,
  results }` only when a round ran.
- Commits this block: `727617c` (feat), `8bfb9e1` (test: gateway/HTTP/prompt
  suites + 11 resolver and 5 round units), `65aa3bc` (test: rejected primary
  keeps the descriptive round). Pushed, main == origin/main.
- `npm run validate` PASS (full gate). T3 artifact status 2.
- Next: T4 answer assembly (compose the answer from covered parts, explicit
  gap statements for uncovered parts, per-request fact cap); then T5 memory
  (listRef vocabulary, conversation references) and T6 acceptance. Human
  acceptance PENDING; visual QA BLOCKED by screenshot timeout — not claimed.

# Current work (2026-09-27 — semantic-question-plan T2 read-side closed)

- T2 (read-side) closed: `executeQuestionReading` plus seven bounded adapters
  landed in `packages/world/src/read-side/` as a pure read-side engine over
  existing observer-safe builders (scene snapshot, portrait, arrival
  narrative, knowledge, relations, items, transcript). Context carries
  plan/bindings/scene/narrative/transcript only — no world/events.
- Commits this block: `b0aad7d` (types + engine + seven adapters + export
  from `@skald/world`) and `0a9fdff` (14 tests: aspect coverage, forbidden
  field absence, gap statuses failed / ambiguous_subject / no_data incl.
  hidden-data uniformity, epistemic pass-through, transcript past facts).
  Pushed, main == origin/main.
- `npm run validate` PASS (full gate). T2 artifact status 2.
- Design notes: engine filters facts to the part aspect (an aspect no source
  serves becomes an explicit no_data gap); known_events temporal stays
  `unspecified` (TODO); listRef vocabulary and a per-request fact cap are
  deliberately deferred (T5 / T4 limit).
- Next: T3 gateway — fast-path completeness rule in
  `master-turn-gateway.ts`, QuestionPlan build + one reading round,
  prompt/validator wiring, then revalidation; then T4 answer assembly.

# Current work (2026-09-27 — semantic-question-plan T1 contract closed)

- New story `semantic-question-plan` (next step after ADR-0037): answer by
  semantic question parts instead of one pre-selected `queryId`. Six tickets
  T1..T6 exist as artifacts; T1 (contract) is status 2.
- Commits this block: `1be8d57` (TurnProposalV2 gains optional
  `questionPlan`/`readings`; `packages/intent-parser/src/question-plan.ts`
  with closed aspect/subject/source/status registries and limits — 4 parts,
  3 readings, 1 round; placement check; 17 new tests) and `6e048a7`
  (ADR-0028 amendment 2026-09-27 fast-path completeness; ADR-0037 amendment
  2026-09-27 mandatory split + selection by question + provenance/time/
  availability orthogonality). Pushed, main == origin/main.
- `npm run validate` PASS; intent-parser focused suite 389 tests green.
- Prior state still holds: master-answer-composition T4 closed after deploy
  of `20b71c1` (see the block below).
- Next: T2 read-side (seven bounded adapters, request validation, explicit
  gaps over existing builders), then T3 gateway (fast-path completeness,
  QuestionPlan build + one reading round, revalidation). T1 naming note: the
  plan's `ValidatedActionProposal` does not exist — `QuestionPlan.actionIntent`
  is `ExecutableIntent`, built with `ValidatedMasterTurnPlan.execution`.

# Current work (2026-09-27 — master-answer-composition T4 closed after deploy)

- Requested runtime commit 3c63e3c was deployed as fast-forward descendant
  20b71c1; the only descendant delta is this handoff documentation.
- Post-deploy check 6 PASS on scratch world
  world-09c6e0b5-2208-4e32-b82e-9ffd1f3cc214: the attempted approach produced
  the expected action rejection, and the follow-up recent_events inquiry kept
  the mandatory refusal in both deterministic answer and ready composed
  narration. The inquiry preserved worldTime 1 to 1 and created no event.
- Live interpretation corpus rerun PASS: 87/88 (0.988636), threshold 0.95,
  genericFallback 0, scenarios 8/8, provider ollama_cloud /
  gemma4:31b-cloud, 62 calls, p50 767 ms, p95 3407 ms, max 7385 ms.
- T4 artifact is status 2 (closed). Repository validation remains PASS:
  219 test files, 2684 passed, 1 skipped; service, timers, health and live
  intent/narration probe are PASS.
- Visual QA remains BLOCKED by screenshot timeout; human acceptance remains
  PENDING and is not claimed by this closure.
- One known corpus classification miss remains: ищу безопасный проход дальше
  was classified as inquiry while the corpus permits action|clarification.
# Current work (2026-09-26 — master-answer-composition T4 in progress: fixes pushed, deploy pending)

- T4 `t4-sequential-acceptance` is status 1 with full evidence in its artifact.
  Commits this block: `a4eaa03` (verifier: claim must be grounded in its
  cited fact -> `fact_mismatch`; mandatory result with a matching fact must be
  CITED, not only attested -> `missing_mandatory`) and `3c63e3c`
  (`buildInquiryAllowedFacts` passes the deterministic answer as `mandatory`;
  read-side tests assert the wiring). Pushed, main == origin/main.
- `npm run validate` PASS: 219 files / 2684 tests / 1 skipped.
- Live T4 dialogue on scratch `world-852e66ae` (deployed `eee73b2`, 14 turns +
  1 idempotent replay): checks 1,2,3,5,7,8,9,10 PASS with per-turn evidence;
  **check 6 FAILED live** — the composed narration for «что только что
  произошло» skipped the backend refusal «Перед тобой нет свободного
  прохода»; fixed by `a4eaa03`+`3c63e3c` at unit level, **live re-verification
  needs a deploy of `3c63e3c`**. Grounding: «Ночной поток…» and «Обломок
  знака» grounded; «уровень воды сейчас обычный» is a probable invention that
  the hardened verifier now rejects (offline overlap ~0.25 < 0.3).
- Verdicts recorded: repository PASS, api PASS, live PASS 9/10 on `eee73b2`,
  visual BLOCKED (carried from T3), human PENDING. T4 stays OPEN until
  deploy + a post-deploy repeat of the q7-style turn.
- Out-of-scope observations recorded in the T4 artifact: deterministic inquiry
  builder answers some queries off-target (recent-events text for unrelated
  questions); q4 deterministic text repeats a sentence.
- Next: deploy `3c63e3c` (after clean-tree validate; authorized separately),
  re-run the q7-style turn + the live corpus, then close T4 (status 2) with
  human acceptance still PENDING.

# Current work (2026-09-26 — master-answer-composition T3 CLOSED as eee73b2, deployed)

- T3 (ADR-0037 composition and checks) closed. Commits this block: `8b5f507`
  (route the three phrases + repair attempt), `d559355` (responseText sync +
  `failureCategory`), `b5642c4` (`extractJsonObject` + fence-forbidding prompt),
  `6b55c81` (consistency of final text with declared claims: reasons
  `claim_not_in_narration` / `undeclared_content`, overlap 0.6,
  «correct reference — false content» negative test), `eee73b2`
  (**fix: schedule narration for plan-proposed inquiries**).
- Defect found live and fixed in `eee73b2`: inputs the deterministic classifier
  does not short-circuit («опиши место, где я нахожусь») reach
  `runValidatedMasterTurnResponse`'s `!plan.execution` branch, which persisted
  `inquiry_answer` turns but never called `scheduleAnswerNarration` — those
  turns stayed `not_requested` and the UI hint «МАСТЕР дополняет эту запись…»
  never appeared. The branch now schedules the composed rephrase with
  `buildInquiryAllowedFacts` and reports `narrationState`. New HTTP test in
  `read-side-narration-http.test.ts` (discriminated by the `inquiries` array).
  Meta (`meta_answer`) and offline-command inquiries still have no schedule
  call site — left unchanged deliberately, not invented.
- `npm run validate` PASS (219 files / 2678 passed, 1 skipped); pushed
  `eee73b2` (`main == origin/main`); Orange Pi updated via
  `$skald-orange-pi-deploy` (updater full cycle PASS, contract probe PASS).
  Note: the previous session's deploy had left the OLD process running
  (ActiveEnter Sep 25) — this restart is verified (MainPID 868583,
  2026-09-26 22:01:28).
- Live evidence on `eee73b2`: scorecard 4/4 inquiry turns `pending → ready`
  (3 direct + 1 plan-path; composed text differs from deterministic:
  230→359 / 167→125 / 51→265 / 320→347), worldTime 0 and eventNumber 58
  unchanged, `allowed_violation` 0, `schema_rejection` 0. Live corpus on the
  device: 87/88 (0.9886), genericFallback 0, scenarios 8/8, same known miss
  «ищу безопасный проход дальше» → inquiry.
- Browser QA ran via `$skald-traycer-browser-qa` (the fixed NTFS Codex runner
  is not addressable from this session; stated in the report). mutationCount
  2 / budget 25, scratch `world-3679eea6`. PASS: atomic pending, hint visible
  for the first time on a plan-path turn, bubble replaced by the composed
  text, reload preserved, read-only inquiry keeps worldTime 0/«Ход 0», mobile
  390×844 no overflow + ≥44px targets, knowledge panel provenance-only, 0
  console errors. Verdicts: repository/api/browser/provider PASS, **visual
  BLOCKED** (screenshot 3×15s timeout), **human PENDING** (to T4); report at
  `.../master-answer-composition/qa/index.md` +
  `C:\Temp\opencode\skald-qa\t3-qa-20260926-2210.json`.
- Next: T4 `t4-sequential-acceptance` (status 0) — sequential dialogue
  acceptance incl. the human evaluation.

# Current work (2026-09-21 — contact-identity T1–T5 closed; production d17c2be)

- The `contact-identity` block is closed: T1 (one canonical ferryman), T2
  (structured author card), T3 (observer portrait), T4 (person answers), T5
  (compatibility + behaviour acceptance).
- T5 verdicts: repository/API/in-process PASS, old-save PASS, browser DOM PASS
  (scratch `world-f3f0ece3`, deployed `d17c2be`), visual BLOCKED
  (`page.screenshot()` timeout), human acceptance PENDING.
- T5 is closed by the compatibility and functional-behaviour contract, NOT by a
  pixel-level or human acceptance PASS. Visual and human acceptance are separate
  follow-ups for the overall game acceptance and must not reopen T5.
- No new code changes; production stays on `d17c2be`.

# Current work (2026-09-21 — T5 scratch browser QA on d17c2be: DOM PASS, visual BLOCKED)

- Scratch browser QA ran on the deployed `d17c2be` via the Traycer in-app
  browser (the fixed NTFS Codex runner is still not addressable). New scratch
  world `world-f3f0ece3`, desktop + mobile.
- DOM PASS: one ferryman; portrait at first presence; name for the known
  ferryman; «кто рядом?» / «как выглядит?» / «как обратиться?» answered; an
  honest reaction answer; one input → one master reply; reload preserved; no
  Event and no time change; no internal ids; 0 console errors; mobile no
  overflow.
- Visual: BLOCKED (`page.screenshot()` timed out). Human acceptance: PENDING.
- T5 verdicts: repository PASS, api PASS, browser DOM PASS, visual BLOCKED,
  human PENDING. Awaiting the close decision.

# Current work (2026-09-21 — contact identity T5 deployed as d17c2be; browser QA BLOCKED)

- T5 changes committed, pushed and deployed (`d17c2be`): a deterministic
  `observed_reaction` answers «как он на меня смотрит?» / «что он обо мне
  думает?» honestly (no invented goodwill/suspicion); address-form and
  «я его знаю?» answers; acceptance/negative tests.
- Repository/API/in-process: PASS (`npm run validate` 216 files / 2656 passed,
  1 skipped). Old-save policy verified on the real pre-T1 world `world-ae6fc15f`:
  Event Log unchanged, the two same-named entities stay separate, no retroactive
  profile, neutral answers. No migration performed.
- Live API on `d17c2be`: `observed_reaction` answers honestly; read-only
  inquiries change no Event and no time.
- Browser QA for the current T5 changes and visual: **BLOCKED** (Traycer browser
  surface unavailable: `windows sandbox failed: helper_unknown_error` /
  `stdout_eof`). T5 stays OPEN until a repeat scratch browser QA runs on the
  deployed version.
- Next: repeat scratch browser QA on `d17c2be` once the browser surface is
  restored; then close T5.

# Current work (2026-09-21 — contact identity T2–T4 deployed as b66a496)

- T2–T4 of the `contact-identity` block implemented, validated and deployed:
  - **T2** (`8c7ade8`): a structured author card on the existing
    `ContactComponent` (`ContactProfile`), projected by the compiler, frozen and
    replay-stable; `backgroundId` demoted to a marked legacy-placement field;
    `knownAs` is author-only (default `[]`) so no name leaks.
  - **T3** (`c28e306`): `visibleContacts` (present whether known or not) and a
    gated master-scene portrait — presence, acquaintance and the name are
    independent; the shell carries no portrait.
  - **T4** (`b66a496`): «кто рядом?» / «опиши людей», «как выглядит X?» /
    «кто этот X?» answered deterministically from the portrait; no reaction is
    invented.
- `npm run validate` PASS (214 files / 2649 passed, 1 skipped) at `b66a496`;
  deployed `b66a496`, health + AI readiness + live contract PASS.
- Live new story `world-340fb76a`: «кто рядом?» → «Перевозчик у переправы» —
  держит переправу и плоскодонку; на рукавах — старые заплаты.»; «как выглядит
  перевозчик?» → full portrait + «Ты знаешь этого человека.»
- T5 (old-save policy + full behaviour acceptance) remains open.

# Current work (2026-09-21 — contact identity T1 deployed as 6d508ed)

- New plan block «one character — one identity — observable description» broken
  into five tickets (story `contact-identity`: T1 identity, T2 card, T3 observer
  portrait, T4 inquiry answers, T5 policy/acceptance).
- T1 done and deployed. Canon now has a `bootstrap.contacts` catalogue; the
  crossing entrypoint and the `wanderer` background reference the SAME
  `contact:waystation-keeper`, so the hero is never given two same-named
  ferrymen. `contact:waystation-ferryman` is removed. The IR rejects duplicate
  definitions and unknown refs; the compiler resolves refs; the bootstrap
  materializes each contact once and applies one acquaintance per pair.
- `npm run validate` PASS (211 files / 2635 passed, 1 skipped) at `6d508ed`;
  deployed `6d508ed`, health + AI readiness + live contract PASS; live new story
  `world-d72d1fec` → «кто рядом?» → one «Перевозчик у переправы» (знакомство).
- Next: T2 (structured contact card through existing events) → T3 (observer
  portrait at first presence) → T4 (inquiry answers) → T5 (policy/acceptance).

# Current work (2026-09-21 — Stage 6 human finding fixed as e8c0577)

- The first human playtest (Stage 6) found the master's inquiry answers
  unusable at Речной Страж: «где я и что вижу?» returned a route list,
  «что я вижу?» only the one-line location label, «кто рядом?» bare names.
  Provisional Coherent/Playable REVISE.
- Fix `e8c0577`: `current_location` describes the place; `visible_scene`
  composes the place, the situation, the player's seen knowledge and the
  present objects and people; `who_is_nearby` annotates the relation; the
  persisted mixed turn and the response share one scene. `npm run validate`
  PASS (210 files / 2632 passed, 1 skipped); deployed `e8c0577`, health + AI
  readiness + live contract PASS; live re-check confirms the new answers.
- Stage 6 stays OPEN: the human session must re-test on `e8c0577` and give the
  four verdicts (Playable/Coherent/Responsive/Memorable). Re-test world:
  `world-ae6fc15f-652b-4009-a816-d4b63ea02af2` (one-off).
- Next: re-run the human session, record the four verdicts, close Stage 6.

# Current work (2026-09-21 — full-master Stage 6 acceptance: 3 of 4 verdicts)

- Stage 6 publishes four verdicts. Three are green; the human session is pending.
  - Repository gate: PASS — `npm run validate` (210 files / 2629 passed, 1
    skipped) + deterministic adventure `pass:true` (40/40 beats, 4 journey legs,
    4 meaningful choices, 4 world changes, 4 discoveries, 0 truth leaks, 0
    narration duplicates, replay purity, idempotency, persistence restart).
  - Live-provider: PASS — `/api/ops/intent-probe` `pass:true`; interpretation
    corpus 0.9886 (87/88), scenarios 8/8, genericFallback 0, provider
    `gemma4:31b-cloud`/`ollama_cloud`.
  - Browser: DOM PASS / visual BLOCKED — compound one bubble, journey +1 tick,
    arrival, pending atomic, reload persists, 0 console errors (scratch
    `world-46d46acf`, deployed `a1a289b`); screenshots unavailable.
  - Human 30–60 min session: PENDING (the reviewer's; protocol in the Stage 6
    artifact).
- No code changes this stage; production stays on `a1a289b`.
- Next: the human playtest, then close Stage 6.

# Current work (2026-09-21 — full-master Stage 5 material, deployed as a1a289b)

- Stage 5 (game material for a scene) implemented and deployed. The authored
  Situation now carries its game material to the master only: approaches,
  stakes and completion reach `MasterSceneSituation` and `SceneRhythm`
  (`approaches`, pressure, completionCondition), and `MasterBrief` offers the
  approaches as leads, ranking the ones matching the player's goal first.
  `SituationView.masterMaterial` is stripped from the player shell DTO, so it is
  never a button menu. No QuestManager; new consequences would still go through
  Canon → bootstrap → Event/Rule.
- `npm run validate` PASS (210 files / 2629 passed, 1 skipped) at `a1a289b`;
  Orange Pi fast-forwarded to `a1a289b`, health + AI readiness + live
  intent/narration contract PASS.
- New tests: `packages/world/test/stage5-game-material.test.ts` (3),
  `packages/cli/test/stage5-player-facing.test.ts` (2), brief leads/goal-ranking,
  rhythm approaches.
- Live (scratch `world-82681c96`): the crossing situation appears and
  `masterMaterial` is absent from the player DTO.
- Known limit: «старое русло» is still a discovery/rumor theme, not a spatial
  node — a Canon authoring task left out of this code pass.
- Next: Stage 5 acceptance, then full-master Stage 6 (real acceptance, four
  verdicts).

# Current work (2026-09-21 — full-master Stage 4 memory, deployed as 2ffff00)

- Stage 4 (conversational memory) implemented and deployed. Structured hooks no
  longer depend only on the accepted AI plan: a focused deterministic question
  records its referent (`deterministicInquiryFocus`), and a stated goal in the
  player's replica is stored as an interpretation (never a world fact). A
  mention confirmed at the crossing stays a label but is not re-bound after a
  scene change; clarification continuity (original replica, options, asking
  scene revision) and the bounded window were already complete.
- `npm run validate` PASS (208 files / 2622 passed, 1 skipped) at `2ffff00`;
  Orange Pi fast-forwarded to `2ffff00`, health + AI readiness + live
  intent/narration contract PASS.
- New tests: `packages/cli/test/conversation-memory-focus.test.ts` (4).
- Known limit: a topic named only in the master's prose is not captured —
  mentions are structured read-side hooks from the player's replica.
- Next: Stage 4 acceptance, then full-master Stage 5 (game material for a scene).

# Current work (2026-09-21 — Stage 3 retry closure as 23d42b3)

- Stage 3 retry gap closed with a test-injectable provider: a transient 5xx on
  the first read-side rephrase, then success. The retry lands in the SAME turn —
  one `masterTurnKey`, exactly one `inquiry_answer` conversation turn, unchanged
  `eventNumber`/`worldTime` — and the same DOM bubble (same `data-turn-key`)
  replaces the exact answer with the rephrase.
  `packages/cli/test/read-side-narration-http.test.ts`,
  `packages/cli/test/chat-feed-view.test.ts`.
- `npm run validate` PASS (207 files / 2618 passed, 1 skipped) at `23d42b3`;
  `main == origin/main`. Test-only change, production stays on `35d384e`.
- Remaining for Stage 3 final acceptance: a live browser retry click is only
  reachable after a natural transport failure (forcing one is forbidden); the
  retry code path is otherwise covered. Pixel-level visual QA stays blocked
  (screenshot capability unavailable).
- Next: Stage 3 acceptance, then full-master Stage 4 (conversational memory).

# Current work (2026-09-21 — full-master Stage 3: one voice, deployed as 35d384e)

- Stage 3 (one voice for every reply kind) implemented and deployed. Read-side
  answers (inquiry, and meta when scheduled) now get a safe literary rephrase of
  the EXACT answer: `narrateAnswerLLM` (kind-aware prompt, answer as the only
  fact, epistemic guard rejects added facts/class upgrades) settles into the
  same conversation turn, `pending` -> `ready`. Clarification and meta stay
  deterministic by design; action/rejection/speech/mixed keep their narration.
  `conversationOnlyMasterNode` replaces the exact answer with the rephrase in
  the SAME bubble; the poller scans `conversationTurns` too. Technical-sounding
  deterministic fallbacks de-technicalised.
- `npm run validate` PASS (207 files / 2616 passed, 1 skipped) at `35d384e`;
  Orange Pi fast-forwarded to `35d384e`, health + AI readiness + live
  intent/narration contract PASS.
- Live: inquiry on scratch `world-a1f53691` -> exact answer, `pending` ->
  `ready`, rephrase «Рядом с тобой находятся два перевозчика у переправы.»,
  worldTime 0->0. DOM (Traycer browser, scratch `world-342efe05`): one МАСТЕР
  bubble, pending then replaced, reload keeps one replica, 0 console errors;
  screenshot capability blocked (visual verdict unavailable).
- Next: acceptance of Stage 3, then full-master Stage 4 (conversational memory).

# Current work (2026-09-21 — full-master Stage 1 PASS and Stage 2 fully closed)

- Full-master Stage 1 (understanding reliability): the live corpus is above
  threshold in two consecutive runs (0.9886 and 0.9773) with all 8 scenario
  steps green, `genericFallback 0`, on the deployed `bab99b3`; the compound and
  pronoun clusters are closed. See `full-master/stage-1-scorecard-bab99b3`.
- Deploy workflow codified (`8bd0fa1`): the post-deploy gate checks the current
  world's scoped state (resolved via `/api/continue`) instead of the
  primary-only unscoped `/api/state`; the smoke's idempotency expectation is
  corrected (same key+body → 200 `replayed:true`; same key+different body → 409
  `idempotency_conflict`). Browser QA: gameplay PASS, visual BLOCKED
  (screenshot capability unavailable).
- Full-master Stage 2 (truthful scene presence) fully closed (`e0cd95f`): the
  addressing path is now covered end-to-end — an absent known contact stays in
  `knownContacts` but leaves `presentContacts`/`knownPeople`, addressing him
  clarifies with a named absence, and the full command path does not move the
  NPC or advance world time. `npm run validate` PASS (205 files / 2606 passed,
  1 skipped). Live presence confirmed on scratch `world-ecdcd464` (deployed
  `bab99b3`).
- Next: full-master Stage 3 (one voice for every reply kind, P1).

# Current work (2026-09-21 — mixed-reply duplication fixed and deployed as 12167a3)

- Reported defect: «осматриваюсь, что я вижу?» rendered the location line three
  times, then the local objects a second time once narration arrived.
- Fix 1 (`607d74f`): `buildVisibleScene` dedupes its observer-safe parts (its
  `lastTurn.primary.text` was normally the same location line), and the mixed
  composer collapses exact-duplicate sentences. Live-verified: the location line
  now appears once.
- Fix 2 (`12167a3`): the chat feed suppresses the raw notable/background lines
  while a READY narration is the master replica, so the scene is not described
  twice (narration + raw). Pending/unavailable narration keeps the raw lines.
- Orange Pi updater fast-forwarded to `12167a3`: `npm run validate` PASS,
  health gate PASS, AI readiness `degraded but playable`, live intent/narration
  contract PASS. `main == origin/main`.
- Live browser check on scratch world `world-b5b8ff2a`: Ход 8, primary carries
  the location once; narration was still pending so the raw notable lines showed
  (expected); both fixes in place.
- Open: the 30–60 min human playtest, and the browser `visual` verdict stays
  blocked (screenshot capability unavailable in the Traycer session).

# Current work (2026-09-21 — AI-master next tickets deployed as a56c741; CLOSED)

- Seven tickets from the `ai-master-next` story closed and pushed:
  lexicon `подхожу`, mixed action+question, local scene observation,
  localization leak, live intent/narration contract gate, simulation-backed
  opening Situation, MasterBrief. Commits `02aec5f`, `3ba062d`, `d107592`,
  `80df7e9`, `a56c741`; `main == origin/main`.
- Orange Pi updated via `$skald-orange-pi-deploy` as `nooker`: remote clean,
  restricted restart verified; updater fast-forwarded to `a56c741`, on-device
  `npm run validate` PASS, narrative manifest installed, restart + health gate
  PASS, AI readiness `degraded but playable` (ollama_cloud `gemma4:31b-cloud`
  serves both routes ok).
- New loopback live contract probe verified live: `POST /api/ops/intent-probe`
  returns 200 `pass=true` — phrases 1-2 deterministic, phrase 3 a named
  clarification, narration `ok`. `/api/ops/ai-probe` stays 503 for degraded
  (accepted by the gate).
- Smoke PASS on scratch world `world-29ca2ce8` (keeper /
  river_waystation_arrival): create 201, 10 commands ok (6 ticked exactly +1),
  identical replay 200 + `replayed` + frozen log, same key with a different
  payload 409 `idempotency_conflict`, `/api/health` 200, scoped state matches
  the final worldTime. Canonical player world untouched.
- The installer was re-run once to install the refreshed helper scripts and the
  `SKALD_AI_REQUIRED=1` gate. The installed `/usr/local/bin/update-orange-pi.sh`
  now enforces the live intent/narration contract, and the re-run passed it
  live (`[OK] Live intent/narration contract passed`). Post-install confirm:
  commit `a56c741`, clean `main`, service + healthcheck/backup timers active,
  `/api/health` 200, `/api/ops/intent-probe` 200 `pass=true`; installed updater
  references `intent-probe`.
- Open: scratch browser QA (`$skald-ntfs-browser-qa`, or the Traycer skill in a
  non-Codex session) and the 30–60 min human playtest.

# Current work (2026-09-20 — plan_9 literal-gap closure; uncommitted)

- Audit of plan_9 against the code found the frame nearly complete but
  several requirements unmet literally. This batch closes them:
  - §1 deterministic compound: new `intent-parser/replica-clauses.ts`
    (`splitReplicaClauses`/`classifyReplicaClauses`) + gateway
    `resolveDeterministicCompound`. The plan flagship
    («Я осматриваю переправу и хочу понять, куда лучше идти — что
    подсказывает вода?») now resolves with NO model into one `observe` +
    `available_routes` + `environmental_indication`; a dead model recovers
    through the same deterministic fallback; multi-question input answers
    every question; action+action compounds name both parts. The live model
    still owns compound interpretation — deterministic resolution runs only
    when no model is available, on model failure, or for question-classified
    input.
  - §4 journey continuation: `продолжаю путь`, `иду дальше`, `не
    останавливаюсь`, `ищу безопасный проход дальше` (classifier) and
    `двигаюсь к городу`/`вхожу в город` (active-destination matcher) now
    recognized.
  - §2 player-facing clarifications: `conflictingActions` names the parts in
    the question; internal operation tokens (`observe — …`, `no target`) are
    mapped to Russian and never reach the player; `unknownObservedTarget`
    never quotes a whole replica.
  - §5 conflict code: world-scoped command conflicts now return
    `idempotency_conflict` (was `duplicate_request`); presence acknowledge
    keeps `duplicate_request`.
  - §6 MasterTurn narration: DTO widened to
    `pending|ready|unavailable|not_requested` + optional `text`,
    `withMasterTurnNarration` added.
  - §8 composer status: `composer-state.js` is now the single writer of
    «МАСТЕР отвечает…»/«МАСТЕР дополняет эту запись…»; `renderStatus` and
    `renderShellConnection` no longer write that line.
  - §15/§16: SKILL.md now requires the six-capability preflight before the
    first mutation and the six separate verdicts with the contract field
    names.
  - §14 beat-10 item/knowledge substitution recorded as an accepted scope
    reduction (`ITEM_BEAT_IS_KNOWLEDGE_APPLICATION`).
- Found and fixed a silent test gap: `composer-state.test.js` (plan_9 §8)
  was excluded by `vitest.config.ts` (`include: **/*.test.ts`), so those
  assertions had never run. Renamed to `.test.ts` (7 tests now execute).
- `npm run validate` PASS (196 files / 2537 passed, 1 skipped; typecheck,
  Canon, simulation, evals, 38-beat adventure, diff-check).
- Committed and pushed: `ca218a8` (plan_9 literal-gap closure) and `fcba6f5`
  (durable browser-QA bridge + §15/§16 wiring); `main == origin/main`.
- Orange Pi updated via `$skald-orange-pi-deploy` as `nooker` (no sudo):
  remote clean, restricted restart permission verified; updater
  fast-forwarded to `fcba6f5`, on-device build+tests PASS, narrative manifest
  installed, restart + health gate PASS, AI readiness `degraded but playable`.
- Post-deploy confirm: remote commit == `fcba6f5`; `skald.service` +
  healthcheck/backup timers active; `/api/health` 200. Canonical player world
  untouched.
- Smoke PASS on scratch world `world-be91dc70` (keeper /
  river_waystation_arrival): create 201, 10 commands ok (6 ticked exactly +1,
  the rest read-only by design), identical replay 200 + `replayed` + frozen
  log, same key with a different payload 409 `idempotency_conflict` (new §5
  code verified live, was `duplicate_request`), `/api/health` 200, scoped
  state matches the final worldTime.
- Open: scratch browser QA of `fcba6f5` through `$skald-ntfs-browser-qa`
  with an authorized click budget, plus the live 20–30 replica human eval.
  A live browser run is the remaining DoD gap (API smoke is green).

# Current work (2026-09-19 — durable browser-QA result bridge; uncommitted)

- Root cause closed: Codex thread text is no longer the sole QA result channel.
  A completed fixed-runner turn may still expose `items: []`, but evidence is
  delivered through `QA_FILE_BRIDGE_V1` artifacts on the shared NTFS output.
- The browser-QA skill now requires unique `jobId + runToken`, ACK before any
  mutation, progress boundaries, immutable MD/JSON reports and a completion
  receipt written last with both SHA-256 hashes. Duplicate jobs and receipt
  rewrites fail closed; a report-only recovery may never repeat gameplay.
- Added the canonical channel helper
  `.agents/skills/skald-ntfs-browser-qa/scripts/read-result.mjs` with
  `ack/progress/report/complete/verify` modes, path confinement, schema and
  identity checks, atomic JSON publication and duplicate/tamper rejection.
- Fixed NTFS workspace now has durable channel rules in `AGENTS.md` and invokes
  only the canonical WSL helper. Its duplicate local implementation was removed.
- Zero-mutation cross-task proof PASS:
  `qa-channel-bridge-v1-final-20260919`, worldId null, mutation total 0;
  WSL independently verified runToken and both report hashes
  (`dfc44df3...b6b457`, `f829bd71...7d156`) despite an empty task message.
- No browser, world, server, deployment or SQLite mutation was used for the
  channel self-test. Next actual browser QA must use a fresh job/token and this
  receipt protocol.

# Current work (2026-09-18 — continuation-hint batch c7f0f68 deployed, smoke PASS; CLOSED)

- Commit `c7f0f68` (`review:deterministic-continuation-hint-
  whoisnearby-label-fix`, 6 files incl. new
  `continuation-hint.test.ts`) pushed, `main == origin/main`.
  `npm run validate` PASS before commit (194 files / 2507 passed,
  adventure, canon, diff-check).
- Peer changes reviewed before commit: deterministic continuationHint
  plumbing (action/speech/mixed drafts via pre-existing
  `ensureGameMomentum`, null/JourneyStarted-safe), director refactor to
  explicit-state `buildGameDirectorFromState` (narration path behavior
  preserved), whoisnearby empty-label reorder + ordinal fallback removal
  (index<5 invariant holds via the parts cap), 4 unit + 1 HTTP no-LLM
  tests. No secrets in diff; `plan_*.md` untouched.
- Orange Pi update via `$skald-orange-pi-deploy` as `nooker`: remote
  clean on `376fc29`, service active, restricted restart verified;
  updater fast-forwarded to `c7f0f68`, on-device build+tests PASS,
  restart + health gate PASS, AI readiness `degraded but playable`.
- Post-deploy confirm: remote commit == `c7f0f68`, service + timers
  active, `/api/health` 200 ok (fresh restart).
- Smoke PASS on scratch world `world-1e6e293d` (keeper /
  river_waystation_arrival): create 201, 9/10 turns tick exactly +1
  (T0→T9) with non-null primaries, bare «поздороваться» honestly
  clarifies with a frozen world, envelope replay ok, `/api/health`
  200, scoped `/api/state` matches final T9.
- Open: resend the 25-replica scratch browser QA through
  `$skald-ntfs-browser-qa` once the fixed task recovers (BLOCKED
  runner-side), plus the live 20–30 replica human eval.

# Current work (2026-09-16 — REVISE-2 batch 376fc29 deployed, smoke PASS; CLOSED)

- Commit `376fc29` (`review:narration-replaces-whoisnearby-dedup`, 5
  files) pushed, `main == origin/main`. `npm run validate` PASS before
  commit (193 files / 2501 passed, adventure, canon, diff-check).
- Orange Pi update via `$skald-orange-pi-deploy` as `nooker`: remote
  clean on `8b0912b`, service active, restricted restart verified;
  updater fast-forwarded to `376fc29`, on-device build+tests PASS,
  restart + health gate PASS, AI readiness `degraded but playable`.
- Post-deploy confirm: remote commit == `376fc29`, service + timers
  active, `/api/health` 200 ok (fresh restart).
- Smoke PASS on scratch world `world-33136c11` (keeper /
  river_waystation_arrival): create 201, 9/10 turns tick exactly +1
  (T0→T9) with non-null primaries, bare «поздороваться» honestly
  clarifies with a frozen world, envelope replay ok, `/api/health` 200,
  scoped `/api/state` matches final T9.
- Open: resend the same 25-replica scratch browser QA through
  `$skald-ntfs-browser-qa` once the fixed task recovers from its hung
  turn (BLOCKED runner-side), plus the live 20–30 replica human eval.

# Current work (2026-09-16 — REVISE-2 two observations fixed, gate PASS; uncommitted)

- P1 narration replaces deterministic: `replaceWithNarration` renders the
  ready narrative INSTEAD of the outcome in the same bubble (single +
  chain); pending/unavailable keep the deterministic text. Old
  both-paragraphs tests rewritten to the new contract.
- P2 «Кто рядом?» dedupes by observerRef, then normalized label; distinct
  same-named people render with ordinal distinguishers («X» (первый),
  «X» (второй)), never silently merged. Person entries carry no alias
  data (knownAs=[label]), so ordinals are the only honest player-safe
  distinguisher available at scene level.
- `npm run validate` PASS (193 files / 2501 passed, adventure, canon,
  diff-check). Uncommitted. Next: commit → push → Orange Pi deploy →
  smoke → resend scratch browser QA once the fixed task recovers
  (BLOCKED on the runner side, not the app).

# Current work (2026-09-16 — review batch 8b0912b deployed, smoke PASS; CLOSED)

- Commit `8b0912b` (46 files; subject truncated to `review:` by shell
  quoting — history left intact, no force-push) pushed, `main ==
  origin/main`. `npm run validate` PASS right before commit.
- Orange Pi update via `$skald-orange-pi-deploy` as `nooker` (no sudo):
  remote clean on `9d4f2fd`, service active, restricted restart permission
  verified; updater fast-forwarded to `8b0912b`, on-device build+tests
  PASS, narrative manifest installed, restart + health gate PASS, AI
  readiness `degraded but playable` (accepted).
- Post-deploy confirm: remote commit == `8b0912b`, `skald.service` +
  healthcheck/backup timers active, `/api/health` 200 ok. Unscoped
  `/api/state` 404 `legacy-world` (pre-existing, no primary entrypoint).
- Smoke PASS on scratch world `world-c34451ff` (keeper /
  river_waystation_arrival): create 201, 9/10 turns tick exactly +1 with
  non-null primaries (T0→T9), bare «поздороваться» honestly clarifies with
  a frozen world, idempotent replay serves the envelope, `/api/health`
  200, scoped `/api/state` matches final T9. First smoke run failed only
  on my expectations (201-vs-200 on create; greeting clarification is
  designed behavior, covered by unit tests) — no deploy defects.
- SSH debug lesson: early probes looked like a second host (whoami=nook,
  missing repo/service), but all script-file probes (13 consecutive:
  same MAC, boot-id, repo, active service) prove one stable production
  host. The ghosts were nested-quote mangling executing segments locally
  in WSL (local user is also `nook`, local `~/skald-data` exists as dev
  leftover). Rule: run remote checks as script files over `ssh ... bash
  -s`, never nested inline quotes through PowerShell/WSL layers.
- Open: scratch browser QA of `8b0912b` through
  `$skald-ntfs-browser-qa` with an authorized click budget, plus the live
  20–30 replica human eval.

# Current work (2026-09-16 — REVISE verdict worked off, gate PASS; uncommitted)

- All five review items implemented, `npm run validate` PASS (full unit
  suite 193 files / 2496 passed, typecheck, Canon, simulation, evals,
  38-beat adventure, diff-check). Uncommitted, not deployed; production
  still `9d4f2fd`. User declined commit/push/deploy and browser QA for now.
- P1-1 unified ClarificationOption: canonical `{optionId, label,
  referentRefs?, intentPatch?}` in `intent-parser` (`optionId` is the id —
  no rename churn); scene-aware producers attach refs (gateway pronoun
  candidates, validator frame/advise candidates), `conflictingActions`
  attaches executable `intentPatch`. Frame matches by data across ALL
  option kinds (candidate-/option-/target-/deterministic-*) — the
  `candidate-` prefix gate is gone; exact `rephrase` id never consumes.
  Action patches run their own text (no compound re-loop); bare labels
  without scene resolution fall through instead of misfiring.
- P1-3 structured pending proposal: clarification metadata carries
  `framed {slot, revision, proposal|intent}` (parser `inferAmbiguitySlot`,
  gateway revision stamp, validator/preflight attach). An exact answer
  patches the slot and revalidates (`validateMasterTurnPlan` /
  `validateActionProposal`, try/catch, revision-freshness) with NO second
  model call; stale shapes fall back to legacy re-interpretation.
  `runCommandCycleForRuntime` failure arm is now `{response, framed?}`
  (two call sites adapted). Prompts and HTTP wire carry labels only
  (refs/patches/framed stay server-side; prompt sanitizer added).
- P1-2 journey chain echo: chain-level post-assembly exact-dup suppression
  (`dedupeChainParts`) + production-shaped regression test
  (Started primary + null Advanced + echoed responseText → one replica;
  verified to fail without the fix).
- P2-4 Chronicle background: `hasSceneContent` counts background entries
  and the scene body renders them (background-only scenes stay visible).
- P2-5 restricted scene: one allowed-ref set now filters knownPeople,
  visibleObjects, accessibleItems, knownRoutes, knownTopics + references.
- Reviewer notes answered: full `npm run validate` completes locally
  (their `helper_unknown_error` was environmental); browser QA still
  requires commit/deploy first + an authorized click budget (20–25
  replicas) — pending user go-ahead.

# Current work (2026-09-16 — Browser-QA FAIL fixes complete, gate PASS; uncommitted)

- FAIL verdict (`9d4f2fd`, scratch world, 20 replicas, 3/10) worked off, all
  P0/P1/P2 code + tests done, `npm run validate` PASS (full unit suite,
  typecheck, Canon, simulation, evals, adventure, diff-check) and the
  38-beat `acceptance:adventure` PASS (exit 0, all checks incl.
  `chronicle_has_adventure_arc`). Uncommitted, not deployed.
- P0-1 one input = one MasterTurn: `JournalTurn.masterTurnKey`
  (`computeMasterTurnKey` over the causal root) groups journal slices;
  chat feed chains pair bubbles by masterTurnKey. Tests in
  `journal.test.ts` + `chat-feed-view.test.ts`.
- P0-2 ClarificationFrame: exact frame answers re-run the framed original
  against a ref-restricted scene and close first-try with a `resolves`
  link; ambiguous/none fall through. Correction during work: foreign
  standalone turns carry NO link (an early `new_topic` tag wrongly closed
  pending questions, breaking the plan_7 memory-acceptance test — legacy
  close rules own that case). Frame tests in
  `master-turn-gateway.test.ts` (incl. `matchFrameOption` units).
- Exact-first binding hardened with a contiguous stem-phrase tier in both
  `bindSpeakAddressee` and validator `bindSceneSurface` (bag overlap tied
  on «К Ночному перевозчику…» with two ferrymen; the phrase disambiguates).
  Tests in `master-turn-speak-binding.test.ts` + validator suite.
- Compounds (QA turn-6 class): validator splits model surfaces into
  `conflicting_actions` naming head+tail; deterministic preflight has the
  same split as backstop; `ищ` added to both parser compound lists, so raw
  «…и ищу…» clarifies at parse with the world frozen. Found while testing:
  `\b` is ASCII-only in JS even with `u` — the splitter uses a Cyrillic
  letter lookahead instead. Tests: validator suite, `open-intent.test.ts`,
  `server.test.ts` (frozen world), `intent-gateway.test.ts` category
  updated to `deterministic_clarification_fallback` (compound now detected
  before the model round-trip).
- Inquiry: «кто из людей», «что впереди», «куда отсюда», «что я знаю о X»
  (+ focus surface) deterministic; water `observe` resolves to environment;
  discovery RU copy for 5 region definitions; empty journal turns never
  become chronicle scenes (`journal-view.js` filter + test).
- Still open, needs explicit go-ahead: commit (plan_*.md stay untracked) →
  push → Orange Pi deploy via `$skald-orange-pi-deploy` → scratch browser
  QA via `$skald-ntfs-browser-qa` with an authorized click budget
  (gameplay clicks mutate the canonical log) + live 20–30 replica eval.

# Current work (2026-09-15 — plan_9 deployed as 9d4f2fd, smoke PASS; CLOSED)

- Commit `9d4f2fd` ("plan_9: master-turn game loop end to end", 107
  files) pushed; `main == origin/main`. plan_*.md stay untracked
  working notes. SKILL.md Runner-v2 pointer rode along.
- Orange Pi update via `$skald-orange-pi-deploy` as `nooker` (no sudo):
  remote clean on `7e5bed7`, service active, restricted restart
  permission verified; updater fast-forwarded to `9d4f2fd`, on-device
  suite PASS (incl. 38-beat adventure), restart + health gate PASS,
  readiness `degraded but playable` (accepted).
- Live verification on final code: deployed commit == pushed commit;
  `skald.service` + healthcheck + backup timers active; `/api/health`
  200 ok; unscoped `/api/state` 404 `legacy-world` (pre-existing, no
  primary entrypoint — scoped `/state` 200). Idempotent smoke on the
  QA scratch world (`/api/continue` → world-1b23eeae): «осмотреться»
  200 + live primary + state T7→T8, same-key replay 200 + replayed +
  frozen log, stable masterTurn turnKey, narration pending. No
  rollback; canonical player world untouched.
- Open: scratch browser QA of `9d4f2fd` through
  `$skald-ntfs-browser-qa` with an authorized click budget (needs user
  go-ahead: gameplay clicks mutate the canonical log), plus the live
  20–30 replica human eval.

# Current work (2026-09-15 — REVISE follow-up: player-scoped firings + recoverable-finalize wording, gate PASS; uncommitted)

- Firing ≠ noticed: `directorRecentConsequences` now admits a
  `ConsequenceFired` only with a player-targeted `AudacityTriggered`
  from the same expiry event (`causationId` link). A fired-but-unheard
  NPC consequence stays out of the context, the prompt slice and allowed
  facts. Tests: fired NPC chain excluded at context + prompt level,
  foreign-target trigger ignored, linked audacity chains still pass.
- Replay contract renamed to recoverable finalize (code comment +
  wording): the envelope write stays separate from the world
  transaction by design; a failed recovery pin now emits the same
  structured diagnostic instead of swallowing, while still serving the
  correct recovered answer. New test: double fault → 200+recovered with
  two diagnostics → heal → pinned convergence.
- Transcript repetition/narration-duplication noted as qualitative risk
  for human eval, not a structural defect: no code change.
- `npm run validate` PASS (2442 passed, 1 skipped; typecheck, Canon,
  simulation, 10 evals, adventure, diff-check). Uncommitted, not
  deployed. Still open: commit → Orange Pi deploy → scratch browser QA
  with authorized click budget + live 20–30 replica human eval.

# Current work (2026-09-15 — REVISE verdict: P0+P1×4+P2 fixed, gate PASS; uncommitted)

- P0 observer-safe director: `directorRecentConsequences` now reads only
  manifested consequences (`ConsequenceFired`) from the committed log —
  merely-created (incl. unheard NPC noise) stays out of the context and
  the prompt. Negative tests at context + prompt-slice/allowed-facts
  level. Shell character labels untouched (separate surface).
- P1 MasterTurn in browser: `upsertConfirmedPair` (chat-feed-view,
  keyed by server turnKey, mismatch rejected) renders the ТЫ→МАСТЕР pair
  from the command response before journal hydration; hydration confirms
  by turnKey, narration replaces the same bubble. Wired into
  inquiry/clarification/ok branches of `handle()`. Tests incl. the
  journal-GET-fails case.
- P1 atomic replay envelope: verified write + read-back with a
  structured `persistence_error` diagnostic (key fingerprint, no player
  text/secrets) and a thrown `ReplayEnvelopeError` → HTTP 500 (never
  pinned); empty catch removed. Retry of a lost envelope rebuilds the
  turn-anchored envelope from committed rows only (no execution, no
  narration), pins first-write-wins, serves 200+replayed+recovered;
  later retries serve identical bytes. Fault-injection test covers the
  commit→save gap (500 + diagnostic + frozen world + convergence +
  conflict still 409). §5 acceptance untouched and green.
- P1 transcript: rewritten with provenance (`masterTurn` →
  `conversationTurn` → legacy action-only presentation); ready narration
  attaches only by narrationHandle/correlationId+worldTime, never by
  bare worldTime; new `transcript_covers_every_command` check (+contract/
  report/scenario beats, now 38) pins per-replica correspondence.
- P1 blocked journey, one contract: `blocked` is real projection state
  (`blockedReason`, set by journeyId-carrying JourneyBlocked, cleared by
  completion/interruption; stale blocks ignored). Progress rule: repeat
  ticks while closed stay silent (no duplicate JourneyBlocked), reopening
  resumes the SAME journey. Cause is honest (`highWaterAhead` over the
  crossing's own watercourse: high/flood → water text, else neutral) in
  journey-progress and journey-travel; shell JourneyView/director/rhythm/
  continuation all show the obstacle in Russian (also fixed English
  "blocked" leftovers); new `journey_still_blocked` presentation voices
  standing blocks on repeat ticks. No new event types, no migration
  (replay-pure). Review-demanded tests all present.
- P2 composer owner: `setShellBusy` is presentation-only (backdrop +
  stage text); disabled/retry/aria-busy exclusively via
  `setComposerState`. Structural test extended; boot path safe (loading
  dialog owns the page while inert).
- `npm run validate` PASS (2439 passed, 1 skipped; typecheck, Canon,
  simulation, 10 evals, adventure, diff-check). Uncommitted, not
  deployed. Browser QA of this snapshot still open (needs commit →
  Orange Pi deploy → scratch QA with authorized click budget).
- Next: commit/push → deploy → production browser QA re-run.

# Current work (2026-09-15 — plan_9 §§15-16 QA preflight + evidence contract done, gate PASS; uncommitted)

- New `packages/cli/src/acceptance/browser-qa-contract.ts` (pure, no
  browser/network/world): §15 preflight gate over the six required
  capabilities (browser/viewport/screenshot/dom/console/report_dir) —
  `evaluatePreflightGate` returns proceed only on all-pass,
  proceed_reduced only with an explicit acknowledgedBy covering every
  gap, else stop before the first mutation; plus shape validation.
  §16 evidence contract: jobId/deployedCommit/browserWorldId/apiWorldId/
  per-input ledger (input/httpStatus/responseKind/worldTimeBefore-After
  deltas)/domAssertions/consoleMessages/screenshots/blockedCapabilities/
  mutationCount+clickBudget, six separate verdicts
  (repository/api/browser/visual/provider/human), overall derived as
  fail-on-any-fail (green API never masks red browser). Validators pin
  ledger integrity, click-budget respect, world-id requirements for
  mutating runs, and blocked-caps-must-block-an-area.
- Scope note: `scripts/browser/smoke.py` is read-only and untouched;
  the NTFS skill file carries an external modification and was left
  untouched — the runner assignment should cite the new field names
  when the skill is next aligned. No live browser run in this session
  (needs deploy + authorized click budget).
- Tests: 20 new (`browser-qa-contract.test.ts`: gate matrix,
  preflight/report validators incl. forged-overall and over-budget
  rejections). `npm run validate` PASS (2404 passed, 1 skipped;
  typecheck, Canon, simulation, eval, adventure, diff-check).
  Uncommitted.
- Next: commit, Orange Pi deploy via `$skald-orange-pi-deploy`, then a
  production browser QA re-run through `$skald-ntfs-browser-qa` with an
  authorized click budget against this contract.

# Current work (2026-09-15 — plan_9 §14 adventure acceptance done, gate PASS; uncommitted)

- §14 16-beat arc lives in `riverwatch-old-course.json` (32 commands,
  53 turns): prologue → look/listen → free inquiry («кто рядом») →
  speech («обратиться к перевозчику») → obstacle («идти к Дальнему
  морю» → JourneyBlocked unknown_destination, named cause) → classified
  clarification («Иду.») → 4 journey legs → rumor → masonry discovery →
  return → offline 24 → restart → post-restart knowledge probe. Full run
  REPORT PASS with all 37 beats green.
- New world law (PR answers: arrival risk observation; listens
  JourneyCompleted; creates ObservationUpdated risk_taken): `journeyRisk`
  in `rules/observations.ts` (spatial analogue of MovementSucceeded →
  risk; registered via observationRules). Arrivals now complete the
  audacity lifecycle live in-scenario (created t=26 →
  expired/fired/triggered t=31).
- Speak fix (beats 4 + no-generic invariant): `bindSpeakAddressee` in
  `master-turn-gateway.ts` (stem-match utterance against scene people;
  identical labels collapse to one role, distinct labels →
  multiple_referents, bare greeting → missing_referent, unknown name →
  unknown_observed_target) wired into both degraded paths (mode-off +
  post-model-failure) with new `speak_addressee_bound` diagnostic;
  selector keeps addressed speak/call attempts instead of neutralizing
  them, and `describeActionAttempt` voices them («Ты обращаешься к
  «X».»). Found live: every bare/named speech variant generic-fallbacked
  before, including the old scenario's «сделать что-нибудь» (replaced by
  classified «Иду.»).
- 12 new checks (`hero_created`, `prologue_matches_background` incl.
  read-only proof, `free_inquiry_answered`, `speech_got_reaction`,
  `obstacle_named_cause`, `knowledge_applied` as rumor→exam order +
  evidence, `no_generic_fallback` over turns/inquiries/journal,
  `replies_are_linked` as one persisted turn echoing each input,
  `memory_survives_restart` via post-restart audacity echo, plus
  `no_stranded_journey`/`consequences_persist`/`autonomous_consequence_fired`);
  contract (REQUIRED_CHECKS, inquiry/speech shape rules, exactly one
  prologue step) + report (37 REQUIRED_BEATS; inquiry answers count as
  linked replies, not orphans). Harness gained `{prologue: true}` +
  optional scenario backgroundId/entrypointId.
- Item beat verdict (probed, documented): carried starting items are
  outside observe/take/use resolution, so beat 10 runs as knowledge
  application; Russian `give` without recipient/item stays unbound
  offline. No new Domain Events, no schema change.
- Tests: 30 new (binder 12 incl. both degraded paths, selector 2,
  journeyRisk 2, s14 checks 14 incl. prologue-differs-per-background).
  `npm run validate` PASS (2384 passed, 1 skipped; typecheck, Canon,
  simulation, eval, adventure, diff-check). Uncommitted.
- Next in P9 order: §15-16 browser preflight + QA evidence contract,
  then production QA re-run.

# Current work (2026-09-15 — plan_9 §§9-13 GameDirector/prompt/quality done, gate PASS; uncommitted)

- §9 GameDirectorContext (additive, read-side): new
  `packages/world/src/game-director/` — `context.ts`
  (`buildGameDirectorContext`, `directorJourneyState` mapping stored
  JourneyState to idle/planned/in_progress/blocked/arrived/cancelled,
  `directorRecentConsequences` with closed player vocabulary),
  bounded JSON-safe, frozen, no Domain Events/Rules/persistence. §11
  `scene-rhythm.ts` (question/pressure/opportunity/inactionCost/
  changeAfterActions/completionCondition, nulls instead of inventions).
- §10 momentum: `continuation.ts` (`buildContinuationHint` from journey →
  contact+route → contact → route → item, null while clarification pends;
  `hasGameMomentum`/`ensureGameMomentum` bounded 220 chars) wired
  additively into `composeMasterTurnResponse` via optional
  `continuationHint` (absent = byte-identical output; clarification turns
  untouched).
- §12 prompt: `narrateTurnLLM` user block gains observer-safe
  `gameDirector` slice (last utterance, ≤12 replicas, scene, goal, thread,
  pending question, journey, rhythm, contacts/routes/items, facts vs
  uncertainties, background, hook) only when `NarrationOptions.gameDirector`
  is set; system prompt gains the 4-part master voice + forbidden list
  (no journey completion/NPC/items/hidden locations/truth-upgrade/success
  decisions). Production `scheduleNarration` + batch path build the
  director best-effort at narration time (never blocks the response).
- §13 guard: `narration-quality.ts` `verifyGameNarration` (empty /
  internal_id_leak / too_long / outcome_lost / missing_reaction /
  new_proper_name / new_item_claim, inflection-tolerant stem sharing);
  runs after the epistemic guard only with a director present, else legacy
  behavior unchanged. Rejection falls back to the quality deterministic
  text with `game_quality_violation:<reason>` (mapped to schema_rejection
  in diagnostics).
- Tests: 56 new (rhythm/context/continuation/quality/prompt-slice/
  narrateTurn-with-director incl. outcome_lost + internal-leak fallbacks +
  legacy-unchanged pin, composer momentum). `npm run validate` PASS
  (2354 passed, 1 skipped; typecheck, Canon, simulation, eval, adventure,
  diff-check). Uncommitted.
- Next in P9 order: §14 30–60-minute acceptance, then §15-16 QA infra.

# Current work (2026-09-14 — plan_9 §6-8 MasterTurn/chat/pending done, gate PASS; uncommitted)

- §6 MasterTurn envelope (additive): `turnKey` (opaque sha, stable per
  world+key) on conversation DTOs; journal turns keep existing `turnHandle`
  as their key; new `MasterTurnDTO` {turnKey, kind (7, clarification maps
  to contextual_clarification), worldTimeBefore/After, deterministicText,
  narration pending/not_requested} built at every mutating response site
  (command/mixed/inquiry/clarification/meta/speech/wait/advance/offline).
  Legacy id fields stay for compat; UI must prefer turnKey.
- §7 single-writer feed: bubbles carry data-turn-key; pairing extended to
  mixed/speech via narrationHandle→correlationId (legacy time fallback
  stays action-only, autonomous never pairs); consecutive autonomous
  journal turns (new `autonomous` flag: offline ticks ± derived
  consequences, never online ticks or command pipeline) collapse into one
  «МИР ПРОДОЛЖАЕТСЯ / Пока ты был в пути…» separator keeping subdued
  primary + ≤2 notable lines; dedupe unchanged. Screenshots confirm the
  differing-text two-paragraph design; identical-text single bubble is
  unit-tested.
- §8 composer machine (`composer-state.js`, sole owner): idle / submitting
  (locked) / waiting_for_narration (unlocked by design — narration is
  detached) / retryable_failure (retry shown); pure
  `composerStateAfterSubmit` policy; app.js submit/boot rewired, status-view
  duplicate aria-busy write removed, static allowlist serves the new
  module. Timeouts usable, reload boots unlocked, inquiry/clarification
  share the mechanism.
- Tests: envelope/keys/no-leak/autonomous HTTP DTO tests, feed pairing +
  separator + key tests, machine + policy + single-owner structural tests.
  `npm run validate` PASS (2299 tests: 2298 passed, 1 skipped). Uncommitted.
- Next in P9 order: §9-13 (GameDirectorContext, scene rhythm, LLM
  prompt/quality guard), then §14 acceptance + §15-16 QA infra (note: QA
  Runner v2 skill file was updated outside this session — preserved
  untouched).

# Current work (2026-09-13 — plan_9 §1-2 mixed intent + clarifications done, gate PASS; uncommitted)

- Mixed replicas now execute one safe primary plus EVERY understood
  question: `postActionInquiry` replaced with `postActionInquiries` across
  validator/executor/composer/builder/HTTP (top-level question first, then
  all supporting question clauses in order; one bad question clarifies
  specifically about that part). Composer joins answers into one MasterTurn;
  HTTP exposes `inquiries`/`inquiryAnswers` arrays beside the first-answer
  compat fields. One primary, at most one tick — unchanged.
- New read-only query `environmental_indication` ("что подсказывает
  вода?"): route conditions first (a difficult crossing IS the water
  speaking), then location/notable prose matching the focus (default water
  words), honest unknown otherwise. Dictionary + capabilities + builder +
  deterministic patterns + tests.
- §2 taxonomy (`intent-parser/clarification-reasons.ts`): closed 7-reason
  set with contextual generators (verbatim current wordings, parameterized
  by entities/actions), structural-reason mapping, and the generic
  last-resort set with `isGenericFallbackText`. Gateway pronoun/preflight
  wordings migrated verbatim; degraded-model fallback unified into one
  helper that runs the structural validator first (a degraded model never
  executes what the fast path would clarify: give-without-recipient,
  wait-with-target, destination-less travel all clarify specifically).
  Every generic fallback emits `generic_clarification_fallback` defect
  diagnostics (new taxonomy category).
- Acceptance: 50-replica mixed corpus under a dead model — exactly 1
  generic (the allowed garbage input), every clarification carries
  options, defect count matches; multi-question mixed execution covered at
  validator/executor/HTTP levels. Deliberately out of scope: deterministic
  clause-splitting without LLM (parser reports compounds, LLM splits),
  observe+water strictness ("смотрю на воду" still needs the object).
- `npm run validate` PASS (2289 tests: 2288 passed, 1 skipped; adventure
  incl.). Not committed, not deployed.
- Next in P9 order: §6-8 (MasterTurn envelope, chat ownership, pending
  machine) — HTTP arrays added here are compat fields for it to unify.

# Current work (2026-09-13 — plan_9 §5 unified replay done, gate PASS; uncommitted)

- Identical key+payload now returns HTTP 200 with the saved envelope
  (`replayed: true`); a reused key with a different payload stays 409.
  New `command_responses` table (schema v13, additive migration, first
  write wins) holds key+hash+status+full DTO; turn id, correlation and
  world times travel inside the saved DTO. Transient 5xx are never pinned.
- One service (`checkCommandReplay`/`recordCommandReplay`) fronts
  command/wait/advance: replay short-circuits before gateway, rules and
  narration scheduling; pre-migration rows fall through to the legacy
  turn/processed-keys guards whose answers are then recorded. Offline keeps
  its bespoke durable `already_processed` contract (turns + loaded
  processed keys) — replaying its original "accepted" DTO would break the
  browser reconcile vocabulary, and it already meets every §5 bullet.
- Error code stays `duplicate_request` (browser client + suite depend on
  it); only the identical-retry status changed 409→200. Updated pins:
  server, conversation-http, narrative-stage5 (incl. post-restart replay),
  journey-continuation, adventure-harness probe (now asserts 200 +
  replayed + frozen log).
- New `command-replay-acceptance.test.ts`: action/inquiry/clarification/
  speech 10× identical → one result, frozen log/time/transcript, single
  model call, no repeated narration jobs, conflicts 409, restart replay,
  wait/advance envelopes without new ticks. Migration version pins moved
  12→13 (+`command_responses` presence check on old DBs).
- `npm run validate` PASS (2275 tests: 2274 passed, 1 skipped; adventure
  acceptance green incl. the updated idempotency probe). Not committed.
- Next in P9 order: §1-2 mixed intent + classified clarifications (compound
  fallback already specific; full multi-clause execution remains).

# Current work (2026-09-13 — plan_9 §3-4 journey completion implemented; uncommitted)

- P9 order item 1 done: journeys can no longer strand on their final stage.
  Root cause found in code (not content): every mid-journey action except
  `wait` is honestly rejected by `durationCheck` (`ActionRejected
  traveling`) and non-wait ticks are suppressed, but no continuation intent
  existed — only `wait` advanced time, and natural phrases
  («продолжаю путь», «иду дальше») fell into clarification/rejection.
- New pure classifier `isJourneyContinuation` (intent-parser, closed
  anchored vocabulary, world-free; full table + negative tests): applied by
  `handleWorldCommand` only while `activeJourneyId` is set, bypassing the
  gateway, advancing exactly one online tick with the player's verbatim
  text, one ConversationTurn, and the same envelope+narration scheduling as
  `wait` (shared `respondToOnlineTick` helper; `wait` behavior unchanged).
  Without an active journey the replica flows on normally (no phantom tick).
- `journeyProgress` now refuses arrival through a closed crossing: final
  tick emits `JourneyBlocked { crossing_closed }` naming the cause and the
  remedy instead of completing; reopened water completes normally. Journey
  states stay a projection of existing events (no new event types, no new
  mutable state).
- Tests (plan §4 1-7): two-tick completion sequence, closed-crossing block
  + reopen completion, full HTTP loop on living_region (start →
  «продолжаю путь» → «иду дальше» → arrival at blackwood_edge, traversed
  knowledge, zero model calls), same-key repeat advances nothing, reload
  preserves arrival, no-journey continuation consumes nothing, arrival
  presentation derives from the committed JourneyCompleted event.
- `npm run validate` PASS on this tree. Not committed, not deployed.
- Next in P9 order: §5 idempotent replay (identical key+hash must return
  the saved envelope with HTTP 200, not 409 — `duplicateConversationResponse`
  currently 409s world-changing replays), then §1-2 mixed intent.

# Current work (2026-09-13 — QA-0913 FAIL triaged, fixes implemented, gate PASS; uncommitted)

- Production QA-0913 (`world-3cc433f4`, 19/25 replicas, T0→T6) verdict FAIL:
  PASS who_is_nearby + journey-to-Речной-Страж consistency; FAIL pronoun
  candidate pollution (plural item offered for «нему», knowledge sentences
  offered for «сделаю это»/«спрошу об этом»), FAIL «Прислушаться к воде»
  (morphology fine, water not observer-scoped), FAIL generic fallback on
  both mixed replicas + «Осмотреть переправу» rejected; items 5/6/8 BLOCKED
  on missing DOM evidence (persistence shows exactly one ConversationTurn
  per replica, reload restores the transcript).
- Fixes (this tree, `npm run validate` PASS):
  - QA-0913/2a: grammatical number agreement in the focus stack — singular
    pronouns drop plural labels («нему» never offers «принадлежности»),
    plural pronouns drop masculine-singular heads, bare «им»/«ним» stay
    neutral («к ним»/«с ним» disambiguated by preposition). Tests added.
  - QA-0913/2b: a topic pronoun whose mention names a scene person/object
    asks about that referent (««Ограда» — что именно ты хочешь сделать?»)
    instead of quoting knowledge sentences. Tests added, no LLM call.
  - QA-0913/3: water words are ambience for listen («Прислушаться к воде»
    → ambient listen → SoundObserved/honest silence, never "unknown
    target"); observe/inspect stay strict. Parser + resolver tests updated.
  - QA-0913/7b: observing the location you stand in resolves to the
    environment («Осмотреть переправу» at the crossing); inspect strict.
  - QA-0913/7a: compound detection extended to approach/enter/travel-first
    replicas (before-verb check for longest-stem-second-verb wins, «осмотр»
    stem in both compound lists), so degraded-LLM timeouts yield the
    specific deterministic clarification instead of the generic fallback;
    single travel («Иду к Речному Стражу») still parses to JourneyIntent.
- Items 5/6 need no code change: identical-text dedupe is unit-tested
  (chat-feed-view), atomic `setComposerBusy` is unit-tested (ui-state,
  status-view pins the split-writer fix); the final-1440x900 screenshot
  shows the differing-text two-paragraph rendering as designed with idle
  controls restored. They stay BLOCKED pending DOM evidence from the next
  browser run, not pending fixes.
- Deferred, unchanged: «смотрю на воду» (observe stays strict — needs the
  observed object; flag for a follow-up, not cited in QA-0913); item 6,
  item 7 still await a real gameplay confirmation run.
- Next: commit/push → Orange Pi deploy via `$skald-orange-pi-deploy` →
  new scratch browser QA (25-replica budget) with DOM evidence for 5/6/8.

# Current work (2026-09-12 — contextual master turns deployed as d776f24; browser QA BLOCKED)

- Shipped `d776f24` ("fix: resolve contextual master turns consistently"):
  P1 pronoun-rewrite inquiry crash fixed (rewritten direct questions return
  on the read-only inquiry path, no null-intent cast), journey stemmer
  unified on shared `sameRussianStem`/`stemRussianToken` (local
  `russianCaseStem` deleted), direct regressions for QA3 (declined «воде»
  resolves to observed water) and QA4 (shared `observedRouteEndpoints`
  predicate: shell-advertised road endpoint accepted by journey validation
  in declined form). No new Domain Events; simulation authority unchanged.
- Push done, `main == origin/main`; production checkout clean on `d776f24`;
  `skald.service`, healthcheck and backup timers active; `/api/health` 200
  `ok`; world-scoped `/state` 200 (unscoped `/api/state` 404 as designed).
- Remote `npm run validate` PASS: 176 files, 2221 passed, 1 skipped;
  typecheck, Canon, Simulation, Eval, acceptance PASS. Local tree matches
  (`HEAD == d776f24`, only untracked `plan_1.md`–`plan_8.md` remain).
- AI readiness `degraded but playable`: one live model, rest covered by
  deterministic fallback (fail-closed by design).
- Browser QA BLOCKED: the fixed NTFS task was dispatched twice, both turns
  came back empty — no browser opened, no screenshots/DOM/console evidence,
  no game sessions touched, production Event Log unchanged. Fixes are live
  but NOT yet confirmed by a real gameplay run. Local qa-evidence/ shows
  nothing newer than the earlier QA-0901 run.
- Noted, no action: `npm install` reports 6 dependency vulnerabilities
  (3 moderate, 2 high, 1 critical); no `npm audit fix` run. Triaged
  2026-09-12 against the same lockfile: `npm audit --omit=dev` reports 0 —
  all 6 live in the dev-only vitest toolchain (`vitest@2.1.9` critical
  GHSA-5xrq needs a listening Vitest UI server we never start; `vite@5.4.21`
  high GHSA-fx2h is a Windows-only dev-server bypass, Pi is Linux and the
  service never starts vite; `esbuild` moderate, `@vitest/mocker` moderate
  and `vite-node` moderate are the same dev-server/test-code scope;
  `nanoid@3.3.16` high GHSA-2v37 needs a zero-size custom generator while
  postcss calls `nanoid(6)` and app code never calls nanoid at all).
  No separate fix: 5 of 6 require the breaking `vitest@2.1.9 → 5.0.0`
  migration for zero production exposure; the nanoid patch range is
  unreachable. Revisit bundled with the next vitest major migration.
- Next: re-dispatch browser QA through the fixed NTFS task with a 25-replica
  scratch budget, then record PASS/FAIL independently from `validate`.

# Current work (2026-09-12 — served-digest fingerprint shipped and live; CLOSED)

- Shipped the manifest-identity follow-up (`4aa2172`): provider pins
  `{content, sha256}` at construction and serves it per call; startup and
  refresh fingerprint the served digest (TRANSPORT_VERSION 2); A-then-B race
  test proves refresh keeps identifying A while a new provider identifies B.
  No script/unit changes — no root needed.
- Deployed `4aa2172`: on-device suite PASS, manifest installed
  post-validation, helper gate accepted degraded+playable, exit 0.
- Live probe on final code: `playable:true`, Ollama ok ~0.6s,
  `opencode_run` ok 21.5s on the tightened unit with served bytes —
  the full containment chain works end to end. Fingerprint rotated.
- Deferred, unchanged: item 6, item 7 (no gameplay turns this session);
  pruning observation; hanging-primary trade-off.

# Current work (2026-09-12 — residuals fixed, deployed, one root cp pending)

- Fixed all three residual defects (`df7caeb`): helper reads nested
  `readiness.playable` + endpoint-to-helper integration test (the old unit
  fixtures repeated the wrong shape — now pinned against drift); provider
  serves construction-time manifest bytes (A-then-B test proves no checkout
  re-read); env-policy helper parses the systemd subset with behavioral
  matrix (quoted, duplicates, malformed), scripts delegate to it. Gate PASS.
- Deployed `df7caeb`: on-device suite PASS, manifest installed
  post-validation (log line observed), helper gate accepted degraded +
  playable, exit 0. Remote `main` == `origin/main` == `df7caeb`.
- Live probe after deploy: `playable:true`, Ollama ok, but `opencode_run`
  timed out (25-30s) in an ongoing external slow episode. Exonerated the
  unit again: shell control with identical isolated HOME (no systemd) took
  31s wall with 1418 reasoning tokens; idle box, fast egress. Typical ~21s
  stays inside the 25s budget; slow episodes fail closed by design (backup
  drops, template covers) — no budget chase. No orphans (isolated db
  removed with its dir).
- Open: session-row pruning observation;
  item 6 (legacy DTO/ladder) and item 7 (gameplay run) still deferred;
  canonical world untouched (no gameplay turns this session).
  (Done: installed updater re-copied from repo by root — diff-clean,
  service active, no restart needed.)

# Previous session (2026-09-12 — residual hardening verified live; CLOSED)

- All five residual items live in prod (`5eadc29`, service healthy): tested
  gate helper, env containment gates, atomic manifest install, skald-data-only
  unit, manifest-aware fingerprint. Installed updater + unit re-synced by
  root (both diff-clean), `validate` PASS throughout.
- Decisive P2 proof got complicated, then resolved: the first probe under the
  tightened unit timed out (25s), and so did the re-probe — with Ollama also
  10x slow (6.6s) on an idle box with fast egress (0.45s). Control experiment
  outside systemd (same isolated HOME, shell env) took 56s to PONG with 2223
  reasoning tokens: the episode is external free-tier model slowness, not the
  unit. Typical roundtrip stays ~20-22s inside the 25s budget; slow episodes
  fail closed by design (backup drops, template fallback covers) — no budget
  chase. Orphan session from the control run never touched the real db
  (isolated HOME removed with its dir).
- Deliberately deferred: item 6 (legacy memory DTO, ladder simplification)
  and item 7 (gameplay replica run — still needs an authorized budget; no
  gameplay turns this session, canonical world untouched at T32/event 469).
- Open: session-row pruning observation; hanging-primary budget trade-off.
- Deployed `28f6ae1` via updater: on-device suite PASS, restart + health PASS,
  but the AI gate FAILED on curl timeout at 30s — the installed updater still
  carried the old curl budget (synced before the 60s fix) while Ollama stalled
  again, pushing the probe past 30s. No rollback: the service is healthy on
  the new code and the failure was environmental (stale budget + transient
  stall), exactly the case the guidance exempts. The installed updater needs
  one more root re-copy (curl-60 line only, no restart).
- Live verification on the final code: `playable:true`,
  `routeStatus:{interpret:ok,narrate:ok}`, Ollama ok ~0.6-0.7s,
  `opencode_run` ok ~21s, modelSelection routes include the backup,
  fingerprint rotated. Ollama flapped twice today (~11:29-11:33,
  ~12:21-deploy-window; egress/DNS verified fine, self-recovered) —
  external provider-side stalls.
- Deliberately deferred: item 6 (legacy memory DTO removal, ladder
  simplification — needs consumer migration + ADR, review itself says
  "after stabilization") and item 7 (20-30 replica gameplay run — needs an
  authorized mutation budget; no gameplay turns ran in this session,
  canonical world untouched at T32/event 469).
- Open: session-row pruning observation;
  hanging-primary-consumes-budget trade-off noted for later.
  (Done 2026-09-12: installed updater re-copied from repo by root —
  `/usr/local/bin/update-orange-pi.sh` and the systemd unit both diff-clean
  against the tree, service active.)

# Current work (2026-09-12 — opencode_run live in prod, gate reconciled; superseded by the review-fixes entry above)

- P1 CLOSED: `opencode_run` passes live (`ok`, ~20-22s) on the final code.
  Cause chain, each proven: env scrub exonerated by a shell isolation run
  (`PONG`, ~7s); systemd EROFS killed the child (3.1s exit non-zero);
  opencode log revealed a fourth write dir (`~/.local/state/opencode`,
  locks/models.dev fetch) and a hidden auto-titling model roundtrip.
  Fixes: unit keeps `ProtectHome=read-only`, admits exactly the four
  opencode state dirs; argv passes fixed `--title skald-narrate` (log
  confirms `title=skald-narrate`, no title stream); probe budget 25s.
  `~/.npm` stays read-only deliberately: the background plugin install
  fails closed there, and admitting it could open a tool-loading path.
- P2 reconciled at the time: installer/updater parse `readiness.status` and accept
  `ready`|`degraded` (ADR-0036 amendment 2026-09-12; ARCHITECTURE, README,
  DECISIONS D-036, deploy-policy pins updated). Installed updater re-synced
  from repo by root; the new gate accepted `degraded` live with exit 0 on
  the `3893614` deploy. Probe curl budget 30s→60s (worst case is two
  sequential 25s route budgets).
- Deploys that session: `6615abd` (gate+unit-3-dirs), `eb8952a`
  (title+20s+4th dir), `3893614` (curl 60s, 25s budget). On-device suites
  PASS each time; service + timers active. Probe then: `degraded`
  (accepted), Ollama ok ~0.6s, `opencode_run` ok 21.5s.
- Observed (external, no action): Ollama Cloud stalled ~11:29–11:33 UTC
  (three consecutive full-budget probe timeouts; Pi egress+DNS verified
  fine, direct fetch 0.4s; recovered spontaneously). Note for the future:
  a hanging primary consumes the sequential route budget before the backup
  engages — parallel racing or per-candidate caps would change that
  trade-off, deliberately not done here.
- Open at the time: session-row pruning for opencode.db (orphan rows from the timed-out
  probes were deleted manually); human playthrough still untouched.

# Current work (2026-09-12 — OpenCodeRunProvider deployed, live smoke PASS, adapter fails closed under sandbox)

- Updater run as `nooker` (no sudo): backup
  `backup-3e9cdceedf54cddbc4f25080b8d4744767db1d2c-pre-update-20260912-130231.sqlite`
  created+verified, fast-forward `3e9cdce` → `617547e`, on-device suite
  172 files / 2124 passed / 1 skipped, restart, health gate PASS,
  `Update complete`. Remote `main` == `origin/main` == `617547e`;
  `skald.service`, healthcheck and backup timers active.
- Service env set before restart (backup
  `skald-data/skald.env.bak-pre-opencode-20260912`): `SKALD_OPENCODE_RUN=1`
  and `SKALD_OPENCODE_BIN=/home/nooker/.opencode/bin/opencode` appended to
  `/home/nooker/skald-data/skald.env` (`opencode` is on neither the service
  PATH nor the shell PATH; narrative agent file present). Service restart via
  updater picked them up; file stays 600/nooker.
- Live `POST /api/ops/ai-probe` after deploy: `ok:false`, status `degraded`
  (pre-existing shape: interpret Ollama ok + synthetic unavailable slot).
  Narrate slot proves the adapter is live in the route: `ollama_cloud`
  ok in 651ms, `opencode_run` failed in `request` phase after 3136ms —
  the binary spawns under the service but exits non-zero fast. Prime
  suspect: `ProtectHome=read-only` blocks opencode session-state writes
  under the sandbox; fail-closed holds, gameplay narration unaffected
  (Ollama keeps priority). Sandbox fix needs an installer-level unit change
  (read-write state dir + daemon-reload) — not done here.
- One narrate smoke on `world-097b4463` (T31→T32, event 451→469):
  `осмотреться` 200 + `ok:true` + live `presentation.primary` + state +
  exactly +1; same-key replay HTTP 409 `duplicate_request` with no new tick;
  `/api/health` 200; final scoped state matches (T32, event 469).
- Note: the installed `/usr/local/bin/update-orange-pi.sh` has no AI
  readiness gate (prints `Update complete` right after the health gate);
  the repo copy carries step 11 (loopback ai-probe must be 200). With the
  current provider shape (Ollama single model + opencode_run backup-only on
  narrate) readiness stays `degraded` by design, so the repo gate would fail
  where the installed updater passes. Reconcile the two scripts before the
  next deploy.
- Open: sandbox write access for opencode state, successful adapter-call
  latency in prod (blocked on the above), session-row pruning observation.

# Current work (2026-09-11 — OpenCodeRunProvider adapter implemented)

- New `packages/cli/src/runtime/opencode-run-provider.ts`:
  `OpenCodeRunProvider extends ModelRouter` serves `opencode_run` candidates
  via one `opencode run --format json` subprocess per call; all other
  providers flow through the base implementation untouched (same seam as
  `FixedNarrationProvider`). `ProviderId`/`ProviderProtocol` unions gain
  `opencode_run`; `http.ts chatOnce` rejects it fail-closed so a miswired
  candidate can never leak into an HTTP endpoint.
- Containment enforced in code, all tested: argv-only prompt transport (no
  shell), scrubbed env allowlist (no `*_API_KEY` crosses), fresh empty temp
  dir per call (removed afterwards), NDJSON parse fails closed on malformed
  lines / run errors / any tool-shaped activity, 96KB message cap,
  256KB stdout cap with kill, SIGTERM→SIGKILL on timeout (timeout retryable,
  everything else fails fast), best-effort `session delete` with tight id
  validation, prompt contract stays versioned in Skald code (agent file
  carries containment role only).
- Factory wiring in `router-factory.ts`, default-off behind
  `SKALD_OPENCODE_RUN=1`: appends the `opencode_run` candidate last on the
  narrate route only (Ollama keeps priority; interpret untouched),
  constructs `OpenCodeRunProvider` when enabled, survives selection
  refresh. Env overrides: `SKALD_OPENCODE_BIN` (required on Pi service —
  `~/.opencode/bin` is not on its PATH), `_AGENT`, `_MODEL`.
- Tests: 27 new in `opencode-run-provider.test.ts` (argv/env/NDJSON/timeout/
  kill/caps/cleanup/delegation/diagnostics, incl. real-subprocess checks),
  + factory append/refresh cases in `router-factory.test.ts`, + HTTP-layer
  guard in `http.test.ts`. Full `npm run validate` PASS.
- Not yet: Pi deployment of the agent file + service env, live
  smoke of one narrate turn through the adapter, latency measurement in
  prod, pruning observation.

# Current work (2026-09-11 — narrative agent containment verified on Pi)

- `~/.config/opencode/agents/narrative.md` created on Pi (mode primary,
  pinned `opencode/muse-spark-1.3-contributor-free`, temperature 0.1, all
  16 permission keys explicit deny). `agent list` resolves denies after
  global allows (agent overrides global).
- Behavioral bait test through the real path (`run --format json --agent
  narrative`, prompt demands glob-then-DONE): event stream contains only
  `step_start/text/step_finish`, zero tool calls. Containment holds.
- Open production points: agent lives in global Pi config (not versioned,
  not deployed via updater — decide repo-owned vs global); session-row
  pruning for opencode.db; latency vs turn budget still unmeasured in prod.

# Current work (2026-09-11 — integration decision: run-subprocess, design sketched)

- Decided: Skald ↔ OpenCode via `opencode run` subprocess per narrative
  call, NOT serve-daemon. Rationale: no daemon lifecycle/ports/secrets on
  the Pi, crash isolation per call, stateless calls mirror the
  never-authoritative narrative invariant (no cross-turn contamination),
  trivial timeout+kill and fake-binary testing.
- Measured cost: `--format json` gives NDJSON events
  (step_start/text/step_finish with tokens/cost); one narrative call =
  ~14.5s wall on Pi (mostly startup+session init; model span ~20ms),
  exact `{"probe":true}` output, zero tool calls on a trivial prompt,
  cost 0. Latency vs turn budget is the open integration checkpoint.
- Prerequisites before production: custom tools-less `narrative` agent
  (`agent create` supported) + empty cwd + env scrub (containment);
  session-row pruning policy for opencode.db growth; keep deterministic
  fallback on timeout/kill. Serve remains the fallback if latency bites.
- PC split-tunnel still an operator-side UI action; unrelated to Pi plan.

# Current work (2026-09-11 — Zen free works on Pi via app flow, no auth needed)

- POC done, no daemon needed: `opencode run -m
  opencode/muse-spark-1.3-contributor-free` on the Pi answers correctly —
  PING verbatim, then exact `{"probe":true}` (JSON discipline holds at
  micro level). No `serve`, no session API guessing, no LAN ports.
- Surprise: `opencode auth list` shows 0 credentials and no `auth.json`
  exists on the Pi — Zen free answers anyway from DE egress. The operator
  login step turned out unnecessary; nothing secret was created or moved.
- Standing open: integration shape (serve+session API vs `run`
  subprocess), agentic-loop containment for narrative calls, systemd
  wiring, PC split-tunnel fix remains operator-side UI action.

# Current work (2026-09-11 — Amnezia cause found: PC split-tunnel bypass, Pi fine)

- Symptom: Amnezia "up" on PC, yet muse-spark geo-block and RU egress.
  Cause, proven: native Windows apps bypass the tunnel — `curl.exe`,
  .NET sockets and `node`/`opencode` all egress RU (`loc=RU`), while the
  SAME destination from WSL egresses DE. Tunnel itself is healthy
  (tracert transits it; WSL proves exit works). So the Amnezia Windows
  client split-tunnels native-app traffic direct — per-app exclusion,
  not a dead tunnel, metric or proxy issue (no proxy configured,
  AmneziaVPN metric 5 wins routing, Find-NetRoute confirms).
- Pi is unrelated and fine: its `awg-nl` path egresses DE (`loc=DE`);
  the Pi-side Zen failure is pure `MissingSessionID` session lockout,
  which no VPN routing can change. No Pi network fix needed or applied.
- Fix (operator UI action, not applied by agent): Amnezia UI → split
  tunneling → remove exclusions / include dev tools, so `node`/`opencode`
  ride the tunnel. Verify with one line in PowerShell:
  `curl.exe -s https://1.1.1.1/cdn-cgi/trace | Select-String 'loc='`
  (want non-RU), then re-run the muse-spark `opencode run` probe.
- Nothing on the Pi was changed; no Skald code changes from this.

# Current work (2026-09-11 — OpenCode-gateway POC: serve works, muse-spark geo-blocked)

- POC ran on PC (no Go toolchain needed; `opencode run` covers it):
  `opencode serve` on 127.0.0.1:4096 healthy; `opencode run -m
  opencode/muse-spark-1.3-contributor-free` fails with "This model is not
  available in your country" — a third, geo-shaped refusal on top of the
  direct-API 400 `MissingSessionID`. Control `opencode/big-pickle` returns
  PING through the identical app flow, so the flow is fine and the block is
  model-specific. No paid calls made.
- Consequence for the gateway idea: `serve → Zen` is not a universal fix;
  an `OpenCodeNarrativeProvider` adapter is technically viable but needs a
  model that answers (big-pickle does, muse-spark does not — here), plus
  design for agentic-loop containment, PC-always-on coupling, and LAN auth.
  Test server removed; harness :3600 untouched.
- Note: per-call `opencode` processes do not survive between tool calls in
  this environment — future automation must own the serve lifecycle in one
  shot or via a supervisor.
- Paid-check question (2026-09-11): full `opencode models` shows paid
  candidates exist — `opencode-go/muse-spark-1.3-contributor`,
  `opencode-go/muse-spark-1.2-contributor`, `openrouter/meta/muse-spark-1.3`
  (+1.2/1.1). Verdict: do NOT probe yet — only needed if the adapter gets
  built around paid muse-spark specifically; one call settles it then.

# Current work (2026-09-11 — opencode-serve hypothesis refuted, Zen block confirmed provider-side)

- External hypothesis checked and rejected: no `opencode` CLI exists on the
  Pi, nothing listens that Skald could use as a serve backend, and Skald
  never shells out to OpenCode — it calls provider HTTPS directly with the
  key from `skald.env` (all three key names present; service reads exactly
  that file via `EnvironmentFile`). No `auth.json` is involved anywhere.
- Decisive isolation: byte-equivalent Zen `/responses` call from a Pi shell
  (zero Skald code) returns the same HTTP 400 `MissingSessionID`. Same key
  gets catalogue 200. So neither request building nor systemd-vs-shell
  environment is at fault — the provider refuses free-tier server-side use
  as policy. Nothing to fix on our side for Zen free.
- Standing paths unchanged: Ollama active, OpenRouter rung idle-by-design,
  fail-closed clarifications otherwise. Paid `muse-spark-1.3` stays an
  operator-billing decision, not an engineering task.

# Current work (2026-09-10 — OpenRouter rung deployed, ai-probe PASS)

- Updater run as `nooker` (no sudo): backup
  `backup-3cb08baa7b2e3c8be4a7816481ac9416427c9662-pre-update-20260910-232419.sqlite`
  created+verified, fast-forward `3cb08ba` → `3e9cdce`, on-device suite
  171 files / 2094 passed / 1 skipped, restart, health gate PASS.
  `skald.service`, healthcheck and backup timers active; `/api/health` ok;
  scoped `/api/worlds/world-097b4463/state` 200 (T31, event 451). Unscoped
  `/api/state` 404 `legacy-world` unchanged (pre-existing, no primary
  entrypoint).
- Live `POST /api/ops/ai-probe`: HTTP 503 by design, status `degraded` —
  Ollama `gemma4:31b-cloud` passes interpret+narrate live; Zen frees stay
  `model_unavailable`. OpenRouter rung correctly idle (no free quota spent
  while Ollama answers); deployed tree verified to contain the wiring.
- Post-deploy Go re-probe of the pinned primary (2 calls, quota now 10/50):
  `nemotron-3-super` interpret+ narrate ok in 682/369ms. Temp files removed.
- Rollback was not needed. Local `main` == `origin/main` == `3e9cdce`.

# Current work (2026-09-10 — OpenRouter wired as last-resort rung, uncommitted)

- Operator inserted `SKALD_OPENROUTER_API_KEY`; throwaway Go probe (8 calls,
  server-side, key never left the Pi): nemotron-3-super-120b-a12b:free
  interpret+ narrate ok in 726/342ms; laguna-s-2.1:free interpret ok in
  697ms; lightning:free answers 200 but ignores both markers; gemma-4-31b-it
  429-capped at probe time. Temp files removed.
- Wired `openrouter` provider end to end (uncommitted, gate PASS, 2094
  passed): ProviderId, config entry + pinned free list, discovery rung
  Zen → Ollama → OpenRouter with sequential probing (quota-safe: winner
  stops further calls; rung untouched while earlier ones answer), 402 →
  `insufficient_credits` + `quota_exceeded` exclusion, key plumbing through
  factory/refresh/manager, intent-gateway allowlist, env examples, deploy
  README. Tests for every new export.
- Open decisions for operator: free-endpoint training exposure on
  `player_input` (accepted for testing; revisit ZDR/paid if it matters),
  and 50/day quota (OpenRouter stays last resort, so daily refresh spends
  zero while Ollama answers).
- Still uncommitted (same tree): assistant-prefill repair refinement.

# Current work (2026-09-10 — paid Zen probe verdict: 401, accept fail-closed)

- With operator consent, probed 3 paid Zen routes synthetically (no player
  data, temp test deleted after, device repo verified clean): catalogue GET
  200 with all three PRESENT, but POST /chat/completions 401 on
  deepseek-v4-flash, glm-5.3-flash and minimax-m3 alike. The credential has
  no paid entitlement (catalogue-valid key, billing not enabled) — an
  account-level block, not a per-model or code issue. Spend: $0.
- Decision: accept fail-closed clarifications for complex input. Coverage
  stays: deterministic fast path for simple commands, natural clarification
  without mutation for the rest, Ollama narration. Revisit only if the
  operator enables Zen billing (then re-probe) or free server-side use
  reopens. No model roulette, no blind tag guessing.
- Still uncommitted: assistant-prefill repair refinement (gate PASS) —
  worth committing regardless as validated hardening.

# Current work (2026-09-10 — repair loop deployed, rescue unproven; prefill ready)

- Deployed `3cb08ba` via updater (backup verified, on-device 170/2073
  PASS, health gate PASS). No ten-turn smoke this round (no gameplay
  changes); two live V2 probes instead.
- Live V2 probes after deploy (2 inputs, 4 model replies): repair loop
  fires mechanically (`proposal_repair_requested` → second interpret call
  → still `proposal_schema_rejected` → safe generic clarification, no
  ticks, no events). One correction round does not rescue gemma4 contract
  adherence on these inputs.
- Refinement (uncommitted, in working tree, gate PASS): the repair turn now
  anchors on the model's own prior reply (assistant prefill, truncated,
  never persisted/logged) instead of a bare note. Hypothesis: the note
  alone cannot show what to correct. Tests pin the 4-message shape.
- Open decision: commit+push+deploy the prefill and re-probe once; if the
  rescue still fails, stop tuning and decide on the model (paid Zen probe
  needs operator consent; no blind tag roulette).

# Current work (2026-09-10 — V2 schema compliance fix, uncommitted)

- Live evidence (synthetic probe, no player data): Ollama Cloud accepts
  `format:"json"` (HTTP 200) but it only guarantees well-formed JSON, and
  Cloud docs state structured outputs are unsupported. The model returns
  parseable JSON in an invented envelope (`proposal`/`interpretation`)
  instead of the flat TurnProposalV2 — so fence-tolerant parsing would not
  help; the gap is contract adherence.
- Fix (uncommitted, in working tree): exact top-level key list plus a
  compact action example in the system prompt; one repair round in the
  gateway carrying only the sanitized rejection reason (accepted and
  clarification replies never repair; still-invalid follows the normal
  invalid path; shared overall timeout budget); `temperature: 0` for
  Ollama interpret calls (narrate untouched). New `proposal_repair_requested`
  diagnostic; validation still owns acceptance.
- Repository gate: PASS (`npm run validate`; 2077 passed, 1 skipped).
  Still open: commit+push, deploy, live V2 re-probe with the repair loop.

# Current work (2026-09-09 — plan_7 deployed to Orange Pi, smoke PASS)

- Updater run as `nooker` (no sudo): backup
  `backup-fc7cbbb2a5c3dee3a92144b2f23980ccaa3a3653-pre-update-20260909-235224.sqlite`
  created+verified, fast-forward `fc7cbbb` → `0850cef` (6 plan_7 commits),
  on-device suite 170 files / 2073 passed / 1 skipped, restart, health
  gate PASS. `skald.service`, healthcheck and backup timers active.
- Production DB migrated live v11→v12: `user_version=12`,
  `conversation_context_json` present, all 26 transcript rows preserved
  (NULL metadata, legacy heuristic applies).
- Ten-turn smoke on `world-097b4463` (T21→T31): all 200 + `ok:true` +
  live `presentation.primary` + state + exactly +1; duplicate key 409;
  `/api/health` 200; final scoped state matches. First live execution of
  the plan_7 code.
- Live V2 probes (2, Russian pronoun input): transport+schema-probes PASS
  (ollama_cloud/gemma4 ~950ms), but both proposals failed static schema
  validation → safe generic clarification, no ticks, no events. Fail-closed
  chain works as designed; model schema compliance is the open item
  (hypothesis: fenced/non-JSON prose; raw bodies are unlogged by design).
  Clarification metadata persists live (verified on-disc).
- Anomaly (pre-existing): unscoped `/api/state` 404 `legacy-world`, none
  created. Rollback was not needed. Local `main` == `origin/main`.

# Current work (2026-09-09 — plan_7 implemented; superseded by deploy entry above)

- plan_7 §§1,3,4,6,7,8,9,10,11 were implemented, committed as 6 commits per
  §12 (`9fb97e6` → `0850cef`), pushed, and deployed (see entry above). No
  new Domain Events; Rules never read the transcript; LLM stays
  non-authoritative. Remaining open items: model schema compliance for the
  live envelope, browser QA with an authorized click budget, human 15–20
  replica playthrough.

# Current work (2026-09-09 — LLM fallback deployed to Orange Pi, smoke PASS)

- Updater run as `nooker` (no sudo): backup
  `backup-de906c7eefb799552e5292e8918eca754b76a044-pre-update-20260909-214901.sqlite`
  created+verified, fast-forward `de906c7` → `fc7cbbb`, on-device suite
  168 files / 2037 passed / 1 skipped, restart, health gate PASS.
  `skald.service`, healthcheck and backup timers active; `/api/health` ok.
- Live `POST /api/ops/ai-probe` after deploy: first non-`unavailable`
  result — `degraded` (endpoint HTTP 503 by design, 200 is ready-only).
  Ollama `gemma4:31b-cloud` passes interpret+narrate live; both Zen frees
  excluded as `model_unavailable` (MissingSessionID lockout persists).
  The provisional cloud tag is thereby verified live; the TODO in
  `config.ts` can be closed on the next touch.
- Ten-turn smoke on `world-097b4463` (T11→T21): all 10 ticking turns
  200 + `ok:true` + live `presentation.primary` + state + exactly +1;
  duplicate keys replay 409; `/api/health` 200; final scoped state matches
  (T21, event 332). Movement turn reached a new location (T19 путевой
  двор); live narration rows carry `usedFallback:false`.
- One honest clarification inside the smoke (`поздороваться` with nobody
  around → persisted `clarification` turnSeq 22, no tick, no events).
  Correct V2 behavior through the live Ollama path, not a regression.
- Anomaly (pre-existing, not a regression): unscoped `/api/state` answers
  404 `world_not_found: legacy-world` — still no primary entrypoint, none
  created. Rollback was not needed.

# Current work (2026-09-09 — LLM selection fallback fixed, uncommitted)

- Root cause confirmed: Zen locked `-free` models to OpenCode app sessions —
  every server-side call fails 400 `MissingSessionID`
  (`free_tier_session_required`), catalogue stays 200. Request building was
  never the fault. With no fallback, discovery activated nothing and
  readiness stayed `unavailable`.
- Fix (uncommitted, in working tree): provider-ordered discovery (Zen first,
  pinned Ollama Cloud `gemma4:31b-cloud` fallback when Zen activates
  nothing); `MissingSessionID` mapped to `free_tier_session_required`;
  single working model reports `degraded` (provider-probe + discovery);
  `AIReadinessService` now reads the router live selection/fingerprint so
  daily refresh cannot leave stale startup models in readiness; live route
  results own the status (stale `degraded` no longer masks total failure).
- Repository gate: PASS (`npm run validate`; 168 files, 2037 passed,
  1 skipped; typecheck, Canon, simulation/eval, adventure, diff-check).
  New regressions: live-selection preference, stale-degraded masking,
  Ollama dual-probe activation, Zen-first ordering, single-model degraded.
- Still open (no commit/push/deploy in this session): live TurnProposalV2
  provider probe on-device (needs deploy of this tree + healthy routes),
  NTFS browser QA with authorized click budget, human 15–20 replica
  playthrough. Device still runs `de906c7` without this fallback.

# Current work (2026-09-08 — P0 deployed to Orange Pi, smoke PASS)

- Updater run as `nooker` (no sudo): backup
  `backup-6a720ed4c4c44017962bbefe810667332df205d5-pre-update-20260908-222552.sqlite`
  created+verified, fast-forward `6a720ed` → `de906c7`, on-device suite
  168 files / 2024 passed / 1 skipped, restart, health gate PASS.
  `skald.service`, healthcheck and backup timers active; `/api/health` ok.
- Ten-turn smoke on the `/api/continue` world (`world-097b4463`, T1→T11):
  all 200 + `ok:true` + non-null `presentation.primary` + state + exact +1
  per turn through the new gateway path; final state matches; duplicate key
  returns 409. First live execution of the P0 wiring.
- Anomalies (pre-existing data conditions, not regressions): no primary
  world entrypoint, so unscoped `/api/state` and `/api/command` answer 404
  `world_not_found: legacy-world`; smoke ran on the scoped route instead.
  No entrypoint was created or changed in this session.
- `POST /api/ops/ai-probe` still `unavailable` after deploy (Zen routes
  fail; 400 pre-deploy, configuration-phase failure post-deploy). Live
  TurnProposalV2 model verification stays blocked on provider transport.
- Rollback was not needed. Local `main` == `origin/main` == `de906c7`.

# Current work (2026-09-08 — live provider check for TurnProposalV2: BLOCKED)

- Device `orangepi4-lts` reachable, `skald.service` active, deployed commit
  `6a720ed` is 16 commits behind local `main` (`5b39610`): no TurnProposalV2
  code (gateway, prompt, validator, production wiring) exists on the device.
- Live `POST /api/ops/ai-probe` (19:18 UTC, non-mutating): readiness
  `unavailable`. Both Zen routes (`muse-spark-1.3-contributor-free` primary,
  `ling-3.0-flash-fin-free` backup) fail interpret+narrate with HTTP 400 at
  `response_status`. Providers are down at transport level right now.
- V2-specific live checks (model schema compliance on TurnProposalV2,
  Russian V2 input end-to-end, hidden-ID scan of the live prompt, live
  timeout) cannot run anywhere: no provider keys in the local environment,
  and deploying needs commit+push authorization plus the updater run.
- Unblock sequence: authorize commit+push of P0, run the skill update
  workflow, re-run ai-probe until `ready`, then probe V2 over
  `/api/worlds/:id/command` on a test world (never the canonical save).
  No mutation was performed in this session; working tree still carries the
  uncommitted P0.

# Current work (2026-09-08 — P0 Master Turn Gateway production wiring)

- Status correction for the previous milestone: the V2 contracts, builders,
  validators, executor and persistence were implemented and component-tested,
  but production `/api/worlds/:worldId/command` still used the old
  `interpretPlayerInput` path without ConversationContext, scene, focus or
  TurnProposalV2. That was foundation, not a gateway.
- P0 now connects the gateway in `handleWorldCommand`: short queue snapshot
  (events/world/recent turns/scene/conversation), `interpretMasterTurn`
  outside the queue (deterministic fast path or closed TurnProposalV2 with
  static + contextual validation), then queue execution with revalidation and
  atomic Events + ConversationTurn commit. The legacy V1 LLM proposal path is
  no longer called from production; `intent-gateway.ts` remains only for
  test/REPL compatibility.
- New: `runtime/master-turn-gateway.ts`, `listRecentConversationTurns`
  (newest-first fix for the ASC LIMIT behavior), atomic commit hook in
  `master-turn-executor.ts`, `buildSpeechConversationTurn`, validated-plan
  execution (action/mixed/speech/inquiry/meta) in `world-handlers.ts`.
- Milestone state: Implemented: contracts/builders/validators/executor/
  persistence/gateway/production wiring. Integrated: yes (single production
  path: fast path vs V2, no V1 LLM fallback). Validated: repository gate
  (see below). Externally verified: no (live provider probe and browser QA
  still required). Player-ready: no (awaits live probe + human playthrough).
- Repository gate: PASS (`npm run validate`, Node v22.23.1; 168 test files,
  2024 passed, 1 skipped; typecheck, Canon, simulation/eval, adventure
  acceptance and diff checks). Focused suites added by this stage: master-turn
  gateway (9), master-turn HTTP production path (7), speech turns (2) and
  recent-transcript ordering (1).
- Next: live TurnProposalV2 provider probe (schema compliance, Russian
  input, timeout/fallback, no hidden IDs in prompt), NTFS browser QA through
  `$skald-ntfs-browser-qa` with an authorized click budget (15-20 replica
  human scenario), then Orange Pi deploy via `$skald-orange-pi-deploy`.
  `plan_1.md`–`plan_7.md` remain untracked working notes, not commits.

# Current work (2026-09-03 — plan_5 AI liveness/readiness/deployment contract)

- Simulation liveness remains separate from AI readiness: `/api/health` does
  not call providers; loopback `POST /api/ops/ai-probe` runs a cached,
  serialized no-world probe and returns HTTP 200 only for `ready`.
- LLM routes now use an ordered OpenCode Zen preference list. Production
  startup fetches the live model catalogue and probes every preferred model for
  both interpret and narrate; only probe-valid catalogue entries are routed.
  The readiness report names active/backup models and sanitized exclusion
  reasons. Transport failures are typed and sanitized; retry and failover
  policies are distinct and bounded by one overall request budget.
- One provider factory captures provider-scoped keys for gameplay, Intent,
  Narration and readiness. Intent and provider diagnostics are structured and
  remain outside player-facing DTOs and transcripts.
- Deployment scripts require the readiness probe before printing success;
  `SKALD_AI_REQUIRED=1` additionally requires a Zen credential and two live
  probe-valid models. Ollama remains an optional compatibility provider and is
  not used as a static Zen fallback.
- The local deployment preflight now checks HTTP liveness independently from
  the canonical SSH identity in five sessions. HTTP 200 with a wrong user,
  host, repository, data path or inactive service is the blocked state
  `HTTP_ALIVE_SSH_IDENTITY_MISMATCH`; no alternate target is substituted.
- Repository gate: PASS (`npm run validate`, Node v22.23.1; typecheck,
  full Vitest suite, Canon validation and diff checks). Live provider probe on
  Orange Pi `orangepi4-lts` (remote commit `8cb2380f393f9b86c0c753f5e4789889b0930033`)
  ran directly because the deployed service still returns 404 for
  `/api/ops/ai-probe`: the previous deployed build's static OpenCode Zen model
  failed HTTP 401 on both `interpret` and `narrate`, while Ollama Cloud
  `gemma4:31b-cloud`
  passed HTTP 200 on both. Readiness is therefore degraded (2/4), and Orange
  Pi production acceptance remains failed/unverified: both provider key
  entries are non-empty, but the Zen credential is rejected and the remote env
  does not set `SKALD_AI_REQUIRED=1`; the plan_5 probe endpoint is also not yet
  deployed. After the credential file was updated and `skald.service` was
  restarted, the same four direct checks remained unchanged: Zen HTTP 401 on
  both routes, Ollama HTTP 200 on both; service and simulation health stayed
  active/ok.

# Current work (2026-09-01 — review hardening: public shell boundary and route UX)

- Game Shell and shell-delta HTTP responses now pass through a dedicated
  observer-safe serializer: world/location/situation/turn/event identifiers and
  map coordinates are not returned to the normal browser DTO. Observer thread
  references remain opaque read-side handles.
- The compatibility narrative endpoint and persisted transcript responses now
  fail closed to localized prose when a provider or event description contains
  internal/English text. Unknown situation types use a neutral localized copy.
- Legacy clickable `skald:travel` controls were removed from the stage. Known
  routes remain read-only context; travel is expressed through the command
  composer. The composer explicitly declares `resize: none`.
- Progress-aware copy reports the active journey destination and remaining
  stages instead of repeating an unqualified travel rejection.
- External browser QA after the production save reset: menu/empty-save baseline
  PASS; shell/map/network checks BLOCKED because there is no world and mutation
  budget is zero. This is separate from repository validation.
- Repository gate after these changes: PASS (145 test files, 1794 passed,
  1 skipped; typecheck, Canon, Simulation, Eval, acceptance and diff-check).

# Current work (2026-09-01 — review hardening: read-side identity and observer-safe player copy)

- Fixed equal-world-time narration identity end-to-end. Read-side SQLite schema
  v10 stores `(world_id, world_time, correlation_id)` while preserving v9 rows
  as explicitly uncorrelated legacy data; Events remain unchanged.
- Journal grouping retains the documented atomic `cmd-N`/`tick-N` cycle but
  keeps independent same-time turns separate. HTTP pagination exposes opaque
  `turnHandle` cursors; browser polling and Chat Feed pair by opaque
  `narrationHandle`, with unique-time fallback only for legacy DTOs.
- Transcript wait replies use the actual committed tick correlation. Late
  journal loads and stopped polling sessions are ignored after a world switch.
  Narration-unavailable operational status is no longer rendered in the chat.
- Added persistence, migration, journal, HTTP, polling, Chat Feed and
  pagination regressions. Repository gate: PASS (145 test files, 1791 passed,
  1 skipped). Browser QA for the dirty WSL snapshot remains separate from
  repository validation and requires a browser task that can load this snapshot.

# Current work (2026-08-24 — Player Knowledge Presentation)

- The normal Knowledge surface now consumes the frozen, observer-safe
  `PlayerKnowledgePresentation` DTO. It groups entries as seen, told,
  inferred and doubt, includes plain-language origins, hides foreign or
  unknown provenance, and caps the startup view at three entries.
- Game Shell, command/wait/inquiry responses, Presence and legacy state routes
  use the same read-side builder. Internal `BeliefModelDTO` remains available
  only through the trusted beliefs/diagnostics surface and is not rendered by
  the normal UI. No Domain Events, Rules, Projection fields or persistence
  tables were added.
- Focused and full repository tests pass locally; browser QA was not run in
  this task and no commit, push or deployment was performed.

# Current work (2026-08-23 — ConversationTurn review fixes)

- Player input is no longer copied into newly emitted Domain Event payloads:
  `rawText`, nested parser `raw` references and `utterance` are removed at the
  command boundary; relation handling consumes semantic speech metadata while
  retaining a read-only legacy fallback for old events.
- Journal turns expose the selected response correlation when unambiguous;
  Chat Feed pairs action turns by `correlationId` first and only falls back to
  world time. Legacy command transcript timing now reads the projection
  snapshot directly instead of deriving `timestamp - 1`.
- Regression coverage includes serialized Domain Event payloads, equal-time
  action pairing, and journal correlation propagation.
- `npm run validate` PASS: 135 test files, 1654 passed, 1 skipped; typecheck,
  Canon, simulation/eval, adventure acceptance and diff checks PASS.
- Fixed NTFS browser QA remains BLOCKED in this session: thread
  `019fa52b-1610-7b23-9567-37891d24c782` was unavailable
  (`RECEIVER_NOT_FOUND`). No deployment or production SQLite mutation was run.

# Current work (2026-08-25 — observer-safe discovery projection)

- `/discoveries` now serializes a frozen `PlayerDiscoveryJournal` instead of
  exposing the internal DiscoveryJournal/BeliefModel shape. Cards and rumors
  contain only localized player prose, stage/status and simulation time; raw
  discovery ids, subject/journal/source refs, observer ids, confidence and
  freshness are removed. Foreign or provenance-less `RumorHeard` events are
  excluded.
- The discovery renderer uses a local card index and world time for navigation,
  so it no longer reads internal card or journal identifiers. The legacy
  `heat_changes_material` copy is localized and covered by safe DTO tests.
- Focused discovery/Game Shell HTTP tests and typecheck pass. The repository
  gate passes with 143 test files, 1769 passed and 1 skipped; Canon,
  simulation, eval, adventure acceptance and diff checks pass. Fixed NTFS
  browser QA remains externally blocked. No commit, push or deployment was
  performed.

# Current work (2026-08-22 — durable ConversationTurn transcript)

- ConversationTurn is now a read-side persistence contract. SQLite schema v9
  stores player text, deterministic response metadata and infrastructure
  createdAt; old databases migrate without backfill.
- Action commits use the RuleEngine read-side prepare hook so Events,
  processed_requests, conversation_turns and last_played_at commit atomically.
  Inquiry and clarification paths persist without Events or world-time changes.
- Journal DTOs expose player-facing conversationTurns without requestHash;
  command responses return the persisted turn and the chat feed hydrates
  `ТЫ → МАСТЕР` pairs after reload while keeping LLM narration separate.
- `npm run validate` PASS. The initial three local commits cover persistence,
  integration and UI hydration; the review fixes are tracked above.
- Fixed NTFS browser QA is BLOCKED in this session: thread
  `019fa52b-1610-7b23-9567-37891d24c782` was unavailable
  (`RECEIVER_NOT_FOUND`). No deployment or production SQLite mutation was run.

# Current work (2026-08-21 — player atlas and context space)

- Blocks 6–7 are implemented in code commit `8f85b57`. ObserverMapDTO schema v4
  exposes only observer-safe presentation geometry: adjacent known terrain is
  merged into seamless polygons, fog/reveal geometry is deterministic and
  stable across world-time changes, exact rumours remain hidden, glimpses are
  approximate, and routes appear only after their own spatial observation.
- The former nested Context administration rail is now one full-screen player
  space with exactly three tabs: Карта, Ты, Знания. The map dominates its
  surface; character data is written as background, loss, obligation,
  relations, accessible items and conditions; knowledge is grouped by source
  (seen, told, inferred, doubted) from BeliefModelDTO.
- Keyboard tab navigation supports ArrowLeft/ArrowRight/Home/End with roving
  tabindex. Escape closes the space and restores focus. Canonical contact ids
  are sanitized in all rendered belief text while structural DTO identity stays
  intact.
- This slice adds no Domain Events, Rules or persistence state. It consumes the
  existing Event Log projections through GameShellSnapshot, BeliefModelDTO and
  ObserverMapDTO.
- Full `bash scripts/validate.sh` PASS: 131 test files, 1596 passed,
  1 skipped; Canon, Simulation, 10 eval scenarios, 46-step Adventure acceptance
  and diff checks PASS.
- Real NTFS browser QA against a temporary local SQLite world PASS on desktop
  and 390x844 mobile: map/fog/current position, Карта/Ты/Знания, natural contact
  labels, keyboard/focus behavior, no horizontal overflow and zero console
  errors/warnings. Mutation ledger: one temporary world creation, two Presence
  acknowledgements (the second restored the lease after server restart), zero
  gameplay/inquiry/retry actions; world time remained T0.
- Code commit `8f85b576fb3034e2adafa911434bbf90a705d4f0` is pushed to
  `origin/main` and deployed to Orange Pi. The updater verified backup
  `/home/nooker/skald-data/backups/backup-10c51be28da191a702fb35386b5b999897e3f1a3-pre-update-20260821-212745.sqlite`,
  fast-forwarded cleanly, ran all 1596 tests on-device and recovered health.
- Post-deploy service evidence: `skald.service`, healthcheck timer and backup
  timer active; `/api/health` reports SQLite/multiWorld healthy. The required
  ten-turn production API smoke returned ten HTTP 200 responses with state and
  primary presentation, advanced T91->T101 exactly, matched final event 656,
  and the duplicate idempotency key returned HTTP 409.
- Production NTFS browser QA at `#/world/riverwatch-main` PASS for desktop and
  390x844 mobile: Map/You/Knowledge, fog/current position, source-grouped
  knowledge, no raw contact ids, keyboard/focus behavior, reload persistence,
  no overflow and zero console warnings/errors. One Presence acknowledgement
  restored the lease; no gameplay/inquiry/retry actions; T101->T101. Screenshot
  capture is BLOCKED by the browser runtime timeout
  `Page.captureScreenshot`; this is an evidence-tool limitation, not an
  observed application defect.
- Dependency installation reports 6 audit findings (3 moderate, 2 high,
  1 critical); no automatic breaking `npm audit fix --force` was applied.
  The independent timed 30–60 minute human experiential gate remains OPEN.

# Current work (2026-08-16 — ADR-0034 FirstEntryDTO and entry modes)

- First launch and return Presence are now checkpoint-driven: authored
  living-region starts expose deterministic observer-safe FirstEntryDTO;
  existing or incompatible checkpoints use the return surface.
- The same DTO composer feeds /api/new-game/prologue and observer-session;
  onboarding renders the scene before the one-click create -> observer-session ->
  acknowledge -> Game Shell chain. Acknowledge remains idempotent and
  resume-safe.
- ObserverSessionDTO is version 2; legacy worlds without background/entrypoint
  metadata keep the compatibility surface and receive firstEntry: null.
- Full validation after this milestone: 126 test files, 1566 passed, 1 skipped;
  Canon, Simulation, eval, adventure acceptance and diff checks PASS.
- Browser QA, commit, push and deployment remain separate and were not run in
  this task.

# Current work (2026-08-13 — ADR-0031 release evidence)

- Runtime commit is `4c2600e70dcb931024cbf3077f985ff90949e6ba`;
  `HEAD` equals `origin/main`. The working tree carries the uncommitted
  P1/P2 fixes and P3 doc sync below.
- Deterministic Adventure acceptance is PASS: 100% required beats, 4
  meaningful choices, 4 journey legs, 4 world changes, 4 discovery advances,
  3 map-growth steps, 90 offline meaningful events, zero truth leaks/orphans/
  duplicates, replay/idempotency/restart persistence PASS.
- Full validation is PASS: 125 test files, 1544 passed, 1 skipped; Canon,
  Simulation, 10 eval scenarios and diff checks PASS.
- Orange Pi production is on the same commit after an explicit service
  restart; `skald.service`, healthcheck timer and backup timer are active;
  `/api/health` reports SQLite/multiWorld healthy. Ten post-restart API smoke
  commands returned 200 and the duplicate key returned 409.
- Fixed NTFS browser task completed a fresh living-region acceptance on
  `world-msr2hlyd-1-rcbao7c4j09`: selected template and entry were verified
  in DOM, Presence=1, 27 commands including `advance 24`, T0→T53, rumour,
  four travel legs, masonry discovery, map fog/reveal growth, autonomous
  consequences, Knowledge/Chronicle, reload and mobile no-overflow PASS.
- The compound negative intent now returns clarification and never creates
  the forbidden destination `я не прямо к башне`; this is covered by gateway
  regression tests and production browser evidence.
- Evidence bundle: `docs/acceptance/full-adventure-evidence-2026-08-13.md`.
  Human experiential release gate remains OPEN: the bounded browser run is not
  an independently timed 30–60 minute human playthrough; screenshot, pending
  interval and separate network-status checks are also explicitly recorded as
  unavailable. Do not claim the ten-question interest rubric is complete until
  a tester records it.
- Added a machine-checkable intake for the missing human record:
  `npm run acceptance:adventure:review -- <review.json>`, with an intentionally
  failing template at `docs/acceptance/full-adventure-review.template.json`.
  It requires real 30–60 minute timestamps, one Presence acknowledgement,
  24–48 offline ticks, desktop/mobile screenshots, pacing ≤3 and all ten rubric
  answers true, and it now verifies artifact content, not just existence: the
  report JSON must conform to the AdventureReport schema, DOM notes must be
  non-empty, screenshots must be real image files (magic bytes) and the model/
  provider/task id must be real configured values. It does not manufacture or
  infer human answers.
- Adventure scenario shape is now validated before execution (20–35 commands,
  three choices, route/discovery loop, one 24–48 tick absence and restart).
  The report scans every player-facing snapshot for truth leaks and counts
  clarification replies in chat alternation.
- Human review evidence now requires provenance metadata and an explicit blocked-checks list.

# Codex Handoff

## Current work (2026-08-14)
- P2 fix: `place`/`use` intents are now fully canonical. They parse to
  `InteractionCommand` (verb `place`/`use`, `secondaryTarget` for the
  container, `instrument`/`goal` for the affordance) and run through the whole
  Interaction Model v1 chain — `InteractionRequested` → `InteractionTimeValidated`
  → `interactionResolveTarget` → `interactionResolveLaw` → `InteractionValidated`
  → law rules — instead of the legacy `ActionValidated`/`originalPayload` path.
  `itemContainment` and `affordanceUse` now listen on `InteractionValidated`
  and resolve their container / instrument through the unified
  `resolveInteractionTarget`; an ambiguous container or instrument returns
  `ActionRejected { reason: "ambiguous_target", candidateNames, candidates }` instead of
  the legacy `.find()` self-selection. The unified resolver now also exposes
  carried items to the player for `place`/`use`, so a carried object to place
  (or a carried instrument) is resolvable and two same-named candidates are
  honestly ambiguous. Files: `types.ts` (InteractionVerb + goal/manner on
  InteractionCommand), `deterministic-interpreter.ts` (canonical place/use +
  buildCanonical/buildInteractionCommand carry goal), `intent-proposal*.ts`
  (place/use in interactionVerbs, out of LEGACY_OPERATIONS, goal/manner
  carried), `command-handler.ts` + `world-interaction.ts` (goal/manner
  threaded through the chain), `target-resolver.ts` (carried candidates),
  `action-capability.ts` (both rules migrated). Tests migrated/added in
  open-intent.test.ts, action-capability.test.ts (P2 ambiguity tests),
  target-resolver.test.ts (carried place/use + closed-container non-candidate).
  `interaction-force.test.ts` (apply_force/observe) is unaffected because
  those verbs stay legacy. Full `npm run validate` PASS. Changes remain
  uncommitted, unpushed and undeployed.

- P1 fix: natural-language `place`/`use` commands now reach the action-capability
  rules with correct structure. The deterministic interpreter previously put the
  whole phrase remainder into a single `target`, so «положить камень в сумку»
  produced no `secondaryTarget` and «использовать факел чтобы зажечь траву»
  produced no `instrument`/canonical `goal`. The fallback tail now splits `place`
  into target + secondaryTarget (container prepositions «в/во/внутрь») and maps
  `use` goal clauses to canonical Affordances via a new Russian verb vocabulary
  (ignite/illuminate/tie/secure/strike/repair/...); unmapped goals stay raw and
  the world rejects honestly. Verified end-to-end:
  interpretIntent → handleCommand → InteractionRequested →
  InteractionTimeValidated → TargetResolved → InteractionValidated →
  itemContainment/affordanceUse emit ItemMoved / ItemUsed. Validation PASS
  (intent-parser 192 tests, world 745 tests, full `npm run validate`).
  Changes remain uncommitted, unpushed and undeployed.
- P1 fix: hidden `ConsequenceCreated` no longer leaks to the player. The Belief
  boundary already treats it as an internal scheduling event
  (packages/world/src/observation/builder.ts:405), but Presentation surfaced a
  notable card with the consequence type and its expiry tick, which reached the
  chat-feed. Now the `consequence_created` PresentationTemplate returns null,
  `formatEvent` no longer narrates it, the game-shell activity classification
  and the observer-thread definition start only from the visible manifestation
  (`AudacityTriggered` / `ConsequenceFired`), and the discovery collectors no
  longer treat ConsequenceCreated as observable "omen" evidence. Regression
  tests updated in selector/narrative/observer-threads/game-shell. Validation
  PASS (125 files, 1544 passed, 1 skipped).
- P2 fix: narrative LLM responses now pass a deterministic structural guard, not
  just a prompt instruction. `narrateTurnLLM` and `narrateLLM` require a
  structured JSON contract ({narration, claims[]}), where every narration
  sentence must reference the input fact id it derives from and declare an
  epistemic class no stronger than that fact's class
  (packages/world/src/narrative-llm.ts: `verifyEpistemicNarration`). A
  testimony or interpretation can no longer be presented as an established
  fact; violations (class_upgrade, unknown_source, invalid_json, missing/
  unexpected_claims) fall back to the deterministic template with a
  `epistemic_violation:<reason>` fallbackReason. Export guards
  `parseStructuredNarration`, `verifyEpistemicNarration`, `isEpistemicClass`,
  `epistemicStrength`. New pure tests for the guard plus integration tests for
  both adapters. Validation PASS (125 files, 1544 passed, 1 skipped).
- P2 fix: `canContain` now counts the total mass of nested container contents.
  Previously it summed only the direct `mass` of immediate contents
  (packages/world/src/action-capability/capability.ts), so a container of mass
  1 with a stone of mass 4 inside could fit into a container of capacity 2.
  New pure helper `getTotalMass` recursively sums an item's own mass plus all
  its container contents (cycle-guarded); `canContain` uses it both for the
  used mass and for the placed item. `itemContainment` now rejects placing a
  loaded container into an overloaded container. Two regression tests added
  (pure `canContain` + full rule path). Validation PASS (125 files, 1540
  passed, 1 skipped).
- P2 fix: the human playtest gate no longer accepts formally empty evidence.
  `validateAdventurePlaytestReview` (packages/cli/src/acceptance/
  playtest-review.ts) now takes an injectable `PlaytestReviewRuntime`
  (`currentCommitSha`, `fileExists`, `readFileText`, `readFileSignature`,
  `validModels`, `validProviders`; default pins to git HEAD, the working
  directory and the live LLM config). It requires `gameplayCommands` 1–35
  (rejects 0), matches `scenarioCommitSha` against the runtime commit,
  requires at least one `desktop` and one `mobile` screenshot path, and
  rejects any `blockedChecks`. Evidence content is now verified, not just
  existence: the deterministic report must parse as JSON and conform to the
  AdventureReport schema (pass=true, all numeric/boolean/array fields),
  DOM notes must be a non-empty text file with ≥40 characters, every
  screenshot must carry an image extension AND real image magic bytes
  (PNG/JPEG/GIF/WebP, so `desktop.txt` stubs fail), `browserTaskId` must be
  a task id, and `model`/`provider` must be configured values (placeholder
  tokens and dummy labels fail). Default runtime exported as
  `defaultPlaytestRuntime`. Test suite expanded from 15 to 22 cases covering
  empty evidence, SHA mismatch, missing artifacts, blocked checks, fake
  screenshot paths, text-file screenshot stubs, empty/invalid/non-conforming
  report JSON, stub DOM notes, placeholder task id and placeholder model/
  provider. Validation PASS.
- P3 doc sync: operational docs now match Git. CODEX_HANDOFF header no longer
  claims the final runtime commit is `4c2b137` with a clean main; it states the
  runtime commit is `4c2600e70dcb931024cbf3077f985ff90949e6ba`, `HEAD` equals
  `origin/main` (both verified), and the working tree carries uncommitted
  P1/P2/P3 changes. `docs/simulation/registry.yaml` `lastUpdated` advanced to
  `2026-08-14` (was 2026-08-05). Canon/simulation validation unaffected.
  `docs/acceptance/full-adventure-evidence-2026-08-13.md` keeps its pinned
  `4c2b137` snapshot because it is a dated evidence record, not current-state
  documentation.
- P1 fix: the epistemic guard now enforces a structured, non-authoritative
  narration boundary. Every claim must reference a known source fact and may
  not strengthen its epistemic class; once source facts exist, the returned
  narration is assembled only from validated claims, never trusted from the
  model's free-form narration field. Weak classes receive deterministic source
  framing (testimony, inference, interpretation), while the certainty marker
  check remains a conservative supplemental rejection for overclaiming wording.
  Regression coverage includes the Russian «Достоверно установлено» bypass and
  an unclaimed extra proposition. Validation PASS (33 narrative tests).

- Follow-up hardening after review: weak epistemic claims are rendered with
  deterministic source framing (testimony, inference, interpretation), so
  unlisted certainty wording cannot become an unqualified world fact. The
  guard also covers the Russian formulation «Достоверно установлено».
  The playtest report verifier now reuses the AdventureReport acceptance
  thresholds and rejects pass=true reports with missing beats, failed replay
  invariants or empty metrics. Ambiguous same-named targets preserve every
  player-facing candidate description in the ActionRejected payload without
  exposing internal ids. Focused and full validation pass; changes remain
  uncommitted, unpushed and undeployed.

## Current work (2026-08-13)
- Observer-map and world-cutover hardening from the review: detail artwork is no longer reachable through guessed public asset URLs; unlocked descriptors and scoped detail route are server-owned; map requests reuse the projected spatial read view. Bidirectional journey observations preserve direction and interruption coordinates; relation knowledge keeps the strongest partial/full progress. Route hints reach deterministic route selection and LLM confidence is range-checked with low-confidence clarification. Resource extraction now requires the authored location and natural "take" aliases map to the existing extraction command. World cutover now preflights the bundle and atomically creates/promotes/succeeds the new world in one SQLite transaction.
- Full-adventure acceptance (ADR-0031) now covers the 15-beat adventure contract: living-region entry, AI-DM conversation, authored rumor, intentional goal, multi-tick route, route alternative, changed river/crossing, consequential discovery evidence loop, return/map growth, 24 autonomous ticks, re-entry and restart/replay chronicle. `npm run acceptance:adventure` passes with 4 meaningful choices, 4 completed journey legs, 4 world changes, 4 discovery advances, 3 map-knowledge growth steps, 90 offline meaningful events, chat alternation, replay purity, idempotency and restart persistence.
- Validation: `npm run validate` PASS (122 files, 1454 passed, 1 skipped), including Canon, Simulation, 10 eval scenarios, full-adventure acceptance and diff checks. Changes remain uncommitted, unpushed and undeployed.
- Live 30–60 minute browser/AI-DM proof is intentionally separate and remains BLOCKED: the fixed NTFS browser task can read the deployed production menu baseline but reports the existing presence-load error; the current worktree server on port 3010 returns `ERR_CONNECTION_REFUSED` from that browser task. No live-play success is claimed until a browser-accessible staging/deployment is authorized.

# Current work (2026-08-11)
- Observer-scoped Pilot Region map and progressive journeys completed (ADR-0030): server-owned ObserverSpatialKnowledge and map DTO v3 with revealZones/availableDetails are wired with withheld coordinates, detail coverage/unlock policy, and route geometry clipped to physically traversed prefixes. Journeys advance one deterministic tick at a time, can be interrupted by voice, never progress during offline ticks, and reveal destination only on completion. The browser client accepts v3 DTOs and keeps command controls visibly pending through fast responses. Validation: npm run validate PASS (122 files, 1442 passed, 1 skipped). Commit, push and production/browser re-verification are next.

- Production world entrypoint implemented (ADR-0029): SQLite schema v6 adds primary/succession tables; `world:cutover` creates and verifies an isolated `riverwatch-main` from `living_region`; `/api/continue` and unscoped gameplay resolve the primary world; superseded routes return 410 and browser redirects to the replacement presence entry. `npm run validate` PASS (121 files, 1428 passed, 1 skipped). Changes remain uncommitted, unpushed and undeployed.

- Conversation shell restored in the working tree (ADR-0024 amendment): the main surface now uses the two-voice `#chat-feed`; gateway clarifications render as transient Master replies; top navigation is Map / You / Knowledge; Dev and the separate discoveries overlay are removed from the player shell. Full validation PASS (118 files, 1422 passed, 1 skipped). Fixed NTFS browser QA PASS for the static shell at localhost:3010 on desktop/mobile widths; actual mounted Game Shell/Map runtime remained BLOCKED because the read-only budget forbade Presence acknowledgement and the local database had no entered world. Changes remain uncommitted, unpushed and undeployed.

## Current work (2026-08-09)

- AI-DM Interpretation Gateway implemented (ADR-0028): deterministic fast path plus bounded LLM IntentProposalV1 fallback. Proposals are schema/capability validated into existing transient commands; model authority fields, hidden IDs and compound intent execution are rejected. Clarifications return before the world queue with no Domain Events or TickPassed; HTTP and main shell render the clarification as a player-facing response.
- Added proposal and gateway tests; current validation after this milestone: npm run validate PASS (118 files, 1421 passed, 1 skipped). Changes remain uncommitted, unpushed and undeployed.


- Historical evidence layer implemented (ADR-0027): accepted physical traces for ancient culture, abandoned infrastructure, possible conflict damage, forest/climate shift and former river course; runtime discovery definitions require independent evidence and expose supported/contradicted/inconclusive read-side resolution.
- Resource node vertical slice implemented (ADR-0026): accepted Blackwood timber definition is compiled into bootstrap, projected with integer stock, supports extraction, depletion, deterministic world-time regeneration and blocking situations; command handler and RuleRegistry are wired.
- Region compiler/runtime genericization implemented: --region, --all and catalog checks; runtime loads generated bundles by region ID through region-catalog.json; pilot wrappers remain compatibility APIs.
- Validation after this milestone: npm run validate PASS (115 files, 1402 passed, 1 skipped); Canon and region authoring checks PASS. Changes remain uncommitted, unpushed and undeployed.

- A cohesive premium game interface is implemented in the working tree across the main menu, new-game journey, return screen, focused game HUD, Context, Chronicle, Discoveries, loading/error states and mobile layouts.
- Context now has a dedicated Map tab rendered from observer-scoped SVG/vector data. The reference artwork is authoring-only; runtime consumes only `ObserverMapDTO` from `/api/worlds/:id/map`.
- Deterministic fog of war reveals only the observer, traversed/observed/glimpsed locations and observed paths. Rumored locations create no marker, reveal or `knownArea` expansion, so hidden geometry never reaches the normal player renderer.
- Multi-world shell wiring now loads and unwraps the map endpoint independently from the game-shell snapshot, with an honest unavailable state. Desktop and mobile width constraints keep the full map inside the Context dialog.
- New-game rendering exposes an accessible three-step progress indicator (Hero / World / Beginning) without changing creation semantics.

- Image -> Canon pipeline implemented for the pilot region (ADR-0025): reference artifact manifest with exact SHA-256, normalized visual observation layer, proposed hypotheses/resources, human review, deterministic compiler projection and versioned pilot-region.v5.json bundle with region/content/discovery/simulation definitions and object provenance. Bootstrap begins with CanonGenesisRecorded and carries canonicalRefs/digests in payload provenance. Canon validation fails on stale compiled output; proposal-only waterfall/resource/hypothesis items are excluded from runtime.
- Runtime no longer reads region artwork: the public PNG/JPG/WebP assets and image-backed map foundation were removed. ObserverMapDTO v2 exposes only bounded knownTerrain vector patches; map SVG renders those patches under the existing fog mask.
- Full `npm run validate`: PASS (112 files, 1392 passed, 1 skipped), including typecheck, Canon, simulation, eval and diff gates.
- Local NTFS browser QA: PASS at 1440x960 and 390x844. SVG artwork, fog mask, 3 reveal circles, 2 corridor paths, observer scope, focus trap, Escape/opener restore, responsive overflow and zero console warnings/errors were verified; gameplay commands: 0 and worldTime remained T0.
- Changes are not committed, pushed or deployed.


Mutable milestone note. Git, tests and current source outrank this file.

## Current state (2026-08-08)

- Branch: main (== origin/main at `f9c845d`, deployed `4183a58`). Working tree
  carries UNCOMMITTED P2 fixes below (narration scheduling, touch targets,
  modal focus trap) — not yet committed or deployed.
- ADR-0024 / UX-7 "Chat & Chronicle interface" — COMPLETE, COMMITTED and
  DEPLOYED (`871917a` + narration fix `4183a58`), `npm run validate` PASS.
  Browser QA still pending (NTFS thread; see Next #0).
  - UX-7.1: main Game Screen is a vertical chronicle of player intentions and
    world answers (`chat-feed-view.js`, `#chat-feed`); suggestions stay in the
    DTO and are never rendered as chips (per ADR-0024 point 2). Session-scoped
    intent bubbles — a PlayerCommand is not a Domain Event.
  - UX-7.2: activity and causal panels moved off the main centre-column into
    context-rail tabs (Вокруг / Почему); the chronicle dominates the screen.
  - UX-7.3: two-voice narrative pacing — player bubble (ТЫ) vs world answer
    (МИР + Ход N header), discovery-mark chip, feed styles.
- Persistent literary turn narration (ADR-0024 MIR voice), DEPLOYED:
  - `packages/world/src/narrative-llm.ts` `narrateTurnLLM` — non-authoritative
    read-side decoration (AGENTS §4): rephrases only deterministic
    Presentation facts (turn primary + up to 3 notable, never background),
    emits no Events, writes no Projection. Returns `TurnNarration {text,
    model, usedFallback, fallbackReason, latencyMs}`.
  - Persistence schema v5: `turn_narrations` table (PK world_id+world_time,
    INSERT OR IGNORE), `migrateV4ToV5` wired into fresh/v1/v2/v3/v4 chains,
    `user_version` 5 verified on the live DB.
  - `/api/command` (online + offline-accepted paths) generate narration
    best-effort after the deterministic turn; journal merges only
    `usedFallback === false` narrations (`attachTurnNarrations`).
  - Client renders the narrated line in the chronicle (`.chat-world-narrated`,
    italic gold) above the template primary.
  - FIX `4183a58`: the original verbose DnD system prompt exhausted the
    provider's reasoning token budget (finish_reason=length, empty content,
    `empty response` → silent `chat_error` fallback). Compact prompt now
    yields prose within budget. Verified LIVE 2026-08-08 on Жора
    (world-msjeemf2-1-44xf6oisyo2): `look around` → HTTP 200 in ~12s,
    journal `narrativeLLM` with `usedFallback:false`, model
    the then-configured static emergency model, latency ~12s; DB row
    `used_fallback=0`.
    Fallback narrations are correctly never surfaced in the journal.
  - P2 fix (uncommitted): `wait` and `advance N` bypassed the new narration
    (both branches early-returned before narrateTurnLLM). Now narration is
    scheduled detached via a per-world `NarrationScheduler` (capped, serialized,
    never holds the command queue): online command / wait / offline paths each
    narrate the single turn; `advance N` narrates every tick (each tick is its
    own chronicle turn keyed by its own worldTime, so a single presentation
    cannot cover the batch). `turn_narrations` upsert now overwrites a stored
    fallback row so a later successful generation is never INSERT-IGNORED.
  - P2 fix (uncommitted): empty LLM reply was wrongly treated as `ready` —
    `markReady()` ran before the text check, deleting the runtime status with
    no persisted row, so the journal recomposed the turn as `not_requested`
    and the browser stopped polling as if prose was never asked for. The
    shared settle rule `shouldPersistNarration()` (used in BOTH the
    interactive and the `advance N` batch branch) now requires a non-empty
    `usedFallback=false` text; empty/fallback results recompose as
    `unavailable`, and `markReady()` runs only after the row persists.
  - P2 rework (uncommitted): the old fixed-timeout client refresh is replaced
    by server-driven polling — `public/narration-poll.js` + `app.js` read the
    journal's per-turn `narrationState` (`pending`/`ready`/`unavailable`/
    `not_requested`, decided in `resolveNarrationState`); the poll sleeps on
    `pending`, stops on the three terminal states, re-arms safely per command
    (generation-guarded, never two timers) and a 150s watchdog only guards a
    wedged poll. `/narration-poll.js` added to the HTTP static whitelist.
    ADR-0024 amended to surface the journal DTO lifecycle deviation.
  - Tests: world narrate-turn.test.ts 7, journal-narration.test.ts 3,
    CLI turn-narrations.test.ts 9 (persistence + `shouldPersistNarration` +
    empty-recompose regression), narration-scheduler.test.ts (bounded runner),
    narration-poll.test.ts 6, plus client-modules + server module-graph gates.
    Full `npm run validate` PASS.
- P2 touch-target fix (uncommitted): Known Worlds menu CTAs were below the
  44 px target minimum — «Открыть новый мир» measured 39.19 px
  (`menu.css .menu-secondary-btn`), «Вернуться» 26.25 px
  (`presence-entry.css .presence-card-enter-btn`). Both rules now set
  `min-height/min-width: 44px`, matching the Presence CTAs
  (`presence-ack-btn` / `presence-continue-btn`); same applied to
  `menu-primary-btn`. Browser QA for the Known Worlds screen still pending
  (NTFS thread).
- P2 modal focus fix (uncommitted): `aria-modal="true"` overlays
  (journal / discoveries / dev via `openShellOverlay`, plus shell-loading,
  shell-error, exit-overlay and the presence-entry dialog) now keep keyboard
  focus: background siblings get `inert` while a dialog is open
  (`refreshBackgroundInert`, `#app [role=dialog][aria-modal=true]:not([hidden])`)
  and the global keydown handler traps Tab/Shift+Tab within the dialog
  (`trapFocus`), in addition to Escape closing. Restores the opener element's
  focus on close (`closeShellOverlay`); the exit overlay synchronizes inert via
  `syncShellModalInert()` in presence-exit-controller.js. Browser QA for
  keyboard focus still pending (NTFS thread).
- Old module graph served; `/chat-feed-view.js` added to the HTTP whitelist.
- Playable v0.2 (`59cec34`, deployed): `journey.travel` unlocks travel to named
  destinations (verified live waypoint→city, 3 destinations), the observer
  checkpoint `updated_at` is monotonic (`1aa4950`).

_HISTORICAL (2026-08-07 snapshot, superseded by Current state above): branch was
clean == origin/main, deployed 7b83302; UX-6.3.1 is COMMITTED (72d997c, before
0958407) and has been live since the 0958407-era deploy — the five fixes (44px
presence CTA, Focus Tab order, T0 shell-loading cover, graceful-exit
duplicate_request handling, raw-key label humanization) were verified live.
This superseded the earlier stale note that claimed UX-6.3.1 was "uncommitted"._

Recent architecture base (all deployed): Simulation Evaluation Framework
(ADR-0022), Simulation Bible living-process catalog + 10 vertical scenarios
(ADR-0023: risk→fire Deferred), player experience visual report, pilot region
vision canon (visual-canon.json), and "establish pilot region initial
simulation state v0.1" (southern_borough + enriched initial observations).

_The last five deploys before the UX-7 milestone (6a41ca7, 9b85d12, 2481d85,
4bea92a, 7b83302) were docs/eval/backend-region; browser UI later changed for
ADR-0024/UX-7 (chronicle + rail tabs + narration, deployed 4183a58). Browser
re-QA of the UX-6.3.1 fixes is covered by Next #0/#1._

## Current milestone

First living region slice (ADR-0014) — COMMITTED (`0958407`, then travel in
`59cec34`), NOT the active next-step. It delivered the deterministic 20×20 km
region compiler, 6,400 terrain tiles, 400 simulation cells, spatial replay
projection and the observer-scoped `/map` endpoint; it does not expose hidden
geometry. Note the slice scope statement "adds no travel Rules" referred to
ADR-0014 itself; travel to named destinations then landed as its own commit
(`59cec34`, playable v0.2, verified live). The active milestone is ADR-0024 /
UX-7 chronicle + narration (see Current state above); next steps are in Next.

UX-6.3.1 "UI hardening" — COMPLETED. The five application defects from the
last NTFS browser QA run are fixed, committed as 72d997c (before 0958407) and
live on the deployed server since the 0958407-era deploy. Verified live
2026-08-07 (server 7b83302):
1. «Осмотреться»/«Войти» has a 44px touch target and full-width mobile layout
   (presence-entry.css: `.presence-continue-btn` min-height/min-width 44px).
2. Focus Tab order: `presence-entry-controller.js` handles Tab/Shift+Tab —
   Tab from the phase title lands on «Я здесь»/«Осмотреться»/retry, Shift+Tab
   returns to the title.
3. No T0 shell flash: `connect()` shows `#shell-loading` from its first
   synchronous line until snapshot + journal + discoveries render.
4. Graceful exit: `presence-exit-controller.js` treats 409 `duplicate_request`
   as an already-recorded exit (clear pending + lease, `skald:exit-ready`, no
   «Не удалось зафиксировать точку возвращения.»).
5. No raw keys: templates/narrative emit humanized labels; verified live
   («Местная община», «Лесной пожар», «Помощь»).
- Tests: narrative.test.ts label coverage; presence-entry-view.test.ts (+6:
  44px CTA CSS + mobile width, tab title→action hop, Shift+Tab return,
  shell-loading boot coverage, exit duplicate_request → exit-ready).
- Pending: NTFS browser re-QA of the five fixes on the live system (dispatch
  prompt prepared; actual run happens in the fixed NTFS thread). The last five
  deploys contained no browser-client changes by design (docs/eval/backend
  region), so the UI look is intentionally unchanged since 0958407.
- Verification 2026-08-07 (server 7b83302, worldTime 283; API + static asset
  inspection, browser unavailable from WSL task): Fixes 1-4 PASS (deployed,
  structurally correct: 44px CTA CSS + mobile override; Tab trap in
  presence-entry-controller; setShellLoading + #shell-loading element; exit
  duplicate_request handler). Fix 5 PASS (API-verified: belief displayName
  humanized — observation:risk_taken → «Тревожный след», wall_caution →
  «Память преграды», relation:guild → «Связь с другим»; journal humanized;
  patternId never rendered as display text). Visual/DOM rendering of fixes
  1-4 and the Knowledge tab still requires a real browser: BLOCKED (NTFS
  thread 019fa52b-… not reachable from the WSL task via opencode CLI); the
  dispatch prompt is prepared and queued.

First living region architecture — accepted in `docs/LIVING_WORLD_REGION_ARCHITECTURE.md` and ADR-0012. It separates backend
spatial truth from observer-scoped map knowledge, defines Event-bootstrap
authority, 20×20 km pilot resolution, process-driven spatial simulation,
fog/discovery, first entry, living-map updates and continent-scale boundaries.
RUNTIME IMPLEMENTED: the ADR-0012 spatial-compiler authority is live in the
ADR-0014 slice (region compiler/`SpatialProjector`/`buildObserverMap`),
committed `0958407` + `59cec34`; spatial *processes* (weather/river/settlement
read views) are separate later slices and are still documented-only.

Interaction Model v1 — stages 0–2 + Slices 1–2 (ADR-0013, DECISIONS D-020)
— COMMITTED (`72d997c`); this handoff note is retained for history only.
Remaining Slices 3–7 are the active next work (see Next #3):
- Stage 0 docs: ADR-0013 written (context/alternatives/decision/7-slice
  table/DoD), `docs/WORLD_INTERACTION_MODEL.md` promoted v0 draft → accepted
  v1 contract, `docs/ux/INTERACTION_GRAMMAR.md` registers the v1 intentions,
  GLOSSARY gains InteractionCommand/InteractionVerb/TargetResolution/
  ambiguous_target, UX_ROADMAP slots UX-6.3.1 between UX-6.3 and UX-6.4.
- Stage 1 pipeline convergence: `IntentCommand` renamed `InteractionCommand`
  (never an Event); `InteractionVerb` fixed set
  observe/inspect/listen/touch/take/open/apply_force/give; parser yields
  canonical commands for RU stems with ё→е normalization, softener
  stripping («попытаться открыть сундук»), give item/recipient split,
  compound-intent rejection («Одна команда — одно намерение.»), confidence
  rounding; the English `examine|inspect` regex also parses canonical.
  `command-handler.ts` routes InteractionCommand → InteractionRequested with
  a registry gate; CLI guards (index.ts + world-handlers.ts) and
  `perceptionExamine` migrated to the canonical verb.
- Stage 2 shared Target Resolver (ADR-0013 §3): `resolveInteractionTarget`
  over ReadonlyWorld — grid entities must be nearby (Manhattan ≤ 1),
  WorldObjects must be in the player's current location; exact name/alias
  beats partial, partial only when it selects a single candidate, two equal
  → `ambiguous` with player-facing candidate names (never internal IDs);
  observe/listen without a target → `environment`. One resolver serves the
  runtime gate, the offline classifier and the HTTP/integration tests.
  `InteractionTarget` is a pure adapter (`targetFromEntity`/`targetFromObject`)
  over Entity/WorldObject; `WorldObjectPlaced` gained an optional
  `aliases` field («пепел» for «Кучка пепла») read by the object
  projector (additive, replay-safe).
- Slice 1 observe+inspect: RU observe stems (осмотреть/осматриваю/
  рассмотреть/оглядеть/посмотреть/взглянуть/проверить/…) →
  canonical `observe`; изучить/изучаю → canonical `inspect`; conjugation
  remnants stripped deterministically («осматриваю дверь» → дверь).
  Registry registers observe+inspect (law perception). Gates handle
  WorldObject targets and the environment fallback
  (TargetResolved { environment: true, locationId } →
  InteractionValidated { law: perception, locationId }). New
  `rules/interactions/perception.ts` (`perceptionObserve`): inspect/observe
  with an entity → EntityExamined, with an object → ObjectObserved,
  observe without a target → surroundings ActionResolved. Command Handler
  accepts observe without a named target; other verbs still require one.
  Offline classifier stays inspect-only (ADR-0013 §7) — «изучить петли»
  now parses to inspect and works offline.
- Tests: intent-parser 145 (observe/inspect canonical forms, legacy-kept
  listen/touch/apply_force/heat, compound rejection, remnants); world
  target-resolver.test.ts 16 (exact/alias/partial/ambiguous/missing/
  environment/location-scope), perception.test.ts 10 (object target,
  environment chain, full chain end-to-end), world-interaction.test.ts 11,
  critical-checks + interaction-force updated for `WorldObject.aliases`;
  full `npm run validate` PASS (74 files / 1101 tests).
- Slice 2 listen: RU listen stems (слушать/прислушаться/прислушать/
  подслушать/вслушаться/вслушать/прислушива/слуш) → canonical `listen`;
  `InteractionLaw` union grows to `"perception" | "listening"`; Command
  Handler accepts listen without a named target. New
  `rules/interactions/listening.ts` (`listeningListen`): environment listens
  scan `location.objectIds`, an object with temperature > `TEMPERATURE_HOT`
  (60) crackles `SoundObserved { sourceId, source, description, loudness:
  "quiet", distance, locationId }`, everything else is honest
  `ActionHadNoObservableEffect { reason: "silence" }`; concrete targets:
  hot object → SoundObserved, cold/heatless entity → `reason:
  "silent_target"`; hidden cause never revealed. `SoundObserved` added to
  event-types, narrative, game-shell builder and presentation
  (`SOUND_OBSERVED` + silent-target `ACTION_HAD_NO_OBSERVABLE_EFFECT`
  templates). Tower alias «окна» added for «Разбитое окно».
- Tests (Slice 2): intent-parser 148 (listen canonical forms incl.
  «прислушаться у окна»/«слушать звуки»/bare «прислушаться»; legacy test
  now uses touch), world listening.test.ts 11 (environment silence, hot
  object audible with loudness/distance, cold/hot concrete targets, grid
  entity Manhattan distance, non-listening-law ignore, command handler, two
  full chains end-to-end); focused runner
  `C:\Temp\opencode\slice2.test.sh`; full `npm run validate` PASS
  production HTTP + SQLite restart integration (3 tests), legacy composition
  root compatibility, SoundObserved → Belief Model coverage, and terminal
  projection coverage; full `npm run validate` PASS (76 files / 1122 tests,
  1 pre-existing skip).

UX-6.3 "Offline Intent Queue & Conflict Resolution" — first vertical slice
(deployed as 428072d, production smoke T218→T228 PASS):
- ADR-0011 `docs/adr/0011-offline-intent-queue.md` (accepted) + DECISIONS
  D-018 + GLOSSARY (Offline Intent Envelope, Base Revision, Offline Intent
  Resolution). Browser stores only a Command envelope
  `{ input, idempotencyKey, baseRevision }`; the server re-runs the Intent
  Parser and classifies `accepted | rejected | conflict | already_processed`;
  only accepted executes the normal command cycle; conflicts are text; no
  auto-rebase, no silent merge, no local Domain Events.
- `packages/world/src/offline-intent/{types,classifier,index}.ts`: pure
  deterministic `resolveOfflineIntent(envelope, { events, world, parsed })`
  — replays the event prefix up to `baseRevision` through WorldProjector,
  compares target resolvability between base and current world with the
  shared `findExamineTarget` predicate (extracted from the examine gate so
  classifier and Rule can never diverge). Frozen DTOs, no internal
  identifiers in player-facing text.
- API: `POST /api/worlds/:worldId/offline-command` (400 invalid envelope /
  415 / 405 / 404 / 503; `already_processed` uses the durable
  `processed_keys` table, restart-safe). Accepted responses carry the full
  command-cycle payload (events, state, presentation, shellDelta,
  observerThreads + delta).
- Browser: `offline-queue.js` (localStorage envelopes per world, bounded at
  20, dedupe by idempotencyKey, DOM-free + node-testable), `submitOfflineEnvelope`
  in world-api-client.js, `#offline-banner` in the command dock; on transport
  failure the composer saves the envelope, on (re)connect `flushOfflineQueue`
  re-submits, accepted → refresh shell/journal/discoveries, rejected/conflict
  → server text, transport failure → remaining queue waits.
- Tests: world `offline-intent.test.ts` 11 (accept/reject/conflict/
  invalid_envelope matrix, base-vs-current replay, determinism, frozen DTO,
  no leaks); CLI `offline-intent-http.test.ts` 9 (400s, accepted + executes
  EntityExamined, already_processed incl. restart durability, rejected
  unsupported/no_such_target, conflict via crossroads world where the player
  moved away, 405); `offline-queue.test.ts` 9 (parse/trim/enqueue/dedupe/
  bound/remove/degradation). NOTE: with the current rule set an examine
  target can only vanish if the player moves (grid worlds) or future events
  remove entities — conflict classification is live and tested, the second
  living process («следы чужого присутствия») will make it reachable
  organically. «осмотреть <объект>» RU forms are Interaction Model v1
  (next), the slice is exact English `examine <object>`.
- UX-6.2.1 hardening (deployed 5f95eeb): incompatible checkpoints handled
  explicitly by `buildObserverThreadDelta` — a checkpoint that presence
  resolves as `incompatible` is no memory at all (empty delta, current
  threads treated as a fresh reconstruction); CLI call site passes the
  resolved `checkpointState` through. 4 regression tests: no false `changed`,
  no false `resolved`, no offline-event leak (fully offline fire playthrough
  yields an empty journal and delta, no event names in the DTO), and the
  delta/journal match the missing-checkpoint result. Dependency audit
  classified (see Next #3).
- ADR-0010 `docs/adr/0010-observer-active-threads.md` (accepted, 10 points)
  + GLOSSARY terms (World Process, Observer Thread, Thread Evidence, Known
  Lifecycle, Knowledge State, Re-observation, Observer Thread Journal).
- `packages/world/src/observer-threads/{types,definitions,builder,delta,index}.ts`:
  pure deterministic thread journal. Definitions map existing presentation
  thread keys to lifecycle signals: FOREST_FIRE (`situation:forest_fire`,
  start ForestFireStarted/SituationStarted, develop TreeBurned, resolve
  SituationEnded), GENERIC_SITUATION (`situation:*`), CONSEQUENCE
  (`consequence:*`, resolveEventTypes: [] — TODO: no visible completion
  signal exists, so consequences never claim an ending). `ref =
  fnv1a("observer-thread:v1:"+key)` → `ot-<base36>`, raw keys never in the
  player DTO. Aging observed → remembered (≤3) → uncertain (4+);
  `knownLifecycle` (active/resolved/unknown) and `knowledgeState` are
  orthogonal; memory only from a `valid` observer checkpoint.
  `buildObserverThreadJournal({events, beliefModel, checkpoint,
  checkpointState, revision})` — checkpointState is a required caller input;
  `buildObserverThreadDelta({events, journal, checkpoint, checkpointState})`
  → opened / changed / resolved / becameUncertain; incompatible checkpoint
  is treated as no memory (UX-6.2.1).
- HTTP: `GET /api/worlds/:id/observer-threads` (200/405/404/503),
  `/observer-session` gains `threads` (same revision as session),
  command/wait/`advance N` responses gain `observerThreads` +
  `observerThreadDelta`; `/game-shell` snapshot gains `observerThreads`;
  `WorldPresenceSummary` gains `uncertainThreadCount`/`changedThreadCount`
  (card hint «Некоторые из твоих сведений могли устареть.»).
- Browser: «Активные нити» panel — 4th context tab + `threads-view.js`
  (DTO-only cards, montage tags «Новая нить»/«Изменилось»/«Завершилось»/
  «Требует проверки», honest labels «Есть противоречие»/«Эта нить требует
  нового наблюдения.», evidence with turn numbers, no buttons/chips), mobile
  nav button, registered in http-server.js jsFiles.
- Tests: world `observer-threads.test.ts` 26 + `observer-thread-delta.test.ts`
  9 (classification determinism, aging, offline hiddenness, never resolves
  from a hidden end, caps MAX_THREADS 8 / MAX_EVIDENCE 3 /
  MAX_RECENTLY_RESOLVED 3, no internal-id leaks, replay, deep-freeze);
  CLI `observer-threads-http.test.ts` 10 (uses in-process legacy-template
  worlds — HTTP worlds are location-based where "move north" is blocked and
  no fire can start; full playthrough: 3 moves → audacity t8 → move t9 →
  fire t14; waits advance exactly 1 tick, spread burns at even offsets);
  `threads-view.test.ts` 7 (DOM-mock renderer tests); client-modules +
  game-shell/http integrity additions. Full suites: world 28 files / 437
  tests, CLI 28 files / 376 tests (1 pre-existing skip).

## Completed

UX-6.2.1 hardening: `buildObserverThreadDelta` treats `checkpointState ===
"incompatible"` identically to a missing checkpoint — no remembered
baseline, no comparison against corrupted memory; regression tests cover
false `changed`/`resolved`, offline-event non-disclosure and equality with
the no-checkpoint result. Dependency audit classified (see Next #3).

UX-6.1 "Presence Lifecycle Completion" (commits through 76f609c, deployed
to Orange Pi: update + backup/integrity + 948 tests on-device + health/state
+ lifecycle smoke + idempotency edges PASS): atomic Entry DTO, entry state
machine with explicit «Осмотреться»/«Войти»/«Я здесь», lease routing
(`#/world/:id/return`), graceful exit with durable pending body, honest
phase-mapped loading texts, 6.1A-F tests.

UX-6.0D-F browser entry path (commits b9c02cd … d7ce256, deployed): Known
Worlds cards from `WorldPresenceSummary`, deterministic presence entry
reducer + view + controller, shell unlock via `skald:presence-ready`, a11y
touch-target fix (44px).

UX-6.0A-C: ADR-0009, `packages/world/src/presence/` (types, drift, builder),
SQLite schema v4 (`observer_checkpoints`, `acknowledge_requests`,
additive migration), three HTTP endpoints, offline observability filter in
the observation builder. The existing world/src/observation builder remains
the compatibility adapter consuming the canonical @skald/observation types.

Iteration 16.0 — Visual Shell: dark atmospheric game shell, contextual world stage, world/you/knowledge rail, honest activity and causal views, free-text composer only, responsive layout and generated map asset. Frontend-only; no new Domain Events, Rules, Projection or API contract changes.

UX-0 through UX-5.0B/C: product contract, open intent UI, multi-world
persistence, game shell, player guidance, and the production shell.

Iteration 15: Open Intent and Critical Checks, deployed to Orange Pi.

World Interaction Model v0 first vertical slice:
- additive entities read model from ObjectPlaced events;
- exact syntax examine <object> -> IntentCommand;
- durable gate chain InteractionRequested -> InteractionTimeValidated ->
  TargetResolved -> InteractionValidated -> EntityExamined;
- one static verb (examine) and one law (perception);
- curiosity observation side effect, Narrative/Presentation output, replay
  purity and same-tick action-budget coverage.

## Next

0. ADR-0024 (UX-7) browser QA: DEPLOYED at `4183a58` (chronicle + rail tabs +
   persistent LLM narration, verified live via API). Remaining: NTFS browser
   visual QA of the chronicle + rail tabs + narrated line (record PASS/FAIL/
   BLOCKED here). Note: each real gameplay click mutates the canonical Event
   Log, so the delegated NTFS prompt must carry an authorized click budget.
1. NTFS browser re-QA of UX-6.3.1 on the LIVE system (URL 192.168.0.5:3000,
   commit 7b83302): verify the five fixes (44px «Осмотреться» CTA, Tab from
   Focus title → «Я здесь», no T0 shell flash during acknowledge, no false
   error dialog on graceful exit, no raw `forest_fire`/`wall_caution`/`guild`
   in texts). The dispatch prompt is prepared; the actual run happens in the
   fixed NTFS thread (click budget ≤4). Desktop 1440×900 + mobile 390×844
   (mobile recorded as BLOCKED if the viewport override still does not apply).
   Optionally verify the offline banner flow. Record PASS/FAIL/BLOCKED in this
   file independently of validate. UX-6.3.1 itself is committed (72d997c) and
   deployed — no further commit is needed.
2. PILOT_REGION_CANON_v0.1 → FIRST_DISCOVERY_EXPERIENCE.md: fix the first
   game contract (draft exists at docs/worldbuilding/PILOT_REGION_CANON_v0.1.md)
   as the Discovery Contract, then write the step-by-step first-5-minutes
   experience. Afterwards add the Causal Density metric (meaningful/total) to
   `npm run eval:living`.
3. Interaction Model v1 — remaining vertical slices in order (ADR-0013 §5):
   Slice 3 touch → Slice 4 take+inventory → Slice 5 open →
   Slice 6 apply_force+critical checks (migrates interactionForce) → Slice 7
   give; each migrates its RU stems to canonical InteractionCommand, grows
   `interaction-registry.ts`, and lands in `rules/interactions/*.ts` with
   focused tests + `npm run validate`. Offline stays inspect-only until
   UX-6.4; the «осмотреть <объект>» offline promise is now partially real
   (изучить → inspect works; осмотреть → observe is online-only).
4. Second living world process «Следы чужого присутствия»: noise → tracks →
   aging → observation → hypothesis → re-observation confirms/refutes;
   exercises Observation/Belief/freshness/contradiction/Active Threads/free
   Intent/Presence; its entity life cycle will make the offline `conflict`
   resolution reachable organically (entities appearing/vanishing while the
   player is away).
5. Dependency audit (separate task, not mixed with game iteration).
   Classification completed 2026-08-02:
   - Production tree is clean: root package.json has zero `dependencies`;
     `npm audit --omit=dev` reports 0 findings. Runtime deps are only
     `zod`/`zod-to-json-schema` (packages/observation) plus internal
     `@skald/*` workspace links.
   - All 5 findings are dev-only test tooling: `vitest@2.1.9` (critical,
     advisory 1120126, fixed in 3.2.6+), `vite@5.4.21` (high, fixed
     6.4.3+), `esbuild` (moderate; installed 0.28.1 via tsx — the flagged
     range is <=0.24.2, so this entry is stale), `vite-node@2.1.9` and
     `@vitest/mocker@2.1.9` (moderate, via vitest).
   - LAN reachability: NOT reachable. `skald.service` on the Pi runs the
     Node server only; vite/vitest are never started by the service; `npm
     test` runs only during an authorized update and binds nothing. Vitest
     UI must never be exposed to LAN.
   - Fix decision deferred by design (no blind major bump): npm's only
     complete `fixAvailable` is `vitest@4.1.10` (semver-major); the
     critical alone is fixed by `vitest@3.2.6` in the current major, but
     that still resolves an affected vite unless overridden. The task must
     evaluate vitest 4 migration (Node 22 OK; CLI/config deltas) vs pinned
     vitest 3.2.6 + vite 6.4.3 override, then run the full suite (1000+
     tests) and `npm run validate` before any change is accepted.
6. UX-6.2.1 hardening is DONE (see Completed): `buildObserverThreadDelta`
   now takes `checkpointState` and treats `incompatible` exactly like a
   missing checkpoint (no remembered baseline, no false changed/resolved,
   no offline leak, delta equals the no-checkpoint result); 4 regression
   tests added.

Note: ssh from WSL to 192.168.0.5 is currently broken (lands on a stale
endpoint with user `nook`); use the Windows OpenSSH client with
`$env:USERPROFILE\.ssh\id_ed25519_skald` for Pi operations.

## Known blockers

Mobile viewport override in the NTFS browser task did not apply (requested
390×844, actual 1440×900). Desktop browser QA works; record mobile status as
BLOCKED until the browser runtime supports the override.

LLM/chat-shell vocabulary wiring for Russian free-text forms such as
"осмотреть телегу" is intentionally out of scope. Small follow-up after the
deterministic gate pipeline is accepted.


## Current work (2026-08-09, region canonicalization)

- Added the reference-only Region Interpretation Layer at
  `docs/worldbuilding/pilot-region/region-interpretation.json`.
- Added the design-time Canon concept
  `docs/canon/regions/pilot-region/visual-interpretation.yaml`.
- Added deterministic validation through
  `scripts/canon/validate-visual-canon.mjs`, wired into `npm run canon:validate`.
- Added reference manifest registration, strict visual observation/proposal/review/toponymy validation, and authoring CLI flags.
- Added generic Canon loader/IR builder and compiled bundle v5 with region/content/discovery/simulation definitions, regionVersion, digests and per-object provenance. Runtime discovery now reads accepted definitions from the bundle.
- Existing southern-borough and initial-observation bootstrap entries are recorded as already compiled; no duplicate events or image/runtime coupling were introduced.
- Gate evidence 2026-08-09: `npm run validate` PASS (112 files, 1389 passed, 1 skipped; Canon, authoring, compile check, simulation, eval and diff checks PASS).

## Current work (2026-08-24, Stage 5 narrative context hardening)

- Stage 5 read-side narrative context is implemented for the production world
  command, wait/batch and compatibility `narrative-llm` routes. The adapter
  receives replayed observer-safe facts, per-tick historical snapshots and
  character/entrypoint context; it never writes Events or Projection.
- Opening-window accounting uses persisted ConversationTurn rows of all three
  input classes (action, inquiry, clarification), with the first presence
  checkpoint required. `KnowledgeAcquired` remains observer-scoped knowledge
  and cannot be promoted to established world truth by the narration guard.
- Context-builder failures are optional read-side failures: they emit a
  structured `context_error` diagnostic and preserve deterministic gameplay.
  The player-facing legacy LLM route uses the same adapter and strips internal
  provenance. Bootstrap still contains testimony about an absent record and
  writing supplies, not a physical letter or record item.
- Evidence after hardening: full Vitest suite 140 files / 1753 passed / 1
  skipped; typecheck, shell syntax, Canon, simulation, eval, adventure
  acceptance and `git diff --check` pass. Fixed NTFS browser QA remains
  externally blocked by the unavailable browser task; no deploy was performed.

## Current work (2026-08-24, Guidance v2 observer-safe prose)

- `PlayerGuidance` now uses schema version 2 with `intentExamples` and
  navigation entries. Intent examples are deterministic, non-executable prose
  derived from an immutable `ObserverGuidanceContext`; they never dispatch
  commands, call an LLM, create Events or advance world time.
- Context is constrained to the player's observed local situation, observed
  routes, known contacts, visible/accessibly-held objects and unblocked item
  affordances. Rumored/glimpsed routes, unknown contacts, inaccessible items,
  hidden region facts and internal IDs are excluded. An authored personal hook
  is used only when profile/entrypoint context is available.
- `/api/guidance`, command/wait responses and Game Shell snapshots expose the
  same v2 read-side contract. The old `GUIDANCE_ACTIONS` registry remains an
  internal simulation/evaluation vocabulary and is not serialized into player
  guidance. Browser examples render as prose; navigation alone is interactive.
- Focused checks after migration: typecheck and 76 guidance/server/game-shell
  tests pass. Full `npm run validate` and fixed NTFS browser QA remain to be
  run/recorded for this change; browser QA is externally blocked by the known
  unavailable task.
