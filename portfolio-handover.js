'use strict';

const owns = (record, seller) => seller?.id ? String(record?.ownerId || '') === String(seller.id) || (!record?.ownerId && String(record?.ownerName || '').trim().toLowerCase() === String(seller.name || '').trim().toLowerCase()) : !record?.ownerId;
const nameKey = value => String(value || '').trim().toLocaleLowerCase('es-MX');
const id = value => String(value || '');

function linkedClient(record, clients) {
  if (record?.clientId) return clients.find(client => id(client.id) === id(record.clientId)) || null;
  const matches = clients.filter(client => [client.name, ...(client.sourceNames || [])].some(name => nameKey(name) === nameKey(record?.client)));
  return matches.length === 1 ? matches[0] : null;
}

function summary(state, seller) {
  const clients = state.clients || [], quotations = state.quotations || [], orders = state.orders || [];
  const ownedClients = clients.filter(client => owns(client, seller));
  const related = (record, client) => linkedClient(record, clients)?.id === client.id;
  const rows = ownedClients.map(client => ({
    id: client.id, number: client.internalNumber || '', name: client.name,
    quotationIds: quotations.filter(record => related(record, client)).map(record => record.id),
    orderIds: orders.filter(record => related(record, client)).map(record => record.id)
  }));
  const orphanQuotations = quotations.filter(record => owns(record, seller) && !ownedClients.some(client => related(record, client))).map(record => ({ id: record.id, client: record.client || '' }));
  const orphanOrders = orders.filter(record => owns(record, seller) && !ownedClients.some(client => related(record, client))).map(record => ({ id: record.id, client: record.client || '' }));
  return { clients: rows, orphanQuotations, orphanOrders, counts: { clients: rows.length, quotations: rows.reduce((n, row) => n + row.quotationIds.length, orphanQuotations.length), orders: rows.reduce((n, row) => n + row.orderIds.length, orphanOrders.length) } };
}

function transfer(state, input) {
  const { source, target, reason, actor, at = new Date().toISOString() } = input;
  if (!source || source.role !== 'seller' || !target || target.role !== 'seller' || target.status !== 'active' || id(source.id) === id(target.id)) throw Object.assign(new Error('Selecciona dos vendedores distintos y un destinatario activo.'), { status: 400 });
  if (!String(reason || '').trim()) throw Object.assign(new Error('La justificación del traspaso es obligatoria.'), { status: 400 });
  const selectedClients = new Set((input.clientIds || []).map(id)), selectedQuotations = new Set((input.quotationIds || []).map(id)), selectedOrders = new Set((input.orderIds || []).map(id));
  const clients = state.clients || [], quotations = state.quotations || [], orders = state.orders || [];
  const portfolio = summary(state, source);
  const allowedClients = new Set(portfolio.clients.map(row => id(row.id))), allowedQuotations = new Set(portfolio.orphanQuotations.map(row => id(row.id))), allowedOrders = new Set(portfolio.orphanOrders.map(row => id(row.id)));
  if (![...selectedClients].every(value => allowedClients.has(value)) || ![...selectedQuotations].every(value => allowedQuotations.has(value)) || ![...selectedOrders].every(value => allowedOrders.has(value))) throw Object.assign(new Error('La cartera cambió. Actualiza la revisión antes de confirmar.'), { status: 409 });
  if (!selectedClients.size && !selectedQuotations.size && !selectedOrders.size) throw Object.assign(new Error('Selecciona al menos un cliente o documento.'), { status: 400 });
  const next = { clients: structuredClone(clients), quotations: structuredClone(quotations), orders: structuredClone(orders) };
  const event = previous => ({ at, by: actor?.name || 'Sistema', byId: actor?.id || '', reason: String(reason).trim(), from: { id: source.id, name: source.name, sellerNumber: source.sellerNumber || '' }, to: { id: target.id, name: target.name, sellerNumber: target.sellerNumber || '' }, previous });
  const assign = record => { const previous = { ownerId: record.ownerId || '', ownerName: record.ownerName || '', ownerSellerNumber: record.ownerSellerNumber || '' }; record.ownerId = target.id; record.ownerName = target.name; record.ownerSellerNumber = target.sellerNumber || ''; record.assignmentHistory = [...(record.assignmentHistory || []), event(previous)]; };
  next.clients.filter(client => selectedClients.has(id(client.id))).forEach(client => { const before = { ownerId: client.ownerId || '', ownerName: client.ownerName || '', ownerSellerNumber: client.ownerSellerNumber || '' }; assign(client); client.commercialStatus = 'active'; client.updatedAt = at; client.auditHistory = [...(client.auditHistory || []), { at, by: actor?.name || 'Sistema', title: 'Cartera traspasada', reason: String(reason).trim(), before, after: { ownerId: target.id, ownerName: target.name, ownerSellerNumber: target.sellerNumber || '' } }]; });
  next.quotations.filter(record => selectedQuotations.has(id(record.id)) || selectedClients.has(id(linkedClient(record, clients)?.id))).forEach(assign);
  next.orders.filter(record => selectedOrders.has(id(record.id)) || selectedClients.has(id(linkedClient(record, clients)?.id))).forEach(assign);
  return { state: next, moved: { clients: selectedClients.size, quotations: next.quotations.filter(record => record.assignmentHistory?.at(-1)?.at === at && record.assignmentHistory?.at(-1)?.to?.id === target.id).length, orders: next.orders.filter(record => record.assignmentHistory?.at(-1)?.at === at && record.assignmentHistory?.at(-1)?.to?.id === target.id).length } };
}

module.exports = { owns, linkedClient, summary, transfer };
