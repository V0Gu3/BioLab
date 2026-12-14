const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server/server');
const { createTestDatabase } = require('./helpers/postgres');
const { readStateKeys } = require('../server/db');

test('Vercel dirige la revisión y el traspaso de cartera a la API', () => {
  const route = require('../vercel.json').rewrites.find(item => item.source === '/api/seller-portfolio/(.*)');
  assert.equal(route?.destination, '/api/internal-orders-handler?__forward_path=seller-portfolio/$1');
});

test('la API exige traspasar clientes y documentos antes de bloquear al vendedor', async () => {
  const db = await createTestDatabase(), bootstrapToken = 'portfolio-bootstrap', server = await createApp({ db, bootstrapToken });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = { id: 'A1', name: 'Administrador', email: 'admin@portfolio.test', role: 'administrator', status: 'active' };
  const source = { id: 'V1', name: 'Ana', email: 'ana@portfolio.test', role: 'seller', sellerNumber: 'V-001', status: 'active' };
  const target = { id: 'V2', name: 'Bruno', email: 'bruno@portfolio.test', role: 'seller', sellerNumber: 'V-002', status: 'active' };
  const access = { users: [admin, source, target] };
  try {
    const initial = {
      'nexo-access-v1': access,
      'nexo-clients': [{ id: 'C1', name: 'Cliente uno', ownerId: 'V1', ownerName: 'Ana' }, { id: 'C2', name: 'Cliente dos', ownerId: 'V1', ownerName: 'Ana' }],
      'nexo-sales-quotations': [{ id: 'Q1', clientId: 'C1', client: 'Cliente uno', ownerId: 'V1', status: 'required', locked: true, createdBy: 'Ana', total: 100 }, { id: 'Q2', clientId: 'C2', client: 'Cliente dos', ownerId: 'V1', createdBy: 'Ana', total: 200 }, { id: 'Q3', client: 'Sin vínculo', ownerId: 'V1', createdBy: 'Ana', total: 50 }],
      'nexo-commercial-orders': [{ id: 'P1', clientId: 'C1', client: 'Cliente uno', ownerId: 'V1', status: 'active', createdBy: 'Ana', total: 100 }]
    };
    const bootstrapHeaders = { 'Content-Type': 'application/json', 'x-bio-bootstrap-token': bootstrapToken };
    assert.equal((await fetch(`${base}/api/import-local`, { method: 'POST', headers: bootstrapHeaders, body: JSON.stringify({ state: initial }) })).status, 201);
    const setup = await fetch(`${base}/api/auth/setup`, { method: 'POST', headers: bootstrapHeaders, body: JSON.stringify({ email: admin.email, password: 'Contraseña-de-prueba-123' }) });
    assert.equal(setup.status, 201);
    const headers = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie') };
    const getPortfolio = async () => fetch(`${base}/api/seller-portfolio/V1`, { headers }).then(response => response.json());
    assert.deepEqual((await getPortfolio()).portfolio.counts, { clients: 2, quotations: 3, orders: 1 });
    const deactivate = () => fetch(`${base}/api/state/nexo-access-v1`, { method: 'PUT', headers, body: JSON.stringify({ payload: { users: [admin, { ...source, status: 'inactive' }, target] } }) });
    const remove = () => fetch(`${base}/api/auth/users/V1`, { method: 'DELETE', headers, body: JSON.stringify({ reason: 'Baja de vendedor' }) });
    assert.equal((await deactivate()).status, 409);
    assert.equal((await remove()).status, 409);
    const transfer = body => fetch(`${base}/api/seller-portfolio/transfer`, { method: 'POST', headers, body: JSON.stringify({ sourceId: 'V1', targetId: 'V2', reason: 'Cambio de responsable', ...body }) });
    assert.equal((await transfer({ clientIds: ['C1'], quotationIds: [], orderIds: [] })).status, 200);
    assert.equal((await deactivate()).status, 409);
    assert.equal((await transfer({ clientIds: ['C2'], quotationIds: ['Q3'], orderIds: [] })).status, 200);
    assert.deepEqual((await getPortfolio()).portfolio.counts, { clients: 0, quotations: 0, orders: 0 });
    const saved = await readStateKeys(db, ['nexo-clients', 'nexo-sales-quotations', 'nexo-commercial-orders']);
    assert.equal(saved['nexo-sales-quotations'][0].createdBy, 'Ana');
    assert.equal(saved['nexo-sales-quotations'][0].ownerSellerNumber, 'V-002');
    assert.equal(saved['nexo-commercial-orders'][0].total, 100);
    assert.equal(saved['nexo-commercial-orders'][0].assignmentHistory[0].from.id, 'V1');
    assert.equal((await deactivate()).status, 200);
    assert.equal((await remove()).status, 200);
  } finally { await new Promise(resolve => server.close(resolve)); await server.closeDatabase(); }
});
