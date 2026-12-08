import { randomUUID } from 'node:crypto';
import { db } from './database.js';
import { queueNotification } from '../orderNotifications.js';

export class OrderInputError extends Error {
  constructor(message, status = 400, code = 'invalid_order') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function text(value, label, { required = true, max = 250, min = 1 } = {}) {
  if (value == null && !required) return null;
  if (typeof value !== 'string') throw new OrderInputError(`${label} must be text.`);
  const result = value.trim();
  if (!result && !required) return null;
  if (result.length < min || result.length > max) {
    throw new OrderInputError(`${label} must be between ${min} and ${max} characters.`);
  }
  return result;
}

function validateOrder(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new OrderInputError('Submit order details as a JSON object.');
  }

  const customer = body.customer;
  const delivery = body.delivery;
  if (!customer || typeof customer !== 'object' || Array.isArray(customer)) {
    throw new OrderInputError('Customer details are required.');
  }
  if (!delivery || typeof delivery !== 'object' || Array.isArray(delivery)) {
    throw new OrderInputError('Delivery details are required.');
  }

  const name = text(customer.name, 'Name', { max: 100, min: 2 });
  const phoneInput = text(customer.phone, 'Phone number', { max: 30, min: 7 });
  const digits = phoneInput.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    throw new OrderInputError('Enter a valid phone number with 10 to 15 digits.');
  }
  const email = text(customer.email, 'Email', { required: false, max: 254, min: 3 });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new OrderInputError('Enter a valid email address.');
  }

  const address = text(delivery.address, 'Delivery address', { max: 400, min: 5 });
  const city = text(delivery.city, 'District or city', { max: 100, min: 2 });
  const notes = text(body.notes, 'Order notes', { required: false, max: 1000, min: 1 });
  const paymentMethod = body.paymentMethod ?? 'cash_on_delivery';
  if (paymentMethod !== 'cash_on_delivery') {
    throw new OrderInputError('Cash on Delivery is the only available payment method.', 400, 'unsupported_payment_method');
  }

  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) {
    throw new OrderInputError('An order must contain between 1 and 50 product lines.');
  }
  const quantities = new Map();
  for (const item of body.items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new OrderInputError('Each order line must include a product ID and quantity.');
    }
    const id = text(item.productId, 'Product ID', { max: 100, min: 1 });
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 20) {
      throw new OrderInputError('Each product quantity must be a whole number from 1 to 20.');
    }
    const quantity = (quantities.get(id) || 0) + item.quantity;
    if (quantity > 20) throw new OrderInputError('The total quantity of one product cannot exceed 20.');
    quantities.set(id, quantity);
  }

  return { name, phone: digits, email, address, city, notes, items: quantities };
}

export function getCheckoutConfig() {
  const row = db.prepare(`SELECT store_name AS storeName, contact_email AS contactEmail,
    contact_phone AS contactPhone, delivery_charge_bdt AS deliveryChargeBdt
    FROM store_settings WHERE id = 1`).get();
  return { storeName: row?.storeName || 'MINI MOTORS', contactEmail: row?.contactEmail || '', contactPhone: row?.contactPhone || '', deliveryChargeBdt: row?.deliveryChargeBdt ?? null };
}

export function getOrderConfirmation(orderNumber) {
  return db.prepare(`
    SELECT order_number AS orderNumber, status, payment_method AS paymentMethod,
           currency, subtotal_bdt AS subtotalBdt,
           delivery_charge_bdt AS deliveryChargeBdt, total_bdt AS totalBdt,
           created_at AS createdAt
    FROM orders WHERE order_number = ?
  `).get(orderNumber);
}

