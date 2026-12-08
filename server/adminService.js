import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import sharp from 'sharp';
import { db } from './db/database.js';
import { assetsDirectory, productUploadsDirectory } from './db/paths.js';
import { getNotificationStatuses, queueConfirmationNotifications, queueNotification } from './orderNotifications.js';

const imageRoot = assetsDirectory;
const allowedScales = new Set(['1:18', '1:24', '1:32', '1:36', '1:42', '1:43', '1:64']);
const orderStatuses = new Set(['Pending', 'Confirmed', 'Processing', 'Shipped', 'Delivered', 'Cancelled']);
const allowedTransitions = new Map([
  ['Pending', new Set(['Confirmed', 'Cancelled'])],
  ['Confirmed', new Set(['Processing', 'Cancelled'])],
  ['Processing', new Set(['Shipped', 'Cancelled'])],
  ['Shipped', new Set(['Delivered'])],
  ['Delivered', new Set()],
  ['Cancelled', new Set()]
]);

export class AdminServiceError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function requireObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AdminServiceError('Send a JSON object.');
  return value;
}

function text(value, label, { optional = false, max = 200 } = {}) {
  if (optional && (value == null || value === '')) return '';
  if (typeof value !== 'string') throw new AdminServiceError(`${label} must be text.`);
  const clean = value.trim();
  if (!clean && optional) return '';
  if (clean.length < 1 || clean.length > max) throw new AdminServiceError(`${label} must be between 1 and ${max} characters.`);
  return clean;
}

function bool(value, label) {
  if (typeof value !== 'boolean') throw new AdminServiceError(`${label} must be checked or unchecked.`);
  return Number(value);
}

function integer(value, label, { min = 0, max = 100000000 } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new AdminServiceError(`${label} must be a whole number from ${min} to ${max}.`);
  return value;
}

