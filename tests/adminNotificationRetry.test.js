import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import express from 'express';

const testRoot = mkdtempSync(join(tmpdir(), 'mini-motors-admin-retry-'));
process.env.NODE_ENV = 'test';
process.env.MINI_MOTORS_DB_PATH = join(testRoot, 'retry-test.sqlite');
process.env.MINI_MOTORS_UPLOAD_DIR = join(testRoot, 'uploads');
process.env.MINI_MOTORS_BACKUP_DIR = join(testRoot, 'backups');
process.env.MINI_MOTORS_NOTIFICATION_MIN_CHANNEL_INTERVAL_MS = '0';
for (const key of ['GMAIL_USER', 'GMAIL_APP_PASSWORD', 'ORDER_NOTIFICATION_EMAIL']) delete process.env[key];

let db;
let createOrder;
let getOrderDetails;
let retryConfirmationNotification;
let createAdminNotificationRetryHandler;
let isNotificationWorkerEnabled;
let httpServer;
let baseUrl;
let testPhone = 880130002000;

before(async () => {
  ({ db } = await import('../server/db/database.js'));
  ({ createOrder } = await import('../server/db/orders.js'));
  ({ getOrderDetails } = await import('../server/adminService.js'));
  ({ retryConfirmationNotification } = await import('../server/orderNotifications.js'));
  ({ createAdminNotificationRetryHandler } = await import('../server/adminNotificationRetry.js'));
  ({ isNotificationWorkerEnabled } = await import('../server/notificationWorker.js'));
  db.prepare('UPDATE store_settings SET delivery_charge_bdt = 120 WHERE id = 1').run();
  db.prepare("UPDATE products SET is_sample = 0, is_active = 1, price_bdt = 850 WHERE id = 'demo-01'").run();
  db.prepare("UPDATE product_stock SET quantity = 100 WHERE product_id = 'demo-01'").run();
});

after(async () => {
  if (httpServer?.listening) await new Promise(resolve => httpServer.close(resolve));
  db?.close();
  rmSync(testRoot, { recursive: true, force: true });
});

function makeOrder() {
  testPhone += 1;
  const created = createOrder({
    customer: { name: 'Disposable Retry Test', phone: String(testPhone), email: 'test@example.invalid' },
    delivery: { address: '123 Test Road', city: 'Dhaka' },
    items: [{ productId: 'demo-01', quantity: 1 }]
  }, randomUUID());
  db.prepare(`UPDATE order_notification_deliveries SET status='Failed', attempt_count=0,
    last_error='Prior mocked failure', lease_token=NULL, lease_until=NULL
    WHERE order_id=(SELECT id FROM orders WHERE order_number=?) AND event_type='new_order' AND channel='gmail'`).run(created.orderNumber);
  return created.orderNumber;
}

async function startApi(mockSender, logs = []) {
  if (httpServer?.listening) await new Promise(resolve => httpServer.close(resolve));
  const app = express();
  app.use(express.json());
  app.post('/api/admin/orders/:orderNumber/notifications/:channel/retry', createAdminNotificationRetryHandler({
    retryNotification: (orderNumber, channel, target) => retryConfirmationNotification(orderNumber, channel, {
      eventType: target.eventType,
      senders: { [channel]: payload => mockSender(payload, target) }
    }),
    readOrderDetails: getOrderDetails,
    logger: { info: message => logs.push(message), warn: message => logs.push(message) }
  }));
  httpServer = createServer(app);
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
}

async function postRetry(orderNumber) {
  return fetch(`${baseUrl}/api/admin/orders/${encodeURIComponent(orderNumber)}/notifications/new-order-email/retry`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
}

function rowFor(orderNumber) {
  return db.prepare(`SELECT d.status,d.attempt_count AS attemptCount,d.event_type AS eventType,d.channel
    FROM order_notification_deliveries d JOIN orders o ON o.id=d.order_id
    WHERE o.order_number=? AND d.event_type='new_order' AND d.channel='gmail'`).get(orderNumber);
}

test('admin retry API selects new_order/Gmail and records one failed mocked attempt with a safe reason', async () => {
  const logs = [];
  await startApi(async (_payload, target) => {
    assert.equal(target.eventType, 'new_order');
    throw Object.assign(new Error('private customer data and credentials'), { code: 'ETIMEDOUT', timeoutType: 'CONNECT_TIMEOUT' });
  }, logs);
  const orderNumber = makeOrder();
  const response = await postRetry(orderNumber);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.status, 'Failed');
  assert.equal(result.retryAccepted, true);
  assert.equal(result.deliverySucceeded, false);
  assert.match(result.error, /before message submission/);
  assert.doesNotMatch(result.error, /private customer|credentials/);
  assert.deepEqual(rowFor(orderNumber), { status: 'Failed', attemptCount: 1, eventType: 'new_order', channel: 'gmail' });
  assert.ok(logs.some(line => line.includes('request_received channel=gmail event=new_order')));
  assert.ok(logs.some(line => line.includes('retry_accepted=true')));
});

