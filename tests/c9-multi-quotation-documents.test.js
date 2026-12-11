const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const money = require('../commercial-money');
const docs = require('../flow-documents');
const { buildInternalOrdersReport } = require('../internal-orders-report-core');

const id = 'PI-261202-0002';
const quoteUsd = 'COT-261202-0003';
const quoteMxn = 'COT-261202-0002';
const otherQuote = 'COT-261202-0004';
const lines = [
  { id: `LIN-${id}-001`, requisitionId: id, catalog: '1652262', description: 'Reactivo', currency: 'USD', quantityRequested: 1, unitPrice: 842.67 },
  { id: `LIN-${id}-002`, requisitionId: id, catalog: '1652262', description: 'Reactivo', currency: 'MXN', quantityRequested: 1, unitPrice: 18217.3 },
  { id: 'LIN-PI-261202-0003-001', requisitionId: 'PI-261202-0003', catalog: 'OTRO', description: 'Otro producto', currency: 'USD', quantityRequested: 1, unitPrice: 50 }
];
const order = {
  id, quotationId: quoteUsd, quotationIds: [quoteUsd, quoteMxn], client: 'Cliente QA', currency: 'MULTI', status: 'active',
  items: [
    { number: '1652262', name: 'Reactivo', quantity: 1, unitPrice: 842.67, currency: 'USD', taxRate: 16, sources: [{ quotationId: quoteUsd, sourceType: 'quotation' }] },
    { number: '1652262', name: 'Reactivo', quantity: 1, unitPrice: 18217.3, currency: 'MXN', taxRate: 16, sources: [{ quotationId: quoteMxn, sourceType: 'quotation' }] }
  ]
};
const otherOrder = { id: 'PI-261202-0003', quotationId: otherQuote, items: [{ number: 'OTRO', quantity: 1, unitPrice: 50, currency: 'USD', sources: [{ quotationId: otherQuote }] }] };
const requisitions = [{ id, type: 'customer_order', source: 'quotation_client_order', clientOrderId: id, quotationId: quoteUsd, customerName: 'Cliente QA', status: 'confirmed' }, { id: otherOrder.id, clientOrderId: otherOrder.id, quotationId: otherQuote }];
const supplierOrder = { id: 'OCP-261202-0001', supplierName: 'Proveedor QA', currency: 'USD', quotationIds: [quoteUsd, otherQuote], clientOrderIds: [id, otherOrder.id], requisitionIds: [id, otherOrder.id], status: 'confirmed' };
const links = lines.map((line, index) => ({ supplierOrderId: supplierOrder.id, requisitionId: line.requisitionId, orderLineId: line.id, quantity: 1, unitPrice: index === 1 ? 18217.3 : 50, currency: line.currency }));
const remission = { id: 'DELIVERY-QA', folio: 'REM-261202-0003', requisitionId: id, date: '2026-12-02', items: [{ orderLineId: lines[1].id, quantity: 1 }] };

test('C9-05: origen por partida distingue dos cotizaciones del mismo SKU y moneda distinta', () => {
  assert.deepEqual(money.orderQuotationIds(order), [quoteUsd, quoteMxn]);
  assert.deepEqual(money.lineQuotationIds(order, lines[0], lines.slice(0, 2)), [quoteUsd]);
  assert.deepEqual(money.lineQuotationIds(order, lines[1], lines.slice(0, 2)), [quoteMxn]);
  assert.deepEqual(money.lineQuotationIds({ quotationId: quoteUsd }, { id: 'LEGACY' }, []), [quoteUsd]);
  assert.deepEqual(money.lineQuotationIds({ quotationIds: [quoteUsd, quoteMxn] }, { id: 'UNKNOWN' }, []), []);
});

test('C9-05: Reportes conserva ambos folios y atribuye compra y remisión a la partida correcta', () => {
  const state = { 'nexo-commercial-orders': [order, otherOrder], 'nexo-sales-quotations': [{ id: quoteUsd, taxRate: 16 }, { id: quoteMxn, taxRate: 16 }], 'nexo-order-operations-v1': { requisitions, orderLines: lines, supplierOrders: [supplierOrder], supplierOrderLines: links, shipments: [remission] } };
  const record = buildInternalOrdersReport(state, null).records.find(row => row.id === id);
  assert.deepEqual(record.quotationIds, [quoteUsd, quoteMxn]);
  assert.deepEqual(record.products.map(product => product.quotationIds), [[quoteUsd], [quoteMxn]]);
  assert.deepEqual(record.purchaseOrders[0].items.map(item => item.product.quotationIds), [[quoteUsd], [quoteMxn]]);
  assert.deepEqual(record.remissions[0].items[0].product.quotationIds, [quoteMxn]);
  assert.equal(buildInternalOrdersReport(state, null, { query: quoteMxn }).records.some(row => row.id === id), true);
});

