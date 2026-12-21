# Local VM Simulator (Docker-in-Docker)

Runs the full `sunday` stack (`nginx`, `sentinel`, `deployer`, `kernel`, and any deployed `sunday-app-*` containers) inside an outer DinD container that mirrors the OCI host directory layout, `0400` per-service secret ownership, and self-signed HTTPS.

## Build & Run (Standalone Image)

```bash
docker build -f sim/Dockerfile -t sunday-vm:local .
docker run -d --name sunday-vm --privileged \
  -p 8080:80 -p 8443:443 \
  -v sunday-sim-docker:/var/lib/docker \
  sunday-vm:local
```

## Build & Run (Compose)

```bash
docker compose -f sim/docker-compose.sim.yml up -d --build
```

Then open `https://localhost:8443` (accept the self-signed dev certificate).

## Useful Commands

```bash
# Inspect inner containers
docker exec sunday-vm docker compose -f /srv/sunday/repo/docker-compose.yml ps

# Initialize or reset owner password + TOTP secret inside the simulated VM
docker exec -it sunday-vm /srv/sunday/repo/scripts/sunday-ctl reset-auth owner

# Override placeholder secrets at runtime
# Pass -e SIM_OPENROUTER_KEY=... -e SIM_GITHUB_ORG=...
```
