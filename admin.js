(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const money = value => `৳${Number(value || 0).toLocaleString('en-BD')}`;
  const date = value => value ? new Date(`${value.replace(' ', 'T')}Z`).toLocaleString() : '—';
  const nextOrderStatuses = {
    Pending: ['Confirmed', 'Cancelled'], Confirmed: ['Processing', 'Cancelled'],
    Processing: ['Shipped', 'Cancelled'], Shipped: ['Delivered'], Delivered: [], Cancelled: []
  };
  const state = { csrf: '', admin: null, products: [], currentPage: 'overview', editing: null, toastTimer: null };

  async function api(path, options = {}) {
    const method = options.method || 'GET';
    const headers = new Headers(options.headers || {});
    if (options.body !== undefined && !(options.body instanceof Blob)) headers.set('Content-Type', 'application/json');
    if (!['GET', 'HEAD'].includes(method) && state.csrf) headers.set('X-CSRF-Token', state.csrf);
    const response = await fetch(path, { method, headers, body: options.body === undefined ? undefined : options.body instanceof Blob ? options.body : JSON.stringify(options.body) });
    const payload = response.status === 204 ? {} : await response.json().catch(() => ({}));
    if (response.status === 401) window.location.replace('/admin/login');
    if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
    return payload;
  }

  function notify(message, isError = false) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.toggle('error', isError);
    toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
  }

  function showDashboard(admin, csrf) {
    state.admin = admin;
    state.csrf = csrf;
    $('#dashboard-view').hidden = false;
    $('#admin-email').textContent = admin.email;
    loadPage('overview').catch(error => notify(error.message, true));
  }

  async function restoreSession() {
    try {
      const payload = await api('/api/admin/session');
      showDashboard(payload.admin, payload.csrfToken);
    } catch {
      window.location.replace('/admin/login');
    }
  }

  function setPage(page) {
    state.currentPage = page;
    document.querySelectorAll('.admin-page').forEach(section => { section.hidden = section.id !== `page-${page}`; });
    document.querySelectorAll('[data-page]').forEach(button => button.classList.toggle('active', button.dataset.page === page));
  }

  async function loadPage(page) {
    setPage(page);
    if (page === 'overview') return loadOverview();
    if (page === 'products') return loadProducts();
    if (page === 'inventory') return loadInventory();
    if (page === 'orders') return loadOrders();
    if (page === 'settings') return loadSettings();
  }

  async function loadOverview() {
    const [{ overview }, { products }] = await Promise.all([api('/api/admin/overview'), api('/api/admin/products')]);
    state.products = products;
    const cards = [
      ['Active products', overview.totalProducts], ['Available stock', overview.totalStock],
      ['Out of stock', overview.outOfStockProducts, 'alert'], ['Low stock', overview.lowStockProducts, 'alert'],
      ['Total orders', overview.totalOrders], ['Pending orders', overview.pendingOrders, 'alert'],
      ['Completed orders', overview.completedOrders]
    ];
    $('#overview-stats').innerHTML = cards.map(([label, value, type]) => `<article class="stat-card ${type || ''}"><span>${escapeHtml(label)}</span><strong>${Number(value || 0).toLocaleString()}</strong></article>`).join('');
    $('#sample-data-notice').hidden = !products.some(product => Boolean(product.isSample));
    $('#recent-orders').innerHTML = overview.recentOrders.length ? `<table class="data-table"><thead><tr><th>Order</th><th>Customer</th><th>Date</th><th>Status</th><th>Total</th></tr></thead><tbody>${overview.recentOrders.map(order => `<tr><td><button class="text-button" data-open-order="${escapeHtml(order.orderNumber)}">${escapeHtml(order.orderNumber)}</button></td><td>${escapeHtml(order.customerName)}</td><td>${escapeHtml(date(order.createdAt))}</td><td><span class="status-pill ${order.status.toLowerCase()}">${escapeHtml(order.status)}</span></td><td>${money(order.totalBdt)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty-row">No orders have been placed yet.</div>';
  }

  function stockBadge(product) {
    if (!product.stockQuantity) return '<span class="stock-status out">Out of stock</span>';
    if (product.stockQuantity <= product.lowStockThreshold) return `<span class="stock-status low">Low · ${product.stockQuantity}</span>`;
    return `<span class="stock-status">${product.stockQuantity} in stock</span>`;
  }

  function filteredProducts() {
    const query = $('#product-search').value.trim().toLowerCase();
    return state.products.filter(product => !query || `${product.name} ${product.vehicleMake} ${product.modelName} ${product.scale}`.toLowerCase().includes(query));
  }

  function renderProducts() {
    const products = filteredProducts();
    $('#products-table').innerHTML = products.length ? `<table class="data-table"><thead><tr><th>Product</th><th>Scale</th><th>Price</th><th>Stock</th><th>Available</th><th>Featured</th><th>New arrivals</th><th>Actions</th></tr></thead><tbody>${products.map(product => `<tr>
      <td><div class="product-cell"><img src="/${escapeHtml(product.image)}" alt=""><span><b>${escapeHtml(product.name)}</b><small>${escapeHtml(product.vehicleMake)} · ${escapeHtml(product.modelName || 'Model not set')}${product.isSample ? ' · SAMPLE' : ''}</small></span></div></td>
      <td>${escapeHtml(product.scale)}</td><td>${money(product.price)}</td>
      <td><div class="stock-edit"><input class="stock-editor" type="number" min="0" max="100000000" value="${product.stockQuantity}" aria-label="Stock for ${escapeHtml(product.name)}" data-stock-input="${escapeHtml(product.id)}"><button class="small-button" data-save-stock="${escapeHtml(product.id)}">Save</button></div>${stockBadge(product)}</td>
      <td><span class="status-pill ${product.isActive ? 'delivered' : 'cancelled'}">${product.isActive ? 'Available' : 'Archived'}</span></td>
      <td><label class="toggle-label"><input type="checkbox" data-featured-toggle="${escapeHtml(product.id)}" ${product.featured ? 'checked' : ''} ${product.isActive ? '' : 'disabled'}> Featured</label></td>
      <td><label class="toggle-label"><input type="checkbox" data-arrival-toggle="${escapeHtml(product.id)}" ${product.newArrival ? 'checked' : ''} ${product.isActive ? '' : 'disabled'}> New</label></td>
      <td class="actions"><button class="small-button" data-edit-product="${escapeHtml(product.id)}">Edit</button> ${product.isActive ? `<button class="small-button danger" data-archive-product="${escapeHtml(product.id)}">Archive</button>` : ''}</td>
    </tr>`).join('')}</tbody></table>` : '<div class="empty-row">No products found.</div>';
  }

  async function loadProducts() {
    const payload = await api('/api/admin/products');
    state.products = payload.products;
    renderProducts();
  }

  async function loadInventory() {
    const [{ overview }, { products }] = await Promise.all([api('/api/admin/overview'), api('/api/admin/inventory')]);
    state.products = products;
    $('#inventory-summary').innerHTML = `<span>Total units <b>${Number(overview.totalStock).toLocaleString()}</b></span><span>Low stock <b>${overview.lowStockProducts}</b></span><span>Out of stock <b>${overview.outOfStockProducts}</b></span>`;
    renderInventory();
  }

  function renderInventory() {
    const filter = $('#inventory-filter').value;
    const products = state.products.filter(product => filter === 'low' ? product.stockQuantity > 0 && product.stockQuantity <= product.lowStockThreshold : filter === 'out' ? product.stockQuantity === 0 : true);
    $('#inventory-table').innerHTML = products.length ? `<table class="data-table"><thead><tr><th>Product</th><th>Scale</th><th>Current stock</th><th>Stock level</th><th>Set quantity</th></tr></thead><tbody>${products.map(product => `<tr><td><div class="product-cell"><img src="/${escapeHtml(product.image)}" alt=""><span><b>${escapeHtml(product.name)}</b><small>${escapeHtml(product.vehicleMake)} · ${escapeHtml(product.modelName)}</small></span></div></td><td>${escapeHtml(product.scale)}</td><td><b>${product.stockQuantity}</b></td><td>${stockBadge(product)}</td><td><div class="stock-edit"><input class="stock-editor" type="number" min="0" max="100000000" value="${product.stockQuantity}" aria-label="New stock quantity for ${escapeHtml(product.name)}" data-stock-input="${escapeHtml(product.id)}"><button class="small-button" data-save-stock="${escapeHtml(product.id)}">Save</button></div></td></tr>`).join('')}</tbody></table>` : '<div class="empty-row">No products match this stock filter.</div>';
  }

  async function loadOrders() {
    const status = $('#order-filter').value;
    const payload = await api(`/api/admin/orders${status ? `?status=${encodeURIComponent(status)}` : ''}`);
    $('#orders-table').innerHTML = payload.orders.length ? `<table class="data-table"><thead><tr><th>Reference</th><th>Date</th><th>Customer</th><th>Phone</th><th>Status</th><th>Payment</th><th>Total</th><th></th></tr></thead><tbody>${payload.orders.map(order => `<tr><td><b>${escapeHtml(order.orderNumber)}</b></td><td>${escapeHtml(date(order.createdAt))}</td><td>${escapeHtml(order.customerName)}</td><td>${escapeHtml(order.customerPhone)}</td><td><span class="status-pill ${order.status.toLowerCase()}">${escapeHtml(order.status)}</span></td><td>${escapeHtml(order.paymentStatus || 'Pending')}</td><td>${money(order.totalBdt)}</td><td><button class="small-button" data-open-order="${escapeHtml(order.orderNumber)}">View</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty-row">No orders found.</div>';
  }

  async function viewOrder(orderNumber) {
    const { order } = await api(`/api/admin/orders/${encodeURIComponent(orderNumber)}`);
    const notificationLabel = status => ({ Sent: 'Sent', Failed: 'Failed', NotConfigured: 'Not configured', NotAvailable: 'Not available', Pending: 'Pending', Sending: 'Sending' })[status] || status;
    const notificationRows = [
      ...(order.notifications?.newOrderEmail?.exists ? [['newOrderEmail', 'New order email', 'new-order-email']] : []),
      ...(order.notifications?.customerOrderEmail?.exists ? [['customerOrderEmail', 'Order-received email to customer', 'customer-order-email']] : []),
      ...(order.notifications?.confirmedCustomerEmail?.exists ? [['confirmedCustomerEmail', 'Confirmation email to customer', 'confirmed-customer-email']] : []),
      ...(order.notifications?.processingEmail?.exists ? [['processingEmail', 'Processing email to customer', 'processing-email']] : []),
      ...(order.confirmedAt ? [['gmail', 'Confirmation email to store', 'gmail']] : []),
      ...(order.notifications?.shippedEmail?.exists ? [['shippedEmail', 'Shipping email to customer', 'shipped-email']] : []),
      ...(order.notifications?.deliveredEmail?.exists ? [['deliveredEmail', 'Delivery email to customer', 'delivered-email']] : []),
      ...(order.notifications?.cancelledCustomerEmail?.exists ? [['cancelledCustomerEmail', 'Cancellation email to customer', 'cancelled-customer-email']] : []),
      ...(order.notifications?.cancelledOwnerEmail?.exists ? [['cancelledOwnerEmail', 'Cancellation email to store', 'cancelled-owner-email']] : [])
    ];
    const notificationCard = `<article class="detail-box full"><h3>Order notifications</h3><div class="notification-statuses">${notificationRows.map(([key, label, retryKey]) => {
      const detail = order.notifications?.[key] || { status: 'Pending', attemptCount: 0 };
      const canRetry = detail.retryable && ['Failed', 'NotConfigured'].includes(detail.status);
      return `<section class="notification-row"><div><b>${label}:</b> <span class="notification-state ${detail.status.toLowerCase()}">${escapeHtml(notificationLabel(detail.status))}</span>${detail.attemptCount ? `<small>Attempts: ${detail.attemptCount}</small>` : ''}${detail.lastError ? `<small>${escapeHtml(detail.lastError)}</small>` : ''}</div>${canRetry ? `<button class="small-button" data-retry-notification="${retryKey}" data-order-number="${escapeHtml(order.orderNumber)}">Retry</button>` : ''}</section>`;
    }).join('')}</div></article>`;
    $('#order-detail-title').textContent = order.orderNumber;
    $('#order-detail-content').innerHTML = `<div class="detail-grid">
      <article class="detail-box"><h3>Customer</h3><p>${escapeHtml(order.customerName)}</p><p>${escapeHtml(order.customerPhone)}</p><p>${escapeHtml(order.customerEmail || 'No email provided')}</p></article>
      <article class="detail-box"><h3>Delivery</h3><p>${escapeHtml(order.deliveryAddress)}</p><p>${escapeHtml(order.deliveryCity)}</p><p>${escapeHtml(order.customerNotes || 'No order notes')}</p></article>
      <article class="detail-box full"><h3>Order items</h3><table class="order-items"><thead><tr><th>Product</th><th>Scale</th><th>Qty</th><th>Each</th><th>Line total</th></tr></thead><tbody>${order.items.map(item => `<tr><td>${escapeHtml(item.name)}<small>${escapeHtml(item.vehicleMake)} · ${escapeHtml(item.modelName || '')}</small></td><td>${escapeHtml(item.scale)}</td><td>${item.quantity}</td><td>${money(item.unitPriceBdt)}</td><td>${money(item.lineTotalBdt)}</td></tr>`).join('')}</tbody></table><p>Subtotal: ${money(order.subtotalBdt)} · Delivery: ${money(order.deliveryChargeBdt)} · Total: <b>${money(order.totalBdt)}</b></p></article>
      <article class="detail-box full"><h3>Payment & status</h3><p>${escapeHtml(order.paymentMethod)} · ${escapeHtml(order.paymentStatus || 'Pending')}</p><div class="order-status-editor"><select id="order-status-choice">${[order.status, ...(nextOrderStatuses[order.status] || [])].map(status => `<option value="${status}" ${order.status === status ? 'selected' : ''}>${status}</option>`).join('')}</select><button class="small-button" data-save-order-status="${escapeHtml(order.orderNumber)}">UPDATE STATUS</button><span>Current: ${escapeHtml(order.status)}</span></div></article>
      ${notificationCard}
    </div>`;
    $('#order-detail-panel').hidden = false;
    $('#order-detail-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function loadSettings() {
    const { settings } = await api('/api/admin/store-settings');
    const form = $('#settings-form');
    form.elements.storeName.value = settings.storeName || '';
    form.elements.contactEmail.value = settings.contactEmail || '';
    form.elements.contactPhone.value = settings.contactPhone || '';
    form.elements.deliveryChargeBdt.value = settings.deliveryChargeBdt ?? '';
  }

  function closeProductEditor() {
    $('#product-editor').hidden = true;
    $('#product-form').reset();
    state.editing = null;
  }

  function openProductEditor(product = null) {
    const form = $('#product-form');
    form.reset();
    const categorySelect = form.elements.type;
    categorySelect.querySelectorAll('[data-existing-category]').forEach(option => option.remove());
    state.editing = product;
    $('#product-editor').hidden = false;
    $('#product-editor-title').textContent = product ? 'Edit product' : 'Add a product';
    $('#initial-stock-field').hidden = Boolean(product);
    $('#product-form-note').textContent = product ? 'Stock is managed separately in Inventory. Price and product changes do not rewrite historical orders.' : 'New products are created as real inventory listings.';
    $('#current-image-label').textContent = product ? `Current image: ${product.image}` : 'Choose a product image to upload.';
    $('#product-image-preview').hidden = !product;
    if (product) {
      if (![...categorySelect.options].some(option => option.value === product.type)) {
        const legacyCategory = new Option(`${product.type} (existing)`, product.type);
        legacyCategory.dataset.existingCategory = 'true';
        categorySelect.add(legacyCategory);
      }
      for (const key of ['id','name','vehicleMake','modelName','scale','type','modelMaker','price','description']) form.elements[key].value = product[key] ?? '';
      form.elements.currentImage.value = product.image;
      form.elements.featured.checked = Boolean(product.featured);
      form.elements.newArrival.checked = Boolean(product.newArrival);
      form.elements.isSample.checked = Boolean(product.isSample);
      form.elements.isActive.checked = Boolean(product.isActive);
      $('#product-image-preview').src = `/${product.image}`;
    } else {
      form.elements.isActive.checked = true;
      form.elements.isSample.checked = false;
      form.elements.stockQuantity.value = 0;
    }
    $('#product-editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function uploadImage(file) {
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 4 * 1024 * 1024) throw new Error('Choose a JPEG, PNG or WebP image smaller than 4 MB.');
    const { image } = await api('/api/admin/uploads', { method: 'POST', body: file, headers: { 'Content-Type': file.type } });
    return image;
  }

  $('#logout-button').addEventListener('click', async () => {
    try { await api('/api/admin/logout', { method: 'POST', body: {} }); } catch {}
    window.location.replace('/admin/login');
  });

  document.addEventListener('click', async event => {
    const pageButton = event.target.closest('[data-page]');
    if (pageButton) { await loadPage(pageButton.dataset.page).catch(error => notify(error.message, true)); return; }
    if (event.target.closest('[data-refresh]')) { await loadPage(state.currentPage).catch(error => notify(error.message, true)); return; }
    if (event.target.closest('#new-product-button')) { openProductEditor(); return; }
    if (event.target.closest('#cancel-product-edit, #cancel-product-edit-bottom')) { closeProductEditor(); return; }
    const editButton = event.target.closest('[data-edit-product]');
    if (editButton) { const product = state.products.find(item => item.id === editButton.dataset.editProduct); if (product) openProductEditor(product); return; }
    const saveStock = event.target.closest('[data-save-stock]');
    if (saveStock) {
      const input = document.querySelector(`[data-stock-input="${CSS.escape(saveStock.dataset.saveStock)}"]`);
      saveStock.disabled = true;
      try { await api(`/api/admin/products/${encodeURIComponent(saveStock.dataset.saveStock)}/stock`, { method: 'PUT', body: { quantity: Number(input.value) } }); notify('Stock quantity saved.'); await (state.currentPage === 'inventory' ? loadInventory() : loadProducts()); }
      catch (error) { notify(error.message, true); }
      finally { saveStock.disabled = false; }
      return;
    }
    const openOrder = event.target.closest('[data-open-order]');
    if (openOrder) { try { if (state.currentPage !== 'orders') await loadPage('orders'); await viewOrder(openOrder.dataset.openOrder); } catch (error) { notify(error.message, true); } return; }
    const saveStatus = event.target.closest('[data-save-order-status]');
    if (saveStatus) {
      const status = $('#order-status-choice').value;
      saveStatus.disabled = true;
      try { await api(`/api/admin/orders/${encodeURIComponent(saveStatus.dataset.saveOrderStatus)}`, { method: 'PATCH', body: { status } }); notify('Order status updated.'); await loadOrders(); await viewOrder(saveStatus.dataset.saveOrderStatus); }
      catch (error) { notify(error.message, true); }
      finally { saveStatus.disabled = false; }
      return;
    }
    const retryNotification = event.target.closest('[data-retry-notification]');
    if (retryNotification) {
      const retryMetadata = {
        gmail: { channel: 'gmail', event: 'order_confirmed', key: 'gmail' },
        'new-order-email': { channel: 'gmail', event: 'new_order', key: 'newOrderEmail' },
        'customer-order-email': { channel: 'gmail', event: 'customer_order_received', key: 'customerOrderEmail' },
        'confirmed-customer-email': { channel: 'gmail', event: 'customer_order_confirmed', key: 'confirmedCustomerEmail' },
        'processing-email': { channel: 'gmail', event: 'customer_order_processing', key: 'processingEmail' },
        'shipped-email': { channel: 'gmail', event: 'order_shipped', key: 'shippedEmail' },
        'delivered-email': { channel: 'gmail', event: 'customer_order_delivered', key: 'deliveredEmail' },
        'cancelled-customer-email': { channel: 'gmail', event: 'customer_order_cancelled', key: 'cancelledCustomerEmail' },
        'cancelled-owner-email': { channel: 'gmail', event: 'owner_order_cancelled', key: 'cancelledOwnerEmail' }
      }[retryNotification.dataset.retryNotification] || { channel: 'unknown', event: 'unknown' };
      console.info(`[admin-notification-retry] button_clicked channel=${retryMetadata.channel} event=${retryMetadata.event}`);
      retryNotification.disabled = true;
      try {
        const result = await api(`/api/admin/orders/${encodeURIComponent(retryNotification.dataset.orderNumber)}/notifications/${retryNotification.dataset.retryNotification}/retry`, { method: 'POST', body: {} });
        if (result.status === 'Sent') {
          notify('Gmail accepted the email for delivery.');
        } else if (result.status === 'Failed') {
          const savedNotification = result.notification || result.order?.notifications?.[retryMetadata.key];
          notify(`Retry attempt failed: ${result.error || savedNotification?.lastError || 'No delivery confirmation was received.'}`, true);
        } else if (result.retryAccepted) {
          notify(`Retry request was accepted, but delivery is not confirmed: ${result.error || 'Check provider history before retrying.'}`, true);
        } else {
          notify(result.error || 'The retry did not start. Check the notification status and try again later.', true);
        }
      } catch (error) {
        notify(error.message, true);
      } finally {
        try { await viewOrder(retryNotification.dataset.orderNumber); }
        catch (error) { notify(`Could not refresh notification status: ${error.message}`, true); }
        retryNotification.disabled = false;
      }
      return;
    }
    if (event.target.closest('#close-order-detail')) { $('#order-detail-panel').hidden = true; return; }
    const archive = event.target.closest('[data-archive-product]');
    if (archive) {
      const product = state.products.find(item => item.id === archive.dataset.archiveProduct);
      if (!product || !window.confirm(`Archive "${product.name}"? This hides it from the store but keeps historical order details.`)) return;
      const confirmation = window.prompt(`Type the product name exactly to confirm archiving:\n${product.name}`);
      if (confirmation === null) return;
      try { await api(`/api/admin/products/${encodeURIComponent(product.id)}`, { method: 'DELETE', body: { confirmName: confirmation } }); notify('Product archived.'); await loadProducts(); }
      catch (error) { notify(error.message, true); }
      return;
    }
  });

  $('#product-form').addEventListener('change', event => {
    if (event.target.name !== 'imageFile' || !event.target.files[0]) return;
    const file = event.target.files[0];
    $('#current-image-label').textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} MB`;
    $('#product-image-preview').src = URL.createObjectURL(file);
    $('#product-image-preview').hidden = false;
  });

  $('#product-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const isEditing = Boolean(state.editing);
    button.disabled = true;
    try {
      const file = form.elements.imageFile.files[0];
      const image = file ? await uploadImage(file) : form.elements.currentImage.value;
      if (!image) throw new Error('Choose a product image.');
      const data = {
        name: form.elements.name.value,
        vehicleMake: form.elements.vehicleMake.value,
        modelName: form.elements.modelName.value,
        modelMaker: form.elements.modelMaker.value,
        scale: form.elements.scale.value,
        type: form.elements.type.value,
        price: Number(form.elements.price.value),
        description: form.elements.description.value,
        image,
        featured: form.elements.featured.checked,
        newArrival: form.elements.newArrival.checked,
        isSample: form.elements.isSample.checked,
        isActive: form.elements.isActive.checked
      };
      if (state.editing) await api(`/api/admin/products/${encodeURIComponent(state.editing.id)}`, { method: 'PUT', body: data });
      else await api('/api/admin/products', { method: 'POST', body: { ...data, stockQuantity: Number(form.elements.stockQuantity.value) } });
      closeProductEditor();
      notify(isEditing ? 'Product updated.' : 'Product added.');
      await loadProducts();
    } catch (error) { notify(error.message, true); }
    finally { button.disabled = false; }
  });

  $('#products-table').addEventListener('change', async event => {
    const toggle = event.target.closest('[data-arrival-toggle], [data-featured-toggle]');
    if (!toggle) return;
    const field = toggle.hasAttribute('data-featured-toggle') ? 'featured' : 'newArrival';
    const product = state.products.find(item => item.id === (field === 'featured' ? toggle.dataset.featuredToggle : toggle.dataset.arrivalToggle));
    if (!product) return;
    toggle.disabled = true;
    const updated = { ...product, featured: field === 'featured' ? toggle.checked : Boolean(product.featured), isActive: Boolean(product.isActive), isSample: Boolean(product.isSample), newArrival: field === 'newArrival' ? toggle.checked : Boolean(product.newArrival) };
    delete updated.id; delete updated.stockQuantity; delete updated.lowStockThreshold; delete updated.inStock;
    try {
      await api(`/api/admin/products/${encodeURIComponent(product.id)}`, { method: 'PUT', body: updated });
      const label = field === 'featured' ? 'Featured products' : 'New Arrivals';
      notify(`${toggle.checked ? 'Added to' : 'Removed from'} ${label}.`);
      await loadProducts();
    }
    catch (error) { toggle.checked = Boolean(product[field]); notify(error.message, true); }
    finally { toggle.disabled = false; }
  });

  $('#product-search').addEventListener('input', renderProducts);
  $('#inventory-filter').addEventListener('change', renderInventory);
  $('#order-filter').addEventListener('change', () => loadOrders().catch(error => notify(error.message, true)));

  $('#settings-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const feeValue = form.elements.deliveryChargeBdt.value;
      await api('/api/admin/store-settings', { method: 'PUT', body: {
        storeName: form.elements.storeName.value,
        contactEmail: form.elements.contactEmail.value,
        contactPhone: form.elements.contactPhone.value,
        deliveryChargeBdt: feeValue === '' ? null : Number(feeValue)
      } });
      notify('Store settings saved. New checkout sessions will use this delivery fee.');
    } catch (error) { notify(error.message, true); }
    finally { button.disabled = false; }
  });

  restoreSession();
})();
