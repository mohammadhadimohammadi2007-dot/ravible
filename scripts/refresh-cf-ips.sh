#!/usr/bin/env bash
# Refresh infra/nginx/cloudflare-ips.conf from the canonical CF endpoints.
# Run monthly (cron) — CF adds/removes ranges occasionally.
set -euo pipefail

TARGET="$(dirname "$0")/../infra/nginx/cloudflare-ips.conf"

{
  echo "# Cloudflare IPv4 + IPv6 ranges — refreshed $(date -u +%Y-%m-%d) UTC."
  echo "# Source: https://www.cloudflare.com/ips"
  curl -fsSL https://www.cloudflare.com/ips-v4 | sed 's|^|set_real_ip_from |; s|$|;|'
  curl -fsSL https://www.cloudflare.com/ips-v6 | sed 's|^|set_real_ip_from |; s|$|;|'
} > "$TARGET.new"

mv "$TARGET.new" "$TARGET"
echo "Wrote $(wc -l < "$TARGET") lines to $TARGET"

# Reload nginx if it's running via compose.
if command -v docker >/dev/null && docker ps --format '{{.Names}}' | grep -q tandem-nginx; then
  docker exec tandem-nginx nginx -s reload
  echo "Nginx reloaded."
fi
