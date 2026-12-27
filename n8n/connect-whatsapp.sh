#!/bin/sh
# Makes a WhatsApp connection in Evolution API and points its events at n8n.
# Usage: n8n/connect-whatsapp.sh my-company
set -eu
cd "$(dirname "$0")/.."
. ./.env
name="${1:?Give the connection a name, such as: n8n/connect-whatsapp.sh my-company}"
case "$name" in *[!a-zA-Z0-9_-]*) echo "Use only letters, numbers, - and _ in the name."; exit 1 ;; esac
curl -fsS -X POST http://127.0.0.1:8080/instance/create -H "apikey: $EVOLUTION_API_KEY" -H 'content-type: application/json' -d @- <<JSON > /dev/null
{"instanceName":"$name","integration":"WHATSAPP-BAILEYS","qrcode":false,"groupsIgnore":true,
 "webhook":{"url":"http://n8n:5678/webhook/erp-whatsapp","byEvents":false,"base64":true,
  "headers":{"x-webhook-secret":"$WEBHOOK_SECRET"},"events":["MESSAGES_UPSERT","MESSAGES_UPDATE"]}}
JSON
echo "Made the connection \"$name\"."
echo "1. Open http://127.0.0.1:8080/manager, sign in with EVOLUTION_API_KEY from .env, open \"$name\" and scan the QR code with the company phone."
echo "2. In the ERP, open Settings and enter \"$name\" as the Evolution API instance name."
