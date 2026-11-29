# Feedback receiver

The desktop app sends anonymous feedback reports to `https://arden-website-rosy.vercel.app/api/feedback`. The Vercel project is `arden-website`. Its root folder is `landing`. The function code is in `landing/api/` and `landing/lib/`.

## Setup

- Set the server-only variables `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Never use a `VITE_` prefix. Never put the service key in the desktop app.
- Apply `feedback.sql` and the `feedback-*-migration.sql` files in the Supabase SQL editor. Apply `downloads.sql` once for the download counter.
- Create a private bucket named `feedback-attachments`. Never make it public.

## Review reports

- Open `/admin/feedback` on the website. Supabase sends a sign-in link to the address in `ARDEN_ADMIN_EMAIL`. Every request needs a confirmed Supabase identity that matches this address.
- Tokens live in Secure, HttpOnly, SameSite=Lax cookies. They never go to localStorage.
- Set the Supabase Site URL to the inbox URL.
- Default Supabase email works only for project team addresses and has low rate limits. Set up SMTP before you add other people.
- The inbox lists reports, opens screenshots through signed links that last 15 minutes, and marks reports resolved or open.
- For direct access, open the Table Editor, then `feedback_reports`. Rows with `delivery = received` are complete. `pending` means the client must retry. The `body` column holds the comment, category, reply address, screenshot paths, annotations and technical details. Set `status` to `resolved` when done.

## Delivery and privacy

- The user marks places or rectangles on a frozen view of the app. Up to three full captures and 50 linked comments can go with a report.
- The desktop main process adds technical details on Send: app, Electron and OS version, platform and architecture. It collects no logs, credentials or conversations.
- The client saves a pending report locally before it sends. The user retries a failed send. Receipts are idempotent. The client removes attachments from the local outbox after confirmation. Local history holds at most 50 reports, and at most 20 are pending.
- Quota: 5 new reports for each client address each hour, and 200 for all clients each hour. Addresses are stored only as HMAC hashes.
- Row-level security denies reads for anonymous and signed-in users. Only the service role can reserve reports, store screenshots and confirm receipt.
- Screenshots are at `feedback-attachments/<report-id>/<index>.jpg` (index 0 to 2), at most 1 MB each. A request is at most 4.1 MB. Delivery is confirmed only after every image uploads.
- No job deletes old reports. To delete a report, delete its row and its storage objects together.

## Download counter

`fromarden.com/download` goes to `api/download.mjs`. It adds a row to `downloads` with the time and the Vercel country code. It stores no IP address. It skips bots and link previews. Then it redirects to the latest DMG. The inbox shows the total and the last seven days. The view `downloads_daily` has counts for each day.
