import type { AppRegistry } from "../core/registry/index.js";
import { layout, topbar } from "./layout.js";

export function renderMetricsPage(opts: { username: string; registry: AppRegistry }): string {
  const registeredApps = Object.keys(opts.registry.apps);
  const chatBtn = `<a href="/chat" class="inline-flex h-9 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text)] no-underline transition hover:bg-[var(--surface-hover)]">Chat</a>`;
  return layout(
    "Metrics",
    `${topbar({ username: opts.username, section: "metrics", extraNavHtml: chatBtn })}

  <main class="ambient-bg min-h-[calc(100dvh-3.5rem)]" x-data='metricsDashboard(${JSON.stringify(registeredApps)})' x-init="init()">
    <div class="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6 sm:py-8">
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 class="text-xl font-semibold tracking-tight sm:text-2xl">System Metrics</h1>
          <p class="mt-0.5 text-xs text-[var(--muted)]">Host telemetry, managed containers, OpenRouter spend, and secret rotation audit.</p>
        </div>
        <span class="text-xs text-[var(--muted)]" :title="lastUpdatedExact" x-text="lastUpdatedLabel"></span>
      </div>

      <section class="flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div class="flex items-center gap-1 overflow-x-auto pb-0.5 sm:pb-0" role="group" aria-label="Relative time range">
          <template x-for="key in presets" :key="key">
            <button
              type="button"
              class="inline-flex h-9 shrink-0 items-center justify-center rounded-full border px-3 text-xs font-medium transition"
              :class="mode === 'relative' && rangeKey === key ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] hover:bg-[var(--surface-hover)]'"
              @click="selectPreset(key)"
              x-text="key"
            ></button>
          </template>
          <button
            type="button"
            class="inline-flex h-9 shrink-0 items-center justify-center rounded-full border px-3 text-xs font-medium transition"
            :class="showCustom || mode === 'absolute' ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] hover:bg-[var(--surface-hover)]'"
            @click="toggleCustom()"
          >Custom</button>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <label class="inline-flex h-9 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 text-xs text-[var(--text)]" :title="mode === 'absolute' ? 'Auto-refresh paused for fixed absolute range' : 'Auto-refresh metrics'">
            <input type="checkbox" class="accent-[var(--accent)]" x-model="autoRefresh" :disabled="mode === 'absolute'" @change="saveAutoPrefs()">
            <span>Auto</span>
          </label>
          <select x-model.number="intervalSec" @change="saveAutoPrefs()" aria-label="Refresh interval"
            class="h-9 rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 text-xs text-[var(--text)] outline-none focus:border-[var(--accent)]">
            <option value="5">5s</option>
            <option value="15">15s</option>
            <option value="30">30s</option>
            <option value="60">60s</option>
          </select>
          <button type="button" :disabled="loading" @click="refreshNow()"
            class="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-xs font-medium text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-50">
            <span :class="loading ? 'inline-block animate-spin' : ''">↻</span>
            <span x-text="loading ? 'Refreshing' : 'Refresh'"></span>
          </button>
        </div>
      </section>

      <section class="flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:flex-row sm:flex-wrap sm:items-end" x-show="showCustom" x-cloak>
        <div class="flex flex-col gap-1 sm:w-auto">
          <label for="range-from" class="text-xs font-medium text-[var(--muted)]">From</label>
          <input id="range-from" type="datetime-local" x-model="customFrom"
            class="h-10 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 text-xs text-[var(--text)] outline-none focus:border-[var(--accent)]">
        </div>
        <div class="flex flex-col gap-1 sm:w-auto">
          <label for="range-to" class="text-xs font-medium text-[var(--muted)]">To</label>
          <input id="range-to" type="datetime-local" x-model="customTo"
            class="h-10 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 text-xs text-[var(--text)] outline-none focus:border-[var(--accent)]">
        </div>
        <button type="button" @click="applyCustomRange()"
          class="inline-flex h-10 items-center justify-center rounded-xl bg-[var(--accent)] px-4 text-xs font-medium text-white transition hover:bg-[var(--accent-hover)]">Apply</button>
        <span class="rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]" x-show="rangeError" x-text="rangeError"></span>
      </section>

      <div class="rounded-2xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-4 py-3 text-xs text-[var(--danger)]" x-show="fetchError" x-cloak x-text="fetchError"></div>
      <div class="text-xs text-[var(--muted)]" x-show="collectingHint" x-cloak x-text="collectingHint"></div>

      <section class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div class="text-xs font-medium text-[var(--muted)]">Host Memory</div>
          <div class="mt-1.5 text-lg font-semibold tracking-tight" x-text="fmtMemPair(snapshot?.host)"></div>
          <div class="mt-0.5 text-xs text-[var(--muted)]" x-text="snapshot?.host ? snapshot.host.memory_percent + '% used' : '—'"></div>
        </article>
        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div class="text-xs font-medium text-[var(--muted)]">Host Disk</div>
          <div class="mt-1.5 text-lg font-semibold tracking-tight" x-text="fmtDiskPair(snapshot?.host)"></div>
          <div class="mt-0.5 text-xs text-[var(--muted)]" x-text="snapshot?.host ? snapshot.host.disk_percent + '% used' : '—'"></div>
        </article>
        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div class="text-xs font-medium text-[var(--muted)]">Load Average (1m / 5m / 15m)</div>
          <div class="mt-1.5 text-lg font-semibold tracking-tight" x-text="fmtLoad(snapshot?.host)"></div>
          <div class="mt-0.5 text-xs text-[var(--muted)]" x-text="snapshot?.host ? 'Uptime ' + fmtUptime(snapshot.host.uptime_sec) : '—'"></div>
        </article>
        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div class="text-xs font-medium text-[var(--muted)]">Containers</div>
          <div class="mt-1.5 text-lg font-semibold tracking-tight" x-text="fmtContainersCount()"></div>
          <div class="mt-0.5 text-xs text-[var(--muted)]" x-text="fmtContainersRam()"></div>
        </article>
        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div class="text-xs font-medium text-[var(--muted)]">OpenRouter</div>
          <div class="mt-1.5 text-lg font-semibold tracking-tight" x-text="fmtOpenRouterUsage()"></div>
          <div class="mt-0.5 text-xs text-[var(--muted)]" x-text="fmtOpenRouterSub()"></div>
        </article>
        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div class="text-xs font-medium text-[var(--muted)]">LLM Usage (Selected Range)</div>
          <div class="mt-1.5 text-lg font-semibold tracking-tight" x-text="fmtUsd(llmTotals.cost)"></div>
          <div class="mt-0.5 text-xs text-[var(--muted)]" x-text="llmTotals.requests + ' req · ' + llmTotals.tokens + ' tokens'"></div>
        </article>
        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:col-span-2">
          <div class="text-xs font-medium text-[var(--muted)]">Secret Events (Selected Range)</div>
          <div class="mt-1.5 text-lg font-semibold tracking-tight" x-text="secretCounts.rotations + ' rotated'"></div>
          <div class="mt-0.5 text-xs text-[var(--muted)]" x-text="secretCounts.failures + ' failed / lockouts'"></div>
        </article>
      </section>

      <div class="rounded-2xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-4 py-3 text-xs text-[var(--danger)]" x-show="snapshot?.deployer_error" x-cloak x-text="'Deployer: ' + snapshot?.deployer_error"></div>
      <div class="rounded-2xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-4 py-3 text-xs text-[var(--danger)]" x-show="snapshot?.openrouter_error" x-cloak x-text="'OpenRouter: ' + snapshot?.openrouter_error"></div>

      <section class="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div class="mb-3 flex items-center justify-between gap-2">
            <strong class="text-sm font-semibold">Host Memory (MB)</strong>
            <span class="text-xs text-[var(--muted)]" x-text="hostSeries.length + ' pts'"></span>
          </div>
          <div class="relative h-56 w-full">
            <canvas id="chart-mem"></canvas>
            <div class="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-[var(--muted)]" x-show="hostSeries.length === 0">No host memory samples in this range yet</div>
          </div>
        </article>

        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div class="mb-3 flex items-center justify-between gap-2">
            <strong class="text-sm font-semibold">Host Load Average</strong>
            <span class="text-xs text-[var(--muted)]" x-text="bucketLabel"></span>
          </div>
          <div class="relative h-56 w-full">
            <canvas id="chart-load"></canvas>
            <div class="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-[var(--muted)]" x-show="hostSeries.length === 0">No load samples in this range yet</div>
          </div>
        </article>

        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div class="mb-3 flex items-center justify-between gap-2">
            <strong class="text-sm font-semibold">Host Disk (GB)</strong>
            <span class="text-xs text-[var(--muted)]" x-text="snapshot?.host ? snapshot.host.disk_used_gb + ' / ' + snapshot.host.disk_total_gb + ' GB' : ''"></span>
          </div>
          <div class="relative h-56 w-full">
            <canvas id="chart-disk"></canvas>
            <div class="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-[var(--muted)]" x-show="hostSeries.length === 0">No disk samples in this range yet</div>
          </div>
        </article>

        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <strong class="text-sm font-semibold">Containers</strong>
            <div class="flex items-center gap-1">
              <button type="button" class="inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium transition"
                :class="containerMetric === 'cpu' ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)]'"
                @click="containerMetric = 'cpu'; renderCharts()">CPU %</button>
              <button type="button" class="inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium transition"
                :class="containerMetric === 'mem' ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)]'"
                @click="containerMetric = 'mem'; renderCharts()">RAM MB</button>
            </div>
          </div>
          <div class="relative h-56 w-full">
            <canvas id="chart-containers"></canvas>
            <div class="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-[var(--muted)]" x-show="Object.keys(containerSeries).length === 0">No container samples in this range yet</div>
          </div>
        </article>

        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:col-span-2">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <strong class="text-sm font-semibold">LLM Usage</strong>
            <div class="flex items-center gap-1">
              <button type="button" class="inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium transition"
                :class="llmMetric === 'cost' ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)]'"
                @click="llmMetric = 'cost'; renderCharts()">Spend USD</button>
              <button type="button" class="inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium transition"
                :class="llmMetric === 'requests' ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)]'"
                @click="llmMetric = 'requests'; renderCharts()">Requests</button>
            </div>
          </div>
          <div class="relative h-56 w-full">
            <canvas id="chart-llm"></canvas>
            <div class="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-[var(--muted)]" x-show="llmSeries.length === 0">No LLM usage recorded in this range</div>
          </div>
        </article>
      </section>

      <section class="grid grid-cols-1 gap-4">
        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <strong class="mb-3 block text-sm font-semibold">Containers</strong>
          <div class="overflow-x-auto">
            <table class="w-full min-w-[560px] border-collapse text-left text-xs">
              <thead>
                <tr class="border-b border-[var(--border)] text-[var(--muted)]">
                  <th class="py-2 pr-3 font-medium">App</th>
                  <th class="py-2 pr-3 font-medium">State</th>
                  <th class="py-2 pr-3 font-medium">CPU %</th>
                  <th class="py-2 pr-3 font-medium">Memory</th>
                  <th class="py-2 pr-3 font-medium">PIDs</th>
                  <th class="py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                <template x-if="!snapshot?.containers || snapshot.containers.length === 0">
                  <tr><td colspan="6" class="py-4 text-[var(--muted)]">No managed sub-app containers running.</td></tr>
                </template>
                <template x-for="c in (snapshot?.containers || [])" :key="c.container">
                  <tr class="border-b border-[var(--border)]/60">
                    <td class="py-2.5 pr-3 font-medium" x-text="c.app"></td>
                    <td class="py-2.5 pr-3"><span class="inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium" :class="c.state === 'running' ? 'bg-[var(--ok-soft)] text-[var(--ok)]' : 'bg-[var(--surface-2)] text-[var(--muted)]'" x-text="c.state"></span></td>
                    <td class="py-2.5 pr-3 font-mono" x-text="Number(c.cpu_percent || 0).toFixed(2) + '%'"></td>
                    <td class="py-2.5 pr-3 font-mono" x-text="Number(c.memory_mb || 0).toFixed(1) + ' / ' + Number(c.memory_limit_mb || 0).toFixed(0) + ' MB'"></td>
                    <td class="py-2.5 pr-3 font-mono" x-text="c.pids ?? 0"></td>
                    <td class="py-2.5">
                      <div class="flex items-center gap-1.5">
                        <form method="post" :action="'/api/apps/' + encodeURIComponent(c.app) + '/restart'" class="m-0">
                          <button class="inline-flex h-8 items-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 text-xs hover:bg-[var(--surface-hover)]" type="submit">Restart</button>
                        </form>
                        <form method="post" :action="'/api/apps/' + encodeURIComponent(c.app) + '/stop'" class="m-0">
                          <button class="inline-flex h-8 items-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 text-xs hover:bg-[var(--surface-hover)]" type="submit">Stop</button>
                        </form>
                      </div>
                    </td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
        </article>

        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <strong class="mb-3 block text-sm font-semibold">LLM Spend by App (Selected Range)</strong>
          <div class="overflow-x-auto">
            <table class="w-full min-w-[480px] border-collapse text-left text-xs">
              <thead>
                <tr class="border-b border-[var(--border)] text-[var(--muted)]">
                  <th class="py-2 pr-3 font-medium">App</th>
                  <th class="py-2 pr-3 font-medium">Requests</th>
                  <th class="py-2 pr-3 font-medium">Prompt Tok</th>
                  <th class="py-2 pr-3 font-medium">Completion Tok</th>
                  <th class="py-2 font-medium">Cost USD</th>
                </tr>
              </thead>
              <tbody>
                <template x-if="llmUsage.length === 0">
                  <tr><td colspan="5" class="py-4 text-[var(--muted)]">No LLM calls in this range.</td></tr>
                </template>
                <template x-for="row in llmUsage" :key="row.app_name">
                  <tr class="border-b border-[var(--border)]/60">
                    <td class="py-2.5 pr-3 font-medium" x-text="row.app_name"></td>
                    <td class="py-2.5 pr-3 font-mono" x-text="row.requests"></td>
                    <td class="py-2.5 pr-3 font-mono" x-text="Number(row.prompt_tokens || 0).toLocaleString()"></td>
                    <td class="py-2.5 pr-3 font-mono" x-text="Number(row.completion_tokens || 0).toLocaleString()"></td>
                    <td class="py-2.5 font-mono" x-text="fmtUsd(row.cost_usd)"></td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
        </article>

        <article class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <strong class="mb-3 block text-sm font-semibold">Secret Rotation Changelog (Selected Range)</strong>
          <div class="overflow-x-auto">
            <table class="w-full min-w-[540px] border-collapse text-left text-xs">
              <thead>
                <tr class="border-b border-[var(--border)] text-[var(--muted)]">
                  <th class="py-2 pr-3 font-medium">Timestamp</th>
                  <th class="py-2 pr-3 font-medium">Event</th>
                  <th class="py-2 pr-3 font-medium">Secret ID</th>
                  <th class="py-2 pr-3 font-medium">Fingerprint</th>
                  <th class="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                <template x-if="secretEvents.length === 0">
                  <tr><td colspan="5" class="py-4 text-[var(--muted)]">No secret rotation or admin events in this range.</td></tr>
                </template>
                <template x-for="ev in secretEvents" :key="ev.event_id">
                  <tr class="border-b border-[var(--border)]/60">
                    <td class="py-2.5 pr-3 text-[var(--muted)]" x-text="new Date(ev.ts).toLocaleString()"></td>
                    <td class="py-2.5 pr-3"><span class="inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium" :class="ev.event === 'secret_rotated' ? 'bg-[var(--ok-soft)] text-[var(--ok)]' : 'bg-[var(--surface-2)] text-[var(--muted)]'" x-text="ev.event"></span></td>
                    <td class="py-2.5 pr-3 font-mono" x-text="ev.secret_id || '—'"></td>
                    <td class="py-2.5 pr-3 font-mono text-[11px]" x-text="ev.fingerprint || '—'"></td>
                    <td class="py-2.5" x-text="ev.status || '—'"></td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
        </article>
      </section>
    </div>
  </main>

  <script>
    function metricsDashboard() {
      const PALETTE = ["#f97316", "#a855f7", "#fbbf24", "#ec4899", "#3fb950", "#06b6d4", "#f87171"];
      const charts = {};
      let activeAbort = null;
      let pollTimer = null;
      let agoTimer = null;

      function toLocalInput(ms) {
        const d = new Date(ms);
        const pad = (n) => String(n).padStart(2, "0");
        return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
      }

      function cssVar(name, fallback) {
        const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        return v || fallback;
      }

      return {
        presets: ["15m", "1h", "6h", "24h", "7d", "30d"],
        mode: "relative",
        rangeKey: "1h",
        showCustom: false,
        customFrom: "",
        customTo: "",
        rangeError: "",
        fetchError: "",
        autoRefresh: false,
        intervalSec: 30,
        loading: false,
        lastUpdatedAt: 0,
        lastUpdatedLabel: "Never updated",
        lastUpdatedExact: "",
        snapshot: null,
        history: null,
        hostSeries: [],
        containerSeries: {},
        llmSeries: [],
        llmUsage: [],
        secretEvents: [],
        bucketSec: 30,
        containerMetric: "cpu",
        llmMetric: "cost",
        get secretCounts() {
          let rotations = 0, failures = 0;
          for (const ev of this.secretEvents) {
            if (ev.event === "secret_rotated") rotations++;
            else failures++;
          }
          return { rotations, failures };
        },
        get bucketLabel() {
          return this.bucketSec >= 3600 ? (this.bucketSec / 3600) + "h buckets" : this.bucketSec >= 60 ? (this.bucketSec / 60) + "m buckets" : this.bucketSec + "s buckets";
        },
        get collectingHint() {
          const since = this.history?.collecting_since;
          if (!since) return "";
          return "Collecting history since " + new Date(since).toLocaleString();
        },
        get llmTotals() {
          let requests = 0, tokens = 0, cost = 0;
          for (const r of this.llmUsage) {
            requests += Number(r.requests || 0);
            tokens += Number(r.prompt_tokens || 0) + Number(r.completion_tokens || 0);
            cost += Number(r.cost_usd || 0);
          }
          return { requests, tokens: tokens.toLocaleString(), cost };
        },
        init() {
          try {
            const savedAuto = localStorage.getItem("sunday_metrics_auto");
            const savedInterval = Number(localStorage.getItem("sunday_metrics_interval") || "30");
            if (savedAuto === "1") this.autoRefresh = true;
            if ([5, 15, 30, 60].includes(savedInterval)) this.intervalSec = savedInterval;
          } catch {}

          const sp = new URLSearchParams(location.search);
          const from = sp.get("from");
          const to = sp.get("to");
          const r = sp.get("range");
          if (from && to && Number.isFinite(Date.parse(from)) && Number.isFinite(Date.parse(to))) {
            this.mode = "absolute";
            this.customFrom = toLocalInput(Date.parse(from));
            this.customTo = toLocalInput(Date.parse(to));
            this.showCustom = true;
          } else if (r && this.presets.includes(r)) {
            this.rangeKey = r;
          } else {
            this.customFrom = toLocalInput(Date.now() - 3600_000);
            this.customTo = toLocalInput(Date.now());
          }

          document.addEventListener("visibilitychange", () => this.resetPoller());
          window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => this.renderCharts());
          window.addEventListener("sunday:theme-changed", () => this.renderCharts());

          agoTimer = setInterval(() => this.updateAgoLabel(), 1000);
          this.refreshNow();
          this.resetPoller();
        },
        saveAutoPrefs() {
          try {
            localStorage.setItem("sunday_metrics_auto", this.autoRefresh ? "1" : "0");
            localStorage.setItem("sunday_metrics_interval", String(this.intervalSec));
          } catch {}
          this.resetPoller();
        },
        resetPoller() {
          if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
          if (this.autoRefresh && this.mode === "relative" && document.visibilityState === "visible") {
            pollTimer = setInterval(() => this.refreshNow(), this.intervalSec * 1000);
          }
        },
        buildQuery() {
          if (this.mode === "absolute") {
            const f = Date.parse(this.customFrom);
            const t = Date.parse(this.customTo);
            if (Number.isFinite(f) && Number.isFinite(t)) {
              return "from=" + encodeURIComponent(new Date(f).toISOString()) + "&to=" + encodeURIComponent(new Date(t).toISOString());
            }
          }
          return "range=" + encodeURIComponent(this.rangeKey);
        },
        syncUrl() {
          history.replaceState(null, "", "/metrics?" + this.buildQuery());
        },
        selectPreset(key) {
          this.mode = "relative";
          this.rangeKey = key;
          this.showCustom = false;
          this.rangeError = "";
          this.syncUrl();
          this.resetPoller();
          this.refreshNow();
        },
        toggleCustom() {
          this.showCustom = !this.showCustom;
          if (!this.customFrom || !this.customTo) {
            this.customFrom = toLocalInput(Date.now() - 3600_000);
            this.customTo = toLocalInput(Date.now());
          }
        },
        applyCustomRange() {
          const f = Date.parse(this.customFrom);
          const t = Date.parse(this.customTo);
          if (!Number.isFinite(f) || !Number.isFinite(t)) {
            this.rangeError = "Enter valid start and end timestamps.";
            return;
          }
          if (f >= t) {
            this.rangeError = "From must be earlier than To.";
            return;
          }
          if (t - f > 30 * 24 * 60 * 60_000) {
            this.rangeError = "Range cannot exceed 30 days.";
            return;
          }
          this.rangeError = "";
          this.mode = "absolute";
          this.syncUrl();
          this.resetPoller();
          this.refreshNow();
        },
        async refreshNow() {
          if (activeAbort) activeAbort.abort();
          activeAbort = new AbortController();
          const signal = activeAbort.signal;
          const q = this.buildQuery();
          this.loading = true;
          this.fetchError = "";
          try {
            const [snapRes, histRes] = await Promise.all([
              fetch("/api/metrics?" + q, { signal }),
              fetch("/api/metrics/history?" + q, { signal }),
            ]);
            if (!snapRes.ok || !histRes.ok) {
              throw new Error("Metrics fetch failed (" + snapRes.status + "/" + histRes.status + ")");
            }
            const [snap, hist] = await Promise.all([snapRes.json(), histRes.json()]);
            this.snapshot = snap;
            this.history = hist;
            this.hostSeries = hist.host_series || [];
            this.containerSeries = hist.container_series || {};
            this.llmSeries = hist.llm_series || [];
            this.llmUsage = snap.llm_usage || [];
            this.secretEvents = hist.secret_events || [];
            this.bucketSec = hist.bucket_sec || 30;
            this.lastUpdatedAt = Date.now();
            const d = new Date(this.lastUpdatedAt);
            this.lastUpdatedExact = d.toLocaleString() + " (" + d.toISOString() + ")";
            this.updateAgoLabel();
            this.$nextTick(() => this.renderCharts());
          } catch (err) {
            if (err && err.name === "AbortError") return;
            this.fetchError = err instanceof Error ? err.message : String(err);
          } finally {
            if (activeAbort && activeAbort.signal === signal) {
              this.loading = false;
              activeAbort = null;
            }
          }
        },
        updateAgoLabel() {
          if (!this.lastUpdatedAt) return;
          const sec = Math.max(0, Math.floor((Date.now() - this.lastUpdatedAt) / 1000));
          this.lastUpdatedLabel = sec < 5 ? "Updated just now" : sec < 60 ? "Updated " + sec + "s ago" : "Updated " + Math.floor(sec / 60) + "m ago";
        },
        fmtTime(ts) {
          const d = new Date(ts);
          const spanMs = this.history ? (Date.parse(this.history.range.to) - Date.parse(this.history.range.from)) : 3600_000;
          if (spanMs <= 2 * 3600_000) return d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
          if (spanMs <= 24 * 3600_000) return d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit" });
          return d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit" });
        },
        fmtMemPair(h) {
          if (!h) return "—";
          return (h.memory_used_mb / 1024).toFixed(2) + " / " + (h.memory_total_mb / 1024).toFixed(2) + " GiB";
        },
        fmtDiskPair(h) {
          if (!h) return "—";
          return Number(h.disk_used_gb).toFixed(1) + " / " + Number(h.disk_total_gb).toFixed(1) + " GB";
        },
        fmtLoad(h) {
          if (!h || !Array.isArray(h.loadavg)) return "—";
          return h.loadavg.map((x) => Number(x || 0).toFixed(2)).join(" / ");
        },
        fmtUptime(sec) {
          const s = Number(sec || 0);
          const d = Math.floor(s / 86400);
          const h = Math.floor((s % 86400) / 3600);
          const m = Math.floor((s % 3600) / 60);
          return d > 0 ? d + "d " + h + "h" : h + "h " + m + "m";
        },
        fmtContainersCount() {
          const list = this.snapshot?.containers || [];
          const running = list.filter((c) => c.state === "running").length;
          return running + " / " + list.length + " running";
        },
        fmtContainersRam() {
          const list = this.snapshot?.containers || [];
          const totalMb = list.reduce((acc, c) => acc + Number(c.memory_mb || 0), 0);
          return totalMb.toFixed(1) + " MB total RAM";
        },
        fmtUsd(v) {
          return "$" + Number(v || 0).toFixed(6);
        },
        fmtOpenRouterUsage() {
          const d = this.snapshot?.openrouter?.data;
          if (!d) return "unavailable";
          return typeof d.usage === "number" ? this.fmtUsd(d.usage) : "—";
        },
        fmtOpenRouterSub() {
          const d = this.snapshot?.openrouter?.data;
          if (!d) return this.snapshot?.openrouter_error ? "check sentinel/key" : "no data";
          return typeof d.limit_remaining === "number" ? "Remaining " + this.fmtUsd(d.limit_remaining) : "No spend cap set";
        },
        upsertChart(id, type, labels, datasets, yTitle) {
          if (!window.Chart) return;
          const el = document.getElementById(id);
          if (!el) return;
          const textColor = cssVar("--text", "#e6e9f0");
          const mutedColor = cssVar("--muted", "#9aa3b5");
          const borderColor = cssVar("--border", "#2a2f3d");

          if (charts[id]) charts[id].destroy();
          charts[id] = new window.Chart(el, {
            type,
            data: { labels, datasets },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              animation: false,
              interaction: { mode: "index", intersect: false },
              plugins: {
                legend: { labels: { color: textColor, boxWidth: 12 } },
                tooltip: { enabled: true },
              },
              scales: {
                x: { ticks: { color: mutedColor, maxTicksLimit: 8 }, grid: { color: borderColor } },
                y: {
                  beginAtZero: true,
                  title: { display: Boolean(yTitle), text: yTitle, color: mutedColor },
                  ticks: { color: mutedColor },
                  grid: { color: borderColor },
                },
              },
            },
          });
        },
        renderCharts() {
          if (!window.Chart) return;
          const accent = cssVar("--accent", "#4f8cff");
          const hostLabels = this.hostSeries.map((p) => this.fmtTime(p.ts));

          this.upsertChart("chart-mem", "line", hostLabels, [
            { label: "Used MB", data: this.hostSeries.map((p) => p.mem_used_mb), borderColor: accent, backgroundColor: accent + "22", fill: true, tension: 0.2, pointRadius: 1 },
            { label: "Total MB", data: this.hostSeries.map((p) => p.mem_total_mb), borderColor: "#9aa3b5", borderDash: [5, 4], fill: false, pointRadius: 0 },
          ], "MB");

          this.upsertChart("chart-load", "line", hostLabels, [
            { label: "1m", data: this.hostSeries.map((p) => p.load_1m), borderColor: accent, tension: 0.2, pointRadius: 1 },
            { label: "5m", data: this.hostSeries.map((p) => p.load_5m), borderColor: "#3fb950", tension: 0.2, pointRadius: 1 },
            { label: "15m", data: this.hostSeries.map((p) => p.load_15m), borderColor: "#f59e0b", tension: 0.2, pointRadius: 1 },
          ], "load");

          this.upsertChart("chart-disk", "line", hostLabels, [
            { label: "Used GB", data: this.hostSeries.map((p) => p.disk_used_gb), borderColor: "#3fb950", backgroundColor: "#3fb95022", fill: true, tension: 0.2, pointRadius: 1 },
            { label: "Total GB", data: this.hostSeries.map((p) => p.disk_total_gb), borderColor: "#9aa3b5", borderDash: [5, 4], fill: false, pointRadius: 0 },
          ], "GB");

          const cApps = Object.keys(this.containerSeries).sort();
          const cTsSet = new Set();
          for (const app of cApps) {
            for (const p of this.containerSeries[app]) cTsSet.add(p.ts);
          }
          const cTs = Array.from(cTsSet).sort((a, b) => a - b);
          const cDatasets = cApps.map((app, i) => {
            const byTs = new Map(this.containerSeries[app].map((p) => [p.ts, p]));
            return {
              label: app,
              data: cTs.map((t) => {
                const p = byTs.get(t);
                if (!p) return null;
                return this.containerMetric === "cpu" ? p.cpu_percent : p.memory_mb;
              }),
              borderColor: PALETTE[i % PALETTE.length],
              tension: 0.2,
              pointRadius: 1,
              spanGaps: true,
            };
          });
          this.upsertChart(
            "chart-containers",
            "line",
            cTs.map((t) => this.fmtTime(t)),
            cDatasets,
            this.containerMetric === "cpu" ? "%" : "MB",
          );

          const llmLabels = this.llmSeries.map((p) => this.fmtTime(p.ts));
          this.upsertChart("chart-llm", "bar", llmLabels, [
            {
              label: this.llmMetric === "cost" ? "Cost USD" : "Requests",
              data: this.llmSeries.map((p) => (this.llmMetric === "cost" ? p.cost_usd : p.requests)),
              backgroundColor: accent,
            },
          ], this.llmMetric === "cost" ? "USD" : "req");
        },
      };
    }
  </script>`,
    {
      headExtra: `<script defer src="https://cdn.jsdelivr.net/npm/chart.js@4.4.8/dist/chart.umd.min.js"></script>`,
    },
  );
}
