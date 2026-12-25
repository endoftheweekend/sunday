export function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const THEME_ICON_SUN = `<svg class="theme-icon theme-icon-sun" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>`;

const THEME_ICON_MOON = `<svg class="theme-icon theme-icon-moon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

export function themeToggle(): string {
  return `<div class="theme-toggle"><button type="button" data-theme-toggle aria-pressed="true" aria-label="Switch to light theme">${THEME_ICON_SUN}${THEME_ICON_MOON}</button></div>`;
}

export function layout(title: string, body: string, opts: { headExtra?: string } = {}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)} · sunday</title>
  <link rel="stylesheet" href="/static/app.css">
  ${opts.headExtra ?? ""}
  <script defer src="https://unpkg.com/htmx.org@2.0.4"></script>
  <script defer src="https://unpkg.com/alpinejs@3.14.8/dist/cdn.min.js"></script>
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
</head>
<body>
${body}
</body>
</html>`;
}
