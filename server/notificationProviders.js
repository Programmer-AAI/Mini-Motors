import nodemailer from 'nodemailer';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const safeText = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const money = value => Number(value || 0).toLocaleString('en-BD');

export class NotificationDeliveryError extends Error {
  constructor(message, { retryAfterSeconds = null } = {}) {
    super(message);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function isNotificationConfigured(channel, { eventType = 'order_confirmed', recipient = '' } = {}) {
  if (channel === 'gmail') {
    const target = eventType.startsWith('customer_') || eventType === 'order_shipped' ? recipient : process.env.ORDER_NOTIFICATION_EMAIL?.trim();
    return Boolean(
      process.env.GMAIL_USER?.trim() &&
      process.env.GMAIL_APP_PASSWORD?.trim() &&
      emailPattern.test(target || '')
    );
  }
  return false;
}

function confirmationDate(value) {
  const parsed = new Date(`${String(value || '').replace(' ', 'T')}Z`);
  if (Number.isNaN(parsed.getTime())) return 'Unavailable';
  return parsed.toLocaleString('en-BD', { timeZone: 'Asia/Dhaka', dateStyle: 'medium', timeStyle: 'short' });
}

export function buildOrderEmailContent(order, eventType = 'order_confirmed') {
  const items = order.items.map(item => `${item.name} Ã— ${item.quantity} â€” BDT ${money(item.lineTotalBdt)}`);
  const address = [order.deliveryAddress, order.deliveryCity].filter(Boolean).join(', ');
  const eventContent = {
    new_order: { heading: 'NEW ORDER â€” PENDING CONFIRMATION', intro: 'A new order has been placed and is awaiting confirmation.' },
    customer_order_received: { heading: 'WE RECEIVED YOUR ORDER!', intro: `Hello ${order.customerName}, we received your MINI MOTORS order. It is pending confirmation.` },
    order_confirmed: { heading: 'ORDER CONFIRMED', intro: 'An order has been confirmed.' },
    customer_order_confirmed: { heading: 'YOUR ORDER IS CONFIRMED!', intro: `Hello ${order.customerName}, your MINI MOTORS order is confirmed.` },
    customer_order_processing: { heading: 'YOUR ORDER IS BEING PREPARED!', intro: `Hello ${order.customerName}, we are preparing your MINI MOTORS order.` },
    order_shipped: { heading: 'YOUR ORDER HAS SHIPPED', intro: `Hello ${order.customerName}, your MINI MOTORS order is on its way.` },
    customer_order_delivered: { heading: 'YOUR ORDER HAS BEEN DELIVERED!', intro: `Hello ${order.customerName}, your MINI MOTORS order has been delivered.` },
    customer_order_cancelled: { heading: 'YOUR ORDER HAS BEEN CANCELLED', intro: `Hello ${order.customerName}, your MINI MOTORS order has been cancelled.` },
    owner_order_cancelled: { heading: 'ORDER CANCELLED', intro: 'An order has been cancelled.' }
  };
  const { heading, intro } = eventContent[eventType] || eventContent.order_confirmed;
  const customerEvent = eventType.startsWith('customer_') || eventType === 'order_shipped';
  const confirmationDateLabel = eventType === 'new_order' ? 'Order date' : 'Confirmed';
  const lines = [
    `MINI MOTORS â€” ${heading}`,
    '',
    intro,
    '',
    `Order ID: ${order.orderNumber}`,
    ...(customerEvent ? [] : [`Customer: ${order.customerName}`, `Customer phone: ${order.customerPhone}`]),
    `Delivery address: ${address}`,
    '',
    'Ordered products:',
    ...items.map(item => `â€¢ ${item}`),
    '',
    ...(eventType === 'customer_order_received' ? [`Subtotal: BDT ${money(order.subtotalBdt)}`, `Delivery fee: BDT ${money(order.deliveryChargeBdt)}`] : []),
    `Total: BDT ${money(order.totalBdt)}`,
    ...(eventType === 'customer_order_received' ? [`Payment method: ${order.paymentMethod}`, 'Order status: Pending Confirmation']
      : eventType === 'order_shipped' ? [`Shipping status: Shipped`, `Shipping date: ${confirmationDate(order.shippedAt)}`]
      : eventType === 'customer_order_processing' ? ['Payment method: ' + order.paymentMethod, 'Order status: Processing']
        : eventType === 'customer_order_delivered' ? ['Delivery status: Delivered']
          : eventType === 'customer_order_cancelled' || eventType === 'owner_order_cancelled' ? ['Order status: Cancelled']
            : [`Payment method: ${order.paymentMethod}`, `${confirmationDateLabel}: ${confirmationDate(eventType === 'new_order' ? order.createdAt : order.confirmedAt)}`]),
    ...(eventType === 'customer_order_cancelled' ? ['For questions about this cancellation, please contact MINI MOTORS.'] : [])
  ];
  const htmlItems = order.items.map(item => `<li>${safeText(item.name)} Ã— ${item.quantity} <span>â€” BDT ${money(item.lineTotalBdt)}</span></li>`).join('');
  const statusDetails = eventType === 'customer_order_received' ? `<b>Subtotal:</b> BDT ${money(order.subtotalBdt)}<br><b>Delivery fee:</b> BDT ${money(order.deliveryChargeBdt)}<br><b>Payment method:</b> ${safeText(order.paymentMethod)}<br><b>Order status:</b> Pending Confirmation`
    : eventType === 'customer_order_processing' ? `<b>Payment method:</b> ${safeText(order.paymentMethod)}<br><b>Order status:</b> Processing`
      : eventType === 'customer_order_delivered' ? '<b>Delivery status:</b> Delivered'
      : eventType === 'customer_order_cancelled' || eventType === 'owner_order_cancelled' ? '<b>Order status:</b> Cancelled'
    : eventType === 'order_shipped'
    ? `<b>Shipping status:</b> Shipped<br><b>Shipping date:</b> ${safeText(confirmationDate(order.shippedAt))}`
    : `<b>Payment method:</b> ${safeText(order.paymentMethod)}<br><b>${eventType === 'new_order' ? 'Order date' : 'Confirmed'}:</b> ${safeText(confirmationDate(eventType === 'new_order' ? order.createdAt : order.confirmedAt))}`;
  const cancellationNote = eventType === 'customer_order_cancelled' ? '<p>For questions about this cancellation, please contact MINI MOTORS.</p>' : '';
  const html = `<main style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;color:#202124"><h1 style="font-size:22px">MINI MOTORS</h1><h2 style="font-size:18px">${safeText(heading)}</h2><p>${safeText(intro)}</p><p><b>Order ID:</b> ${safeText(order.orderNumber)}</p>${customerEvent ? '' : `<p><b>Customer:</b> ${safeText(order.customerName)}<br><b>Phone:</b> ${safeText(order.customerPhone)}</p>`}<p><b>Delivery address:</b><br>${safeText(address)}</p><h3 style="font-size:16px">Ordered products</h3><ul>${htmlItems}</ul><p style="font-size:18px"><b>${eventType === 'customer_order_received' ? `Subtotal: BDT ${money(order.subtotalBdt)}<br>Delivery fee: BDT ${money(order.deliveryChargeBdt)}<br>` : ''}Total: BDT ${money(order.totalBdt)}</b></p><p>${statusDetails}</p>${cancellationNote}</main>`;
  return { text: lines.join('\n'), html };
}

export async function sendGmailNotification(order, { eventType = 'order_confirmed' } = {}) {
  const recipient = eventType.startsWith('customer_') || eventType === 'order_shipped' ? order.recipientEmail : process.env.ORDER_NOTIFICATION_EMAIL;
  if (!isNotificationConfigured('gmail', { eventType, recipient })) throw new NotificationDeliveryError('Gmail is not configured.');
  const user = process.env.GMAIL_USER.trim();
  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass: process.env.GMAIL_APP_PASSWORD.replace(/\s+/g, '') },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true }
  });
  const content = buildOrderEmailContent(order, eventType);
  const subjectLabels = {
    new_order: 'NEW ORDER â€” PENDING CONFIRMATION',
    customer_order_received: 'We Received Your Order!',
    order_confirmed: 'Order Confirmed', customer_order_confirmed: 'Your Order Is Confirmed!',
    customer_order_processing: 'Your Order Is Being Prepared!', order_shipped: 'Your Order Has Been Shipped!',
    customer_order_delivered: 'Your Order Has Been Delivered!', customer_order_cancelled: 'Your Order Has Been Cancelled.',
    owner_order_cancelled: 'Order Cancelled'
  };
  const subjectLabel = subjectLabels[eventType] || subjectLabels.order_confirmed;
  const result = await transporter.sendMail({
    from: { name: process.env.GMAIL_FROM_NAME?.trim() || 'MINI MOTORS', address: user },
    to: recipient.trim(),
    subject: `MINI MOTORS â€” ${subjectLabel} #${order.orderNumber}`,
    text: content.text,
    html: content.html,
    signal: AbortSignal.timeout(20_000)
  });
  return { providerMessageId: String(result.messageId || '').slice(0, 250) || null };
}

