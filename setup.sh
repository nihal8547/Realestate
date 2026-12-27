#!/bin/sh
# Makes .env with random keys. An existing .env is never changed.
set -eu
cd "$(dirname "$0")"
if [ -f .env ]; then echo ".env is already there. Nothing was changed."; exit 0; fi
umask 077
while IFS= read -r line; do
  case "$line" in
    POSTGRES_PASSWORD=|N8N_DB_PASSWORD=|EVOLUTION_DB_PASSWORD=|AUTOMATION_KEY=|EVOLUTION_API_KEY=|WEBHOOK_SECRET=|N8N_ENCRYPTION_KEY=|META_VERIFY_TOKEN=) echo "$line$(openssl rand -hex 32)" ;;
    *) echo "$line" ;;
  esac
done < .env.example > .env.new
mv .env.new .env
echo "Made .env. Add your ANTHROPIC_API_KEY to it, then run: docker compose up -d --build"
