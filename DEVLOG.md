## 2026-10-08 · Pace-bar colour follows the absolute pace delta, not the projection

**What:** Zone colour is now picked by `paceDelta` = round(usage% − time%), the same number as the
"+N%" under the bar, instead of `projectedPeak`. Zone `upTo` values are now delta points: defaults
are under pace < 0, sweet spot < +5, over pace < +12, critical above (the first zone is open-ended
below, floor −100). Saved zones are stored with `version: 2`. Unversioned (projected-%) zones are
migrated on load via `(upTo − 100) / 2`, which keeps labels and colours. If the migrated list is
invalid, it falls back to the defaults.

**Why:** A ratio blows up early in a window: 2% used at 1% elapsed projects to 200% and shows as
critical, even though only 1 point of budget has gone early. The absolute gap stays calm until real
budget is burned early, and it still flags heavy early use (25% at 5% → +20, critical). At the window
midpoint the new defaults match the old 110%/125% tiers. Considered alternatives: a damped projection
`(pct+10)/(t+10)` (smaller change, but the colour wouldn't match the delta shown) and a hybrid
ratio+delta gate (too hard to explain in Settings). "Projected at reset" stays as tooltip text, and
the backend `predicted` value no longer affects colour.

**Verification:** `vitest run` — 64/64, `vite build` clean. Not yet checked in the running app
(Dashboard colours, Settings zone editor with negative bounds, migration of an existing saved config).

## 2026-10-07 · Early-window projection floors elapsed time instead of freezing at current usage

**What:** `projectedPeak` (ui/src/lib/dashboard.ts) no longer returns the current usage when less
than 5% of the window has elapsed. It now divides by `max(timePct, 5)`, so early in a window the
projection is damped but still extrapolates.

**Why:** A weekly ChatGPT bar showed 18% used, "5%" elapsed (really ~4.9%, rounded) and "Projected
at reset 18%" — the gate silently replaced the projection with the current value, so a run at ~3.6×
pace looked fine and the bar stayed in the "under pace" zone. The gate also caused a jump from 18%
to ~370% the moment elapsed crossed 5%. Alternative was hiding the projection ("—") until 5%;
rejected because the zone colour still needs a number and heavy early usage is exactly what the
user wants flagged. The floor keeps startup noise bounded (projection ≤ 20× current) with no
discontinuity at the threshold.

**Verification:** `vitest run` — 60/60, including new cases for 18% @ 4.9% → 360% and continuity at
the threshold. Not yet checked in the running app.

## 2026-09-14 · Account reordering runs on pointer events, not HTML5 drag-and-drop

**What:** The drag handle in Settings → Accounts no longer uses the HTML5 drag API. `draggable`,
`dragstart`, `dragover`, `dragend` and `drop` are gone from the row; the handle now owns the whole
gesture through `pointerdown`/`pointermove`/`pointerup` plus `setPointerCapture`, and the list
element is bound so the move handler can measure row midpoints with `getBoundingClientRect`. The
order is persisted on pointer-up, and only when the index actually changed. The keyboard path
(arrow keys on the focused handle) is untouched.

**Why:** Dragging appeared to work but dropping did nothing — the reorder never committed. Inside
the webview the native drag handler intercepts the gesture, so `drop`/`dragend` never reach the page
and the row snaps back. The alternative fix was `dragDropEnabled: false` on the window, a one-line
config change; rejected because it makes correct behaviour depend on a webview-level flag that is
documented as a Windows workaround, and it leaves the reorder built on an API that behaves
differently per platform. Pointer events are one code path everywhere and need no window config.
The app uses no native file-drop, so nothing else was affected either way.

**Verification:** UI builds clean and `cargo tauri build --bundles dmg` produced
`Claudar_0.4.6_aarch64.dmg`. The gesture itself has *not* been runtime-verified in the built app —
that stays on the STATUS backlog.

## 2026-08-31 · ChatGPT becomes a real account, not a read-out

**What:** ChatGPT accounts now travel the same path as Claude ones. `/wham/usage`'s windows are
sorted by duration and mapped onto Claudar's two slots (shortest → 5-hour, longest → weekly), then
run through the *existing* `process_limit` state machine: thresholds, reset detection, upcoming-reset
and capacity warnings, pace prediction, and a `HistoryRecord` per poll — so the History screen works
for ChatGPT with no changes. `UsagePayload` gained `five_hour_window_seconds` /
`seven_day_window_seconds`; the Dashboard, the web dashboard and `/api/agent` now take window length
and labels from those instead of hardcoding Claude's pair. Notification titles name the provider
("ChatGPT Usage Alert"), and `claudar usage` renders ChatGPT accounts instead of erroring on them.

**Why:** The account this was built against started reporting a 5-hour *and* a 7-day window —
structurally identical to Claude's pair — which removes the reason the bar was display-only. The
alternative was the `Gauge`/`UsageProvider` generalisation in `docs/04-multi-provider.md` (~3–4 days,
touching 440 references and the 1908-line `History.svelte`). That is still the right end state for
providers whose limits *aren't* two rolling windows, but paying it now to model two windows as two
windows would be pre-paying for a shape we don't have yet. Two smaller calls inside that:

*Absent windows stay absent.* An account can report only a weekly window (that shape is in the
research doc). Rather than filling the 5-hour slot with 0%, the payload reports the window length as
`None` and every surface — bars, tray row, agent JSON — omits the window instead of drawing a
measurement that was never taken.

*Window length comes from the API.* Periods for pace and labels are derived from
`limit_window_seconds`, so a plan with different windows is labelled and paced for what it is rather
than being forced into "5-hour"/"7-day".

Also fixed in passing: the GUI wrote each history record **twice** when `history.enabled` was on —
once in `check_usage`, once in `poll_instance`. History writing now sits in one place per caller
(GUI always, CLI when enabled), and both build the record through one helper.

**Next:** Runtime-verify against the live account — confirm the 5-hour bar tracks ChatGPT's own
"99% left" reading, that a threshold notification fires with the ChatGPT title, and that
`history/{instance}.jsonl` starts filling. Thresholds are still shared between providers
(`[thresholds]` is global); per-account thresholds are the next thing to want.

## 2026-08-31 · In-app updater, and a changelog to feed it

**What:** Added `tauri-plugin-updater` against GitHub Releases. `release.yml` gained a `notes` job
that extracts the tagged version's section from a new `CHANGELOG.md` (via
`scripts/changelog-extract.sh`) and passes it to `tauri-action` as both the GitHub release body and
`includeUpdaterJson`'s notes, so the release page and the in-app "What's new" panel are the same
text by construction. Two Rust commands (`updater::check_update` / `install_update`) back a new
section in Settings → About that checks on open, renders the notes, and offers "Update and
restart". `CHANGELOG.md` is backfilled for 0.3.0 through 0.4.6.

**Why:** There was no update path at all — users had to notice a release, re-download the DMG, and
redo the Gatekeeper dance every time. Three decisions inside that:

*Release date, not "N releases behind."* The obvious "you're 3 versions old" counter would have
been wrong on this repo's own history: 0.4.3 and 0.4.5 were version bumps that were never tagged,
so any count derived from version numbers lies. `pub_date` is free in the update response and can't
be.

*Rust commands over the plugin's JS API.* Everything else in this app talks to the backend through
`invoke`; matching that avoids an npm dependency and keeps the frontend's permission surface
unchanged (no `updater:default` capability needed). `install_update` re-checks instead of caching
the `Update` from `check_update` — one extra request next to a multi-MB download, in exchange for
no cross-command state that can go stale while someone reads the notes.

*`createUpdaterArtifacts` in `tauri.conf.ci.json`, not the main config.* Turning it on globally
breaks `cargo tauri build` for anyone without `TAURI_SIGNING_PRIVATE_KEY` set. The CI config
override already existed for the `beforeBuildCommand` problem, so only CI — which has the secret —
emits updater artifacts.

The updater's minisign key is unrelated to Apple notarization, so this ships without a Developer
account. It should also *improve* the unsigned story: quarantine is applied by the browser at
download time, so an in-app update shouldn't re-trigger Gatekeeper — users pay that once, at first
install. Unverified; see Next.

**Next:** Signing is fully set up as of 2026-09-01 — keypair generated, public half in
`plugins.updater.pubkey`, private half and its password both repo secrets. The real test: build two versions and confirm an ad-hoc-signed
`.app` actually updates in place on macOS, and that `latest.json` from the universal build carries
a target key the client matches (`darwin-universal` vs `darwin-aarch64`).

## 2026-08-30 · The ChatGPT bar shipped with a Claude-only login path (0.4.6)

**What:** Runtime-testing the 0.4.5 build found three linked bugs in the ChatGPT account flow, all
in the UI layer — the backend was correct throughout. `InstanceInfo` didn't carry `provider`, so
`Accounts.svelte` mounted the hardcoded Claude `Wizard` for *every* account: a ChatGPT account's
"Login" button read "Log in to Claude.ai" and invoked `start_auth`, opening claude.ai. The wizard
has no cancel and renders as a `fixed; inset:0; z-index:60` overlay above the nav, so landing there
by mistake trapped the whole app until force-quit. And nothing listened for `auth-error` in
Accounts, so a failed ChatGPT login looked like nothing had happened at all.

Fixes: `provider` added to `InstanceInfo`; a new `$lib/provider.ts` maps provider → login command
(`start_chatgpt_auth` vs `start_auth`), label, and a `normalizeProvider` back-compat default; the
wizard takes an optional `onCancel`; Accounts surfaces ChatGPT auth progress and errors. The
Dashboard's "No session configured — open Settings to sign in" became a **Log in now** button, and
auth-shaped errors get one too.

**Why:** The bug is one missing field, but the shape of it is the lesson: `Wizard.svelte` was
written when Claude was the only provider, so "log in" and "log in to Claude" were the same thing.
The ChatGPT pass added a provider to the *config* and the *poll path* but not to the *identity the
UI reads*, leaving one hardcoded assumption behind — and it sat exactly where a new ChatGPT user
would hit it first. Routing now goes through one keyed helper rather than a branch at each call
site, so a third provider can't reintroduce the same class of bug in a component that forgot to ask.

Two smaller calls. Login moved onto the Dashboard rather than deep-linking to Settings: the fix is
a single command invoke, so sending people elsewhere to find a button we could put in front of them
was the actual defect in that copy. And the error-banner button is gated on a regex over the message
(`auth|session|cookie|token|expired|401|403|decrypt`) rather than shown for every error, so it
appears only where a fresh login is the real remedy — this also covers the `decryption failed:
aead::Error` seen on both live accounts, where re-login rewrites the session file.

**Verification:** `cargo check` clean, 164 Rust tests, 28 frontend tests (7 new in
`provider.test.ts`, covering that the two providers never resolve to the same auth command).
Released as 0.4.6. **Not runtime-verified** — the DMG was cut and tagged without a manual pass
through the ChatGPT login in the built app; that is the first thing to do on the next session.

**Next:** Add a ChatGPT account through the shipped 0.4.6 build and confirm the browser lands on
chatgpt.com. Then diagnose the `decryption failed: aead::Error` on the two existing accounts —
unrelated to this branch, and it means neither account is currently polling.

## 2026-08-27 · ChatGPT weekly bar: HTTP/1.1 beats Cloudflare, so no OAuth needed

**What:** Added a ChatGPT (`openai-web`) provider that renders one weekly usage bar on the
Dashboard. New `openai_fetcher.rs` (parses `/wham/usage`) and `openai_session.rs` (stores the
session cookie, mints bearers). `InstanceConfig` gained a `provider` field; `chrome_auth.rs`'s
CDP cookie-capture loop was extracted so both providers share it; `Accounts.svelte` gained a
service picker. History, notifications and the `Gauge` refactor are all deliberately untouched.

