#!/usr/bin/env bash
# Every 5 min, verify the offshore gateway is reachable through the tunnel.
# If two consecutive checks fail, POST a Telegram alert (or log to journalctl
# and let the operator's log-alerting take it from there).
#
# cron:
#   */5 * * * *  /opt/tandem/scripts/gateway-healthcheck.sh
#
# Env (optional):
#   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID  → sends alerts to Telegram
#   STATE_FILE (default /var/lib/tandem/gateway.state)
set -euo pipefail

STATE_FILE="${STATE_FILE:-/var/lib/tandem/gateway.state}"
mkdir -p "$(dirname "$STATE_FILE")"

# Probe: fetch a small YouTube endpoint through the xray-client HTTP proxy.
# 200 or 3xx = healthy.
if docker exec tandem-xray-client sh -c \
    'wget --quiet --tries=1 --timeout=8 -e use_proxy=yes -e http_proxy=http://127.0.0.1:10809 \
     -O /dev/null https://www.youtube.com/generate_204' 2>/dev/null; then
  echo "0" > "$STATE_FILE"
  exit 0
fi

# Failed. Increment the failure counter.
FAILS=$(cat "$STATE_FILE" 2>/dev/null || echo 0)
FAILS=$((FAILS + 1))
echo "$FAILS" > "$STATE_FILE"

logger -t tandem-gateway "gateway probe FAILED (consecutive=$FAILS)"

# Alert on the 2nd consecutive failure only, to avoid flapping.
if [[ "$FAILS" == "2" ]] && [[ -n "${TELEGRAM_BOT_TOKEN:-}" ]] && [[ -n "${TELEGRAM_CHAT_ID:-}" ]]; then
  HOST=$(hostname)
  curl -fsS -X POST \
    "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    -d "chat_id=${TELEGRAM_CHAT_ID}" \
    -d "text=⚠️ Tandem gateway down on ${HOST}. YouTube probe via xray-client has failed twice." \
    > /dev/null || true
fi

exit 1
