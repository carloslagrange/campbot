#!/bin/bash
# Check the watch list (run every 5 minutes by tools/macos/install.py or tools/linux/install.py). Alerts need SLACK_WEBHOOK_URL in the env file.
cd "$(dirname "$0")" || exit 1
ENV_FILE="${CAMPBOT_ENV:-$HOME/.config/camp-bot/env}"
if [ -f "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
PYTHON=.venv/bin/python
[ -x "$PYTHON" ] || PYTHON=python3
exec "$PYTHON" watch.py "$@"
