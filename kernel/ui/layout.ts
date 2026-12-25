export function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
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
