const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestDatabase } = require('./helpers/postgres');
const { saveState, readState, registerClientAdvance } = require('../server/db');

test('un anticipo y una ficha atrasada no restauran el bloqueo del cliente', async () => {
  const db = await createTestDatabase(), user = { id: 'USR-QA', name: 'Administrador QA', role: 'administrator' };
  try {
    const blocked = { id: 'CLI-QA', name: 'Cliente QA', blocked: true, blockReason: 'Revisión inicial', auditHistory: [{ at: '2026-12-01T10:00:00Z', title: 'Cliente bloqueado', reason: 'Revisión inicial' }] };
    await saveState(db, 'nexo-clients', [blocked], user.name, user.id, 'training');
    const unblocked = { ...blocked, blocked: false, blockReason: '', auditHistory: [...blocked.auditHistory, { at: '2026-12-01T11:00:00Z', title: 'Cliente desbloqueado', reason: 'Pago confirmado' }] };
    await saveState(db, 'nexo-clients', [unblocked], user.name, user.id, 'training');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const result = await registerClientAdvance(db, blocked.id, { requestId: 'QA-UNBLOCK-ADVANCE-1', amount: 100, currency: 'MXN', reason: 'Anticipo cliente QA', receivedAtISO: today, expiresAtISO: '2099-12-31' }, user, 'training');
    assert.equal(result.client.blocked, false);
    await saveState(db, 'nexo-clients', [blocked], user.name, user.id, 'training');
    const current = (await readState(db, 'training'))['nexo-clients'][0];
    assert.equal(current.blocked, false);
    assert.equal(current.blockReason, '');
    assert.equal(current.advances.length, 1);
    assert.ok(current.auditHistory.some(row => row.title === 'Cliente desbloqueado'));
    const reblocked = { ...current, blocked: true, blockReason: 'Nuevo motivo', auditHistory: [...current.auditHistory, { at: '2026-12-01T12:00:00Z', title: 'Cliente bloqueado', reason: 'Nuevo motivo' }] };
    await saveState(db, 'nexo-clients', [reblocked], user.name, user.id, 'training');
    assert.equal((await readState(db, 'training'))['nexo-clients'][0].blocked, true);
  } finally { await db.end(); }
});
