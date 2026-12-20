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

# Initialize owner password + TOTP secret inside the simulated VM
docker exec -it sunday-vm sh -c 'docker exec -i sunday-kernel node --input-type=module -e "
  import crypto from \"node:crypto\";
  import { DatabaseSync } from \"node:sqlite\";
  const pw = process.env.NEW_PW || \"sunday-dev-password\";
  const alpha = \"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567\";
  const bytes = crypto.randomBytes(20);
  let bits = 0, val = 0, totp = \"\";
  for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { totp += alpha[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) totp += alpha[(val << (5 - bits)) & 31];
  const nonce = crypto.randomBytes(16);
  const key = crypto.argon2Sync(\"argon2id\", { message: pw, nonce, parallelism: 1, tagLength: 32, memory: 65536, passes: 3 });
  const hash = \"\\$argon2id\\$v=19\\$m=65536,t=3,p=1\\$\" + nonce.toString(\"base64\").replace(/=+$/,\"\") + \"\\$\" + key.toString(\"base64\").replace(/=+$/,\"\");
  const db = new DatabaseSync(\"/data/kernel.sqlite\");
  db.exec(\"PRAGMA busy_timeout = 5000;\");
  db.prepare(\"INSERT INTO users (id, username, password_hash, totp_secret) VALUES (?, ?, ?, ?) ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash, totp_secret=excluded.totp_secret\").run(crypto.randomUUID(), \"owner\", hash, totp);
  db.close();
  console.log(\"username=owner password=\" + pw + \" totp_secret=\" + totp);
"'

# Override placeholder secrets at runtime
# Pass -e SIM_OPENROUTER_KEY=... -e SIM_GITHUB_ORG=...
```
