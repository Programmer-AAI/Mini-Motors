import { randomUUID } from 'node:crypto';
import { db } from './db/database.js';
import { isNotificationConfigured, safeNotificationError, sendConfiguredNotification } from './notificationProviders.js';

const channels = ['gmail'];
const leaseDurationMs = 90_000;
const staleAttemptText = 'The previous delivery ended without a recorded result. Check provider history before retrying.';
const configuredChannelInterval = process.env.MINI_MOTORS_NOTIFICATION_MIN_CHANNEL_INTERVAL_MS;
export const notificationMinChannelIntervalMs = configuredChannelInterval == null || configuredChannelInterval.trim() === ''
  ? 1_000
  : Number(configuredChannelInterval);
if (!Number.isInteger(notificationMinChannelIntervalMs) || notificationMinChannelIntervalMs < 0 || notificationMinChannelIntervalMs > 60_000) {
  throw new Error('MINI_MOTORS_NOTIFICATION_MIN_CHANNEL_INTERVAL_MS must be an integer from 0 to 60000.');
}

export function queueNotification(orderId, channel, eventType, payload, status = 'Pending', lastError = null) {
  if (channel !== 'gmail') throw new Error('Only Gmail notifications are supported.');
  const insert = db.prepare(`
    INSERT INTO order_notification_deliveries (order_id, channel, event_type, status, payload_json, last_error)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(order_id, channel, event_type) DO NOTHING
  `);
  insert.run(orderId, channel, eventType, status, JSON.stringify(payload), lastError);
}

export function queueConfirmationNotifications(orderId, payload) {
  for (const channel of channels) queueNotification(orderId, channel, 'order_confirmed', payload);
}

export function getNotificationStatuses(orderId) {
  const empty = () => ({
    status: 'NotConfigured', attemptCount: 0, sentAt: null,
    lastError: 'No notification record exists for this order.', retryable: false, exists: false
  });
  const statuses = {
    gmail: empty(), newOrderEmail: empty(), customerOrderEmail: empty(),
    confirmedCustomerEmail: empty(), processingEmail: empty(), shippedEmail: empty(),
    deliveredEmail: empty(), cancelledCustomerEmail: empty(), cancelledOwnerEmail: empty()
  };
  const rows = db.prepare(`
    SELECT channel, event_type AS eventType, status, attempt_count AS attemptCount,
      sent_at AS sentAt, last_error AS lastError
    FROM order_notification_deliveries WHERE order_id = ?
  `).all(orderId);
  for (const row of rows) {
    const key = row.eventType === 'new_order' ? 'newOrderEmail'
      : row.eventType === 'customer_order_received' ? 'customerOrderEmail'
      : row.eventType === 'customer_order_confirmed' ? 'confirmedCustomerEmail'
      : row.eventType === 'customer_order_processing' ? 'processingEmail'
      : row.eventType === 'order_shipped' ? 'shippedEmail' : row.channel;
    const eventKey = row.eventType === 'customer_order_delivered' ? 'deliveredEmail'
      : row.eventType === 'customer_order_cancelled' ? 'cancelledCustomerEmail'
        : row.eventType === 'owner_order_cancelled' ? 'cancelledOwnerEmail' : key;
    if (statuses[eventKey]) statuses[eventKey] = { ...row, retryable: ['Pending', 'Failed', 'NotConfigured'].includes(row.status), exists: true };
  }
  return statuses;
}

function orderIdFor(orderNumber) {
  return db.prepare('SELECT id FROM orders WHERE order_number = ?').get(orderNumber)?.id ?? null;
}

function markUnconfigured(orderId, channel, eventType) {
  db.prepare(`
    UPDATE order_notification_deliveries
    SET status = 'NotConfigured', last_error = 'Notification channel is not configured.',
      lease_token = NULL, lease_until = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE order_id = ? AND channel = ? AND event_type = ? AND status IN ('Pending', 'Failed', 'NotConfigured')
  `).run(orderId, channel, eventType);
}

