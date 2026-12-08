const demoProducts = [
  {id:'mm-01',name:'Apex GT Coupe',brand:'DEMO MODEL',scale:'1:64',category:'Sports Cars',price:1250,image:'https://images.unsplash.com/photo-1503376780353-7e6692767b70?auto=format&fit=crop&w=900&q=82',tag:'FEATURED'},
  {id:'mm-02',name:'Veloce R Supercar',brand:'DEMO MODEL',scale:'1:43',category:'Supercars',price:1850,image:'https://images.unsplash.com/photo-1544829099-b9a0c07fad1a?auto=format&fit=crop&w=900&q=82',tag:'NEW ARRIVAL'},
  {id:'mm-03',name:'Trailform Utility',brand:'DEMO MODEL',scale:'1:64',category:'SUVs',price:990,image:'https://images.unsplash.com/photo-1519641471654-76ce0107ad1b?auto=format&fit=crop&w=900&q=82',tag:'COLLECTOR PICK'},
  {id:'mm-04',name:'Heritage Roadster',brand:'DEMO MODEL',scale:'1:36',category:'Classic Cars',price:1490,image:'https://images.unsplash.com/photo-1503736334956-4c8f8e92946d?auto=format&fit=crop&w=900&q=82',tag:'CLASSIC'},
  {id:'mm-05',name:'Circuit One Racer',brand:'DEMO MODEL',scale:'1:64',category:'Racing Cars',price:1150,image:'https://images.unsplash.com/photo-1532906619279-a4b7267faa66?auto=format&fit=crop&w=900&q=82',tag:'TRACK INSPIRED'},
  {id:'mm-06',name:'Velocity Sport',brand:'DEMO MODEL',scale:'1:43',category:'Sports Cars',price:1690,image:'https://images.unsplash.com/photo-1492144534655-ae79c964c9d7?auto=format&fit=crop&w=900&q=82',tag:'NEW ARRIVAL'}
];
const taka = value => String.fromCodePoint(2547) + value.toLocaleString();
let appliedFilters = {categories:[],scales:[]};
let draftFilters = {categories:[],scales:[]};
let bag = JSON.parse(localStorage.getItem('miniMotorsBag') || '[]');
let wishlist = [...new Set(JSON.parse(localStorage.getItem('miniMotorsWishlist') || '[]'))].filter(id=>demoProducts.some(item=>item.id===id));
const grid = document.querySelector('#product-grid');
let currentDetailProductId=null;

