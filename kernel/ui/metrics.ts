import type { AppRegistry } from "../core/registry/index.js";

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderMetricsPage(opts: { username: string; registry: AppRegistry }): string {
  const registeredApps = Object.keys(opts.registry.apps);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Metrics · sunday</title>
  <link rel="stylesheet" href="/static/app.css">
  <script defer src="https://cdn.jsdelivr.net/npm/chart.js@4.4.8/dist/chart.umd.min.js"></script>
  <script defer src="https://unpkg.com/alpinejs@3.14.8/dist/cdn.min.js"></script>
  <script>
    (function(){
      var key="theme", store=localStorage.getItem(key), sys=window.matchMedia("(prefers-color-scheme: dark)").matches;
      var want = store ? store === "dark" : sys;
      if(want) document.documentElement.setAttribute("data-theme","dark");
      else document.documentElement.removeAttribute("data-theme");
      window.addEventListener("storage", function(e){ if(e.key===key){ if(e.newValue==="dark") document.documentElement.setAttribute("data-theme","dark"); else document.documentElement.removeAttribute("data-theme");} });
      document.addEventListener("click", function(ev){ var b=ev.target.closest("[data-theme-toggle]"); if(!b)return; var isDark=document.documentElement.getAttribute("data-theme")==="dark"; if(isDark){document.documentElement.removeAttribute("data-theme");localStorage.setItem(key,"light");}else{document.documentElement.setAttribute("data-theme","dark");localStorage.setItem(key,"dark");} });
    })();
  </script>
</head>
<body>
  <header class="topbar">
    <div style="display:flex;gap:1rem;align-items:center">
      <a href="/"><strong>sunday</strong></a>
      <span class="tile-meta">/metrics</span>
    </div>
    <nav>
      <a href="/chat" class="btn btn-sm">Chat</a>
      <span class="tile-meta">${esc(opts.username)}</span>
      <div class="theme-toggle"><button type="button" data-theme-toggle>🌓</button></div>
      <form method="post" action="/logout"><button class="btn btn-sm" type="submit">Logout</button></form>
    </nav>
  </header>

  <main class="container metrics-container" x-data='metricsDashboard(${JSON.stringify(registeredApps)})' x-init="init()">
    <section class="metrics-toolbar">
      <div class="seg-group" role="group" aria-label="Relative time range">
        <template x-for="key in presets" :key="key">
          <button
            type="button"
            class="btn btn-sm"
            :class="mode === 'relative' && rangeKey === key ? 'btn-primary' : ''"
            @click="selectPreset(key)"
            x-text="key"
          ></button>
        </template>
        <button
          type="button"
          class="btn btn-sm"
          :class="showCustom || mode === 'absolute' ? 'btn-primary' : ''"
          @click="toggleCustom()"
        >Custom</button>
      </div>

      <div class="toolbar-right">
        <label class="toggle-label" :title="mode === 'absolute' ? 'Auto-refresh paused for fixed absolute range' : 'Auto-refresh metrics'">
          <input type="checkbox" x-model="autoRefresh" :disabled="mode === 'absolute'" @change="saveAutoPrefs()">
          <span>Auto</span>
        </label>
        <select x-model.number="intervalSec" @change="saveAutoPrefs()" aria-label="Refresh interval">
          <option value="5">5s</option>
          <option value="15">15s</option>
          <option value="30">30s</option>
          <option value="60">60s</option>
        </select>
        <button type="button" class="btn btn-sm btn-primary" :disabled="loading" @click="refreshNow()">
          <span :class="loading ? 'spin' : ''" style="display:inline-block">↻</span>
          <span x-text="loading ? 'Refreshing' : 'Refresh'"></span>
        </button>
        <span class="tile-meta" :title="lastUpdatedExact" x-text="lastUpdatedLabel"></span>
      </div>
    </section>

    <section class="custom-range" x-show="showCustom" x-cloak>
      <div class="field-inline">
        <label for="range-from">From</label>
        <input id="range-from" type="datetime-local" x-model="customFrom">
      </div>
      <div class="field-inline">
        <label for="range-to">To</label>
        <input id="range-to" type="datetime-local" x-model="customTo">
      </div>
      <button type="button" class="btn btn-sm btn-primary" @click="applyCustomRange()">Apply</button>
      <span class="error-banner" x-show="rangeError" x-text="rangeError"></span>
    </section>

    <div class="error-banner" x-show="fetchError" x-text="fetchError" style="margin-top:0.75rem"></div>
    <div class="tile-meta" x-show="collectingHint" x-text="collectingHint" style="margin-top:0.5rem"></div>

    <section class="kpi-grid">
      <article class="tile kpi-card">
        <div class="tile-meta">Host Memory</div>
        <div class="kpi-value" x-text="fmtMemPair(snapshot?.host)"></div>
        <div class="tile-meta" x-text="snapshot?.host ? snapshot.host.memory_percent + '% used' : '—'"></div>
      </article>
      <article class="tile kpi-card">
        <div class="tile-meta">Host Disk</div>
        <div class="kpi-value" x-text="fmtDiskPair(snapshot?.host)"></div>
        <div class="tile-meta" x-text="snapshot?.host ? snapshot.host.disk_percent + '% used' : '—'"></div>
      </article>
      <article class="tile kpi-card">
        <div class="tile-meta">Load Average (1m / 5m / 15m)</div>
        <div class="kpi-value" x-text="fmtLoad(snapshot?.host)"></div>
        <div class="tile-meta" x-text="snapshot?.host ? 'Uptime ' + fmtUptime(snapshot.host.uptime_sec) : '—'"></div>
      </article>
      <article class="tile kpi-card">
        <div class="tile-meta">Containers</div>
        <div class="kpi-value" x-text="fmtContainersCount()"></div>
        <div class="tile-meta" x-text="fmtContainersRam()"></div>
      </article>
      <article class="tile kpi-card">
        <div class="tile-meta">OpenRouter</div>
        <div class="kpi-value" x-text="fmtOpenRouterUsage()"></div>
        <div class="tile-meta" x-text="fmtOpenRouterSub()"></div>
      </article>
      <article class="tile kpi-card">
        <div class="tile-meta">LLM Usage (Selected Range)</div>
        <div class="kpi-value" x-text="fmtUsd(llmTotals.cost)"></div>
        <div class="tile-meta" x-text="llmTotals.requests + ' req · ' + llmTotals.tokens + ' tokens'"></div>
      </article>
      <article class="tile kpi-card">
        <div class="tile-meta">Secret Events (Selected Range)</div>
        <div class="kpi-value" x-text="secretCounts.rotations + ' rotated'"></div>
        <div class="tile-meta" x-text="secretCounts.failures + ' failed / lockouts'"></div>
      </article>
    </section>

    <div class="error-banner" x-show="snapshot?.deployer_error" x-text="'Deployer: ' + snapshot?.deployer_error" style="margin-top:0.75rem"></div>
    <div class="error-banner" x-show="snapshot?.openrouter_error" x-text="'OpenRouter: ' + snapshot?.openrouter_error" style="margin-top:0.25rem"></div>

    <section class="chart-grid">
      <article class="tile chart-card">
        <div class="chart-head">
          <strong>Host Memory (MB)</strong>
          <span class="tile-meta" x-text="hostSeries.length + ' pts'"></span>
        </div>
        <div class="chart-wrap">
          <canvas id="chart-mem"></canvas>
          <div class="chart-empty" x-show="hostSeries.length === 0">No host memory samples in this range yet</div>
        </div>
      </article>

      <article class="tile chart-card">
        <div class="chart-head">
          <strong>Host Load Average</strong>
          <span class="tile-meta" x-text="bucketLabel"></span>
        </div>
        <div class="chart-wrap">
          <canvas id="chart-load"></canvas>
          <div class="chart-empty" x-show="hostSeries.length === 0">No load samples in this range yet</div>
        </div>
      </article>

      <article class="tile chart-card">
        <div class="chart-head">
          <strong>Host Disk (GB)</strong>
          <span class="tile-meta" x-text="snapshot?.host ? snapshot.host.disk_used_gb + ' / ' + snapshot.host.disk_total_gb + ' GB' : ''"></span>
        </div>
        <div class="chart-wrap">
          <canvas id="chart-disk"></canvas>
          <div class="chart-empty" x-show="hostSeries.length === 0">No disk samples in this range yet</div>
        </div>
      </article>

      <article class="tile chart-card">
        <div class="chart-head">
          <strong>Containers</strong>
          <div class="seg-group">
            <button type="button" class="btn btn-sm" :class="containerMetric === 'cpu' ? 'btn-primary' : ''" @click="containerMetric = 'cpu'; renderCharts()">CPU %</button>
            <button type="button" class="btn btn-sm" :class="containerMetric === 'mem' ? 'btn-primary' : ''" @click="containerMetric = 'mem'; renderCharts()">RAM MB</button>
          </div>
        </div>
        <div class="chart-wrap">
          <canvas id="chart-containers"></canvas>
          <div class="chart-empty" x-show="Object.keys(containerSeries).length === 0">No container samples in this range yet</div>
        </div>
      </article>

      <article class="tile chart-card chart-card-wide">
        <div class="chart-head">
          <strong>LLM Usage</strong>
          <div class="seg-group">
            <button type="button" class="btn btn-sm" :class="llmMetric === 'cost' ? 'btn-primary' : ''" @click="llmMetric = 'cost'; renderCharts()">Spend USD</button>
            <button type="button" class="btn btn-sm" :class="llmMetric === 'requests' ? 'btn-primary' : ''" @click="llmMetric = 'requests'; renderCharts()">Requests</button>
          </div>
        </div>
        <div class="chart-wrap">
          <canvas id="chart-llm"></canvas>
          <div class="chart-empty" x-show="llmSeries.length === 0">No LLM usage recorded in this range</div>
        </div>
      </article>
    </section>

    <section class="tables-grid">
      <article class="tile">
        <strong>Containers</strong>
        <div class="table-scroll">
          <table class="metrics-table">
            <thead>
              <tr>
                <th>App</th>
                <th>State</th>
                <th>CPU %</th>
                <th>Memory</th>
                <th>PIDs</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              <template x-if="!snapshot?.containers || snapshot.containers.length === 0">
                <tr><td colspan="6" class="tile-meta">No managed sub-app containers running.</td></tr>
              </template>
              <template x-for="c in (snapshot?.containers || [])" :key="c.container">
                <tr>
                  <td x-text="c.app"></td>
                  <td><span class="badge" :class="c.state === 'running' ? 'badge-ok' : ''" x-text="c.state"></span></td>
                  <td x-text="Number(c.cpu_percent || 0).toFixed(2) + '%'"></td>
                  <td x-text="Number(c.memory_mb || 0).toFixed(1) + ' / ' + Number(c.memory_limit_mb || 0).toFixed(0) + ' MB'"></td>
                  <td x-text="c.pids ?? 0"></td>
                  <td>
                    <div style="display:flex;gap:0.35rem">
                      <form method="post" :action="'/api/apps/' + encodeURIComponent(c.app) + '/restart'">
                        <button class="btn btn-sm" type="submit">Restart</button>
                      </form>
                      <form method="post" :action="'/api/apps/' + encodeURIComponent(c.app) + '/stop'">
                        <button class="btn btn-sm" type="submit">Stop</button>
                      </form>
                    </div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </article>

      <article class="tile">
        <strong>LLM Spend by App (Selected Range)</strong>
        <div class="table-scroll">
          <table class="metrics-table">
            <thead>
              <tr>
                <th>App</th>
                <th>Requests</th>
                <th>Prompt Tok</th>
                <th>Completion Tok</th>
                <th>Cost USD</th>
              </tr>
            </thead>
            <tbody>
              <template x-if="llmUsage.length === 0">
                <tr><td colspan="5" class="tile-meta">No LLM calls in this range.</td></tr>
              </template>
              <template x-for="row in llmUsage" :key="row.app_name">
                <tr>
                  <td x-text="row.app_name"></td>
                  <td x-text="row.requests"></td>
                  <td x-text="Number(row.prompt_tokens || 0).toLocaleString()"></td>
                  <td x-text="Number(row.completion_tokens || 0).toLocaleString()"></td>
                  <td x-text="fmtUsd(row.cost_usd)"></td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </article>

      <article class="tile">
        <strong>Secret Rotation Changelog (Selected Range)</strong>
        <div class="table-scroll">
          <table class="metrics-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Event</th>
                <th>Secret ID</th>
                <th>Fingerprint</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              <template x-if="secretEvents.length === 0">
                <tr><td colspan="5" class="tile-meta">No secret rotation or admin events in this range.</td></tr>
              </template>
              <template x-for="ev in secretEvents" :key="ev.event_id">
                <tr>
                  <td x-text="new Date(ev.ts).toLocaleString()"></td>
                  <td><span class="badge" :class="ev.event === 'secret_rotated' ? 'badge-ok' : ''" x-text="ev.event"></span></td>
                  <td x-text="ev.secret_id || '—'"></td>
                  <td><code x-text="ev.fingerprint || '—'"></code></td>
                  <td x-text="ev.status || '—'"></td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </article>
    </section>
  </main>

  <script>
    function metricsDashboard() {
      const PALETTE = ["#4f8cff", "#3fb950", "#f59e0b", "#e5534b", "#a855f7", "#06b6d4", "#ec4899"];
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
  </script>
</body>
</html>`;
}
