import express from 'express';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { assetsDirectory, productUploadsDirectory } from './db/paths.js';
import { db, getPublicProductById, getPublicProducts } from './db/database.js';
import { createOrder, getCheckoutConfig, getOrderConfirmation, OrderInputError } from './db/orders.js';
import {
  archiveProduct, AdminServiceError, createProduct, getDashboardOverview, getOrderDetails,
  getStoreSettings, listAdminProducts, listOrders, saveProductImage, updateOrderStatus,
  updateProduct, updateProductStock, updateStoreSettings
} from './adminService.js';
import { adminLogin, adminLogout, refreshAdminCsrf, requireAdmin, requireAdminCsrf, requireAdminPage } from './adminAuth.js';
import { startAutomaticBackups } from './db/backups.js';
import { createAdminNotificationRetryHandler } from './adminNotificationRetry.js';
import { createNotificationWorker, isNotificationWorkerEnabled } from './notificationWorker.js';

const app = express();
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.env.PORT || 3000);
const notificationWorker = createNotificationWorker();
const notificationWorkerEnabled = isNotificationWorkerEnabled();
let stopBackups = () => {};

app.disable('x-powered-by');
app.use(express.json({ limit: '25kb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.get('/api/checkout-config', (_req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(getCheckoutConfig());
  } catch (error) {
    next(error);
  }
});

app.post('/api/orders', (req, res, next) => {
  try {
    const idempotencyKey = req.get('Idempotency-Key');
    if (!idempotencyKey) throw new OrderInputError('Submit the checkout request key and try again.', 400, 'missing_idempotency_key');
    const order = createOrder(req.body, idempotencyKey);
    if (order.notificationQueued) void notificationWorker.runOnce();
    res.status(order.idempotentReplay ? 200 : 201).json({ order });
  } catch (error) {
    if (error instanceof OrderInputError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    next(error);
  }
});

const adminHandler = handler => async (req, res, next) => {
  try { await handler(req, res); }
  catch (error) {
    if (error instanceof AdminServiceError) return res.status(error.status).json({ error: error.message });
    next(error);
  }
};

app.use('/api/admin', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('Pragma', 'no-cache');
  next();
});

app.post('/api/admin/login', (req, res, next) => {
  adminLogin(req, res).catch(next);
});
app.get('/api/admin/session', requireAdmin, adminHandler((req, res) => refreshAdminCsrf(req, res)));
app.post('/api/admin/logout', requireAdmin, requireAdminCsrf, adminHandler((req, res) => adminLogout(req, res)));
app.get('/api/admin/overview', requireAdmin, adminHandler((_req, res) => res.json({ overview: getDashboardOverview() })));
app.get('/api/admin/products', requireAdmin, adminHandler((_req, res) => res.json({ products: listAdminProducts() })));
app.post('/api/admin/products', requireAdmin, requireAdminCsrf, adminHandler((req, res) => res.status(201).json({ product: createProduct(req.body) })));
app.put('/api/admin/products/:id', requireAdmin, requireAdminCsrf, adminHandler((req, res) => res.json({ product: updateProduct(req.params.id, req.body) })));
app.put('/api/admin/products/:id/stock', requireAdmin, requireAdminCsrf, adminHandler((req, res) => res.json({ product: updateProductStock(req.params.id, req.body) })));
app.delete('/api/admin/products/:id', requireAdmin, requireAdminCsrf, adminHandler((req, res) => res.json(archiveProduct(req.params.id, req.body?.confirmName))));
app.post('/api/admin/uploads', requireAdmin, requireAdminCsrf, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '4mb' }), adminHandler(async (req, res) => {
  const image = await saveProductImage(req.body, req.get('content-type'));
  res.status(201).json({ image });
}));
app.get('/api/admin/inventory', requireAdmin, adminHandler((_req, res) => res.json({ products: listAdminProducts().filter(product => product.isActive) })));
app.get('/api/admin/orders', requireAdmin, adminHandler((req, res) => res.json({ orders: listOrders(req.query.status || '') })));
app.get('/api/admin/orders/:orderNumber', requireAdmin, adminHandler((req, res) => {
  const order = getOrderDetails(req.params.orderNumber);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  res.set('Cache-Control', 'no-store');
  res.json({ order });
}));
app.patch('/api/admin/orders/:orderNumber', requireAdmin, requireAdminCsrf, adminHandler((req, res) => {
  const result = updateOrderStatus(req.params.orderNumber, req.body);
  // This only wakes the recurring worker; queue rows committed with the order transition above.
  if (result.notificationQueued) void notificationWorker.runOnce();
  res.json({ order: getOrderDetails(req.params.orderNumber) });
}));
app.post('/api/admin/orders/:orderNumber/notifications/:channel/retry', requireAdmin, requireAdminCsrf,
  createAdminNotificationRetryHandler());