test('admin retry API reports a successful mocked delivery as Sent', async () => {
  await startApi(async (_payload, target) => {
    assert.equal(target.channel, 'gmail');
    assert.equal(target.eventType, 'new_order');
    return { providerMessageId: 'mock-provider-id' };
  });
  const orderNumber = makeOrder();
  const response = await postRetry(orderNumber);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.status, 'Sent');
  assert.equal(result.retryAccepted, true);
  assert.equal(result.deliverySucceeded, true);
  assert.equal(result.notification.status, 'Sent');
  assert.deepEqual(rowFor(orderNumber), { status: 'Sent', attemptCount: 1, eventType: 'new_order', channel: 'gmail' });
});

test('concurrent retry requests cannot create overlapping provider sends', async () => {
  let releaseSender;
  let markSenderStarted;
  const senderStarted = new Promise(resolve => { markSenderStarted = resolve; });
  const senderReleased = new Promise(resolve => { releaseSender = resolve; });
  let senderCalls = 0;
  await startApi(async () => {
    senderCalls += 1;
    markSenderStarted();
    await senderReleased;
    return { providerMessageId: 'mock-concurrent-id' };
  });
  const orderNumber = makeOrder();
  const firstRequest = postRetry(orderNumber);
  await senderStarted;
  const secondResponse = await postRetry(orderNumber);
  const secondResult = await secondResponse.json();
  assert.equal(secondResponse.status, 409);
  assert.equal(secondResult.status, 'sending');
  assert.equal(secondResult.retryAccepted, false);
  releaseSender();
  const firstResponse = await firstRequest;
  const firstResult = await firstResponse.json();
  assert.equal(firstResult.status, 'Sent');
  assert.equal(senderCalls, 1);
  assert.deepEqual(rowFor(orderNumber), { status: 'Sent', attemptCount: 1, eventType: 'new_order', channel: 'gmail' });
});

function fakeElement() {
  return {
    dataset: {}, classList: { toggle() {} }, elements: {}, hidden: false, disabled: false,
    addEventListener() {}, scrollIntoView() {}, querySelector() { return fakeElement(); }
  };
}

async function runAdminRetryUi(result) {
  const listeners = {};
  const elements = new Map();
  const toast = fakeElement();
  let postPath = '';
  let orderRefreshes = 0;
  let buttonLog = '';
  const response = (status, body) => ({ status, ok: status >= 200 && status < 300, async json() { return body; } });
  const document = {
    querySelector: selector => selector === '#toast' ? toast : (elements.get(selector) || (elements.set(selector, fakeElement()), elements.get(selector))),
    querySelectorAll: () => [],
    addEventListener(type, listener) { listeners[type] = listener; }
  };
  const context = {
    document,
    window: { location: { replace() {} }, confirm: () => false, prompt: () => null },
    Headers, Blob, URLSearchParams, Date, Number, String, Boolean, Math,
    CSS: { escape: value => value },
    setTimeout: () => 1, clearTimeout() {},
    console: { info(message) { buttonLog += message; }, warn() {} },
    fetch: async (path, options = {}) => {
      if (path === '/api/admin/session') return response(401, { error: 'Unauthenticated.' });
      if (String(path).includes('/notifications/new-order-email/retry')) { postPath = path; return response(200, result); }
      if (String(path).startsWith('/api/admin/orders/')) {
        orderRefreshes += 1;
        const savedError = result.error || result.notification?.lastError || result.order?.notifications?.newOrderEmail?.lastError;
        return response(200, { order: { orderNumber: 'MM-UI-TEST', notifications: { newOrderEmail: { status: result.status, lastError: savedError, attemptCount: 1 } }, items: [] } });
      }
      throw new Error(`Unexpected mocked request: ${String(path)}`);
    }
  };
  runInNewContext(readFileSync(new URL('../admin.js', import.meta.url), 'utf8'), context);
  const button = { dataset: { orderNumber: 'MM-UI-TEST', retryNotification: 'new-order-email' }, disabled: false };
  await listeners.click({ target: { closest(selector) { return selector === '[data-retry-notification]' ? button : null; } } });
  return { toast, postPath, orderRefreshes, buttonLog };
}

test('admin UI differentiates successful and failed delivery and refreshes the order details', async () => {
  const success = await runAdminRetryUi({ status: 'Sent', order: { notifications: { newOrderEmail: { status: 'Sent' } } } });
  assert.match(success.toast.textContent, /Gmail accepted the email/);
  assert.match(success.postPath, /notifications\/new-order-email\/retry/);
  assert.equal(success.orderRefreshes, 1);
  assert.match(success.buttonLog, /button_clicked channel=gmail event=new_order/);

  const failure = await runAdminRetryUi({ status: 'Failed', order: { notifications: { newOrderEmail: { status: 'Failed', lastError: 'Mock SMTP failure reason.' } } } });
  assert.match(failure.toast.textContent, /Retry attempt failed: Mock SMTP failure reason/);
  assert.equal(failure.orderRefreshes, 1);
});

test('notification worker can be paused with an explicit reversible setting', () => {
  assert.equal(isNotificationWorkerEnabled('false'), false);
  assert.equal(isNotificationWorkerEnabled('off'), false);
  assert.equal(isNotificationWorkerEnabled('true'), true);
  assert.equal(isNotificationWorkerEnabled(''), true);
  assert.throws(() => isNotificationWorkerEnabled('disabled-ish'), /must be true or false/);
});
