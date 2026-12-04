const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const core = require('../orders-core');

const ordersSource = fs.readFileSync(require.resolve('../orders.js'), 'utf8');
const appSource = fs.readFileSync(require.resolve('../app.js'), 'utf8');

function stockCheck(store) {
  const context = vm.createContext({ core, store });
  const start = ordersSource.indexOf('  const activeReservationsByWarehouse =');
  const end = ordersSource.indexOf('  const reconcileInventoryReservations =', start);
  vm.runInContext(`${ordersSource.slice(start, end)}\nglobalThis.availability = manualMovementAvailability;`, context);
  const window = { BioOrders: { manualMovementAvailability: context.availability } };
  const ui = vm.createContext({ window });
  for (const name of ['movementWarehouseLabel', 'movementStockCheck', 'movementStockMessage']) {
    vm.runInContext(appSource.split('\n').find(line => line.startsWith(`function ${name}(`)), ui);
  }
  return { availability: context.availability, check: ui.movementStockCheck, message: ui.movementStockMessage, window };
}

function orderStore() {
  return {
    requisitions: [{ id: 'PI-REC', type: 'customer_order', status: 'active' }, { id: 'PI-RES', type: 'customer_order', status: 'active' }],
    orderLines: [
      { id: 'L-REC', requisitionId: 'PI-REC', productId: 'P1', quantityRequested: 1, quantityReceived: 1, quantityDelivered: 0 },
      { id: 'L-RES', requisitionId: 'PI-RES', productId: 'P1', quantityRequested: 1, quantityDelivered: 0 }
    ],
    receipts: [{ warehouseId: '1', qualityStatus: 'released', items: [{ orderLineId: 'L-REC', quantityAccepted: 1 }] }],
    inventoryReservations: [{ id: 'R1', orderLineId: 'L-RES', productId: 'P1', warehouseId: '1', quantity: 1, quantityConsumed: 0, status: 'active' }],
    inventoryMovements: []
  };
}

test('C9-01: salida, merma y traspaso no consumen recepciones ni reservas de pedidos', () => {
  const store = orderStore(), { availability, check, message } = stockCheck(store);
  const product = { id: 'P1', a1: 2, a2: 2 };
  assert.deepEqual({ ...availability('P1', '1', 2) }, { physical: 2, reserved: 1, committed: 1, available: 0 });
  for (const type of ['salida', 'merma', 'traspaso']) {
    const result = check(product, type, '1', 1);
    assert.equal(result.allowed, false, type);
    assert.match(message(result, type, '1'), /comprometida para pedidos: 2 uds.; libre: 0 uds./);
  }
  assert.equal(check(product, 'salida', '2', 1).allowed, true);
  product.a1 = 3;
  assert.equal(check(product, 'salida', '1', 1).allowed, true);
  assert.equal(check(product, 'salida', '1', 2).allowed, false);
});

test('C9-01: una remisión libera solo su compromiso y se vuelve a calcular al validar', () => {
  const store = orderStore(), { check } = stockCheck(store), product = { id: 'P1', a1: 2 };
  assert.equal(check(product, 'salida', '1', 1).allowed, false);
  store.inventoryMovements.push({ type: 'exit', productId: 'P1', orderLineId: 'L-REC', warehouseId: '1', purchasedQuantityUsed: 1, quantity: 1 });
  store.orderLines[0].quantityDelivered = 1;
  assert.equal(check(product, 'salida', '1', 1).allowed, true);
  store.inventoryReservations.push({ id: 'R2', orderLineId: 'L-OTHER', productId: 'P1', warehouseId: '1', quantity: 1, quantityConsumed: 0, status: 'active' });
  assert.equal(check(product, 'salida', '1', 1).allowed, false);
});

test('C9-01: si no se puede consultar pedidos se impide registrar una salida manual', () => {
  const { check, message, window } = stockCheck(orderStore());
  delete window.BioOrders;
  const result = check({ id: 'P1', a1: 5 }, 'salida', '1', 1);
  assert.equal(result.allowed, false);
  assert.match(message(result, 'salida', '1'), /No fue posible verificar las reservas/);
});
