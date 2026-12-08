import test from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { sendConfiguredNotification } from '../server/notificationProviders.js';

test('actual Gmail notification sender uses the verified SMTP transport and can be exercised without network access', async t => {
  const previous = {
    GMAIL_USER: process.env.GMAIL_USER,
    GMAIL_APP_PASSWORD: process.env.GMAIL_APP_PASSWORD,
    ORDER_NOTIFICATION_EMAIL: process.env.ORDER_NOTIFICATION_EMAIL,
    GMAIL_FROM_NAME: process.env.GMAIL_FROM_NAME
  };
  Object.assign(process.env, {
    GMAIL_USER: 'sender@example.invalid',
    GMAIL_APP_PASSWORD: 'mock app password',
    ORDER_NOTIFICATION_EMAIL: 'owner@example.invalid',
    GMAIL_FROM_NAME: 'MINI MOTORS TEST'
  });

  const calls = {};
  t.mock.method(nodemailer, 'createTransport', options => {
    calls.transportOptions = options;
    return {
      async sendMail(message) {
        calls.message = message;
        return { messageId: 'mock-gmail-message-id' };
      }
    };
  });

  try {
    const result = await sendConfiguredNotification('gmail', {
      orderNumber: 'MM-SAFE-TEST',
      customerName: 'Test Buyer',
      customerPhone: '0000000000',
      deliveryAddress: 'Test Road',
      deliveryCity: 'Test City',
      items: [{ name: 'Test Model', quantity: 1, lineTotalBdt: 100 }],
      totalBdt: 100,
      paymentMethod: 'Cash on Delivery',
      createdAt: '2026-12-08 00:00:00'
    }, { eventType: 'new_order' });

    assert.equal(result.providerMessageId, 'mock-gmail-message-id');
    assert.equal(calls.transportOptions.host, 'smtp.gmail.com');
    assert.equal(calls.transportOptions.port, 465);
    assert.equal(calls.transportOptions.secure, true);
    assert.deepEqual(calls.transportOptions.tls, { minVersion: 'TLSv1.2', rejectUnauthorized: true });
    assert.equal(calls.transportOptions.connectionTimeout, 10_000);
    assert.equal(calls.transportOptions.greetingTimeout, 10_000);
    assert.equal(calls.transportOptions.socketTimeout, 15_000);
    assert.deepEqual(calls.transportOptions.auth, { user: 'sender@example.invalid', pass: 'mockapppassword' });
    assert.equal(calls.message.from.address, 'sender@example.invalid');
    assert.equal(calls.message.to, 'owner@example.invalid');
    assert.match(calls.message.subject, /NEW ORDER/);
    assert.match(calls.message.text, /MM-SAFE-TEST/);
    assert.match(calls.message.html, /MM-SAFE-TEST/);
    assert.equal(calls.message.signal instanceof AbortSignal, true);
    assert.equal(Object.hasOwn(calls.message, 'attachments'), false);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('customer order receipt uses the saved checkout email and marks the order pending confirmation', async t => {
  const previous = { GMAIL_USER: process.env.GMAIL_USER, GMAIL_APP_PASSWORD: process.env.GMAIL_APP_PASSWORD };
  Object.assign(process.env, { GMAIL_USER: 'sender@example.invalid', GMAIL_APP_PASSWORD: 'mock-password' });
  let sentMessage;
  t.mock.method(nodemailer, 'createTransport', () => ({ async sendMail(message) { sentMessage = message; return { messageId: 'mock-receipt-id' }; } }));
  try {
    const result = await sendConfiguredNotification('gmail', {
      orderNumber: 'MM-RECEIPT-SAFE', customerName: 'Test Buyer', recipientEmail: 'buyer@example.invalid',
      deliveryAddress: 'Test Road 9', deliveryCity: 'Dhaka', totalBdt: 1_200,
      items: [{ name: 'Mini Racer', quantity: 2, lineTotalBdt: 1_050 }], createdAt: '2026-12-08 00:00:00'
    }, { eventType: 'customer_order_received' });
    assert.equal(result.providerMessageId, 'mock-receipt-id');
    assert.equal(sentMessage.to, 'buyer@example.invalid');
    assert.match(sentMessage.subject, /We Received Your Order!/);
    assert.match(sentMessage.text, /Mini Racer/);
    assert.match(sentMessage.text, /2/);
    assert.match(sentMessage.text, /BDT 1,200/);
    assert.match(sentMessage.text, /Test Road 9, Dhaka/);
    assert.match(sentMessage.text, /Pending Confirmation/);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('lifecycle sender routes every supported event to the correct recipient with safe content', async t => {
  const previous = {
    GMAIL_USER: process.env.GMAIL_USER,
    GMAIL_APP_PASSWORD: process.env.GMAIL_APP_PASSWORD,
    ORDER_NOTIFICATION_EMAIL: process.env.ORDER_NOTIFICATION_EMAIL
  };
  Object.assign(process.env, {
    GMAIL_USER: 'sender@example.invalid', GMAIL_APP_PASSWORD: 'mock-password',
    ORDER_NOTIFICATION_EMAIL: 'owner@example.invalid'
  });
  const messages = [];
  t.mock.method(nodemailer, 'createTransport', () => ({ async sendMail(message) { messages.push(message); return { messageId: `mock-${messages.length}` }; } }));
  const events = [
    ['new_order', 'owner@example.invalid', /NEW ORDER/],
    ['customer_order_received', 'buyer@example.invalid', /We Received Your Order!/],
    ['order_confirmed', 'owner@example.invalid', /Order Confirmed/],
    ['customer_order_confirmed', 'buyer@example.invalid', /Your Order Is Confirmed!/],
    ['customer_order_processing', 'buyer@example.invalid', /Your Order Is Being Prepared!/],
    ['order_shipped', 'buyer@example.invalid', /Your Order Has Been Shipped!/],
    ['customer_order_delivered', 'buyer@example.invalid', /Your Order Has Been Delivered!/],
    ['customer_order_cancelled', 'buyer@example.invalid', /Your Order Has Been Cancelled/],
    ['owner_order_cancelled', 'owner@example.invalid', /Order Cancelled/]
  ];
  const order = {
    orderNumber: 'MM-LIFECYCLE-TEST', customerName: 'Test Buyer', customerPhone: 'PRIVATE-PHONE',
    recipientEmail: 'buyer@example.invalid', deliveryAddress: 'Test Road', deliveryCity: 'Dhaka',
    subtotalBdt: 850, deliveryChargeBdt: 120, totalBdt: 970, paymentMethod: 'Cash on Delivery',
    createdAt: '2026-12-08 00:00:00', confirmedAt: '2026-12-08 00:05:00', shippedAt: '2026-12-08 00:10:00',
    items: [{ name: '<script>Mini Car</script>', quantity: 2, lineTotalBdt: 850 }]
  };
  try {
    for (const [eventType, recipient, subjectPattern] of events) {
      await sendConfiguredNotification('gmail', order, { eventType });
      const message = messages.at(-1);
      assert.equal(message.to, recipient, `${eventType} recipient`);
      assert.match(message.subject, subjectPattern, `${eventType} subject`);
      assert.match(message.text, /MM-LIFECYCLE-TEST/);
      assert.match(message.text, /Mini Car/);
      assert.match(message.html, /&lt;script&gt;Mini Car&lt;\/script&gt;/);
      if (eventType.startsWith('customer_') || eventType === 'order_shipped') assert.doesNotMatch(message.text, /PRIVATE-PHONE/);
      if (eventType === 'customer_order_confirmed') assert.match(message.text, /confirmed/i);
      if (eventType === 'customer_order_processing') assert.match(message.text, /Order status: Processing/);
      if (eventType === 'order_shipped') assert.match(message.text, /Shipping status: Shipped/);
      if (eventType === 'customer_order_delivered') assert.match(message.text, /Delivery status: Delivered/);
      if (eventType === 'customer_order_cancelled' || eventType === 'owner_order_cancelled') assert.match(message.text, /Order status: Cancelled/);
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