**Why:** Scope was "just a little weekly limit bar", which makes `docs/04-multi-provider.md`'s
3–4 day `Gauge`/`UsageProvider` generalisation unnecessary — that estimate is dominated by
history, thresholds and the notification state machine, none of which a display-only bar needs.

Four probe rounds settled the auth design, and overturned the doc:

- A **web login** mints a bearer that `/wham/usage` accepts — no Codex install, no PKCE. The
  doc's §6 never considered this route. Scopes were a non-issue: the web token carries
  `aud: ["https://api.openai.com/v1"]` and *no* scopes, and is accepted anyway.
- **Bearer alone is the minimal header set.** `chatgpt-account-id` only populates `account_id` in
  the response; none of the `oai-client-*` headers the doc warned about are needed.
- **`/api/auth/session` is Cloudflare-walled over HTTP/2 but open over HTTP/1.1.** This was nearly
  a wrong turn: the 403 + HTML + `cf-ray` looked like a hard bot wall, and four header
  permutations all failed — because every one of them was sent over h2. `curl --http1.1`
  returned 200. Hence `.http1_only()` in `openai_session.rs`, which is load-bearing rather than
  stylistic, guarded by an `#[ignore]`d live test.
- Cookie lifetimes: session cookie **~90 days**, minted bearer **~10 days**. So: log in roughly
  quarterly, refresh silently in between, cached in the encrypted session file.

Two data-shape decisions. The weekly window is selected **by duration, not field name**, because
the same account can report 7 days as either `primary_window` or `secondary_window` (the doc's
capture had one shape, this account has the other). And ChatGPT's shorter window is carried in the
payload even though nothing renders it, because `poll_instance` persists every payload to history
— a placeholder `0` would write a value that was never true.

**Verification:** 164 Rust tests + 21 frontend tests pass; workspace builds warning-free. The full
chain (login → cookie → bearer → usage) was verified live against a real account via throwaway
probes. **Not yet verified in the running app:** no end-to-end run of the Tauri build adding a
ChatGPT account through the UI.

**Next:** Runtime-verify in the app. Then decide whether the bar should notify — currently it does
not, which also means an expired ChatGPT cookie surfaces only as a Dashboard error.

## 2026-08-18 · Multi-provider research: generalise the model, don't rewrite the app

**What:** Researched what it takes to monitor a paid OpenAI account alongside Claude and turn
Claudar into a multi-provider dashboard. Written up in `docs/04-multi-provider.md`; nothing
implemented yet. Key findings: `GET chatgpt.com/backend-api/wham/usage` returns
`primary_window.used_percent` + `reset_at` — structurally identical to Claude's
`five_hour.utilization` + `resets_at`, so the limits are *not* differently organised. But
`additional_rate_limits` (a list) and `rate_limits_by_limit_id` (a map, found in the Codex v0.143.0
binary) prove the *number* of limits is dynamic even within one provider.

**Why:** Two decisions.

*Change the model, not the app.* A ground-up multi-provider rebuild was considered and rejected: the
expensive parts of Claudar (crypto/keychain, the Cloudflare-evading fetch chain, the tray
main-thread fix, the anti-spam notification state machine, service install) are already
provider-agnostic, and the part that must change — `UsagePayload`, `LimitType`, `HistoryRecord`,
thresholds config, the three route components — is a mechanical type change across 440 references in
17 files. Rewriting would trade a week of typing for a month of rediscovering solved bugs. The new
core is a `Gauge { key, label, kind, value, max, unit, resets_at }` list behind a `UsageProvider`
trait; a fixed-field design is wrong even for a single provider given `rate_limits_by_limit_id`.

*Poll the server, never count locally.* Codex does cache rate limits in its session rollout logs,
but the newest local snapshot read 50% while the live endpoint read 77% — 11 days stale because
Codex hadn't run since. That gap is the justification for Claudar's whole approach over local
token-counters, and it also killed the idea of backfilling history from session logs: OpenAI exposes
`GetAccountTokenUsageResponse { summary, daily_usage_buckets }` server-side, which is accurate
across machines.

