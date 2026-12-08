let products = [];
const { scales, priceRanges } = window.MINI_MOTORS_CATALOG;
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const money = n => 'BDT ' + Number(n).toLocaleString('en-BD');
const safe = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const filterKeys = ['scale', 'type', 'maker'];
const emptyFilters = () => ({ scale: [], type: [], maker: [], minPrice: '', maxPrice: '' });
const copyFilters = filters => ({ scale: [...filters.scale], type: [...filters.type], maker: [...filters.maker], minPrice: filters.minPrice, maxPrice: filters.maxPrice });
const state = { wishlist: read('mm-wishlist', []), bag: read('mm-bag', {}), recent: read('mm-recent', []), compare: [], filters: emptyFilters(), draftFilters: emptyFilters(), query: '', sort: 'featured', view: 'grid', routeFilter: { new: false }, quick: null, checkout: null, checkoutSource: 'bag', deliveryChargeBdt: null, orderSubmitting: false };
let checkoutRequestKey = sessionStorage.getItem('mm-checkout-request-key') || '';
const persist = () => { localStorage.setItem('mm-wishlist', JSON.stringify(state.wishlist)); localStorage.setItem('mm-bag', JSON.stringify(state.bag)); localStorage.setItem('mm-recent', JSON.stringify(state.recent)); };
const icon = name => `<svg class="icon"><use href="#icon-${name}"></use></svg>`;
const productById = id => products.find(p => p.id === id);
const selectedCount = () => filterKeys.reduce((count, key) => count + state.filters[key].length, 0) + (state.filters.minPrice !== '' || state.filters.maxPrice !== '' ? 1 : 0) + (state.routeFilter.new ? 1 : 0);

function syncShopHash() {
  const params = new URLSearchParams();
  for (const key of filterKeys) for (const value of state.filters[key]) params.append(key, value);
  if (state.filters.minPrice !== '') params.set('minPrice', state.filters.minPrice);
  if (state.filters.maxPrice !== '') params.set('maxPrice', state.filters.maxPrice);
  if (state.routeFilter.new) params.set('new', '1');
  if (state.query.trim()) params.set('q', state.query.trim());
  const hash = `#shop${params.size ? `?${params}` : ''}`;
  if (location.hash !== hash) location.hash = hash;
  else renderShop();
}

function card(p) {
  const wished = state.wishlist.includes(p.id), compared = state.compare.includes(p.id);
  const available = Boolean(p.inStock) && !p.isSample;
  return `<article class="product-card" data-card="${safe(p.id)}"><div class="product-card-image"><img data-open-product="${safe(p.id)}" src="/${safe(p.image)}" alt="${safe(p.name)}">${p.isSample?'<span class="product-photo-label">SAMPLE PHOTO</span>':''}<div class="product-actions-top"><button class="round-action ${wished?'active':''} product-wish" data-wish="${safe(p.id)}" aria-label="${wished?'Remove from':'Add to'} wishlist" aria-pressed="${wished}">${icon('heart')}</button></div></div><div class="product-card-info"><p class="product-label">${safe(p.vehicleMake)} / ${safe(p.scale)}</p><button class="product-title" data-open-product="${safe(p.id)}">${safe(p.name)}</button><div class="product-price-row"><strong class="product-price">${money(p.price)} <small>${p.isSample?'Sample price':'BDT'}</small></strong></div><div class="product-card-footer"><button class="button button-dark" data-add="${safe(p.id)}" ${available?'':'disabled'}>${available?'ADD TO CART':'OUT OF STOCK'}</button><label class="compare-button"><input type="checkbox" data-compare="${safe(p.id)}" ${compared?'checked':''}> Compare</label></div></div></article>`;
}

function productGrid(target, rows) { const node = $(target); if (node) node.innerHTML = rows.map(card).join(''); }

function renderHome() {
  $('#scale-grid').innerHTML = scales.map(s => `<a class="scale-card" href="#shop?scale=${encodeURIComponent(s.value)}"><strong>${safe(s.value)}</strong><small>${safe(s.title)} / ${safe(s.copy)}</small><span class="scale-go">${icon('arrow')}</span></a>`).join('');
  productGrid('#new-arrivals-grid', products.filter(p=>p.newArrival));
  productGrid('#featured-products-grid', products.filter(p=>Boolean(p.featured)));
}

