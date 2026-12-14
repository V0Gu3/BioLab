'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'app.js'), 'utf8');
const findLine = prefix => {
  const line = source.split(/\r?\n/).find(item => item.startsWith(prefix));
  assert.ok(line, `Missing ${prefix}`);
  return line;
};

function fixture() {
  const elements = Object.fromEntries([
    'inventorySearch', 'inventoryWarehouseFilter', 'inventoryStatusFilter', 'inventoryCurrencyFilter',
    'inventoryPageSize', 'inventoryFullBody', 'inventoryFilterCount', 'inventoryPagination',
    'inventoryPageInfo', 'inventoryPrevious', 'inventoryNext', 'countWarehouseFilter',
    'countPageSize', 'countBody', 'countPagination', 'countPageInfo', 'countPrevious',
    'countNext', 'countProgress', 'countWarehouseDescription', 'countWarehousePurpose',
  ].map(id => [id, { value: '', innerHTML: '', textContent: '', hidden: false, disabled: false }]));
  elements.inventoryWarehouseFilter.value = 'all';
  elements.inventoryPageSize.value = '25';
  elements.countWarehouseFilter.value = '1';
  elements.countPageSize.value = '25';
  const products = Array.from({ length: 31 }, (_, index) => ({
    id: index + 1, name: `Producto ${String(index + 1).padStart(2, '0')}`,
    number: `P-${index + 1}`, sku: `SKU-${index + 1}`,
    a1: 10, a2: index === 30 ? 0 : 2, q1: 0, q2: 0, min: 1,
    price: 1, priceCurrency: 'MXN',
  }));
  const context = vm.createContext({
    products, $: selector => elements[selector.slice(1)],
    countWarehouseId: () => elements.countWarehouseFilter.value,
    countWarehouseStock: (product, warehouse) => Number(product[`a${warehouse}`] || 0),
    countWarehouseQuarantine: () => 0,
    inventoryAvailability: (product, warehouse) => ({ available: Number(product[`a${warehouse}`] || 0), reserved: 0, committed: 0, pending: false }),
    productImageMarkup: () => '', escapeHtml: value => String(value),
    signedUnitsLabel: delta => `${delta} uds.`, updateCountControls: () => {},
    searchKey: value => String(value || '').toLowerCase(),
    status: () => ['Óptimo', 'ok'], money: value => String(value),
    lucide: { createIcons() {} },
  });
  vm.runInContext([
    findLine('let inventoryPage=1;'), findLine('const countDrafts=new Map();'),
    findLine('let countPage=1;'), findLine('const countDraftKey='),
    source.slice(source.indexOf('function renderCountBody(){'), source.indexOf('function renderInventoryTable(){')),
    findLine('function renderInventoryTable(){'),
    findLine('function pendingCountRows(){'), findLine('function pendingCountAdjustments(){'),
  ].join('\n'), context);
  return { elements, context };
}

test('existencias pagina después de filtrar y limita las filas visibles', () => {
  const { elements, context } = fixture();
  vm.runInContext('renderInventoryTable()', context);
  assert.equal((elements.inventoryFullBody.innerHTML.match(/<tr>/g) || []).length, 25);
  assert.equal(elements.inventoryPageInfo.textContent, 'Página 1 de 2');
  vm.runInContext('inventoryPage=2;renderInventoryTable()', context);
  assert.equal((elements.inventoryFullBody.innerHTML.match(/<tr>/g) || []).length, 6);
  elements.inventorySearch.value = 'Producto 31';
  vm.runInContext('inventoryPage=1;renderInventoryTable()', context);
  assert.equal((elements.inventoryFullBody.innerHTML.match(/<tr>/g) || []).length, 1);
  assert.equal(elements.inventoryFilterCount.textContent, '1 de 31');
  assert.equal(elements.inventoryPagination.hidden, true);
});

test('conteos conserva ajustes confirmados de otras páginas y separa almacenes', () => {
  const { elements, context } = fixture();
  vm.runInContext('renderCountBody()', context);
  assert.equal((elements.countBody.innerHTML.match(/count-row/g) || []).length, 25);
  vm.runInContext("countDrafts.set(countDraftKey('1',1),{physical:8,before:10});countPage=2;renderCountBody()", context);
  assert.equal((elements.countBody.innerHTML.match(/count-row/g) || []).length, 6);
  assert.equal(vm.runInContext('pendingCountAdjustments().length', context), 1);
  vm.runInContext('countPage=1;renderCountBody()', context);
  assert.match(elements.countBody.innerHTML, /data-product-id="1"[^>]*value="8"/);
  elements.countWarehouseFilter.value = '2';
  vm.runInContext('countPage=1;renderCountBody()', context);
  assert.equal(vm.runInContext('pendingCountAdjustments().length', context), 0);
  context.products.splice(1);
  vm.runInContext('renderCountBody()', context);
  assert.equal(elements.countPagination.hidden, false);
  assert.equal(elements.countPageInfo.textContent, 'Página 1 de 1');
  assert.equal(elements.countPrevious.disabled, true);
  assert.equal(elements.countNext.disabled, true);
});
