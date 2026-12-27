# n8n workflows

n8n only moves messages and keeps the time. All decisions are made in the backend, so the workflows rarely need changes.

| Workflow | Runs | What it does |
| --- | --- | --- |
| 1 Send queue | Every minute | Sends approved invoices, receipts, reminders and maintenance updates through Evolution API, one every few seconds |
| 2 WhatsApp incoming | When a message arrives | Gives the message to the backend, then sends the assistant's reply |
| 3 Rent invoices | 06:00 | Makes invoices for rent due soon. They wait for approval |
| 4 Rent reminders | 09:00 | Reminders before, on and after the due date |
| 5 Lease alerts | 09:15 | Lease expiry and registration alerts |
| 6 Empty Trash | 03:00 | Removes records that have been in Trash for 30 days |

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

Import the six files from `workflows/`. In each one, open the **Config** node and set `backendUrl` and `evolutionUrl` to addresses that n8n can reach. Then make three Header Auth credentials and choose them in the nodes:

| Credential | Header name | Value from `.env` |
| --- | --- | --- |
| ERP backend key | `x-automation-key` | `AUTOMATION_KEY` |
| Evolution API key | `apikey` | `EVOLUTION_API_KEY` |
| ERP webhook secret | `x-webhook-secret` | `WEBHOOK_SECRET` |

Publish the workflows, and point the Evolution API webhook to `https://<your n8n>/webhook/erp-whatsapp` with the `x-webhook-secret` header, Base64 on, and the events `MESSAGES_UPSERT` and `MESSAGES_UPDATE`. The backend must be reachable from n8n over https.

## When a message does not go out

Open **WhatsApp sent** in the ERP. A failed message shows the reason and a button to send it again. A server error is tried again by itself up to four times. A message that n8n took but never reported on is not sent again by itself, because the tenant may already have it.

## Good to know

Evolution API connects as a linked device through a QR code. This is not WhatsApp's official API, and WhatsApp can block a number that uses it, mostly when it sends many messages to people who did not write first. Use a separate number for the company. For a large number of tenants, move to the official WhatsApp Cloud API, which Evolution API also supports.
