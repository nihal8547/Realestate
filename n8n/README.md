# n8n workflows

n8n only moves messages and keeps the time. All decisions are made in the backend, so the workflows rarely need changes.

| Workflow | Runs | What it does |
| --- | --- | --- |
| 1 Send queue | Every minute, and at once for a sign-in code | Sends approved invoices, receipts, reminders and maintenance updates through Evolution API, one every few seconds |
| 2 WhatsApp incoming | When a message arrives | Gives the message to the backend, then sends the assistant's reply |
| 3 Rent invoices | 06:00 | Makes invoices for rent due soon. They wait for approval |
| 4 Rent reminders | Every hour, 07:00 to 20:00 | Reminders before, on and after the due date, once a day after the time set in Settings |
| 5 Lease alerts | The same, five minutes later | Lease expiry and registration alerts |
| 6 Empty Trash | 03:00 | Removes records that have been in Trash for 30 days |
| 7 Problem alert | When another workflow fails | Tells the backend, which shows an alert and tells the office |

Times are in Asia/Qatar.

## Turn it on

With the containers from the main README running:

```sh
# 1. Open http://localhost:5678 and make the n8n owner account first.
# 2. Load the keys and workflows:
./n8n/import.sh
# 3. Make the WhatsApp connection and follow the two steps it prints:
./n8n/connect-whatsapp.sh my-company
```

Then approve a small invoice for a tenant that has **your own** number, and check **WhatsApp sent** in the ERP.

## Using an n8n you already have

Import the seven files from `workflows/`. In each one, open the **Config** node and set `backendUrl` and `evolutionUrl` to addresses that n8n can reach. If the import changes the id of workflow 7, pick it again as the error workflow in the settings of the others. Then make three Header Auth credentials and choose them in the nodes:

| Credential | Header name | Value from `.env` |
| --- | --- | --- |
| ERP backend key | `x-automation-key` | `AUTOMATION_KEY` |
| Evolution API key | `apikey` | `EVOLUTION_API_KEY` |
| ERP webhook secret | `x-webhook-secret` | `WEBHOOK_SECRET` |

Publish the workflows, and point the Evolution API webhook to `https://<your n8n>/webhook/erp-whatsapp` with the `x-webhook-secret` header, Base64 on, and the events `MESSAGES_UPSERT` and `MESSAGES_UPDATE`. The backend must be reachable from n8n over https. Set `N8N_SEND_URL` of the backend to `https://<your n8n>/webhook/erp-send-now`; without it, a sign-in code can take a minute longer.

## When a message does not go out

Open **WhatsApp sent** in the ERP. A failed message shows the reason and a button to send it again. A server error is tried again by itself up to four times. A message that n8n took but never reported on is not sent again by itself, because the tenant may already have it.

## Good to know

Evolution API connects as a linked device through a QR code. This is not WhatsApp's official API, and WhatsApp can block a number that uses it, mostly when it sends many messages to people who did not write first. Use a separate number for the company. For a large number of tenants, use the official Cloud API.

## The official WhatsApp Cloud API

The site must be open on https first.

1. Make an app with WhatsApp at [developers.facebook.com](https://developers.facebook.com). Put its App Secret in `.env` as `META_APP_SECRET` and run `docker compose up -d`. If `META_VERIFY_TOKEN` is empty, fill in a long random text.
2. Run `./n8n/connect-whatsapp.sh my-company cloud`, enter the phone number ID, the Business Account ID and a permanent token, and follow the steps it prints.
3. In the ERP, open Settings, pick **Official WhatsApp Cloud API**, and make the templates listed there in WhatsApp Manager with the same names and texts. WhatsApp allows other text only within 24 hours after the person wrote, so reminders and invoices need these templates.

Meta stops old API versions after about two years. Raise `META_API_VERSION` in `.env` when it asks for it.