export function sendConfiguredNotification(channel, order, options) {
  if (channel !== 'gmail') throw new NotificationDeliveryError('Unsupported notification channel.');
  return sendGmailNotification(order, options);
}

function safeSmtpDiagnostics(error) {
  const safeToken = value => /^[A-Z0-9_]{1,40}$/.test(String(value || '').toUpperCase()) ? String(value).toUpperCase() : '';
  const details = [];
  const code = safeToken(error?.code);
  const originalCode = safeToken(error?.originalCode);
  if (code) details.push(`code=${code}`);
  if (originalCode) details.push(`cause=${originalCode}`);
  const command = String(error?.command || '').toUpperCase();
  const stage = command === 'CONN' ? 'connect'
    : command === 'EHLO' || command === 'HELO' ? 'greeting'
      : command.startsWith('AUTH ') ? 'auth'
        : command === 'STARTTLS' ? 'tls'
          : command === 'MAIL FROM' ? 'sender-envelope'
            : command === 'RCPT TO' ? 'recipient-envelope'
              : command === 'DATA' ? 'message-data'
                : command === 'API' ? 'transport-api' : '';
  if (stage) details.push(`stage=${stage}`);
  const responseCode = Number(error?.responseCode);
  if (Number.isInteger(responseCode) && responseCode >= 100 && responseCode <= 599) details.push(`smtp=${responseCode}`);
  const timeoutType = safeToken(error?.timeoutType);
  if (timeoutType) details.push(`timeout=${timeoutType}`);
  return details.length ? ` (${details.join(', ')})` : '';
}

