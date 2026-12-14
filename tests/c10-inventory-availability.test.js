const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const core = require('../orders-core');

const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
const orders = fs.readFileSync(require.resolve('../orders.js'), 'utf8');

function availability(store) {
  const start = orders.indexOf('  const activeReservationsByWarehouse =');
  const end = orders.indexOf('  const reconcileInventoryReservations =', start);
  const context = vm.createContext({ core, store });
  vm.runInContext(`${orders.slice(start, end)}\nglobalThis.check = manualMovementAvailability`, context);
  return context.check;
}

test('C10-01: Existencias separa lo físico, lo apartado y lo libre por almacén', () => {
  const store = {
    requisitions: [{ id: 'PI-QA', type: 'customer_order', status: 'active' }],
    orderLines: [{ id: 'L-QA', requisitionId: 'PI-QA', productId: '1610718', quantityRequested: 1, quantityDelivered: 0 }],
    receipts: [{ warehouseId: '1', qualityStatus: 'released', items: [{ orderLineId: 'L-QA', quantityAccepted: 1 }] }],
    inventoryReservations: [], inventoryMovements: []
  };
  const product = { id: '1610718', name: 'Glycine 1 KG', sku: 'GLY', number: '1610718', a1: 1, a2: 1, q1: 0, q2: 0, price: 100, priceCurrency: 'MXN', min: 1 };
  const fields = new Map();
  const $ = selector => {
    if (!fields.has(selector)) fields.set(selector, { value: '', innerHTML: '', textContent: '' });
    return fields.get(selector);
  };
  const context = vm.createContext({ window: { BioOrders: { manualMovementAvailability: availability(store) } }, $, products: [product], searchKey: String, status: () => ['Óptimo', 'ok'], productImageMarkup: () => '', escapeHtml: String, money: n => `$${n}`, lucide: { createIcons() {} } });
  const helper = app.match(/function inventoryAvailability\(product,warehouseId\)\{[\s\S]*?\n\}/)?.[0];
  const render = app.split('\n').find(line => line.startsWith('function renderInventoryTable(){'));
  assert.ok(helper && render);
  vm.runInContext(`${helper}\nlet inventoryPage=1;\n${render}\nrenderInventoryTable()`, context);
  const html = $('#inventoryFullBody').innerHTML;
  assert.match(html, /0 disponibles?<\/strong><small[^>]*>1 apartada para pedidos/);
  assert.match(html, /1 disponible<\/strong>/);
  assert.match(html, /2 uds\. físicas/);
  assert.match(html, /1 disponible · 1 apartada para pedidos/);
  assert.doesNotMatch(html, /2 disponibles/);
  assert.equal(context.inventoryAvailability(product, 1).available, 0);
  assert.equal(context.inventoryAvailability(product, 2).available, 1);
});

test('C10-01: Seguimiento cuenta la recepción apartada y la libera al entregar', () => {
  const start = orders.indexOf('  function requestProgress(request) {');
  const end = orders.indexOf('  const isOperationalRequest =', start);
  const line = { id: 'L-QA', quantityRequested: 1, quantityCancelled: 0, reservedQuantity: 0, quantityReceived: 1, quantityAvailableReceived: 1, quantityDelivered: 0, quantityInvoiced: 0 };
  const context = vm.createContext({ core, window: { BioDeliveryPresentation: { progress: lines => ({ requested: 1, delivered: lines[0].quantityDelivered, overDelivered: 0 }) } }, requestLines: () => [line], lineSupply: () => ({ purchased: 1, received: 1 }), sum: (lines, key) => lines.reduce((total, item) => total + Number(item[key] || 0), 0) });
  vm.runInContext(`${orders.slice(start, end)}\nglobalThis.progress = requestProgress`, context);
  assert.equal(context.progress({ id: 'PI-261207-0001', type: 'customer_order' }).setAside, 1);
  line.quantityDelivered = 1;
  assert.equal(context.progress({ id: 'PI-261207-0001', type: 'customer_order' }).setAside, 0);
});
