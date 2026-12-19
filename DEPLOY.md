# Modify — Deploy Guide

Two servers, one deployment:

- **Iran VPS** — runs the full stack (app, DB, Redis, Lavalink, Nginx, Xray client).
- **Offshore VPS** — tiny gateway (Caddy + Xray server) that egresses YouTube requests.

Users hit the Iran server through Cloudflare. When the app needs to fetch a YouTube audio stream, that one request routes through Xray → offshore → YouTube. Everything else stays on the Iran box, including a disk cache that means each track is fetched at most once.

---

## 0. Prerequisites

You (or a friend abroad) need:

- **Iran VPS**: Ubuntu 24.04, ≥ 4 GB RAM, ≥ 40 GB SSD, public IPv4. The `910k` plan you were quoted is fine.
- **Offshore VPS**: Ubuntu 24.04, 1 GB RAM, 10 GB SSD, ~1 TB traffic. RackNerd/HostHatch $12–25/year deals are perfect.
- **A domain** on Cloudflare DNS. Two records:
  - `calixam.ir` → **Iran VPS IP**, **proxied (orange cloud)**.
  - `gate.calixam.ir` → **offshore VPS IP**, **DNS-only (grey cloud)**. Caddy needs direct :443 for the ACME challenge.
- **SMTP credentials** (Resend / Mailgun / Gmail App Password).
- **Cloudflare R2 bucket + API token** for backups (or any S3-compatible endpoint).
- Local shell + SSH key access to both VPSes.

Two placeholders you'll substitute throughout:

- `GATEWAY_DOMAIN` — e.g. `gate.calixam.ir`
- `GATEWAY_WS_PATH` — random 16+ char path, e.g. `k7q2m4nsp3zv8xja`

---

## Phase 1 — Offshore gateway (~15 minutes)

### 1.1 Base install on the offshore VPS

```bash
ssh root@<offshore-ip>
apt update && apt upgrade -y
apt install -y docker.io docker-compose-plugin ufw
systemctl enable --now docker

ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp        # SSH — restrict to your IP if you can
ufw allow 80/tcp        # ACME HTTP-01
ufw allow 443/tcp       # Xray + Caddy
ufw --force enable
```

### 1.2 Drop the gateway files

```bash
mkdir -p /opt/modify-gateway && cd /opt/modify-gateway
# Copy these three files from the repo (via scp or paste-in-editor):
#   infra/xray/docker-compose.offshore.yml → docker-compose.yml
#   infra/xray/server-offshore.json        → server-offshore.json
#   infra/xray/Caddyfile.example           → Caddyfile
```

### 1.3 Generate the two secrets

```bash
UUID=$(cat /proc/sys/kernel/random/uuid)
WS_PATH=$(openssl rand -hex 8)
echo "UUID=$UUID"
echo "WS_PATH=$WS_PATH"
# Write them into server-offshore.json:
sed -i "s|REPLACE_WITH_UUID|$UUID|g" server-offshore.json
sed -i "s|REPLACE_WITH_WS_PATH|$WS_PATH|g" server-offshore.json
# And into a .env for compose:
cat > .env <<EOF
GATEWAY_DOMAIN=gate.calixam.ir
GATEWAY_WS_PATH=$WS_PATH
EOF
# Save UUID and WS_PATH somewhere — you'll need them on the Iran side too.
```

### 1.4 Bring it up

```bash
docker compose up -d
docker compose logs -f caddy      # watch for the "certificate obtained" line
# Ctrl-C once you see it. curl -I https://gate.calixam.ir should return 200 OK.
```

If Caddy can't get a cert: check the DNS is grey-cloud (proxied CF breaks ACME), port 80 is open, and `dig gate.calixam.ir` resolves to this box.

---

## Phase 2 — Iran VPS deploy (~45 minutes)

### 2.1 Base install

```bash
ssh root@<iran-ip>
apt update && apt upgrade -y
apt install -y docker.io docker-compose-plugin ufw postgresql-client-16 awscli
systemctl enable --now docker

ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
# Only Cloudflare can hit :80 — fetch its list and open just those:
for cidr in $(curl -s https://www.cloudflare.com/ips-v4); do
  ufw allow from "$cidr" to any port 80 proto tcp
done
for cidr in $(curl -s https://www.cloudflare.com/ips-v6); do
  ufw allow from "$cidr" to any port 80 proto tcp
done
ufw --force enable
```

### 2.2 Clone repo + fill env

