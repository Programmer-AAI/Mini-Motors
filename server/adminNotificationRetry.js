import { retryConfirmationNotification } from './orderNotifications.js';
import { getOrderDetails } from './adminService.js';

const targets = {
  gmail: { channel: 'gmail', eventType: 'order_confirmed', notificationKey: 'gmail' },
  'new-order-email': { channel: 'gmail', eventType: 'new_order', notificationKey: 'newOrderEmail' },
  'customer-order-email': { channel: 'gmail', eventType: 'customer_order_received', notificationKey: 'customerOrderEmail' },
  'confirmed-customer-email': { channel: 'gmail', eventType: 'customer_order_confirmed', notificationKey: 'confirmedCustomerEmail' },
  'processing-email': { channel: 'gmail', eventType: 'customer_order_processing', notificationKey: 'processingEmail' },
  'shipped-email': { channel: 'gmail', eventType: 'order_shipped', notificationKey: 'shippedEmail' },
  'delivered-email': { channel: 'gmail', eventType: 'customer_order_delivered', notificationKey: 'deliveredEmail' },
  'cancelled-customer-email': { channel: 'gmail', eventType: 'customer_order_cancelled', notificationKey: 'cancelledCustomerEmail' },
  'cancelled-owner-email': { channel: 'gmail', eventType: 'owner_order_cancelled', notificationKey: 'cancelledOwnerEmail' }
};

const rejectedResults = {
  sent: [409, 'This notification has already been sent.'],
  sending: [409, 'A delivery attempt is already in progress.'],
  uncertain: [409, 'The previous delivery outcome is uncertain. Check provider history before retrying.'],
  retry_required: [409, 'This notification requires an explicit retry.'],
  not_available: [409, 'This notification is not available for delivery.'],
  StaleResult: [409, 'The delivery attempt finished, but its result could not be recorded. Check provider history before retrying.'],
  Missing: [404, 'Notification record not found.'],
  MissingOrder: [404, 'Order not found.'],
  InvalidChannel: [400, 'Choose a valid notification.']
};

export function createAdminNotificationRetryHandler({
  retryNotification = retryConfirmationNotification,
  readOrderDetails = getOrderDetails,
  logger = console
} = {}) {
  return async (req, res, next) => {
    const target = targets[req.params.channel];
    if (!target) {
      logger.info('[admin-notification-retry] request_rejected channel=invalid event=unknown reason=invalid_target');
      return res.status(400).json({ status: 'InvalidChannel', retryAccepted: false, deliverySucceeded: false, error: 'Choose a valid notification.' });
    }

    logger.info(`[admin-notification-retry] request_received channel=${target.channel} event=${target.eventType}`);
    try {
      const result = await retryNotification(req.params.orderNumber, target.channel, target);
      const order = readOrderDetails(req.params.orderNumber);
      const notification = order?.notifications?.[target.notificationKey] || null;

      if (result.status === 'Sent' || result.status === 'Failed') {
        const deliverySucceeded = result.status === 'Sent';
        const retryAccepted = Number.isInteger(result.attempt);
        logger.info(`[admin-notification-retry] response channel=${target.channel} event=${target.eventType} status=${result.status} retry_accepted=${retryAccepted}`);
        return res.json({
          status: result.status,
          retryAccepted,
          deliverySucceeded,
          error: deliverySucceeded ? null : notification?.lastError || result.error || 'The email delivery attempt failed.',
          notification,
          order
        });
      }

      const [statusCode, message] = rejectedResults[result.status] || [409, 'The notification retry could not be started.'];
      if (result.status === 'rate_limited') {
        const seconds = Math.max(1, Math.ceil((result.retryAfterMs || 1_000) / 1_000));
        logger.info(`[admin-notification-retry] response channel=${target.channel} event=${target.eventType} status=rate_limited`);
        return res.status(429).json({ status: result.status, retryAccepted: false, deliverySucceeded: false, error: `This channel is rate limited. Wait about ${seconds} seconds, then retry.`, notification, order });
      }
      logger.info(`[admin-notification-retry] response channel=${target.channel} event=${target.eventType} status=${result.status} retry_accepted=false`);
      return res.status(statusCode).json({
        status: result.status,
        retryAccepted: Number.isInteger(result.attempt),
        deliverySucceeded: false,
        error: notification?.lastError || message,
        notification,
        order
      });
    } catch (error) {
      logger.warn(`[admin-notification-retry] request_failed channel=${target.channel} event=${target.eventType} reason=${error?.name || 'Error'}`);
      next(error);
    }
  };
}
