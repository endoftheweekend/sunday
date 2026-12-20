package main

import (
	"html/template"
	"net/http"
)

type adminPageData struct {
	CSRFToken   string
	User        string
	Notice      string
	NoticeError bool
	Locked      bool
	LockMessage string
	TOTPReady   bool
	Groups      []adminSecretGroup
}

type adminSecretGroup struct {
	Name  string
	Items []adminSecretItem
}

type adminSecretItem struct {
	Spec SecretSpec
	Meta SecretMeta
}

var adminPageTmpl = template.Must(template.New("admin").Parse(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Secrets · sentinel</title>
  <style>
    :root { color-scheme: dark light; --bg:#0f1117; --panel:#171a23; --border:#2a2f3d; --text:#e6e9f0; --muted:#9aa3b5; --accent:#4f8cff; --danger:#e5534b; --ok:#3fb950; }
    @media (prefers-color-scheme: light) { :root { --bg:#f5f7fb; --panel:#ffffff; --border:#d8dee9; --text:#1c2433; --muted:#5a657a; --accent:#2563eb; } }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 0.75rem 1.25rem; background: var(--panel); border-bottom: 1px solid var(--border); }
    main { max-width: 900px; margin: 1.5rem auto; padding: 0 1rem; }
    .notice { padding: 0.75rem 1rem; border-radius: 8px; border: 1px solid var(--ok); margin-bottom: 1rem; background: var(--panel); }
    .notice-err { border-color: var(--danger); color: var(--danger); }
    .group { margin-bottom: 1.5rem; }
    .card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 1rem; margin-bottom: 0.85rem; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; }
    .meta { color: var(--muted); font-size: 0.85rem; }
    .badge { font-size: 0.75rem; padding: 0.12rem 0.5rem; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); }
    .badge-ok { border-color: var(--ok); color: var(--ok); }
    form { margin-top: 0.75rem; display: grid; gap: 0.6rem; }
    label { font-size: 0.85rem; color: var(--muted); display: block; margin-bottom: 0.2rem; }
    input, textarea { width: 100%; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 7px; padding: 0.5rem 0.65rem; font: inherit; }
    button { justify-self: start; background: var(--accent); color: #fff; border: 0; border-radius: 7px; padding: 0.45rem 0.9rem; font: inherit; font-size: 0.9rem; cursor: pointer; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    code { font-size: 0.85em; }
  </style>
</head>
<body>
  <header>
    <strong>sentinel · secrets</strong>
    <span class="meta">write-only · {{.User}}</span>
  </header>
  <main>
    <p class="meta">Values are never returned after saving. Rotations validate before atomic swap and reload without restarting containers.</p>
    {{if not .TOTPReady}}
      <div class="notice notice-err">admin_totp_secret is not configured on this host. Web rotation is disabled until provisioned.</div>
    {{end}}
    {{if .Locked}}
      <div class="notice notice-err">{{.LockMessage}}</div>
    {{end}}
    {{if .Notice}}
      <div class="notice {{if .NoticeError}}notice-err{{end}}">{{.Notice}}</div>
    {{end}}
    {{range .Groups}}
      <section class="group">
        <h2>{{.Name}}</h2>
        {{range .Items}}
          <article class="card">
            <div class="row">
              <strong>{{.Spec.Label}}</strong>
              <span class="badge {{if .Meta.Configured}}badge-ok{{end}}">
                {{if .Meta.Configured}}configured ({{.Meta.Source}}){{else}}missing{{end}}
              </span>
            </div>
            <div class="meta">{{.Spec.Description}}</div>
            <div class="meta" style="margin-top:0.35rem">
              ID: <code>{{.Spec.ID}}</code>
              {{if .Meta.Fingerprint}} · Fingerprint: <code>{{.Meta.Fingerprint}}</code>{{end}}
              {{if .Meta.UpdatedAt}} · Updated: <code>{{.Meta.UpdatedAt}}</code>{{end}}
              {{if .Meta.LastStatus}} · Status: <code>{{.Meta.LastStatus}}</code>{{end}}
            </div>
            {{if .Spec.Rotatable}}
              <form method="post" action="/admin/secrets/{{.Spec.ID}}" autocomplete="off">
                <input type="hidden" name="csrf" value="{{$.CSRFToken}}">
                <div>
                  <label for="val-{{.Spec.ID}}">New value (never echoed)</label>
                  {{if eq .Spec.InputKind "textarea"}}
                    <textarea id="val-{{.Spec.ID}}" name="value" rows="4" placeholder="Enter new value to rotate" autocomplete="off" required></textarea>
                  {{else}}
                    <input id="val-{{.Spec.ID}}" name="value" type="{{.Spec.InputKind}}" placeholder="Enter new value to rotate" autocomplete="off" required>
                  {{end}}
                </div>
                <div style="max-width:220px">
                  <label for="totp-{{.Spec.ID}}">Rotation 2FA Code (TOTP)</label>
                  <input id="totp-{{.Spec.ID}}" name="totp" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="6-digit code" autocomplete="off" required>
                </div>
                <button type="submit" {{if or (not $.TOTPReady) $.Locked}}disabled{{end}}>Validate &amp; Rotate</button>
              </form>
            {{else}}
              <div class="meta" style="margin-top:0.5rem">Host-managed only (not rotatable via web UI).</div>
            {{end}}
          </article>
        {{end}}
      </section>
    {{end}}
  </main>
</body>
</html>`))

func setAdminSecurityHeaders(w http.ResponseWriter) {
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
}
