const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestDatabase } = require('./helpers/postgres');
const { saveState, readState, createInternalOrder, activateInternalOrder, cancelInternalOrder, listClientQuotations } = require('../server/db');

const user = { id: 'USR-QA', name: 'Vendedor QA', role: 'seller' };
async function setup() {
  const db = await createTestDatabase();
  await saveState(db, 'nexo-access-v1', { version: 1, users: [{ ...user, email: 'seller-qa@example.test', status: 'active', sellerNumber: 'V-QA' }] }, user.name, user.id, 'training');
  await saveState(db, 'nexo-clients', [{ id: 'CLI-QA', name: 'Cliente QA', ownerId: user.id, ownerName: user.name }], user.name, user.id, 'training');
  await saveState(db, 'nexo-products', [{ id: 'P-QA', sku: 'SKU-QA', name: 'Reactivo QA', unit: 'pieza' }], user.name, user.id, 'training');
  await saveState(db, 'nexo-sales-quotations', [{ id: 'COT-QA', client: 'Cliente QA', status: 'sent', currency: 'MXN', taxRate: 16, items: [{ productId: 'P-QA', sku: 'SKU-QA', name: 'Reactivo QA', quantity: 1, unitPrice: 100 }] }], user.name, user.id, 'training');
  const input = { clientId: 'CLI-QA', quotationIds: ['COT-QA'], items: [{ productId: 'P-QA', sku: 'SKU-QA', name: 'Reactivo QA', quantity: 1, unitPrice: 100, sources: [{ quotationId: 'COT-QA', quotationLineNo: 1 }] }] };
  return { db, input };
}

test('cancela borrador con motivo, libera cotización y conserva historial', async () => {
  const { db, input } = await setup();
  try {
    const draft = await createInternalOrder(db, input, user, 'training');
    await assert.rejects(cancelInternalOrder(db, draft.id, { reason: 'corto' }, user, 'training'), /al menos 8/);
    const result = await cancelInternalOrder(db, draft.id, { reason: 'Cliente desistió' }, user, 'training');
    assert.equal(result.order.status, 'cancelled');
    assert.equal(result.order.cancellationReason, 'Cliente desistió');
    assert.equal(result.quotations[0].internalOrderId, undefined);
    assert.equal((await listClientQuotations(db, 'CLI-QA', user, 'training')).length, 1);
    assert.equal((await readState(db, 'training'))['nexo-commercial-orders'][0].timeline.at(-1).status, 'cancelled');
    await assert.rejects(cancelInternalOrder(db, draft.id, { reason: 'Otro motivo' }, user, 'training'), /ya no admite/);
  } finally { await db.end(); }
});

test('cancela activo sin operaciones y bloquea cancelación con requisición', async () => {
  const { db, input } = await setup();
  try {
    const draft = await createInternalOrder(db, input, user, 'training');
    await activateInternalOrder(db, draft.id, { acceptance: { reference: 'OC-QA' } }, user, 'training');
    await saveState(db, 'nexo-order-operations-v1', { version: 1, requisitions: [{ id: draft.id, clientOrderId: draft.id, status: 'open' }] }, user.name, user.id, 'training');
    await assert.rejects(cancelInternalOrder(db, draft.id, { reason: 'Cliente desistió' }, user, 'training'), /operaciones posteriores/);
    await saveState(db, 'nexo-order-operations-v1', { version: 1, requisitions: [] }, user.name, user.id, 'training');
    const result = await cancelInternalOrder(db, draft.id, { reason: 'Cliente desistió' }, user, 'training');
    assert.equal(result.quotations[0].status, 'sent');
    assert.equal(result.quotations[0].locked, false);
  } finally { await db.end(); }
});
