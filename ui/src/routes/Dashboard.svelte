<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import {
    formatCompactResetTimestamp,
    formatPaceDelta,
    formatResetTimestamp,
    hasShortWindow,
    matchZone,
    paceDelta,
    projectedPeak,
    windowLabel,
    windowMs,
  } from "$lib/dashboard";
  import { authCommand, providerLabel, type Provider } from "$lib/provider";
  import { paceZones, zoneStyle, type PaceWindow } from "$lib/paceZones.svelte";
  import { isTauri } from "$lib/runtime";

  type UsagePayload = {
    instance: string;
    // Absent on payloads from an older backend; treated as Claude.
    provider?: Provider;
    five_hour_pct: number;
    seven_day_pct: number;
    resets_at: string | null;
    seven_day_resets_at: string | null;
    predicted_pct: number | null;
    // Window lengths as reported by the provider. Absent on older payloads;
    // null on the short window means the provider reported no such window.
    five_hour_window_seconds?: number | null;
    seven_day_window_seconds?: number | null;
  };

  type InstanceInfo = {
    name: string;
    has_session: boolean;
    provider: Provider;
  };

  type WebUsageEntry = UsagePayload & {
    updated_at_ms?: number | null;
  };

  type WebDashboardResponse = {
    instances: InstanceInfo[];
    usage: WebUsageEntry[];
    show_pace_delta: boolean;
  };

  const inTauri = isTauri();
  const canCopyReset = typeof navigator !== "undefined" && !!navigator.clipboard?.writeText;

  let instances = $state<InstanceInfo[]>([]);
  let loadingInstances = $state(true);
  let showPaceDelta = $state(false);
  let usageByInstance = $state<Record<string, UsagePayload>>({});
  let errorByInstance = $state<Record<string, string>>({});
  let webError = $state<string | null>(null);
  let now = $state(Date.now());
  let lastUpdateByInstance = $state<Record<string, number>>({});
  // Bumped on every fresh payload — drives the "just updated" shimmer.
  let refreshSeqByInstance = $state<Record<string, number>>({});

  let unlistenUsage: UnlistenFn | undefined;
  let unlistenError: UnlistenFn | undefined;
  let unlistenAuthComplete: UnlistenFn | undefined;
  let unlistenAuthError: UnlistenFn | undefined;
  let tickInterval: ReturnType<typeof setInterval> | undefined;
  let pollInterval: ReturnType<typeof setInterval> | undefined;
  let copyFeedbackTimeout: ReturnType<typeof setTimeout> | undefined;
  let refreshing = $state(false);
  let copiedReset = $state<string | null>(null);

  // Newest update across every instance, for the single header timestamp.
  let lastUpdate = $derived(
    Object.values(lastUpdateByInstance).reduce((a, b) => Math.max(a, b), 0) || undefined,
  );

  function markUpdated(instance: string, timestamp = Date.now(), bumpSeq = true) {
    lastUpdateByInstance = { ...lastUpdateByInstance, [instance]: timestamp };
    if (bumpSeq) {
      refreshSeqByInstance = {
        ...refreshSeqByInstance,
        [instance]: (refreshSeqByInstance[instance] ?? 0) + 1,
      };
    }
  }

  function usageChanged(prev: UsagePayload | undefined, next: UsagePayload): boolean {
    if (!prev) return true;
    return (
      prev.five_hour_pct !== next.five_hour_pct ||
      prev.seven_day_pct !== next.seven_day_pct ||
      prev.resets_at !== next.resets_at ||
      prev.seven_day_resets_at !== next.seven_day_resets_at ||
      prev.predicted_pct !== next.predicted_pct
    );
  }

  async function fetchWebDashboard(manual = false) {
    try {
      const res = await fetch("/api/dashboard", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as WebDashboardResponse;
      instances = data.instances;
      showPaceDelta = data.show_pace_delta;

      const nextUsage: Record<string, UsagePayload> = {};
      const nextUpdated = { ...lastUpdateByInstance };
      const nextSeq = { ...refreshSeqByInstance };
      const fetchedAt = Date.now();

      for (const entry of data.usage) {
        const { updated_at_ms, ...payload } = entry;
        const prev = usageByInstance[payload.instance];
        const ts = updated_at_ms ?? fetchedAt;
        const changed = updated_at_ms != null
          ? lastUpdateByInstance[payload.instance] !== updated_at_ms
          : usageChanged(prev, payload);
        nextUsage[payload.instance] = payload;
        nextUpdated[payload.instance] = ts;
        if (manual || !prev || changed) {
          nextSeq[payload.instance] = (nextSeq[payload.instance] ?? 0) + 1;
        }
      }

      usageByInstance = nextUsage;
      lastUpdateByInstance = nextUpdated;
      refreshSeqByInstance = nextSeq;
      webError = null;
      now = fetchedAt;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      webError = `Couldn't reach Claudar: ${message}`;
    } finally {
      loadingInstances = false;
    }
  }

  async function fetchUsage(instance: string) {
    try {
      const payload = await invoke<UsagePayload>("get_usage", { instance });
      usageByInstance = { ...usageByInstance, [instance]: payload };
      markUpdated(instance);
      if (instance in errorByInstance) {
        const next = { ...errorByInstance };
        delete next[instance];
        errorByInstance = next;
      }
    } catch (e) {
      errorByInstance = { ...errorByInstance, [instance]: String(e) };
    }
  }

  function loadInstance(inst: InstanceInfo) {
    // A sessionless account isn't an error to report, it's an action to offer —
    // see the "Log in" button below. Telling people to go to Settings made them
    // hunt for a button we could just put in front of them.
    if (inst.has_session && !usageByInstance[inst.name]) fetchUsage(inst.name);
  }

  // Accounts whose login is currently open in a browser.
  let loggingIn = $state<Record<string, boolean>>({});

  async function startLogin(inst: InstanceInfo) {
    loggingIn = { ...loggingIn, [inst.name]: true };
    try {
      await invoke(authCommand(inst.provider), { instance: inst.name });
    } catch (e) {
      errorByInstance = { ...errorByInstance, [inst.name]: String(e) };
      loggingIn = { ...loggingIn, [inst.name]: false };
    }
  }

  /** Errors a fresh login would plausibly fix, so the button is offered only
   *  where it's the actual remedy — not for, say, a network blip. */
  function looksLikeAuthError(message: string): boolean {
    return /auth|session|login|log in|cookie|token|expired|401|403|decrypt/i.test(message);
  }

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      if (inTauri) {
        await Promise.all(
          instances.filter((i) => i.has_session).map((i) => fetchUsage(i.name)),
        );
      } else {
        await fetchWebDashboard(true);
      }
    } finally {
      refreshing = false;
    }
  }

  const FIVE_HOUR_MS = 5 * 60 * 60 * 1000;
  const SEVEN_DAY_MS = 7 * 24 * 60 * 60 * 1000;

  const clampPct = (n: number) => Math.max(0, Math.min(100, n));

  function formatCountdown(iso: string | null | undefined): string {
    if (!iso) return "—";
    const diffMs = new Date(iso).getTime() - now;
    if (diffMs <= 0) return "resetting…";
    const minutes = Math.floor(diffMs / 60_000);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);
    if (days > 0) return `${days}d ${hours % 24}h`;
    if (hours > 0) return `${hours}h ${minutes % 60}m`;
    return `${minutes}m`;
  }

  async function copyResetTimestamp(iso: string, key: string) {
    if (!canCopyReset) return;
    const text = formatResetTimestamp(iso);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    copiedReset = key;
    if (copyFeedbackTimeout) clearTimeout(copyFeedbackTimeout);
    copyFeedbackTimeout = setTimeout(() => {
      copiedReset = null;
    }, 1800);
  }

  function timeElapsedPct(iso: string | null | undefined, windowMs: number): number {
    if (!iso) return 0;
    const remaining = new Date(iso).getTime() - now;
    if (remaining <= 0) return 100;
    const elapsed = windowMs - remaining;
    if (elapsed <= 0) return 0;
    return Math.min(100, (elapsed / windowMs) * 100);
  }

  // Colour distinguishes acceptable pace, a moderate overage, and a large overage.

  function formatTimeSince(timestamp: number | undefined): string {
    if (!timestamp) return "Never";
    const diffMs = now - timestamp;
    if (diffMs < 60_000) return "Just now";
    const minutes = Math.floor(diffMs / 60_000);
    if (minutes === 1) return "1 minute ago";
    if (minutes < 60) return `${minutes} minutes ago`;
    const hours = Math.floor(minutes / 60);
    if (hours === 1) return "1 hour ago";
    return `${hours} hours ago`;
  }

  onMount(async () => {
    if (inTauri) {
      try {
        instances = await invoke<InstanceInfo[]>("get_instances");
        for (const inst of instances) loadInstance(inst);
      } catch (e) {
        console.error("get_instances failed", e);
      } finally {
        loadingInstances = false;
      }

      try {
        const cfg = await invoke<{ general: { show_pace_delta: boolean } }>("get_config", {});
        showPaceDelta = cfg.general.show_pace_delta;
      } catch (e) {
        console.error("get_config failed", e);
      }

      unlistenUsage = await listen<UsagePayload>("usage-update", (event) => {
        const payload = event.payload;
        usageByInstance = { ...usageByInstance, [payload.instance]: payload };
        markUpdated(payload.instance);
        if (payload.instance in errorByInstance) {
          const next = { ...errorByInstance };
          delete next[payload.instance];
          errorByInstance = next;
        }
      });

      unlistenError = await listen<{ instance: string; message: string }>(
        "monitor-error",
        (event) => {
          const { instance, message } = event.payload;
          errorByInstance = { ...errorByInstance, [instance]: message };
        },
      );

      // A login started from here changes `has_session`, so re-read the list and
      // pull fresh usage for the account that just connected.
      unlistenAuthComplete = await listen<{ instance: string }>("auth-complete", async (event) => {
        loggingIn = { ...loggingIn, [event.payload.instance]: false };
        try {
          instances = await invoke<InstanceInfo[]>("get_instances");
        } catch (e) {
          console.error("get_instances failed", e);
        }
        const next = { ...errorByInstance };
        delete next[event.payload.instance];
        errorByInstance = next;
        await fetchUsage(event.payload.instance);
      });

      unlistenAuthError = await listen<{ instance: string; message: string }>(
        "auth-error",
        (event) => {
          loggingIn = { ...loggingIn, [event.payload.instance]: false };
          errorByInstance = {
            ...errorByInstance,
            [event.payload.instance]: event.payload.message,
          };
        },
      );
    } else {
      await fetchWebDashboard(false);
      pollInterval = setInterval(() => {
        fetchWebDashboard(false);
      }, 30_000);
    }

    tickInterval = setInterval(() => {
      now = Date.now();
    }, 30_000);
  });

  onDestroy(() => {
    unlistenUsage?.();
    unlistenError?.();
    unlistenAuthComplete?.();
    unlistenAuthError?.();
    if (tickInterval) clearInterval(tickInterval);
    if (pollInterval) clearInterval(pollInterval);
    if (copyFeedbackTimeout) clearTimeout(copyFeedbackTimeout);
  });