```bash
mkdir -p /opt/modify && cd /opt/modify
git clone <your-repo-url> .

cp .env.example .env.production
# Now edit .env.production carefully:
#   NODE_ENV=production
#   APP_URL=https://calixam.ir
#   SESSION_SECRET=$(openssl rand -base64 48)
#   POSTGRES_PASSWORD=$(openssl rand -base64 32 | tr -d /=+)
#   REDIS_PASSWORD=$(openssl rand -base64 32 | tr -d /=+)
#   LAVALINK_PASSWORD=$(openssl rand -base64 32 | tr -d /=+)
#   TRUST_CLOUDFLARE=true
#   MAX_USERS=100
#   AUDIO_PROXY_URL=http://xray:10809
#   SMTP_* (from Resend/Gmail)
#   R2_* (from Cloudflare)
```

### 2.3 Wire the Xray client to the offshore gateway

Take the `UUID` and `WS_PATH` you saved from Phase 1.3:

```bash
cd /opt/modify/infra/xray
sed -i "s|REPLACE_WITH_UUID|<paste UUID>|g"                client-iran.json
sed -i "s|REPLACE_WITH_WS_PATH|<paste WS_PATH>|g"          client-iran.json
sed -i "s|REPLACE_WITH_GATEWAY_DOMAIN|gate.calixam.ir|g" client-iran.json
```

### 2.4 Point the Nginx conf at your real host

```bash
## Already set to calixam.ir in the repo — skip if the domain is the same.
# If you change domains later:
#   sed -i "s|calixam.ir|your-new-domain|g" /opt/modify/infra/nginx/ravible.conf
```

### 2.5 Build + start

```bash
cd /opt/modify
docker compose -f docker-compose.prod.yml up -d --build
# First build takes ~5 min (native compile of @node-rs/argon2).
docker compose -f docker-compose.prod.yml logs -f web
# Watch for "▲ Next.js ... ready in ..." — Ctrl-C once you see it.
```

### 2.6 Apply the DB schema (first deploy only)

```bash
docker compose -f docker-compose.prod.yml exec web npm run db:push
```

### 2.7 Sanity check the tunnel

```bash
docker compose -f docker-compose.prod.yml exec web \
  wget -qO- --tries=1 --timeout=10 \
  -e use_proxy=yes -e https_proxy=http://xray:10809 \
  https://www.youtube.com | head -c 200
# Should return HTML. If it hangs → the tunnel is broken. Check `docker logs modify-xray`.
```

---

## Phase 3 — Cloudflare wiring (~10 minutes)

In the Cloudflare dashboard for `calixam.ir`:

1. **DNS**
   - `modify` → A → Iran VPS IP → **Proxied** (orange cloud).
   - `gate`   → A → offshore VPS IP → **DNS only** (grey cloud).

2. **SSL/TLS**
   - Overview → **Full** (encrypted origin, but no strict cert required — nginx is HTTP-only inside CF).
   - Edge Certificates → **Always Use HTTPS: On**.
   - **Minimum TLS Version: 1.2**.

3. **Network**
   - **WebSockets: On** (mandatory for Socket.IO).
   - **HTTP/3 (QUIC): On**.

4. **Security → WAF**
   - Create a Custom Rule: `if (ip.geoip.country in {"IR"}) then Skip → Managed Challenge, Bot Fight Mode`.
   - Bot Fight Mode: Off (turn back on later if scrapers show up).

5. **Speed → Optimization**
   - Auto Minify: HTML/CSS/JS on.
   - Rocket Loader: **Off** (breaks Socket.IO client bundles).

---

## Phase 4 — Smoke tests

From your own machine (NOT via VPN):

- [ ] `https://calixam.ir` loads.
- [ ] Sign up → the verification email arrives.
- [ ] Verify → sign in → land on the home page.
- [ ] Search for a well-known track → results appear.
- [ ] Play the track → audio starts within ~3 seconds.
- [ ] Refresh the page and re-play the same track → starts almost instantly (cache hit).
- [ ] Open two browsers, sign in as two users, create a room, both join → chat + playback stay in sync.
- [ ] Wrong password 6 times → account locks with a friendly error.
- [ ] `curl -X POST https://calixam.ir/api/auth/login` (no CSRF header) → returns 403.

If everything passes, tell 10 friends to try it. Watch `docker compose logs -f` and Sentry.

---

## Phase 5 — Backups + monitoring

### 5.1 Nightly backups

```bash
chmod +x /opt/modify/scripts/backup.sh
crontab -e
# add:
0 3 * * * /opt/modify/scripts/backup.sh >> /var/log/modify-backup.log 2>&1
```

