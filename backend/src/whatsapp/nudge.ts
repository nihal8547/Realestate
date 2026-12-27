/** Asks n8n to send the queue now instead of at the next minute. Optional: without it the message goes a little later. */
export function nudge() {
  const url = process.env.N8N_SEND_URL;
  if (!url) return;
  fetch(url, { method: 'POST', headers: { 'x-webhook-secret': process.env.WEBHOOK_SECRET ?? '' }, signal: AbortSignal.timeout(5000) })
    .then((r) => { if (!r.ok) console.error(`n8n did not take the send request: ${r.status}`); }, (e) => console.error('n8n could not be reached:', e.message));
}