Codex auth has three options, recorded with a recommendation: read `~/.codex/auth.json` (import-once
wizard convenience only — coupling to another tool's credential store), **Claudar runs its own PKCE
OAuth flow** (recommended; the binary yields the scopes, and `offline_access` mints the refresh
token), or talk to the local Codex app-server (backlog; needs Codex installed and running). The
browser header set is deliberately *not* the target — it carries an `oai-client-version` build SHA
that rotates every deploy and an attestation header we can't reproduce; the CLI header set is stable.

Sequencing puts a no-behaviour-change split of `History.svelte` (1908 lines, bespoke SVG chart
hardcoded to two series on a shared 0–100% axis) *before* the model change, so the refactor lands
against a component that already takes a list rather than debugging both at once in the worst file
in the repo. Mixed units are the real UI constraint: % and $ can't share a y-axis and don't share
urgency semantics.

**Verification:** Research only, no code changed. Findings marked verified vs inferred in the doc.
Verified by inspection: the 440-reference grep, `strings` on `codex` v0.143.0, the structure of
`~/.codex/auth.json`, the stale rollout snapshots, and absence of usage data in Codex's four SQLite
DBs. **Unverified:** the minimal working header set for `/wham/usage` (no live call made), and
whether `limit_id: "codex"` is the same pool as ChatGPT chat — until that's settled the gauge must
be labelled "Codex", not "ChatGPT".

**Next:** One live call to `/wham/usage` to pin the minimal header set, then decide whether to start
the `History.svelte` split — but after 0.4.5 ships, not alongside it.

## 2026-08-18 · Drag-and-drop account ordering, edited on the Accounts page

**What:** Accounts can now be reordered by dragging rows on the Accounts page. New Tauri command
`commands::reorder_instances(order: Vec<String>)` rewrites `config.instances` in the given order
after validating that `order` is an exact permutation of the configured names. The Accounts list
grew a drag handle, live reorder on `dragover`, and a persist on `dragend`; arrow up/down on the
focused handle does the same thing from the keyboard.

**Why:** Config order was already the single source of ordering for the Dashboard, tray menu and web
view (all three iterate `effective_instances()`), so no new "order" field or per-view sort was
needed — persisting a reordered `instances` vec is the whole feature.

Reordering lives on Accounts rather than on the Dashboard itself: the Dashboard is the narrow tray
popup where each account is a tall card with a click-to-copy countdown inside it, so dragging there
would fight the existing interactions and mostly happen off-screen. Accounts is already the
manage-accounts surface and re-mounts the Dashboard on navigation back, so the new order shows up
immediately. (Merged alongside the nav pass below, which turns Accounts from a sidebar route into a
Settings tab — the reorder UI moves with it and is otherwise unaffected.)

The permutation check is deliberately strict (reject, don't merge): the alternative — accepting a
partial list and appending the rest — would let a stale UI silently drop an account from the config
after an add/remove elsewhere. On error the UI reloads from the backend rather than keeping its
optimistic order, which is a narrow exception to the app-wide optimistic-UI-without-rollback pattern
because a wrong order here would persist and look correct.

**Verification:** `cargo check` on `src-tauri`, `cargo test` (36 passed), `npm run build` in `ui/`
all clean. **Not runtime-verified** — the actual drag gesture, the drop persisting across an app
restart, and the tray menu picking up the new order still want a manual pass in the running app.
`npx svelte-check` is unusable in this repo (it can't find the Svelte plugin in `vite.config`) —
pre-existing, not introduced here.

**Next:** Manually verify the drag in the running app and confirm the tray menu order follows.

## 2026-08-13 · Nav down to three items; capacity nudges rejoin Notifications; text scaling

**What:** Maintenance pass. First, integration: the three outstanding worktree branches
(`worktree-fix-tray-main-thread`, `worktree-phase-8-wrapup`, `hermes/claudar-decisions-20260812`)
were merged into `main`, which also carried ~1k uncommitted lines of the super-dark/nav work. The
merges were done on an integration branch and `main` fast-forwarded only once `cargo test
--workspace` (36 + 106), `npm test`, and `vite build` were green, so `main` never sat in a
conflicted state.

Then three UI changes:

1. **Nav is Dashboard / History / Settings.** Accounts and About became Settings tabs. Both take an
   `embedded` prop that drops their own `.page` padding/max-width and demotes their `<h1>`, so each
   screen still has exactly one `<h1>`. Dashboard gained a real nav item — it was previously
   reachable only by clicking the logo, with no active state. Adding an account from inside Settings
   lifts the wizard into a `position: fixed` overlay; nested in a tab panel it would otherwise
   render as a `100vh` block *inside* the panel.
2. **The "Unused Capacity" tab folded into Notifications** as an "Unused-Capacity Nudges" card,
   sitting directly under the Pre-Reset Reminders it overlaps with.
3. **Text size preference** (small/default/large/larger) added to the visuals store, plus
   `role="progressbar"` on the Dashboard bars and a real ARIA tablist for the Settings tabs.

**Why:** The capacity setting was confusing because it *is* nearly a duplicate. Both alerts fire
X minutes before a reset; the capacity one just adds "…and at least N% is still unused". Both
messages already report remaining capacity and both say it's a good moment for large tasks. The
only substantive differences: the capacity nudge also reports the *other* limit's state, and it
ignores the `notify_resets` toggle. They're separate code paths with separate state flags, so with
both configured you get **two** notifications for one reset. Chose to make that visible — colocate
them, state the difference in the copy, and warn when both are set for the same limit — rather than
dedupe them in `monitor.rs`. Suppressing one silently would change notification behaviour people
may already rely on, and it's the user's call which alert they'd rather keep.

Text scaling moves the **root font size**, not just type. 128 of the 130 font sizes in the UI are
already `rem`, so padding and control heights scale with the text and layouts don't crop — which a
font-size-only override would have broken. Reduced motion also got a CSS-level
`prefers-reduced-motion` block; it was JS-only, so a system preference wasn't honoured until
`initVisuals()` ran.

**Verification:** `npm test` (21 passed, up from 15), `vite build` clean, `cargo test --workspace`
green. The Settings screens were screenshotted in headless Chrome against the vite dev server
through a **temporary** `dev-mock.ts` IPC shim (deleted before committing — `main.ts` is unchanged),
which is the only way to render config-dependent screens outside the bundled app: confirmed the
7-tab bar, Accounts/About embedding, the overlap warning firing, and the whole UI scaling at
"larger". Contrast was computed rather than eyeballed — every text/background pair passes WCAG AA
in all three themes (weakest is light-theme hint text at 4.75:1). **Not runtime-verified in the
bundled app:** the progressbar semantics against a real screen reader, and the wizard overlay when
adding an account from within Settings.

**Next:** Still open — no `prefers-contrast: more` support (high contrast is manual only), the
History SVG axis labels are hardcoded `8–9px` so they ignore the text-size setting, and History's
own tablists have `role="tab"` but no roving tabindex.

## 2026-08-13 · Fix tray crash: all tray access now goes through the main thread

**What:** `monitor_loop::{set_tray_icon, refresh_tray_menu}` touched the tray directly from the poll task, i.e. from a `tokio-runtime-worker`. Both now wrap their whole body in `app_handle.run_on_main_thread(...)`. Diagnosed from `claudar-app-2026-08-13-011938.ips` (v0.4.4, up 6 days, SIGTRAP on thread 9): `set_tray_icon` → `drop_in_place<tauri::tray::TrayIcon>` → `Rc::drop_slow` → `tray_icon::TrayIcon::remove` → `-[NSStatusBar _removeStatusItem:]` → AppKit's `assertBarrierOnQueue` trapping because it wasn't on the main run loop.

**Why:** `tray_icon::TrayIcon` holds an `Rc<RefCell<platform_impl::TrayIcon>>`, and Tauri `unsafe impl Send/Sync` for it on an explicit promise — *"We make sure it always runs on the main thread"* (`tauri-2.11.2/src/tray/mod.rs:414`). We were breaking that promise. `tray_by_id` hands back an owned clone (`Arc::unwrap_or_clone`), so each call did a **non-atomic** refcount increment on the worker and a matching decrement when the clone dropped at end of scope, racing the main thread doing the same. So the crash was a symptom, not the disease: a lost update eventually drove the count to zero while the main thread still held a live reference, which is why it tore the status item down mid-flight — and why it took six days of polling to surface. That also makes it a latent use-after-free, not just an off-thread AppKit call.

Rejected: guarding only the drop (e.g. `std::mem::forget`, or holding the handle in a `OnceCell`) — that would have silenced this backtrace while leaving the refcount race and the UAF intact. Dispatching the whole body is what actually restores Tauri's invariant. Menu building moved inside the closure too: `muda`'s `Menu` is `Rc`-backed and main-thread-affine on the same terms, so `build_tray_menu` had the identical latent bug.

`commands::set_tray_visible` was checked and left alone — it's a sync `#[tauri::command]`, so it already runs on the main thread (only `async` commands get spawned onto the async runtime). Calling the now-dispatching `refresh_tray_menu` from there is still fine: `run_on_main_thread` queues on the event loop rather than blocking, so there's no self-deadlock.

**Verification:** `cargo check`, `cargo build`, and `cargo test` (36 passed) clean. **Not runtime-verified** — a data race that took six days to trip can't be shown absent by a short run, and reproducing it means racing the refcount on purpose. What still wants a manual check on the running app: the icon colour still changes on each poll and the dropdown still repopulates, i.e. that dispatching didn't silently drop the updates.

**Next:** Ship as 0.4.5 and confirm tray icon/menu still update live. Consider auditing for any other main-thread-affine Tauri handle used from the poll task.

## 2026-08-12 · Un-deprecate the CLI `setup` command; document the CLI+GUI double-notify

**What:** Applied the three claudar edits from the 2026-08-11 decisions sitting
(`~/Repos/personal/management/DECISIONS.md`).
1. `src/cli.rs:17` — dropped `[DEPRECATED]`; the subcommand now reads "Minimal setup instructions
   for headless/SSH use (no GUI required)".
2. `src/setup.rs` — banner reframed from a deprecation warning to a minimal/headless path. Deleted
   the stale "the interactive setup wizard will be available in the GUI app (coming soon)" line —
   the wizard shipped in Phase 5 (`ui/src/routes/Wizard.svelte`, in-app webview auth) — and now
   points at it as an *available* alternative. Manual session-file instructions kept verbatim.
3. `README.md` — new note under "Install as Background Service": running the launchd/systemd service
   and the GUI app together gives you two independent monitors on one account, so every notification
   fires twice and their notification state is separate. Spells out the two either/or setups.

**Why:** The GUI cannot serve headless or SSH users, so the CLI path is being *kept* — and a
deprecation banner discourages the exact use case being kept. The README note executes
`docs/03-decisions.md:61` ("Document that running both simultaneously would double-notify"), which
was decided when the monitor loop moved in-process and never landed.

**Deliberately not done:** the GUI still can't warn about the double-notify — `is_service_running()`
(`src/service.rs:32`) exists but isn't exposed as a Tauri command. Documentation only, per the
decision; the README says outright that nothing warns you.

**Also noticed, not touched (both pre-existing, out of this scope):** README's "## Setup" section
still describes `claudar setup` as an interactive wizard that opens Chrome and extracts cookies —
it does none of that, it only prints instructions. That section should be rewritten when the tracked
follow-up (turn `setup` into a real prompt-and-paste flow) lands, since it changes again then.
Separately, both the README and the `setup` output hardcode `~/.config/claudar/...`, which is wrong
on macOS (`~/Library/Application Support/claudar/`) and Windows.

**Verification:** `cargo build` clean; `cargo test --workspace` green (36 CLI + 106 core, 0 failed).
Ran `claudar setup` and `claudar --help` to confirm the new copy renders.

**Next:** the tracked follow-up — make `setup` a real prompt-and-paste flow (ask for `org_id` /
`session_key` / cookie string, validate with a live API call, write the session file). A fully
automatic headless flow is impossible; obtaining the cookie needs a browser.

## 2026-08-07 · Super dark goes actually black; sidebar collapse moves to the bottom

**What:** Three changes, all UI.

1. **`:root.super-dark` rebuilt as a neutral true-black palette** (`ui/src/app.css`). It used to be a hue-240 near-black (`--background: 240 10% 3.9%`, cards at 6.5%) — every surface carried a tint, which read as "not black" rather than as a distinct dark mode. Now the structural tokens are saturation-0: background `0 0% 0%`, card `0 0% 5%`, popover `0 0% 7%`, borders `0 0% 14%`. Nothing can push the ground warm or cool.
2. **Super dark's accents now sit *below* dark mode's.** They were previously *brighter* than `.dark` (success 58% vs 55% L, warning 62% vs 58%, danger 66% vs 62%, info 70% vs 68%), so picking the darkest theme made the coloured parts of the Dashboard louder, not quieter. Each semantic/chart token dropped ~10–15 points of lightness and 20–40 of saturation (success `142 40% 44%`, warning `38 55% 48%`, danger `0 50% 48%`, info `213 45% 55%`). The History heatmap cells were hardcoded to a `theme.isDark` blue ramp, so they ignored super dark entirely — replaced with a `HEAT_RAMPS` table keyed on `theme.resolved`, giving super dark its own dimmer ramp (the legend bar already used the `--heat-*` tokens).
3. **Nav chrome is tokenised and the collapse button moved to the bottom** (`ui/src/App.svelte`). The sidebar/topbar/drawer were hardcoded to `hsl(222.2 84% 4.9%)` regardless of theme, so in super dark a navy block sat next to a black content area — that contrast is probably where "not black black" came from. New `--sidebar-bg/-fg/-muted/-border` tokens: light and dark inherit the existing navy unchanged, super dark takes pure black plus a visible hairline border (which now does the separating the colour difference used to). The collapse toggle moved from directly under the logo — where it sat above the nav items, as if it were one — to a full-bleed footer row under About, on a hairline, styled as chrome rather than navigation.

**Why:** Chose to keep light/dark byte-identical rather than tokenise everything to one palette — the dark nav in light mode is a deliberate design, and this was a super-dark complaint, not a redesign request. The label is fixed at "Collapse" now instead of flipping to "Expand" when collapsed; in the collapsed rail only the `‹`/`›` chevron shows, and the flipped text was never visible anyway.

**Verification:** `npm test` (15 passed), `vite build` clean, `cargo tauri build` → DMG. Screenshotted dark + super dark + collapsed in Chrome against the vite dev server (Tauri `invoke` fails there, so the shell renders but the Dashboard stays on its loading state) — layout and chrome confirmed, but the Dashboard/History colours with real data are only visible in the built app.

## 2026-07-28 · Phase 8 wrap-up: accept optimistic-UI tradeoff, close out the build plan

**What:** Closing pass over the Phase 8 (threshold list editing) agent-loop run. Three loose ends from the review, plus doc hygiene:
1. **Accepted the optimistic-UI-without-rollback pattern app-wide.** `addThreshold`/`removeThreshold` mutate local state then fire `persist(...)` without awaiting, so an IPC failure toasts an error but leaves the chips showing unsaved state until reload. No code change.
2. **`step="1"` added to both "Add threshold" inputs** (`ui/src/routes/Settings.svelte`). They were `type="number"` with `min`/`max` but no step, so `85.7` was silently truncated to `85` by `parseInt`.
3. **Wrote `docs/tasks/phase-8-threshold-editing.md` retroactively** — `docs/todo.md` linked to it but it never existed, unlike Phases 1–7.
4. **Pruned `docs/human-todo.md`**, which still had every box unchecked including pre-Phase-2 setup from June. Rewrote as still-open / done / decisions-made.

**Why:** On (1), the frontend's own guards (max 5, min 1, dedup, 0–100, ascending sort) already satisfy everything `ThresholdsConfig::validate_list` checks, so a `set_config` rejection is close to unreachable — and the same fire-and-forget pattern is used by every other toggle in the file (`toggleTrayIcon`, `toggleStartMinimized`, …). Rejected two alternatives: awaiting + rolling back everywhere (a real consistency win, but it touches every mutation in Settings for a failure mode that's near-impossible), and fixing thresholds alone (leaves the file internally inconsistent for no real gain). Revisit if a persist failure is ever actually observed.

Also confirmed two older review items are already resolved in the current tree and need no action: the unused `reqwest` `blocking` feature (Phase 1) is gone from `Cargo.toml`, and `has_session` (Phase 4) is now read in `Dashboard.svelte:63`. Phase 6's threshold complaint is what Phase 8 fixed.

**Verification:** `vite build` clean — the one `Wizard.svelte` `state_referenced_locally` warning is pre-existing and unrelated. The `step` attribute is not runtime-verified (browser-native validation, no webview here).

**Next:** All 8 phases done. Remaining work is distribution + verification, not features: document the CLI+GUI double-notify caveat in the README (decided in `03-decisions.md:61`, never actually written), runtime-verify notifications/login/start-minimized/web dashboard on macOS and Windows, and code-sign/notarize if distributing.


## 2026-07-19 · Optional read-only web dashboard for remote/agent access

**What:** Added an opt-in HTTP server (`src-tauri/src/web_server.rs`, new `config.web` section: `enabled`, `bind`, `port`, `agent_api_enabled`) so usage can be checked from outside the desktop app — e.g. a phone over Tailscale, or another agent polling programmatically. Off by default; binds to `127.0.0.1` by default and never defaults to `0.0.0.0` — exposing it beyond loopback (e.g. to a Tailscale IP) is a deliberate config change, not an accident. Routes: `/` (static HTML dashboard), `/healthz`, `/api/usage` (raw per-instance payloads), `/api/history` (returns `[]` rather than erroring when `history.enabled` is off), and `/api/agent` — a separate opt-in, minimal machine-readable endpoint (usage %, pace vs. time-elapsed, reset countdown, predicted peak) meant for other tools/agents to poll for throttling decisions, gated independently of the human dashboard since it's for unattended access. Settings gained a new "Web" tab to toggle/configure all four fields; `set_config` now restarts the server after every save so bind/port/enabled changes take effect without an app restart.

**Why:** The GUI is the only way to see usage today, but the user wants to check it from a phone or let an agent poll it without opening the app. A tiny axum server reusing the already-in-memory `TrayUsage` state was the simplest way to do that without duplicating the polling loop.

**Verification:** `cargo check --workspace` and `cargo test --workspace` (98 passed) clean; `vite build` clean. Server itself not runtime-verified (no bundled-app environment here) — binding, restart-on-config-change, and the `/api/agent` gating should get a manual check before relying on it.

## 2026-07-18 · Optional pace-delta label + pill-styled bars on the Dashboard

**What:** Two changes to the Dashboard usage bars, both opt-in/additive over the existing now/peak marks (didn't replace them — decided against that after initially proposing it):
1. **New setting** `general.show_pace_delta` (default `false`, toggle under Settings → Dashboard). When on, each bar shows `usage% − time-elapsed%` as a signed `+N%`/`−N%` label (hidden when both are 0/null — a fresh window has nothing meaningful to compare).
2. **Bar-fill restyled as a pill**: was a saturated gradient per tone; now pastel `*-bg` background + `*-border` outline, matching the badge/pill token pairing already used elsewhere (e.g. the error banner) — pastel background, strong color reserved for text.

**Positioning (the hard part):** rather than measuring rendered text width in JS, the delta label is anchored via `left: {fillW}%` + a CSS `translate()` that flips direction based on a `fillW` threshold: `<3%` pins it to the track's right edge (nothing to anchor to), `3–12%` sits just outside the fill's trailing edge, `≥12%` sits inside the fill, inset from the edge. Same trick the existing now/peak marks already use (`nowPos`/`peakPos` clamps), just with a binary inside/outside split instead of continuous collision math — single label instead of two, so there's no cross-label collision to solve.

**Verification:** `cargo check -p claudar-core` clean; `vite build` clean (pre-existing unrelated Wizard warning only). Not runtime-driven — Tauri IPC only returns real data in the bundled app.

## 2026-07-16 · Responsive nav, clearer dashboard bars, narrow History

Follow-up to the portrait-layout reshape (below).

**Responsive nav** (`App.svelte`): the hamburger is no longer permanent. Added `winWidth` tracking (resize listener) with a `wide` derived at a **680px** breakpoint (fits the 220px sidebar + a comfortable content column). ≥680px renders the original persistent sidebar; <680px keeps the top bar + slide-out drawer. Factored the logo and nav list into shared `{#snippet}`s so both layouts render identical nav without duplication. Resizing to wide force-closes the drawer.

**Dashboard bar clarity** (`Dashboard.svelte`): the collapsed single-bar (fill + vertical tick) was ambiguous about which element was tokens vs time. Kept the compact encoding but made it legible: (1) a one-time legend under the header — gradient swatch = "tokens used", vertical tick = "time elapsed" — instead of repeating labels on every row; (2) a **CSS-only hover tooltip** per limit (`.limit:hover .limit-tip`) spelling out exact "Tokens used %" / "Time elapsed %" + pace + reset; (3) taller 9px bar and a white-ringed time marker so the tick reads on top of the coloured fill; (4) the % now carries a "used" unit label. No JS state for the tooltip — pure hover, works fine with the snippet-based render.

**History narrow** (`History.svelte`): kept the desktop design intact and added a `@media (max-width: 680px)` block — header stacks, range selector goes full-width, stat/tile grids reflow (5→3 cols, 4→2 cols), week-over-week gutters shrink, and the reset-timeline day label becomes a heading above its rows instead of a fixed 108px column. Horizontal scroll is still allowed here (only the Dashboard is pinned), so the heatmap etc. degrade gracefully.

**Verification:** `vite build` clean; DMG rebuilt. Not runtime-driven here (Tauri IPC only returns real data in the bundled app) — visual confirmation on the user's install.

## 2026-07-16 · Reshape the app into a narrow, always-open portrait layout

**What:** The window was a 1180×880 two-column desktop layout (220px persistent sidebar + content), and the Dashboard only showed one instance at a time behind tabs. For an always-open companion window that's the wrong shape. Reworked into a phone-like portrait app:
1. **Window** (`src-tauri/tauri.conf.json`): 400×820, min 320×480 (was 1180×880 / 960×640). Still resizable.
2. **Shell** (`ui/src/App.svelte`): replaced the always-visible sidebar with a 48px top bar (hamburger + logo + current-route title) and a slide-out drawer (scrim + left panel, animated) holding the nav, About, and theme toggle. Added Dashboard to the nav list. Content area allows horizontal scroll on every page **except** Dashboard (`.no-scroll-x`), per the requirement that the dashboard must always fit the narrow width.
3. **Dashboard** (`ui/src/routes/Dashboard.svelte`): now shows **all** instances at once, stacked — each instance a card with its name and both the 5-Hour and 7-Day limits. Dropped the instance tabs and single-`selected` state; loads usage for every instance on mount and the refresh button refreshes all in parallel. Each limit is a compact block: status dot + label + %, a 5px bar with the usage fill plus a vertical time-elapsed marker (replaces the old two-bar time+usage layout), and a meta line with pace + reset countdown. Used a Svelte `{#snippet}` for the reusable limit block.

**Why:** User keeps it open constantly and wanted a practical narrow shape that uses vertical space — seeing work + personal, 5h + 7d all at once rather than tab-switching. Small bars + stacked instances fit that.

**Verification:** `vite build` clean (pre-existing Wizard `state_referenced_locally` warning unrelated). Could not runtime-drive the Tauri app in this environment (no webview / IPC returns real data only inside the bundled app, no headless browser available) — visual confirmation is on the user's running instance.

## 2026-07-13 · Rebuild History → Resets around a corrected reset-detection heuristic

**What:** Reworked the Resets view in `ui/src/routes/History.svelte`. Root problem: reset detection used raw string inequality on `*_resets_at`, but the API reports each window's reset time as `now + remaining`, so the timestamp jitters by sub-second (sometimes whole-second) amounts on *every* poll. Over 20 days of real data this turned ~68 genuine 5h resets into **3,356 phantom ones** (and ~3 weekly resets into 4,050). The old scatter plot also put `usageAtReset` on the Y axis — which read the *new* window's ~0% usage, not anything meaningful. Fixes:
1. **`jumpedForward()` / `isWindowBoundary()` helpers** — a genuine reset is when `resets_at` jumps forward by > 30 min (real windows are hours apart; jitter is sub-minute). The reset scan also carries the last non-null `resets_at` across idle gaps so windows that reset while usage is 0/null are still caught. Validated on real data: 68/48 5h resets, 3/4 weekly — realistic.
2. Reused the same helper for the overview `windows` grouping (feeds the empirical prediction), the main chart's reset lines (was drawing thousands of dashed lines), and the "current 5h window" filter (was matching one exact jittered string, dropping most of the window).
3. **New `ResetEvent` model** — `{resetAt, detectedAt, windowType, peakPct, hitCap, lagMinutes}`. `peakPct` = peak usage in the window that *ended* (how hard it was hit before reset), replacing the meaningless new-window usage.
4. **Redesigned view**: four summary tiles (5h resets · maxed-out count · avg peak · weekly resets) + a day-grouped timeline where each row shows the clock time it reset, a peak-usage bar, the peak %, and a "maxed" flag; weekly (7d) resets render as distinct highlighted rows. Removed the scatter SVG, its tooltip/hover machinery, and the red anomaly badge.

**Why:** The page was "not clear" because it was showing thousands of fake resets against a meaningless axis. A user cares about *when* windows reset (rhythm), *how much* they'd used before each reset (peak — did they leave capacity or slam the cap), and *how often* they max out. The timeline answers all three directly.

**Rust side (same session):** Applied the identical fix to `summarize_windows` in `crates/claudar-core/src/history.rs` (feeds `predict_windows_remaining` / the CLI). Added `is_window_boundary()` + `parse_reset()` helpers mirroring the JS: a boundary is a forward jump > 30 min, a None↔Some transition, or — when a timestamp can't be parsed — string inequality (keeps the existing `"T1"`/`"T2"` label-based tests valid). Added a `summarize_ignores_subminute_reset_jitter` regression test. `cargo test -p claudar-core` green (98 pass); workspace `cargo check` clean.

**Caveats:** The 30-min threshold is a heuristic; fine for 5h/7d windows but would need revisiting if shorter windows are ever introduced. UI verified via `vite build` (clean) and by simulating the exact detection algorithm against both real history files.

## 2026-07-01 · Fix silent rekey on keychain failure + per-poll prompt storm

**What:** Reworked `crypto::get_or_create_key` (`crates/claudar-core/src/crypto.rs`). Two fixes:
1. **In-process key cache** (`OnceLock`). `SessionData::load` runs on every poll (`monitor.rs:217`), so the key was resolved — and the macOS keychain hit — every polling cycle, popping a permission prompt every few minutes. Now resolved at most once per process; only successful resolutions are cached, so a transient failure is retried next call.
2. **No silent rekey.** The old code treated *any* keychain error as "no key — generate one," so a single denied/locked read minted a fresh random `.master.key` that could no longer decrypt existing sessions (`aead::Error`). Split by build: debug builds (`debug_assertions`) skip the keychain entirely and use a stable on-disk key (unsigned dev binaries get a new code signature every rebuild, so macOS re-prompts forever and "Always Allow" never sticks). Release builds read the keychain and, on a read failure, only reuse an *existing* fallback file — never generate a new key on macOS. Headless-Linux (`NoStorageAccess`, no Secret Service) is the one platform allowed to create a first-run file key.

**Why:** A user hit `aead::Error` decrypting sessions plus a keychain prompt every 5 min. Root cause was the combination: keychain read failing (ACL invalidated by a binary-signature change) *and* code that responds to a read failure by silently swapping the encryption key. Only session cookies are encrypted, so the data itself is disposable (re-login), but silently destroying it and then prompt-storming the user is never acceptable. Built `Claudar_0.4.2_aarch64.dmg` (~6 MB) from the release path so the fix is installable.

**Caveats:** Still unsigned — for an unsigned/ad-hoc binary, keychain "Always Allow" may not durably stick, so release builds can still prompt ~once per launch (down from every poll); a stable Developer ID signature + notarization is the only robust fix and is out of scope here. macOS release now never creates an on-disk fallback key, so `NoStorageAccess`-classification only matters off-macOS. `cargo test -p claudar-core` green (97 pass); debug + release `cargo check` green; `cargo tauri build --config tauri.conf.ci.json` produced the aarch64 DMG end-to-end.

## 2026-06-22 · Release v0.4.1 + off-screen window recentering

**What:** Bumped all four version strings (root `Cargo.toml`, `src-tauri/Cargo.toml`, `crates/claudar-core/Cargo.toml`, `src-tauri/tauri.conf.json`) 0.4.0 → 0.4.1 and rebuilt the macOS bundle (`target/release/bundle/dmg/Claudar_0.4.1_aarch64.dmg`, ~7.1 MB) to package the Settings/UX work below. Also added `ensure_on_screen()` in `main.rs`: the window-state plugin restores the last saved position, which can be off-screen after a monitor is unplugged or the resolution changes (hit live this session — the window restored onto a now-absent second display). `setup_window` now checks how much of the window overlaps any available monitor and re-centers it when less than ~120px in either axis is reachable.

**Why:** The previous build was also 0.4.0, so the About panel / DMG name couldn't distinguish it from the installed app — bumped to 0.4.1 so the running version is identifiable. The recentering fix turns a "where did my window go" failure into a self-correcting one.

**Caveats:** Unsigned (Gatekeeper warns on first launch). Same runtime-verification gap as below: start-minimized-at-login and the dock-Reopen path still need a real login launch on macOS. `cargo tauri build` succeeded end-to-end including the Finder-driven DMG layout step.

## 2026-06-22 · Start-minimized-at-login, accessible toggles, interval guardrails

**What:** Four related Settings improvements.
1. **Start minimized at login.** New `general.start_minimized` config bool (`crates/claudar-core/src/config.rs`, defaults false). The autostart plugin now registers its login-launch command with a `--minimized` flag (`main.rs`); on startup we hide the window early in `setup()` *only* when that flag is present **and** the setting is on, so manual launches always show the window. Switched `.run()` to `.build()` + `run(|h, e| …)` to add a macOS `RunEvent::Reopen` handler that re-shows the window on dock-icon click. New "Start minimized" toggle in the Launch Behavior card, disabled unless "Open at login" is on.
2. **Accessible toggles.** New reusable `ui/src/lib/Switch.svelte` conveys state four redundant ways — "On"/"Off" text, ✓/✕ thumb glyph, colour, and position — so it no longer depends on green-vs-grey or left-vs-right (colourblind- and RTL-safe). Replaced all 8 inline `.switch` buttons in `Settings.svelte` with it and deleted the old switch CSS.
3. **Interval ↔ history coupling.** History is stored as a record *count*, so changing the poll interval silently changed how many days it covers. `savePollInterval` now recomputes `history.max_records` from the user's retention-in-days at the new interval and persists both, with a toast spelling out the preserved span (e.g. "Interval set to 5 min · history retention kept at ~14 days (4,032 records)").
4. **Overuse guardrail.** Added a permanent considerate-polling hint plus an amber `role="alert"` warning when the interval drops below 5 minutes.

**Why:** User asked for start-minimized, clearer toggles (explicitly citing colourblindness / RTL / green-semantics), an interval-change message tied to history retention, and a don't-hammer-Claude warning. Chose a `--minimized` launch flag over a pure config check so "minimized" applies *only* to login launches, matching the wording. Made Switch a component rather than editing 8 call sites in place to centralise the accessible markup.

**Caveats:** `cargo check` (app), `cargo test` (core, 97 pass), and `npm run build` are green, but the start-minimized + Reopen behaviour is not yet runtime-verified (needs an actual login-launch on macOS). Reachability when started minimized relies on the menu-bar icon or the macOS dock/Reopen handler; on Linux/Windows with the tray icon disabled, re-access is via relaunch.

**Next:** Runtime-verify login-launch minimized start and dock Reopen on macOS.

## 2026-06-22 · About panel — version / license / source

**What:** Added an About view exposing build metadata. Backend: new `about_info` command (`src-tauri/src/commands.rs`) returns `{version, git_hash, license, repository}` — version from `env!("CARGO_PKG_VERSION")`, git hash newly embedded by `src-tauri/build.rs` (now mirrors the root `build.rs`: `git rev-parse --short HEAD` → `GIT_HASH` env, with a `../.git/HEAD` rerun trigger), license/repo as static constants. Also added an `open_url` command that shells out to `open`/`xdg-open`/`cmd start` per-OS, gated to `https://` only so the renderer can't drive arbitrary command execution. Both registered in `main.rs`. Frontend: new `ui/src/routes/About.svelte` (brand mark + version/build/license/source rows, source opens the repo via `open_url`); App.svelte gains an `"about"` route and an "About" (ⓘ) button grouped with the theme toggle in a new `.sidebar-footer` at the bottom of the sidebar.

**Why:** User asked for a basic info tab near the dark-mode toggle. Put it as a sidebar-footer button rather than a top nav item to keep it adjacent to the theme toggle as requested, and styled it like the theme toggle (with an active state) so the footer reads as one unit. Embedded the git hash backend-side rather than threading it through the frontend build because the Tauri crate already runs a build script — one env var is simpler than a Vite define. Constrained `open_url` to https to avoid turning a convenience command into a shell-exec primitive.

**Caveats:** `repository` is hardcoded to `https://github.com/kingsyy/claudar` (matches root `Cargo.toml`); if the canonical URL changes, update the constant. `cargo check` (app+core) and `npm run build` are green; not yet runtime-verified in the running app (panel render + link-open).

**Next:** Visually confirm the About panel and that the source link opens in the default browser.

## 2026-06-21 · Cross-platform robustness — browser detection, unified notifier, keychain scope

**What:** Hardening pass on the Tauri app for out-of-the-box Mac/Windows behavior. (1) Rewrote `chrome_auth::find_chrome` (`src-tauri/src/chrome_auth.rs`): replaced the short hardcoded list with `browser_candidates()` (machine-wide **and** per-user install locations — macOS now includes `~/Applications`, Edge, Brave, Chromium, Canary; Windows adds `%LOCALAPPDATA%` + Brave) followed by a `$PATH` fallback (`search_path`/`path_exe_names`) and an accurate error naming all four supported browsers. (2) Unified `TauriNotificationSender` (`src-tauri/src/tauri_notifier.rs`) onto a single path — `tauri-plugin-notification` (→ `notify-rust`) for all OSes, deleting the macOS `osascript` branch; sound names are translated per-OS in new `resolve_sound`. (3) Added a scope comment to `crypto::try_keychain_key` documenting that keychain access is a single named item, never an enumeration. (4) Doc fixes in `.claude/CLAUDE.md`: per-OS data-storage paths (it's `dirs::config_dir()`, not always `~/.config`), the keychain-scope note, and removed the stale `headless_chrome` dependency claim.

**Why:** Chrome is only needed for one-time login (polling uses `reqwest` + stored cookies), so detection failures only ever blocked auth — but the old list missed user-local Chrome installs (a real first-run failure) and inconsistently accepted Edge on Windows but not macOS. A `$PATH` fallback makes "installed but in a non-standard place" recoverable instead of a dead end. Unified the notifier because the user wanted one code path; chose the *plugin* (not raw `notify-rust`) because it sets the correct per-OS app identity (bundle id / AppUserModelID) so notifications attribute to Claudar — which also fixes the old osascript "attributes to Script Editor" problem. Left the standalone CLI's `RealNotificationSender` on `osascript`: it's an unbundled binary with no bundle id, where notify-rust would be swallowed, so osascript is correct there.

**Caveats:** Per-OS sound resolution means the user's configured sound name (`"Glass"`) only literally applies on macOS; Windows/Linux map any enabled sound to the platform default chime (the macOS names have no equivalent). `cargo check` (app+core) and `cargo test -p claudar-core` (97 passing) are green, but the GUI notification + browser-detection paths are **not yet runtime-verified on real macOS/Windows** — needs a manual launch on each. Distribution-level signing/notarization (Gatekeeper/SmartScreen first-launch warnings) was identified but deliberately left out of scope.

**Next:** Runtime-verify notifications + login on macOS and Windows; consider code-signing/notarization config for distribution.

## 2026-06-21 · Dark mode — manual toggle + semantic token system

**What:** Made dark mode actually work and user-switchable. The prior implementation flipped CSS variables via `@media (prefers-color-scheme: dark)`, but most of the UI hardcoded literal `hsl(...)` values (the light-theme colors), so on a dark OS the variables flipped while ~225 literal colors across `History/Settings/Accounts/Wizard` did not — dark text on dark, light-mode charts, unreadable Settings. Replaced the media-query approach with a class-based toggle: new `ui/src/lib/theme.svelte.ts` (Svelte 5 runes module) holds a `system|light|dark` preference, persists to `localStorage`, applies a `.dark` class + `color-scheme` to `<html>`, and live-syncs "system" with the OS; `initTheme()` runs in `main.ts` before mount to avoid flash. Added a cycling theme button (☀/☾/◐) to the sidebar. Expanded `app.css` into a full semantic token set with light **and** `.dark` values: structural (+`--primary-hover`), status (`--success|warning|danger|info` each with `-strong`/`-bg`/`-border`), `--accent-purple`, a chart group (`--chart-grid|axis|reset|5h|7d|pred|bar|bar-track`, heatmap `--heat-*`), always-dark `--tooltip-*`, and a dedicated `--switch-on`. Converted every literal in the five route components to `hsl(var(--token))` by CSS-property context (a value used as text vs surface vs border maps to different tokens). The History heatmap, whose cell color is computed in JS from intensity, now branches on `theme.isDark` (lightness scale inverts for dark); SVG chart classes were already class-based so they retoned via the `--chart-*` tokens.

**Why:** Chose class-based over `prefers-color-scheme` because a manual override is impossible with a pure media query — the toggle needs a DOM signal (`.dark`) the user controls, with "system" as the default that still honors the OS. Built a semantic token layer (`--danger-bg` etc.) rather than swapping raw values per component so status/chart colors have one definition with a deliberate dark variant, instead of 90 ad-hoc shades. Kept `hsl()`-triplet token form so existing `hsl(var(--x))` usages kept working. The sidebar stays always-dark by design (brand mark reads on both), so the prior entry's "in-app mark won't follow a light theme" caveat is moot.

**Caveats:** The toggle's "on" state needed its own `--switch-on` (green) token — reusing `--primary` made the ON track near-white in dark mode, hiding the white thumb; this changes the light-mode switch from black to green (more conventional anyway). Tooltips are intentionally dark in both themes (floating overlays), so their internal accent literals are left hardcoded. Verified by `npm run build` (clean apart from the pre-existing Wizard `state_referenced_locally` warning) and a full grep sweep — no stray literal `hsl(<number>)` remains outside documented exceptions (box-shadows, modal scrims, tooltip internals, the white switch thumb). Not yet verified by running the Tauri app visually.

**Next:** Visually confirm each route in light/dark/system in the running app.

## 2026-06-21 · Brand identity — radar-pulse logo, icon pipeline, in-app mark

**What:** Gave Claudar a real visual identity built around the name (Claude + radar). The mark is a radar "ping": concentric clay-orange rings (`#D97757`) radiating from a solid center dot. Two masters in `assets/logo/`: `claudar-dark.svg` (rings on `#1A1A1A`, opacity-faded outward — primary) and `claudar-light.svg` (cream `#FAF9F5` bg, solid rings — light mode). Added `assets/logo/build-icons.sh` which regenerates the whole asset set from those SVGs using only macOS-native tools (`qlmanage` to rasterize SVG→1024 PNG, `sips` to downscale, `iconutil` to pack): `claudar.icns` (16→1024 multi-res), a `png/` set (16–1024), `ui/public/{favicon.svg,favicon.ico,favicon-32.png,apple-touch-icon.png}`. Wired the favicons + fixed the title ("Claude Notify" → "Claudar") in `ui/index.html`, and replaced the `◉` placeholder in the `App.svelte` sidebar header with an inlined SVG of the dark mark (1.5rem).

**Why:** App had no identity — placeholder glyph, wrong window title, no favicon or app icon. Chose the radar-pulse concept because it encodes both halves of the name and the product's actual job (monitoring/alerting) in one focal element that survives at 16px, per minimalist-app-icon guidance. Hand-authored SVG over an AI image generator: the mark is pure geometry, so SVG is sharper, editable, and needs no vectorizing step — and I can't generate raster images anyway. The favicon SVG is intentionally a *separate, simplified* variant (no faint outer ring, thicker strokes) because the full three-ring mark muddies below ~20px. Built the pipeline on `qlmanage`/`sips`/`iconutil` specifically because the machine had no `rsvg-convert`/ImageMagick, and these ship with macOS so the script is dependency-free and re-runnable.

**Caveats:** `.icns` uses the dark mark only (macOS app icons don't switch with appearance; dark reads fine on both light/dark docks) — swap `master-dark.png`→`master-light.png` in the script's icns section to change that. `favicon.ico` is a single 32×32 (`sips` can't write true multi-res ICO); the SVG favicon covers modern browsers and the `.ico` is the legacy fallback. In-app mark is hardcoded to the dark variant — fine today since the sidebar is always dark, but it won't follow a future light theme. `npm run build` clean (only the pre-existing Wizard.svelte `state_referenced_locally` warning).

**Next:** —

## 2026-06-11 · History prediction card — usage-weighted empirical per-window cost

**What:** Rewrote the `prediction` estimator in `ui/src/routes/History.svelte`. Old logic averaged `seven_day_delta` only over windows that pegged ≥100% (`hit_100`), requiring ≥2 of them — so it almost always fell back to the theoretical rate (100/33.6 ≈ 2.98%) and showed "theoretical estimate" even with lots of history. New logic: `avgCost = Σ(positive 7-day rises) / Σ(window fullness = peak/100)` over every window with real usage, gated on `fullEquiv ≥ 3` full-window-equivalents and a sanity band `0.3 ≤ cost ≤ 15`, else theoretical. `windowsObserved` now reports rounded full-window-equivalents. Since `prediction` is now the only consumer of `windows`, slimmed `WindowRow` to `{peak_five_hour_pct, seven_day_delta}` and dropped the now-dead `hit_100`/`time_to_100_mins`/`window_end`/at-start-at-end fields and the `.reverse()`.

**Why:** User reported a "negative per-window cost." Investigated (code read + ported the exact logic to a node script over the same synthetic data): the value is provably never negative — it's either the +2.98 theoretical or a mean of `max(0, …)`-clamped deltas. The "−" was a misread of the "·  ~" separator+tilde at low screenshot resolution; confirmed by extracting the rendered DOM text ("7-day: 92% · ~3.90% per window"). The real defect the screenshot exposed was the estimator defaulting to theoretical despite 25 windows of data. Chose a usage-weighted aggregate over per-window-then-average because the 7-day limit is a *rolling* window — individual window deltas are noisy and frequently ≤0 as old usage ages off; summing only positive rises and dividing by observed fullness gives the marginal cost of an additional full window (its own aging happens 7 days out, beyond the horizon to the cap), which is exactly what "windows remaining" needs. Verified on synthetic Heavy/Steady/Light: now empirical, 2.12–3.90%/window, windows-remaining 2.0/9.1/24.6.

**Caveats:** Empirical cost depends on poll density and on `seven_day_resets_at`/usage being monotone-ish within a window; the sanity band guards degenerate spikes. No backend change. `npm run build` clean (lone pre-existing Wizard.svelte warning).

**Next:** —

## 2026-06-10 · History tab — replaced 5-hour windows table with a weekly-pace panel

**What:** In `ui/src/routes/History.svelte`, removed the "5-Hour Windows" table (a per-window log: start, peak, hit-limit, time-to-limit, 7d cost) and replaced it with a "Weekly pace" panel that answers the actual question — *push harder or ease off?* New `pace` derived computes, from the latest record: current 7-day %, the "even-pace" position (fraction of the 7-day window elapsed × 100), `paceDiff = current − evenPace`, days to reset, a `safePerDay` allowance (`(100 − current) / daysToReset`), and a measured `burnPerDay` over records inside the current 7-day window. Renders a colored verdict (Room to spare / On pace / Ease off, ±10% dead band), a pace bar (fill = used, tick marker = even-pace line), and supporting stats. Kept the `windows` derived (still feeds the prediction card) and the Daily Pattern chart. Dropped now-unused `fmtMins` and the table CSS.

**Why:** User said the windows list "tells you nothing." It was backward-looking and per-5h-window, but the 5-hour limit resets constantly and is rarely the binding constraint — the 7-day budget is. Reused the daemon's existing, trusted pace model (`pace.rs`: usage% vs. elapsed-time%, ±10 band) rather than inventing new logic, so the GUI verdict matches notification semantics. Chose pace-vs-even-line as the headline (robust, doesn't depend on rolling-window subtleties) and presented measured burn / safe allowance as supporting numbers; a pure burn-rate projection was considered but is noisier because rolling 7-day usage can dip as old usage ages out.

**Caveats:** `safePerDay`/`burnPerDay` assume `seven_day_resets_at` marks a fixed reset; if the weekly limit is a rolling window the "resets" date is approximate. `burnPerDay` only shows when ≥2 records share the current window and >~1h of span. No backend change — uses fields already in `HistoryRecord`. `npm run build` clean (the lone Wizard.svelte warning is pre-existing).

**Next:** —

## 2026-06-10 · Test coverage for monitor/pace logic — found & fixed threshold re-notification bug

**What:** Added 16 unit tests to `claudar-core` (81 → 97). Covered the previously untested `pace::calculate_pace_info` (5 tests: over/under/on-pace, dead-band boundary, past-reset clamping) and `monitor.rs` internals: `compute_predicted_pct` (5 tests, including the `Z`-append fallback for offset-less timestamps) and `process_limit` (6 integration tests via `MockNotificationSender`: threshold dedup, sub-threshold silence, disabled-flag, predicted overage, upcoming-reset, capacity warning). Writing the threshold test surfaced a real bug, now fixed: `process_limit` collected all crossed thresholds, sent one notification for the highest, but only marked the *highest* as notified — so a poll that jumped two bands (e.g. 0%→80% crossing 50 and 75) would re-fire a spurious second notification at the lower band on the very next identical poll. Fix: mark *every* crossed band as notified (still one notification for the highest).

**Why:** The user asked to raise coverage by targeting parts that could actually be broken, writing tests against expected behaviour first. `process_limit` holds the core notification-dedup state machine and had zero direct tests; the "notify once per crossing, never re-fire on an unchanged poll" invariant is exactly the kind of thing a test should pin. The test failed on the second poll, confirming the marking bug rather than a test-scenario artifact (an earlier scenario at 80%/200-min-to-reset accidentally tripped the overage path — projection ~242% — which is why the isolated scenario uses 50 min to reset so projection stays ~96%).

**Caveats:** `process_limit` tests construct `UsageLimit` directly and drive time via reset timestamps relative to `Utc::now()`; assertions use tolerances/categories rather than exact decimals to stay non-flaky. No change to the public API.

**Next:** —

## 2026-06-10 · Encrypt session files at rest (AES-256-GCM + OS keychain)

**What:** Added `crates/claudar-core/src/crypto.rs` and wired it into `SessionData::save`/`load` (`storage.rs`). Session files (`~/.config/claudar/sessions/{instance}.json`) — which hold `session_key`, `cf_clearance`, and the full cookie string — are now AES-256-GCM encrypted on disk as a versioned envelope (`{version, nonce, ciphertext}`) and chmod'd `0600`. Old plaintext session files are detected on load, parsed as before, then immediately re-saved encrypted (transparent migration, no re-login needed). New deps: `keyring` (with `apple-native`, `windows-native`, `sync-secret-service`, `crypto-rust` features), `aes-gcm`, `base64`.

**Why:** A leaked session file = full Claude.ai account impersonation, and it sat as plaintext JSON. Considered three approaches: (1) **OS-keychain-backed AES key (chosen)** — both the macOS LaunchAgent and Linux `systemd --user` service run in the user's session, so Keychain/Secret Service access works silently with no extra prompts during normal operation. (2) **Passphrase-derived vault** — rejected: the unattended polling daemon couldn't decrypt after a reboot without the user re-entering a password, defeating the "background monitor" use case. For the keychain-unavailable fallback (headless Linux with no Secret Service), considered a random key file (chosen) vs. deriving the key from a hardcoded string + stable machine values (rejected — source is public on GitHub, so anything derivable from public env values gives an attacker with file access the key for free; a random key in a separate `0600` file has real entropy). Machine-ID binding on top of the random key was also considered and rejected to keep it simple.

**Caveats:** `cargo test` skips the keychain entirely (`cfg(not(test))`) and always uses the fallback file, so test runs never prompt for Keychain access. On macOS, ad-hoc-signed dev builds change binary signature on every `cargo build`, which can trigger repeated Keychain "Allow access" prompts in development — not an issue for signed release builds. Verified end-to-end manually: migration of a real plaintext session file worked, the key landed in the macOS Keychain (not the fallback file), and the session file came out `-rw-------`.

**Next:** —

## 2026-06-10 · Harden the login flow: detect by sessionKey cookie, route magic links over CDP

**What:** Reworked the external-Chrome auth flow in `src-tauri/src/chrome_auth.rs` + `commands.rs`. (1) **Detection switched from URL polling to cookie polling** — `run_chrome_auth` no longer `Runtime.evaluate`s `window.location.href` on the first page target; it now polls `Network.getAllCookies` every 500ms and finishes when a non-empty `sessionKey` cookie exists for claude.ai/anthropic.com, extracting the full jar from that same response (new `extract_cookies` helper; the old separate `id:999` getAllCookies step is gone). (2) **Magic-link box now drives the controlled Chrome** — `navigate_auth_window` was calling `open::that(url)` (opened the user's *default* browser, wrong profile); it now looks up the instance's debug port from new managed state `AuthPorts(Mutex<HashMap<String,u16>>)` and sends `Page.navigate` over CDP to the same Chrome the login flow watches. `find_free_port`/`get_page_ws_url` made `pub(crate)`; `run_chrome_auth(profile_path, port)` now takes the port from the caller, which registers/deregisters it via an `AuthPortGuard` (Drop). (3) Chrome now launches in **app-mode** (`--app=https://claude.ai/login` + `--window-size=480,720`); dropped the bogus `--new-instance` flag. (4) Wizard passes `instance` to `navigate_auth_window` and the copy now points email users at typing the code directly in-window. (5) Dropped the now-unused `open` dependency.

**Why:** `sessionKey` is the one signal every login path converges on (Google OAuth popup, emailed 6-digit code typed in-window, pasted magic link), so polling for it is flow-agnostic and immune to the popup/redirect races the URL poll had — Google OAuth opens a *separate* page target the old first-target URL poll could miss, hanging detection even on success. Keeping real external Chrome (rejected re-using the Tauri WKWebView) is mandatory: Google blocks OAuth inside embedded webviews and real Chrome clears Cloudflare. Magic-link via CDP `Page.navigate` (rejected leaving `open::that`, and rejected removing the box entirely) makes every user habit land cookies in the right profile while cookie-detection still catches the in-window code path.

**Next:** Manual end-to-end verification of all three login paths in a built app (sandbox can't drive the OAuth/Cloudflare UI); Phase 8 threshold editing still outstanding (unrelated).

## 2026-06-09 · Full rebrand: Claude Notify → Claudar

**What:** Renamed every identifier across the workspace — binary, crate names, bundle ID, launchd label, config dir, Svelte UI strings, and docs. Specifics: (1) `git mv crates/claude-notify-core crates/claudar-core`; crate names: `claude-notify` → `claudar`, `claude-notify-core` → `claudar-core`, `claude-notify-app` → `claudar-app`. (2) All `use claude_notify_core::` → `use claudar_core::` across `src/`, `src-tauri/src/`. (3) Config dir: `.join("claude-notify")` → `.join("claudar")` in `config.rs`. (4) launchd label/plist: `com.claude-notify` → `com.claudar`; log files `/tmp/claudar.{log,error.log}`; systemd unit `claudar.service`. (5) Tauri: `productName` → `"Claudar"`, `identifier` → `"com.avr.claudar"`, window title, capabilities description. (6) All `Claude Notify` display strings in Svelte (`App.svelte`, `Wizard.svelte`, `Settings.svelte`, `Accounts.svelte`) and Rust (`notification_trait.rs`, `monitor_loop.rs` tray header, `commands.rs` test notification). (7) Docs, STATUS.md, CLAUDE.md updated. Repository URL updated to `.../claudar`.

**Decision — macOS treats this as a new app:** Changing `identifier` from `com.avr.claude-notify` to `com.avr.claudar` means macOS allocates new sandbox containers and notification permission slots. The old launchd plist (`com.claude-notify`) must be unloaded manually; notification permission must be re-granted. Data moves via `mv ~/.config/claude-notify ~/.config/claudar`. All accepted trade-offs.

**Not done here:** Renaming the local working dir `~/Repos/personal/claude-notify` and updating the git remote — intentionally deferred to avoid breaking the active session.

## 2026-06-09 · Fix notifications: switch Tauri app from osascript to tauri-plugin-notification

**What:** Replaced `osascript`-based notifications in the GUI app with `tauri-plugin-notification`. Root cause of the symptoms (no sound, no auto-banner, only visible after manually opening Notification Center): `osascript` is a child process — macOS attributes the notification to the `osascript` binary, not to `com.avr.claude-notify`. No user has ever granted notification permission to osascript in this context, so macOS silently drops banners and sound. Changes: (1) Added `tauri-plugin-notification = "2"` to `src-tauri/Cargo.toml`. (2) Registered the plugin in `main.rs`. (3) Added `notification:default` to capabilities. (4) Created `src-tauri/src/tauri_notifier.rs` with `TauriNotificationSender<R>` that calls `app.notification().builder().title(…).body(…).sound("Glass").show()` — under the hood the plugin calls `notify_rust::set_application("com.avr.claude-notify")` so macOS correctly attributes the notification. (5) Threaded a `sender: &dyn NotificationSender` parameter through `poll_instance` and `check_usage` in the core crate (previously hardcoded to `RealNotificationSender` which osascripts on macOS). CLI path (`run_monitor`) still creates its own `RealNotificationSender`. (6) Updated `get_usage` Tauri command to accept `AppHandle` and pass `TauriNotificationSender`. (7) Updated `test_notification` command to use the same path.

**Why choosing `tauri-plugin-notification` over calling `notify_rust::set_application` directly:** The plugin is the official Tauri-maintained path; it sets `set_application` to `com.avr.claude-notify` in production builds, handles the spawned-task requirement, and is already in the Tauri plugin ecosystem. The CLI daemon keeps `osascript` for now because a launchd service has no app bundle identity — that's a separate problem and minor compared to the GUI fix.

**Caveat — dev mode:** `tauri-plugin-notification` sets the app ID to `com.apple.Terminal` in dev builds (`tauri::is_dev() == true`). So `tauri dev` still shows notifications under Terminal. A production build (`cargo tauri build`) uses `com.avr.claude-notify` correctly. Users seeing no improvement should use the production build.

**Caveat — persistent/Alert style:** The config `notifications.persistent = true` option had no effect here: whether a notification stays until dismissed (Alert) vs auto-dismisses (Banner) is a per-app user setting in System Settings → Notifications → Claude Notify. The `Timeout` parameter is accepted but ignored by `TauriNotificationSender` since the plugin has no timeout knob.

## 2026-06-08 · Optional menu-bar icon with at-a-glance usage dropdown

**What:** Added an opt-in menu-bar (system-tray) icon that shows a native dropdown of current usage when clicked — the GUI equivalent of the `usage` CLI command. A tray icon already existed from Phase 7 (always-on, recolored by usage level, left-click toggled the window), so this reworked rather than added one. Changes: (1) new config field `general.show_tray_icon` (`#[serde(default)]`, defaults `false` — opt-in). (2) `monitor_loop`: new `TrayUsage(Mutex<HashMap<String, UsagePayload>>)` managed state caching the latest snapshot per instance; `build_tray_menu()` renders a `Menu` with disabled (display-only) rows — a header, per-instance `5-hour NN.N% · resets in Xh Ym` / `7-day …` lines (reset deltas via a new `format_resets_in` helper), then actionable `Open Dashboard`/`Quit`; `refresh_tray_menu()` rebuilds and swaps it via `tray.set_menu()`. The poll loop now caches each successful payload and calls `refresh_tray_menu` after updating the icon color. (3) `main::setup_tray` builds the initial menu via `build_tray_menu`, sets `show_menu_on_left_click(true)` (left-click now opens the data dropdown instead of toggling the window — that moved to the `Open Dashboard` item), drops the `hide`/window-toggle handlers, and calls `tray.set_visible(config.general.show_tray_icon)` so it stays hidden unless enabled. (4) new `set_tray_visible` command toggles `tray.set_visible` live (and refreshes the menu when showing). (5) Settings General tab gained a "Menu Bar" card whose toggle applies live via `set_tray_visible` then persists the config.

**Why:** Native menu over a custom popover window — the user chose "simple data," and a menu needs no positioning/focus-loss/mini-webview plumbing, reads as a real menu-bar app, and mirrors the `usage` command's content. Runtime `set_visible` (Tauri 2.11 `TrayIcon::set_visible`) rather than building/destroying the tray means the `on_menu_event` handler and icon-color updater keep working regardless of toggle state; the "show"/"quit" ids are kept stable so swapped-in menus route through the one handler registered on the builder. Default off (user's call) makes it truly opt-in, at the cost of the icon disappearing for existing users on upgrade until they enable it.

**Next:** — (Phase 8 threshold editing still outstanding; unrelated.)

## 2026-06-08 · Fix post-login 403 — wrong org selected, not bad cookies

**What:** New/re-logged-in accounts showed `auth required: HTTP 403 Forbidden — session expired or invalid` on the dashboard despite a successful login. The cookies were fine — the symptom was misleading. Login reaches the `auth-complete` success path (Chrome closes, main window shows) only *after* `fetch_org_id` succeeds and the session is saved, so the 403 came later, from the usage poll. Root cause: `fetch_org_id` took `orgs.first()` from `/api/organizations`. When an account has more than one org (personal + Team/Work, or an API-only org), `/organizations/{id}/usage` returns 403 for any org that isn't the chat-scoped one — while `/organizations` (the list) still returns 200, hence org-fetch "succeeds" but usage-fetch 403s with the same cookies. Reworked `fetch_org_id(cookie, preferred_org)` to pick the org the way the browser does: (1) the `lastActiveOrg` cookie UUID (now passed in from the captured session), (2) first org advertising a `chat` capability, (3) first org as fallback. Extracted the choice into a pure `select_org_id` helper with 5 unit tests.

**Why:** The old CLI never hit this because it scraped the org UUID by intercepting the real frontend's `/usage` call, so it always got the right org; the GUI's `orgs.first()` rewrite silently dropped that guarantee. `lastActiveOrg` is the most reliable signal because it's literally the value the chat frontend uses to build the usage URL; the capability filter is the fallback for when that cookie is absent/stale, and skips API-only orgs that are guaranteed to 403.

**Next:** — (Re-login mode returning to the Accounts list on success is by design, not part of this fix.)

## 2026-06-08 · GUI bug-fix pass: history IPC, donut time, window size, account re-login

**What:** Four user-reported GUI fixes. (1) **History page was broken** — `get_history` took a single `GetHistoryArgs` struct param, so Tauri's IPC expected `{ args: {...} }` while the frontend passed flat `{ instance, sinceDays }`, producing `missing required key args`. Switched the command to two plain params (`instance: Option<String>, since_days: i64`); Tauri maps the frontend's camelCase `sinceDays` → `since_days` automatically, matching the existing call site. Removed the now-unused `GetHistoryArgs` struct and `Deserialize` import. (2) **Donut chart now shows elapsed-time %** — added `timeElapsedPct(resets_at, windowMs)` in Dashboard that derives how far into the 5-hour / 7-day window we are from the remaining-until-reset time, rendered as a small "N% elapsed" line inside each gauge. (3) **Window enlarged** to 1120×760 (min 960×600) so the widest page (Settings/History at 800px content + 64px padding + 220px sidebar ≈ 1084px) fits without horizontal scroll. (4) **Account re-login** — added a `relogin` prop to `Wizard` that starts at the auth step (step 2) and calls `onComplete()` directly on success instead of continuing to thresholds; Accounts page gained a per-row "Re-login"/"Login" button that mounts the wizard in this mode. Re-auth reuses the existing `start_auth` flow, which overwrites the instance's session file with the fresh cookie.

**Why:** Switching `get_history` to flat params (rather than wrapping the frontend call in `{ args }`) keeps it consistent with every other command in the file (`get_usage`, `get_config`, etc. all take plain params). Reusing `Wizard` in a `relogin` mode avoids a second auth UI; the prop is fixed at mount (the wizard remounts per account via `reloginInstance` keying), so the Svelte "state_referenced_locally" warning on the `$state` initializer is benign.

## 2026-06-07 · Post-phase review: fixes, decisions, and Phase 8 plan

**What:** Agent-loop completed all 7 phases successfully. Review phase found two bugs (both fixed during review), three UX decisions (thresholds → Phase 8, dashboard no-session), and four unresolved human blockers from kickoff (CLI setup, instance naming, simultaneous CLI/GUI, welcome copy). **Decisions locked in:** (1) Removed unused `reqwest::blocking` feature from root `Cargo.toml` to reduce compile time/binary size. (2) Fixed Dashboard to check `InstanceInfo.has_session` before calling `get_usage` — now shows "No session configured — open Settings to sign in" instead of attempting a fetch guaranteed to fail. (3) CLI `setup` command now marked `[DEPRECATED]` in help text; message already directs CLI users to manual session setup and GUI users to the built-in wizard. (4) Instance name: keeping `"default"` as-is for the implicit default account. (5) Simultaneously running CLI daemon + GUI is now documented as "will double-notify, not supported" in the warning (will be added to docs). (6) Welcome copy rewritten from "Keep an eye on your Claude usage" to "Never hit a rate limit by surprise" with updated lead text — friendlier, action-oriented, semi-informal. (7) **Thresholds refactor planned as Phase 8:** Currently Settings only exposes the 4th (highest) of four hardcoded thresholds per limit — changes produce non-monotonic arrays and users get unannounced notifications from hidden lower thresholds. Phase 8 will add a proper editable list UI in Settings: users can add/delete 1–5 thresholds per limit (5-hour and 7-day), list is kept sorted, backed by config changes to allow arbitrary-length threshold arrays (not hardcoded to 4).

**Why:** These fixes address review findings that block a real user-facing release: (1) blocking feature was unused, easy win. (2) Dashboard UX was poor — silent failure (`get_usage` returns error that looks like "no session" to the user, but isn't explicit about it). (3) CLI setup is pre-GUI-era code; marking it deprecated is honest and guides users toward the right path (wizard for GUI, manual for CLI power users). (4–6) Kickoff blockers needed answers — these are small, low-friction decisions that unblock real-world testing. (7) Thresholds is the one moderately-scoped remaining task — it's a data-model + UI change, but it's well-defined (user can configure N thresholds up to 5, keeping them sorted, seeing all of them in the UI).

**Note:** All 7 phases are complete and the app is functionally complete as a GUI replacement for the CLI daemon. The build (`cargo tauri build`) produces a working `.app` locally. Next work can either be: (i) run Phase 8 (threshold editing), (ii) tackle code-signing/notarization for real distribution, or (iii) test on actual Linux/Windows hardware to verify those builds actually work (docs exist, not run locally).

## 2026-06-07 · Phase 7 — Cross-platform build, icons, and polish

**What:** Final phase of the GUI build plan. Generated a 1024×1024 source app icon (a rounded-square bell glyph) and ran `cargo tauri icon` to produce the full icon set (`icon.icns`/`icon.ico`/`Square*Logo.png`/mipmaps/etc) replacing the 4-file placeholder set from Phase 2. Replaced the runtime-generated solid 16×16 RGBA tray icon blocks (`monitor_loop::set_tray_icon`, `main::setup_tray`) with 5 real PNG assets — `tray-{green,yellow,orange,red,grey}.png`, a small bell silhouette per `UsageLevel` colour from `03-decisions.md` — loaded via `tauri::image::Image::from_bytes(include_bytes!(...))`, which required enabling the `image-png` feature on the `tauri` dependency. Added `tauri-plugin-window-state` (with `POSITION | SIZE` flags) so the main window remembers its geometry across launches — it hooks `on_window_ready`/`on_window_event` itself, no extra restore code needed. In `tauri.conf.json`: set explicit `bundle.targets` (`app`+`dmg` / `deb`+`appimage` / `msi`+`nsis`), pointed `bundle.icon` at the generated set, flipped `bundle.active` to `true`, and changed the `identifier` from `com.claude-notify.app` to `com.avr.claude-notify` (Tauri warns that an identifier ending in `.app` conflicts with the macOS bundle extension). Wrote `docs/building.md` covering prerequisites and CI matrix sketches for producing Linux `.AppImage`/`.deb` and Windows `.exe`(nsis)/`.msi` builds.

**Why:** `Image::from_bytes` (rather than keeping the hand-rolled RGBA generation) was the simplest path to "real assets wired up at runtime" — it decodes embedded PNG bytes via the `image` crate, avoiding a separate asset-loading/caching layer for 5 small fixed icons. `com.avr.claude-notify` was chosen over alternatives like `com.claude-notify.desktop` to keep a conventional `<tld>.<author>.<app>` reverse-DNS shape that won't collide with the `.app` bundle extension.

**Note:** `cargo tauri build` produces a working `.app` (verified by `open`-ing it directly — it launches, shows the new Dock icon, and starts polling) but the `.dmg` bundling step fails locally with `Finder got an error: AppleEvent timed out (-1712)` — `bundle_dmg.sh` drives Finder via AppleScript to lay out the install window, and the sandboxed agent's terminal lacks the macOS Automation permission for Finder (System Settings → Privacy & Security → Automation). This is a one-time local permission grant, not a config bug; documented the workaround in `docs/building.md`. Linux/Windows builds are documented but not run (require those host platforms — Tauri doesn't support cross-bundling). `cargo build`/`cargo test --workspace` (70 passing) still pass with the new dependencies.

**This completes all 7 phases of the GUI build plan** (`docs/todo.md`). Remaining for real-world distribution: code-signing/notarization (out of scope, parked — needs an Apple Developer account) and actually running the Linux/Windows build steps on those platforms.

## 2026-06-07 · Phase 6 — History, Accounts, and Settings screens

**What:** Implemented the final three screens. **History** (`ui/src/routes/History.svelte`) fetches `get_history { instance, since_days: 7 }` per selected instance and renders a hand-rolled SVG area chart (timestamp → `five_hour_pct`) plus min/max/avg/count summary stats and an empty state — `LayerChart` was never actually installed in this project (despite being named in `03-decisions.md`), so a small dependency-free SVG path builder was used instead, matching the same instance-tab pattern as Dashboard. **Accounts** (`Accounts.svelte`) lists instances with status dots, an inline "add account" name form that calls the new `add_instance` command and then opens the Phase 5 `Wizard` component (re-used as-is, targeting the new instance name) for auth + thresholds, and a "Remove" action that opens a confirm modal before calling `remove_instance`. **Settings** (`Settings.svelte`) reads/writes `get_config`/`set_config` for poll interval and the last five_hour/seven_day threshold, a combined notifications on/off switch (toggles `notify_threshold_crossings`/`notify_predicted_overage`/`notify_resets` together — the config has no single master flag), and `get_autostart`/`set_autostart` for "open at login", with toast confirmations on each change.

On the Rust side: added `get_history` (loads + filters `HistoryRecord`s by `since_days` via `chrono::Utc::now() - Duration::days`), `add_instance` (appends an `InstanceConfig`, saves, spawns its poll task), and `remove_instance` (stops the task, removes the config entry, deletes session/state/history files). To make "stop its monitor task" possible, `monitor_loop::spawn_monitor_tasks` was split into a reusable `spawn_instance_task` that registers each `JoinHandle` in a new `MonitorTasks(Mutex<HashMap<String, JoinHandle<()>>>)` app-managed state, and `stop_instance_task` removes + aborts it.

**Why:** Reusing `Wizard` for "Add account" (rather than building a separate add-account flow) matches the issue's explicit instruction and avoids duplicating the auth/threshold UI; it already accepts an `instance` prop and an `onComplete` callback. JSON round-tripping (`JSON.parse(JSON.stringify(config))`) was needed instead of `structuredClone` to clone the config before mutating — Svelte 5 `$state` wraps objects in `Proxy`, which `structuredClone` cannot serialize (`DataCloneError`); this surfaced as a real runtime bug during verification (every `set_config` call in Settings was silently failing).

**Note:** Visual verification again couldn't use `screencapture`/Accessibility (same sandboxed-agent TCC limitation as Phase 5 — confirmed black frames and zero enumerable windows). Instead drove the real Svelte build through headless Chromium (Playwright) against the running `vite` dev server, with `window.__TAURI_INTERNALS__.invoke`/`__TAURI_EVENT_PLUGIN_INTERNALS__` mocked to return canned `get_instances`/`get_history`/`get_config`/`get_autostart` data — this is what caught the `structuredClone` bug (a `pageerror` event that a screenshot alone wouldn't have surfaced). Screenshots of all three screens plus the add/remove modals confirmed correct rendering, and the invoke log confirmed `set_config`/`set_autostart`/`add_instance`/`remove_instance` fire with correctly-shaped payloads. `cargo build`/`cargo test --workspace` (70 passing) and `npm run build` also pass.

**Next:** Phase 7 — cross-platform build, icons, and polish.

## 2026-06-07 · Phase 5 — Onboarding wizard with embedded webview auth

**What:** Added the first-run wizard (`ui/src/routes/Wizard.svelte`, four steps: Welcome → Connect account → Thresholds → Done) and wired `App.svelte` to show it in place of the sidebar layout when `get_instances` reports no instance has a session file. On the Rust side, added `start_auth { instance }`: it opens a Tauri `WebviewWindow` at `https://claude.ai/login`, watches `on_page_load` for the first finished load whose URL has left `/login`, then extracts cookies via `WebviewWindow::cookies()`, resolves the organization id with a new `usage_fetcher::fetch_org_id` helper (hits `/api/organizations`, takes the first `uuid`), builds a `SessionData`, and saves it to `sessions/{instance}.json` before emitting `auth-complete`/`auth-error`. Also added `set_autostart`/`get_autostart` wired to `tauri-plugin-autostart` (macOS `LaunchAgent`) for the Done step's "start at login" toggle, and a non-blocking re-auth banner in the main window that reuses `start_auth` when the monitor loop emits `auth-required`.

**Why:** `org_id` was previously something the user had to find manually during CLI setup (per `setup.rs`); the wizard needs to be fully self-service, so `fetch_org_id` automates that lookup right after login using the freshly-extracted cookies. Used `on_page_load` rather than `on_navigation` because cookie extraction and the org-id fetch are async and `on_navigation`'s closure must return a synchronous `bool`; an `Arc<AtomicBool>` guard prevents the handler from firing `complete_auth` more than once across claude.ai's several post-login redirects. `WebviewWindowBuilder::on_page_load` hands back a `WebviewWindow<R>` (not a bare `Webview<R>` — that's only what the lower-level `WebviewBuilder` passes), which wasn't obvious from the docs.

**Note:** Visual verification of the wizard screens was not possible in this environment — `screencapture` returns a black frame and the Accessibility API can't enumerate the app's windows (sandboxed agent has neither Screen Recording nor Accessibility TCC grants). Verified instead via: `cargo build`/`cargo test --workspace` (70 passing), `npm run build`, and a live `cargo tauri dev` run against the user's real two-instance config — confirmed `get_instances` correctly reports `has_session: true` for both (so the wizard is skipped for returning users) and the monitor loop polls and emits events normally with the new commands registered.

**Next:** Phase 6 — History, Accounts, and Settings screens (Accounts reuses the wizard's auth step for "Add account").

## 2026-06-07 · Phase 4 — Svelte Dashboard screen wired to live usage events

**What:** Replaced the Dashboard stub (`ui/src/routes/Dashboard.svelte`) with the first real screen. On mount it calls `get_instances` to build a per-instance tab switcher, then `get_usage` to seed initial state before the first poll completes, and subscribes to the Tauri `usage-update` / `monitor-error` events (unsubscribing in `onDestroy`). State is kept in two `$state` records keyed by instance name (`usageByInstance`, `errorByInstance`) with a `$derived` view of the selected instance. Renders two CSS conic-gradient circular gauges (5h / 7d %), human-readable reset countdowns derived from `resets_at` / `seven_day_resets_at` (re-rendered every 30s via `setInterval` so they tick down without needing a new poll event), a predicted burn-rate stat from `predicted_pct`, plus loading-spinner and error-banner states.

**Why:** Used plain `$state` records instead of a Svelte store/external module — the data is only consumed by this one screen, and Svelte 5 runes give the same reactivity with less indirection (no premature abstraction). Receiving an `monitor-error` event clears any stale error once a subsequent `usage-update` for that instance succeeds, so the banner doesn't get stuck after a transient failure.

**Next:** Phase 5 — Onboarding wizard (Welcome → account setup → thresholds → done), including the in-app `start_auth` Chrome window flow.

## 2026-06-07 · Phase 3 — Monitor loop + event bus embedded in Tauri

**What:** Wired the monitoring daemon into the Tauri process. `src-tauri/src/monitor_loop.rs` spawns one tokio task per configured instance (via `tauri::async_runtime::spawn`). Each task calls the new `poll_instance()` in core, emits `usage-update` / `auth-required` / `monitor-error` Tauri events, and updates the tray icon colour (grey/green/yellow/orange/red based on worst-case usage). Added four IPC commands: `get_instances`, `get_config`, `set_config`, `get_usage`. Instance tasks stagger their first poll by a small offset to avoid simultaneous API hits. History JSONL is always written regardless of `config.history.enabled` (GUI always needs data).

**Why:** Added `UsagePayload` + `poll_instance()` as public API to `claude-notify-core/monitor.rs` rather than duplicating the `process_limit` / notification logic in the Tauri crate. `check_usage` now returns `anyhow::Result<UsagePayload>` — the CLI path ignores the payload, the GUI path uses it for event emission. `TrayIconBuilder::with_id("tray")` gives the tray a stable ID so `monitor_loop` can call `app_handle.tray_by_id("tray")` from background tasks. Tauri 2.0 requires `use tauri::Emitter` in scope for `AppHandle::emit()` — not obvious from docs.

**Next:** Phase 4 — Svelte Dashboard subscribes to `usage-update` events and renders live 5h/7d gauges.

## 2026-06-07 · Phase 2 — Tauri 2.0 app skeleton + Svelte 5 frontend scaffold

**What:** Added `src-tauri/` (Tauri 2.11.2, `claude-notify-app` crate) and `ui/` (Svelte 5 + Vite 6 + Tailwind CSS v4 + shadcn-svelte config). Grey 16×16 RGBA tray icon, context menu (Show/Hide/Quit), left-click toggle, close-button hides window. Stub `ping` IPC command. Sidebar scaffold with four nav routes (Dashboard, History, Accounts, Settings). Builds clean; `cargo tauri dev` launches the app.

**Why:** Tauri 2.11.2 pinned explicitly — resolving `tauri = "2"` picked v2.9.5 which had a trait-mismatch bug with `wry 0.53.5` (`eval_script_with_callback` not implemented). Svelte 5 runes used for state (`$state`). `beforeDevCommand` path: Tauri sets CWD to the parent of `frontendDist` (i.e. `ui/`), so `npm run dev` works without `--prefix` — confirmed via `pwd && ls` probe. Icons regenerated as RGBA (color type 6) after `generate_context!()` rejected RGB PNGs.

**Next:** Phase 3 — wire `run_monitor()` into a Tauri tokio task, emit `usage-update` events to the Svelte frontend.
