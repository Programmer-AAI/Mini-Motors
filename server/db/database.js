import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { seedProducts } from './seedProducts.js';
import { databasePath } from './paths.js';

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));

mkdirSync(dirname(databasePath), { recursive: true });

export const db = new Database(databasePath);
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');
db.pragma('journal_mode = WAL');
db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));

function addColumnIfMissing(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some(item => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

// Version 2 adds editable product copy and a safe cancellation-restock marker.
addColumnIfMissing('products', 'model_name', 'TEXT');
addColumnIfMissing('products', 'description', "TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('orders', 'stock_restored_at', 'TEXT');
db.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (2)').run();
addColumnIfMissing('order_items', 'model_name', 'TEXT');
db.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (3)').run();
addColumnIfMissing('admin_sessions', 'absolute_expires_at', 'TEXT');
db.prepare('DELETE FROM admin_sessions WHERE absolute_expires_at IS NULL').run();
db.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (4)').run();
// Version 5 adds hashed account-level login throttling.
db.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (5)').run();
// Version 6 stores confirmation time and private, idempotent notification deliveries.
addColumnIfMissing('orders', 'confirmed_at', 'TEXT');
db.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (6)').run();
// Version 7 reserves provider send slots in SQLite so separate app instances share rate limits.
db.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (7)').run();
// Version 8 adds event-specific email delivery rows and checkout idempotency keys.
db.exec('BEGIN IMMEDIATE');
try {
  addColumnIfMissing('orders', 'checkout_request_key', 'TEXT');
  addColumnIfMissing('orders', 'shipped_at', 'TEXT');
  addColumnIfMissing('orders', 'customer_email', 'TEXT');
  db.exec(`UPDATE orders SET customer_email = (
    SELECT email FROM customers WHERE customers.id = orders.customer_id
  ) WHERE customer_email IS NULL`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_checkout_request_key ON orders(checkout_request_key)');
  const deliveryColumns = db.prepare('PRAGMA table_info(order_notification_deliveries)').all();
  if (!deliveryColumns.some(column => column.name === 'event_type')) {
    db.exec(`
      DROP INDEX IF EXISTS idx_order_notification_status;
      DROP INDEX IF EXISTS idx_order_notification_order;
      ALTER TABLE order_notification_deliveries RENAME TO order_notification_deliveries_v7;
      CREATE TABLE order_notification_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        channel TEXT NOT NULL CHECK (channel IN ('gmail', 'whatsapp')),
        event_type TEXT NOT NULL DEFAULT 'order_confirmed' CHECK (event_type IN ('new_order', 'order_confirmed', 'order_shipped')),
        status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Sending', 'Sent', 'Failed', 'NotConfigured', 'NotAvailable')),
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        lease_token TEXT,
        lease_until TEXT,
        payload_json TEXT NOT NULL,
        last_error TEXT,
        provider_message_id TEXT,
        sent_at TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(order_id, channel, event_type)
      );
      INSERT INTO order_notification_deliveries (
        id, order_id, channel, event_type, status, attempt_count, lease_token, lease_until,
        payload_json, last_error, provider_message_id, sent_at, created_at, updated_at
      ) SELECT id, order_id, channel, 'order_confirmed', status, attempt_count, lease_token, lease_until,
        payload_json, last_error, provider_message_id, sent_at, created_at, updated_at
        FROM order_notification_deliveries_v7;
      DROP TABLE order_notification_deliveries_v7;
      CREATE INDEX idx_order_notification_status ON order_notification_deliveries(status, lease_until);
      CREATE INDEX idx_order_notification_order ON order_notification_deliveries(order_id);
    `);
  }
  db.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (8)').run();
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

// Version 9 adds a separate idempotent delivery record for customer order receipts.
db.exec('BEGIN IMMEDIATE');
try {
  const deliverySql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'order_notification_deliveries'").get()?.sql || '';
  if (!deliverySql.includes('customer_order_received')) {
    db.exec(`
      DROP INDEX IF EXISTS idx_order_notification_status;
      DROP INDEX IF EXISTS idx_order_notification_order;
      ALTER TABLE order_notification_deliveries RENAME TO order_notification_deliveries_v8;
      CREATE TABLE order_notification_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        channel TEXT NOT NULL CHECK (channel IN ('gmail', 'whatsapp')),
        event_type TEXT NOT NULL DEFAULT 'order_confirmed' CHECK (event_type IN ('new_order', 'customer_order_received', 'order_confirmed', 'order_shipped')),
        status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Sending', 'Sent', 'Failed', 'NotConfigured', 'NotAvailable')),
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        lease_token TEXT,
        lease_until TEXT,
        payload_json TEXT NOT NULL,
        last_error TEXT,
        provider_message_id TEXT,
        sent_at TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(order_id, channel, event_type)
      );
      INSERT INTO order_notification_deliveries SELECT * FROM order_notification_deliveries_v8;
      DROP TABLE order_notification_deliveries_v8;
      CREATE INDEX idx_order_notification_status ON order_notification_deliveries(status, lease_until);
      CREATE INDEX idx_order_notification_order ON order_notification_deliveries(order_id);
    `);
  }
  db.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (9)').run();
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

// Version 10 adds customer lifecycle and owner cancellation events.
db.exec('BEGIN IMMEDIATE');
try {
  const deliverySql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'order_notification_deliveries'").get()?.sql || '';
  if (!deliverySql.includes('customer_order_confirmed')) {
    db.exec(`
      DROP INDEX IF EXISTS idx_order_notification_status;
      DROP INDEX IF EXISTS idx_order_notification_order;
      ALTER TABLE order_notification_deliveries RENAME TO order_notification_deliveries_v9;
      CREATE TABLE order_notification_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        channel TEXT NOT NULL CHECK (channel IN ('gmail', 'whatsapp')),
        event_type TEXT NOT NULL DEFAULT 'order_confirmed' CHECK (event_type IN ('new_order', 'customer_order_received', 'order_confirmed', 'customer_order_confirmed', 'customer_order_processing', 'order_shipped', 'customer_order_delivered', 'customer_order_cancelled', 'owner_order_cancelled')),
        status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Sending', 'Sent', 'Failed', 'NotConfigured', 'NotAvailable')),
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        lease_token TEXT,
        lease_until TEXT,
        payload_json TEXT NOT NULL,
        last_error TEXT,
        provider_message_id TEXT,
        sent_at TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(order_id, channel, event_type)
      );
      INSERT INTO order_notification_deliveries SELECT * FROM order_notification_deliveries_v9;
      DROP TABLE order_notification_deliveries_v9;
      CREATE INDEX idx_order_notification_status ON order_notification_deliveries(status, lease_until);
      CREATE INDEX idx_order_notification_order ON order_notification_deliveries(order_id);
    `);
  }
  db.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (10)').run();
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}
// Version 11 retires WhatsApp dispatch while retaining sent history rows.
db.exec('BEGIN IMMEDIATE');
try {
  db.prepare(`UPDATE order_notification_deliveries SET status = 'NotAvailable',
    lease_token = NULL, lease_until = NULL,
    last_error = 'WhatsApp notifications are disabled; no further WhatsApp sends will be attempted.',
    updated_at = CURRENT_TIMESTAMP WHERE channel = 'whatsapp' AND status IN ('Pending', 'Sending', 'Failed', 'NotConfigured')`).run();
  db.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (11)').run();
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

const insertNotificationChannelThrottle = db.prepare(`
  INSERT OR IGNORE INTO notification_channel_throttles (channel, next_allowed_at)
  VALUES (?, '1970-01-01T00:00:00.000Z')
`);
for (const channel of ['gmail']) insertNotificationChannelThrottle.run(channel);

function seedDatabase() {
  const insertProduct = db.prepare(`
    INSERT OR IGNORE INTO products (
      id, name, vehicle_make, model_maker, scale, vehicle_type, price_bdt,
      image, image_position, featured, new_arrival, is_sample
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertStock = db.prepare(`
    INSERT OR IGNORE INTO product_stock (product_id, quantity, low_stock_threshold)
    VALUES (?, 0, 3)
  `);

  db.exec('BEGIN IMMEDIATE');
  try {
    // Demo listings are added only once to a new empty database. They must not
    // return after an administrator clears the catalogue for a real launch.
    const seedState = db.prepare('SELECT demo_seeded FROM catalog_seed_state WHERE id = 1').get();
    if (!seedState.demo_seeded) {
      const isProduction = process.env.NODE_ENV === 'production';
      if (!isProduction && !db.prepare('SELECT 1 FROM products LIMIT 1').get()) {
        for (const product of seedProducts) {
          insertProduct.run(
            product.id,
            product.name,
            product.vehicleMake,
            product.modelMaker || null,
            product.scale,
            product.type,
            product.price,
            product.image,
            product.imagePosition,
            Number(product.featured),
            Number(product.newArrival),
            Number(product.isSample)
          );
          insertStock.run(product.id);
        }
      }
      db.prepare('UPDATE catalog_seed_state SET demo_seeded = 1 WHERE id = 1').run();
    }

    db.prepare(`
      INSERT OR IGNORE INTO store_settings (id, store_name, currency, delivery_charge_bdt)
      VALUES (1, 'MINI MOTORS', 'BDT', NULL)
    `).run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

seedDatabase();

const publicProductColumns = `
  p.id,
  p.name,
  p.vehicle_make AS vehicleMake,
  p.model_maker AS modelMaker,
  p.model_name AS modelName,
  p.scale,
  p.vehicle_type AS type,
  p.description,
  p.price_bdt AS price,
  p.image,
  p.image_position AS imagePosition,
  p.featured,
  p.new_arrival AS newArrival,
  p.is_sample AS isSample,
  CASE WHEN s.quantity > 0 AND p.is_sample = 0 THEN 1 ELSE 0 END AS inStock
`;

export function getPublicProducts() {
  const rows = db.prepare(`
    SELECT ${publicProductColumns}
    FROM products p JOIN product_stock s ON s.product_id = p.id
    WHERE p.is_active = 1
    ORDER BY p.rowid
  `).all();

  const sampleCatalog = rows.length > 0 && rows.every(row => row.isSample === 1);
  return { products: rows, sampleCatalog };
}

export function getPublicProductById(id) {
  return db.prepare(`
    SELECT ${publicProductColumns}
    FROM products p JOIN product_stock s ON s.product_id = p.id
    WHERE p.id = ? AND p.is_active = 1
  `).get(id);
}