Verify: `bash /opt/modify/scripts/backup.sh && ls -lh /var/backups/modify/`. Then download the resulting `.sql.gz` from R2 and try `gunzip -c … | psql` on a scratch DB — an untested backup is not a backup.

### 5.2 Uptime monitoring

- [uptimerobot.com](https://uptimerobot.com) → new monitor → `https://calixam.ir/api/health` → 5 min interval → email alert.

### 5.3 Error tracking

Add `SENTRY_DSN` to `.env.production` and restart. All unhandled route/socket errors flow through automatically (a hook already exists at `lib/audit.ts` for auth events).

---

## Phase 6 — Ongoing operations

### Rebuild after a code change

```bash
cd /opt/modify
git pull
docker compose -f docker-compose.prod.yml up -d --build web socket
# Rolling — nginx keeps serving during the ~30s downtime; migrations require:
docker compose -f docker-compose.prod.yml exec web npm run db:push
```

### Rotate the Cloudflare IP list yearly

```bash
{
  curl -s https://www.cloudflare.com/ips-v4 | sed 's/^/set_real_ip_from /; s/$/;/'
  curl -s https://www.cloudflare.com/ips-v6 | sed 's/^/set_real_ip_from /; s/$/;/'
} > /opt/modify/infra/nginx/cloudflare-ips.conf
docker compose -f docker-compose.prod.yml exec nginx nginx -s reload
```

### Rotate the tunnel key (recommended every 3–6 months)

Re-run Phase 1.3 with a fresh UUID + WS_PATH, restart offshore. Then Phase 2.3 + restart the `xray` service on Iran.

### Check cache health

```bash
docker compose -f docker-compose.prod.yml exec web \
  du -sh /data/audio-cache && \
  ls /data/audio-cache | wc -l
```

---

## Troubleshooting

| symptom | likely cause | fix |
|---|---|---|
| Site loads, but audio never plays | Xray tunnel down | `docker logs modify-xray`; on the offshore VPS `docker logs ravible-gateway-caddy` |
| First-time audio takes > 10 s | YouTube throttled the offshore IP | Rotate IP (many providers give free IP change once) or add Google cookies to ytdl config |
| Iranian users see CF captcha | Managed Challenge triggered | Cloudflare → WAF → verify the IR skip rule is deployed |
| `curl -I` from Iran hangs | Cloudflare proxy misconfigured | DNS record must be orange-cloud; port 80/443 must be open from CF ranges |
| `pg_dump` in backup fails | `POSTGRES_PASSWORD` mismatch | Re-source `.env.production` in the cron env |
| Cache directory grows past cap | Sweep not running | Check `AUDIO_CACHE_SWEEP_MIN`, `docker logs modify-web` for `[audio-cache]` errors |
| `docker compose up` complains about volume permissions | app user (uid 1001) can't write cache | `docker compose exec web chown -R 1001:1001 /data/audio-cache` |

---

## Rollback

Keep the previous image tagged. Before deploying a new build:

```bash
docker tag modify:latest modify:previous
```

To roll back:

```bash
docker compose -f docker-compose.prod.yml down web
docker tag modify:previous modify:latest
docker compose -f docker-compose.prod.yml up -d web
```

DB migrations are one-way. If a rollback would need a schema downgrade, restore from the most recent R2 backup instead:

```bash
docker compose -f docker-compose.prod.yml stop web socket
aws s3 cp s3://$R2_BUCKET/pg/<file>.sql.gz - --endpoint-url $R2_ENDPOINT \
  | gunzip \
  | docker compose -f docker-compose.prod.yml exec -T postgres \
    psql -U modify -d modify
docker compose -f docker-compose.prod.yml start web socket
```


## App downloads and direct playback

Before building the server image, run `ravible-windows/build.ps1 -Publish`
from this checkout with PowerShell 7. The public download page serves the
existing Android APK and the Windows ZIP from `public/downloads`. Confirm
both download URLs return 200 before switching production traffic.

The installed app identifies itself with the `RavibleApp/<version>`
user-agent marker. Browser UI requests go to `/download`. Accounts and
rooms still use the existing server API and Socket.IO.

Test a signed-in device on the intended listener network. The track
resolver returns a provider URL and audio is requested from that provider
directly. A successful resolver response does not guarantee playback on a
different network, since the provider may restrict a signed URL by IP,
country, or client. Test a late room join and a host seek on two devices.
