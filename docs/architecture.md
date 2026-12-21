# System Architecture
Purpose: Defines sibling Docker containers, isolated internal networks, host directory mounts, and kernel code zones for sunday.

## Container Topology (OCI Ampere ARM64)
All services run as sibling containers on the host Docker Engine—no Docker-in-Docker.

| Container | Language / Runtime | Trust Tier | Lifecycle Owner | Exposed Ports |
| :--- | :--- | :--- | :--- | :--- |
| `nginx` | Nginx (Alpine ARM64) | Host-managed | Host (`docker compose` / `sunday-ctl`) | `80`, `443` |
| `sentinel` | Go static binary (`scratch`/`distroless`) | Host-managed | Host only | None |
| `deployer` | Go static binary (`distroless`) | Host-managed | Host only | None |
| `kernel` | TypeScript (Node.js LTS, `node:sqlite`) | Control plane | Host (`sunday-ctl` stop-and-recreate) | None (via `nginx`) |
| `sunday-app-<name>` | TypeScript or Go (polyglot) | Untrusted app | `deployer` (triggered by `kernel` after approval) | None (via `nginx`) |

## Isolated Docker Networks
- **`sunday-edge-net` (bridge):** Attaches `nginx` for public HTTPS ingress.
- **`sunday-apps-net` (`internal: true`):** Attaches `nginx`, `kernel`, and all `sunday-app-*` containers. No direct internet egress.
- **`sunday-egress-net` (`internal: true`):** Attaches **only** `kernel` and `sentinel`. Sub-apps cannot resolve or reach `sentinel`.
- **`sunday-deploy-net` (`internal: true`):** Attaches **only** `kernel` and `deployer`.
- **`sentinel-outbound-net` (bridge):** Attaches **only** `sentinel` for outbound HTTPS to OpenRouter and GitHub.
- **`sentinel-admin-net` (`internal: true`, `172.30.10.0/24`):** Attaches **only** `nginx` and `sentinel` for direct `/admin/secrets` traffic on `:8083`.

## Host Directory & Mount Layout
```text
/etc/sunday/secrets/               # Host-only (chmod 0400); mounted selectively into /run/secrets/*
/srv/sunday/
├── repo/                          # Control repo checkout (host-managed, read-only refs)
├── apps/registry.json             # Deployed app manifest (mounted into kernel & deployer)
├── data/
│   ├── db/kernel.sqlite           # SQLite WAL directory (mounted as /data/db into kernel so -wal/-shm persist)
│   ├── uploads/                   # Multimodal chat uploads (outside web root)
│   ├── backups/                   # Local staging for scheduled hot SQLite snapshots
│   └── apps/<name>/               # Mounted strictly as /storage into sunday-app-<name>
└── workspace/
    ├── templates/                 # Read-only in kernel (sunday-app-template-ts, -go)
    ├── apps/<name>/               # Independent sub-app Git repos (read-write in kernel)
    └── sunday-staging/            # Separate checkout of control repo for feat/* PRs only
```

## Kernel Code Zones
- **Frozen Core (`kernel/core/`):** Auth, JWT/TOTP, `auth_request`, Policy Gate, `sentinel`/`deployer` clients, SQLite session leases. Hard-blocked from agent modification.
- **Evolvable Surface (`kernel/ui/`, `kernel/features/`):** HTMX/Alpine templates, `/chat` UX, Home launcher, non-privileged endpoints. Editable only in `/workspace/sunday-staging` on `feat/*` branches via PR.
