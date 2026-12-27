#!/bin/sh
# Loads the credentials and workflows into the n8n container and turns the workflows on.
# Run it again after you change a file in n8n/workflows. It replaces the workflows with the same ids.
set -eu
cd "$(dirname "$0")/.."
. ./.env
credential() { printf '{"id":"%s","name":"%s","type":"httpHeaderAuth","data":{"name":"%s","value":"%s"}}' "$1" "$2" "$3" "$4"; }
{
  printf '['
  credential erpBackendKey001 "ERP backend key" x-automation-key "$AUTOMATION_KEY"; printf ','
  credential evolutionApiKey1 "Evolution API key" apikey "$EVOLUTION_API_KEY"; printf ','
  credential erpWebhookSecret "ERP webhook secret" x-webhook-secret "$WEBHOOK_SECRET"
  printf ']'
} | docker compose exec -T n8n sh -c 'umask 077; f=$(mktemp); trap "rm -f $f" EXIT; cat > "$f"; n8n import:credentials --input="$f"'
docker compose exec -T n8n n8n import:workflow --separate --input=/workflows
for id in $(sed -n 's/^  "id": "\(.*\)",$/\1/p' n8n/workflows/*.json); do
  docker compose exec -T n8n n8n publish:workflow --id="$id"
done
docker compose restart n8n
echo "The workflows are loaded and on."
