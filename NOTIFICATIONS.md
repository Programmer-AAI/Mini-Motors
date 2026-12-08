# MINI MOTORS email and order notifications

MINI MOTORS stores private, event-specific delivery records in SQLite. Notifications are queued atomically with their order event and dispatched by the existing worker after commit. Email failures do not undo checkout or order status changes. Delivery status and authorized retry controls appear in admin order details.

## Lifecycle support and limits

- New order: the store owner receives the existing NEW ORDER - PENDING CONFIRMATION email after checkout commits.
- Order received: the saved checkout email receives the order number, products, quantities, subtotal, delivery fee, total, delivery address, payment method, and Pending Confirmation status.
- Confirmed: existing owner Gmail notice remains limited to Pending-to-Confirmed. The customer also receives a separate confirmation email.
- Processing, Shipped, and Delivered: the customer receives an email only on transition into that status. Tracking information appears only if stored; tracking data is not currently collected.
- Cancelled: customer and store-owner cancellation emails are queued only on a permitted transition. No refund is promised.
- Each event has a unique order/channel/event delivery record. Idempotent checkout and duplicate status updates do not create duplicate event records. Missing checkout email is shown as Not Available.
- The current payment flow is Cash on Delivery. Payment records begin Pending and there is no payment verification/received action, online gateway, or refund workflow. Payment-received and refund emails are unsupported.
- Failed delivery status and manual retry are available to authorized admins. No automatic provider retry policy or separate owner failure-alert email is configured.

## Gmail setup
Use a Gmail account controlled by the store owner. Turn on Google 2-Step Verification and create a Google App Password for this application. Store the app password only in the server's environment; do not put it in frontend files or commit it. Google may require an eligible account for App Passwords. See [Google's App Password instructions](https://support.google.com/mail/answer/185833?hl=en).

Set these server environment variables:

```text
GMAIL_USER=the-sending-gmail-account
GMAIL_APP_PASSWORD=the-google-app-password
ORDER_NOTIFICATION_EMAIL=the-inbox-that-receives-order-alerts
GMAIL_FROM_NAME=MINI MOTORS
```

`GMAIL_FROM_NAME` is optional. `ORDER_NOTIFICATION_EMAIL` can be the same Gmail inbox or another address the owner controls. Never place actual credentials in this documentation or source control.

## Deploying settings safely

Set variables in the hosting provider's private environment-variable settings or a server-only `.env` file excluded from Git. Restart the server after changing them. Do not send these values through a browser form or expose them from an API. With a channel unset, the admin order page shows **Not configured**; no real message is attempted. A trusted adult responsible for the store account should manage provider credentials and customer order data.

## Retries and delivery uncertainty

Only Failed or Not configured Gmail deliveries show a Retry button. A delivery marked Sent is never resubmitted. Provider timeouts can leave delivery uncertain; the system marks an expired in-progress attempt Failed and requires a person to check provider history before retrying, reducing accidental duplicates. Provider acceptance is recorded as Sent; final inbox delivery remains subject to provider and account rules.

Automated tests inject mock senders and use a disposable SQLite database. They do not contact Gmail or any external messaging provider.

## Worker operation

The in-process worker starts after the database is initialized, scans batches of up to 50 Gmail delivery records every 5 seconds, and continues through successive batches until no eligible pending records remain. It spaces Gmail send starts by at least 1 second by default. The SQLite channel throttle reservation is shared across application instances, and delivery claims remain protected by SQLite write transactions. Optional server environment settings are `MINI_MOTORS_NOTIFICATION_WORKER_INTERVAL_MS` (1,000â€“60,000), `MINI_MOTORS_NOTIFICATION_WORKER_BATCH_SIZE` (1â€“100), and `MINI_MOTORS_NOTIFICATION_MIN_CHANNEL_INTERVAL_MS` (0â€“60,000; leave unset for the 1,000 ms default). Use 0 only for controlled testing.

Expired `Sending` records are marked Failed with a message telling the admin to inspect provider history. The worker does not resend them. During graceful shutdown, it stops scheduling and waits for its current provider operation to finish before exiting.