</script>

{#snippet limit(label: string, pct: number, resetsAt: string | null, windowMs: number, predicted: number | null, seq: number, copyKey: string, paceWindow: PaceWindow)}
  {@const timePct = timeElapsedPct(resetsAt, windowMs)}
  {@const peak = projectedPeak(pct, timePct, predicted)}
  {@const zones = paceZones[paceWindow]}
  {@const over = peak > 100}
  {@const capped = pct >= 99}
  {@const delta = paceDelta(pct, timePct)}
  {@const zone = capped ? zones[zones.length - 1] : matchZone(delta, zones)}
  {@const fillW = clampPct(pct)}
  {@const peakEnd = clampPct(peak)}
  {@const ghostW = Math.max(0, peakEnd - fillW)}
  {@const nowPos = Math.max(7, Math.min(93, fillW))}
  {@const peakPos = Math.max(7, Math.min(95, peakEnd))}
  {@const gapOk = peakPos - nowPos >= 13}
  {@const showPeak = !capped && peak - pct >= 3 && (over || gapOk)}
  {@const showNow = !capped && (!over || peakPos - nowPos >= 13)}
  {@const showDelta = showPaceDelta && !(pct <= 0 && timePct <= 0)}
  {@const timePos = clampPct(timePct)}
  {@const showTimeTick = timePct > 0.5 && timePct < 99.5}
  <!-- The bar encodes usage, elapsed time, and predicted peak purely visually, and
       the detail tooltip is visual. Spell the same figures out for assistive
       tech so the numbers aren't lost with the marks that happen to be visible. -->
  {@const barDescription = [
    `${pct.toFixed(1)}% of usage limit used`,
    `${timePct.toFixed(0)}% of window time elapsed`,
    `pace delta ${formatPaceDelta(delta)}`,
    `projected usage at reset ${Math.round(peak)}%`,
    resetsAt ? `resets ${formatCompactResetTimestamp(resetsAt)}` : null,
  ]
    .filter(Boolean)
    .join(", ")}
  <div class="limit">
    <div class="limit-head">
      <span class="win">{label}</span>
      <span class="reset">
        <span class="reset-word">resets</span>
        {#if resetsAt}
          <span class="reset-control">
            {#if canCopyReset}
              <button
                type="button"
                class="reset-val"
                onclick={() => copyResetTimestamp(resetsAt, copyKey)}
                aria-label={`Reset in ${formatCountdown(resetsAt)}. Copy exact expiry time.`}
              >{formatCountdown(resetsAt)}</button>
            {:else}
              <time class="reset-val" datetime={resetsAt} title={formatResetTimestamp(resetsAt)}>{formatCountdown(resetsAt)}</time>
            {/if}
            <span class="reset-tooltip" role="status">
              <span class="reset-tooltip-label">{copiedReset === copyKey ? "Copied" : "Expires"}</span>
              <time datetime={resetsAt}>{formatResetTimestamp(resetsAt)}</time>
              {#if canCopyReset}
                <span class="reset-tooltip-hint">
                  {copiedReset === copyKey ? "Copied to clipboard" : "Click countdown to copy"}
                </span>
              {/if}
            </span>
          </span>
        {:else}
          <span class="reset-val reset-unavailable">—</span>
        {/if}
      </span>
    </div>

    <div class="bar-wrap">
      {#if capped}
        <div class="mark mark-capped zone-text" style={zoneStyle(zone, `left: ${nowPos}%`)} aria-hidden="true">100%</div>
      {:else}
        {#if showNow}
          <div class="mark mark-now" style="left: {nowPos}%" aria-hidden="true">{pct.toFixed(0)}%</div>
        {/if}
        {#if showPeak}
          <div class="mark mark-peak zone-text" style={zoneStyle(zone, `left: ${peakPos}%`)} aria-hidden="true">{Math.round(peak)}%</div>
        {/if}
      {/if}

      <div
        class="track"
        role="progressbar"
        aria-label={`${label} limit usage`}
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={Math.round(pct)}
        aria-valuetext={barDescription}
      >
        <div class="bar-fill zone-fill" style={zoneStyle(zone, `width: ${fillW}%`)}></div>
        {#if showTimeTick}
          <div class="time-tick" style="left: {timePos}%" title="{timePct.toFixed(0)}% of window elapsed"></div>
        {/if}
        {#if ghostW > 0.4}
          <div class="bar-ghost zone-ghost-stripe" style={zoneStyle(zone, `left: ${fillW}%; width: ${ghostW}%`)}></div>
        {/if}
        {#if over}<div class="overflow-nub zone-nub" style={zoneStyle(zone, "")}></div>{/if}
        {#key seq}
          <div class="sweep" aria-hidden="true"></div>
        {/key}
      </div>
      <button class="bar-focus" type="button" aria-label={`${label} usage details: ${barDescription}`}></button>
      <div class="bar-tooltip" role="tooltip">
        <div><span>Limit used</span><strong>{pct.toFixed(1)}%</strong></div>
        <div><span>Time elapsed</span><strong>{timePct.toFixed(0)}%</strong></div>
        <div><span>Pace delta</span><strong>{formatPaceDelta(delta)}</strong></div>
        <div><span>Projected at reset</span><strong>{Math.round(peak)}%</strong></div>
        {#if resetsAt}
          <div><span>Resets</span><time datetime={resetsAt}>{formatCompactResetTimestamp(resetsAt)}</time></div>
        {/if}
      </div>
    </div>
    {#if showDelta}
      <p class="pace-delta zone-text">
        {formatPaceDelta(delta)}
      </p>
    {/if}
  </div>
{/snippet}

<div class="page">
  <div class="page-header">
    {#if lastUpdate}
      <span class="updated">Updated {formatTimeSince(lastUpdate)}</span>
    {:else}
      <span class="updated">Loading…</span>
    {/if}
    <button class="refresh-btn" class:spinning={refreshing} onclick={refresh} disabled={refreshing} aria-label="Refresh all">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
        <path d="M13.5 8A5.5 5.5 0 1 1 10 3.07"/>
        <polyline points="10 1 10 4 13 4"/>
      </svg>
    </button>
  </div>

  {#if webError}
    <div class="error-banner web-error" role="alert">
      <span>⚠ {webError}</span>
    </div>
  {/if}

  {#if loadingInstances}
    <div class="loading">
      <div class="spinner" aria-hidden="true"></div>
      <p>Loading accounts…</p>
    </div>
  {:else if instances.length === 0}
    <div class="loading">
      <p>No accounts configured.</p>
    </div>
  {/if}

  {#each instances as inst (inst.name)}
    {@const usage = usageByInstance[inst.name]}
    {@const error = errorByInstance[inst.name]}
    {@const seq = refreshSeqByInstance[inst.name] ?? 0}
    <section class="instance">
      {#if instances.length > 1}
        <h2 class="instance-name">{inst.name}</h2>
      {/if}

      {#if !inst.has_session}
        <div class="needs-login">
          <p class="needs-login-text">
            Not connected to {providerLabel(inst.provider)} yet.{inTauri ? "" : " Log in from the Claudar desktop app."}
          </p>
          {#if inTauri}
            <button
              class="login-btn"
              onclick={() => startLogin(inst)}
              disabled={loggingIn[inst.name]}
            >
              {loggingIn[inst.name] ? "Waiting for login…" : "Log in now"}
            </button>
          {/if}
        </div>
      {:else if error}
        <div class="error-banner" role="alert">
          <span>⚠ {error}</span>
          {#if inTauri && looksLikeAuthError(error)}
            <button
              class="login-btn"
              onclick={() => startLogin(inst)}
              disabled={loggingIn[inst.name]}
            >
              {loggingIn[inst.name] ? "Waiting for login…" : `Log in to ${providerLabel(inst.provider)}`}
            </button>
          {/if}
        </div>
      {:else if !usage}
        <div class="instance-loading">
          <div class="spinner small" aria-hidden="true"></div>
          <span>Waiting for first update…</span>
        </div>
      {:else}
        <!-- Both providers report the same pair of rolling windows, so they
             render identically; the labels come from the reported window
             lengths rather than from the provider. -->
        {@const shortMs = windowMs(usage.five_hour_window_seconds, FIVE_HOUR_MS)}
        {@const longMs = windowMs(usage.seven_day_window_seconds, SEVEN_DAY_MS)}
        {#if hasShortWindow(usage.provider, usage.five_hour_window_seconds)}
          {@render limit(windowLabel(shortMs), usage.five_hour_pct, usage.resets_at, shortMs, usage.predicted_pct, seq, `${inst.name}-5h`, "five_hour")}
        {/if}
        {@render limit(windowLabel(longMs), usage.seven_day_pct, usage.seven_day_resets_at, longMs, null, seq, `${inst.name}-7d`, "seven_day")}
      {/if}
    </section>
  {/each}
</div>

<style>
  .page {
    padding: 0.85rem;
  }

  .page-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    margin-bottom: 0.85rem;
  }

  .updated {
    font-size: 0.75rem;
    color: hsl(var(--muted-foreground));
    white-space: nowrap;
  }

  .refresh-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 2rem;
    height: 2rem;
    padding: 0;
    background: none;
    border: 1px solid hsl(var(--border));
    border-radius: 6px;
    color: hsl(var(--muted-foreground));
    cursor: pointer;
    transition: background 0.12s, color 0.12s, border-color 0.12s;
    flex-shrink: 0;
  }

  .refresh-btn:hover:not(:disabled) {
    background: hsl(var(--muted));
    color: hsl(var(--foreground));
  }

  .refresh-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .refresh-btn svg {
    width: 14px;
    height: 14px;
  }

  .refresh-btn.spinning svg {
    animation: spin 0.7s linear infinite;
  }

  /* Error / loading */
  .web-error {
    margin-bottom: 0.7rem;
  }

  .error-banner {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.5rem;
    background-color: hsl(var(--danger-bg));
    color: hsl(var(--danger-strong));
    border: 1px solid hsl(var(--danger-border));
    border-radius: var(--radius);
    padding: 0.5rem 0.7rem;
    font-size: 0.8rem;
  }

  /* Sessionless account: the fix is one click, so offer it here rather than
     sending people off to Settings to find it. */
  .needs-login {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.55rem;
    padding: 0.25rem 0;
  }

  .needs-login-text {
    margin: 0;
    font-size: 0.8rem;
    color: hsl(var(--muted-foreground));
  }

  .login-btn {
    padding: 0.4rem 0.85rem;
    border: none;
    border-radius: var(--radius);
    background-color: hsl(var(--primary));
    color: hsl(var(--primary-foreground));
    font-family: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
  }

  .login-btn:hover:not(:disabled) {
    opacity: 0.9;
  }

  .login-btn:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .loading {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1rem;
    padding: 3rem 0;
    color: hsl(var(--muted-foreground));
    font-size: 0.875rem;
  }

  .instance-loading {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.5rem 0;
    color: hsl(var(--muted-foreground));
    font-size: 0.8rem;
  }

  .spinner {
    width: 2rem;
    height: 2rem;
    border: 3px solid hsl(var(--border));
    border-top-color: hsl(var(--ring));
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  .spinner.small {
    width: 1rem;
    height: 1rem;
    border-width: 2px;
  }

  @keyframes spin { to { transform: rotate(360deg); } }

  /* ── Per-instance section ───────────────────────────────────────── */
  .instance {
    background: hsl(var(--card, var(--background)));
    border: 1px solid hsl(var(--border));
    border-radius: var(--radius);
    padding: 0.85rem 0.95rem;
    margin-bottom: 0.7rem;
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }

  .instance-name {
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: hsl(var(--muted-foreground));
    margin: 0 0 -0.4rem;
  }

  /* ── One limit ── */
  .limit {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .limit-head {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
  }

  .win {
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: hsl(var(--muted-foreground));
  }

  .reset {
    margin-left: auto;
    font-size: 0.72rem;
    display: inline-flex;
    align-items: baseline;
    gap: 0.2rem;
  }

  .reset-word {
    color: hsl(var(--muted-foreground));
    opacity: 0.7;
  }

  .reset-val {
    font-weight: 700;
    color: hsl(var(--foreground));
    font-variant-numeric: tabular-nums;
  }

  button.reset-val {
    appearance: none;
    margin: 0;
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    font-weight: 700;
    color: hsl(var(--foreground));
    cursor: copy;
    border-radius: 3px;
  }

  button.reset-val:hover,
  button.reset-val:focus-visible {
    color: hsl(var(--ring));
    outline: none;
  }

  button.reset-val:focus-visible {
    box-shadow: 0 0 0 2px hsl(var(--ring) / 0.35);
  }

  .reset-control {
    position: relative;
    display: inline-flex;
  }

  .reset-tooltip {
    position: absolute;
    z-index: 20;
    right: 0;
    bottom: calc(100% + 0.5rem);
    width: max-content;
    max-width: min(19rem, calc(100vw - 2rem));
    padding: 0.55rem 0.65rem;
    display: flex;
    flex-direction: column;
    gap: 0.12rem;
    border: 1px solid hsl(var(--border));
    border-radius: 6px;
    background: hsl(var(--popover, var(--card, var(--background))));
    color: hsl(var(--foreground));
    box-shadow: 0 8px 24px hsl(0 0% 0% / 0.18);
    opacity: 0;
    visibility: hidden;
    transform: translateY(3px);
    pointer-events: none;
    transition: opacity 0.12s ease, transform 0.12s ease, visibility 0.12s;
  }

  .reset-control:hover .reset-tooltip,
  .reset-control:focus-within .reset-tooltip {
    opacity: 1;
    visibility: visible;
    transform: translateY(0);
  }

  .reset-tooltip-label {
    color: hsl(var(--muted-foreground));
    font-size: 0.64rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .reset-tooltip time {
    font-size: 0.76rem;
    font-weight: 650;
    white-space: nowrap;
  }

  .reset-tooltip-hint {
    color: hsl(var(--muted-foreground));
    font-size: 0.66rem;
  }

  .reset-unavailable {
    margin-left: 0;
  }

  /* ── Bar + its anchored number marks ── */
  .bar-wrap {
    position: relative;
    padding-top: 1.2rem; /* room for the marks that sit above the bar */
  }

  .mark {
    position: absolute;
    top: 0;
    transform: translateX(-50%);
    font-size: 0.72rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    transition: left 0.45s ease, color 0.3s ease;
  }

  /* little caret tying the number to its spot on the bar */
  .mark::after {
    content: "";
    position: absolute;
    top: 100%;
    left: 50%;
    transform: translateX(-50%);
    margin-top: 1px;
    border-left: 3px solid transparent;
    border-right: 3px solid transparent;
    border-top: 3px solid currentColor;
  }

  .mark-now { color: hsl(var(--foreground)); }

  /* Metric labels use the theme foreground across both windows. */
  .mark-peak { font-weight: 600; }

  /* ── The bar is the hero: tall, rounded, colour = health ── */
  .track {
    position: relative;
    height: 16px;
    background: hsl(var(--muted));
    border-radius: 99px;
    box-shadow: inset 0 1px 2px hsl(0 0% 0% / 0.10);
  }

  .bar-focus {
    position: absolute;
    inset: auto 0 0;
    height: 16px;
    padding: 0;
    border: 0;
    border-radius: 99px;
    background: transparent;
    cursor: help;
  }

  .bar-focus:focus-visible {
    outline: 2px solid hsl(var(--ring));
    outline-offset: 3px;
  }

  .bar-tooltip {
    position: absolute;
    z-index: 20;
    bottom: calc(100% + 0.45rem);
    left: 50%;
    width: min(19rem, calc(100vw - 2rem));
    box-sizing: border-box;
    padding: 0.55rem 0.65rem;
    border: 1px solid hsl(var(--border));
    border-radius: 6px;
    background: hsl(var(--popover, var(--card, var(--background))));
    color: hsl(var(--foreground));
    box-shadow: 0 8px 24px hsl(0 0% 0% / 0.18);
    opacity: 0;
    visibility: hidden;
    transform: translate(-50%, 3px);
    pointer-events: none;
    transition: opacity 0.12s ease, transform 0.12s ease, visibility 0.12s;
  }

  .bar-wrap:hover .bar-tooltip,
  .bar-wrap:focus-within .bar-tooltip {
    opacity: 1;
    visibility: visible;
    transform: translate(-50%, 0);
  }

  .bar-tooltip div {
    display: grid;
    grid-template-columns: minmax(0, 1fr) max-content;
    gap: 0.75rem;
    font-size: 0.72rem;
    line-height: 1.5;
  }

  .bar-tooltip span { color: hsl(var(--muted-foreground)); }
  .bar-tooltip strong, .bar-tooltip time {
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    text-align: right;
  }

  .bar-fill {
    position: absolute;
    inset: 0 auto 0 0;
    height: 100%;
    box-sizing: border-box;
    border-radius: 99px;
    transition: width 0.45s ease, background 0.3s ease, border-color 0.3s ease;
  }

  /* Pill styling comes from the global .zone-fill rule (app.css) — pastel
     background, stronger tone reserved for the border, same pairing used by
     badges elsewhere (error-banner, etc), just parameterised by the user's
     chosen zone colour instead of a fixed success/warning/danger hue. */

  /* ── Pace delta (usage% − time-elapsed%): plain text below the bar. ── */
  .pace-delta {
    margin: 0;
    font-size: 0.8rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  /* Time-elapsed tick: where usage "should" be if it tracked the window evenly. */
  .time-tick {
    position: absolute;
    top: -3px;
    bottom: -3px;
    width: 2px;
    background: hsl(var(--foreground) / 0.55);
    transform: translateX(-50%);
    transition: left 0.45s ease;
    pointer-events: none;
  }

  /* Projected peak: hatched extension beyond the current fill. The hatch
     colour itself comes solely from the global .zone-ghost-stripe rule
     (app.css) — no background-image is set here, so there's nothing for it
     to compete with. */
  .bar-ghost {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 0 99px 99px 0;
    background-color: hsl(var(--foreground) / 0.05);
    transition: left 0.45s ease, width 0.45s ease;
  }

  /* Projected to blow past the cap — arrow poking off the end. Colour is the
     global .zone-nub rule (app.css); left as a longhand so it doesn't have to
     out-compete a shorthand `border-left` declared here. */
  .overflow-nub {
    position: absolute;
    right: -9px;
    top: 50%;
    transform: translateY(-50%);
    width: 0;
    height: 0;
    border-top: 5px solid transparent;
    border-bottom: 5px solid transparent;
    border-left-width: 7px;
    border-left-style: solid;
  }

  /* ── "Just updated" shimmer: one light pass across the bar ── */
  .sweep {
    position: absolute;
    inset: 0;
    border-radius: 99px;
    overflow: hidden;
    pointer-events: none;
  }

  .sweep::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    width: 45%;
    background: linear-gradient(
      90deg,
      transparent,
      hsl(0 0% 100% / 0.45),
      transparent
    );
    transform: translateX(-140%);
    animation: sweep 0.65s ease-out;
  }

  @keyframes sweep {
    to { transform: translateX(360%); }
  }

  @media (prefers-reduced-motion: reduce) {
    .sweep::after { animation: none; }
    .bar-fill, .bar-ghost, .mark { transition: none; }
  }
</style>