function groupsMarkup() {
  const makers = [...new Set(products.map(p => p.vehicleMake).filter(Boolean))];
  const categories = [...new Set(products.map(p => p.type).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  const group = (key, title, values) => `<section class="filter-group"><h3>${title}</h3><div>${values.map(value => `<label class="filter-option"><input type="checkbox" data-filter="${key}" value="${safe(value)}" ${state.draftFilters[key].includes(value) ? 'checked' : ''}><span>${safe(value)}</span></label>`).join('')}</div></section>`;
  return group('scale', 'Scale', scales.map(scale => scale.value)) + group('type', 'Car category', categories) + group('maker', 'Car brand', makers) + `<section class="filter-group"><h3>Price (BDT)</h3><div class="price-filter-fields"><label>Minimum<input id="filter-price-min" type="number" min="0" inputmode="numeric" value="${safe(state.draftFilters.minPrice)}" placeholder="Any"></label><label>Maximum<input id="filter-price-max" type="number" min="0" inputmode="numeric" value="${safe(state.draftFilters.maxPrice)}" placeholder="Any"></label></div></section>`;
}
function renderFilterGroups() { $('#mobile-filter-groups').innerHTML = groupsMarkup(); }

function filteredProducts() {
  let rows = products.filter(p => {
    const q=state.query.trim().toLowerCase();
    if(q && ![p.name,p.vehicleMake,p.scale].join(' ').toLowerCase().includes(q)) return false;
    if(state.routeFilter.new && !p.newArrival) return false;
    if(state.filters.scale.length && !state.filters.scale.includes(p.scale)) return false;
    if(state.filters.type.length && !state.filters.type.includes(p.type)) return false;
    if(state.filters.maker.length && !state.filters.maker.includes(p.vehicleMake)) return false;
    if(state.filters.minPrice !== '' && p.price < Number(state.filters.minPrice)) return false;
    if(state.filters.maxPrice !== '' && p.price > Number(state.filters.maxPrice)) return false;
    return true;
  });
  if(state.sort==='featured') rows.sort((a,b)=>Number(b.featured)-Number(a.featured));
  if(state.sort==='price-low') rows.sort((a,b)=>a.price-b.price);
  if(state.sort==='price-high') rows.sort((a,b)=>b.price-a.price);
  if(state.sort==='name') rows.sort((a,b)=>a.name.localeCompare(b.name));
  return rows;
}
function renderShop() {
  const rows=filteredProducts();
  $('#shop-product-grid').innerHTML=rows.map(card).join('');
  $('#shop-product-grid').classList.toggle('list-layout',state.view==='list');
  $('#shop-empty').hidden=rows.length>0;
  $('#result-count').textContent=rows.length;
  $('#mobile-filter-count').textContent=selectedCount(); $('#mobile-filter-count').hidden=!selectedCount();
  $('#shop-search').value=state.query; $('#sort-select').value=state.sort; $('#clear-search').classList.toggle('visible',!!state.query);
  const chips=[];
  for(const k of filterKeys) for(const value of state.filters[k]) chips.push({k,value,label:value});
  if(state.filters.minPrice !== '' || state.filters.maxPrice !== '') chips.push({k:'price',value:'price',label:`Price: ${state.filters.minPrice || '0'}-${state.filters.maxPrice || 'any'} BDT`});
  if(state.routeFilter.new) chips.push({k:'new',value:'1',label:'New arrivals'});
  $('#active-chips').innerHTML=chips.map(x=>`<button class="active-filter-chip" data-remove-filter="${x.k}" data-value="${safe(x.value)}">${safe(x.label)} ${icon('close')}</button>`).join('');
  $('#active-filter-summary').textContent=selectedCount()?`${selectedCount()} filters selected`:'';
}

function updateCounts() {
  $('#wishlist-count').textContent=state.wishlist.length;
  $('#bag-count').textContent=Object.values(state.bag).reduce((a,b)=>a+b,0);
  $('#wishlist-drawer-count').textContent=`(${state.wishlist.length})`;
  $('#bag-drawer-count').textContent=`(${Object.values(state.bag).reduce((a,b)=>a+b,0)})`;
  $$('[data-wish]').forEach(b=>{const on=state.wishlist.includes(b.dataset.wish);b.classList.toggle('active',on);b.classList.toggle('is-active',on);b.setAttribute('aria-pressed',String(on));b.setAttribute('aria-label',`${on?'Remove from':'Add to'} wishlist`);if(b.classList.contains('detail-wish'))b.innerHTML=`${icon('heart')} ${on?'WISHLISTED':'ADD TO WISHLIST'}`;});
}
function wishToggle(id) { state.wishlist=state.wishlist.includes(id)?state.wishlist.filter(x=>x!==id):[...state.wishlist,id];persist();updateCounts();renderWishlist();if(state.quick && $('#quick-view-modal').classList.contains('open'))quickView(state.quick); }
function addBag(id,qty=1) { const product=productById(id);if(!product||!product.inStock||product.isSample||(state.bag[id]||0)+qty>20)return false;state.bag[id]=(state.bag[id]||0)+qty;persist();updateCounts();renderBag();return true; }
function notifyStoreUnavailable() { window.alert('This model is currently unavailable or the per-order quantity limit has been reached.'); }
function renderWishlist() {
  const rows=state.wishlist.map(productById).filter(Boolean);
  $('#wishlist-items').innerHTML=rows.map(p=>drawerRow(p,'wishlist')).join('');
  $('#wishlist-empty').hidden=rows.length>0;
}
function renderBag() {
  const entries=Object.entries(state.bag).map(([id,qty])=>({p:productById(id),qty})).filter(x=>x.p);
  $('#bag-items').innerHTML=entries.map(({p,qty})=>drawerRow(p,'bag',qty)).join('');
  $('#bag-empty').hidden=entries.length>0; $('#bag-summary').hidden=entries.length===0;
  $('#bag-subtotal').textContent=money(entries.reduce((s,x)=>s+x.p.price*x.qty,0));
}
function drawerRow(p,kind,qty=1) { return `<article class="drawer-product"><img src="/${safe(p.image)}" alt="${safe(p.name)}"><div><small>${safe(p.vehicleMake)} · ${safe(p.scale)}</small><b>${safe(p.name)}</b><strong>${money(p.price)} ${p.isSample?'<i>sample price</i>':''}</strong>${kind==='bag'?`<div class="quantity-control"><button data-qty="${safe(p.id)}" data-delta="-1">−</button><span>${qty}</span><button data-qty="${safe(p.id)}" data-delta="1" ${qty>=20?'disabled':''}>+</button></div>`:''}</div><button class="drawer-remove" data-remove="${kind}" data-id="${safe(p.id)}" aria-label="Remove ${safe(p.name)}">×</button></article>`; }

function showPage(name) {
  $$('.page').forEach(p=>p.hidden=true);
  const page=$(`#${name}-page`); if(page) page.hidden=false;
  $('#primary-nav').classList.remove('open'); $('#mobile-menu-toggle').setAttribute('aria-expanded','false');
  window.scrollTo({top:0,behavior:'auto'});
}
function parseRoute() {
  const raw=location.hash.slice(1)||'home'; const [path,query='']=raw.split('?'); const params=new URLSearchParams(query);
  if(path==='product') { const p=productById(params.get('id')); if(p){renderProduct(p);showPage('product');return;} }
  if(path==='checkout') {
    const productId = params.get('id');
    state.checkoutSource = productId ? 'buy-now' : 'bag';
    state.checkout = productId ? (productById(productId) ? [{ p: productById(productId), qty: 1 }] : []) : Object.entries(state.bag).map(([id,qty])=>({p:productById(id),qty})).filter(x=>x.p);
    renderCheckout();showPage('checkout');return;
  }
  if(path==='order-confirmation') { showPage('order-confirmation');loadOrderConfirmation(params.get('order'));return; }
  if(path==='shop') {
    let minPrice=params.get('minPrice') || '', maxPrice=params.get('maxPrice') || '';
    if(params.has('price') && minPrice === '' && maxPrice === '') {
      const range=priceRanges[Number(params.get('price'))];
      if(range) { minPrice=String(range.min); maxPrice=Number.isFinite(range.max)?String(range.max):''; }
    }
    state.routeFilter={new:params.has('new')};
    state.filters={scale:[...new Set(params.getAll('scale'))],type:[...new Set(params.getAll('type'))],maker:[...new Set(params.getAll('maker'))],minPrice,maxPrice};
    state.draftFilters=copyFilters(state.filters); state.query=params.get('q')||'';
    renderFilterGroups(); renderShop(); if($('#shop-page').hidden)showPage('shop'); return;
  }
  state.routeFilter={new:false}; state.filters=emptyFilters(); state.draftFilters=emptyFilters(); state.query=''; showPage('home');
}
function navigate(hash) { if(location.hash===hash) parseRoute(); else location.hash=hash; }
function renderProduct(p) {
  state.recent=[p.id,...state.recent.filter(id=>id!==p.id)].slice(0,5);persist();
  $('#product-crumb').textContent=p.name;
  $('#product-gallery-main').innerHTML=`<img src="${p.image}" alt="Sample photo for ${safe(p.name)}"><span class="sample-photo-tag">SAMPLE PHOTO</span>`;
  $('#product-thumbnails').innerHTML=`<button class="product-thumbnail active"><img src="${p.image}" alt="Sample image"></button>`;
  const available=Boolean(p.inStock)&&!p.isSample;
  $('#product-detail-info').innerHTML=`<p class="eyebrow">${safe(p.vehicleMake)} · ${safe(p.type)}</p><h1>${safe(p.name)}</h1><p class="product-detail-scale">Scale <strong>${safe(p.scale)}</strong></p><p class="detail-price">${money(p.price)} <small>${p.isSample?'Sample price':'BDT'}</small></p>${p.description?`<p class="product-description">${safe(p.description)}</p>`:''}${p.isSample?'<p class="sample-detail-note">This is a sample catalogue listing. Replace it with verified product information before sale.</p>':''}<p class="availability-note ${available?'in-stock':'out-of-stock'}">${available?'In stock':'Out of stock'}</p><div class="detail-actions"><button class="button button-red" data-detail-add="${safe(p.id)}" ${available?'':'disabled'}>${available?'ADD TO CART':'OUT OF STOCK'}</button><button class="button button-dark" data-buy-now="${safe(p.id)}" ${available?'':'disabled'}>BUY NOW</button><button class="detail-wish ${state.wishlist.includes(p.id)?'is-active':''}" data-wish="${safe(p.id)}" aria-pressed="${state.wishlist.includes(p.id)}">${icon('heart')} ${state.wishlist.includes(p.id) ? 'WISHLISTED' : 'ADD TO WISHLIST'}</button></div><p class="delivery-note">Delivery details are shown at checkout.</p>`;
  $('#spec-table').innerHTML=[['Vehicle maker',p.vehicleMake],['Car model',p.modelName||p.name],['Scale',p.scale],['Car type',p.type],['Model maker',p.modelMaker||'Not specified'],['Description',p.description||'Not provided']].map(([k,v])=>`<div><span>${safe(k)}</span><b>${safe(v)}</b></div>`).join('');
  productGrid('#related-grid',products.filter(x=>x.id!==p.id&&x.type===p.type).slice(0,4));
  const recent=state.recent.filter(id=>id!==p.id).map(productById).filter(Boolean).slice(0,4);
  $('#recent-section').hidden=!recent.length; productGrid('#recent-grid',recent);
}
function renderCheckout() {
  const items=Array.isArray(state.checkout)?state.checkout:[];
  const subtotal=items.reduce((sum,x)=>{const p=x.p||x;return sum+p.price*(x.qty||1);},0);
  $('#checkout-items').innerHTML=items.map(x=>{const p=x.p||x;const qty=x.qty||1;return `<div class="checkout-summary-line"><img src="${p.image}" alt="${safe(p.name)}"><div><b>${safe(p.name)} x ${qty}</b><small>${money(p.price)} each</small></div><strong>${money(p.price*qty)}</strong></div>`;}).join('')||'<p>Your bag is empty.</p>';
  $('#checkout-subtotal').textContent=money(subtotal);
  const delivery=state.deliveryChargeBdt;
  $('#checkout-delivery').textContent=delivery == null ? 'To be confirmed' : money(delivery);
  $('#checkout-grand-total').textContent=delivery == null ? 'To be confirmed' : money(subtotal+delivery);
  const hasSampleProducts=Boolean(window.MINI_MOTORS_CATALOG.sampleCatalog);
  const containsUnavailable=items.some(item=>{const product=item.p||item;return !product.inStock||product.isSample;});
  const button=$('#checkout-form button[type="submit"]');
  button.disabled=!items.length||delivery==null||hasSampleProducts||containsUnavailable||state.orderSubmitting;
  $('#checkout-note').textContent=hasSampleProducts
    ? 'The current catalogue contains sample listings. Real product and stock data must be loaded before orders can be accepted.'
    : containsUnavailable
      ? 'One or more items in this bag are no longer available. Remove them before placing your order.'
    : delivery==null
      ? 'The store has not configured its delivery charge yet. Orders are temporarily unavailable.'
      : 'Pay in cash when your order is delivered.';
  $('#checkout-message').textContent='';
}

async function loadOrderConfirmation(orderNumber) {
  $('#confirmation-order-number').textContent=orderNumber||'Order reference unavailable';
  $('#confirmation-state').textContent='Checking your order reference…';
  $('#confirmation-total').textContent='';
  if(!orderNumber){$('#confirmation-state').textContent='This order reference is incomplete.';return;}
  try {
    const response=await fetch(`/api/orders/${encodeURIComponent(orderNumber)}/confirmation`,{headers:{Accept:'application/json'}});
    const payload=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(payload.error||'We could not find that order.');
    $('#confirmation-state').textContent=`Your ${payload.order.paymentMethod} order has been saved. Status: ${payload.order.status}.`;
    $('#confirmation-total').textContent=`Order total: ${money(payload.order.totalBdt)} (Subtotal ${money(payload.order.subtotalBdt)} + delivery ${money(payload.order.deliveryChargeBdt)}).`;
  } catch(error) {
    $('#confirmation-state').textContent=error.message;
  }
}

function openDrawer(id) { closeLayers();$('#drawer-backdrop').classList.add('open');const d=$(`#${id}`);d.classList.add('open');d.setAttribute('aria-hidden','false');document.body.classList.add('drawer-open','no-scroll'); }
function closeLayers() { $$('.side-drawer').forEach(d=>{d.classList.remove('open');d.setAttribute('aria-hidden','true');});$('#drawer-backdrop').classList.remove('open');$('#quick-view-overlay').classList.remove('open');$('#quick-view-modal').classList.remove('open');$('#quick-view-modal').setAttribute('aria-hidden','true');$('#compare-modal').classList.remove('open');document.body.classList.remove('drawer-open','no-scroll'); }
function quickView(p) { closeLayers();state.quick=p;$('#quick-view-modal').innerHTML=`<button class="icon-close" data-close-quick aria-label="Close quick view">${icon('close')}</button><div class="quick-view-image"><img src="${p.image}" alt="Sample photo for ${safe(p.name)}"><span class="sample-photo-tag">SAMPLE PHOTO</span></div><div class="quick-view-copy"><p class="eyebrow">${safe(p.vehicleMake)} · ${safe(p.scale)}</p><h2 id="quick-view-name">${safe(p.name)}</h2><p class="detail-price">${money(p.price)} <small>Sample price</small></p><p>Sample listing details. See the model page for the catalogue fields.</p><div class="detail-actions"><button class="button button-red" data-detail-add="${p.id}">ADD TO CART</button><a class="button button-dark" href="#product?id=${p.id}">VIEW DETAILS</a><button class="detail-wish ${state.wishlist.includes(p.id)?'is-active':''}" data-wish="${p.id}" aria-pressed="${state.wishlist.includes(p.id)}">${icon('heart')} ${state.wishlist.includes(p.id) ? 'WISHLISTED' : 'ADD TO WISHLIST'}</button></div></div>`;$('#quick-view-overlay').classList.add('open');$('#quick-view-modal').classList.add('open');$('#quick-view-modal').setAttribute('aria-hidden','false');document.body.classList.add('no-scroll'); }
function renderCompare() { const rows=state.compare.map(productById).filter(Boolean);$('#compare-count').textContent=rows.length;$('#compare-bar').hidden=!rows.length;$('#compare-table-wrap').innerHTML=`<table class="compare-table"><thead><tr><th>DETAIL</th>${rows.map(p=>`<th><img src="${p.image}" alt=""><b>${safe(p.name)}</b></th>`).join('')}</tr></thead><tbody>${[['Vehicle maker',p=>p.vehicleMake],['Scale',p=>p.scale],['Car type',p=>p.type],['Sample price',p=>money(p.price)],['Model maker',()=> 'Not specified'],['Features',()=> 'Not specified']].map(([label,fn])=>`<tr><th>${label}</th>${rows.map(p=>`<td>${safe(fn(p))}</td>`).join('')}</tr>`).join('')}</tbody></table>`; }
function updateSuggestions() { const q=$('#global-search').value.trim().toLowerCase(), box=$('#search-suggestions');if(!q){box.hidden=true;return;}const hits=products.filter(p=>[p.name,p.vehicleMake,p.scale,p.type].join(' ').toLowerCase().includes(q)).slice(0,5);box.innerHTML=hits.length?hits.map(p=>`<button data-suggest="${p.id}"><img src="${p.image}" alt=""><span><b>${safe(p.name)}</b><small>${safe(p.vehicleMake)} · ${safe(p.scale)}</small></span><strong>${money(p.price)}</strong></button>`).join(''):'<p>No sample models match.</p>';box.hidden=false; }

document.addEventListener('click',e=>{
  const go=e.target.closest('[data-go]'); if(go){e.preventDefault();navigate(go.dataset.go==='shop'?'shop':'home');return;}
  const anchor=e.target.closest('[data-home-anchor]');if(anchor){e.preventDefault();navigate('home');setTimeout(()=>document.getElementById(anchor.dataset.homeAnchor)?.scrollIntoView({behavior:'smooth'}),40);return;}
  const filtered=e.target.closest('[data-filter-link]');if(filtered){e.preventDefault();navigate('shop?new=1');return;}
  const openProduct=e.target.closest('[data-open-product]');if(openProduct){navigate(`product?id=${openProduct.dataset.openProduct}`);return;}
  const add=e.target.closest('[data-add], [data-detail-add]');if(add){if(!addBag(add.dataset.add||add.dataset.detailAdd)){notifyStoreUnavailable();return;}add.textContent='ADDED';setTimeout(()=>{if(add.isConnected)add.textContent='ADD TO CART';},900);return;}
  const wish=e.target.closest('[data-wish]');if(wish){e.preventDefault();e.stopPropagation();wishToggle(wish.dataset.wish);return;}
  const qv=e.target.closest('[data-quick]');if(qv){quickView(productById(qv.dataset.quick));return;}
  const suggest=e.target.closest('[data-suggest]');if(suggest){$('#search-suggestions').hidden=true;navigate(`product?id=${suggest.dataset.suggest}`);return;}
  const maker=e.target.closest('[data-maker]');if(maker){navigate(`shop?maker=${encodeURIComponent(maker.dataset.maker)}`);return;}
  const buy=e.target.closest('[data-buy-now]');if(buy){const product=productById(buy.dataset.buyNow);if(!product?.inStock||product.isSample)return;state.checkoutSource='buy-now';state.checkout=[{p:product,qty:1}];navigate(`checkout?id=${buy.dataset.buyNow}`);return;}
  const qty=e.target.closest('[data-qty]');if(qty){const id=qty.dataset.qty;const next=(state.bag[id]||0)+Number(qty.dataset.delta);if(next>20)return;if(next<=0)delete state.bag[id];else state.bag[id]=next;persist();updateCounts();renderBag();return;}
  const remove=e.target.closest('[data-remove]');if(remove){if(remove.dataset.remove==='wishlist')state.wishlist=state.wishlist.filter(id=>id!==remove.dataset.id);else delete state.bag[remove.dataset.id];persist();updateCounts();renderWishlist();renderBag();return;}
  const compare=e.target.closest('[data-compare]');if(compare){if(compare.checked){if(state.compare.length>=3){compare.checked=false;return;}state.compare.push(compare.dataset.compare);}else state.compare=state.compare.filter(id=>id!==compare.dataset.compare);renderCompare();return;}
  const removeChip=e.target.closest('[data-remove-filter]');if(removeChip){const key=removeChip.dataset.removeFilter,value=removeChip.dataset.value;if(key==='new')state.routeFilter.new=false;else if(key==='price'){state.filters.minPrice='';state.filters.maxPrice='';}else state.filters[key]=state.filters[key].filter(v=>v!==value);state.draftFilters=copyFilters(state.filters);renderFilterGroups();syncShopHash();return;}
  const view=e.target.closest('[data-view]');if(view){state.view=view.dataset.view;$$('[data-view]').forEach(b=>b.classList.toggle('active',b===view));renderShop();return;}
  if(e.target.closest('#open-wishlist')){renderWishlist();openDrawer('wishlist-drawer');return;}
  if(e.target.closest('#open-bag')){renderBag();openDrawer('bag-drawer');return;}
  if(e.target.closest('#bag-checkout')){state.checkoutSource='bag';state.checkout=Object.entries(state.bag).map(([id,qty])=>({p:productById(id),qty})).filter(x=>x.p);closeLayers();navigate('checkout');return;}
  if(e.target.closest('#mobile-filter-open')){state.draftFilters=copyFilters(state.filters);renderFilterGroups();openDrawer('mobile-filter-drawer');return;}
  if(e.target.closest('[data-close-drawer]')||e.target.id==='drawer-backdrop'){closeLayers();return;}
  if(e.target.closest('[data-close-quick]')||e.target.id==='quick-view-overlay'){closeLayers();return;}
  if(e.target.closest('#open-compare')){$('#compare-modal').classList.add('open');document.body.classList.add('no-scroll');return;}
  if(e.target.closest('#close-compare')){$('#compare-modal').classList.remove('open');document.body.classList.remove('no-scroll');return;}
  if(e.target.closest('#clear-compare')){state.compare=[];$$('[data-compare]').forEach(c=>c.checked=false);renderCompare();return;}
  if(e.target.closest('#mobile-filter-clear')){state.filters=emptyFilters();state.draftFilters=emptyFilters();state.routeFilter.new=false;renderFilterGroups();syncShopHash();return;}
  if(e.target.closest('#empty-clear')){state.filters=emptyFilters();state.draftFilters=emptyFilters();state.routeFilter.new=false;state.query='';$('#shop-search').value='';renderFilterGroups();syncShopHash();return;}
  if(e.target.closest('#mobile-filter-apply')){state.draftFilters.minPrice=$('#filter-price-min').value.trim();state.draftFilters.maxPrice=$('#filter-price-max').value.trim();state.filters=copyFilters(state.draftFilters);syncShopHash();closeLayers();return;}
  if(e.target.closest('#clear-search')){state.query='';$('#shop-search').value='';syncShopHash();return;}
  const menu=e.target.closest('#mobile-menu-toggle');if(menu){const nav=$('#primary-nav');nav.classList.toggle('open');menu.setAttribute('aria-expanded',nav.classList.contains('open'));return;}
});

document.addEventListener('change',e=>{
  if(e.target.matches('[data-filter]')){const {filter:key,value}=e.target.dataset;if(e.target.checked){if(!state.draftFilters[key].includes(value))state.draftFilters[key].push(value);}else state.draftFilters[key]=state.draftFilters[key].filter(v=>v!==value);}
  if(e.target.id==='sort-select'){state.sort=e.target.value;renderShop();}
  if(e.target.matches('[data-compare]')){};
});
$('#shop-search').addEventListener('input',e=>{state.query=e.target.value;renderShop();});
$('#global-search').addEventListener('input',updateSuggestions);
$('#global-search').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();const q=e.currentTarget.value.trim();$('#search-suggestions').hidden=true;navigate(`shop?q=${encodeURIComponent(q)}`);state.query=q;renderShop();}if(e.key==='Escape')$('#search-suggestions').hidden=true;});
$('#shop-search').addEventListener('keydown',e=>{if(e.key==='Enter'){state.query=e.currentTarget.value;renderShop();}});
$('#checkout-form').addEventListener('submit',async e=>{
  e.preventDefault();
  if(state.orderSubmitting||!e.currentTarget.reportValidity())return;
  const items=(Array.isArray(state.checkout)?state.checkout:[]).map(x=>({productId:(x.p||x).id,quantity:x.qty||1}));
  if(!items.length){$('#checkout-message').textContent='Your shopping bag is empty.';return;}
  const form=e.currentTarget;
  const values=new FormData(form);
  if(!checkoutRequestKey){checkoutRequestKey=crypto.randomUUID();sessionStorage.setItem('mm-checkout-request-key',checkoutRequestKey);}
  const button=form.querySelector('button[type="submit"]');
  const idleButtonMarkup=button.innerHTML;
  state.orderSubmitting=true;renderCheckout();button.textContent='SAVING ORDER…';
  try {
    const response=await fetch('/api/orders',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json','Idempotency-Key':checkoutRequestKey},body:JSON.stringify({
      customer:{name:values.get('name'),phone:values.get('phone'),email:values.get('email')||undefined},
      delivery:{address:values.get('address'),city:values.get('city')},
      notes:values.get('notes')||undefined,
      paymentMethod:'cash_on_delivery',
      items
    }),signal:AbortSignal.timeout(30_000)});
    const payload=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(payload.error||'We could not place your order. Please try again.');
    const orderNumber=payload.order?.orderNumber;
    if(!orderNumber)throw new Error('The order was saved, but the confirmation number was missing. Contact the store before submitting again.');
    sessionStorage.removeItem('mm-checkout-request-key');checkoutRequestKey='';
    if(state.checkoutSource==='bag'){state.bag={};persist();updateCounts();renderBag();}
    state.orderSubmitting=false;
    navigate(`order-confirmation?order=${encodeURIComponent(orderNumber)}`);
  } catch(error) {
    state.orderSubmitting=false;
    renderCheckout();
    button.innerHTML=idleButtonMarkup;
    $('#checkout-message').textContent=error?.name==='TimeoutError'
      ? 'The request timed out and the order may have been saved. Contact the store before submitting again.'
      : error?.name==='AbortError'
        ? 'The order request was interrupted. Check with the store before trying again.'
        : error?.name==='TypeError'
          ? 'Could not reach the store. Check whether your order was received before submitting again.'
          : error.message || 'We could not confirm the order. Check with the store before trying again.';
  }
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){closeLayers();$('#search-suggestions').hidden=true;}});
window.addEventListener('scroll',()=>{
  const nav=$('#primary-nav'),toggle=$('#mobile-menu-toggle');
  if(nav.classList.contains('open')){nav.classList.remove('open');toggle.setAttribute('aria-expanded','false');}
},{passive:true});
window.addEventListener('hashchange',parseRoute);

