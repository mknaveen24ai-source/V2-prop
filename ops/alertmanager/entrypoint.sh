#!/bin/sh
# D-30: Alertmanager for the `monitoring` profile sends every alert in ops/alerts.yml to one
# Telegram chat. The config is rendered at start from the environment:
#   TELEGRAM_BOT_TOKEN  bot token from @BotFather (<digits>:<secret>); written to a private file on
#                       the container's tmpfs and read through bot_token_file, never logged
#   TELEGRAM_CHAT_ID    numeric chat id (the Bot API cannot address a user by @handle)
#   TELEGRAM_API_URL    Bot API base URL (default https://api.telegram.org; tests point it at a mock)
# Both unset: APP_ENV=production refuses to start (alerts must reach someone); other environments
# keep alerts in Prometheus/Alertmanager only and log a warning. One set without the other, or a
# malformed value, always refuses.
# Test seams: ALERTMANAGER_RUN_DIR (default /tmp/alertmanager), ALERTMANAGER_BIN (default
# /bin/alertmanager).
set -eu
umask 077
run_dir=${ALERTMANAGER_RUN_DIR:-/tmp/alertmanager}
bin=${ALERTMANAGER_BIN:-/bin/alertmanager}
token=$(printf '%s' "${TELEGRAM_BOT_TOKEN:-}" | tr -d ' \t\r\n')
chat=$(printf '%s' "${TELEGRAM_CHAT_ID:-}" | tr -d ' \t\r\n')
api=$(printf '%s' "${TELEGRAM_API_URL:-https://api.telegram.org}" | tr -d ' \t\r\n')

log() { printf '{"level":"%s","logger":"prop-venturas.alertmanager","msg":"%s"}\n' "$1" "$2" >&2; }
refuse() {
  log error "$1"
  exit 1
}

mkdir -p "$run_dir"
if [ -n "$token" ] || [ -n "$chat" ]; then
  printf '%s' "$token" | grep -Eq '^[0-9]{5,}:[A-Za-z0-9_-]{30,}$' ||
    refuse "TELEGRAM_BOT_TOKEN must be a bot token from @BotFather (<digits>:<secret>)"
  printf '%s' "$chat" | grep -Eq '^-?[0-9]{5,}$' ||
    refuse "TELEGRAM_CHAT_ID must be the numeric chat id from the bot's getUpdates, not an @handle"
  printf '%s' "$api" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]+)?/?$' ||
    refuse "TELEGRAM_API_URL must be an http(s) origin"
  printf '%s' "$token" >"$run_dir/telegram-bot-token"
  receiver=telegram
  receivers=$(
    cat <<EOF
  - name: telegram
    telegram_configs:
      - bot_token_file: $run_dir/telegram-bot-token
        chat_id: $chat
        api_url: $api
        send_resolved: true
EOF
  )
  log info "alerts are delivered to Telegram chat $chat"
else
  [ "${APP_ENV:-}" != production ] ||
    refuse "set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env to use the monitoring profile in production (D-30)"
  receiver=none
  receivers="  - name: none"
  log warn "TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are not set: alerts are not delivered anywhere"
fi

cat >"$run_dir/alertmanager.yml" <<EOF
# Rendered by ops/alertmanager/entrypoint.sh at container start.
route:
  receiver: $receiver
  group_by: ["alertname"]
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h
receivers:
$receivers
EOF

# Single instance: the cluster gossip listener (:9094) stays off.
exec "$bin" --config.file="$run_dir/alertmanager.yml" --storage.path=/alertmanager \
  --web.listen-address=:9093 --cluster.listen-address= "$@"
