const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const commercialMoney = require('../commercial-money');
const advances = require('../client-advances');
const { createTestDatabase } = require('./helpers/postgres');
const { saveState, readState, registerClientAdvance } = require('../server/db');

const actor = { id: 'QA-ADMIN', name: 'Administrador QA', role: 'administrator' };
const client = { id: 'C-QA', name: 'Escuela Superior', advances: [] };
const first = {
  id: 'PI-261123-0001', clientId: client.id, client: client.name, status: 'active',
  quotationId: 'COT-261123-0001', currency: 'MXN', total: 5522.62,
  totalsByCurrency: [{ currency: 'MXN', total: 5522.62 }],
  items: [{ id: 'PIL-A', productId: 'P1', number: '1610718', quantity: 3, unitPrice: 1763.29, discount: 10, discountTotal: 528.99, taxRate: 16, currency: 'MXN' }]
};
const second = {
  id: 'PI-261109-0002', clientId: client.id, client: client.name, status: 'active',
  quotationId: 'COT-261026-0003', currency: 'MXN', total: 1548.57,
  totalsByCurrency: [{ currency: 'MXN', total: 1548.57 }],
  items: [{ id: 'PIL-B', productId: 'P2', quantity: 2, unitPrice: 667.483, discount: 0, discountTotal: 0, taxRate: 16, currency: 'MXN' }]
};
const quotes = [{ id: first.quotationId, taxRate: 16 }, { id: second.quotationId, taxRate: 16 }];
const operations = {
  requisitions: [{ id: first.id, clientOrderId: first.id }, { id: second.id, clientOrderId: second.id }],
  orderLines: [
    { id: `LIN-${first.id}-001`, requisitionId: first.id, productId: 'P1', quantityRequested: 3, quantityCancelled: 1, quantityDelivered: 2 },
    { id: `LIN-${second.id}-001`, requisitionId: second.id, productId: 'P2', quantityRequested: 2, quantityCancelled: 0, quantityDelivered: 1 }
  ]
};

test('C9-03: la lista de anticipos usa los importes vigentes de los dos pedidos reportados', () => {
  const source = fs.readFileSync(require.resolve('../app.js'), 'utf8');
  const select = { innerHTML: '' };
  const context = vm.createContext({
    window: { BioCommercialMoney: commercialMoney, BioClientAdvances: advances, BioOrders: { financialOperations: () => operations } },
    quotations: quotes, commercialOrders: [first, second], clients: [client],
    clientMatchesName: (customer, name) => customer.name === name,
    money: (amount, currency) => `${currency} ${Number(amount).toFixed(2)}`,
    escapeHtml: value => String(value), $: () => select
  });
  for (const name of ['commercialOrderFinancialSnapshot', 'orderOutstanding', 'renderClientAdvanceOrders']) {
    vm.runInContext(source.split('\n').find(line => line.startsWith(`function ${name}(`)), context);
  }
  context.renderClientAdvanceOrders(client.id, 'MXN');
  assert.match(select.innerHTML, /PI-261123-0001 · pendiente MXN 3681\.75/);
  assert.match(select.innerHTML, /PI-261109-0002 · pendiente MXN 1548\.55/);
  assert.doesNotMatch(select.innerHTML, /5522\.62|1548\.57/);
});

test('C9-03: el servidor aplica como máximo el pendiente vigente y conserva el pedido original', async () => {
  const db = await createTestDatabase();
  try {
    for (const [key, value] of Object.entries({
      'nexo-clients': [client], 'nexo-commercial-orders': [first, second],
      'nexo-sales-quotations': quotes, 'nexo-order-operations-v1': operations
    })) await saveState(db, key, value, actor.name, actor.id, 'training');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const input = (requestId, orderId, amount) => ({ requestId, orderId, amount, currency: 'MXN', reason: 'Anticipo QA', receivedAtISO: today, expiresAtISO: '2099-12-31' });
    const paidFirst = await registerClientAdvance(db, client.id, input('QA-C9-ANTICIPO-1', first.id, 5000), actor, 'training');
    assert.equal(paidFirst.applied, 3681.75);
    assert.equal(paidFirst.advance.availableAmount, 1318.25);
    assert.equal(paidFirst.order.paymentSummary[0].outstanding, 0);
    const paidSecond = await registerClientAdvance(db, client.id, input('QA-C9-ANTICIPO-2', second.id, 1548.56), actor, 'training');
    assert.equal(paidSecond.applied, 1548.55);
    assert.equal(paidSecond.advance.availableAmount, 0.01);
    assert.equal(paidSecond.order.paymentSummary[0].outstanding, 0);
    await assert.rejects(registerClientAdvance(db, client.id, input('QA-C9-ANTICIPO-3', first.id, 1), actor, 'training'), /ya está liquidado/);
    const stored = (await readState(db, 'training'))['nexo-commercial-orders'];
    assert.equal(stored.find(order => order.id === first.id).total, 5522.62);
    assert.equal(stored.find(order => order.id === second.id).total, 1548.57);
    assert.equal(stored.find(order => order.id === first.id).advanceApplications[0].amount, 3681.75);
    assert.equal(stored.find(order => order.id === second.id).advanceApplications[0].amount, 1548.55);
  } finally { await db.end(); }
});