async function loadCatalog() {
  const errorBanner = $('#catalog-api-error');
  try {
    const response = await fetch('/api/products', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Catalog request failed (${response.status})`);
    const payload = await response.json();
    if (!Array.isArray(payload.products)) throw new Error('Invalid catalog response');
    products = payload.products;
    try {
      const configResponse=await fetch('/api/checkout-config',{headers:{Accept:'application/json'}});
      const configPayload=configResponse.ok?await configResponse.json():{};
      state.deliveryChargeBdt=Number.isSafeInteger(configPayload.deliveryChargeBdt)&&configPayload.deliveryChargeBdt>=0?configPayload.deliveryChargeBdt:null;
      updatePublicStoreSettings(configPayload);
    } catch { state.deliveryChargeBdt=null; }
    window.MINI_MOTORS_CATALOG.products = products;
    window.MINI_MOTORS_CATALOG.sampleCatalog = Boolean(payload.sampleCatalog);
    $('#footer-catalog-status').textContent=payload.sampleCatalog?'DEMO CATALOGUE · SAMPLE DATA':'DIECAST MODEL CATALOGUE';
    errorBanner.hidden = true;
    renderHome();renderFilterGroups();renderWishlist();renderBag();updateCounts();renderCompare();parseRoute();
  } catch (error) {
    console.error('Could not load the product catalog:', error);
    errorBanner.hidden = false;
  }
}

$('#retry-catalog').addEventListener('click', loadCatalog);
loadCatalog();

function updatePublicStoreSettings(settings) {
  const storeName=typeof settings.storeName==='string'&&settings.storeName.trim()?settings.storeName.trim():'MINI MOTORS';
  $('#public-store-name').textContent=storeName;
  $('#footer-store-name').textContent=storeName;
  document.title=`${storeName} | Diecast Cars`;
  const email=typeof settings.contactEmail==='string'&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settings.contactEmail)?settings.contactEmail:'';
  const phone=typeof settings.contactPhone==='string'?settings.contactPhone.trim():'';
  const emailLink=$('#footer-store-email');
  emailLink.hidden=!email;
  if(email){emailLink.href=`mailto:${email}`;emailLink.textContent=email;}
  const phoneLink=$('#footer-store-phone');
  phoneLink.hidden=!phone;
  if(phone){phoneLink.href=`tel:${phone.replace(/[^+\d]/g,'')}`;phoneLink.textContent=phone;}
  const contactLink=$('#header-store-contact');
  if(email){contactLink.href=`mailto:${email}`;contactLink.removeAttribute('data-home-anchor');}
  else if(phone){contactLink.href=`tel:${phone.replace(/[^+\d]/g,'')}`;contactLink.removeAttribute('data-home-anchor');}
  else {contactLink.href='#footer-contact';contactLink.dataset.homeAnchor='footer-contact';}
  for(const [id,subject] of [['delivery-info-link','Delivery information'],['returns-info-link','Returns and FAQs']]){
    const link=$(`#${id}`);
    if(email){link.href=`mailto:${email}?subject=${encodeURIComponent(subject)}`;link.removeAttribute('data-home-anchor');}
    else {link.href='#footer-contact';link.dataset.homeAnchor='footer-contact';}
  }
}