export function safeNotificationError(error) {
  if (error instanceof NotificationDeliveryError) return error.message.slice(0, 300);
  const code = String(error?.code || '');
  const responseCode = Number(error?.responseCode);
  const diagnostics = safeSmtpDiagnostics(error);
  if (responseCode >= 400 && responseCode < 600) {
    const outcome = responseCode < 500 || responseCode === 503 ? 'temporarily deferred' : 'rejected';
    return `Gmail ${outcome} the SMTP transaction${diagnostics}. The server did not accept the message.`;
  }
  if (code === 'EDNS') return `Gmail SMTP DNS resolution failed before connecting${diagnostics}. No message was submitted.`;
  const originalCode = String(error?.originalCode || '');
  if (['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'ENOTFOUND', 'EAI_AGAIN'].includes(originalCode)) {
    return `Gmail SMTP connection could not be established${diagnostics}. No message was submitted.`;
  }
  if (code === 'ETIMEDOUT' && ['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT'].includes(error?.timeoutType)) {
    return `Gmail SMTP timed out before message submission${diagnostics}. No message was submitted.`;
  }
  if (code === 'EAUTH' || code === 'ENOAUTH') return `Gmail SMTP authentication failed${diagnostics}. No message was submitted.`;
  if (code === 'EENVELOPE') return `Gmail rejected the SMTP sender or recipient${diagnostics}. No message was submitted.`;
  if (code === 'ETIMEDOUT' || code === 'ESOCKET' || code === 'ECONNECTION' || code === 'EABORT' || error?.name === 'AbortError') {
    return `Gmail SMTP connection ended during delivery; acceptance may be uncertain${diagnostics}. Check provider history before retrying.`;
  }
  return `Provider delivery result may be uncertain${diagnostics}. Check provider history before retrying.`;
}
