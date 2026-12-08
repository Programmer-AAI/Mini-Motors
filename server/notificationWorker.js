import {
  dispatchPendingNotification, listPendingNotificationBatch,
  notificationMinChannelIntervalMs, recoverExpiredNotificationLeases
} from './orderNotifications.js';

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export function isNotificationWorkerEnabled(value = process.env.MINI_MOTORS_NOTIFICATION_WORKER_ENABLED) {
  if (value == null || String(value).trim() === '') return true;
  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  throw new Error('MINI_MOTORS_NOTIFICATION_WORKER_ENABLED must be true or false.');
}

export function createNotificationWorker({
  intervalMs = Number(process.env.MINI_MOTORS_NOTIFICATION_WORKER_INTERVAL_MS || 5_000),
  batchSize = Number(process.env.MINI_MOTORS_NOTIFICATION_WORKER_BATCH_SIZE || 50),
  minChannelIntervalMs = notificationMinChannelIntervalMs,
  dispatch = dispatchPendingNotification,
  listBatch = listPendingNotificationBatch,
  recover = recoverExpiredNotificationLeases,
  logger = console
} = {}) {
  for (const [name, value, min, max] of [
    ['MINI_MOTORS_NOTIFICATION_WORKER_INTERVAL_MS', intervalMs, 1_000, 60_000],
    ['MINI_MOTORS_NOTIFICATION_WORKER_BATCH_SIZE', batchSize, 1, 100],
    ['MINI_MOTORS_NOTIFICATION_MIN_CHANNEL_INTERVAL_MS', minChannelIntervalMs, 0, 60_000]
  ]) {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${name} must be an integer from ${min} to ${max}.`);
    }
  }

  let started = false;
  let stopped = false;
  let timer = null;
  let activePass = null;
  const lastChannelStart = new Map();

  async function runPass() {
    recover();
    while (!stopped) {
      const batch = listBatch(batchSize);
      if (!batch.length) return;

      for (const notification of batch) {
        if (stopped) return;
        const previousStart = lastChannelStart.get(notification.channel);
        if (previousStart !== undefined) {
          const remaining = minChannelIntervalMs - (Date.now() - previousStart);
          if (remaining > 0) await sleep(remaining);
        }
        if (stopped) return;

        lastChannelStart.set(notification.channel, Date.now());
        try {
          const result = await dispatch(notification.orderNumber, notification.channel, { eventType: notification.eventType });
          if (result?.status === 'rate_limited') {
            await sleep(Math.max(1, result.retryAfterMs || minChannelIntervalMs));
          }
        } catch (error) {
          logger.warn(`[order-notification-worker] channel=${notification.channel} delivery_id=${notification.deliveryId} status=deferred reason=${error?.name || 'Error'}`);
          // A DB/claim error can leave this item Pending. End this pass to avoid a tight loop;
          // the next scheduled pass will try again after the configured interval.
          return;
        }
      }
    }
  }

  function runOnce() {
    if (stopped) return Promise.resolve();
    if (activePass) return activePass;
    activePass = runPass()
      .catch(error => logger.warn(`[order-notification-worker] pass_failed reason=${error?.name || 'Error'}`))
      .finally(() => { activePass = null; });
    return activePass;
  }

  function schedule(delayMs) {
    if (!started || stopped) return;
    timer = setTimeout(async () => {
      timer = null;
      await runOnce();
      schedule(intervalMs);
    }, delayMs);
    timer.unref?.();
  }

  function start() {
    if (started || stopped) return;
    started = true;
    schedule(0); // Includes startup recovery; subsequent passes keep running without a restart.
  }

  async function stop() {
    stopped = true;
    started = false;
    if (timer) clearTimeout(timer);
    timer = null;
    // Let an in-flight provider operation finish; no future row or DB transaction is started.
    if (activePass) await activePass;
  }

  return { start, stop, runOnce };
}
