# Alex Claudio Studio

## Daily workflow

1. Open `/admin#today`. The counts open filtered lists. Use **Sales inbox** to search by name, email, venue or date. **All records** includes signed, booked and closed couples.
2. Read the latest message, prior reply and conversation history. Check the source and calendar before promising availability. Review the package, hours and travel details. Drafts are suggestions.
3. Save edits, choose **Review email**, check the recipient, subject and full text, then approve one message. A changed conversation invalidates approval. The server checks the saved content again. Each follow-up needs its own approval.
4. With direct email disabled, use **Approve & open mail** and send from your mail app. For platform messages, copy the draft into the original conversation. After sending, choose **I replied elsewhere** and record the actual text. Opening the mail app never records a delivery.
5. Use **Log their reply** for messages that arrive outside connected sources. Use **Pause**, **Snooze**, **Close lead** or **Do not contact** as appropriate. Do not contact suppresses the address across the studio, including booked reminders. Record calls and quotes to see results by source.

A first follow-up is due two calendar days after a reply is sent or logged. A final follow-up is due five days after the first follow-up goes out. Missed drafts stay due. A new reply interrupts the sequence. Marking an inquiry replied in the existing editor also starts the clock. Previously replied records with unknown timing start paused. Review these before resuming.

When a delivery is uncertain, check the provider before marking it sent or unsent. An unsent message needs a new review. A provider acceptance does not guarantee inbox delivery. Payment, questionnaire and gallery reminders are reviewed individually on Today.

## Installation

For the standalone patch, start in a clean checkout of the site. Skip the patch steps if the code is already present.

```sh
git apply --check /path/to/Studio-Sales.patch
git apply /path/to/Studio-Sales.patch
npm ci
npm test
```

Use Node 22 with built-in SQLite support or a newer compatible version. Back up the studio volume before rollout. The existing site starts with `npm start` and runs additive migrations on its studio database. Keep the existing admin password, persistent volume and studio time zone. Keep one website process on the SQLite volume. Check Today and Sales inbox after signing in. Test with a separate temporary volume and fake mailer before using any live address.

The background refresh runs on startup and every five minutes. It only imports messages and prepares drafts. Older versions have an automatic reminder worker. If reverting, disable its mail delivery before starting the old version. Preserve the database and reconcile any uncertain sends first.

## Connections

- Website inquiries and submitted pricing packages share the existing studio records. Viewing a pricing link does not count as a reply.
- Direct email uses the existing Resend integration. Configure `RESEND_API_KEY` and a verified `STUDIO_FROM_EMAIL` on the website service. Verify the reply address in `CONTACT_TO_EMAIL`. Keep credentials in service variables.
- To import history, open **Sales inbox → Sources & import**. Choose a private JSON array or paste tab-separated rows without headings. Columns are source, names, email, event date, location, message and optional message ID. Use up to 100 rows per batch and keep files below 60 KB. Include a name or address and a message. Review the created, linked and duplicate counts. Keep personal files out of the repository.
- For a new historical record, JSON can include `received_at` as an ISO timestamp, `last_reply_on` as YYYY-MM-DD and `reply_summary`. Import dated history before enabling mailbox sync. Existing matches retain their more recent state. Review matches manually if the reply was previously missing.
- Optional Outlook sync reads a dedicated folder. Set `SALES_GRAPH_TENANT`, `SALES_GRAPH_CLIENT`, `SALES_GRAPH_SECRET`, `SALES_GRAPH_MAILBOX` and `SALES_GRAPH_FOLDER` (folder ID). Use Microsoft Graph application read access scoped to the studio mailbox. This integration has no need for send permission. Route only inbound inquiries and replies into the folder. The first pass reads 30 days. Later checks overlap by one hour and skip duplicate message IDs. If connected, Outlook is checked before a sales email is approved. A failed check blocks that action.
- The importer recognizes direct email and selected The Knot, WeddingWire and Zola notification formats. Verify marketplace aliases and review replies in the original thread. Other platforms need a configured forwarding integration or manual import. A source label alone does not connect an account.

## Optional incoming relay

A trusted server can POST JSON to `/api/studio-inbound` over HTTPS with `Authorization: Bearer <secret>`. Set `SALES_INTAKE_KEY` to a high-entropy secret of at least 32 characters. Keep this key off public pages. The relay must authenticate its upstream provider. Assign a stable unique ID to each message and reuse its thread ID for the conversation.

```json
{
  "source": "Instagram",
  "external_id": "example-123",
  "thread_id": "example-thread",
  "names": "Rae and Kai",
  "message": "Can you cover our evening ceremony?",
  "event_date": "2028-06-03",
  "location": "Seattle"
}
```

The endpoint returns created, linked or duplicate. It cannot approve, send or change pricing. When a direct email is missing, reply in the original channel. Use **Sources & import** to check connection state.

## References

[Microsoft Graph folder messages](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0) · [Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys)