function localImage(value) {
  const image = text(value, 'Product image', { max: 300 });
  const relative = image.replace(/^\/?assets\//, '');
  if (!relative || relative.split(/[\\/]/).some(part => !part || part === '.' || part === '..') || !/^[A-Za-z0-9._/-]+$/.test(relative)) {
    throw new AdminServiceError('Choose a product image uploaded to the store.');
  }
  const absolute = resolve(imageRoot, relative);
  const isUploadedImage = relative.startsWith('products/');
  const resolvedImage = isUploadedImage
    ? resolve(productUploadsDirectory, relative.slice('products/'.length))
    : absolute;
  const allowedRoot = isUploadedImage ? productUploadsDirectory : imageRoot;
  if (!resolvedImage.startsWith(allowedRoot + sep) || !existsSync(resolvedImage)) throw new AdminServiceError('The selected product image does not exist on the server.');
  return `assets/${relative.split(sep).join('/')}`;
}

function productInput(body, { creating = false } = {}) {
  const data = requireObject(body);
  const scale = text(data.scale, 'Scale', { max: 8 });
  if (!allowedScales.has(scale)) throw new AdminServiceError('Choose one of the supported model scales.');
  return {
    name: text(data.name, 'Product name', { max: 150 }),
    vehicleMake: text(data.vehicleMake, 'Vehicle brand', { max: 100 }),
    modelMaker: text(data.modelMaker, 'Model manufacturer', { optional: true, max: 100 }),
    modelName: text(data.modelName, 'Car model', { max: 150 }),
    scale,
    type: text(data.type, 'Category', { max: 80 }),
    description: text(data.description ?? '', 'Description', { optional: true, max: 3000 }),
    price: integer(data.price, 'Price', { max: 100000000 }),
    image: localImage(data.image),
    imagePosition: 'center',
    featured: bool(data.featured, 'Featured'),
    newArrival: bool(data.newArrival, 'Show in New Arrivals'),
    isSample: bool(data.isSample, 'Sample placeholder'),
    isActive: bool(data.isActive, 'Availability'),
    stockQuantity: creating ? integer(data.stockQuantity, 'Stock quantity') : undefined
  };
}

const adminProductSelect = `
  p.id, p.name, p.vehicle_make AS vehicleMake, p.model_maker AS modelMaker,
  p.model_name AS modelName, p.scale, p.vehicle_type AS type, p.description,
  p.price_bdt AS price, p.image, p.image_position AS imagePosition,
  p.featured, p.new_arrival AS newArrival, p.is_sample AS isSample,
  p.is_active AS isActive, s.quantity AS stockQuantity,
  s.low_stock_threshold AS lowStockThreshold,
  CASE WHEN s.quantity > 0 AND p.is_active = 1 AND p.is_sample = 0 THEN 1 ELSE 0 END AS inStock
`;

export function getDashboardOverview() {
  const products = db.prepare(`
    SELECT COUNT(*) AS totalProducts,
           COALESCE(SUM(s.quantity), 0) AS totalStock,
           SUM(CASE WHEN s.quantity = 0 THEN 1 ELSE 0 END) AS outOfStockProducts,
           SUM(CASE WHEN s.quantity > 0 AND s.quantity <= s.low_stock_threshold THEN 1 ELSE 0 END) AS lowStockProducts
    FROM products p JOIN product_stock s ON s.product_id = p.id
    WHERE p.is_active = 1
  `).get();
  const orders = db.prepare(`
    SELECT COUNT(*) AS totalOrders,
           SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) AS pendingOrders,
           SUM(CASE WHEN status = 'Delivered' THEN 1 ELSE 0 END) AS completedOrders
    FROM orders
  `).get();
  const recentOrders = db.prepare(`
    SELECT o.order_number AS orderNumber, o.status, o.total_bdt AS totalBdt,
           o.currency, o.created_at AS createdAt, o.delivery_name AS customerName
    FROM orders o ORDER BY o.id DESC LIMIT 8
  `).all();
  return {
    totalProducts: products.totalProducts || 0,
    totalStock: products.totalStock || 0,
    outOfStockProducts: products.outOfStockProducts || 0,
    lowStockProducts: products.lowStockProducts || 0,
    totalOrders: orders.totalOrders || 0,
    pendingOrders: orders.pendingOrders || 0,
    completedOrders: orders.completedOrders || 0,
    recentOrders
  };
}

export function listAdminProducts() {
  return db.prepare(`
    SELECT ${adminProductSelect}
    FROM products p JOIN product_stock s ON s.product_id = p.id
    ORDER BY p.is_active DESC, p.name COLLATE NOCASE
  `).all();
}

export function createProduct(body) {
  const product = productInput(body, { creating: true });
  const id = randomUUID();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`
      INSERT INTO products (
        id, name, vehicle_make, model_maker, model_name, scale, vehicle_type,
        description, price_bdt, image, image_position, featured, new_arrival,
        is_sample, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(id, product.name, product.vehicleMake, product.modelMaker || null, product.modelName,
      product.scale, product.type, product.description, product.price, product.image, product.imagePosition,
      product.featured, product.newArrival, product.isActive);
    db.prepare('INSERT INTO product_stock (product_id, quantity, low_stock_threshold) VALUES (?, ?, 3)')
      .run(id, product.stockQuantity);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return getAdminProduct(id);
}

export function getAdminProduct(id) {
  return db.prepare(`SELECT ${adminProductSelect} FROM products p JOIN product_stock s ON s.product_id = p.id WHERE p.id = ?`).get(id) || null;
}

export function updateProduct(id, body) {
  const product = productInput(body);
  const result = db.prepare(`
    UPDATE products SET name = ?, vehicle_make = ?, model_maker = ?, model_name = ?,
      scale = ?, vehicle_type = ?, description = ?, price_bdt = ?, image = ?,
      image_position = ?, featured = ?, new_arrival = ?, is_sample = ?, is_active = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(product.name, product.vehicleMake, product.modelMaker || null, product.modelName,
    product.scale, product.type, product.description, product.price, product.image,
    product.imagePosition, product.featured, product.newArrival, product.isSample, product.isActive, id);
  if (!result.changes) throw new AdminServiceError('Product not found.', 404);
  return getAdminProduct(id);
}

export function updateProductStock(id, body) {
  const data = requireObject(body);
  const quantity = integer(data.quantity, 'Stock quantity');
  const result = db.prepare(`
    UPDATE product_stock SET quantity = ?, updated_at = CURRENT_TIMESTAMP
    WHERE product_id = ? AND EXISTS (SELECT 1 FROM products WHERE id = ?)
  `).run(quantity, id, id);
  if (!result.changes) throw new AdminServiceError('Product not found.', 404);
  return getAdminProduct(id);
}

export function archiveProduct(id, confirmName) {
  const current = db.prepare('SELECT name FROM products WHERE id = ? AND is_active = 1').get(id);
  if (!current) throw new AdminServiceError('Active product not found.', 404);
  if (confirmName !== current.name) throw new AdminServiceError('Type the product name exactly to confirm archiving.');
  const result = db.prepare(`UPDATE products SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND is_active = 1`).run(id);
  if (!result.changes) throw new AdminServiceError('Active product not found.', 404);
  return { id, archived: true };
}

export function listOrders(status = '') {
  if (status && !orderStatuses.has(status)) throw new AdminServiceError('Choose a valid order status.');
  const query = `
    SELECT o.order_number AS orderNumber, o.status, o.payment_method AS paymentMethod,
      o.subtotal_bdt AS subtotalBdt, o.delivery_charge_bdt AS deliveryChargeBdt,
      o.total_bdt AS totalBdt, o.currency, o.delivery_name AS customerName,
      o.delivery_phone AS customerPhone, o.delivery_city AS deliveryCity,
      o.created_at AS createdAt, pr.status AS paymentStatus
    FROM orders o LEFT JOIN payment_records pr ON pr.order_id = o.id
    ${status ? 'WHERE o.status = ?' : ''}
    ORDER BY o.id DESC
  `;
  return status ? db.prepare(query).all(status) : db.prepare(query).all();
}

export function getOrderDetails(orderNumber) {
  const order = db.prepare(`
    SELECT o.id AS _id, o.order_number AS orderNumber, o.status, o.confirmed_at AS confirmedAt,
      o.payment_method AS paymentMethod, o.shipped_at AS shippedAt,
      o.subtotal_bdt AS subtotalBdt, o.delivery_charge_bdt AS deliveryChargeBdt,
      o.total_bdt AS totalBdt, o.currency, o.delivery_name AS customerName,
      o.delivery_phone AS customerPhone, COALESCE(o.customer_email, c.email) AS customerEmail,
      o.delivery_address AS deliveryAddress, o.delivery_city AS deliveryCity,
      o.customer_notes AS customerNotes, o.created_at AS createdAt,
      pr.status AS paymentStatus, pr.provider AS paymentProvider
    FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
      LEFT JOIN payment_records pr ON pr.order_id = o.id
    WHERE o.order_number = ?
  `).get(orderNumber);
  if (!order) return null;
  order.notifications = getNotificationStatuses(order._id);
  delete order._id;
  order.items = db.prepare(`
    SELECT product_name AS name, vehicle_make AS vehicleMake, model_name AS modelName, scale,
      unit_price_bdt AS unitPriceBdt, quantity, line_total_bdt AS lineTotalBdt
    FROM order_items WHERE order_id = (SELECT id FROM orders WHERE order_number = ?)
    ORDER BY id
  `).all(orderNumber);
  return order;
}

export function updateOrderStatus(orderNumber, body) {
  const data = requireObject(body);
  const status = text(data.status, 'Order status', { max: 30 });
  if (!orderStatuses.has(status)) throw new AdminServiceError('Choose a valid order status.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const order = db.prepare('SELECT id, status, stock_restored_at FROM orders WHERE order_number = ?').get(orderNumber);
    if (!order) throw new AdminServiceError('Order not found.', 404);
    if (order.status === status) {
      db.exec('COMMIT');
      return { order: getOrderDetails(orderNumber), notificationQueued: false };
    }
    if (!allowedTransitions.get(order.status)?.has(status)) {
      throw new AdminServiceError(`Order status cannot change from ${order.status} to ${status}.`, 409);
    }

    if (status === 'Cancelled' && !order.stock_restored_at) {
      const items = db.prepare('SELECT product_id, quantity FROM order_items WHERE order_id = ?').all(order.id);
      for (const item of items) {
        if (!item.product_id) throw new AdminServiceError('A product in this order is missing, so stock cannot be restored safely.', 409);
        const restored = db.prepare(`
          UPDATE product_stock SET quantity = quantity + ?, updated_at = CURRENT_TIMESTAMP
          WHERE product_id = ? AND quantity <= 100000000 - ?
        `).run(item.quantity, item.product_id, item.quantity);
        if (restored.changes !== 1) throw new AdminServiceError('Stock could not be restored safely.', 409);
      }
      db.prepare(`UPDATE orders SET status = ?, stock_restored_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(status, order.id);
      db.prepare(`UPDATE payment_records SET status = 'Cancelled', updated_at = CURRENT_TIMESTAMP WHERE order_id = ? AND status = 'Pending'`).run(order.id);
    } else if (order.status !== status) {
      db.prepare(`UPDATE orders SET status = ?, confirmed_at = CASE WHEN ? = 'Confirmed' THEN CURRENT_TIMESTAMP ELSE confirmed_at END,
        shipped_at = CASE WHEN ? = 'Shipped' THEN CURRENT_TIMESTAMP ELSE shipped_at END, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .run(status, status, status, order.id);
    }
    let notificationQueued = false;
    const queueCustomerEvent = (details, eventType, eventAt = null) => {
      const hasEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.customerEmail || '');
      queueNotification(order.id, 'gmail', eventType, {
        orderNumber: details.orderNumber, customerName: details.customerName,
        recipientEmail: hasEmail ? details.customerEmail : null,
        deliveryAddress: details.deliveryAddress, deliveryCity: details.deliveryCity,
        items: details.items.map(item => ({ name: item.name, quantity: item.quantity, lineTotalBdt: item.lineTotalBdt })),
        subtotalBdt: details.subtotalBdt, deliveryChargeBdt: details.deliveryChargeBdt,
        totalBdt: details.totalBdt, paymentMethod: details.paymentMethod,
        confirmedAt: details.confirmedAt, shippedAt: details.shippedAt, eventAt
      }, hasEmail ? 'Pending' : 'NotAvailable', hasEmail ? null : 'Customer did not provide an email address.');
      notificationQueued = true;
    };
    if (status === 'Confirmed' && order.status !== 'Confirmed') {
      const confirmed = db.prepare('SELECT confirmed_at AS confirmedAt FROM orders WHERE id = ?').get(order.id);
      const details = getOrderDetails(orderNumber);
      queueConfirmationNotifications(order.id, {
        orderNumber: details.orderNumber,
        customerName: details.customerName,
        customerPhone: details.customerPhone,
        deliveryAddress: details.deliveryAddress,
        items: details.items.map(item => ({ name: item.name, quantity: item.quantity, lineTotalBdt: item.lineTotalBdt })),
        totalBdt: details.totalBdt,
        paymentMethod: details.paymentMethod,
        confirmedAt: confirmed.confirmedAt
      });
      queueCustomerEvent(getOrderDetails(orderNumber), 'customer_order_confirmed', confirmed.confirmedAt);
      notificationQueued = true;
    }
    if (status === 'Processing' && order.status !== 'Processing') {
      queueCustomerEvent(getOrderDetails(orderNumber), 'customer_order_processing');
    }
    if (status === 'Shipped' && order.status !== 'Shipped') {
      const details = getOrderDetails(orderNumber);
      const hasEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.customerEmail || '');
      queueNotification(order.id, 'gmail', 'order_shipped', {
        orderNumber: details.orderNumber, customerName: details.customerName,
        customerPhone: details.customerPhone, recipientEmail: hasEmail ? details.customerEmail : null,
        items: details.items.map(item => ({ name: item.name, quantity: item.quantity, lineTotalBdt: item.lineTotalBdt })),
        totalBdt: details.totalBdt, shippedAt: details.shippedAt
      }, hasEmail ? 'Pending' : 'NotAvailable', hasEmail ? null : 'Customer did not provide an email address.');
      notificationQueued = true;
    }
    if (status === 'Delivered' && order.status !== 'Delivered') {
      queueCustomerEvent(getOrderDetails(orderNumber), 'customer_order_delivered');
    }
    if (status === 'Cancelled' && order.status !== 'Cancelled') {
      const details = getOrderDetails(orderNumber);
      queueCustomerEvent(details, 'customer_order_cancelled');
      queueNotification(order.id, 'gmail', 'owner_order_cancelled', {
        orderNumber: details.orderNumber, customerName: details.customerName,
        customerPhone: details.customerPhone, recipientEmail: null,
        deliveryAddress: details.deliveryAddress, deliveryCity: details.deliveryCity,
        items: details.items.map(item => ({ name: item.name, quantity: item.quantity, lineTotalBdt: item.lineTotalBdt })),
        subtotalBdt: details.subtotalBdt, deliveryChargeBdt: details.deliveryChargeBdt,
        totalBdt: details.totalBdt, paymentMethod: details.paymentMethod
      });
      notificationQueued = true;
    }
    db.exec('COMMIT');
    return { order: getOrderDetails(orderNumber), notificationQueued };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function getStoreSettings() {
  return db.prepare(`SELECT store_name AS storeName, contact_email AS contactEmail,
    contact_phone AS contactPhone, currency, delivery_charge_bdt AS deliveryChargeBdt
    FROM store_settings WHERE id = 1`).get();
}

export function updateStoreSettings(body) {
  const data = requireObject(body);
  let fee = null;
  if (data.deliveryChargeBdt !== null && data.deliveryChargeBdt !== '') fee = integer(data.deliveryChargeBdt, 'Delivery fee');
  const storeName = text(data.storeName, 'Store name', { max: 100 });
  const contactEmail = text(data.contactEmail ?? '', 'Contact email', { optional: true, max: 254 });
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) throw new AdminServiceError('Enter a valid contact email.');
  const contactPhone = text(data.contactPhone ?? '', 'Contact phone', { optional: true, max: 30 });
  db.prepare(`UPDATE store_settings SET store_name = ?, contact_email = ?, contact_phone = ?, delivery_charge_bdt = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1`)
    .run(storeName, contactEmail || null, contactPhone || null, fee);
  return getStoreSettings();
}

export async function saveProductImage(buffer, contentType) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16 || buffer.length > 4 * 1024 * 1024) {
    throw new AdminServiceError('Image must be smaller than 4 MB.');
  }
  const formats = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' };
  const format = formats[contentType];
  if (!format) throw new AdminServiceError('Upload a valid JPEG, PNG, or WebP image.');
  let normalized;
  try {
    const source = sharp(buffer, { failOn: 'error', limitInputPixels: 36_000_000, animated: false, timeout: 10 });
    const metadata = await source.metadata();
    if (metadata.format !== format || !metadata.width || !metadata.height || (metadata.pages || 1) > 1) {
      throw new Error('Unsupported or animated image.');
    }
    let pipeline = sharp(buffer, { failOn: 'error', limitInputPixels: 36_000_000, animated: false, timeout: 10 })
      .rotate()
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true });
    if (format === 'jpeg') pipeline = pipeline.jpeg({ quality: 88, mozjpeg: true });
    else if (format === 'png') pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
    else pipeline = pipeline.webp({ quality: 88, effort: 4 });
    normalized = await pipeline.toBuffer();
    const finalMetadata = await sharp(normalized, { failOn: 'error', limitInputPixels: 36_000_000 }).metadata();
    if (finalMetadata.format !== format || normalized.length > 8 * 1024 * 1024) throw new Error('Image processing produced an invalid or oversized image.');
  } catch {
    throw new AdminServiceError('The image could not be safely decoded. Choose a valid, non-animated JPEG, PNG, or WebP image.');
  }
  const extension = { jpeg: 'jpg', png: 'png', webp: 'webp' }[format];
  const directory = productUploadsDirectory;
  mkdirSync(directory, { recursive: true });
  const filename = `${randomUUID()}.${extension}`;
  writeFileSync(resolve(directory, filename), normalized, { flag: 'wx', mode: 0o644 });
  return `assets/products/${filename}`;
}