test('C9-05: los PDF del pedido, OC y remisión usan el origen de sus partidas', () => {
  const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
  const orders = fs.readFileSync(require.resolve('../orders.js'), 'utf8');
  const payloads = [];
  const flow = { preview: (kind, payload) => { payloads.push({ kind, payload }); }, download: (kind, payload) => { payloads.push({ kind, payload }); } };
  const appContext = vm.createContext({ window: { BioCommercialMoney: money, BioFlowDocs: flow }, commercialOrderFinancialSnapshot: value => value, documentCurrencyProfile: () => ({ currency: 'MULTI', totals: [] }), clients: [], clientMatchesName: () => false, money: value => String(value), roundQuotationMoney: value => value, currencyAmountLabel: String });
  vm.runInContext(app.split(/\r?\n/).find(line => line.startsWith('function downloadCommercialOrderDocument(')), appContext);
  appContext.downloadCommercialOrderDocument(order, true);

  const store = { settings: { defaultTaxRate: 16 }, requisitions, orderLines: lines, supplierOrders: [supplierOrder], supplierOrderLines: links, shipments: [remission] };
  const context = vm.createContext({ core: require('../orders-core'), catalogSuppliers:()=>[], window: { BioCommercialMoney: money, BioFlowDocs: flow, jspdf: { jsPDF() {} } }, store, commercialOrders: () => [order, otherOrder], requestLines: requestId => lines.filter(line => line.requisitionId === requestId), supplierOrderStatusLabel: () => 'Confirmada', financialRequestLines: request => lines.filter(line => line.requisitionId === request.id), documentSupplyContext: () => ({ supplier: 'Proveedor QA', currency: 'MXN' }), dossierMoney: value => String(value), shipmentTypeLabel: () => 'Parcial', notify: message => { throw Error(message); } });
  vm.runInContext(orders.slice(orders.indexOf('  function quotationIdsForRequestLine('), orders.indexOf('  const nextRequisitionFolio', orders.indexOf('  function quotationIdsForRequestLine('))), context);
  context.downloadSupplierOrder(supplierOrder.id, true);
  context.downloadShipmentDocument(remission.id, true);

  const pedido = payloads.find(row => row.kind === 'client_order').payload;
  assert.deepEqual(Array.from(pedido.items, item => item.quotationIds[0]), [quoteUsd, quoteMxn]);
  assert.match(pedido.reference, new RegExp(quoteUsd));
  assert.match(pedido.reference, new RegExp(quoteMxn));
  const oc = payloads.find(row => row.kind === 'supplier_order').payload;
  assert.deepEqual(Array.from(oc.items, item => item.quotationIds[0]), [quoteUsd, quoteMxn, otherQuote]);
  assert.match(oc.reference, new RegExp(quoteMxn));
  const rem = payloads.find(row => row.kind === 'remision').payload;
  assert.deepEqual(Array.from(rem.items[0].quotationIds), [quoteMxn]);
  assert.match(rem.related, new RegExp(quoteMxn));
  assert.doesNotMatch(rem.related, new RegExp(quoteUsd));
});

test('C9-05: el PDF imprime la cotización junto a cada partida', () => {
  class PdfCapture {
    constructor() { this.texts = []; }
    setFillColor() {} rect() {} setTextColor() {} setFont() {} setFontSize() {} roundedRect() {} setDrawColor() {} line() {} addPage() {} setPage() {}
    getNumberOfPages() { return 1; }
    splitTextToSize(value) { return [String(value)]; }
    text(value) { this.texts.push(Array.isArray(value) ? value.join(' ') : String(value)); }
  }
  const pdf = docs.create('client_order', { id, currency: 'MULTI', reference: `Cotizaciones origen ${quoteUsd}, ${quoteMxn}`, items: order.items.map(item => ({ ...item, catalog: item.number, description: item.name, quotationIds: money.itemQuotationIds(item) })) }, PdfCapture);
  assert.ok(pdf.texts.some(value => value.includes(`Cotización origen: ${quoteUsd}`)));
  assert.ok(pdf.texts.some(value => value.includes(`Cotización origen: ${quoteMxn}`)));
});
