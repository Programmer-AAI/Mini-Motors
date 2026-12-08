(() => {const scales = [
  { value: '1:18', title: 'Large display', copy: 'More room for close-up details.' },
  { value: '1:24', title: 'Shelf favourite', copy: 'A balanced size for display.' },
  { value: '1:32', title: 'Easy to display', copy: 'A compact collector scale.' },
  { value: '1:36', title: 'Compact classic', copy: 'A smaller footprint on the shelf.' },
  { value: '1:42', title: 'Mid-size display', copy: 'A balanced scale for detailed models.' },
  { value: '1:43', title: 'Collector standard', copy: 'A familiar size for collections.' },
  { value: '1:64', title: 'Pocket scale', copy: 'Small models, easy to group.' }
];

const collections = [
  { id: 'supercar', name: 'Supercar collection', type: 'Supercar', image: 'assets/diecast-collection.jpg', position: '47% 30%' },
  { id: 'jdm', name: 'Japanese car collection', type: 'JDM', image: 'assets/model-silver-compact.jpg', position: '48% 48%' },
  { id: 'classic', name: 'Classic legends', type: 'Classic', image: 'assets/model-classic.jpg', position: '50% 50%' },
  { id: 'offroad', name: 'Off-road collection', type: 'SUV & Off-Road', image: 'assets/model-vintage-van.jpg', position: '50% 52%' },
  { id: 'racing', name: 'Racing collection', type: 'Racing', image: 'assets/model-racing-track.jpg', position: '54% 52%' }
];

const priceRanges = [
  { label: 'BDT 0-499', min: 0, max: 499 },
  { label: 'BDT 500-999', min: 500, max: 999 },
  { label: 'BDT 1,000-1,499', min: 1000, max: 1499 },
  { label: 'BDT 1,500+', min: 1500, max: Infinity }
];
// Product records are loaded from the backend API by src/app.js.
const products = [];
const sampleCatalog = false;

window.MINI_MOTORS_CATALOG = { products, scales, collections, priceRanges, sampleCatalog };
})();