function matchingProducts(filters=appliedFilters){
  const query=document.querySelector('#product-search').value.trim().toLowerCase();
  let items=demoProducts.filter(item=>
    (!filters.categories.length||filters.categories.includes(item.category))&&
    (!filters.scales.length||filters.scales.includes(item.scale))&&
    (!query||[item.name,item.category,item.scale,item.brand].join(' ').toLowerCase().includes(query))
  );
  const sort=document.querySelector('#sort-products').value;
  if(sort==='price-low')items.sort((a,b)=>a.price-b.price);
  if(sort==='price-high')items.sort((a,b)=>b.price-a.price);
  if(sort==='name')items.sort((a,b)=>a.name.localeCompare(b.name));
  return items;
}
function productCardMarkup(item){
  return `<article class="product-card">
    <div class="product-photo"><button class="product-image-button" data-product-id="${item.id}" aria-label="View details for ${item.name}"><img src="${item.image}" alt="Sample visual for ${item.name}" loading="lazy"></button><span class="sample-label">${item.tag} · SAMPLE</span><button class="wish-button ${wishlist.includes(item.id)?'active':''}" data-wish="${item.id}" aria-label="${wishlist.includes(item.id)?'Remove':'Add'} ${item.name} ${wishlist.includes(item.id)?'from':'to'} wishlist" aria-pressed="${wishlist.includes(item.id)}">${wishlist.includes(item.id)?'♥':'♡'}</button></div>
    <div class="product-info"><div class="product-meta">${item.brand} &nbsp;·&nbsp; ${item.scale}</div><h3 class="product-title"><button class="product-title-button" data-product-id="${item.id}">${item.name}</button></h3><p class="product-sub">${item.category} · Placeholder listing</p><div class="product-bottom"><span class="price">${taka(item.price)} <small>sample</small></span><button class="add-button" data-add="${item.id}">ADD TO BAG +</button></div></div>
  </article>`;
}
function renderProducts(){
  const items=matchingProducts();
  grid.innerHTML = items.map(productCardMarkup).join('');
  document.querySelector('#shown-count').textContent = String(items.length).padStart(2,'0');
  document.querySelector('#shown-count-top').textContent = String(items.length).padStart(2,'0');
  document.querySelector('#empty-results').hidden=items.length>0;
  renderActiveChips();
  updateFilterCount();
}
function renderRelatedProducts(item){
  const sameType=demoProducts.filter(product=>product.id!==item.id&&product.category===item.category);
  const others=demoProducts.filter(product=>product.id!==item.id&&product.category!==item.category);
  const related=[...sameType,...others].slice(0,4);
  document.querySelector('#related-products-grid').innerHTML=related.map(productCardMarkup).join('');
}
function selectedFilterCount(filters){return filters.categories.length+filters.scales.length}
function renderFilterOptions(){
  const categories=[...new Set(demoProducts.map(item=>item.category))];
  const scales=[...new Set(demoProducts.map(item=>item.scale))].sort((a,b)=>Number(b.split(':')[1])-Number(a.split(':')[1]));
  const createOptions=(items,group,selected)=>items.map(value=>`<label class="filter-option"><input type="checkbox" data-filter-group="${group}" value="${value}" ${selected.includes(value)?'checked':''}><span>${value}</span></label>`).join('');
  document.querySelector('#category-filter-options').innerHTML=createOptions(categories,'categories',draftFilters.categories);
  document.querySelector('#scale-filter-options').innerHTML=createOptions(scales,'scales',draftFilters.scales);
  updateApplyCount();
}
function updateApplyCount(){document.querySelector('#apply-count').textContent=matchingProducts(draftFilters).length}
function updateFilterCount(){
  const count=selectedFilterCount(appliedFilters),badge=document.querySelector('#filter-count');
  badge.textContent=count;badge.hidden=count===0;
}
function renderActiveChips(){
  const chips=[
    ...appliedFilters.categories.map(value=>({group:'categories',value})),
    ...appliedFilters.scales.map(value=>({group:'scales',value}))
  ];
  document.querySelector('#active-filter-chips').innerHTML=chips.map(chip=>`<button class="active-filter-chip" data-chip-group="${chip.group}" data-chip-value="${chip.value}">${chip.value}<span aria-hidden="true">×</span></button>`).join('');
}
function openFilters(){
  draftFilters={categories:[...appliedFilters.categories],scales:[...appliedFilters.scales]};
  renderFilterOptions();
  document.body.classList.add('filter-open');
  document.querySelector('#filter-drawer').setAttribute('aria-hidden','false');
  document.querySelector('#open-filters').setAttribute('aria-expanded','true');
  document.querySelector('#filter-drawer').focus();
}
function closeFilters(){
  document.body.classList.remove('filter-open');
  document.querySelector('#filter-drawer').setAttribute('aria-hidden','true');
  document.querySelector('#open-filters').setAttribute('aria-expanded','false');
}
function saveBag(){localStorage.setItem('miniMotorsBag',JSON.stringify(bag));renderBag()}
function saveWishlist(){localStorage.setItem('miniMotorsWishlist',JSON.stringify(wishlist));renderWishlist();syncWishlistButtons()}
function toggleWishlist(id){
  if(wishlist.includes(id))wishlist=wishlist.filter(savedId=>savedId!==id);
  else if(demoProducts.some(item=>item.id===id))wishlist.push(id);
  saveWishlist();
}
function renderWishlist(){
  const count=wishlist.length;
  document.querySelector('#wishlist-count').textContent=count;
  document.querySelector('#wishlist-drawer-count').textContent=`(${count})`;
  document.querySelector('#wishlist-empty').style.display=count?'none':'block';
  document.querySelector('#wishlist-items').innerHTML=wishlist.map(id=>{
    const item=demoProducts.find(product=>product.id===id);if(!item)return '';
    return `<article class="wishlist-item"><img src="${item.image}" alt="Sample visual for ${item.name}"><div class="wishlist-item-info"><h3>${item.name}</h3><p>${item.brand} · ${item.scale}</p><strong>${taka(item.price)}</strong><button class="wishlist-add" data-wishlist-add="${item.id}">ADD TO BAG</button></div><button class="wishlist-remove" data-wishlist-remove="${item.id}" aria-label="Remove ${item.name} from wishlist">×</button></article>`;
  }).join('');
  const detailWishButton=document.querySelector('#detail-wishlist-button');
  if(currentDetailProductId&&detailWishButton){
    const saved=wishlist.includes(currentDetailProductId);
    detailWishButton.setAttribute('aria-pressed',String(saved));
    detailWishButton.textContent=saved?'♥ SAVED TO WISHLIST':'♡ SAVE TO WISHLIST';
  }
}
function syncWishlistButtons(){
  document.querySelectorAll('[data-wish]').forEach(button=>{
    const saved=wishlist.includes(button.dataset.wish);
    const item=demoProducts.find(product=>product.id===button.dataset.wish);
    button.classList.toggle('active',saved);
    button.setAttribute('aria-pressed',String(saved));
    button.setAttribute('aria-label',`${saved?'Remove':'Add'} ${item?.name||'model'} ${saved?'from':'to'} wishlist`);
    button.textContent=saved?'♥':'♡';
  });
}
function addToBag(id,button){
  const line=bag.find(row=>row.id===id);
  if(line)line.qty++;else bag.push({id,qty:1});
  saveBag();
  if(button){const original=button.textContent;button.textContent='ADDED ✓';setTimeout(()=>button.textContent=original,1000)}
}
function renderBag(){
  const count = bag.reduce((sum,line)=>sum+line.qty,0);
  document.querySelector('#cart-count').textContent=count;
  document.querySelector('#drawer-count').textContent=`(${count})`;
  const lines = document.querySelector('#cart-items');
  const empty = document.querySelector('#cart-empty');
  const summary = document.querySelector('#cart-summary');
  empty.style.display=count?'none':'block'; summary.classList.toggle('hidden',!count);
  lines.innerHTML=bag.map(line=>{const item=demoProducts.find(p=>p.id===line.id);if(!item)return '';return `<article class="cart-item"><img src="${item.image}" alt=""><div><h3>${item.name}</h3><p>${item.scale} · Sample listing</p><div class="quantity-control"><button data-qty="${item.id}" data-change="-1" aria-label="Decrease quantity">−</button><span>${line.qty}</span><button data-qty="${item.id}" data-change="1" aria-label="Increase quantity">+</button></div></div><div><strong>${taka(item.price*line.qty)}</strong><br><button class="remove-item" data-remove="${item.id}">Remove</button></div></article>`}).join('');
  const subtotal=bag.reduce((sum,line)=>sum+(demoProducts.find(p=>p.id===line.id)?.price||0)*line.qty,0);
  document.querySelector('#cart-subtotal').textContent=taka(subtotal);
}
function openCart(){document.body.classList.add('cart-open');document.querySelector('#cart-drawer').setAttribute('aria-hidden','false')}
function closeCart(){document.body.classList.remove('cart-open');document.querySelector('#cart-drawer').setAttribute('aria-hidden','true')}
function openWishlist(){closeCart();closeFilters();document.body.classList.add('wishlist-open');document.querySelector('#wishlist-drawer').setAttribute('aria-hidden','false');document.querySelector('#open-wishlist').setAttribute('aria-expanded','true');document.querySelector('#wishlist-drawer').focus()}
function closeWishlist(){document.body.classList.remove('wishlist-open');document.querySelector('#wishlist-drawer').setAttribute('aria-hidden','true');document.querySelector('#open-wishlist').setAttribute('aria-expanded','false')}
function renderProductPage(item){
  const page=document.querySelector('#product-page');
  page.hidden=false;
  document.querySelector('#storefront-page').hidden=true;
  document.querySelector('#checkout-page').hidden=true;
  currentDetailProductId=item.id;
  document.querySelector('#detail-image').src=item.image;
  document.querySelector('#detail-image').alt=`Sample visual for ${item.name}`;
  document.querySelector('#detail-category').textContent=`SAMPLE PRODUCT · ${item.tag}`;
  document.querySelector('#detail-name').textContent=item.name;
  document.querySelector('#detail-brand').textContent=item.brand;
  document.querySelector('#detail-price').textContent=`${taka(item.price)} · Sample price`;
  document.querySelector('#detail-scale').textContent=item.scale;
  document.querySelector('#detail-type').textContent=item.category;
  document.querySelector('#detail-manufacturer').textContent=item.brand;
  document.querySelector('#detail-breadcrumb-category').textContent=item.category;
  document.querySelector('#detail-breadcrumb-name').textContent=item.name;
  renderRelatedProducts(item);
  renderWishlist();
}
function renderRoute(){
  const match=location.hash.match(/^#product\/([^/]+)$/);
  const item=match&&demoProducts.find(product=>product.id===decodeURIComponent(match[1]));
  if(item){renderProductPage(item);window.scrollTo(0,0);return}
  const checkoutMatch=location.hash.match(/^#checkout(?:\/([^/]+))?$/);
  if(checkoutMatch){renderCheckoutPage(checkoutMatch[1]?decodeURIComponent(checkoutMatch[1]):null);window.scrollTo(0,0);return}
  document.querySelector('#product-page').hidden=true;
  document.querySelector('#checkout-page').hidden=true;
  document.querySelector('#storefront-page').hidden=false;
  const anchor=location.hash.slice(1);
  if(anchor)requestAnimationFrame(()=>document.getElementById(decodeURIComponent(anchor))?.scrollIntoView({behavior:'smooth'}));
}
function openProductDetails(id){
  if(!demoProducts.some(item=>item.id===id))return;
  history.pushState({productId:id},'',`#product/${encodeURIComponent(id)}`);
  renderRoute();
}
function renderCheckoutPage(productId){
  document.querySelector('#storefront-page').hidden=true;
  document.querySelector('#product-page').hidden=true;
  document.querySelector('#checkout-page').hidden=false;
  const lines=productId
    ? (demoProducts.some(item=>item.id===productId)?[{id:productId,qty:1}]:[])
    : bag;
  const validLines=lines.map(line=>({item:demoProducts.find(item=>item.id===line.id),qty:line.qty})).filter(line=>line.item);
  document.querySelector('#checkout-order-items').innerHTML=validLines.map(({item,qty})=>`<div class="checkout-order-item"><img src="${item.image}" alt=""><div><b>${item.name}</b><small>${qty} × ${taka(item.price)} · Sample</small></div><strong>${taka(item.price*qty)}</strong></div>`).join('')||'<p class="checkout-no-items">Your bag is empty.</p>';
  const subtotal=validLines.reduce((sum,line)=>sum+line.item.price*line.qty,0);
  document.querySelector('#checkout-subtotal').textContent=taka(subtotal);
  document.querySelector('#checkout-form-message').textContent='';
}
function startBuyNow(id){
  history.pushState({checkoutProductId:id},'',`#checkout/${encodeURIComponent(id)}`);
  renderRoute();
}
function startBagCheckout(){
  closeCart();closeFilters();closeWishlist();
  history.pushState({checkoutBag:true},'','#checkout');
  renderRoute();
}
function handleProductGridClick(event){
  const add=event.target.closest('[data-add]');
  const wish=event.target.closest('[data-wish]');
  const detail=event.target.closest('[data-product-id]');
  if(add)addToBag(add.dataset.add,add);
  if(wish){event.preventDefault();event.stopPropagation();toggleWishlist(wish.dataset.wish)}
  if(detail&&!add&&!wish)openProductDetails(detail.dataset.productId);
}
grid.addEventListener('click',handleProductGridClick);
document.querySelector('#related-products-grid').addEventListener('click',handleProductGridClick);
document.querySelector('#detail-add-button').addEventListener('click',event=>{if(currentDetailProductId)addToBag(currentDetailProductId,event.currentTarget)});
document.querySelector('#detail-buy-button').addEventListener('click',()=>{if(currentDetailProductId)startBuyNow(currentDetailProductId)});
document.querySelector('#detail-wishlist-button').addEventListener('click',()=>{if(currentDetailProductId)toggleWishlist(currentDetailProductId)});
document.querySelector('#checkout-form').addEventListener('submit',event=>{
  event.preventDefault();
  document.querySelector('#checkout-form-message').textContent='Your details are ready. Order submission will be available once the store backend is connected.';
});
document.querySelector('#wishlist-items').addEventListener('click',event=>{
  const remove=event.target.closest('[data-wishlist-remove]');
  const add=event.target.closest('[data-wishlist-add]');
  if(remove)toggleWishlist(remove.dataset.wishlistRemove);
  if(add)addToBag(add.dataset.wishlistAdd,add);
});
document.querySelector('#cart-items').addEventListener('click',event=>{
  const change=event.target.closest('[data-qty]');const remove=event.target.closest('[data-remove]');
  if(change){const line=bag.find(row=>row.id===change.dataset.qty);if(line)line.qty+=Number(change.dataset.change);bag=bag.filter(row=>row.qty>0);saveBag()}
  if(remove){bag=bag.filter(row=>row.id!==remove.dataset.remove);saveBag()}
});
document.querySelector('#open-filters').addEventListener('click',openFilters);
document.querySelector('#close-filters').addEventListener('click',closeFilters);
document.querySelector('#filter-overlay').addEventListener('click',closeFilters);
document.querySelector('#category-filter-options').addEventListener('change',event=>{
  const input=event.target.closest('input[type="checkbox"]');if(!input)return;
  draftFilters.categories=input.checked?[...draftFilters.categories,input.value]:draftFilters.categories.filter(value=>value!==input.value);
  updateApplyCount();
});
document.querySelector('#scale-filter-options').addEventListener('change',event=>{
  const input=event.target.closest('input[type="checkbox"]');if(!input)return;
  draftFilters.scales=input.checked?[...draftFilters.scales,input.value]:draftFilters.scales.filter(value=>value!==input.value);
  updateApplyCount();
});
document.querySelector('#apply-filters').addEventListener('click',()=>{
  appliedFilters={categories:[...draftFilters.categories],scales:[...draftFilters.scales]};
  renderProducts();closeFilters();
});
document.querySelector('#clear-filters').addEventListener('click',()=>{
  appliedFilters={categories:[],scales:[]};draftFilters={categories:[],scales:[]};
  renderFilterOptions();renderProducts();
});
document.querySelector('#active-filter-chips').addEventListener('click',event=>{
  const chip=event.target.closest('[data-chip-group]');if(!chip)return;
  const {chipGroup,chipValue}=chip.dataset;
  appliedFilters[chipGroup]=appliedFilters[chipGroup].filter(value=>value!==chipValue);
  draftFilters={categories:[...appliedFilters.categories],scales:[...appliedFilters.scales]};
  renderProducts();
});
document.querySelector('.clear-empty-filters').addEventListener('click',()=>{
  appliedFilters={categories:[],scales:[]};draftFilters={categories:[],scales:[]};
  document.querySelector('#product-search').value='';
  renderProducts();
});
document.querySelector('#sort-products').addEventListener('change',renderProducts);
document.querySelector('#product-search').addEventListener('input',renderProducts);
document.querySelector('.cart-trigger').addEventListener('click',openCart);document.querySelector('.close-cart').addEventListener('click',closeCart);document.querySelector('.close-empty').addEventListener('click',closeCart);document.querySelector('#cart-overlay').addEventListener('click',closeCart);
document.querySelector('#open-wishlist').addEventListener('click',openWishlist);document.querySelector('#close-wishlist').addEventListener('click',closeWishlist);document.querySelector('.close-wishlist-empty').addEventListener('click',closeWishlist);document.querySelector('#wishlist-overlay').addEventListener('click',closeWishlist);
document.addEventListener('keydown',event=>{if(event.key==='Escape'){closeCart();closeFilters();closeWishlist()}});
window.addEventListener('popstate',renderRoute);window.addEventListener('hashchange',renderRoute);
document.querySelector('.menu-toggle').addEventListener('click',event=>{const open=document.body.classList.toggle('nav-open');event.currentTarget.setAttribute('aria-expanded',String(open))});
document.querySelectorAll('.main-nav a').forEach(link=>link.addEventListener('click',()=>{document.body.classList.remove('nav-open');document.querySelector('.menu-toggle').setAttribute('aria-expanded','false')}));
document.querySelector('.search-toggle').addEventListener('click',()=>{document.querySelector('#shop').scrollIntoView({behavior:'smooth'});setTimeout(()=>document.querySelector('#product-search').focus(),350)});
document.querySelector('#newsletter-form').addEventListener('submit',event=>{event.preventDefault();document.querySelector('#newsletter-message').textContent='Thanks — newsletter signup will be connected before launch.';event.currentTarget.reset()});
document.querySelector('.checkout-button').addEventListener('click',startBagCheckout);
renderProducts();renderBag();renderWishlist();renderRoute();