app.get('/api/admin/store-settings', requireAdmin, adminHandler((_req, res) => res.json({ settings: getStoreSettings() })));
app.put('/api/admin/store-settings', requireAdmin, requireAdminCsrf, adminHandler((req, res) => res.json({ settings: updateStoreSettings(req.body) })));

app.get('/api/orders/:orderNumber/confirmation', (req, res, next) => {
  try {
    const order = getOrderConfirmation(req.params.orderNumber);
    if (!order) return res.status(404).json({ error: 'Order not found.', code: 'order_not_found' });
    res.set('Cache-Control', 'no-store');
    res.json({ order });
  } catch (error) {
    next(error);
  }
});

app.get('/api/products', (_req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(getPublicProducts());
  } catch (error) {
    next(error);
  }
});

app.get('/api/products/:id', (req, res, next) => {
  try {
    const product = getPublicProductById(req.params.id);
    if (!product) return res.status(404).json({ error: 'Product not found.' });
    res.set('Cache-Control', 'no-store');
    res.json({ product });
  } catch (error) {
    next(error);
  }
});

app.use('/assets/products', express.static(productUploadsDirectory));
app.use('/assets', express.static(assetsDirectory));
app.use('/src', express.static(join(projectRoot, 'src')));
app.get('/style.css', (_req, res) => res.sendFile(join(projectRoot, 'style.css')));
app.get('/admin/login', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(join(projectRoot, 'admin-login.html'));
});
app.get('/admin', requireAdminPage, (_req, res) => res.sendFile(join(projectRoot, 'admin.html')));
app.get('/admin.html', requireAdminPage, (_req, res) => res.redirect(302, '/admin'));
app.get('/admin.css', (_req, res) => res.sendFile(join(projectRoot, 'admin.css')));
app.get('/admin.js', (_req, res) => res.sendFile(join(projectRoot, 'admin.js')));
app.get('/admin-login.js', (_req, res) => res.sendFile(join(projectRoot, 'admin-login.js')));
app.get(['/', '/index.html'], (_req, res) => res.sendFile(join(projectRoot, 'index.html')));

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

app.use((error, _req, res, _next) => {
  console.error('Request failed:', error);
  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Request body must contain valid JSON.', code: 'invalid_json' });
  }
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body is too large.', code: 'request_too_large' });
  }
  if (error instanceof AdminServiceError) return res.status(error.status).json({ error: error.message });
  res.status(500).json({ error: 'The server could not complete the request.' });
});

const host = process.env.HOST || '0.0.0.0';
const server = app.listen(port, host, () => {
  const openedDatabase = db.pragma('database_list').find(entry => entry.name === 'main')?.file || 'unavailable';
  console.log(`MINI MOTORS API ready on ${host}:${port} pid=${process.pid} database=${openedDatabase} notification_worker=${notificationWorkerEnabled ? 'enabled' : 'paused'}`);
  stopBackups = startAutomaticBackups();
  if (notificationWorkerEnabled) notificationWorker.start();
  else console.info('[notification-worker] startup_paused configuration=MINI_MOTORS_NOTIFICATION_WORKER_ENABLED');
});

let shutdownStarted = false;
function stopServer() {
  if (shutdownStarted) return;
  shutdownStarted = true;
  const forceExit = setTimeout(() => process.exit(1), 30_000);
  forceExit.unref();
  stopBackups();
  const serverClosed = new Promise(resolve => server.close(resolve));
  Promise.all([serverClosed, notificationWorker.stop()]).then(() => {
    clearTimeout(forceExit);
    process.exit(0);
  }, error => {
    console.error('Graceful shutdown failed:', error?.name || 'Error');
    process.exit(1);
  });
}
process.once('SIGINT', stopServer);
process.once('SIGTERM', stopServer);