function claimDelivery(orderId, channel, eventType, { retry = false } = {}) {
  const token = randomUUID();
  const now = new Date();
  const nowIso = now.toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = db.prepare(`
      SELECT id, status, attempt_count AS attemptCount, lease_until AS leaseUntil
      FROM order_notification_deliveries WHERE order_id = ? AND channel = ? AND event_type = ?
    `).get(orderId, channel, eventType);
    if (!current) { db.exec('COMMIT'); return { reason: 'missing' }; }
    if (current.status === 'Sent') { db.exec('COMMIT'); return { reason: 'sent' }; }
    if (current.status === 'NotAvailable') { db.exec('COMMIT'); return { reason: 'not_available' }; }
    if (current.status === 'Sending') {
      if (current.leaseUntil && current.leaseUntil > nowIso) { db.exec('COMMIT'); return { reason: 'sending' }; }
      db.prepare(`
        UPDATE order_notification_deliveries SET status = 'Failed', lease_token = NULL,
          lease_until = NULL, last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'Sending'
      `).run(staleAttemptText, current.id);
      db.exec('COMMIT');
      return { reason: 'uncertain' };
    }
    if (current.status === 'Pending' && current.attemptCount > 0 && !retry) {
      db.prepare(`UPDATE order_notification_deliveries SET status = 'Failed', lease_token = NULL,
        lease_until = NULL, last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .run(staleAttemptText, current.id);
      db.exec('COMMIT');
      return { reason: 'uncertain' };
    }
    if (current.status !== 'Pending' && !retry) { db.exec('COMMIT'); return { reason: 'retry_required' }; }
    let throttle = db.prepare('SELECT next_allowed_at AS nextAllowedAt FROM notification_channel_throttles WHERE channel = ?').get(channel);
    if (!throttle) {
      db.prepare("INSERT INTO notification_channel_throttles (channel, next_allowed_at) VALUES (?, '1970-01-01T00:00:00.000Z')").run(channel);
      throttle = { nextAllowedAt: '1970-01-01T00:00:00.000Z' };
    }
    const nextAllowedMs = Date.parse(throttle.nextAllowedAt);
    if (Number.isFinite(nextAllowedMs) && nextAllowedMs > now.getTime()) {
      db.exec('COMMIT');
      return { reason: 'rate_limited', retryAfterMs: nextAllowedMs - now.getTime() };
    }
    const leaseUntil = new Date(now.getTime() + leaseDurationMs).toISOString();
    db.prepare('UPDATE notification_channel_throttles SET next_allowed_at = ? WHERE channel = ?')
      .run(new Date(now.getTime() + notificationMinChannelIntervalMs).toISOString(), channel);
    db.prepare(`
      UPDATE order_notification_deliveries SET status = 'Sending', attempt_count = attempt_count + 1,
        lease_token = ?, lease_until = ?, last_error = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(token, leaseUntil, current.id);
    db.exec('COMMIT');
    return { token, attempt: current.attemptCount + 1 };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function recordResult(orderId, channel, eventType, token, { status, error = null, providerMessageId = null }) {
  const result = db.prepare(`
    UPDATE order_notification_deliveries SET status = ?, last_error = ?,
      provider_message_id = ?, sent_at = CASE WHEN ? = 'Sent' THEN CURRENT_TIMESTAMP ELSE sent_at END,
      lease_token = NULL, lease_until = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE order_id = ? AND channel = ? AND event_type = ? AND status = 'Sending' AND lease_token = ?
  `).run(status, error, providerMessageId, status, orderId, channel, eventType, token);
  return result.changes === 1;
}

async function deliver(orderId, channel, eventType, { retry = false, sender = sendConfiguredNotification } = {}) {
  const payloadRow = db.prepare(`
    SELECT id AS deliveryId, status, attempt_count AS attemptCount, payload_json AS payloadJson
    FROM order_notification_deliveries WHERE order_id = ? AND channel = ? AND event_type = ?
  `).get(orderId, channel, eventType);
  if (!payloadRow) {
    if (retry) console.info(`[order-notification-retry] record_selected channel=${channel} event=${eventType} status=missing`);
    return { status: 'Missing' };
  }

  if (retry) {
    console.info(`[order-notification-retry] record_selected order_id=${orderId} delivery_id=${payloadRow.deliveryId} channel=${channel} event=${eventType} status=${payloadRow.status} attempts=${payloadRow.attemptCount}`);
  }

  const pendingPayload = JSON.parse(payloadRow.payloadJson);
  if (sender === sendConfiguredNotification && !isNotificationConfigured(channel, { eventType, recipient: pendingPayload.recipientEmail })) {
    markUnconfigured(orderId, channel, eventType);
    console.info(`[order-notification] channel=${channel} event=${eventType} order_id=${orderId} status=not_configured`);
    if (retry) console.info(`[order-notification-retry] claim_rejected delivery_id=${payloadRow.deliveryId} channel=${channel} event=${eventType} reason=not_configured`);
    return { status: 'NotConfigured' };
  }

  const claim = claimDelivery(orderId, channel, eventType, { retry });
  if (!claim.token) {
    if (retry) console.info(`[order-notification-retry] claim_rejected delivery_id=${payloadRow.deliveryId} channel=${channel} event=${eventType} reason=${claim.reason}`);
    return { status: claim.reason, retryAfterMs: claim.retryAfterMs };
  }
  if (retry) console.info(`[order-notification-retry] claim_acquired delivery_id=${payloadRow.deliveryId} channel=${channel} event=${eventType} attempt=${claim.attempt}`);
  try {
    const payload = JSON.parse(payloadRow.payloadJson);
    if (sender === sendConfiguredNotification && channel === 'gmail') {
      console.info(`[order-notification-retry] nodemailer_invocation delivery_id=${payloadRow.deliveryId} event=${eventType}`);
    }
    const result = await sender(channel, payload, { eventType });
    const saved = recordResult(orderId, channel, eventType, claim.token, {
      status: 'Sent', providerMessageId: result?.providerMessageId || null
    });
    if (!saved) {
      console.warn(`[order-notification] channel=${channel} event=${eventType} order_id=${orderId} status=stale_result`);
      return { status: 'StaleResult', attempt: claim.attempt };
    }
    console.info(`[order-notification] channel=${channel} event=${eventType} order_id=${orderId} attempt=${claim.attempt} status=sent`);
    if (retry) console.info(`[order-notification-retry] final_status delivery_id=${payloadRow.deliveryId} event=${eventType} status=Sent attempt=${claim.attempt}`);
    return { status: 'Sent', attempt: claim.attempt };
  } catch (error) {
    const message = safeNotificationError(error);
    const saved = recordResult(orderId, channel, eventType, claim.token, { status: 'Failed', error: message });
    console.warn(`[order-notification] channel=${channel} event=${eventType} order_id=${orderId} attempt=${claim.attempt} status=failed reason=${message}`);
    if (retry) console.info(`[order-notification-retry] final_status delivery_id=${payloadRow.deliveryId} event=${eventType} status=${saved ? 'Failed' : 'StaleResult'} attempt=${claim.attempt}`);
    return { status: saved ? 'Failed' : 'StaleResult', error: message, attempt: claim.attempt };
  }
}

export async function dispatchConfirmationNotifications(orderNumber, options = {}) {
  const orderId = orderIdFor(orderNumber);
  if (!orderId) return { gmail: { status: 'Missing' } };
  const sender = options.senders
    ? (channel, payload) => options.senders[channel](payload)
    : sendConfiguredNotification;
  const gmail = await deliver(orderId, 'gmail', 'order_confirmed', { sender });
  return { gmail };
}

export async function retryConfirmationNotification(orderNumber, channel, { senders, eventType = 'order_confirmed' } = {}) {
  if (!channels.includes(channel)) return { status: 'InvalidChannel' };
  const orderId = orderIdFor(orderNumber);
  if (!orderId) return { status: 'MissingOrder' };
  const sender = senders ? (_channel, payload) => senders[channel](payload) : sendConfiguredNotification;
  return deliver(orderId, channel, eventType, { retry: true, sender });
}

export async function dispatchPendingNotification(orderNumber, channel, { eventType = 'order_confirmed', sender = sendConfiguredNotification } = {}) {
  if (!channels.includes(channel)) return { status: 'InvalidChannel' };
  const orderId = orderIdFor(orderNumber);
  if (!orderId) return { status: 'MissingOrder' };
  return deliver(orderId, channel, eventType, { sender });
}

export function recoverExpiredNotificationLeases(now = new Date().toISOString()) {
  const result = db.prepare(`
    UPDATE order_notification_deliveries SET status = 'Failed', lease_token = NULL,
      lease_until = NULL, last_error = ?, updated_at = CURRENT_TIMESTAMP
    WHERE status = 'Sending' AND (lease_until IS NULL OR lease_until <= ?)
  `).run(staleAttemptText, now);
  const anomalousPending = db.prepare(`
    UPDATE order_notification_deliveries SET status = 'Failed', lease_token = NULL,
      lease_until = NULL, last_error = ?, updated_at = CURRENT_TIMESTAMP
    WHERE status = 'Pending' AND attempt_count > 0
  `).run(staleAttemptText);
  return result.changes + anomalousPending.changes;
}

export function listPendingNotificationBatch(limit = 50) {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
  return db.prepare(`
    SELECT d.id AS deliveryId, o.order_number AS orderNumber, d.channel, d.event_type AS eventType
    FROM order_notification_deliveries d JOIN orders o ON o.id = d.order_id
    WHERE d.status = 'Pending' AND d.attempt_count = 0 AND d.channel = 'gmail'
    ORDER BY d.id LIMIT ?
  `).all(safeLimit);
}
