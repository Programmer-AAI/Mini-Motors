PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS catalog_seed_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  demo_seeded INTEGER NOT NULL DEFAULT 0 CHECK (demo_seeded IN (0, 1))
);
INSERT OR IGNORE INTO catalog_seed_state (id, demo_seeded) VALUES (1, 0);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  vehicle_make TEXT NOT NULL,
  model_maker TEXT,
  model_name TEXT,
  scale TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_bdt INTEGER NOT NULL CHECK (price_bdt >= 0),
  image TEXT NOT NULL,
  image_position TEXT NOT NULL DEFAULT 'center',
  featured INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0, 1)),
  new_arrival INTEGER NOT NULL DEFAULT 0 CHECK (new_arrival IN (0, 1)),
  is_sample INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS product_stock (
  product_id TEXT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  low_stock_threshold INTEGER NOT NULL DEFAULT 3 CHECK (low_stock_threshold >= 0),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'super_admin')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  session_token_hash TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES admin_accounts(id) ON DELETE CASCADE,
  csrf_token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  absolute_expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_login_attempts (
  ip_hash TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  window_started_at INTEGER NOT NULL,
  locked_until INTEGER,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_account_login_attempts (
  account_hash TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  window_started_at INTEGER NOT NULL,
  locked_until INTEGER,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT NOT NULL UNIQUE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Confirmed', 'Processing', 'Shipped', 'Delivered', 'Cancelled')),
  payment_method TEXT NOT NULL DEFAULT 'Cash on Delivery',
  currency TEXT NOT NULL DEFAULT 'BDT',
  subtotal_bdt INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_bdt >= 0),
  delivery_charge_bdt INTEGER NOT NULL DEFAULT 0 CHECK (delivery_charge_bdt >= 0),
  total_bdt INTEGER NOT NULL DEFAULT 0 CHECK (total_bdt >= 0),
  delivery_name TEXT NOT NULL,
  delivery_phone TEXT NOT NULL,
  customer_email TEXT,
  delivery_address TEXT NOT NULL,
  delivery_city TEXT NOT NULL,
  customer_notes TEXT,
  stock_restored_at TEXT,
  confirmed_at TEXT,
  shipped_at TEXT,
  checkout_request_key TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT REFERENCES products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  vehicle_make TEXT NOT NULL,
  model_name TEXT,
  scale TEXT NOT NULL,
  unit_price_bdt INTEGER NOT NULL CHECK (unit_price_bdt >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_total_bdt INTEGER NOT NULL CHECK (line_total_bdt >= 0)
);

CREATE TABLE IF NOT EXISTS payment_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'cash_on_delivery',
  transaction_id TEXT UNIQUE,
  amount_bdt INTEGER NOT NULL CHECK (amount_bdt >= 0),
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Paid', 'Failed', 'Cancelled', 'Refunded')),
  provider_reference TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS order_notification_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  -- WhatsApp is accepted here only for historical rows; runtime dispatch is Gmail-only.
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

CREATE TABLE IF NOT EXISTS store_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  store_name TEXT NOT NULL DEFAULT 'MINI MOTORS',
  contact_email TEXT,
  contact_phone TEXT,
  currency TEXT NOT NULL DEFAULT 'BDT',
  delivery_charge_bdt INTEGER CHECK (delivery_charge_bdt IS NULL OR delivery_charge_bdt >= 0),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_products_active_name ON products(is_active, name);
CREATE INDEX IF NOT EXISTS idx_products_make ON products(vehicle_make);
CREATE INDEX IF NOT EXISTS idx_products_scale ON products(scale);
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expiry ON admin_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_admin_login_attempts_lock ON admin_login_attempts(locked_until);
CREATE INDEX IF NOT EXISTS idx_admin_account_login_attempts_lock ON admin_account_login_attempts(locked_until);
CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders(status, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_payment_records_order ON payment_records(order_id);
CREATE INDEX IF NOT EXISTS idx_order_notification_status ON order_notification_deliveries(status, lease_until);
CREATE INDEX IF NOT EXISTS idx_order_notification_order ON order_notification_deliveries(order_id);

CREATE TABLE IF NOT EXISTS notification_channel_throttles (
  channel TEXT PRIMARY KEY CHECK (channel IN ('gmail', 'whatsapp')),
  next_allowed_at TEXT NOT NULL
);

INSERT OR IGNORE INTO schema_migrations (version) VALUES (1);