export function createOrder(body, requestKey = null) {
  const input = validateOrder(body);
  if (requestKey !== null && (typeof requestKey !== 'string' || !/^[0-9a-f-]{36}$/i.test(requestKey))) {
    throw new OrderInputError('A valid checkout request key is required.', 400, 'invalid_idempotency_key');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    if (requestKey) {
      const existing = db.prepare('SELECT order_number AS orderNumber, status FROM orders WHERE checkout_request_key = ?').get(requestKey);
      if (existing) {
        db.exec('COMMIT');
        return { ...getOrderConfirmation(existing.orderNumber), idempotentReplay: true };
      }
    }
    const settings = db.prepare('SELECT delivery_charge_bdt FROM store_settings WHERE id = 1').get();
    if (settings?.delivery_charge_bdt == null) {
      throw new OrderInputError('The store has not configured its delivery charge yet. Please try again later.', 503, 'delivery_not_configured');
    }

    const findProduct = db.prepare(`
      SELECT p.id, p.name, p.vehicle_make, p.model_name, p.scale, p.price_bdt, p.is_sample,
             s.quantity
      FROM products p
      JOIN product_stock s ON s.product_id = p.id
      WHERE p.id = ? AND p.is_active = 1
    `);
    const products = [];
    let subtotal = 0;
    for (const [productId, quantity] of input.items) {
      const product = findProduct.get(productId);
      if (!product || product.is_sample) {
        throw new OrderInputError('One or more selected products are not available to order.', 409, 'product_unavailable');
      }
      if (product.quantity < quantity) {
        throw new OrderInputError(`Not enough stock for ${product.name}.`, 409, 'insufficient_stock');
      }
      if (!Number.isSafeInteger(product.price_bdt) || !Number.isSafeInteger(product.price_bdt * quantity)) {
        throw new OrderInputError('A product price is outside the supported range.', 500, 'invalid_catalog_price');
      }
      subtotal += product.price_bdt * quantity;
      products.push({ ...product, requestedQuantity: quantity });
    }

    const deliveryCharge = settings.delivery_charge_bdt;
    if (!Number.isSafeInteger(deliveryCharge) || deliveryCharge < 0) {
      throw new OrderInputError('The store delivery charge is not configured correctly.', 503, 'delivery_not_configured');
    }
    const total = subtotal + deliveryCharge;
    if (!Number.isSafeInteger(total)) {
      throw new OrderInputError('The order total is outside the supported range.', 400, 'invalid_order_total');
    }

    let customer = db.prepare('SELECT id FROM customers WHERE phone = ? ORDER BY id LIMIT 1').get(input.phone);
    if (customer) {
      db.prepare(`UPDATE customers SET full_name = ?, email = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .run(input.name, input.email, customer.id);
    } else {
      const inserted = db.prepare('INSERT INTO customers (full_name, phone, email) VALUES (?, ?, ?)')
        .run(input.name, input.phone, input.email);
      customer = { id: Number(inserted.lastInsertRowid) };
    }

    const orderNumber = `MM-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomUUID().toUpperCase()}`;
    const insertedOrder = db.prepare(`
      INSERT INTO orders (
        order_number, customer_id, payment_method, currency, subtotal_bdt,
        delivery_charge_bdt, total_bdt, delivery_name, delivery_phone, customer_email, checkout_request_key,
        delivery_address, delivery_city, customer_notes
      ) VALUES (?, ?, 'Cash on Delivery', 'BDT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(orderNumber, customer.id, subtotal, deliveryCharge, total, input.name, input.phone,
      input.email, requestKey, input.address, input.city, input.notes);
    const orderId = Number(insertedOrder.lastInsertRowid);
    const insertItem = db.prepare(`
      INSERT INTO order_items (
        order_id, product_id, product_name, vehicle_make, model_name, scale,
        unit_price_bdt, quantity, line_total_bdt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const reduceStock = db.prepare(`
      UPDATE product_stock SET quantity = quantity - ?, updated_at = CURRENT_TIMESTAMP
      WHERE product_id = ? AND quantity >= ?
    `);
    for (const product of products) {
      const lineTotal = product.price_bdt * product.requestedQuantity;
      insertItem.run(orderId, product.id, product.name, product.vehicle_make, product.model_name, product.scale,
        product.price_bdt, product.requestedQuantity, lineTotal);
      const changed = reduceStock.run(product.requestedQuantity, product.id, product.requestedQuantity);
      if (changed.changes !== 1) {
        throw new OrderInputError(`Not enough stock for ${product.name}.`, 409, 'insufficient_stock');
      }
    }
    db.prepare(`
      INSERT INTO payment_records (order_id, provider, amount_bdt, status)
      VALUES (?, 'cash_on_delivery', ?, 'Pending')
    `).run(orderId, total);
    const createdAt = db.prepare('SELECT created_at AS createdAt FROM orders WHERE id = ?').get(orderId).createdAt;
    queueNotification(orderId, 'gmail', 'new_order', {
      orderNumber, customerName: input.name, customerPhone: input.phone, recipientEmail: null,
      deliveryAddress: input.address, deliveryCity: input.city,
      items: products.map(product => ({ name: product.name, quantity: product.requestedQuantity, lineTotalBdt: product.price_bdt * product.requestedQuantity })),
      subtotalBdt: subtotal, deliveryChargeBdt: deliveryCharge, totalBdt: total,
      paymentMethod: 'Cash on Delivery', createdAt
    });
    queueNotification(orderId, 'gmail', 'customer_order_received', {
      orderNumber, customerName: input.name, customerPhone: input.phone, recipientEmail: input.email,
      deliveryAddress: input.address, deliveryCity: input.city,
      items: products.map(product => ({ name: product.name, quantity: product.requestedQuantity, lineTotalBdt: product.price_bdt * product.requestedQuantity })),
      subtotalBdt: subtotal, deliveryChargeBdt: deliveryCharge, totalBdt: total,
      paymentMethod: 'Cash on Delivery', createdAt
    }, input.email ? 'Pending' : 'NotAvailable', input.email ? null : 'Customer did not provide an email address.');
    db.exec('COMMIT');

    return {
      orderNumber,
      idempotentReplay: false,
      notificationQueued: true,
      status: 'Pending',
      paymentMethod: 'Cash on Delivery',
      paymentStatus: 'Pending',
      currency: 'BDT',
      subtotalBdt: subtotal,
      deliveryChargeBdt: deliveryCharge,
      totalBdt: total,
      items: products.map(product => ({ productId: product.id, name: product.name, quantity: product.requestedQuantity, unitPriceBdt: product.price_bdt }))
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
