import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { buildOrderEmailContent, safeNotificationError } from '../server/notificationProviders.js';

const testRoot = mkdtempSync(join(tmpdir(), 'mini-motors-notifications-'));
process.env.NODE_ENV = 'test';
process.env.MINI_MOTORS_DB_PATH = join(testRoot, 'test.sqlite');
process.env.MINI_MOTORS_UPLOAD_DIR = join(testRoot, 'uploads');
process.env.MINI_MOTORS_BACKUP_DIR = join(testRoot, 'backups');
process.env.MINI_MOTORS_NOTIFICATION_MIN_CHANNEL_INTERVAL_MS = '0';
for (const key of [
  'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'ORDER_NOTIFICATION_EMAIL', 'GMAIL_FROM_NAME'
]) delete process.env[key];

let db;
let createOrder;
let getOrderConfirmation;
let getOrderDetails;
let updateOrderStatus;
let dispatchConfirmationNotifications;
let retryConfirmationNotification;
let dispatchPendingNotification;
let testPhone = 880130000000;
let persistedOrderNumber;

test('SMTP diagnostics distinguish pre-send failures from uncertain delivery without leaking raw errors', () => {
  const dns = safeNotificationError(Object.assign(new Error('private address and secret'), {
    code: 'EDNS', command: 'CONN', response: 'private address and secret'
  }));
  assert.match(dns, /DNS resolution failed before connecting/);
  assert.match(dns, /No message was submitted/);
  assert.doesNotMatch(dns, /private address|secret/);

  const refused = safeNotificationError(Object.assign(new Error('socket refused'), {
    code: 'ESOCKET', originalCode: 'ECONNREFUSED', command: 'CONN'
  }));
  assert.match(refused, /could not be established/);
  assert.match(refused, /No message was submitted/);

  const uncertain = safeNotificationError(Object.assign(new Error('socket reset'), {
    code: 'ECONNECTION', originalCode: 'ECONNRESET', command: 'CONN'
  }));
  assert.match(uncertain, /acceptance may be uncertain/);
  assert.match(uncertain, /provider history before retrying/);

  const connectTimeout = safeNotificationError(Object.assign(new Error('timeout'), {
    code: 'ETIMEDOUT', timeoutType: 'CONNECT_TIMEOUT'
  }));
  assert.match(connectTimeout, /before message submission/);
  assert.match(connectTimeout, /No message was submitted/);

  const dataTimeout = safeNotificationError(Object.assign(new Error('timeout'), {
    code: 'ETIMEDOUT', timeoutType: 'SOCKET_TIMEOUT', command: 'DATA'
  }));
  assert.match(dataTimeout, /acceptance may be uncertain/);
  assert.match(dataTimeout, /stage=message-data/);

  const smtpRejected = safeNotificationError(Object.assign(new Error('recipient rejected'), {
    code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO'
  }));
  assert.match(smtpRejected, /Gmail rejected the SMTP transaction/);
  assert.match(smtpRejected, /smtp=550/);
  assert.match(smtpRejected, /did not accept the message/);
});

