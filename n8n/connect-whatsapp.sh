#!/bin/sh
# Makes a WhatsApp connection in Evolution API and points its events at n8n.
# Linked phone, with a QR code:       n8n/connect-whatsapp.sh my-company
# Official WhatsApp Cloud API:        n8n/connect-whatsapp.sh my-company cloud
set -eu
cd "$(dirname "$0")/.."
. ./.env
name="${1:?Give the connection a name, such as: n8n/connect-whatsapp.sh my-company}"
case "$name" in *[!a-zA-Z0-9_-]*) echo "Use only letters, numbers, - and _ in the name."; exit 1 ;; esac
kind='"integration":"WHATSAPP-BAILEYS"'
if [ "${2:-}" = cloud ]; then
  [ -n "${META_APP_SECRET:-}" ] || { echo "Fill in META_APP_SECRET in .env first, then run: docker compose up -d"; exit 1; }
  printf 'Phone number ID: '; read -r number
  printf 'WhatsApp Business Account ID: '; read -r business
  printf 'Permanent access token (it is not shown): '; stty -echo 2>/dev/null || :; read -r token; stty echo 2>/dev/null || :; echo
  case "$number$business" in ''|*[!0-9]*) echo "The two IDs have digits only."; exit 1 ;; esac
  case "$token" in ''|*[!a-zA-Z0-9_-]*) echo "The token looks wrong."; exit 1 ;; esac
  kind="\"integration\":\"WHATSAPP-BUSINESS\",\"number\":\"$number\",\"businessId\":\"$business\",\"token\":\"$token\""
fi
curl -fsS -X POST http://127.0.0.1:8080/instance/create -H "apikey: $EVOLUTION_API_KEY" -H 'content-type: application/json' -d @- <<JSON > /dev/null
{"instanceName":"$name",$kind,"qrcode":false,"groupsIgnore":true,
 "webhook":{"url":"http://n8n:5678/webhook/erp-whatsapp","byEvents":false,"base64":true,
  "headers":{"x-webhook-secret":"$WEBHOOK_SECRET"},"events":["MESSAGES_UPSERT","MESSAGES_UPDATE"]}}
JSON
echo "Made the connection \"$name\"."
if [ "${2:-}" = cloud ]; then
  echo "1. In the Meta app, WhatsApp, Configuration: set the callback URL to ${APP_URL:-https://your-domain}/api/whatsapp/meta and the verify token to META_VERIFY_TOKEN from .env. Subscribe to \"messages\"."
  echo "2. In the ERP, open Settings, enter \"$name\" as the Evolution API instance name and pick Official WhatsApp Cloud API. Make the templates listed there in WhatsApp Manager."
else
  echo "1. Open http://127.0.0.1:8080/manager, sign in with EVOLUTION_API_KEY from .env, open \"$name\" and scan the QR code with the company phone."
  echo "2. In the ERP, open Settings and enter \"$name\" as the Evolution API instance name."
fi
