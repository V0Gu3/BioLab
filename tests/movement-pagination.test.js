const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('Movimientos notifica solo registros nuevos y pagina el historial', () => {
  const source = fs.readFileSync(require.resolve('../app.js'), 'utf8');
  const start = source.indexOf('let movementPage=1;');
  const end = source.indexOf('let globalInternalSearchTimer', start);
  assert.ok(start >= 0 && end > start);
  const elements = Object.fromEntries([
    'navMovementCount', 'movementSearch', 'movementTypeFilter', 'movementDateFilter',
    'movementWarehouseFilter', 'movementCurrencyFilter', 'movementPageSize',
    'movementHistory', 'movementResultCount', 'movementPagination',
    'movementPageInfo', 'movementPrevious', 'movementNext',
  ].map(id => [id, { value: '', innerHTML: '', textContent: '', hidden: false, disabled: false }]));
  elements.movementPageSize.value = '25';
  const storage = new Map();
  let clockNow = Date.parse('2026-12-11T12:00:00Z');
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clockNow])); }
    static now() { return clockNow; }
  }
  let records = Array.from({ length: 53 }, (_, i) => ({
    id: `MOV-${i + 1}`, type: 'entrada', title: `Artículo ${i + 1}`,
    detail: 'Almacén', createdAt: '2026-12-11T11:00:00Z', warehouseId: '1',
  }));
  const context = vm.createContext({
    $: selector => elements[selector.slice(1)],
    Date: FakeDate,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    window: { BioAccess: { currentUser: () => ({ id: 'USR-1' }), workspace: () => ({ mode: 'training' }) } },
    integratedInventoryMovements: () => records,
    searchKey: value => String(value ?? '').toLowerCase(),
    movementDate: item => new Date(item.createdAt),
    movementDisplayDate: item => item.createdAt,
    movementQuantityLabel: () => '+1 ud.',
    escapeHtml: value => String(value ?? ''),
    iconMap: { entrada: 'plus' },
    lucide: { createIcons() {} },
  });
  vm.runInContext(source.slice(start, end), context);
  const render = (query = '', reset = false) => vm.runInContext(`renderMovementHistory(${JSON.stringify(query)},${reset})`, context);
  const shown = () => [...elements.movementHistory.innerHTML.matchAll(/data-movement-id="MOV-/g)].length;

  render();
  assert.equal(elements.navMovementCount.textContent, '');
  assert.equal(elements.navMovementCount.hidden, true);
  assert.equal(shown(), 25);
  assert.equal(elements.movementPageInfo.textContent, 'Página 1 de 3');
  assert.equal(elements.movementPrevious.disabled, true);
  vm.runInContext('movementPage=3', context);
  render();
  assert.equal(shown(), 3);
  assert.equal(elements.movementNext.disabled, true);

  records.push({ id: 'MOV-54', type: 'entrada', title: 'Nuevo', detail: 'Almacén', createdAt: '2026-12-11T12:00:01Z', warehouseId: '1' });
  render();
  assert.equal(elements.navMovementCount.textContent, '1');
  assert.equal(elements.navMovementCount.hidden, false);
  clockNow += 2000;
  vm.runInContext('acknowledgeMovements()', context);
  assert.equal(elements.navMovementCount.hidden, true);
  records.push({ id: 'MOV-55', type: 'salida', title: 'Otro nuevo', detail: 'Almacén', createdAt: '2026-12-11T12:00:03Z', warehouseId: '1' });
  render();
  assert.equal(elements.navMovementCount.textContent, '1');
  clockNow += 2000;
  context.window.BioAccess.workspace = () => ({ mode: 'operational' });
  render();
  assert.equal(elements.navMovementCount.hidden, true);
  context.window.BioAccess.workspace = () => ({ mode: 'training' });
  render();
  assert.equal(elements.navMovementCount.textContent, '1');
  elements.movimientosView = { classList: { contains: () => false } };
  render();
  assert.equal(elements.navMovementCount.hidden, true);
  delete elements.movimientosView;

  records = records.slice(0, 26);
  render();
  assert.equal(elements.navMovementCount.textContent, '');
  assert.equal(elements.movementPageInfo.textContent, 'Página 2 de 2');
  assert.equal(shown(), 1);
  render('Artículo 1', true);
  assert.equal(elements.movementPageInfo.textContent, 'Página 1 de 1');
  assert.equal(elements.movementPagination.hidden, true);
  assert.equal(elements.navMovementCount.textContent, '');

  records = [];
  render();
  assert.equal(elements.navMovementCount.hidden, true);
  assert.equal(elements.navMovementCount.textContent, '');
  assert.equal(elements.movementResultCount.textContent, '0 de 0');
});

test('los guardados operativos notifican al menú de Movimientos', () => {
  const orders = fs.readFileSync(require.resolve('../orders.js'), 'utf8');
  const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
  assert.match(orders, /store = nextStore;\s*window\.dispatchEvent\(new CustomEvent\('bio:orders-store-updated'\)\)/);
  assert.match(app, /addEventListener\('bio:orders-store-updated',\(\)=>renderMovementHistory/);
});