// Seed a minimal pre-notification orders table to exercise the additive migration.
const legacyDb = new Database(process.env.MINI_MOTORS_DB_PATH);
legacyDb.exec(`CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_number TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'Pending',
  payment_method TEXT NOT NULL DEFAULT 'Cash on Delivery', currency TEXT NOT NULL DEFAULT 'BDT',
  subtotal_bdt INTEGER NOT NULL DEFAULT 0, delivery_charge_bdt INTEGER NOT NULL DEFAULT 0,
  total_bdt INTEGER NOT NULL DEFAULT 0, delivery_name TEXT NOT NULL, delivery_phone TEXT NOT NULL,
  delivery_address TEXT NOT NULL, delivery_city TEXT NOT NULL, customer_notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
legacyDb.prepare(`INSERT INTO orders (
  order_number, customer_id, status, delivery_name, delivery_phone, delivery_address, delivery_city
) VALUES ('MM-LEGACY-CONFIRMED', 1, 'Confirmed', 'Legacy Customer', '880130000001', 'Legacy Road', 'Dhaka')`).run();
legacyDb.exec(`CREATE TABLE order_notification_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, channel TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Pending', attempt_count INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT, lease_until TEXT, payload_json TEXT NOT NULL, last_error TEXT,
  provider_message_id TEXT, sent_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(order_id, channel)
)`);
legacyDb.prepare(`INSERT INTO order_notification_deliveries (order_id, channel, status, payload_json)
  VALUES (1, 'gmail', 'Sent', '{"orderNumber":"MM-LEGACY-CONFIRMED"}')`).run();
legacyDb.prepare(`INSERT INTO order_notification_deliveries (order_id, channel, status, payload_json)
  VALUES (1, 'whatsapp', 'Pending', '{"orderNumber":"MM-LEGACY-CONFIRMED"}')`).run();
legacyDb.close();

before(async () => {
  ({ db } = await import('../server/db/database.js'));
  ({ createOrder, getOrderConfirmation } = await import('../server/db/orders.js'));
  ({ getOrderDetails, updateOrderStatus } = await import('../server/adminService.js'));
  ({ dispatchConfirmationNotifications, dispatchPendingNotification, retryConfirmationNotification } = await import('../server/orderNotifications.js'));
  db.prepare("UPDATE store_settings SET delivery_charge_bdt = 120 WHERE id = 1").run();
  db.prepare("UPDATE products SET is_sample = 0, is_active = 1, price_bdt = 850 WHERE id = 'demo-01'").run();
  db.prepare("UPDATE product_stock SET quantity = 100 WHERE product_id = 'demo-01'").run();
});

after(() => {
  db?.close();
  rmSync(testRoot, { recursive: true, force: true });
});

function makeOrder({ email = 'test@example.invalid' } = {}) {
  testPhone += 1;
  const order = createOrder({
    customer: { name: 'Test Customer', phone: String(testPhone), email },
    delivery: { address: '123 Test Road', city: 'Dhaka' },
    items: [{ productId: 'demo-01', quantity: 1 }],
    paymentMethod: 'cash_on_delivery'
  });
  // Existing notification worker tests isolate the confirmation events they exercise.
  db.prepare("UPDATE order_notification_deliveries SET status = 'NotAvailable', last_error = 'Isolated test fixture.' WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND event_type = 'new_order'").run(order.orderNumber);
  db.prepare("UPDATE order_notification_deliveries SET status = 'NotAvailable', last_error = 'Isolated test fixture.' WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND event_type = 'customer_order_received'").run(order.orderNumber);
  return order;
}

test('checkout queues one owner new-order email after commit and uses idempotency keys', async () => {
  const key = randomUUID();
  const payload = {
    customer: { name: 'Checkout Customer', phone: '880130000099', email: 'buyer@example.invalid' },
    delivery: { address: '321 Checkout Road', city: 'Dhaka' },
    items: [{ productId: 'demo-01', quantity: 1 }], paymentMethod: 'cash_on_delivery'
  };
  const stockBefore = db.prepare("SELECT quantity FROM product_stock WHERE product_id = 'demo-01'").get().quantity;
  const created = createOrder(payload, key);
  assert.equal(created.status, 'Pending');
  assert.equal(created.notificationQueued, true);
  const rows = db.prepare("SELECT event_type, channel, status, payload_json FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?)").all(created.orderNumber);
  assert.deepEqual(rows.map(row => [row.event_type, row.channel, row.status]), [['new_order', 'gmail', 'Pending'], ['customer_order_received', 'gmail', 'Pending']]);
  assert.equal(JSON.parse(rows[1].payload_json).orderNumber, created.orderNumber);
  assert.equal(JSON.parse(rows[1].payload_json).recipientEmail, 'buyer@example.invalid');
  let ownerMailCalls = 0;
  let customerMailCalls = 0;
  const { createNotificationWorker } = await import('../server/notificationWorker.js');
  const worker = createNotificationWorker({ intervalMs: 1_000, minChannelIntervalMs: 0,
    dispatch: (orderNumber, channel, { eventType }) => dispatchPendingNotification(orderNumber, channel, {
      eventType, sender: async (_channel, payload) => {
        if (eventType === 'new_order') { ownerMailCalls += 1; assert.equal(payload.paymentMethod, 'Cash on Delivery'); }
        if (eventType === 'customer_order_received') { customerMailCalls += 1; assert.equal(payload.recipientEmail, 'buyer@example.invalid'); assert.equal(payload.totalBdt, created.totalBdt); }
        return { providerMessageId: `mock-${eventType}-id` };
      }
    })
  });
  await worker.runOnce();
  await worker.stop();
  assert.equal(db.prepare("SELECT status FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND event_type = 'new_order'").get(created.orderNumber).status, 'Sent');
  assert.equal(ownerMailCalls, 1);
  assert.equal(customerMailCalls, 1);
  const replay = createOrder(payload, key);
  assert.equal(replay.orderNumber, created.orderNumber);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(db.prepare("SELECT quantity FROM product_stock WHERE product_id = 'demo-01'").get().quantity, stockBefore - 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?)').get(created.orderNumber).count, 2);
  assert.equal(getOrderDetails(created.orderNumber).notifications.customerOrderEmail.status, 'Sent');
});

test('checkout receipt uses the customer address and includes items, total, delivery address, and pending status', async t => {
  const nodemailer = (await import('nodemailer')).default;
  const previous = { GMAIL_USER: process.env.GMAIL_USER, GMAIL_APP_PASSWORD: process.env.GMAIL_APP_PASSWORD };
  Object.assign(process.env, { GMAIL_USER: 'sender@example.invalid', GMAIL_APP_PASSWORD: 'mock-password' });
  let sentMessage;
  t.mock.method(nodemailer, 'createTransport', () => ({ async sendMail(message) { sentMessage = message; return { messageId: 'mock-customer-receipt' }; } }));
  try {
    const { sendConfiguredNotification } = await import('../server/notificationProviders.js');
    const order = {
      orderNumber: 'MM-RECEIPT-TEST', customerName: 'Receipt Buyer', recipientEmail: 'buyer@example.invalid',
      deliveryAddress: '42 Mini Road', deliveryCity: 'Dhaka', subtotalBdt: 850, deliveryChargeBdt: 120, totalBdt: 970,
      paymentMethod: 'Cash on Delivery',
      items: [{ name: 'Blue Racer', quantity: 2, lineTotalBdt: 850 }], createdAt: '2026-12-08 08:30:00'
    };
    await sendConfiguredNotification('gmail', order, { eventType: 'customer_order_received' });
    assert.equal(sentMessage.to, 'buyer@example.invalid');
    assert.match(sentMessage.subject, /We Received Your Order!.*MM-RECEIPT-TEST/);
    for (const content of [sentMessage.text, sentMessage.html]) {
      assert.match(content, /MM-RECEIPT-TEST/);
      assert.match(content, /Blue Racer/);
      assert.match(content, /2/);
      assert.match(content, /970/);
      assert.match(content, /850/);
      assert.match(content, /120/);
      assert.match(content, /Cash on Delivery/);
      assert.match(content, /42 Mini Road, Dhaka/);
      assert.match(content, /Pending Confirmation/);
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('checkout without a customer email safely records no customer receipt and idempotent replay adds none', () => {
  const key = randomUUID();
  const payload = { customer: { name: 'No Email Buyer', phone: '880130000097' }, delivery: { address: '321 No Email Road', city: 'Dhaka' }, items: [{ productId: 'demo-01', quantity: 1 }] };
  const order = createOrder(payload, key);
  const row = db.prepare("SELECT status, attempt_count, last_error FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND event_type = 'customer_order_received'").get(order.orderNumber);
  assert.equal(row.status, 'NotAvailable');
  assert.equal(row.attempt_count, 0);
  assert.match(row.last_error, /did not provide an email/i);
  assert.equal(createOrder(payload, key).idempotentReplay, true);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND event_type = 'customer_order_received'").get(order.orderNumber).count, 1);
});

test('failed checkout creates neither an order nor a new-order email', () => {
  const key = randomUUID();
  const before = db.prepare("SELECT COUNT(*) AS count FROM order_notification_deliveries WHERE event_type = 'new_order'").get().count;
  assert.throws(() => createOrder({
    customer: { name: 'Invalid Customer', phone: '880130000098' },
    delivery: { address: '321 Checkout Road', city: 'Dhaka' },
    items: [{ productId: 'missing-product', quantity: 1 }]
  }, key), /not available to order/i);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM order_notification_deliveries WHERE event_type = 'new_order'").get().count, before);
});

test('owner and customer email templates contain the right event details and valid UTF-8 text', () => {
  const order = {
    orderNumber: 'MM-EMAIL-TEST', customerName: 'Test Buyer', customerPhone: '880130000001',
    deliveryAddress: 'Test Road 4', deliveryCity: 'Dhaka', paymentMethod: 'Cash on Delivery',
    createdAt: '2026-12-08 08:30:00', confirmedAt: '2026-12-08 08:40:00', shippedAt: '2026-12-08 09:00:00',
    totalBdt: 1_250, items: [{ name: 'Mini Racer', quantity: 2, lineTotalBdt: 1_100 }]
  };
  const newOrder = buildOrderEmailContent(order, 'new_order');
  assert.match(newOrder.text, /NEW ORDER.*PENDING CONFIRMATION/);
  assert.match(newOrder.text, /Test Road 4, Dhaka/);
  assert.match(newOrder.text, /Mini Racer/);
  assert.match(newOrder.text, /Payment method: Cash on Delivery/);
  assert.match(newOrder.text, /Order date:/);
  const shipped = buildOrderEmailContent(order, 'order_shipped');
  assert.match(shipped.text, /Hello Test Buyer/);
  assert.match(shipped.text, /Shipping status: Shipped/);
  assert.match(shipped.text, /Shipping date:/);
  assert.doesNotMatch(shipped.text, /tracking number|delivery service/i);
  assert.match(shipped.html, /Mini Racer/);
});

test('shipped status queues one customer email, missing customer email is Not Available, and failed mail can be retried', async () => {
  const order = makeOrder();
  db.prepare("UPDATE customers SET email = 'changed-later@example.invalid' WHERE phone = ?").run(String(testPhone));
  updateOrderStatus(order.orderNumber, { status: 'Confirmed' });
  updateOrderStatus(order.orderNumber, { status: 'Processing' });
  const shipped = updateOrderStatus(order.orderNumber, { status: 'Shipped' });
  assert.equal(shipped.notificationQueued, true);
  const initial = db.prepare("SELECT status, event_type, payload_json FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND event_type = 'order_shipped'").get(order.orderNumber);
  assert.equal(initial.status, 'Pending');
  assert.equal(JSON.parse(initial.payload_json).recipientEmail, 'test@example.invalid');
  updateOrderStatus(order.orderNumber, { status: 'Shipped' });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND event_type = 'order_shipped'").get(order.orderNumber).count, 1);
  const first = await dispatchPendingNotification(order.orderNumber, 'gmail', { eventType: 'order_shipped', sender: async () => { throw new Error('mock SMTP failure'); } });
  assert.equal(first.status, 'Failed');
  const retry = await retryConfirmationNotification(order.orderNumber, 'gmail', {
    eventType: 'order_shipped', senders: { gmail: async payload => { assert.equal(payload.orderNumber, order.orderNumber); return { providerMessageId: 'mock-shipping-id' }; } }
  });
  assert.equal(retry.status, 'Sent');
  assert.equal(getOrderDetails(order.orderNumber).notifications.shippedEmail.status, 'Sent');

  const noEmail = makeOrder({ email: '' });
  updateOrderStatus(noEmail.orderNumber, { status: 'Confirmed' });
  updateOrderStatus(noEmail.orderNumber, { status: 'Processing' });
  updateOrderStatus(noEmail.orderNumber, { status: 'Shipped' });
  assert.equal(getOrderDetails(noEmail.orderNumber).notifications.shippedEmail.status, 'NotAvailable');
  assert.match(getOrderDetails(noEmail.orderNumber).notifications.shippedEmail.lastError, /did not provide an email/i);
  let unavailableCalls = 0;
  const unavailableRetry = await retryConfirmationNotification(noEmail.orderNumber, 'gmail', {
    eventType: 'order_shipped', senders: { gmail: async () => { unavailableCalls += 1; return {}; } }
  });
  assert.equal(unavailableRetry.status, 'not_available');
  assert.equal(unavailableCalls, 0);
});

test('customer lifecycle emails queue once on each real transition and cancellation notifies customer and owner', async () => {
  const order = makeOrder();
  updateOrderStatus(order.orderNumber, { status: 'Confirmed' });
  updateOrderStatus(order.orderNumber, { status: 'Confirmed' });
  updateOrderStatus(order.orderNumber, { status: 'Processing' });
  updateOrderStatus(order.orderNumber, { status: 'Processing' });
  updateOrderStatus(order.orderNumber, { status: 'Shipped' });
  updateOrderStatus(order.orderNumber, { status: 'Shipped' });
  updateOrderStatus(order.orderNumber, { status: 'Delivered' });
  const rows = db.prepare(`SELECT event_type AS eventType, channel, status, payload_json AS payloadJson
    FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?)
    ORDER BY event_type, channel`).all(order.orderNumber);
  for (const eventType of ['customer_order_confirmed', 'customer_order_processing', 'order_shipped', 'customer_order_delivered']) {
    const row = rows.find(item => item.eventType === eventType && item.channel === 'gmail');
    assert.ok(row, `missing ${eventType}`);
    assert.equal(row.status, 'Pending');
    assert.equal(JSON.parse(row.payloadJson).recipientEmail, 'test@example.invalid');
    let sends = 0;
    const result = await dispatchPendingNotification(order.orderNumber, 'gmail', {
      eventType, sender: async (_channel, payload, options) => {
        sends += 1;
        assert.equal(options.eventType, eventType);
        assert.equal(payload.recipientEmail, 'test@example.invalid');
        return { providerMessageId: `mock-${eventType}` };
      }
    });
    assert.equal(result.status, 'Sent');
    assert.equal(sends, 1);
    assert.equal((await dispatchPendingNotification(order.orderNumber, 'gmail', {
      eventType, sender: async () => { sends += 1; return {}; }
    })).status, 'sent');
    assert.equal(sends, 1);
  }

  const cancelled = makeOrder();
  updateOrderStatus(cancelled.orderNumber, { status: 'Cancelled' });
  updateOrderStatus(cancelled.orderNumber, { status: 'Cancelled' });
  const cancelRows = db.prepare(`SELECT event_type AS eventType, channel, status, payload_json AS payloadJson
    FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?)
      AND event_type IN ('customer_order_cancelled', 'owner_order_cancelled') ORDER BY event_type`).all(cancelled.orderNumber);
  assert.deepEqual(cancelRows.map(row => [row.eventType, row.channel, row.status]), [
    ['customer_order_cancelled', 'gmail', 'Pending'], ['owner_order_cancelled', 'gmail', 'Pending']
  ]);
  assert.equal(JSON.parse(cancelRows.find(row => row.eventType === 'customer_order_cancelled').payloadJson).recipientEmail, 'test@example.invalid');
  assert.equal(JSON.parse(cancelRows.find(row => row.eventType === 'owner_order_cancelled').payloadJson).recipientEmail, null);
  for (const row of cancelRows) {
    const eventType = row.eventType;
    let sends = 0;
    const result = await dispatchPendingNotification(cancelled.orderNumber, 'gmail', {
      eventType, sender: async (_channel, payload) => {
        sends += 1;
        assert.equal(payload.recipientEmail, eventType === 'owner_order_cancelled' ? null : 'test@example.invalid');
        const content = buildOrderEmailContent(payload, eventType);
        assert.match(content.text, /Cancelled/);
        assert.match(content.text, new RegExp(cancelled.orderNumber));
        assert.doesNotMatch(content.text, /refund completed/i);
        return { providerMessageId: `mock-${eventType}` };
      }
    });
    assert.equal(result.status, 'Sent');
    assert.equal(sends, 1);
  }
});

const successfulSenders = {
  gmail: async () => ({ providerMessageId: 'mock-email-id' })
};

test('pending orders do not notify; confirmation creates and sends one Gmail owner record only after commit', async () => {
  const placed = makeOrder();
  persistedOrderNumber = placed.orderNumber;
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND event_type = 'order_confirmed'").get(placed.orderNumber).count, 0);

  const confirmation = updateOrderStatus(placed.orderNumber, { status: 'Confirmed' });
  assert.equal(confirmation.notificationQueued, true);
  assert.equal(confirmation.order.status, 'Confirmed');
  assert.equal(confirmation.order.notifications.gmail.status, 'Pending');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND event_type = 'order_confirmed'").get(placed.orderNumber).count, 1);

  let gmailCalls = 0;
  await dispatchConfirmationNotifications(placed.orderNumber, { senders: {
    gmail: async payload => { gmailCalls += 1; assert.equal(payload.orderNumber, placed.orderNumber); return successfulSenders.gmail(); }
  } });
  assert.equal(gmailCalls, 1);

  assert.equal(updateOrderStatus(placed.orderNumber, { status: 'Confirmed' }).notificationQueued, false);
  updateOrderStatus(placed.orderNumber, { status: 'Processing' });
  assert.equal(gmailCalls, 1);
  const confirmationView = getOrderConfirmation(placed.orderNumber);
  assert.equal(Object.hasOwn(confirmationView, 'notifications'), false);
  assert.equal(Object.hasOwn(confirmationView, 'customerPhone'), false);
  const detail = getOrderDetails(placed.orderNumber);
  assert.equal(detail.notifications.gmail.status, 'Sent');
  assert.equal(Object.hasOwn(detail.notifications.gmail, 'payloadJson'), false);
});

test('Gmail failures can be retried and WhatsApp is no longer an accepted channel', async () => {
  const gmailFailureOrder = makeOrder();
  updateOrderStatus(gmailFailureOrder.orderNumber, { status: 'Confirmed' });
  let gmailCalls = 0;
  await dispatchConfirmationNotifications(gmailFailureOrder.orderNumber, { senders: {
    gmail: async () => { gmailCalls += 1; throw new Error('mock smtp failure'); }
  } });
  assert.equal(getOrderDetails(gmailFailureOrder.orderNumber).notifications.gmail.status, 'Failed');
  await retryConfirmationNotification(gmailFailureOrder.orderNumber, 'gmail', { senders: {
    gmail: async () => { gmailCalls += 1; return successfulSenders.gmail(); }
  } });
  assert.equal(gmailCalls, 2);
  assert.equal(getOrderDetails(gmailFailureOrder.orderNumber).notifications.gmail.status, 'Sent');
  assert.deepEqual(await retryConfirmationNotification(gmailFailureOrder.orderNumber, 'whatsapp'), { status: 'InvalidChannel' });
});

test('missing provider settings are shown as not configured and never trigger real network calls', async () => {
  const order = makeOrder();
  updateOrderStatus(order.orderNumber, { status: 'Confirmed' });
  await dispatchConfirmationNotifications(order.orderNumber);
  const statuses = getOrderDetails(order.orderNumber).notifications;
  assert.equal(statuses.gmail.status, 'NotConfigured');
  assert.equal(statuses.gmail.retryable, true);
  assert.equal(Object.hasOwn(statuses, 'whatsapp'), false);
});

test('recurring worker recovers an expired Sending lease without a restart', async () => {
  const { createNotificationWorker } = await import('../server/notificationWorker.js');
  const order = makeOrder();
  updateOrderStatus(order.orderNumber, { status: 'Confirmed' });
  const worker = createNotificationWorker({
    intervalMs: 1_000, minChannelIntervalMs: 0, batchSize: 10,
    dispatch: dispatchPendingNotification
  });
  worker.start();
  await worker.runOnce(); // Let the initial pass finish before expiring the simulated lease.
  db.prepare(`UPDATE order_notification_deliveries SET status = 'Sending', attempt_count = 1,
    lease_token = 'expired-test-lease', lease_until = '2000-01-01T00:00:00.000Z'
    WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND channel = 'gmail'`).run(order.orderNumber);
  const deadline = Date.now() + 2_500;
  while (Date.now() < deadline && getOrderDetails(order.orderNumber).notifications.gmail.status !== 'Failed') {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await worker.stop();
  const statuses = getOrderDetails(order.orderNumber).notifications;
  assert.equal(statuses.gmail.status, 'Failed');
  assert.match(statuses.gmail.lastError, /Check provider history before retrying/);
});

test('worker drains more than 100 pending notifications in bounded batches', async () => {
  const { createNotificationWorker } = await import('../server/notificationWorker.js');
  const orders = Array.from({ length: 51 }, () => makeOrder());
  for (const order of orders) updateOrderStatus(order.orderNumber, { status: 'Confirmed' });
  const pendingBefore = db.prepare("SELECT COUNT(*) AS count FROM order_notification_deliveries WHERE status = 'Pending'").get().count;
  assert.ok(pendingBefore > 100);
  let sent = 0;
  const worker = createNotificationWorker({
    batchSize: 17, minChannelIntervalMs: 0,
    dispatch: async (orderNumber, channel, { eventType }) => {
      db.prepare(`UPDATE order_notification_deliveries SET status = 'Sent', sent_at = CURRENT_TIMESTAMP
        WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND channel = ? AND event_type = ? AND status = 'Pending'`)
        .run(orderNumber, channel, eventType);
      sent += 1;
    }
  });
  await worker.runOnce();
  assert.equal(sent, pendingBefore);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM order_notification_deliveries WHERE status = 'Pending'").get().count, 0);
  await worker.stop();
});

test('overlapping worker instances rely on atomic claims and never send a delivery twice', async () => {
  const { createNotificationWorker } = await import('../server/notificationWorker.js');
  const order = makeOrder();
  updateOrderStatus(order.orderNumber, { status: 'Confirmed' });
  db.prepare("UPDATE order_notification_deliveries SET status = 'NotAvailable', last_error = 'Isolated worker claim test.' WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND event_type = 'customer_order_confirmed'").run(order.orderNumber);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const calls = [];
  const dispatch = (orderNumber, channel) => dispatchPendingNotification(orderNumber, channel, {
    sender: async () => { calls.push(`${orderNumber}:${channel}`); await gate; return { providerMessageId: 'mock' }; }
  });
  const workerA = createNotificationWorker({ intervalMs: 60_000, minChannelIntervalMs: 0, dispatch });
  const workerB = createNotificationWorker({ intervalMs: 60_000, minChannelIntervalMs: 0, dispatch });
  const passA = workerA.runOnce();
  assert.strictEqual(workerA.runOnce(), passA);
  const passB = workerB.runOnce();
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline && calls.length < 1) await new Promise(resolve => setTimeout(resolve, 5));
  release();
  await Promise.all([passA, passB]);
  await Promise.all([workerA.stop(), workerB.stop()]);
  assert.equal(calls.length, 1);
  assert.equal(new Set(calls).size, 1);
  assert.equal(getOrderDetails(order.orderNumber).notifications.gmail.status, 'Sent');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND channel = 'whatsapp'").get(order.orderNumber).count, 0);
});

test('failed or uncertain deliveries are not retried automatically, and stop waits then prevents future work', async () => {
  const { createNotificationWorker } = await import('../server/notificationWorker.js');
  const uncertainOrder = makeOrder();
  updateOrderStatus(uncertainOrder.orderNumber, { status: 'Confirmed' });
  let attempts = 0;
  const failed = await dispatchPendingNotification(uncertainOrder.orderNumber, 'gmail', {
    sender: async () => { attempts += 1; throw new Error('timeout after request may have reached provider'); }
  });
  assert.equal(failed.status, 'Failed');
  const noRetryWorker = createNotificationWorker({ minChannelIntervalMs: 0, dispatch: async (orderNumber, channel, { eventType }) => {
    if (channel === 'gmail' && eventType === 'order_confirmed') attempts += 1;
    db.prepare("UPDATE order_notification_deliveries SET status = 'Sent' WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND channel = ? AND event_type = ? AND status = 'Pending'")
      .run(orderNumber, channel, eventType);
  } });
  await noRetryWorker.runOnce();
  assert.equal(attempts, 1);
  const uncertainStatus = getOrderDetails(uncertainOrder.orderNumber).notifications.gmail;
  assert.equal(uncertainStatus.status, 'Failed');
  assert.match(uncertainStatus.lastError, /may be uncertain/);
  assert.equal(uncertainStatus.attemptCount, 1);
  await noRetryWorker.stop();

  const shutdownOrder = makeOrder();
  updateOrderStatus(shutdownOrder.orderNumber, { status: 'Confirmed' });
  let stopGateRelease;
  const stopGate = new Promise(resolve => { stopGateRelease = resolve; });
  const calls = [];
  const worker = createNotificationWorker({
    intervalMs: 1_000, minChannelIntervalMs: 0,
    dispatch: async (_orderNumber, channel) => { calls.push(channel); await stopGate; }
  });
  worker.start();
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline && calls.length === 0) await new Promise(resolve => setTimeout(resolve, 5));
  const stopping = worker.stop();
  stopGateRelease();
  await stopping;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls.length, 1);
});

test('database migration and sanitized notification status are present in the disposable store', () => {
  assert.equal(db.prepare('SELECT 1 AS ok FROM schema_migrations WHERE version = 11').get()?.ok, 1);
  assert.equal(db.prepare("SELECT status FROM orders WHERE order_number = 'MM-LEGACY-CONFIRMED'").get()?.status, 'Confirmed');
  assert.equal(db.prepare("SELECT status || ':' || event_type AS result FROM order_notification_deliveries WHERE order_id = 1 AND channel = 'gmail'").get()?.result, 'Sent:order_confirmed');
  assert.equal(db.prepare("SELECT status || ':' || last_error AS result FROM order_notification_deliveries WHERE order_id = 1 AND channel = 'whatsapp'").get()?.result, 'NotAvailable:WhatsApp notifications are disabled; no further WhatsApp sends will be attempted.');
  assert.ok(db.prepare('PRAGMA table_info(orders)').all().some(column => column.name === 'confirmed_at'));
  const columns = db.prepare('PRAGMA table_info(order_notification_deliveries)').all().map(column => column.name);
  assert.ok(columns.includes('payload_json'));
  assert.ok(columns.includes('lease_token'));
  assert.deepEqual(db.prepare('SELECT channel FROM notification_channel_throttles ORDER BY channel').all().map(row => row.channel), ['gmail']);
  const reopened = new Database(process.env.MINI_MOTORS_DB_PATH);
  assert.equal(reopened.prepare('SELECT status FROM orders WHERE order_number = ?').get(persistedOrderNumber)?.status, 'Processing');
  assert.equal(reopened.prepare("SELECT COUNT(*) AS count FROM order_notification_deliveries WHERE order_id = (SELECT id FROM orders WHERE order_number = ?) AND status = 'Sent'").get(persistedOrderNumber).count, 1);
  reopened.close();
});
