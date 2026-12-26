export function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs><linearGradient id="g" x1="4" y1="6" x2="28" y2="24" gradientUnits="userSpaceOnUse"><stop stop-color="#e6b873"/><stop offset=".55" stop-color="#d97757"/><stop offset="1" stop-color="#9c82c9"/></linearGradient></defs><rect width="32" height="32" rx="9" fill="#0e0f12"/><path d="M6.5 19.5a9.5 9.5 0 0 1 19 0Z" fill="url(#g)"/><rect x="4" y="21.5" width="24" height="2.6" rx="1.3" fill="#e5e7eb"/></svg>`;

const FAVICON_DATA_URI = `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}`;

export function brandSpark(size = 24, gradId = "sunday-sun"): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" aria-hidden="true" class="shrink-0">
  <defs>
    <linearGradient id="${gradId}" x1="4" y1="6" x2="28" y2="24" gradientUnits="userSpaceOnUse">
      <stop stop-color="#e6b873"/>
      <stop offset="0.55" stop-color="#d97757"/>
      <stop offset="1" stop-color="#9c82c9"/>
    </linearGradient>
  </defs>
  <path d="M6.5 19.5a9.5 9.5 0 0 1 19 0Z" fill="url(#${gradId})"/>
  <rect x="4" y="21.5" width="24" height="2.4" rx="1.2" fill="currentColor" fill-opacity="0.9"/>
  <rect x="8.5" y="25.8" width="15" height="2" rx="1" fill="currentColor" fill-opacity="0.45"/>
</svg>`;
}

const THEME_ICON_SUN = `<svg class="theme-icon theme-icon-sun" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>`;

const THEME_ICON_MOON = `<svg class="theme-icon theme-icon-moon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

export function themeToggle(): string {
  return `<button type="button" data-theme-toggle aria-pressed="true" aria-label="Switch to light theme" class="theme-toggle inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">${THEME_ICON_SUN}${THEME_ICON_MOON}</button>`;
}

export function topbar(opts: {
  username: string;
  section?: string;
  leadingHtml?: string;
  extraNavHtml?: string;
}): string {
  const sectionHtml = opts.section
    ? `<span class="hidden text-sm text-[var(--muted)] sm:inline">/</span><span class="hidden text-sm font-medium text-[var(--muted)] sm:inline">${esc(opts.section)}</span>`
    : "";
  return `<header class="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-translucent)] px-3 backdrop-blur-md sm:px-5">
    <div class="flex min-w-0 items-center gap-2">
      ${opts.leadingHtml ?? ""}
      <a href="/" class="inline-flex shrink-0 items-center gap-2 rounded-lg px-1 py-1 text-[var(--text)] no-underline transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
        ${brandSpark(22, "tb-spark")}
        <span class="text-[15px] font-semibold tracking-tight">sunday</span>
      </a>
      ${sectionHtml}
    </div>
    <nav class="flex shrink-0 items-center gap-2">
      ${opts.extraNavHtml ?? ""}
      <span class="hidden h-9 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--muted)] md:inline-flex">${esc(opts.username)}</span>
      ${themeToggle()}
      <form method="post" action="/logout" class="m-0">
        <button class="inline-flex h-9 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]" type="submit">Logout</button>
      </form>
    </nav>
  </header>`;
}

export function layout(
  title: string,
  body: string,
  opts: { headExtra?: string; bodyClass?: string } = {},
): string {
  const bodyCls = opts.bodyClass ?? "min-h-[100dvh] bg-[var(--bg)] text-[var(--text)] antialiased";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${esc(title)} · sunday</title>
  <link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URI}">
  <script>
    (function(){
      var key="theme", root=document.documentElement;
      function stored(){ try { return localStorage.getItem(key); } catch(err){ return null; } }
      function resolve(){ var s=stored(); if(s==="light"||s==="dark") return s; return (window.matchMedia&&window.matchMedia("(prefers-color-scheme: light)").matches)?"light":"dark"; }
      function apply(theme){ root.setAttribute("data-theme",theme); }
      function notify(theme){ try { window.dispatchEvent(new CustomEvent("sunday:theme-changed",{detail:{theme:theme}})); } catch(err){} }
      function syncButtons(){
        var dark = root.getAttribute("data-theme")==="dark";
        var buttons = document.querySelectorAll("[data-theme-toggle]");
        for(var i=0;i<buttons.length;i++){
          buttons[i].setAttribute("aria-pressed", dark ? "true" : "false");
          buttons[i].setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
        }
      }
      apply(resolve());
      document.addEventListener("DOMContentLoaded", syncButtons);
      window.addEventListener("storage", function(e){
        if(e.key===key){ var t=(e.newValue==="light"||e.newValue==="dark")?e.newValue:resolve(); apply(t); syncButtons(); notify(t); }
      });
      document.addEventListener("click", function(ev){
        var b = ev.target && ev.target.closest ? ev.target.closest("[data-theme-toggle]") : null;
        if(!b) return;
        var next = root.getAttribute("data-theme")==="dark" ? "light" : "dark";
        try { localStorage.setItem(key,next); } catch(err){}
        apply(next); syncButtons(); notify(next);
      });
      var mql = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;
      if (mql) {
        var onSystem = function(){ if(!stored()){ var t=resolve(); apply(t); syncButtons(); notify(t); } };
        if (mql.addEventListener) mql.addEventListener("change", onSystem);
        else if (mql.addListener) mql.addListener(onSystem);
      }
    })();
  </script>
  <script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>
  <link rel="stylesheet" href="/static/app.css">
  ${opts.headExtra ?? ""}
  <script defer src="https://unpkg.com/htmx.org@2.0.4"></script>
  <script defer src="https://unpkg.com/alpinejs@3.14.8/dist/cdn.min.js"></script>
</head>
<body class="${bodyCls}">
${body}
</body>
</html>`;
}
