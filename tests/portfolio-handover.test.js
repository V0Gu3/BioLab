const test = require('node:test');
const assert = require('node:assert/strict');
const handover = require('../portfolio-handover');
const readiness = require('../client-readiness');

const sellerA = { id: 'V-A', name: 'Ana', sellerNumber: 'V-001', role: 'seller', status: 'active' };
const sellerB = { id: 'V-B', name: 'Bruno', sellerNumber: 'V-002', role: 'seller', status: 'active' };
const state = () => ({
  clients: [
    { id: 'C1', name: 'Laboratorio', ownerId: sellerA.id, ownerName: sellerA.name },
    { id: 'C2', name: 'Laboratorio', ownerId: sellerA.id, ownerName: sellerA.name },
    { id: 'C3', name: 'Otro cliente', ownerId: sellerA.id, ownerName: sellerA.name }
  ],
  quotations: [
    { id: 'Q1', clientId: 'C1', client: 'Laboratorio', ownerId: sellerA.id, createdBy: 'Ana', seller: 'Ana' },
    { id: 'Q2', clientId: 'C2', client: 'Laboratorio', ownerId: sellerA.id, createdBy: 'Ana', seller: 'Ana' },
    { id: 'Q3', client: 'Desvinculado', ownerId: sellerA.id, createdBy: 'Ana' }
  ],
  orders: [
    { id: 'P1', clientId: 'C1', client: 'Laboratorio', ownerId: sellerA.id, createdBy: 'Ana', total: 123 },
    { id: 'P2', clientId: 'C2', client: 'Laboratorio', ownerId: sellerA.id, createdBy: 'Ana', total: 456 }
  ]
});

test('revisa la cartera por ID y separa documentos sin cliente identificable', () => {
  const result = handover.summary(state(), sellerA);
  assert.deepEqual(result.clients.map(row => [row.id, row.quotationIds, row.orderIds]), [
    ['C1', ['Q1'], ['P1']], ['C2', ['Q2'], ['P2']], ['C3', [], []]
  ]);
  assert.deepEqual(result.orphanQuotations.map(row => row.id), ['Q3']);
  assert.deepEqual(result.counts, { clients: 3, quotations: 3, orders: 2 });
});

test('traspasa sólo los seleccionados y conserva autoría e importes históricos', () => {
  const original = state(), result = handover.transfer(original, { source: sellerA, target: sellerB, clientIds: ['C1'], quotationIds: ['Q3'], orderIds: [], reason: 'Baja de vendedor', actor: { id: 'ADMIN', name: 'Administrador' }, at: '2026-12-14T12:00:00.000Z' });
  assert.deepEqual(result.moved, { clients: 1, quotations: 2, orders: 1 });
  assert.equal(result.state.clients[0].ownerId, sellerB.id);
  assert.equal(result.state.clients[1].ownerId, sellerA.id);
  assert.equal(result.state.quotations[0].ownerSellerNumber, 'V-002');
  assert.equal(result.state.quotations[0].createdBy, 'Ana');
  assert.equal(result.state.quotations[0].seller, 'Ana');
  assert.equal(readiness.identity(result.state.quotations[0], result.state.clients, [sellerA, sellerB]).label, 'V-002 · Bruno');
  assert.equal(result.state.orders[0].total, 123);
  assert.equal(result.state.orders[0].createdBy, 'Ana');
  assert.equal(result.state.orders[0].assignmentHistory[0].from.id, sellerA.id);
  assert.equal(result.state.orders[1].ownerId, sellerA.id);
  assert.equal(original.clients[0].ownerId, sellerA.id);
  assert.deepEqual(handover.summary(result.state, sellerA).counts, { clients: 2, quotations: 1, orders: 1 });
});

test('rechaza registros ajenos, destino inactivo y selecciones vacías', () => {
  const input = { source: sellerA, target: sellerB, reason: 'Reasignación', clientIds: ['C1'] };
  assert.throws(() => handover.transfer(state(), { ...input, clientIds: ['C-NO'] }), /La cartera cambió/);
  assert.throws(() => handover.transfer(state(), { ...input, target: { ...sellerB, status: 'inactive' } }), /destinatario activo/);
  assert.throws(() => handover.transfer(state(), { ...input, clientIds: [] }), /Selecciona al menos/);
});
