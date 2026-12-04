# Dawnpipe Improvement Queue

Working list for the daily Keeper shift. Each item is verified against
current code before being worked — some may already be partially or fully
fixed by the time they're picked up. Status is updated in place; history of
what shipped lives in `ops/KEEPER-LOG.md` and `ops/reports/`.

1. **db.js write safety** — flat JSON store, whole-file rewrites. Add atomic
   temp-file+rename writes and a per-file write queue. Full Postgres
   migration is a design doc first, not a code change.
   **Status (2026-08-25): partially done.** `db.js`'s `write()` already did
   temp-file+rename before this queue existed. Found and fixed one caller
   that bypassed it — `lib/reps.js` `deleteRep()` was rewriting `reps.json`
   (the commission ledger's rep table) with a raw `fs.writeFileSync`. Added
   `db.deleteCollection()` routed through the atomic path; `deleteRep` now
   uses it. See branch `keeper/2026-08-25-atomic-rep-delete`.
   Remaining scope: the "per-file write queue" half. Every write in `db.js`
   is synchronous (`readFileSync`/`writeFileSync`, no `await` between read
   and write), so within one Node process a read-modify-write can't be
   interleaved by another request — there is no live race today. A queue
   only starts to matter if Render ever runs >1 instance against the same
   data dir, or a write path becomes async. Recommend re-scoping this to
   "audit: does any write site bypass the atomic path" (checked 2026-08-25,
   `lib/agents.js:524` also writes directly but it's a per-account/profile/
   day markdown brief file, not shared JSON state — low stakes, left as is)
   rather than building a queue for a race that doesn't exist yet.
   **Status (2026-08-26):** branch `keeper/2026-08-25-atomic-rep-delete`
   is still open, not yet merged. Re-checked it merges cleanly against
   current main (`git merge-tree`, no conflicts) despite 19 commits of
   drift on main since it was cut. Re-ran the bypass audit against
   everything main gained since (`lib/spam.js`, `lib/assistant.js`,
   `lib/stripe.js`, `lib/plans.js`, the new per-profile voice config,
   per-rep commission rates) — no new raw `writeFileSync`/`fs.write` sites
   found. Nothing further to do here until the branch merges.
   **Status (2026-08-29):** re-checked once more against everything main
   gained since 08-26 (password reset, social-share card, forwarding
   divert, SEO/schema work, phone-setup-per-business, website import,
   spam filter, in-app assistant) — still no new raw
   `writeFileSync`/`fs.write` sites (`lib/agents.js:561`'s per-profile
   brief file is the only pre-existing one, still low-stakes). Branch
   still merges clean (`git merge-tree`, no conflicts). Still unmerged,
   four days now.
   **Status (2026-08-30):** branch re-verified against current main
   (`git merge-tree`) — still merges clean, no conflicts, six days
   unmerged now. Meanwhile the bug it fixes is still live in production:
   `lib/reps.js:146` on current `main` still has the raw
   `fs.writeFileSync` rewriting `reps.json` (the commission ledger's rep
   table) directly, bypassing `db`'s atomic temp-file+rename path — the
   exact write-safety gap this queue item was opened for. Flagging again,
   more urgently, since it's sat mergeable and unmerged for a week.
   Separately, found and fixed a *sibling* gap in the same family while
   reading the new password-reset code: `db.pruneSessions()` sweeps
   expired session tokens every 10 min so `sessions.json` can't grow
   without bound, but the equally new `resets.json` (password-reset
   tokens, added with `c577195`) had no equivalent — `useResetToken()`
   only deletes a token on successful use, so an expired-but-never-used
   one (the common case — most reset links are never clicked) sat in the
   file forever. Added `db.pruneResets()` mirroring `pruneSessions()`
   exactly, wired into the same interval. See branch
   `keeper/2026-08-30-prune-reset-tokens`. Smoke-tested against an
   isolated `DATA_DIR` (expired token pruned, live token kept, idempotent
   on a second run); `node test-reps.js` (37 tests) still passes;
   `node --check` clean on both touched files.
   **Status (2026-08-31):** branch `keeper/2026-08-25-atomic-rep-delete`
   re-verified (`git merge-tree`) — still merges clean against current
   main, still unmerged, now a full week old. `lib/reps.js:146`'s raw
   `writeFileSync` on `reps.json` is still live on `main`. This is now
   the oldest thing in this queue waiting purely on a merge, not on more
   Keeper work — re-auditing it daily is turning into pure overhead.
   Recommend Alijah just merge it (see report). No new bypass sites found
   (no new commits landed on `main` since `c577195`, 2026-08-26).
   **Status (2026-09-01):** re-verified with an actual `git merge
   --no-commit` against current `main` (not just `git merge-tree`, which
   today flagged both touched files as "changed in both" — a false alarm
   from that tool's coarse per-file reporting; the real merge auto-resolves
   with no conflicts). Still unmerged, eight days now; `lib/reps.js:142`'s
   raw `writeFileSync` is still live. No new commits on `main` since
   08-26, so still nothing new to audit. Nothing left to do here but wait
   on the merge.
   **Status (2026-09-02):** branch still unmerged, nine days now, no new
   commits on `main` to re-audit. Shipped one more concrete piece of this
   item instead of re-verifying the same stale branch: `write()` in
   `lib/db.js` was pretty-printing every JSON write (`JSON.stringify(d,
   null, 2)`) — no reader ever needs that formatting, it's pure CPU and
   bytes on the hottest write path (`saveCall` runs every conversational
   turn of every live call). Dropped the formatting; `node --check` clean,
   `node test-reps.js` 37/37 still passing, zero behavior change. Branch
   `keeper/2026-09-02-db-write-compact`. Surfaced by the independent
   2026-08-26 audit (item 12) as the cheapest available win here — see
   there for the full context on `calls.json`'s row cap, which this does
   not fix. `keeper/2026-08-25-atomic-rep-delete` is still the higher-value
   ask: it fixes a live bypass of the atomic path, this only makes the
   atomic path itself cheaper.
   **Status (2026-09-04):** shipped a fix for a gap the 2026-09-02 audit
   flagged but couldn't confirm the trigger for ("one thing I could not
   settle" in `ops/audit/2026-09-02.md`): `write()`'s temp file was a fixed
   `f + '.tmp'`, so two writers sharing `DATA_DIR` (an overlapping Render
   deploy, or ever >1 instance on the same disk) would race on the same
   temp path — the loser's `renameSync` can splice its own write over the
   winner's, and `read()`'s swallowed parse failure turns that into a
   silently emptied collection on the next read. Made the temp name unique
   per call (`f + '.' + pid + '.' + random + '.tmp'`) rather than waiting
   to confirm whether Render's deploys actually overlap — no behavior
   change for a single writer, removes the collision either way.
   `node --check` clean, `test-reps.js` 37/37. Branch
   `keeper/2026-09-04-unique-tmp-write`. Whether the trigger is real is
   still worth Alijah checking (see today's report) — that's a Render
   dashboard question this shift can't answer, but the fix doesn't need
   to wait on it.
   **Status (2026-09-13): the "per-file write queue" question this item
   opened with 08-25/08-26 is now answered — with a caveat.** Every prior
   check confirmed `db.js` itself needs no queue: every function in it is
   fully synchronous (`readFileSync`/`writeFileSync`, no `await` inside),
   so within `db.js` a read-modify-write can never be interleaved. That's
   still true. The gap is one level up: a CALLER can capture an account
   object, `await` something slow (a Stripe API round trip), then write a
   patch computed off that now-stale object — item 14's
   `consume`/`consumeVoiceMinutes` bug was exactly this shape, and today
   turned up a second, previously-unaudited instance: `lib/stripe.js`
   `creditTopup()` adds `t.leads`/`t.minutes` onto whatever `topupLeads`/
   `topupMinutes` the caller last read, and is reachable from two places
   for the same account — the webhook path (sync) and the `/app`
   reconcile safety net (`reconcileTopup`, two awaited Stripe fetches
   before crediting). Two top-ups landing close together (or a webhook
   racing its own safety net) can lose one credit entirely: second write
   overwrites the first before either is persisted, and the customer paid
   for a top-up that never lands. Unlike item 14/item 11, this one had
   never been audited before — it's additive-balance code, not metering
   or billing-flag code, so it didn't match either audit's search pattern.
   **Status (2026-09-13): shipped**, branch
   `keeper/2026-09-13-topup-write-race`. Added `db.withLock(key, fn)` — a
   per-key async promise queue, generic infra so future async-gap races
   (not just this one) have somewhere to plug in — and routed
   `creditTopup` through `db.withLock('account:'+id, ...)`, re-reading
   the account fresh once the lock is held instead of trusting the
   possibly-stale object the caller captured before its own awaits.
   Scoped narrowly to this one call site rather than wiring every
   read-await-write pattern in `stripe.js` (e.g. `reconcileCheckout`'s
   `account.reconciledSession` staleness check is lower-stakes — it's not
   additive, so a redundant duplicate write is mostly harmless — and
   rewriting live billing webhook logic without a Stripe test harness
   here is a bigger risk than this shift should take in one slice).
   Verified the lock actually serializes with a standalone repro (three
   concurrent read-await-write jobs against a shared counter: without the
   lock they'd race to 1, with it they correctly reach 3); `node --check`
   clean on both files; all four suites still pass (87/87). Recommend
   folding `reconcileCheckout`'s narrower staleness gap into a future
   slice of this item rather than this one.
   **Status (2026-10-14): re-examined the 2026-09-13 `creditTopup` finding
   against current code, and separately confirmed the three stale September
   branches are worse than "stale" — they would actively break production if
   merged as-is.** `main` hasn't moved since 10-08 (still `0ecb712`), so
   rather than re-run the same unchanged backlog check as 10-03 through
   10-06 did, spent today's shift reading the actual call sites instead of
   re-trusting the finding's own writeup.
   **The race described in the 09-13 status above does not reproduce against
   current code, and — checking `git blame` — never did.** Both of
   `creditTopup`'s callers (`applyEvent`'s webhook branch, `server.js`-side;
   `reconcileTopup`'s final line) re-read the account fresh with
   `db.getAccount` *immediately* before the synchronous call to
   `creditTopup` — no `await` sits between that read and the write, in
   either caller. `db.getAccount`/`creditTopup` are both fully synchronous
   (no `await` inside), so once that two-line read-then-write sequence
   starts, Node's single JS thread runs it to completion before any other
   webhook delivery or `reconcileTopup` resumption can interleave — the
   exact precondition item 14's `consumeVoiceMinutes`/`consume` bug has
   (snapshot taken, THEN an await, THEN a write off the stale snapshot) is
   missing here. `git blame` on the webhook call site
   (`lib/stripe.js`, `if (acc) creditTopup(acc, ...)`) dates the
   fresh-read-immediately-before-write pattern to `b11a725d`, 2026-08-25 —
   three weeks before the 09-13 finding, so this wasn't a regression the
   fix needed to catch, either. Best guess: the 09-13 audit pattern-matched
   "additive balance field, read-then-write" against item 14's shape without
   checking where the read actually falls relative to the awaits. Recommend
   closing this specific sub-finding as a false positive, distinct from
   item 14 (still a real, still-unmerged bug — see below).
   **Separately, and regardless of whether the race is real: do NOT merge
   `keeper/2026-09-13-topup-write-race` as-is.** Diffed it directly against
   current `main` (`git diff 0ecb712 origin/keeper/2026-09-13-topup-write-race`).
   It was cut 2026-09-13, before two fixes that landed in the 10-08 batch:
   it deletes `lib/db.js`'s `quarantine()` (item 28's corrupt-store
   protection — merging this branch would silently reintroduce "an
   unreadable store file plus one ordinary write is unrecoverable, total
   data loss"), and it deletes `db.callBySid()`, which `server.js:1920` and
   `server.js:1948` now call on every voice billing callback (added by
   `8616294`, the fresh item-11 implementation, also in the 10-08 batch) —
   merging this branch as-is would throw on the next live call's status
   webhook. Confirmed both by direct `grep` against the extracted `main`
   tree, not by trusting the branch's own age. The same two regressions are
   present in `keeper/2026-09-02-db-write-compact` and
   `keeper/2026-09-04-unique-tmp-write` (checked both the same way) — all
   three branches touch the exact same block of `lib/db.js` that predates
   `quarantine()`/`callBySid`, so all three carry the same hazard. This
   sharpens 10-13's "safe to delete" note (which only said merging them
   would "strip fixes you already have," a vaguer framing) into "these three
   would break live call billing and reintroduce a data-loss bug if merged
   — do not merge, delete instead." Exact commands unchanged from 10-13's
   report. No code change needed today: there's no live bug to fix, only a
   backlog-hygiene finding to flag before someone merges one of these by
   habit.

2. **Email verification on signup** — stops trial-farming.
   **Status (2026-08-27): verified still open.** `lib/auth.js` has no
   verification concept; `POST /signup` (`server.js:1969`) calls
   `db.createAccount()` directly and the account is immediately fully
   active — no unverified state, no confirmation email, no gate.
   Customer-facing (changes what every new signup experiences), so per
   the keeper's standing rule this is proposed, not implemented — see
   today's report (`ops/reports/2026-08-27.md`) for the proposed shape.
   **Status (2026-08-29): re-verified, still open, unchanged.**

3. **Stuck-call / webhook failure audit** — look for siblings of the fixed
   "stuck calls" bug (timeouts, orphaned voice sessions). One instance
   (calls frozen at "in-progress" after a deploy mid-call) was fixed in
   `df0d31f` (2026-08-24).
   **Status (2026-08-26): audited, no siblings found.** The fixed bug's
   shape is specific: a status persisted to a JSON file, transitioned only
   by a callback/event that can be lost (process restart, deploy). Checked
   every other stateful in-flight tracker:
   - `df0d31f`'s sweep (`LIVE = [queued, ringing, initiated, in-progress]`,
     2h threshold, in the `/api/voice/calls` handler) already covers both
     inbound and outbound calls — both go through `db.saveCall`, so no
     separate fix was needed for outbound.
   - `jobs`, `sendJobs`, `callJobs`, `phoneJobs`, `activeSends` (server.js)
     are all in-memory `Map`s with no persisted "running" row — a restart
     empties them and the frontend sees "idle"/not-found, not a stuck
     record. `sendJobs` also self-clears a job idle >30 min.
   - Queue items (`db.updateQueueItem`) only get a persisted status of
     `held`/`rejected`/`sent`, never a transient "sending" state written
     before the send completes — a crash mid-loop leaves the item
     `approved` (safe, retried next run).
   - Appointments are written `status: 'booked'` atomically at creation.
   Recommend closing this item unless a new failure mode shows up live.
   **Status (2026-09-30): reopened, one real gap found and fixed.** The
   08-24 sweep (`LIVE = [queued, ringing, initiated, in-progress]`, 2h
   threshold) only ran inside the `GET /api/voice/calls` handler — i.e.
   only when that account's owner actually opens the Calls tab. An account
   that doesn't open it after a bad deploy keeps showing a fake live call
   indefinitely; support impact is cosmetic (nothing else in the codebase
   branches on `in-progress`, confirmed by grep), but it's real and
   unbounded in time. Extracted the sweep into `sweepStuckCalls(accountId)`
   and added a 30-minute `setInterval` over `db.allAccounts()` alongside
   the existing per-request sweep — same threshold, same terminal status,
   zero behavior change for accounts that do load the tab. `node --check`
   clean; `test-reps.js` 37/37 (unaffected, doesn't touch voice calls).
   Branch `keeper/2026-09-30-sweep-stuck-calls-periodic`, cut fresh off
   `main` (`facb991`). Re-closing after this merges.
   **Status (2026-10-08): MERGED into `main` (`0ecb712`). Closed.**

4. **Prompt-caching discipline on live-call Claude turns** ($0.006 ->
   ~$0.002/turn).
   **Status (2026-08-26): already done, since `fa07426` (2026-08-17).**
   `lib/ai.js` `callAPI()` sends the system block with
   `cache_control: { type: 'ephemeral' }`; `lib/voice.js` `warmCache()`
   primes it before the caller's first real turn; `think()` caps
   conversation history at the last 16 turns so the uncached part of the
   prompt stays bounded instead of growing with call length. `COST.md`
   still listed this as an open lever — corrected there today, with a note
   that the $0.006/turn baseline itself is stale (voice turns moved from
   Haiku to Sonnet in `695a9aa`, 2026-08-24, a deliberate quality
   tradeoff — new per-turn cost not re-measured). Recommend closing this
   item; re-open only if a fresh `/api/admin/spend` read shows caching
   isn't actually landing.

5. **ConversationRelay migration design** (arch C in COST.md, ~half the
   per-minute cost) — design doc + branch, not a live-code change.
   **Status (2026-08-27): design doc written**, `ops/design/conversationrelay-migration.md`
   (branch `keeper/2026-08-27-conversationrelay-design`). Covers what
   ports cleanly (`think()`, prompt caching, call state) vs. what needs a
   spike first (partial-result speculation, noise-driven barge-in
   control, hints, machine detection, recording, auth — all currently
   implemented against the `<Gather>`/webhook transport specifically).
   Recommends a half-day spike before any implementation branch, since
   several tuned-live call-quality features may not have a direct
   ConversationRelay equivalent. Not started as code.

6. **Media Streams + Deepgram + Polly-direct design** (arch D, the end
   state) — design doc, largest lift.
   **Status (2026-08-29): design doc written**,
   `ops/design/media-streams-deepgram-polly-design.md` (branch
   `keeper/2026-08-29-media-streams-design`). Scopes the three new pieces
   D needs beyond item 5 (a hand-rolled zero-dependency WebSocket *server*
   for Twilio Media Streams, a WebSocket client to Deepgram, and
   SigV4-signed direct Polly calls with reply-chunking for low-latency
   TTS), assesses each against the zero-npm-dependency rule (all feasible,
   the WS server is the hard one), and lists what has to be rebuilt vs.
   what ports from `lib/voice.js` unchanged. Recommends explicitly:
   design only for now — do not spike or implement until item 5's arch-C
   spike/canary lands, since D inherits every open question item 5 raised
   and adds its own on top. Not started as code.

7. **Activation analytics** — count signup -> profile -> first lead -> first
   send -> upgrade into a flat JSON, no third-party tracker.
   **Status (2026-08-28): shipped**, branch `keeper/2026-08-28-activation-funnel`.
   Added `db.trackFunnel(accountId, step)` / `db.getFunnelSummary()` writing
   to a new `funnel.json` (one row per account per milestone, first-crossing
   only — repeat calls are safe no-ops, so callers don't need to check
   "is this the first time" themselves). Hooked at the five natural points:
   `db.createAccount` (signup), the `POST /api/profile/save` route (profile —
   deliberately NOT hooked in `db.createProfile` itself, since signup silently
   creates a placeholder starter profile via `seedStarterProfile` and hooking
   there would make "profile" fire in lockstep with "signup" for every
   account, destroying the signal), `db.addLeads` (first_lead, only when a
   row is actually added — not on a no-op dedup call), `db.logSend`
   (first_send), and the Stripe `checkout.session.completed` handler
   (upgrade). Added an owner-only `GET /api/admin/funnel` returning
   `{ steps, counts }`. No customer-facing change. Smoke-tested against an
   isolated `DATA_DIR` (signup/profile/lead/send/upgrade each count once,
   a duplicate lead batch and an unknown step name are both safe no-ops);
   full `node test-reps.js` suite (37 tests) still passes.

8. **Onboarding**: 2 questions -> AI drafts profile -> instant first leads.
   **Status (2026-09-09): substantially already implemented, closing.**
   Checked `server.js`/`lib/agents.js`/`views/app.html` (all predate this
   queue, part of the `main` history from before 08-26): `POST
   /api/profile/autofill` (`agents.autofillFromWebsite`) takes one URL
   (or pasted text for sites it can't fetch — JS-only pages, WAFs
   blocking datacenter IPs, sites that are down) and drafts the *entire*
   profile — offer, ICP, value prop, proof, tone, CTA, plus a full phone
   script — in one AI call. Wired to a real "✨ Fill it in for me" button
   in the profile-setup UI (`views/app.html`), and a locked (no-plan)
   account gets 2 free autofills specifically so this works before any
   card is entered. That's the "2 questions" idea delivered as something
   simpler for the owner (one URL, not two prompts) and richer in output
   (a phone script too, not just the profile). One real gap: leads are
   not fully instant — after autofill+save the owner still clicks a
   separate "🎯 Find leads" button (`/api/prospect/run`). Not closing
   that gap today since it's a customer-facing behavior change (an
   account's first prospect run would fire automatically, which costs AI
   spend and produces leads the owner hasn't asked for yet) — per
   standing policy, proposing it instead: auto-fire one small first
   prospect run (~5 leads, no auto-draft/send) the moment a profile is
   saved for the first time *from* an autofill, so a brand-new account
   sees its first leads without a second click. Only ever on that one
   first-save-after-autofill transition, so it can't repeat or surprise a
   returning user. Recommend Alijah sign off before this is built.

9. **Stale duplicate ops/ docs on `main`.** `ad5e278` (2026-08-24, bundled
   into an unrelated per-rep-commission commit) added a second copy of
   `IMPROVEMENT-QUEUE.md`/`KEEPER-LOG.md` straight onto `main`, never
   updated since — flagged as unreconciled every shift from 2026-08-26
   through 2026-08-30. **Status (2026-08-31): fixed.** Removed both stale
   files on `main` and added `ops/README.md` pointing at `keeper-ops` as
   the canonical location, keeping `ops/seo-check.js` (a real tool, run
   daily by this shift — see item 10). Branch
   `keeper/2026-08-31-reconcile-stale-ops-docs`, docs-only, no code
   touched.

10. **`ops/seo-check.js`** — a zero-dependency SEO/trust-signal monitor for
    dawnpipe.com, discovered on `main` 2026-08-31 while investigating item
    9 (added in `1a316ec`+`083e66a`, 2026-08-25, never previously run by
    this shift). Checks title/JSON-LD/canonical/sitemap/favicon/robots
    across the marketing pages, DNS via DoH, exit-code 1 on any FAIL —
    meant to run daily so a deploy regression (duplicate title, broken
    JSON-LD, dead sitemap URL) gets caught same-day. Ran it today: every
    check returned the same `403` as the direct health-check curls
    (session egress policy, not a real site error — see today's report).
    Recommend adding a "run ops/seo-check.js" step to the shift once site
    egress is reachable again.

11. **URGENT — merge `audit/2026-08-26-voice-status-fallback-billing`.**
    Discovered 2026-09-02: a separate, independent code-audit session (not
    this Keeper shift) ran 2026-08-26 and found a real billing-correctness
    bug, tracked entirely outside this queue until today. `/voice/status`'s
    fallback path (runs when the in-memory call record is gone because a
    deploy landed mid-call — routine, since Render auto-deploys `main` and
    this shift pushes daily) billed `ceil(CallDuration/60)` unconditionally,
    with no check for whether the caller ever spoke or the spam filter
    flagged the call. The live path already refuses to bill those calls
    ("robocalls, dead air and pocket dials were eating paid minutes"). Net
    effect: the exact same robocall was free or billed depending only on
    whether a deploy happened to be mid-flight — a few calls a week
    overbilled against the product's own stated rule. Fix is already
    written, tested (`node --check` clean, guard logic table-tested against
    5 transcript shapes), and on branch
    `audit/2026-08-26-voice-status-fallback-billing` — **re-verified
    2026-09-02, still merges clean against current `main` via
    `git merge --no-commit --no-ff`, still unmerged, 7 days now.**
    **Status (2026-10-08): MERGED into `main` (`0ecb712`) — closed, via a fresh
    implementation (`8616294`, new `test-voicebilling.js`), not this original branch
    (now superseded, safe to drop — see item 30).** Full
    writeup with the trade-off (a call that dies before the first agent
    reply now goes unbilled — under-billing by at most 1 minute, deliberately
    chosen over the alternative of ever overbilling) is in
    `ops/audit/2026-08-26.md` on branch `keeper-audit`, finding 1. This is
    now the top merge ask, ahead of item 1's week-old branch, because it's
    actively costing customers money on every deploy in the meantime.

12. **Other findings from the 2026-08-26 independent audit**
    (`ops/audit/2026-08-26.md`, branch `keeper-audit` — not a `keeper/*` or
    `keeper-ops` branch, so this shift can read but not merge it). Folding
    the audit's own "suggested queue additions" in here so they're tracked:
    - `/voice/status` billing is not idempotent — no `billedMin` stamp on
      the call row, so a second delivery of the same status callback would
      double-bill. **Status (2026-09-03): shipped**, branch
      `keeper/2026-09-03-billing-idempotency`. `server.js`'s live-call
      billing branch (the `if (call) {...}` path, not the restart-recovery
      fallback a few lines above it) now reads the persisted row's
      `billedMin` flag before calling `consumeVoiceMinutes`, and stamps it
      only on the same `saveCall` write that already runs once per callback
      — a duplicate delivery of the same completed callback sees the stamp
      and skips billing instead of charging the call twice. Deliberately
      scoped away from the restart-recovery fallback path (`server.js`
      lines ~1845-1853): that's exactly what pending branch
      `audit/2026-08-26-voice-status-fallback-billing` (item 11) already
      rewrites, and touching the same lines here would hand Alijah a
      guaranteed conflict between two unmerged branches. Verified via an
      actual `git merge --no-commit --no-ff` of that audit branch into
      current `main` in an isolated worktree while investigating this —
      raised a false alarm first (a raw branch-vs-main diff made it look
      like the audit branch would revert `c577195`'s password-reset mailer
      fix, since the audit branch was cut from before that commit), but the
      real 3-way merge auto-resolves cleanly and both fixes survive intact.
      That resolves the standing worry behind item 11's repeated "still
      merges clean" note — it does, verified two ways now.
      Smoke-tested against an isolated `DATA_DIR` (first callback for a sid
      bills and stamps, a simulated duplicate callback for the same sid
      sees the stamp and would skip billing, an unrelated sid is
      unaffected); `node --check` clean; `node test-reps.js` (37/37) and
      `node test-spam.js` (18/18) both still pass.
    - `calls.json` is capped at 3,000 rows **globally**, not per account —
      at ~200 customers this is roughly 3 days of history before a quiet
      customer's calls (and recordings) get evicted by a busy customer's
      volume. Also: pretty-printed writes on every turn measured at up to
      ~135ms of blocked event loop at the cap (item 11's compact-write fix,
      shipped 2026-09-02 as `keeper/2026-09-02-db-write-compact`, halves
      this but doesn't fix the global-cap eviction). Recommend per-account
      retention next time `lib/db.js`'s call storage is touched.
    - The do-not-call branch on `/voice/incoming` (`server.js:1288-1290`) is
      unreachable dead code encoding a *different* policy than the reject
      that actually runs at `server.js:1159` — worth a product decision from
      Alijah on which behavior is intended (see the audit doc for the two
      readings), not a Keeper call to make.
    - `estimateCost` (`lib/voice.js`) omits the transferred `<Dial>` leg's
      cost — understates every transferred call's shown cost by ~$0.04 on a
      typical 5-minute call. Low severity, fold in whenever that function is
      next touched rather than its own branch.
      **Status (2026-09-06): shipped**, branch
      `keeper/2026-09-06-transfer-leg-cost`, cut fresh off `main` (still
      `c577195`, unchanged since 08-26). `/voice/dialback` now stamps
      `DialCallDuration` onto the call row when a transfer connects;
      `/voice/status`'s billing block reads it back and passes it into
      `estimateCost()` as a new `transferSec` param, which adds
      `ceil(transferSec/60) * RATE_VOICE_MIN_OUT` (the dial-out leg is
      always billed at the outbound rate, regardless of the parent call's
      own direction). `transferSec` defaults to 0, a no-op, so every
      non-transferred call's cost is byte-for-byte unchanged. `node --check`
      clean on both files; `test-reps.js` 37/37 (unaffected, doesn't
      exercise voice billing); direct smoke test of `estimateCost()` with
      and without a 2-minute transfer leg confirms the delta is exactly
      `2 * RATE_VOICE_MIN_OUT` and that `transferSec: 0` reproduces the old
      output exactly.
    - Audit recommends measuring actual production `calls.json` size (via
      `/api/admin/spend` or a Render shell) before pricing the Postgres
      migration — this shift has no owner-authenticated access to check.
    **Status (2026-10-08): the billing-idempotency bullet MERGED into `main` (`0ecb712`,
    commit `8616294`) — closed, as a fresh implementation rather than the original
    `audit/2026-08-26-voice-status-fallback-billing` branch (see item 30). The transfer-leg-cost
    bullet is still open — `keeper/2026-09-06-transfer-leg-cost` now conflicts with that same
    commit (adjacent-line only, see item 30 for the one-line resolution), still unmerged.
    **Status (2026-10-09): resolved and re-pushed.** Did the hand-merge item 30 already
    specified instead of leaving it for Alijah: merged current `main` into
    `keeper/2026-09-06-transfer-leg-cost`, kept both `billedMin:` and `transferSec` on the
    same `saveCall()` object literal (textbook adjacent-line conflict, no logic conflict,
    exactly as predicted). Pushed as `keeper/2026-10-09-transfer-leg-cost-rebase` — this one
    is now a clean, ancestor-safe merge onto current `main`, no hand-resolution needed from
    Alijah. `node --check` clean on `server.js` + all `lib/*.js`; all six suites pass,
    103/103. Original `keeper/2026-09-06-transfer-leg-cost` is superseded by this branch —
    safe to drop in favor of the new one once merged.

13. **A parallel, independent code-audit process exists** (branch
    `keeper-audit`, `ops/audit/2026-08-26.md`) that this Keeper shift was
    not previously aware of — it rotates through lenses on `server.js`
    (voice state machine done; next up per its own doc: db.js concurrency,
    then security, then request/webhook handlers generally) and pushes
    fixes to `audit/*`-prefixed branches, separate from this queue and this
    shift's `keeper/*` branches. Worth Alijah confirming whether that's a
    separate standing job he's running, so this shift can fold its output
    into this queue as it lands instead of rediscovering it late (this one
    sat unknown to this shift for 7 days). Also noticed in passing:
    branch `research-competitors` (`research/competitors/2026-08-31.md`,
    pricing/positioning baseline for Rosie/Dialzara/Smith.ai/Ruby/Sameday +
    a note on Zoom's new $29.99/mo AI receptionist entrant) — unrelated to
    ops, not this shift's to act on, flagged only so it isn't lost.
    **Status (2026-09-04):** the process ran again 2026-09-02 (lens (b),
    db.js concurrency — the exact rotation it announced), confirming it's
    a standing job, not a one-off. See item 14 for what it found. Its own
    doc flags one more thing worth Alijah's attention directly, not
    through this queue: **`git fetch origin keeper-audit` doesn't happen
    by default in a fresh clone**, and the audit's own first pass this run
    repeated the prior lens before it noticed the branch existed. Same
    blind spot this Keeper shift had until 2026-09-02. Two independent
    processes have now each lost real time to the same discoverability
    gap — worth Alijah deciding whether `keeper-audit` should be seeded
    into fresh clones some other way, since neither process can fix that
    from inside itself.

31. **Item 11 was only half-closed — the fallback still billed robocalls/screened-out
    calls in full. Found, fixed, pushed.** The 2026-10-08 merge (`8616294`) fixed
    idempotency (a duplicate `/voice/status` delivery no longer double-bills) but
    never ported the live path's `callerSpoke && !spamCall` exclusion into the
    `!call` fallback — confirmed by reading current `main:server.js` directly, not
    by trusting the queue's own "closed" note. `call.spamCall` is purely in-memory
    and never reaches the db row, so the fallback billed `CallDuration` in full
    regardless of why the call ended. A robocall/screened-out caller whose final
    status webhook lands after a deploy wipes memory (routine — `main` auto-deploys)
    was billed in full against the plan's included minutes, the exact harm item 11
    was opened to stop. This is independently what the 2026-10-07 `keeper-audit` run
    flagged as "Finding 1 (NEW)" against stale `main` (`facb991`) — that specific
    finding turned out to already be moot by the time `8616294` landed the next day
    (it covers the idempotency half this doc is talking about), but its own
    "relationship to prior work" section correctly named the OTHER half
    (`audit/2026-08-26-voice-status-fallback-billing`'s spam exclusion) as still
    unmerged and conflicting — which is this bug, confirmed independently by reading
    the live code rather than the stale pushed branch (whose remote ref turned out to
    be a stale pointer at `8616294` itself, not the new fix its own report describes —
    flagging that discrepancy for whoever runs the next audit).
    **Status (2026-10-11): shipped**, branch `keeper/2026-10-11-fallback-spam-billing`,
    cut fresh off current `main` (`0ecb712`) — a direct-ancestor fast-forward merge,
    conflict-free by construction. The fallback now derives the same exclusion from
    what IS persisted: `prior.outcome === 'spam' || 'screened-out'` (every
    `call.spamCall = true` site sets one of these two, confirmed by reading all three
    call sites) and `prior.transcript` (saved every turn) recomputing `callerSpoke`
    exactly like the live path does. Added a new test to `test-voicebilling.js`
    reproducing the exact shape (robocall phrase tripwire → `endCall` simulating a
    deploy → the orphaned call's final webhook) — confirmed it FAILS against the
    pre-fix code (asserted directly: stashed the fix, test failed, restored it) and
    passes with the fix. `node --check` clean on both files; all six suites pass,
    **104/104** (37 reps + 18 spam + 17 voiceprofiles + 15 assistant + 9 sending-mode +
    8 voicebilling, up from 7). Re-verified merges clean against current `main` and
    individually against `keeper/2026-10-09-transfer-leg-cost-rebase`,
    `keeper/2026-10-10-mutate-account-autofill`, and
    `audit/2026-09-02-consume-stale-snapshot` (the other branches touching nearby
    `server.js`/billing lines) via real `git merge --no-commit --no-ff`. One thing for
    Alijah to know before merging: any account whose `voiceMinutesUsed` looks high
    relative to its real call activity may be a victim of this gap (narrow window —
    needs a robocall/screened-out call AND a deploy landing mid-call at the same
    moment) rather than real usage; worth a glance if a customer ever disputes being
    dropped to message-only early. Low-severity cousin left open: this doesn't touch
    the deploy-mid-call case where the caller spoke normally and the call simply
    never got a chance to hit the live path's own exclusion checks for other reasons
    (time-limit, ai-error) — those outcomes are correctly still billed by this fix
    (caller did speak), matching the live path's own behavior for the same outcomes.

14. **URGENT — merge `audit/2026-09-02-consume-stale-snapshot`.** Found by
    the 2026-09-02 audit run (`ops/audit/2026-09-02.md` on `keeper-audit`,
    finding 1): `lib/plans.js`'s `consumeVoiceMinutes()` and `consume()`
    (lead metering) both compute `before` from the **caller's** account
    snapshot, taken before an `await`. `server.js`'s night shift fires
    `agents.keeperRun` and a prospect job concurrently against the same
    account; `keeperRun` reads the account, awaits an AI draft for
    seconds, then writes `snapshot + 1` — silently erasing every lead the
    prospect job metered during that await. Reproduced end to end: 21
    leads metered during the window, 1 recorded. Same shape for voice
    minutes. This under-meters (costs Dawnpipe AI spend that never lands
    against a plan or draws down a top-up balance) — it does not overbill
    anyone, but it's the same margin hole as item 11's billing bug, just
    the opposite direction and on a different pair of functions. Fix
    re-reads the account (`db.getAccount(account.id)`) instead of trusting
    the snapshot, same pattern already used in `lib/agents.js:473` and
    `server.js`'s `sentToday` re-read — safe because `db.js` is fully
    synchronous, so the re-read and write can't be interleaved by anything
    else. Verified: `node --check` clean; repro goes green; the audit's
    four suites (`test-reps`, `test-spam`, `test-voiceprofiles`,
    `test-assistant` — 87 assertions, note only `test-reps.js` exists on
    `main` today, the other three live on branches not yet merged) all
    pass. One thing for Alijah to know before merging, from the audit
    doc itself: accounts that have been under-metered will start
    depleting their allowance at the true rate once this lands — a
    visible behavior change, not a new charge, but worth picking the
    timing for. This and item 11 are now the two top merge asks; both are
    small, both are billing-correctness fixes, neither has anything left
    for this shift to do but keep flagging them.
    **Status (2026-12-03): superseded, do not merge this branch.** The
    independent audit process rediscovered the identical bug on 12-02
    (not knowing it had already fixed this on 09-02) and pushed
    `audit/2026-12-02-consume-stale-snapshot` cut from current `main`. This
    branch predates the AI Receptionist tier (added 10-19) — merging it now
    would delete that tier from `lib/plans.js`. Use the 12-02 branch instead
    (folded into the standing merge chain, see item 46); recommend Alijah
    close this one as superseded rather than merge or keep re-verifying it.

15. **Extend per-account retention to `smsThreads`, not just `calls`.**
    The 2026-09-02 audit (finding 2) found `lib/db.js`'s `smsThreads` cap
    (2000, global) has the same bug as `calls`' cap (item 12's second
    bullet) — plus it's worse, because a thread is live in-flight state
    (the missed-call text-back flow reads it to recover context), and
    eviction is by **creation order**, not recency: `saveThread` updates a
    row in place but `slice(-2000)` still evicts by original index, so a
    thread created this morning and texted all day can be evicted before
    an untouched thread from last week. Not biting yet at today's customer
    count — flagged as a "before 200 customers" item, same bracket as
    item 12. **The trap if this gets fixed:** `logActivity`'s existing
    `capPerAccount` (the pattern to reuse) walks forward and keeps the
    first N per account because that collection is newest-first
    (`unshift`); `calls` and `smsThreads` are oldest-first (`push`).
    Applying `capPerAccount` as-is would keep the OLDEST N per account and
    silently delete everything recent — the audit deliberately did not
    ship this for that reason, plus wanting to avoid two routines editing
    `lib/db.js` the same day (`keeper/2026-09-02-db-write-compact` was in
    flight). Needs a reversed/`newestFirst`-aware version of
    `capPerAccount` and a test asserting which rows survive, applied to
    both collections together. Good next `lib/db.js` slice for a future
    shift; not picked up today since `keeper/2026-09-04-unique-tmp-write`
    already touched the same file once this shift (same reason the audit
    gave for holding off).
    **Status (2026-09-05): shipped**, branch
    `keeper/2026-09-05-per-account-retention`, cut fresh off `main`
    (`c577195`, unchanged since 08-26 — no other branch has touched
    `lib/db.js` on `main` yet, so the "two routines same file" concern
    doesn't apply here). Added `capPerAccountOldestFirst(rows, perAccount
    = 500)` — walks backward instead of forward, keeping the newest N per
    account instead of the oldest, then restores oldest-first order for
    `saveCall`/`saveThread`. Applied to both `calls` (was a global
    `slice(-3000)`) and `smsThreads` (was `slice(-2000)`) together, exactly
    as the audit asked. `node --check` clean; `test-reps.js` (37/37) and
    `test-spam.js` (18/18) both still pass (neither exercises retention at
    scale). Smoke-tested against three isolated `DATA_DIR`s: a quiet
    tenant's one call/thread survives 600 writes from a busy tenant on the
    same file (global-cap bug); a row created early but updated
    600-writes-later survives the cap (creation-order bug); busy tenant
    lands at exactly 500 rows in both cases, keeping its newest, not its
    oldest — 6/6 assertions pass. This closes the queue-15/12-bullet-2 gap
    the audit flagged; item 16 (whether Render deploys ever overlap) is
    unrelated and still open.

16. **Render deploy-overlap check — owner-only, ten minutes.** The
    2026-09-02 audit couldn't determine from inside the repo whether
    Render's deploy strategy for this disk-backed service ever runs the
    old and new instance concurrently (`render.yaml`'s `healthCheckPath`
    comment claims zero-downtime, which would imply an overlap window;
    Render typically does *not* do zero-downtime for disk-backed services,
    which would mean no window). This is exactly the trigger item 1's
    2026-09-04 fix (unique temp filenames) now defends against regardless
    — so the fix doesn't block on the answer — but the answer still tells
    Alijah whether this was a live risk or a hypothetical one. One look at
    the Render dashboard's deploy settings/logs settles it; see today's
    report for the specific thing to check.

17. **Spam auto-block silently stopped re-arming after a 30-day quiet
    spell.** Found by an independent audit session (2026-09-09), branch
    `audit/2026-09-09-spam-strike-decay`. `lib/spam.js`'s `strike()` decided
    whether to patch or insert a `spamwatch` row from `rec()` — the
    *decayed* view, which returns `null` once a row is >30 days old even
    though the row still physically exists. A number that went quiet for
    30 days and then struck again got a second row inserted under the same
    id; every later read (`db.readCollection('spamwatch').find(...)`)
    found the first (stale, zero-points) row and reported 0 strikes
    forever after, so the auto-block could never re-arm for that number
    again, and `spamwatch.json` grew one duplicate row per strike,
    unbounded. **Status: shipped, ready to merge.** Fix adds `stored()` (a
    non-decaying existence check) and decides patch-vs-insert from that
    instead of `rec()`; `strikes()`'s decay behavior is unchanged. New
    test in `test-spam.js` reproduces the exact decay-then-restrike
    sequence and asserts a single row + working auto-block afterward.
    Re-verified today: merges clean against current `main` alone and
    together with items 18/19, `node --check` clean, full suite
    22/22 (`test-spam.js`) and 91/91 overall on the combined merge. This is
    a live security-relevant bug (repeat robocallers becoming permanently
    un-blockable) — recommend prioritizing this merge.

18. **Unauthenticated voice webhook could be hammered to stall every live
    call.** Found by the same 2026-09-09 audit session, branch
    `audit/2026-09-09-voice-webhook-log-flood`. The bad-Twilio-signature
    branch in `server.js` (reachable by anyone who can POST to `/voice/*`,
    no auth) called `db.logActivity()` on every rejected request;
    `logActivity` rewrites the whole activity file synchronously, so on
    this single-threaded server a burst of bad-signature POSTs turns into
    back-to-back multi-megabyte synchronous writes — a stall for every
    live call in progress at the same time. **Status: shipped, ready to
    merge.** Adds a once-a-minute gate (`anonLogAllowed`, global not
    per-IP, since the point is capping total write rate and an attacker
    picks their own source IPs) around that one log line; a genuinely
    misconfigured Twilio console still surfaces at one line/minute. Re-
    verified today: merges clean against `main` alone and together with
    items 17/19, `node --check` clean. Same priority tier as item 17 — a
    live DoS-adjacent bug on an unauthenticated path.

19. **`/voice/incoming` looked up the same caller history three times per
    call.** Found by the same 2026-09-09 audit session, branch
    `audit/2026-09-09-duplicate-caller-history`. `stats.callerHistory()`
    (reads + filters the whole `calls.json` and appointments file) was
    called separately for the spam-screen check, the greeting
    personalization, and the agent brief — all on the greeting path, where
    the caller is listening to silence while it runs. **Status: shipped,
    ready to merge.** Looks it up once, reuses the result for all three
    call sites; no behavior change. Re-verified today: merges clean alone
    and together with items 17/18, `node --check` clean. Lower priority
    than 17/18 (performance, not correctness/security) but trivially safe
    to fold into the same merge batch.

20. **Shared Dawnpipe sending domain skipped warmup entirely.** `main` moved
    for the first time in 22 days today (`c577195` → `a70c1ec`, 6 commits: a
    new one-click "let Dawnpipe send for me" mailbox feature plus MX-based
    SMTP host detection). Audited the new code the same way this queue
    audits everything landing on `main`: the `useDawnpipe` branch of `POST
    /api/settings/smtp` (`server.js`) set `smtp.useDawnpipe` but never
    touched `account.warmup` — unlike the own-mailbox branch one block
    below it, which explicitly restarts warmup on a domain change. Net
    effect: a brand-new account has no warmup state at all, and
    `sending.warmupAllowance()` treats that as `Infinity` — so it could
    send its full daily cap (default 50) through the shared
    `support@dawnpipe.com` domain on day one, with zero pacing. That
    domain is pooled across every customer who opts into this feature, so
    it's the one domain in the whole system that most needs the ramp — a
    single customer blasting their cap on day one degrades deliverability
    for everyone sharing it, not just themselves.
    **Status (2026-09-16): shipped**, branch
    `keeper/2026-09-16-dawnpipe-send-warmup`, cut fresh off `main`
    (`a70c1ec`). Mirrors the own-mailbox path's exact "same domain keeps
    its ramp, different domain restarts it" logic for `useDawnpipe`, and
    now returns `warmup` status in the response for parity. Added 3
    assertions to the new `test-sending-mode.js` (warmup enabled on the
    Dawnpipe domain, day-one allowance is the warmup floor (10) not
    unlimited, re-enabling on an unchanged domain doesn't reset the ramp)
    — 12/12 in that suite, 98/98 across all five suites. `node --check`
    clean on `server.js`. While investigating, re-verified all 18 standing
    `keeper/*`/`audit/*` branches (items 1/11/12/14/17/18/19 above, plus
    the design-doc branches) actually merge clean against the new `main`
    via real `git merge --no-commit --no-ff` in an isolated worktree, not
    just `git merge-tree` (which flagged all 14 non-design branches as
    conflicting — a false alarm from that tool's coarse per-file
    reporting, the exact failure mode flagged 2026-09-01; the real merges
    all auto-resolve clean). Nothing broke.

21. **URGENT — merge `audit/2026-09-16-smtp-crlf-injection`.** New independent audit run
    (2026-09-16, lens (c) security, first time that lens has been covered —
    `ops/audit/2026-09-16.md` on `keeper-audit`) found and reproduced a **critical** SMTP
    command/header injection: a lead's email address is never validated anywhere
    (`server.js:3483` import -> `lib/db.js:418` `addLeads()` -> `isSendableLead()` accepts
    `imported` rows -> `lib/agents.js:485` copies it verbatim into the send queue), and
    `lib/smtp.js` writes it raw into `RCPT TO:<${msg.to}>` and `To: <${msg.to}>` — both
    line-oriented protocol. A CR/LF in the address adds a second `RCPT TO` or closes `DATA`
    early and starts a forged message. Reproduced on the wire against a stubbed socket:
    `to = 'victim@example.com>\r\nRCPT TO:<attacker-target@example.net'` put two `RCPT TO`
    commands on one connection. On `smtp.useDawnpipe` ("let Dawnpipe send for you", one
    click, no credentials) this goes out through **our own system mailbox**, spending the
    exact sender-reputation advantage `COST.md` names as structural. Reachable by any
    account with `hasAccess` (a 7-day trial counts).
    **Status (2026-09-17): re-verified, ready to merge.** Confirmed today via a real
    `git merge --no-commit --no-ff` against current `main` (`a70c1ec`) in an isolated
    worktree — merges clean alone and combined with item 22 below. `node --check lib/smtp.js`
    clean; `test-sending-mode.js` 9/9 and `test-spam.js` 18/18 both pass on the merged tree,
    matching the audit's own verification. Fix guards only the fields with no other cover
    (recipient, envelope sender, attachment name/type, unsubscribe URL) — subject and sender
    name are deliberately untouched since `encodeHeader()` already covers them — and the
    thrown error message is worded to avoid `suppression.isHardBounce()`'s trigger words, so
    a rejected address doesn't get permanently suppressed as if the mailbox were dead. This
    is now the single highest-priority merge ask in the whole backlog — ahead of items 11/14,
    which are metering/billing correctness; this is an open-relay-shaped hole on the
    company's own sending domain, live in production right now.
    Two more findings from the same audit, not yet fixed, each needs a product/risk decision
    from Alijah rather than a Keeper patch — see `ops/audit/2026-09-16.md` for full detail:
    SSRF in `/api/profile/autofill` (unauthenticated URL fetch, reproduced reaching
    `169.254.169.254`, reachable by an unpaid account via the 2 free autofills), and the
    inbound Stripe webhook accepting a signature of any age (no timestamp tolerance, unlike
    Dawnpipe's own outbound verifier in `lib/hooks.js` which enforces 300s).

22. **`esc()` in `views/app.html` does not escape quotes, used inside HTML attributes.**
    Same 2026-09-16 audit, finding 3. Ten templates interpolate `esc()`'s output inside a
    double-quoted attribute (`title=`, `value=`, several `onclick=`); a bare `"` in the value
    closes the attribute. One crosses an account boundary: the owner-only Sales Reps screen
    renders *other accounts'* email addresses this way (`views/app.html:1834`,
    `loadUnattributed()`) — signup applies no format check, so a crafted address becomes a
    live event handler in the owner's own session on hover, running against every
    `/api/admin/*` route. Stripe's own address validation on checkout is the one thing
    standing between a signup and this actually landing; the audit couldn't test Stripe's
    validator from here, so delivery is unconfirmed but the sink is real.
    **Status (2026-09-17): re-verified, ready to merge.** Branch
    `audit/2026-09-16-esc-quotes` merges clean against current `main` alone and combined with
    item 21. Fix escapes `"`/`'` in `esc()`, closing the hover/no-interaction case everywhere
    at once (all 96 call sites feed `innerHTML`, so no visual change). **Explicitly partial**
    per the audit's own note: in `onclick="fn('${esc(x)}')"` the HTML parser decodes
    `&#39;`→`'` before the JS is parsed, so a quote still ends that string literal and a
    *click* (not just hover) can still run injected code — the real fix is `data-*` attributes
    plus a delegated listener, a UI refactor not an audit patch. Recommend merging this now
    (it closes the worse, no-interaction case today) and tracking the click-still-works gap
    as its own follow-up rather than blocking the merge on the full refactor.

23. **Backlog decision needed.** 20 `keeper/*`/`audit/*` branches now open, zero merged to
    `main`, unchanged in substance from every prior day's flag — see `ops/KEEPER-LOG.md` for
    the running count. Items 21/22 above are today's addition and are now the top two asks,
    ahead of the standing items 11/14 (billing/metering correctness). Repeating only because
    the 2026-09-16 audit independently made the same point: the backlog itself, not
    remaining Keeper or audit work, is the bottleneck.

24. **URGENT — merge `audit/2026-09-23-send-lock-duplicate`.** New independent audit run
    (2026-09-23, lens (a), server.js request/webhook handlers — `ops/audit/2026-09-23.md` on
    `keeper-audit`) found and reproduced a **High**-severity live bug: the one-send-per-account
    lock's staleness check (`server.js:447-450`) compares a job's **total age** against 30
    minutes, but its own comment says "no progress for 10 minutes" — a different, much
    stricter predicate. Default pacing is 180-450s between emails, so a healthy run is
    "stale" by roughly its sixth email. A second click (or the one-button send path
    `a70c1ec` just made primary) then force-expires the still-running job, releases the
    lock, and starts a second job over the same still-`approved` drafts — and nothing tells
    the first job to stop, so both loops send. Every remaining recipient gets the cold email
    twice, from a warming domain, silently (both sends log as normal in `db.logSend`).
    Reproduced end-to-end with a virtual-clock harness (2 of 3 recipients double-sent).
    **Status (2026-09-24): independently re-verified, ready to merge.** Read the fix
    directly (not just the audit's own report): it measures staleness from a new
    `lastProgressAt` stamped every loop iteration instead of `startedAt`, sets
    `stopRequested` when force-expiring so a wedged job that does wake up halts instead of
    racing its replacement, and re-reads each queue item's status immediately before sending
    (closing a second, related bug for free: `/api/queue/adjust` rewriting a draft mid-run
    could otherwise send the stale pre-edit copy). Confirmed via `git merge --no-commit
    --no-ff` in an isolated worktree: merges clean against current `main` (`a70c1ec`) alone
    and combined with `audit/2026-09-23-readbody-utf8`; `node --check server.js` clean;
    `test-sending-mode.js` 9/9 on the merged tree. This is now the single highest-priority
    merge ask — it is actively duplicate-emailing customers' leads every time a send job
    runs past ~6 emails and gets a second click, on a domain whose entire warmup/reputation
    strategy assumes one send per recipient, and it has been live since `a70c1ec`
    (2026-09-15, the commit that made one-button send — and therefore a second click on it —
    the primary path). Ahead of items 11/14/21/22.

25. **`audit/2026-09-23-readbody-utf8`** — High severity, same audit run. `readBody()`
    (`server.js:74-87`) decodes each TCP chunk independently (`b += d` on a `Buffer` with no
    `setEncoding`), so any multi-byte UTF-8 character split across a chunk boundary — routine
    for any body past ~1400 bytes — comes out corrupted. For `/webhook/stripe`
    (`server.js:2215`), the corrupted bytes are exactly what the signature HMAC is computed
    over, so a genuine Stripe event with a non-ASCII byte anywhere in its payload (customer
    name, address, product text) can verify as a forgery and get dropped with a 400 —
    `checkout.session.completed` lost this way leaves a paying customer locked out (partially
    masked by the reconcile-on-return path at `server.js:2308`); `customer.subscription.deleted`
    lost this way leaves a churned customer with access. Twilio webhooks are unaffected
    (form-encoded bodies are pure ASCII). **Status (2026-09-24): independently re-verified,
    ready to merge.** Fix buffers chunks as `Buffer`s and decodes once via `Buffer.concat` at
    the end, byte-count instead of char-count for the 2MB flood guard. Read the diff directly:
    minimal, no behavior change for any all-ASCII body. Merges clean alone and combined with
    item 24 (confirmed together in the same worktree pass); `node --check` clean. Second
    merge priority today, right behind item 24.

26. **Reported, not fixed, from the same 2026-09-23 audit** — each needs a product call, not
    a Keeper patch (full detail in `ops/audit/2026-09-23.md`):
    - The daily send cap can be spent ~2x in one calendar day: a run that crosses midnight
      keeps writing the date it started with, and a job started after midnight sees
      `sentToday` as 0 and grants a fresh cap while the pre-midnight job is still sending.
      Needs a decision: does a run keep the allowance it started with, or re-derive against
      the new day mid-loop? Both defensible.
    - `/v1/calls` and `/v1/bookings` filter `since` **after** truncating to the newest `lim`
      rows, so an integration polling for incremental sync silently loses rows once volume
      exceeds `lim` between polls. Wants a cursor (`after=<id>`), an API design decision on a
      documented response shape.
    - `GET /u/<token>` unsubscribes on a bare GET, so corporate link scanners (Defender Safe
      Links etc.) auto-unsubscribe recipients who never clicked; the POST is correctly
      one-click (RFC 8058). Fix is a confirm-page on GET — a compliance-adjacent UX call.
    - `autofillsUsed` counter is a lost-update read-modify-write (same shape as items 1/14) —
      low stakes (free-tier autofill count), flagged because it's the third instance of this
      pattern and the audit is now recommending one shared `db.mutateAccount(id, fn)` helper
      rather than fixing each site individually.
      **Status (2026-10-10): fixed, branch `keeper/2026-10-10-mutate-account-autofill`.**
      Added `db.mutateAccount(id, mutator)` to `lib/db.js` — re-reads the account and applies
      `mutator` in the same synchronous pass as the write, so two concurrent
      `/api/profile/autofill` requests can't both act on the same stale snapshot (one
      previously lost its increment, or both could pass the "<2 free tries" gate at once).
      `mutator` returns a falsy value to veto the write atomically; the helper then returns
      `undefined` (vetoed) vs. `null` (account not found) vs. the updated account (success),
      so callers can tell all three apart. `server.js`'s `/api/profile/autofill` gate now uses
      it instead of `updateAccount` + a stale in-memory increment. `node --check` clean on both
      files; all six suites pass, 103/103; isolated-`DATA_DIR` smoke test reproduces the old
      bug (two stale reads → one increment lost) and proves the fix (two sequential
      `mutateAccount` calls both land; a third past the cap vetoes without writing). Verified
      merges clean against current `main` alone and individually against the 12 other open
      branches touching `lib/db.js`/`server.js`. This is the shared primitive the note above
      asked for — item 1 and item 14's fixes (on other branches) are a different shape
      (re-read-before-write inline, not via a shared helper) and are not required to switch to
      it, but any *new* account-counter site should use `mutateAccount` rather than repeat the
      pattern a fourth time.

27. **Backlog re-verified 2026-09-30, now 24 branches, zero merged.** `main` moved one commit
    since the last full check (`a70c1ec` → `facb991`, a cosmetic from-price fix, nothing
    security- or billing-relevant — audited, no new bypass/race/injection sites). Re-ran a real
    `git merge --no-commit --no-ff` of the four top-priority branches together against current
    `main`: `audit/2026-09-23-send-lock-duplicate` (item 24, duplicate-send, High),
    `audit/2026-09-23-readbody-utf8` (item 25, Stripe webhook corruption, High),
    `audit/2026-09-16-smtp-crlf-injection` (item 21, open-relay-shaped SMTP injection on
    Dawnpipe's own sending domain, **Critical**, unmerged 14 days now), and
    `audit/2026-09-16-esc-quotes` (item 22, attribute-injection XSS into the owner's own admin
    session, Medium) — all four still merge clean together, `node --check server.js` clean on
    the merged tree. Added one more branch today (`keeper/2026-09-30-sweep-stuck-calls-periodic`,
    item 3) — checked it merges clean alongside the other four, no conflict. Ranking unchanged
    from item 24's note: the CRLF injection (item 21) is the single highest-priority merge ask
    in the backlog — it's live on production's own sending mailbox right now — followed by the
    duplicate-send bug (item 24, actively double-emailing customers' leads on any send run past
    ~6 emails), then the webhook-corruption bug (item 25), then the metering/billing items
    (11/14), then the XSS fix (item 22). This is now day 14 of the CRLF fix sitting mergeable
    and unmerged; the one-shot command in today's report merges all four at once.

28. **URGENT — merge `audit/2026-09-30-preserve-unreadable-store-files`. A corrupt store file
    plus one ordinary write is currently unrecoverable, total data loss.** Found by the
    2026-09-30 independent audit run (`ops/audit/2026-09-30.md` on `keeper-audit`, lens (b),
    `db.js` write-safety). `main:lib/db.js`'s `read()` returns its empty-collection fallback for
    *any* failure — a file that exists but won't parse (zero-length after an unclean process
    kill, since `write()` renames without `fsync` and ext4 can publish an empty file; or
    truncated by a full disk) looks identical to "no records yet." Nothing throws, nothing logs,
    the app keeps serving — and the next ordinary write (a single signup, a single live call)
    persists that emptiness over the real file, permanently. There are no backups anywhere in
    this repo. Audit reproduced it end to end against the real `db.js`: 3 accounts + 2 calls
    seeded, file zeroed, one write later both files hold exactly the one new row and the rest
    is gone for good. **Status (2026-10-01): re-verified, ready to merge.** Confirmed via
    `git merge --no-ff` in an isolated worktree, both alone and combined with items 21/22/24/25
    (all five together, sequentially) — merges clean, `node --check server.js`/`lib/db.js`/
    `lib/smtp.js` clean, and `test-sending-mode.js` (9/9), `test-spam.js` (18/18), `test-reps.js`
    (37/37) all pass on the fully-merged tree. The fix (`quarantine()` in `lib/db.js`) only
    touches `read()`: an unparseable file is renamed aside to `<file>.corrupt-<ts>` and logged
    loudly instead of silently emptied; a failure to *read* (cold start, `EMFILE`/`EIO`/`EACCES`)
    is left untouched so a transient blip can't itself destroy a healthy store. This is
    containment, not prevention — the audit is explicit that real prevention needs `fsync`
    before rename plus off-box backups, both flagged as infrastructure/judgment calls for
    Alijah, not Keeper code. **This and item 21 (CRLF injection) are now the two highest-priority
    merges in the backlog** — item 21 for being actively exploitable right now, this one for
    being the only thing standing between an OOM kill or a full disk and losing every customer
    record permanently. Backlog is now 25 branches, still zero merged, five weeks running — see
    item 23/27; the audit's own headline this run was the backlog itself, again.

29d. **Status (2026-10-06): unchanged, re-confirmed.** `main` still `facb991`, zero new
    commits since 09-25 (11 days now). No new `keeper/*`/`audit/*` branches beyond the
    26 tracked on 10-03 through 10-05 (confirmed via `git ls-remote origin`), no new
    `keeper-audit` run since 09-30. Re-confirmed `keeper/2026-10-01-consolidated-critical-fixes`
    is still a direct git ancestor of `main` (`git merge-base --is-ancestor`), so still a
    conflict-free merge by construction. Nothing new to ship or flag beyond what's in
    today's report (`ops/reports/2026-10-06.md`).

29c. **Status (2026-10-05): unchanged, re-confirmed.** `main` still `facb991`, zero new
    commits since 09-25 (ten days now). No new `keeper/*`/`audit/*` branches beyond the
    26 tracked on 10-03/10-04 (confirmed via `git ls-remote origin`), no new
    `keeper-audit` run since 09-30. Re-confirmed `keeper/2026-10-01-consolidated-critical-fixes`
    is still a direct git ancestor of `main` (`git merge-base --is-ancestor`), so still a
    conflict-free merge by construction, not just by re-testing. Nothing new to ship or
    flag beyond what's in today's report (`ops/reports/2026-10-05.md`).

29b. **Status (2026-10-04): unchanged, re-confirmed.** `main` still `facb991`, zero new
    commits since 09-25 (six days now). No new `keeper/*`/`audit/*` branches beyond the
    26 tracked on 10-03 (confirmed via `git ls-remote origin`), no new `keeper-audit` run
    since 09-30. Re-confirmed `keeper/2026-10-01-consolidated-critical-fixes` is still a
    direct git ancestor of `main` (`git merge-base --is-ancestor`), so still a
    conflict-free merge by construction, not just by re-testing. Nothing new to ship or
    flag beyond what's in today's report (`ops/reports/2026-10-04.md`).

29a. **Status (2026-10-03): unchanged, re-confirmed.** `main` still `facb991`, zero new
    commits since 09-25. No new `keeper/*`/`audit/*` branches beyond the 26 tracked
    yesterday, no new `keeper-audit` run since 09-30. `keeper/2026-10-01-consolidated-critical-fixes`
    (item 29 below) is still the single highest-leverage merge available — still a
    conflict-free ancestor-merge of current `main`. Nothing new to ship or flag beyond
    what's in today's report (`ops/reports/2026-10-03.md`).

30. **Status (2026-10-08): `main` moved for the first time in 13 days — six of the top-priority merges landed.** `main` advanced `facb991` → `0ecb712` (20 commits). Confirmed by direct ancestry check (`git merge-base --is-ancestor`), not just the commit log: three real merges landed —
    - `keeper/2026-10-01-consolidated-critical-fixes` (item 29 below) — closes items **21** (SMTP CRLF injection), **22** (esc-quotes XSS), **24** (duplicate-send lock), **25** (Stripe webhook UTF-8 corruption), **28** (store-file quarantine). All five fixes are now live on `main`.
    - A fresh fix for item **11** (voice-status fallback double-billing) — **not** the old `audit/2026-08-26-voice-status-fallback-billing` branch, a new implementation (`8616294`, new `test-voicebilling.js`, 7/7 passing) that stamps a numeric `billedMin` on the call row and bills only the difference on a retry, covering both the live-call path and the `!call` fallback. Closing item 11.
    - `keeper/2026-09-30-sweep-stuck-calls-periodic` (item 3) — the periodic stuck-call sweep. Closing item 3.
    Sanity re-run against fresh `main` in an isolated worktree: `node --check` clean on `server.js` + all `lib/*.js`; all six suites pass, **103/103** (37 reps + 18 spam + 17 voiceprofiles + 15 assistant + 9 sending-mode + 7 new voicebilling).
    **Re-verified all 18 remaining open branches against this new `main`**, one real `git merge --no-commit --no-ff` per branch (not `merge-tree`): 16 still merge clean —
    `keeper/2026-08-25-atomic-rep-delete`, `keeper/2026-08-27-conversationrelay-design`, `keeper/2026-08-28-activation-funnel`, `keeper/2026-08-28-cost-md-sync`, `keeper/2026-08-29-media-streams-design`, `keeper/2026-08-30-prune-reset-tokens`, `keeper/2026-08-31-reconcile-stale-ops-docs`, `keeper/2026-09-02-db-write-compact`, `keeper/2026-09-04-unique-tmp-write`, `keeper/2026-09-05-per-account-retention`, `keeper/2026-09-13-topup-write-race`, `keeper/2026-09-16-dawnpipe-send-warmup`, `audit/2026-09-02-consume-stale-snapshot` (item 14, still URGENT — under-metering), `audit/2026-09-09-spam-strike-decay` (item 17), `audit/2026-09-09-voice-webhook-log-flood` (item 18), `audit/2026-09-09-duplicate-caller-history` (item 19).
    **Two now conflict with the new `main`, for different reasons:**
    - **`keeper/2026-09-03-billing-idempotency` (item 12's first bullet) is now superseded — recommend dropping it, not resolving it.** It conflicts on the exact lines `8616294` rewrote; its own guard (a boolean `billedMin` flag, bill-once-ever) is strictly weaker than main's new numeric `billedMin` (bills the true difference, also covers the `!call` fallback this branch never touched). Merging it as-is would regress main's new fix back to a boolean flag. No action needed from Alijah beyond leaving it unmerged; safe to delete.
    - **`keeper/2026-09-06-transfer-leg-cost` (item 12's fourth bullet, the missing `<Dial>`-leg cost) still has real, un-superseded value — just needs a one-line hand-merge.** Both branches add a field to the same `saveCall(...)` object literal in `server.js` (new main's `billedMin:` vs. this branch's `transferSec` on the `estimateCost` call) — textbook adjacent-line conflict, not a logic conflict. Resolution is keeping both lines:
      ```js
      billedMin: Math.max(alreadyBilled, minsToBill),
      estCost: voice.estimateCost({ durationSec: dur, turns: billableTurns, transferSec,
      ```
    Merge backlog is now 18 branches (12 `keeper/*` + 6 `audit/*`, down from 26), zero of which need Keeper code work — 16 are clean merges, one needs the one-line hand-resolution above, one should simply be dropped. Top remaining ask: `audit/2026-09-02-consume-stale-snapshot` (item 14, URGENT, under-meters leads/voice minutes under concurrent writes) is now the oldest URGENT item with nothing blocking its merge.

29. **Found: someone already built the one-branch merge this queue has been asking for.**
    `git fetch origin --prune` today turned up `keeper/2026-10-01-consolidated-critical-fixes`
    (pushed 2026-10-01 12:46 UTC, after yesterday's report was written — never logged here).
    It merges all five top-priority fixes (items 21/22/24/25/28) into one branch: five real merge
    commits, one per source branch, no squashing, so each fix's own history and commit message
    survive intact. Verified today: `facb991` (current `main`) is a direct git ancestor of this
    branch's tip (`52225cf`) — not just "merges clean," but a mathematically conflict-free
    fast-forward-style merge, guaranteed, not re-verified-by-testing. Checked out in an isolated
    worktree: `node --check` clean on `server.js`/`lib/db.js`/`lib/smtp.js`; all five test suites
    pass, 96/96 (37 reps + 18 spam + 9 sending-mode + 17 voiceprofiles + 15 assistant). Diff vs.
    `main` touches exactly `lib/db.js`, `lib/smtp.js`, `server.js`, `views/app.html`, plus three
    pre-existing audit report docs under `ops/audit/` — nothing outside what the five source
    branches already touched, nothing in a Keeper-forbidden path. **This supersedes yesterday's
    "one-shot merge command" — Alijah can now merge this single branch instead of five.** See
    today's report for the exact command. Not closing items 21/22/24/25/28 individually since
    they're still open until this branch (or an equivalent) actually lands on `main`.
    **Status (2026-10-08): MERGED into `main` (`0ecb712`, commit `5ebf694`) — this branch
    landed exactly as described. Closing items 21 (SMTP CRLF injection), 22 (esc-quotes
    XSS), 24 (duplicate-send lock), 25 (Stripe webhook UTF-8 corruption), and 28 (store-file
    quarantine) — all five fixes confirmed present and passing on fresh `main` (see item 30).

32. **New find (2026-10-12): `runCallbackQueue()` had no re-entrancy guard — a
    backlog could double-dial the same number.** Found while looking for siblings
    of the stuck-call/duplicate-run family (items 3 and 24) per this queue's
    standing brief. `placeCallback()` leaves a callback record at `status:
    'queued'` for the entire `await voice.placeCall(...)` (the live Twilio API
    round trip) and only flips it to `'called'`/`'failed'`/etc. after that
    resolves. `runCallbackQueue()` runs on a bare 60s `setInterval` with no lock:
    if processing the up-to-20 due records in one tick (each a real Twilio API
    call) ever took longer than 60s — a slow Twilio response, a burst of due
    callbacks, a transient network stall — the next tick's `setInterval` fired
    anyway, read the same still-`'queued'` rows, and placed a second real call to
    the same number before the first tick's write ever landed. Exactly the
    "double-run of an async loop on a bare timer" shape `startSendJob`'s lock
    (`activeSends` map, see its comment) already exists to prevent for the send
    queue — this loop just never got the equivalent guard. No evidence this has
    actually fired in production (would need Twilio latency genuinely exceeding
    60s, or ~20 due callbacks each taking >3s), but the window is real and the
    cost of hitting it is a customer's own customer getting called twice by the
    AI receptionist — worth closing regardless of whether it's fired yet.
    **Status (2026-10-12): fixed, branch `keeper/2026-10-12-callback-queue-reentrancy-lock`.**
    Added a module-level `callbackQueueRunning` boolean: `runCallbackQueue()`
    returns immediately if a previous call is still in flight, and clears the
    flag in a `finally` so a thrown error can't wedge the queue shut. Confirmed
    the `setInterval` is the function's only caller, so the guard can't block
    any other legitimate caller. `node --check server.js` clean; `test-reps.js`
    (37/37) and `test-voicebilling.js` (8/8, unaffected — different code path)
    both still pass. Cut fresh off current `main` (`0ecb712`, unchanged since
    10-08), a direct-ancestor fast-forward merge, conflict-free by construction.
    Did not re-verify the other 20 open branches against `main` this shift since
    `main` itself didn't move — consistent with 10-03 through 10-07's practice of
    skipping a re-check when nothing changed since the last full pass (10-08).
    **Status (2026-11-15): re-verified against item 44 and the full standing
    bundle — merges clean, not stale.** Yesterday's item 44 flagged this branch as
    "likely stale/conflicting by now" without checking. Checked for real in an
    isolated worktree: this branch alone still merges clean against current `main`
    (`df1af64`); together with `keeper/2026-11-14-callback-stuck-calling-sweep`
    (item 44) it also auto-resolves clean (`git merge --no-commit --no-ff` of both,
    both touch `server.js` but at different lines —
    `callbackQueueRunning`/`runCallbackQueue`'s tick-guard here vs. `placeCallback`'s
    pre-await status write and `sweepStuckCallbacks()` there); and together with the
    full 12-branch standing bundle from item 43 (14 branches total). `node --check`
    clean on `server.js` + all `lib/*.js` on the 14-branch tree; full suite
    **192/192** across all thirteen test files, identical to the 12-branch count —
    neither of these two adds its own test file, so no change expected. Confirms
    items 32 and 44 are complementary, not conflicting, and both safe to fold into
    the next merge batch alongside items 34-39/41/43.

33. **New find (2026-10-13): `lib/voice.js`'s in-memory `calls` Map leaked
    indefinitely under normal call volume — a gap the 2026-08-26 audit's
    in-memory-tracker sweep (item 3) missed.** That audit explicitly checked
    `jobs`/`sendJobs`/`callJobs`/`phoneJobs`/`activeSends` in `server.js` and
    concluded no in-memory tracker could go stuck without a persisted row —
    but never looked at `lib/voice.js`'s own `calls` Map, the live
    conversation-turn state keyed by call SID. `startCall()`'s only cleanup
    was `if (calls.size > 500) for (...) if (older than 1h) delete` — gated
    on the map first passing 500 *concurrent* entries. A call whose status
    callback never arrives (Twilio never delivers it, or a bug throws before
    `endCall()` runs) leaks its entry there forever, and at this product's
    call volume the map never gets near 500, so the gate never opens and the
    leak never gets swept — a slow, unbounded memory leak for as long as the
    process stays up. Same root cause as item 3's original bug (an in-memory
    handle to a call that Twilio considers long over), just the in-memory
    half instead of the persisted half, and not previously audited because
    item 3's checklist didn't include this particular Map.
    **Status (2026-10-13): fixed, branch `keeper/2026-10-13-voice-call-map-leak`.**
    Replaced the size-gated inline check with an unconditional 15-minute
    `setInterval` that sweeps any entry older than 1 hour — the same
    staleness bar the old check used, now independent of call volume. No
    behavior change for calls that complete normally (`endCall()` still
    removes them immediately). `node --check lib/voice.js` clean;
    `test-voicebilling.js` (7/7) and `test-reps.js` (37/37) both still pass
    — neither exercises this Map directly, confirming no regression in the
    paths that do touch call state. Cut fresh off current `main` (`0ecb712`,
    unchanged since 10-08), a direct-ancestor fast-forward merge,
    conflict-free by construction. Did not re-verify the other ~21 open
    backlog branches against `main` this shift, consistent with prior
    shifts' practice of skipping that re-check when `main` hasn't moved.

34. **URGENT — merge `audit/2026-10-14-reset-invalidate-sessions`. A password
    reset did not sign out any other device.** New independent audit run
    (2026-10-14, lens (c) security — `ops/audit/2026-10-14.md` on
    `keeper-audit`), found after this shift's 10-14 report had already been
    written, so not caught until today. `lib/db.js`'s `destroyAllSessions()`
    has existed since the session store was written, its own comment says
    it's "used after a password reset" — and it was called from nowhere.
    `/reset` changed `salt`/`passHash` and issued a fresh cookie, but every
    session already minted for that account (30-day life, `getSession` only
    checks `exp`, never the password) stayed valid for up to a month. That
    inverts the point of the feature: someone resets specifically because
    they believe another device still has access — a borrowed/sold laptop, a
    lifted cookie — and the reset tells them they're safe while the
    intruder's session keeps working. Reproduced end to end against real
    `lib/db.js` with an isolated `DATA_DIR` (pre-fix: attacker session still
    valid after reset; post-fix: attacker session dead, victim's new session
    lives, other tenants untouched).
    **Status (2026-10-15): re-verified today, ready to merge.** Confirmed via
    a real `git merge --no-commit --no-ff` against current `main` (`0ecb712`)
    in an isolated worktree — merges clean (only `server.js` touched, 11
    insertions), `node --check server.js` clean, all six suites pass on the
    merged tree, **103/103**. Fix is one call
    (`db.destroyAllSessions(accountId)`) placed between the password write
    and the new `createSession`, plus a clearer activity-log line. This is
    now the single highest-priority merge ask in the backlog — ahead of item
    14 — since it's the only open finding with a plausible path to full
    account takeover (PII, call recordings/transcripts, connected mailbox,
    Stripe portal, send-as-them) via nothing more than a cookie someone
    already had before the owner "secured" their account.
    **Two more findings from the same audit, reported but not fixed — each
    needs Alijah, not a Keeper patch, per the audit doc:**
    - **Rate limiting and the TCPA consent IP both key off the
      client-controlled leftmost `X-Forwarded-For` entry** (`server.js:134-137`,
      `:1000`). If Render's load balancer appends (rather than replaces) the
      real IP — the standard nginx `$proxy_add_x_forwarded_for` idiom — every
      throttle in the app (`/login` 10/15min, `/signup` 20/hr, `/forgot`,
      `/cb/:slug`, `assistant`, `adjust`) is bypassed by rotating one header
      value per request, and the TCPA consent record (`callbacks.json`'s
      append-only, never-pruned evidence of caller consent) becomes
      self-reported by the same header. The audit deliberately did not patch
      this: guessing the trusted-proxy depth wrong in the other direction
      (reading rightmost with zero hops) collapses every customer onto the
      load balancer's own IP and locks out the whole tenant base at
      `/login`'s 10-attempt cap — a self-inflicted outage. It needs one
      production measurement first (log the raw `X-Forwarded-For` on one
      request, count the hops, then key a `TRUSTED_PROXY_HOPS` env var off
      that) — something only Alijah can do; this session's network egress to
      dawnpipe.com is blocked (see Site status), and every candidate route is
      either a POST or authenticated, both off-limits to this shift's GETs
      even if egress worked. See today's report for the exact thing to
      check.
    - **`/v1/*` parses the entire account store on every unauthenticated
      request, before the API-key check runs** (`server.js:2305-2310`). The
      per-key rate limit only applies after a key matches, so a wrong key is
      never throttled, and each attempt is a full synchronous
      `fs.readFileSync`+`JSON.parse` of `accounts.json` on the event loop
      shared with live calls — same shape as the still-unmerged
      2026-09-09 webhook-log-flood finding (item 18, which already merged),
      just on a different unauthenticated path. Key-guessing itself isn't
      the risk (`dp_live_`+48 hex isn't brute-forcible); the cost asymmetry
      per guess is. Fix needs a per-IP throttle *before* the lookup, which
      depends on the `X-Forwarded-For` finding above being resolved first —
      flagged, not actioned, for that reason.
    Also noted by the same audit (confirmed, no action needed): the SMTP CRLF
    fix (item 21) and `esc()` quote fix (item 22) are both verified live and
    correct on current `main` — the audit independently re-checked both
    rather than trusting the merge titles. And a smaller related gap,
    deliberately left out of this branch to keep it single-purpose: a
    password reset doesn't invalidate the account's *other* outstanding
    reset tokens (request three reset emails, use one, the other two still
    work for the hour) — same stale-credential family, smaller blast radius,
    belongs with `keeper/2026-08-30-prune-reset-tokens` rather than its own
    branch.
    **Status (2026-10-16): the `/v1/*` bullet above was picked up this
    shift, against the audit's own stated reason for holding off —
    flagging the disagreement rather than burying it.** The audit declined
    to fix this because the only available throttle keys off
    `X-Forwarded-For`'s leftmost entry via the existing `rateLimited()`
    helper, and that's the same client-controllable signal the
    X-Forwarded-For finding (above) says might be spoofable if Render
    appends rather than replaces — so the audit wanted the proxy-depth
    question answered first, to build a `TRUSTED_PROXY_HOPS`-correct fix
    rather than one resting on an unconfirmed assumption.
    That reasoning is sound for the *login* throttle (10 attempts/15min —
    everyone colliding onto one misread IP locks out the whole tenant
    base almost immediately) but this shift judged the specific numbers
    different enough here to act anyway: picked **120 requests/minute per
    IP**, deliberately far above what the existing per-key limiter already
    allows one legitimate integration (600/hour ≈ 10/min sustained), so a
    single customer's own polling can't trip it. The real risk isn't a
    single customer being throttled, it's **every /v1/* caller across the
    whole customer base colliding onto the same bucket** if this
    session's reading of the header is wrong in the specific way that
    collapses all clients onto one apparent IP (e.g. if the leftmost entry
    the server reads is always Render's own load-balancer address rather
    than the real client's). At today's customer count that aggregate is
    very unlikely to reach 120/min; it stops being safe once Dawnpipe has
    enough live API-key customers polling concurrently that their combined
    legitimate traffic could — a scale question, not a code question, and
    one more reason (beyond the X-Forwarded-For finding's own two) this
    session can't settle alone. Branch `keeper/2026-10-16-v1-unauth-rate-limit`,
    pushed, NOT recommended for an unconditional merge — see today's report.
    Either resolve the X-Forwarded-For proxy-depth question first (settles
    this the same way it settles item 34's other two findings), or merge
    this branch only once satisfied 120/min has real headroom over current
    aggregate `/v1/*` traffic (`/api/admin/spend` or Render logs would show
    it; this session can't). `node --check` clean; all six suites still
    pass, 103/103 (no behavior change for any request that doesn't trip
    the new limiter).
    **Status (2026-10-17): closed the small sibling gap flagged in the
    audit's last paragraph.** `useResetToken()` (`lib/db.js`) only deleted
    the one token being consumed — request three reset emails, use one,
    the other two still worked for the rest of the hour. Now consuming any
    token for an account deletes every other outstanding token for that
    same account in the same write, leaving other accounts' tokens
    untouched. Smoke-tested against an isolated `DATA_DIR`: using one of
    three tokens for account A invalidates the other two for A, and
    account B's own token is unaffected. `node --check` clean; `test-reps.js`
    37/37 (unaffected — doesn't touch resets). Branch
    `keeper/2026-10-17-reset-invalidate-siblings`, cut fresh off current
    `main` (`0ecb712`, unchanged since 10-07 — 10 days now), a direct
    fast-forward merge, conflict-free by construction. The two X-Forwarded-For
    findings and item 34's main merge ask (`audit/2026-10-14-reset-invalidate-sessions`)
    are still open and still need Alijah, not a Keeper patch — see today's
    report. Did not re-verify the other ~24 open backlog branches against
    `main` this shift since `main` hasn't moved, consistent with prior
    shifts' practice.
    **Status (2026-10-20): `main` moved for the first time in 13 days**
    (`0ecb712` → `df1af64`, two commits, both authored directly by Alijah —
    not Keeper or audit work). Audited both: `3affdd6` adds a new
    `receptionist` pricing tier ($169/mo, 300-min cap, phone-only, no
    lead-gen) to `lib/plans.js` — pure data/config addition, no new write
    path, no bypass of `db`'s atomic path. `df1af64` adds the public
    `/partners` affiliate page and a `POST /partners/apply` handler
    (`server.js`) that emails the owner via the system mailbox — checked it
    against this queue's own standing CRLF-injection concern (item 21):
    the applicant-controlled `name` field lands in the email `Subject`,
    which passes through `lib/smtp.js`'s `encodeHeader()`, which base64-
    encodes the **entire** header the moment it contains any byte outside
    printable ASCII (`\r`/`\n` included) — so a crafted name can't inject
    headers. The recipient (`RCPT TO`) is the hardcoded owner address, not
    user input. Rate-limited 5/hour per the existing (X-Forwarded-For-
    keyed) limiter. No new finding. Re-verified the two highest-priority
    pending merges against this new `main` with a real `git merge
    --no-commit --no-ff` in an isolated worktree: item 34
    (`audit/2026-10-14-reset-invalidate-sessions`) and
    `keeper/2026-10-17-reset-invalidate-siblings` both still merge clean,
    individually and together; `node --check` and `test-reps.js` (37/37)
    pass on the merged tree. Also spot-checked item 14
    (`audit/2026-09-02-consume-stale-snapshot`), the one other open branch
    that touches `lib/plans.js` (the file the new `receptionist` tier
    landed in) — auto-merges clean, no conflict with the new tier entry.
    Did not re-verify the remaining ~22 branches individually; none of them
    touch `lib/plans.js`, and the `server.js` changes in `df1af64` are two
    small, additive, line-isolated blocks (sitemap array, a new route
    inserted after `/about`) unlikely to collide, consistent with how this
    queue has triaged small additive `main` commits before (e.g. 2026-09-16
    item 20).
    **Status (2026-10-22): still open, now 8 days unmerged.** Re-verified
    `audit/2026-10-14-reset-invalidate-sessions` and
    `keeper/2026-10-17-reset-invalidate-siblings` still merge clean against
    current `main` (`df1af64`, unchanged since 10-20) — individually, and
    together with the two new item 35 branches below (all four at once,
    one combined `git merge --no-commit --no-ff` in an isolated worktree:
    clean, no conflicts, `node --check` clean, suites pass on the merged
    tree). Still the single highest-priority merge ask; the two
    X-Forwarded-For findings still need Alijah's production measurement,
    not a Keeper patch.

35. **URGENT — merge `audit/2026-10-21-no-salvage-on-handled-calls`. A call
    that already reached an ending can still get a fabricated booking, and
    a confirmation text sent to a number that just opted out.** New
    independent audit run (2026-10-21, lens (d) — voice state machine,
    `ops/audit/2026-10-21.md` on `keeper-audit`), found after this shift's
    10-21 report had already been written. `/voice/status`'s hangup-salvage
    step re-reads the transcript with the model and books whatever the
    caller asked for whenever `call.turns` has caller speech — but it never
    checked whether the call had already been resolved another way. Four
    endings were exposed to it: a robocall the tripwire or the model judged
    spam (hung up on deliberately, not billed — now salvaged into an
    invented appointment anyway); a caller who said stop/DNC mid-call
    (opted out, suppressed — then texted a booking confirmation at the
    exact number that just told us to stop contacting them); and a call a
    human transferee actually picked up (whatever the human and caller
    agreed to happened off our transcript entirely — salvage reads only
    the pre-transfer half and invents something on top of it, texting the
    caller a confirmation for an appointment nobody made and that may
    contradict what the human just told them). Fixed with a single
    `call.saved = true` flag set at each of the four ending sites
    (spam tripwire, AI-judged spam, dnc action, dial-waterfall
    `completed`/`answered`) and one added guard at the salvage call site:
    `if (!snapshot.saved && ...)`. New suite `test-voicesalvage.js` drives
    all five shapes end-to-end through real signed Twilio webhooks against
    the running server (robocall, AI-judged spam, opt-out, transferred, and
    the one case that SHOULD still salvage — a caller who just hung up
    mid-sentence) with Twilio's REST API intercepted at `fetch` so no SMS
    ever actually sends; confirmed all four bad cases stop inventing
    appointments and stop texting, confirmed the genuine hang-up case still
    gets rescued. Verified independently this shift: merges clean against
    current `main` (`df1af64`) in an isolated worktree, `node --check`
    clean, all eight suites (now 123 tests, up from 103) pass on the merged
    tree, including the new `test-voicesalvage.js` (15/15) on its own.
    Also verified it merges clean together with item 34's two branches and
    item 35's own sibling fix below — no cross-branch conflicts across all
    four. This is a correctness/trust bug with real customer-facing fallout
    (a plumber's customer gets texted a fake appointment time; a number
    that opted out gets contacted again) — recommend merging ahead of the
    lower-severity backlog.

    **Same audit, second branch — `audit/2026-10-21-voicemsg-blocking-mailer`.**
    `/voice/msg` (the over-plan-limit message-taking path, a live Twilio
    webhook) awaited the system mailbox notification before replying to the
    caller. The audit measured the mail call at up to 20,042ms against a
    stalled mail server (`lib/smtp.js` allows 20s to connect, 30s idle) —
    well past Twilio's 15s webhook deadline, so the caller hears Twilio's
    own "an application error has occurred" on exactly the path whose job
    is to fail *gracefully* when the account is out of minutes. Fixed by
    making the notification fire-and-forget (`.catch()` logging instead of
    `await`/`try`), matching every other `notify` call elsewhere on the
    voice webhooks — the message is already written to the diary before
    the mail send starts, so nothing is lost by not waiting. New suite
    `test-voicemsg.js` drives the real route against a TCP server that
    accepts the connection and never replies (a true stall, not a timeout
    stub) and asserts the webhook answers in well under 3s. Verified
    independently this shift alongside the branch above: merges clean,
    `node --check` clean, `test-voicemsg.js` (5/5) passes standalone and as
    part of the full 123-test combined run. No behavior change for a
    healthy mail server; only changes the stalled-mailer case from
    "caller hears an error" to "caller hears the message was taken."
    Recommend merging together with the branch above — both are small,
    single-purpose, same audit run, no overlap in the lines they touch.

36. **URGENT — merge `audit/2026-10-28-dawnpipe-send-gate`. "Let Dawnpipe send
    for you" can never actually send.** New independent audit run (2026-10-28,
    lens (a) — `server.js`'s request/webhook handlers, `ops/audit/2026-10-28.md`
    on `keeper-audit`), found after this shift's 10-28 report had already been
    written. One-click sending (`smtp.useDawnpipe`) deliberately stores no
    password — everything that actually sends resolves the config through
    `outboundSmtpCfg()` (`server.js:15-22`), which swaps in the system mailbox,
    and that path is correct. But the fail-fast gate in front of `/api/send/run`
    (`server.js:3537`, added so an async job's error is "easy to miss") read
    `account.smtp` raw instead of the resolved config, so `cfg0.pass` was always
    undefined for a Dawnpipe-mode account — the gate refused every send with
    "Connect your sending mailbox first," on a tab that was still showing it as
    connected. The one-button send in `views/app.html` runs approve-all (which
    succeeds, flipping every draft to `approved`) immediately before the send
    call that then 400s — so a customer who clicks it loses the drafts' pending
    state AND never gets a send, with no path out inside the product except
    abandoning the feature for a personal Gmail connection. Reproduced end to
    end through real HTTP against the running server. Fires live the moment
    `SYSTEM_SMTP_USER`/`SYSTEM_SMTP_PASS` are set in Render (same condition that
    reveals the button at all); latent otherwise. The audit could not confirm
    from here whether that env var is actually set in production — `GET
    /health`'s `mail: <bool>` answers it in one anonymous request, but this
    session's egress to dawnpipe.com is blocked (see Site status) — flagging
    for Alijah to check directly.
    **Status (2026-10-29): independently re-verified this shift, not taken on
    trust.** Read the diff directly: the fix is one line, the gate now reads
    `outboundSmtpCfg(account)` — the same resolved config `startSendJob` already
    reads — so the two can no longer disagree; an account with no mailbox at all
    is still refused with the same message (confirmed `test-sending-mode.js`'s
    added "no mailbox = refused, as before" assertion covers exactly that).
    Merged into an isolated worktree off current `main` (`df1af64`, unchanged
    since 10-20): clean alone, clean combined with the other 2026-10-28 branch
    below (item 37), and clean combined with all four of item 34/35's top-priority
    branches at once (six-way `git merge --no-commit --no-ff`, no conflicts).
    `node --check` clean on `server.js` + all `lib/*.js` on every combination
    tried. Full suite on the six-branch combined tree: **130/130** across all
    eight suites (37 reps, 18 spam, 20 voiceprofiles, 15 assistant, 13
    sending-mode, 7 voicebilling, 15 voicesalvage, 5 voicemsg). This is a
    revenue-affecting bug on the product's own flagship low-friction onboarding
    path (the whole point of "let Dawnpipe send for you" is skipping an app-
    password setup step that visibly loses signups) — recommend merging ahead of
    the lower-severity backlog, alongside item 34/35's bundle since all six
    verify clean together.
    **Related, not fixed here, flagged by the same audit:**
    `keeper/2026-09-16-dawnpipe-send-warmup` (6+ weeks open) touches this exact
    code path (Dawnpipe-mode warmup state) and didn't catch this gate — worth
    merging together and re-reading the whole mode once rather than as two
    separate reviews.

37. **merge `audit/2026-10-28-count-phone-lines-once`. A legacy account's one
    rented line was counted twice against the 2-line cap.** Same 2026-10-28
    audit run, second branch. `server.js:2814`'s `linesHeld` summed
    `account.voice.numberSid` (the pre-per-business-numbers legacy slot) plus
    every profile's own `numberSid` — but `db.saveProfileVoice` (`lib/db.js:258`)
    deliberately seeds a profile's voice config from the legacy resolver on its
    first save, copying the SAME number and `numberSid` onto the profile without
    clearing the account-level original (load-bearing: a cold partial patch
    would shadow the legacy number and kill the line — not itself a bug).
    The counter one level up just read that one real, single Twilio line as two
    rented lines. Trigger is any ordinary save on the AI Answering tab, the
    call-back toggle, a release, or a reassign — after that, a legacy
    customer's cap is fully spent on a single $1.15/month DID, and "add a line
    for my second business" is refused with "Your account already rents 2 phone
    lines." Reproduced against real `lib/db.js` in a throwaway data dir: one
    real Twilio line, `linesHeld` reads 2 after one greeting save, a genuine
    second-business purchase is rejected.
    **Status (2026-10-29): independently re-verified this shift.** Fix counts
    distinct `numberSid`s via a `Set` instead of summing two slots that can
    alias the same purchase — measures what the cap was actually meant to
    protect (purchases, not slots). `test-voiceprofiles.js` gained 3 assertions
    (greeting save copies the line onto the profile without double-counting; a
    second business can still rent its own line; two genuinely distinct lines
    still exhaust the cap) — 20/20. Verified the same way as item 36: clean
    merge alone, combined with item 36, and combined with the full six-branch
    top-priority set; full eight-suite run on that combined tree, 130/130; no
    conflicts anywhere tried. Lower severity than item 36 (narrower trigger,
    smaller blast radius — legacy multi-business accounts only) but equally
    safe to merge in the same batch; no reason to hold it separately.
    **Also from the same audit, reported but not fixed — a product decision,
    not a bug, per the audit's own framing:** `/api/scout/brief`
    (`server.js:3631`, `lib/agents.js:552`) is the one AI-spend endpoint (a
    Sonnet-plus-web-search call, up to 6000 tokens) with none of the guards
    every sibling endpoint has — no quota consumption, no job lock, no rate
    limit. A 7-day trial has `stripe.hasAccess` throughout and can hold many in
    flight at once; cost lands on the owner's Anthropic key regardless of
    whether the trial ever converts. The house idiom is one line
    (`rateLimited(req, 'brief', N, 60*60*1000)`), but picking N is a judgment
    call this shift is declining to make unprompted (a customer-facing
    behavior change if N is wrong in the strict direction) — same reasoning
    the audit itself gave. `/api/profile/autofill` has the identical shape one
    notch down (already queued from 09-16 as the SSRF surface) and is also
    unbounded for a paid account. Flagging both for Alijah's call on the
    number; see today's report.
    **Status (2026-11-01): re-verified with a full test run, not just
    `git merge-tree`.** `main` unchanged since 10-19 (`df1af64`), no new
    `keeper/*`/`audit/*` branch since 10-28, `keeper-audit` unchanged since
    10-28 (`6ca6279`) — nothing new to triage. Re-did the six-branch
    top-priority merge (items 34/35/36/37's four branches plus the two
    10-28 branches) in a fresh isolated worktree with real `git merge
    --no-ff` commits chained one after another, and actually ran all eight
    test suites on the merged tree rather than re-trusting the 10-29
    writeup: clean merge, `node --check` clean, **130/130** across all
    eight suites. No code change needed — this confirms the batch is still
    exactly as safe to merge as 10-29 found it, three days later and
    fresher-verified than yesterday's report (which didn't re-run this).

38. **URGENT — merge `audit/2026-11-04-cap-consent-text`. Anyone with a
    customer's public form link can stop the phone product, no account
    needed.** New independent audit run (2026-11-04, lens (c) security,
    `ops/audit/2026-11-04.md` on `keeper-audit`), found after this shift's
    11-04 report had already been written. The hosted call-back form
    (`/f/<slug>`, public, meant to be published on a customer's own site)
    caps every field except one: `server.js:999`'s `consentShown` takes
    the client-posted `consentText` with only `MAX_BODY`'s 2MB request cap
    bounding it, and it lands in `callbacks.json` — the one collection
    `lib/db.js:29-35` documents as append-only and never pruned, rewritten
    in full on every insert. Measured against the real `db.js`: 25
    unauthenticated POSTs → 52MB file → 0.5-0.9s of the event loop fully
    blocked on every further insert (dead air on whatever voice call is
    live, for every tenant on the instance) — and `runCallbackQueue`
    re-reads the whole file every 60 seconds forever after. The 20/hour
    per-IP throttle does not brake this: it keys on `x-forwarded-for`
    (the still-open 10-14/11-04 hop-count gap), and the audit got 25/25
    POSTs through by varying that header. Reproduced end to end through
    real HTTP against the running server.
    **Verified independently this shift (2026-11-05), not taken on
    trust.** Read the diff: `.slice(0, 2000)` on the client value at
    `server.js:1011`, sized off the genuine wording (591-778 chars) so
    no real submission is truncated. Merged into an isolated worktree off
    current `main` (`df1af64`, unchanged since 10-19 — 17 days now) as an
    octopus merge together with items 38's two sibling branches below;
    clean, no conflicts. `node --check` clean on `server.js` and all 27
    `lib/*.js`. Full suite on the combined tree: **137/137** across all
    nine suites (103 pre-existing + the three new: `test-callbackform.js`
    9/9, `test-signup.js` 16/16, `test-unsubscribe.js` 9/9 — matching the
    audit's own "34 assertions, 14 failing on main" to the byte). This is
    the single highest-priority merge ask in the backlog right now: a
    one-line fix for an unauthenticated, no-account-needed way to take
    down the voice product, which is 95% of cost of goods and the entire
    value proposition. Recommend merging ahead of everything else,
    including items 34-37's standing bundle.

    **Same audit, second branch — `audit/2026-11-04-validate-signup-email`.**
    Signup's email check was "not empty," not "a valid email," despite the
    error message's wording (`server.js:2270`). Matters because `esc()`
    confirmed-in-Chromium does not protect a JS string inside an `onclick`
    attribute (the browser HTML-decodes the attribute before parsing the
    JS, so `&#39;` becomes a real `'` and the string closes) — and a
    crafted signup email reaches exactly that sink on the owner-only Sales
    Reps screen (`/api/admin/reps/unattributed`), which runs with
    `/api/admin/*` privileges. Gated today only by Stripe's own
    `customer_email` validation on checkout, which is not Dawnpipe's to
    rely on. Fix applies `/partners/apply`'s existing regex + 120-char cap
    at account creation only (pre-existing rows can still log in).
    Verified same way as above: `test-signup.js` 16/16 on the combined
    tree. The `onclick` sink itself is NOT fixed by this — same open item
    as 09-16/10-28 (data-* attributes + delegated listeners, a multi-site
    refactor), restated below.

    **Same audit, third branch — `audit/2026-11-04-escape-unsub-email`.**
    `/u/<token>` interpolated a lead's email address into HTML unescaped
    (`server.js:2086`). Correction to 10-28's framing: `render.yaml:33-34`
    generates `SESSION_SECRET` with `generateValue: true`, so the
    forged-token path 09-16/10-28 worried about is not live unless the var
    was removed in the Render dashboard — "fail loudly if unset" is still
    worth doing as defence-in-depth, not as closing a live hole. What's
    real without that assumption: a lead's address (CSV import, `/v1`
    push, or a prospecting run — nothing validates its shape but a CR/LF
    check) can carry markup, and it was rendered unescaped on an origin
    same-site with the app. Low-Medium, real gates in front of it (the
    send has to succeed first), fixed anyway since escaping costs nothing.
    `test-unsubscribe.js` 9/9 on the combined tree, including an assertion
    that suppression still happens for a hostile-looking address.

    **Queue additions from this audit, folded in rather than left only in
    the audit doc:**
    - **Upgrade the standing `/api/profile/autofill` SSRF item (opened
      09-16, restated in item 21's trailer).** It was scoped as "thin"
      because no response body was known to return to the caller. This
      audit reproduced that it is not thin: `lib/agents.js:104` fetches
      with no address check and `redirect: 'follow'`, the fetched bytes
      go into the model prompt, and the drafted fields (which can quote
      "pricing" verbatim from the fetched page) return to the caller as
      JSON. Reachable by a brand-new, no-card account (the two free
      autofills at `server.js:2457`), four outbound requests per call.
      Verified against a loopback target with `callAI` stubbed — no AI
      spend, no production probing. A correct fix needs resolved-IP
      pinning and a re-check on every redirect hop (`redirect: 'manual'`
      plus a hand-rolled loop), not a null check — it's a design, same
      conclusion as 09-16, now with a sharper severity (High, not thin)
      and a concrete reachability path (unpaid account) to size the fix
      against. Covers `lib/email.js:44` and `smtp.verify` too.
    - **Decide how call-back consent is recorded (new).** Today's exhibit
      is authored by whoever submits the form — nothing checks the
      submitter owns the number they typed, and `consentValid()` only
      checks the string is non-empty. Either reconstruct the wording
      server-side from values the server already holds (cheap, changes
      what's stored for existing records) or sign the hidden field
      (verifiable round-trip). Alijah's call, not a drive-by — raised in
      today's report.
    - **SMS-confirm a form number before the first AI call (new).** Same
      root cause as above. Costs a message and some conversion; the
      alternative is strict-liability exposure ($500-1,500/call under
      TCPA-type rules) on a number a stranger typed in to harass someone
      else. First call today always goes through regardless.
    - **Length-cap the business profile `name` field.**
      **Status (2026-11-09): shipped**, branch
      `keeper/2026-11-09-cap-profile-name`, cut fresh off current `main`
      (`df1af64`). `/api/profile/save`'s `name` field is now trimmed and
      sliced to 200 chars on both the create and update paths; every other
      profile field is untouched (`offer`/`icp`/etc. are not interpolated
      into TTS/consent the same way and are out of scope here). New suite
      `test-profilename.js` (6/6) — an ordinary name round-trips untouched,
      a 50,000-char name is capped and the capped value is a true prefix of
      the input, surrounding whitespace is trimmed, the create path (no
      `id`) is capped too, an unrelated long field (`offer`) is left alone.
      Confirmed the test actually catches the gap: stashed the fix, 3/6
      failed against unpatched `main`, restored it, 6/6 pass. `node --check`
      clean on `server.js`; all six pre-existing suites on current `main`
      still pass, 103/103, unaffected. A direct fast-forward merge off
      `main` — conflict-free by construction. Also re-verified merges clean
      together with the full standing top-priority bundle (items 34-39: the
      three 2026-11-04 audit branches, 2026-10-28's two, 2026-10-21's and
      2026-10-14's, plus 2026-11-08's Stripe-webhook fix) via a real 9-way
      `git merge --no-commit --no-ff` in an isolated worktree — all
      auto-merge clean, `node --check` clean, combined suite **172/172**
      across all twelve test files.
    - Restated, not new: Stripe webhook timestamp tolerance (09-16, **shipped
      2026-11-08, see item 39 below**), `x-forwarded-for` hop-count measurement
      (10-14, now load-bearing for this shift's Critical, not just advisory),
      and the `onclick` → `data-*` refactor (09-16/10-28, confirmed in
      Chromium this run).

39. **Stripe webhook timestamp tolerance — shipped.** `lib/stripe.js`'s
    `verifyWebhook()` checked only the HMAC over `t.<body>`, never whether
    `t` itself was recent — so any captured valid `Stripe-Signature` header
    (server logs, a compromised proxy hop, browser devtools history on a
    shared machine) stayed replayable against `/webhook/stripe` forever.
    Dawnpipe's own outbound verifier (`lib/hooks.js`'s `verify()`) already
    had the fix shape (a 300s tolerance on `t`, Stripe's own library
    default); copied it in rather than inventing a new pattern.
    **Status (2026-11-08): shipped**, branch
    `keeper/2026-11-08-stripe-webhook-timestamp-tolerance`, cut fresh off
    current `main` (`df1af64`). New standalone suite `test-stripewebhook.js`
    (7/7): a fresh signed event verifies, one 10 minutes old or 10 minutes in
    the future is rejected, one just inside the window still verifies, a bad
    signature is rejected regardless of timestamp freshness, a missing
    timestamp is rejected, and a caller-supplied shorter tolerance is
    honoured. Confirmed the test actually catches the gap: stashed the fix,
    4/7 failed against unpatched `main`, restored it, 7/7 pass. `node --check`
    clean on `lib/stripe.js`; all six pre-existing suites still pass, 103/103,
    unaffected (none of them exercise the Stripe webhook route). A direct
    fast-forward merge off `main` — conflict-free by construction — and
    confirmed it touches no file any of the other ~20 open backlog branches
    touch (none of them touch `lib/stripe.js`), so it's also conflict-free
    against the standing bundle. Smallest standing security-hygiene gap in
    the backlog; recommend folding into the next merge batch alongside
    whichever of items 34-38 Alijah picks up first.

41. **New `keeper-audit` finding — `audit/2026-11-11-skip-noop-callback-writes` — verified, folded into the standing merge bundle.**
    Appeared on the remote after the 11-11 report was written (not one of the
    branches that report checked). `lib/db.js`'s `updateCallback()` always
    wrote the whole `callbacks.json` file back, even when the patch changed
    nothing. `runCallbackQueue()` (`server.js:377`, a `setInterval` every 60s)
    re-attempts every parked row and writes back the same status/note when the
    hold reason is standing (no paid plan, no phone line yet, no profile) —
    so a single parked row costs a full-file rewrite of the never-pruned
    consent-record store up to once a minute, forever, to change nothing.
    Fix adds a same-value check over just the patched keys before writing;
    returns the existing row unchanged on a no-op patch, same as before.
    **Status (2026-11-12): verified, ready to merge.** Confirmed the claim by
    reading `runCallbackQueue()` and all six `updateCallback()` call sites in
    `server.js` directly (lines 336-368), not by trusting the branch's own
    writeup — the three "standing reason" call sites (`queued` with a plan/
    line/profile note) do write back the same status+note every retry until
    the underlying reason changes. Merged it alone against current `main`
    (`df1af64`) in an isolated worktree (`git merge --no-commit --no-ff`):
    clean. Merged it together with the full standing bundle (items 34-39,
    ten branches) the same way: also clean, no conflicts (it only touches
    `lib/db.js`, which none of the other ten touch). `node --check` clean on
    `server.js` and all `lib/*.js` on both trees. Combined suite on the
    11-branch merge: **192/192** across all thirteen test files (its own
    `test-callbackwrites.js`, 20/20, included). Folded into the standing merge
    command below — now 11 branches, not 10.

42. **Sibling-file sweep of all 27 `lib/*.js` files — complete (2026-11-11).**
    Items 3/17-20/38's trailers, plus 11-10 and 11-11's shifts, worked
    through every `lib/*.js` file never named in this queue or in any of
    the four independent `keeper-audit` runs, looking for siblings of the
    raw-filesystem-write, unbounded-growth, and SSRF/injection shapes this
    backlog kept finding. 11-10 covered `suppression.js`, `numbers.js`,
    `callback.js`, `mailer.js`, `notify.js`; today (11-11) covered the
    remaining nine: `apollo.js`, `dnsauth.js`, `emailapi.js`, `env.js`,
    `leadmemory.js`, `sending.js`, `spamcheck.js`, `spend.js`, `stats.js`.
    All clean (see today's report / 11-10's report for detail per file).
    This closes the sweep — there is no `lib/*.js` file left unaudited.
    Re-open only if a new file is added, or if a future `keeper-audit` run
    or live incident surfaces a pattern not covered by this pass.

43. **`COST.md`'s Front Desk numbers were stale since the day the doc was
    written — fixed.** Friday's re-read (the standing weekly task) found that
    `lib/plans.js`'s Front Desk tier has been **$499/mo for 500 voice
    minutes** since `0c9f03b` (2026-08-17, *the same day* `COST.md`'s header
    claims a rewrite) — but every dependent number in the doc was still
    computed off the superseded **$399/1,000 min** plan: the kept-commission
    figure, the break-even $/min, the whole "Front Desk profit at N min"
    architecture table, margin-lever item 3 (which recommended raising to
    $449 — already cleared, three months ago, by the real price), the
    annual-defend figure in "Do NOT do these", and open question 4. Three
    months unnoticed by roughly 80 daily Keeper shifts and four independent
    `keeper-audit` security runs — neither routine's lens was "does the cost
    doc match the plan code," which is exactly why this is a standing Friday
    task rather than an incidental catch.
    **Status (2026-11-13): shipped**, branch
    `keeper/2026-11-13-frontdesk-price-sync`, cut fresh off current `main`
    (`df1af64`). Recomputed every dependent figure using the doc's own stated
    $/min rates and the exact method the existing table demonstrably used
    (verified by reproducing the old $71/$141/$174/$214 column from
    $279.30-kept-revenue before changing anything): new column is
    $245/$280/$297/$316 off $349.30 kept-revenue at 500 min. Struck through
    the now-moot "$399→$449" lever with a note rather than deleting it, so
    the history of the recommendation (and that it was overtaken, not
    ignored) stays legible. Left two things untouched, deliberately: the
    AI-row Haiku/Sonnet label and item 5's prompt-caching strikethrough are
    already fixed on `keeper/2026-08-28-cost-md-sync` and
    `keeper/2026-11-09-costmd-ai-model-label` — editing them again here would
    just be a second, divergent fix for the same line. Did not touch bullet
    1's "+$128/customer" / "$153 to $28" gap figures — couldn't reproduce
    their derivation from any combination of the doc's own numbers (not a
    clean function of $/min × minutes the way the profit table is), so
    flagging as possibly also stale rather than guessing a replacement.
    **Status (2026-11-16): still unreproduced, one candidate source ruled
    out.** Checked `lib/plans.js`'s own margin-shape comment (on the
    `frontdesk`/`receptionist` tiers) as a possible origin, since it uses
    the same "gap between a light customer and a heavy one" language — it
    isn't: that comment computes the spread *within* the current
    architecture across plan sizes (~$103/mo at 1,000 included minutes,
    ~$24/mo at 500), not bullet 1's architecture-A-vs-D comparison "at full
    use." Neither the pre-11-13 table's delta ($214−$71=$143) nor the
    11-13-corrected table's delta ($316−$245=$71) produces $128 either.
    No further lead to chase from inside the repo; leaving the figures as
    flagged rather than guessing.
    `node --check` clean on `server.js` + all 27 `lib/*.js` (doc-only change,
    no code touched). Verified merge-safety three ways in an isolated
    worktree: alone against current `main` (clean); individually against
    each of the two other branches that touch `COST.md` (both clean —
    `keeper/2026-08-28-cost-md-sync` and `keeper/2026-11-09-costmd-ai-model-label`,
    confirmed with a real `git merge --no-commit --no-ff` each); and together
    with the full standing 11-branch bundle (also clean — the only conflict
    found is pre-existing and unrelated to this branch: those same two
    `COST.md` branches conflict **with each other** on the AI-row line
    regardless of anything here, confirmed by merging them together alone).
    Full suite on the 12-branch combined tree: **192/192** across all
    thirteen test files, unchanged from the 11-branch count (doc-only, no
    new tests). Recommend Alijah merge this one directly — it's a pure
    documentation correction with no code or test surface — independently of
    whichever order he takes the other 11 in.

44. **New find (2026-11-14): `placeCallback()` could still double-dial a
    customer across a process restart, even after item 32's re-entrancy
    lock.** Item 32 (10-12) stops the SAME process from re-reading a
    still-`'queued'` row on the next timer tick. It does nothing for a
    DIFFERENT process: `callbackQueueRunning` is an in-memory flag, wiped on
    any restart/deploy exactly like the in-memory `calls` map that motivated
    items 3/8. The record itself still sits at `status: 'queued'` for the
    *entire* `await voice.placeCall(...)` — the one place `calledToday()`
    would notice a completed call (`calledAt`) is only written *after* that
    await resolves. So: crash the process between Twilio actually placing
    the call and that write landing, and the restarted process's queue sweep
    reads the same still-`'queued'` row and places a second real call to the
    same number. Same failure shape as items 3/8/32 (persisted state doesn't
    reflect in-flight work across a restart), different window (one specific
    await, not a whole tick or a whole call).
    **Status (2026-11-14): fixed, branch
    `keeper/2026-11-14-callback-stuck-calling-sweep`.** Cut fresh off current
    `main` (`df1af64`, unchanged since 10-19). `placeCallback()` now writes
    `status: 'calling', callingAt: <now>` *before* the `await` — the queue
    sweep only ever re-reads `status === 'queued'`, so a restart mid-await
    leaves the row unreachable by the retry path instead of reachable.
    Deliberately does **not** auto-requeue a stuck `'calling'` row, because
    after a restart we genuinely don't know whether Twilio placed that call
    — guessing wrong either loses a legitimate callback or double-dials
    again. Instead a new 10-minute sweep (`sweepStuckCallbacks()`, mirroring
    `sweepStuckCalls()`'s pattern) flags anything still `'calling'` after 10
    minutes (normal completion is seconds) as `'failed'` with a note to check
    Twilio logs by hand. `node --check server.js` clean; all six pre-existing
    suites pass, 103/103 (none exercise this path directly, so this is
    sanity-only, not regression coverage of the new behavior — a real test
    would need to fake a crash mid-`placeCall`, not attempted this shift).
    **Not yet re-verified against the standing 11/12-branch merge bundle** —
    this branch was cut and checked alone, not merged in a worktree against
    the others, for time. It touches the same two functions
    (`placeCallback`/`runCallbackQueue`) as the still-unmerged, now-37-days-old
    `keeper/2026-10-12-callback-queue-reentrancy-lock` (item 32) — that branch
    predates the `/partners` page and several other since-merged changes, so
    it is likely stale/conflicting on its own by now, independent of
    anything here. The two fixes are complementary (one tick-vs-tick, one
    process-vs-process) and worth landing together, but **do not merge both
    blindly** — check item 32's branch for conflicts (and staleness) against
    current `main` before combining it with this one.
    **Status (2026-11-15): verified, not stale — see item 32's trailer for the
    full check.** This branch and item 32 merge clean individually, clean
    together, and clean together with the full 12-branch standing bundle (14
    branches total); `node --check` clean; full suite 192/192, unchanged from
    the 12-branch count (neither branch adds a test file). The "likely
    stale/conflicting" worry raised yesterday does not hold up — both are safe
    to land in the same batch as items 34-39/41/43.
    **Status (2026-11-17): the standing bundle has been re-verified in a
    throwaway worktree every day since 11-01 and never once actually pushed
    as a mergeable branch — that gap, not any remaining risk, was the real
    blocker.** Built it for real this shift: fresh worktree off current
    `main` (`df1af64`, unchanged 29 days), fifteen real `git merge --no-ff`
    commits chained one after another — items 34 (both branches), 35 (both
    branches), 36, 37, 38 (all four branches), 39, 41, 32, 44, and 43, in
    that order. Zero conflicts on any of the fifteen. `node --check` clean
    on `server.js` and all 27 `lib/*.js`. Full suite on the merged tree:
    **197/197 across all fourteen test files** (103 pre-existing + 94 new
    across the eight branches that add their own suite). Pushed as
    `keeper/2026-11-17-consolidated-merge-bundle` — a single branch Alijah
    can merge once instead of fifteen. See today's report for the exact
    command. Not closing items 32/34-39/41/43/44 individually until this
    branch (or an equivalent) actually lands on `main`.

45. **URGENT — merge `audit/2026-11-18-validate-callback-leftat`.** New
    independent audit run, same parallel process as item 13. `POST
    /api/callbacks/call` lets the owner supply `leftAt` (when the caller
    left their number), which is written straight into `consentAt` with no
    coercion, no cap, no sanity check — the only field in that call that
    skips the `String(...).slice(...)` treatment every neighbour gets.
    `consentAt` is the TCPA evidence timestamp and the value
    `lib/callback.js`'s 90-day age gate measures against, so three things
    followed: a value `Date.parse` can't read ("last Tuesday") makes
    `ageDays` `NaN`, and `!(NaN <= 90)` is true, so `callbackAllowed` refuses
    a brand-new record as "more than 90 days old"; a timestamp in the
    future makes `ageDays` negative, so the 90-day limit never expires and
    the record stays dialable forever; and with no `slice()`, the raw value
    lands whole in `callbacks.json` — the one file `db.js` documents as
    append-only/never-pruned, rewritten in full on every insert (one request
    measured at 600KB). Fix: `Date.parse` it, clamp to now (nobody left
    their number tomorrow), fall back to now when it isn't a date at all.
    The app's own UI never sends `leftAt`, so this changes nothing for it.
    **Status (2026-11-18): verified, ready to merge.** Confirmed the bug is
    live on current `main` (`df1af64`) by reading `server.js`'s
    `/api/callbacks/call` handler directly — `consentAt: f.leftAt ||
    db.nowISO()` takes the field raw, exactly as described. Ran the
    branch's `test-callbackconsent.js` (14 assertions, real HTTP POSTs)
    against bare `main` first: 8 of 14 fail, matching the commit message's
    claim exactly (NaN-poisoned record, future timestamp never expiring,
    600KB stored, both cross-checked by assertion text). Same test against
    the fix branch: 14/14 pass. Full suite on the fix branch alone: all
    seven pre-existing files plus the new one, 117/117. `node --check`
    clean on `server.js`. Checked merge-safety two ways in isolated
    worktrees with a real `git merge --no-commit --no-ff`: alone against
    current `main` (clean, `server.js` + new test file only) and together
    with the full `keeper/2026-11-17-consolidated-merge-bundle` (also
    clean — `Auto-merging server.js`, no conflict markers). Full suite on
    the combined 16-branch tree: **211/211 across fifteen test files**.
    Does not touch `data/`, `.env*`, Stripe plans, `render.yaml`, or
    `partners/`; adds no npm dependency. Small and single-purpose enough to
    merge on its own — recommending Alijah take it directly rather than
    waiting on the bundle, though it's confirmed compatible with either
    order.

46. **URGENT — merge `audit/2026-11-25-suppress-phone-namespace` and
    `audit/2026-11-25-v1-limit-clamp`.** Same parallel independent audit
    process, security lens. Two fixes, both pushed with committed
    regression tests:
    - **`suppress-phone-namespace` (High, the serious one).** Phone numbers
      share the email suppression list under a synthetic address
      (`<digits>@phone.invalid`, `lib/suppression.js` `phoneKey`), so "stop
      calling" and "stop emailing" are one opt-out. `isSuppressed` also
      honours a `wholeDomain` row on the address's domain. `phone.invalid`
      isn't a real domain — it's shared by every phone number on every
      account — so one `wholeDomain` row on it blocks every phone number on
      the account: `/voice/incoming` rejects every call, `/sms/incoming`
      drops every text, the call-back dialler refuses every number. **The
      $399/mo voice product goes dark from one API row, with no error
      anywhere.** Reachable via `/api/suppression/add` (forwards
      `wholeDomain` straight from the request body); the shipped UI never
      sends it, so this is an API-level footgun, not a one-click mistake,
      but the blast radius is the whole product. Fix closes both ends:
      `suppress()` refuses to write a `wholeDomain` row on that synthetic
      domain, and `isSuppressed()` ignores any such row that already
      exists, so an already-broken account self-heals the moment this
      deploys. Also fixes `norm()` crashing (500, leaking the internal
      error string) on a non-string address from a JSON body.
    - **`v1-limit-clamp` (Medium).** `/v1/calls` and `/v1/bookings` clamp
      `?limit=` with `Math.min(Number(...) || 100, 500)` then
      `.slice(-lim)` — correct for positive values, but `.slice(-(-5))` is
      `.slice(5)`, not "last 5 rows", so a negative limit removes the
      500-row cap entirely (measured: `?limit=-1` returned 1,199 of 1,200
      seeded rows). Doesn't leak across tenants (it's the key holder's own
      data) but removes the one documented bound on response size — at 600
      req/hour that's a cheap way to make this single-process flat-JSON
      server spend all its time in `JSON.stringify`. Fixed by flooring the
      clamp at 1 and flooring the input itself before it reaches `slice()`.
    Also recorded in the same audit run but **not fixed, needs an
    architecture decision from Alijah, not more Keeper work**: `/login` is
    an unauthenticated CPU amplifier (`scryptSync` blocks the single event
    loop ~30ms/POST; the rate limiter is defeated by spoofing
    `X-Forwarded-For`). Measured: 60 concurrent `/login`s, 0 rate limited,
    live Twilio webhook latency went 1ms -> 55-77ms during the flood — on a
    voice product, a stalled loop misses `<Gather>` windows on live calls.
    The three obvious one-line fixes each make something else worse (see
    `ops/audit/2026-11-25.md` §2d); the audit's own recommended first step
    is a one-line production log of the raw `X-Forwarded-For` header,
    which only Alijah can take (needs a Render deploy + reading live
    traffic). Flagged in today's report; not actioned by Keeper.
    **Status (2026-11-26): independently re-verified by Keeper, not just
    taken on the audit's word.** Ran both branches' committed regression
    tests against bare `main` myself: `repro-suppress-namespace.js` 14/25
    fail on `main`, 0/25 fail on the fix branch; `repro-v1-limit.js` 6/22
    fail on `main`, 0/22 fail on the fix branch. Merge-tested all four
    pending branches together in a scratch worktree, in sequence onto
    fresh `main` (`df1af64`): `keeper/2026-11-17-consolidated-merge-bundle`
    -> `audit/2026-11-18-validate-callback-leftat` ->
    `audit/2026-11-25-suppress-phone-namespace` ->
    `audit/2026-11-25-v1-limit-clamp`. All four merge clean, zero conflicts
    (one `Auto-merging server.js` per step, no markers). Full suite on the
    combined tree: **258/258** (211 across the fifteen pre-existing/bundle
    test files + the two new repro suites, 25 and 22). `node --check` clean
    on `server.js` and all `lib/*.js`. The standing merge ask (item 45) now
    covers these two branches as well — see today's report for the exact
    commands. Not closing this item until it lands on `main`.
    **Status (2026-11-28): still unmerged, re-verified clean again.** `main`
    unchanged at `df1af64`, 40 days now. Re-ran the full four-branch chain
    in a fresh scratch worktree (`keeper/2026-11-17-consolidated-merge-bundle`
    -> `audit/2026-11-18-validate-callback-leftat` ->
    `audit/2026-11-25-suppress-phone-namespace` ->
    `audit/2026-11-25-v1-limit-clamp`): zero conflicts, `node --check`
    clean on `server.js` and all 27 `lib/*.js`, full suite **258/258**
    (211 in the fifteen standard `test-*.js` files + 25 in
    `ops/audit/2026-11-25-repro-suppress-namespace.js` + 22 in
    `ops/audit/2026-11-25-repro-v1-limit.js`, both of which live under
    `ops/audit/`, not the repo root). No new commits on `main` to audit.
    Not repeating the merge command block here again today — unchanged
    from 2026-11-26/27, see those reports or run `git log` on the four
    branch tips.
    **Status (2026-11-29): still unmerged, re-verified clean again.** `main`
    unchanged at `df1af64`, 41 days now since 2026-10-19. Fetched with
    `--prune`: still 29 `keeper/*` + 23 `audit/*` branches, zero new since
    11-28. `keeper-audit` unchanged since 11-25 (still `bab010d`). Re-ran
    the full four-branch chain in a fresh scratch worktree
    (`keeper/2026-11-17-consolidated-merge-bundle` ->
    `audit/2026-11-18-validate-callback-leftat` ->
    `audit/2026-11-25-suppress-phone-namespace` ->
    `audit/2026-11-25-v1-limit-clamp`): zero conflicts, `node --check`
    clean on `server.js` and all 27 `lib/*.js`, and all 17 test files
    (fifteen standard `test-*.js` + the two audit repro scripts under
    `ops/audit/`) pass with exit code 0. Nothing has rotted while this
    sits unmerged. No code shipped today — every workable item is already
    shipped, closed, or blocked purely on this merge landing.
    **Status (2026-11-30): still unmerged, re-verified clean again.** `main`
    unchanged at `df1af64`, 42 days now since 2026-10-19. Fetched with
    `--prune`: still 29 `keeper/*` + 23 `audit/*` branches, zero new since
    11-28. `keeper-audit` unchanged since 11-25 (still `bab010d`). Re-ran
    the full four-branch chain in a fresh scratch worktree
    (`keeper/2026-11-17-consolidated-merge-bundle` ->
    `audit/2026-11-18-validate-callback-leftat` ->
    `audit/2026-11-25-suppress-phone-namespace` ->
    `audit/2026-11-25-v1-limit-clamp`): zero conflicts, `node --check`
    clean on `server.js` and all 27 `lib/*.js`, and all 17 test files
    (fifteen standard `test-*.js` + the two audit repro scripts under
    `ops/audit/`) pass with exit code 0. Nothing has rotted while this
    sits unmerged, now 13 days on the base bundle. No code shipped today
    — every workable item is already shipped, closed, or blocked purely
    on this merge landing.
    **Status (2026-12-01): still unmerged, re-verified clean again.** `main`
    unchanged at `df1af64`, 43 days now since 2026-10-19. Fetched with
    `--prune`: still 29 `keeper/*` + 23 `audit/*` branches, zero new since
    11-28. `keeper-audit` unchanged since 11-25 (still `bab010d`). Re-ran
    the full four-branch chain in a fresh scratch worktree
    (`keeper/2026-11-17-consolidated-merge-bundle` ->
    `audit/2026-11-18-validate-callback-leftat` ->
    `audit/2026-11-25-suppress-phone-namespace` ->
    `audit/2026-11-25-v1-limit-clamp`): zero conflicts, `node --check`
    clean on `server.js` and all 27 `lib/*.js`, and all 17 test files
    (fifteen standard `test-*.js` + the two audit repro scripts under
    `ops/audit/`) pass with exit code 0. Nothing has rotted sitting
    unmerged, now 14 days on the base bundle. No code shipped today —
    every workable item is already shipped, closed, or blocked purely on
    this merge landing.
    **Status (2026-12-02): still unmerged, spot-checked instead of a full
    re-run.** `main` unchanged at `df1af64`, 44 days now since 2026-10-19.
    Fetched with `--prune`: still 29 `keeper/*` + 23 `audit/*` branches,
    zero new since 11-28. `keeper-audit` unchanged since 11-25 (still
    `bab010d`). Did not re-run the full four-branch worktree verification
    an eighth consecutive day (11-26 through 12-01 all gave the identical
    258/258 result against this same unchanged `main`); instead ran
    `git merge-tree origin/main origin/keeper/2026-11-17-consolidated-merge-bundle`
    as a spot check — still zero conflicts. Nothing has rotted sitting
    unmerged, now 15 days on the base bundle. No code shipped today —
    every workable item is already shipped, closed, or blocked purely on
    this merge landing.
    **Status (2026-12-03): standing chain extended to five branches.** A new
    independent-audit branch landed overnight,
    `audit/2026-12-02-consume-stale-snapshot` (see item 14 — it's a
    rediscovery and re-fix of item 14's bug, cut from current `main` instead
    of the stale, pre-Receptionist-tier 09-02 branch). Verified independently:
    ran `ops/audit/2026-12-02-repro-consume.js` against bare `main` myself
    (3 of 5 checks fail, matching the branch's own claim) and against the fix
    (5/5 pass). Merge-tested all five branches together in a fresh scratch
    worktree, in sequence onto current `main` (`df1af64`):
    `keeper/2026-11-17-consolidated-merge-bundle` ->
    `audit/2026-11-18-validate-callback-leftat` ->
    `audit/2026-11-25-suppress-phone-namespace` ->
    `audit/2026-11-25-v1-limit-clamp` ->
    `audit/2026-12-02-consume-stale-snapshot`. Zero conflicts at every step.
    `node --check` clean on `server.js` and all 27 `lib/*.js`. Full suite:
    **263/263** (211 across the fifteen standard `test-*.js` files + 25 in
    `ops/audit/2026-11-25-repro-suppress-namespace.js` + 22 in
    `ops/audit/2026-11-25-repro-v1-limit.js` + 5 in
    `ops/audit/2026-12-02-repro-consume.js`). The standing merge ask now
    covers five branches — see today's report for the exact commands. `main`
    unchanged at `df1af64`, 45 days now since 2026-10-19.
    **Status (2026-12-04): still unmerged, spot-checked again.** `main`
    unchanged at `df1af64`, 46 days now since 2026-10-19. Fetched with
    `--prune`: 29 `keeper/*` + 24 `audit/*` branches — the `audit/*` count's
    rise from 23 to 24 since 11-28 is `audit/2026-12-02-consume-stale-snapshot`
    landing, already folded into the five-branch chain on 12-03, not a new
    untriaged branch. Ran `git merge-tree origin/main
    origin/keeper/2026-11-17-consolidated-merge-bundle` as a spot check
    (same shortcut as 12-02, given seven straight identical full-rebuild
    results before that): clean, no conflicts. Nothing has rotted sitting
    unmerged. Health check remains unverifiable through this session's
    egress proxy (same `connect_rejected`/403 on `dawnpipe.com:443` since
    08-25, unchanged cause) — not re-notifying. Friday: re-read `COST.md`
    per the weekly cadence, no changes since the 08-17 rewrite; the
    VOICE_STT/diagnostics reminder is due again today (last sent 11-27) —
    see today's report.

47. **New findings from the 2026-12-02 audit (`ops/audit/2026-12-02.md` on
    `keeper-audit`), not yet actioned:**
    - **`placeCallback`'s once-a-day gate is check-then-await-then-mark**
      (`server.js:343` check, `:368` mark) — a second dial attempt for the
      same number landing inside the Twilio round-trip (200ms-15s) sees no
      `calledAt` yet and dials again. Low frequency, high consequence (two
      AI voice calls ring the same person). Fix is a small in-process
      reservation `Set`, but needs Alijah's call first: does the owner's own
      manual "Call back" button get the same guard, or does gate-3's existing
      owner bypass extend to it too? Ten-line branch once he answers.
    - **`calls.json`/`sms_threads.json` caps are global, not per-account**
      (`lib/db.js:210`,`:387`) — same bug class item 12 already fixed for
      `activity.json`, not yet applied here. Not broken at today's customer
      count; breaks silently between 25-50 customers (repeat-caller greeting
      and stats page both go quietly wrong first). Needs a retention-model
      decision (age-based 90-day is the cheap option) before being a Keeper
      code task — see the audit doc for the three options costed out.
    - **One safe one-liner inside that: `saveThread` should move an updated
      thread to the end of the array** instead of updating in place, so an
      active conversation is evicted last, not first. `getThread` is the only
      reader and is order-independent — safe to just do.
      **Status (2026-12-04): shipped.** `saveThread` (`lib/db.js:382`) now
      `splice`s the existing row out and `push`es the touched/created row to
      the end on every save, so array order tracks recency and the
      `.slice(-2000)` cap evicts the longest-idle thread instead of whichever
      was created first. Confirmed only two call sites (`server.js:1173`,
      `:1182`), neither positional; `getThread` unaffected (lookup by
      account+phone). `node --check lib/db.js` clean; all six existing
      `test-*.js` suites still pass, 103/103, none of which exercise
      `smsThreads` eviction order; added a standalone repro against an
      isolated `DATA_DIR` (seed three threads, touch the oldest, assert it
      moves to the end and `getThread` still finds everything) — confirmed
      passing, not committed as a permanent test (one-liner, not worth a
      new test file). Branch `keeper/2026-12-04-savethread-lru-order`,
      pushed, not yet merged. This was the only queue item sized for one
      shift and not already blocked purely on the standing merge (see item
      46) — the other open items (global-cap retention decision, callback
      reservation guard) each need a decision from Alijah first.
    - The audit's top-ranked recommendation is unchanged from every prior
      run: close or merge the 17 (now effectively 16, with item 14
      superseded) open `audit/*`/`keeper/*` branches — see item 46.
