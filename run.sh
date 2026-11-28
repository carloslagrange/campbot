#!/bin/bash
# Run one availability check. Slack is optional: put SLACK_WEBHOOK_URL=... in the env file below.
cd "$(dirname "$0")" || exit 1
ENV_FILE="${CAMPBOT_ENV:-$HOME/.config/camp-bot/env}"
if [ -f "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
PYTHON=.venv/bin/python
[ -x "$PYTHON" ] || PYTHON=python3
exec "$PYTHON" check.py "$@"
