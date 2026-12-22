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
${body}
</body>
</html>`;
}
