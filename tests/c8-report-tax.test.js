const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const XLSX = require('xlsx-js-style');
const core = require('../internal-orders-report-core');
const { createTestDatabase } = require('./helpers/postgres');
const { importSnapshot, readStateKeys } = require('../server/db');
const { setupAdministrator } = require('../server/auth');
const { createApp } = require('../server/server');

function historicalFixture() {
  const prices = [50.07, 311.89, 129.78];
  const items = prices.map((unitPrice, i) => ({ sku: `SKU-${i}`, quantity: 1, unitPrice, currency: 'CAD', taxRate: 16 }));
  return {
    'nexo-sales-quotations': [{ id: 'COT-261027-0002', taxRate: 0, currency: 'CAD', total: 491.74, items: prices.map((unitPrice, i) => ({ sku: `SKU-${i}`, quantity: 1, unitPrice, currency: 'CAD' })) }],
    'nexo-commercial-orders': [{ id: 'PI-261102-0003', quotationId: 'COT-261027-0002', currency: 'CAD', subtotal: 491.74, taxAmount: 78.67, total: 570.41, taxRate: 16, items }],
    'nexo-clients': [],
    'nexo-order-operations-v1': { requisitions: [{ id: 'PI-261102-0003', type: 'customer_order', customerName: 'QA' }], orderLines: prices.map((unitPrice, i) => ({ id: `L-${i}`, requisitionId: 'PI-261102-0003', catalog: `SKU-${i}`, quantityRequested: 1, unitPrice, taxRate: 16, currency: 'CAD' })) }
  };
}

function reportUI(state, { lazyExcel = false } = {}) {
  const elements = new Map(), notices = [];
  const $ = selector => { if (!elements.has(selector)) elements.set(selector, { value: selector === '#internalOrdersPeriod' ? 'all' : '', dataset: {}, textContent: '', innerHTML: '', setAttribute() {}, removeAttribute() {} }); return elements.get(selector); };
  let workbook;
  const excel = { ...XLSX, writeFile(book) { workbook = XLSX.read(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' }); } };
  const window = { __BIO_TRAINING__: true, BioInternalOrdersReport: core, BioDeliveryPresentation: require('../delivery-presentation'), XLSX: lazyExcel ? undefined : excel, showToast: text => notices.push(text), lucide: { createIcons() {} } };
  window.location = { hash: '#reportes' };
  const context = vm.createContext({ window, document: { querySelector: $, addEventListener() {} }, localStorage: { getItem: key => state[key] == null ? null : JSON.stringify(state[key]) }, URLSearchParams, XLSX: lazyExcel ? undefined : excel, fetch() { throw Error('El reporte de Pruebas no debe generar consultas de red.'); } });
  window.BioLibraries = { async excel() { window.XLSX = excel; context.XLSX = excel; } };
  const source = fs.readFileSync(require.resolve('../reports.js'), 'utf8');
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, 'window.__testReport = { reportData, exportReport, render, refreshOnEntry, setLatest: body => { latest = body; } };})();'), context);
  return { api: window.__testReport, elements, notices, workbook: () => workbook };
}

function sheetRows(book, name) {
  const rows = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1 });
  const headerIndex = rows.findIndex(row => row.includes('Pedido Interno'));
  assert.ok(headerIndex >= 0);
  return rows.slice(headerIndex + 1).filter(row => row.length).map(row => Object.fromEntries(rows[headerIndex].map((key, i) => [key, row[i]])));
}

test('C8-08: pantalla y Excel excluyen la unidad cancelada y prorratean el descuento',async()=>{
  const id='PI-261123-0001',lineId=`LIN-${id}-001`,state={
    'nexo-commercial-orders':[{id,quotationId:'COT-QA',currency:'MXN',total:5522.62,items:[{sku:'1610718',quantity:3,unitPrice:1763.29,discount:10,discountTotal:528.99,taxRate:16,currency:'MXN'}]}],
    'nexo-sales-quotations':[{id:'COT-QA',taxRate:16}],
    'nexo-order-operations-v1':{requisitions:[{id,type:'customer_order'}],orderLines:[{id:lineId,requisitionId:id,catalog:'1610718',quantityRequested:3,quantityCancelled:1,quantityDelivered:2}],shipments:[{id:'S',folio:'REM-QA',requisitionId:id,items:[{orderLineId:lineId,quantity:2}]}]}
  },before=JSON.stringify(state),ui=reportUI(state),report=await ui.api.reportData(),record=report.records[0];
  assert.equal(record.amount,3681.75);assert.equal(record.requested,2);assert.equal(record.products[0].subtotal,3526.58);assert.equal(record.products[0].discountTotal,352.66);
  await ui.api.exportReport();
  for(const sheet of ['Resumen pedidos','Detalle productos']){
    const row=sheetRows(ui.workbook(),sheet)[0];assert.equal(row.Subtotal,3526.58);assert.equal(row.Descuento,352.66);assert.equal(row.IVA,507.83);assert.equal(row.Total,3681.75);
  }
  const row=sheetRows(ui.workbook(),'Detalle productos')[0];assert.equal(row['Cantidad solicitada'],2);assert.equal(row['Precio unitario'],1763.29);
  assert.equal(JSON.stringify(state),before);
});

test('C8-10: Remisiones usa el avance acumulado y la cantidad vigente, conservando el tipo histórico',async()=>{
  const state=historicalFixture(),operations=state['nexo-order-operations-v1'],line=operations.orderLines[0],request=operations.requisitions[0];
  state['nexo-commercial-orders'][0].items=state['nexo-commercial-orders'][0].items.slice(0,1);
  state['nexo-commercial-orders'][0].items[0].quantity=3;operations.orderLines=[{...line,quantityRequested:3,quantityCancelled:1}];
  operations.shipments=[{id:'LAST',folio:'REM-COMPLETA',requisitionId:request.id,type:'partial',deliveredAt:'2026-11-30T16:00:00Z',items:[{orderLineId:line.id,quantity:1}]},{id:'FIRST',folio:'REM-PARCIAL',requisitionId:request.id,type:'total',deliveredAt:'2026-11-30T15:00:00Z',items:[{orderLineId:line.id,quantity:1}]}];
  const before=JSON.stringify(state),ui=reportUI(state),record=(await ui.api.reportData()).records[0];
  assert.equal(record.deliveryStatus,'complete');assert.equal(record.remissions.find(row=>row.id==='REM-COMPLETA').status,'partial');
  assert.equal(record.remissions.find(row=>row.id==='REM-COMPLETA').deliveryStatus,'complete');
  assert.equal(record.remissions.find(row=>row.id==='REM-PARCIAL').deliveryStatus,'partial');
  await ui.api.exportReport();const rows=sheetRows(ui.workbook(),'Remisiones');
  assert.equal(rows.find(row=>row.Remisión==='REM-COMPLETA')['Estado remisión'],'Entrega completa');assert.equal(rows.find(row=>row.Remisión==='REM-PARCIAL')['Estado remisión'],'Entrega parcial');assert.equal(JSON.stringify(state),before);
});

test('C8-10: las filas por moneda suman las unidades reales y los pedidos activos no usan la etiqueta de OC',async()=>{
  const id='PI-MIX',state={'nexo-commercial-orders':[{id,status:'active',items:[{sku:'MX',quantity:2,unitPrice:100,currency:'MXN',taxRate:16},{sku:'US',quantity:3,unitPrice:10,currency:'USD',taxRate:0}]}],
    'nexo-order-operations-v1':{requisitions:[{id,type:'customer_order',status:'purchasing'}],orderLines:[{id:`LIN-${id}-001`,requisitionId:id,catalog:'MX',quantityRequested:2,currency:'USD'},{id:`LIN-${id}-002`,requisitionId:id,catalog:'US',quantityRequested:3,quantityCancelled:1,currency:'USD'}],shipments:[{id:'S',folio:'REM-QA',requisitionId:id,type:'partial',items:[{orderLineId:`LIN-${id}-001`,quantity:1},{orderLineId:`LIN-${id}-002`,quantity:2}]}],supplierOrders:[{id:'OC-QA',status:'confirmed'}],supplierOrderLines:[{supplierOrderId:'OC-QA',orderLineId:`LIN-${id}-001`,quantity:2,unitPrice:5,currency:'USD'}]}};
  const before=JSON.stringify(state),ui=reportUI(state),record=(await ui.api.reportData()).records[0];await ui.api.exportReport();
  const rows=sheetRows(ui.workbook(),'Resumen pedidos');assert.equal(rows.length,2);
  for(const [column,key]of [['Unidades solicitadas','requested'],['Unidades entregadas','delivered'],['Unidades pendientes','pending']])assert.equal(rows.reduce((sum,row)=>sum+row[column],0),record[key]);
  assert.deepEqual(rows.map(row=>[row.Moneda,row['Unidades solicitadas'],row['Unidades entregadas'],row['Unidades pendientes'],row['Cantidad Productos']]),[['MXN',2,1,1,1],['USD',2,2,0,1]]);
  assert.ok(rows.every(row=>row['Estado Pedido']==='Activa'));assert.equal(sheetRows(ui.workbook(),'OC proveedores')[0]['Estado OC'],'Confirmada');assert.equal(JSON.stringify(state),before);
});

test('C9-05: Excel identifica la cotización de cada moneda, compra y remisión',async()=>{
  const id='PI-261202-0002',usd='COT-261202-0003',mxn='COT-261202-0002',lineUsd=`LIN-${id}-001`,lineMxn=`LIN-${id}-002`;
  const state={
    'nexo-commercial-orders':[{id,quotationId:usd,quotationIds:[usd,mxn],status:'active',currency:'MULTI',items:[
      {sku:'1652262',quantity:1,unitPrice:842.67,currency:'USD',taxRate:16,sources:[{quotationId:usd}]},
      {sku:'1652262',quantity:1,unitPrice:18217.3,currency:'MXN',taxRate:16,sources:[{quotationId:mxn}]}
    ]}],
    'nexo-sales-quotations':[{id:usd,taxRate:16},{id:mxn,taxRate:16}],
    'nexo-order-operations-v1':{
      requisitions:[{id,type:'customer_order',source:'quotation_client_order',clientOrderId:id,quotationId:usd,status:'confirmed'}],
      orderLines:[{id:lineUsd,requisitionId:id,catalog:'1652262',description:'Reactivo USD',quantityRequested:1,currency:'USD'},{id:lineMxn,requisitionId:id,catalog:'1652262',description:'Reactivo MXN',quantityRequested:1,currency:'MXN'}],
      supplierOrders:[{id:'OCP-261202-0001',status:'confirmed',currency:'USD'}],
      supplierOrderLines:[{supplierOrderId:'OCP-261202-0001',requisitionId:id,orderLineId:lineUsd,quantity:1,unitPrice:100,currency:'USD'},{supplierOrderId:'OCP-261202-0001',requisitionId:id,orderLineId:lineMxn,quantity:1,unitPrice:100,currency:'MXN'}],
      shipments:[{id:'S',folio:'REM-261202-0003',requisitionId:id,items:[{orderLineId:lineMxn,quantity:1}]}]
    }
  };
  const ui=reportUI(state),record=(await ui.api.reportData()).records[0];ui.api.setLatest({records:[record],summary:{},pagination:{page:1,pages:1,total:1}});ui.api.render();
  assert.match(ui.elements.get('#internalOrdersList').innerHTML,new RegExp(mxn));
  await ui.api.exportReport();
  const summary=sheetRows(ui.workbook(),'Resumen pedidos');
  assert.deepEqual(summary.map(row=>[row.Moneda,row['Cotización origen']]),[['USD',usd],['MXN',mxn]]);
  assert.deepEqual(sheetRows(ui.workbook(),'Detalle productos').map(row=>row['Cotización origen']),[usd,mxn]);
  assert.deepEqual(sheetRows(ui.workbook(),'OC proveedores').map(row=>row['Cotización origen']),[usd,mxn]);
  assert.equal(sheetRows(ui.workbook(),'Remisiones')[0]['Cotización origen'],mxn);
});

test('C8-01: la ruta real de Pruebas incluye el IVA de origen en pantalla y ambas hojas del Excel', async () => {
  const state = historicalFixture(), before = JSON.stringify(state), ui = reportUI(state);
  const report = await ui.api.reportData();
  assert.equal(report.records[0].amount, 491.74);
  assert.equal(report.records[0].financialTotals[0].taxAmount, 0);
  ui.api.setLatest(report); ui.api.render();
  assert.match(ui.elements.get('#internalOrdersList').innerHTML, /491\.74/);
  assert.doesNotMatch(ui.elements.get('#internalOrdersList').innerHTML, /570\.41/);
  assert.match(ui.elements.get('#internalOrdersList').innerHTML, /Subtotal.*491\.74.*Descuento.*0\.00.*IVA.*0\.00.*Total.*491\.74/);
  await ui.api.exportReport();
  const book = ui.workbook(); assert.ok(book, ui.notices.join(' | '));
  const summary = sheetRows(book, 'Resumen pedidos')[0];
  assert.equal(summary.Moneda, 'CAD'); assert.equal(summary.Subtotal, 491.74); assert.equal(summary.IVA, 0); assert.equal(summary.Total, 491.74);
  const products = sheetRows(book, 'Detalle productos');
  assert.deepEqual(products.map(row => row.Subtotal), [50.07, 311.89, 129.78]);
  assert.ok(products.every(row => row.IVA === 0 && row.Total === row.Subtotal));
  assert.equal(JSON.stringify(state), before);
});

test('C8-01: volver a Reportes incorpora el pedido CAD nuevo sin recargar ni consultar la red en Pruebas', async () => {
  const state = historicalFixture(), ui = reportUI(state);
  await ui.api.refreshOnEntry();
  assert.equal(ui.elements.get('#internalOrdersCount').textContent,'1 pedido');
  state['nexo-commercial-orders'].push({id:'PI-CAD-NUEVO',currency:'CAD',taxRate:16,items:[{quantity:1,unitPrice:100,currency:'CAD'}]});
  state['nexo-order-operations-v1'].requisitions.push({id:'PI-CAD-NUEVO',type:'customer_order'});
  state['nexo-order-operations-v1'].orderLines.push({id:'CAD-L',requisitionId:'PI-CAD-NUEVO',quantityRequested:1,currency:'CAD'});
  await ui.api.refreshOnEntry();
  assert.equal(ui.elements.get('#internalOrdersCount').textContent,'2 pedidos');
  assert.match(ui.elements.get('#internalOrdersList').innerHTML,/PI-CAD-NUEVO[\s\S]*IVA.*16\.00.*Total.*116\.00/);
});

test('C8-01: espera al generador de Excel y recalcula totales antiguos igual que el pedido y PDF', async () => {
  const state = historicalFixture();
  const order = state['nexo-commercial-orders'][0];
  order.items = [{ sku:'ANTIGUO', quantity:2, unitPrice:667.483, currency:'MXN', taxRate:16 }];
  order.currency = 'MXN'; order.total = 1548.57;
  state['nexo-sales-quotations'][0].currency = 'MXN'; state['nexo-sales-quotations'][0].taxRate = 16;
  state['nexo-order-operations-v1'].orderLines = [{id:'L',requisitionId:order.id,catalog:'ANTIGUO',quantityRequested:2,currency:'MXN'}];
  const before = JSON.stringify(state), ui = reportUI(state, {lazyExcel:true});
  const canonical = require('../commercial-money').snapshot(order, state['nexo-sales-quotations']);
  const record = (await ui.api.reportData()).records[0];
  assert.equal(record.amount, canonical.total);
  assert.equal(record.amount,1548.55);
  await ui.api.exportReport();
  for (const sheet of ['Resumen pedidos','Detalle productos']) {
    const row = sheetRows(ui.workbook(),sheet)[0];
    assert.equal(row.Subtotal,1334.96); assert.equal(row.IVA,213.59); assert.equal(row.Total,1548.55);
  }
  assert.equal(JSON.stringify(state),before);
});

test('C8-01: los filtros combinados limitan pantalla y Excel al pedido y cliente solicitados', async () => {
  const state = historicalFixture();
  state['nexo-order-operations-v1'].requisitions.push({ id: 'PI-OTRO', type: 'customer_order', customerName: 'Otro cliente', responsible: 'Administrador' });
  state['nexo-commercial-orders'].push({id:'PI-OTRO',ownerName:'Otra persona'});
  const ui = reportUI(state);
  await ui.api.reportData();
  ui.elements.get('#internalOrdersOrder').value = 'PI-261102-0003';
  assert.equal((await ui.api.reportData()).records.length, 1);
  await ui.api.exportReport();
  assert.deepEqual(sheetRows(ui.workbook(), 'Resumen pedidos').map(row => row['Pedido Interno']), ['PI-261102-0003']);
  ui.elements.get('#internalOrdersClient').value = 'Otro cliente';
  assert.equal((await ui.api.reportData()).records.length, 0);
  assert.equal(core.buildInternalOrdersReport(state, null, { seller: 'Otra persona' }).records[0].id, 'PI-OTRO');
  assert.equal(core.buildInternalOrdersReport(state, null, { supplierOrder: 'NO-EXISTE' }).records.length, 0);
});

test('C8-01: conserva IVA 16% y la separación de monedas en los demás pedidos', async () => {
  const state = historicalFixture();
  state['nexo-sales-quotations'].push({ id: 'Q-MULTI', taxRate: 16, items: [] });
  state['nexo-commercial-orders'].push({ id: 'PI-MULTI', quotationId: 'Q-MULTI', items: [{ sku: 'MX', quantity: 1, unitPrice: 100, currency: 'MXN' }, { sku: 'US', quantity: 1, unitPrice: 10, currency: 'USD' }] });
  state['nexo-order-operations-v1'].requisitions.push({ id: 'PI-MULTI', type: 'customer_order' });
  state['nexo-order-operations-v1'].orderLines.push(...['MXN', 'USD'].map((currency, i) => ({ id: `M${i}`, requisitionId: 'PI-MULTI', quantityRequested: 1, currency })));
  const report = await reportUI(state).api.reportData();
  const multi = report.records.find(record => record.id === 'PI-MULTI');
  assert.equal(multi.currency, 'MULTI');
  assert.deepEqual(multi.financialTotals.map(row => [row.currency, row.taxAmount, row.total]), [['MXN', 16, 116], ['USD', 1.6, 11.6]]);
});

test('C8-03: Reportes y Excel atribuyen la venta al vendedor y separan al usuario que registró el pedido',async()=>{
  const state=historicalFixture(),order=state['nexo-commercial-orders'][0];
  Object.assign(order,{clientId:'C1',seller:'Administrador QA',createdBy:'Administrador QA'});
  state['nexo-clients']=[{id:'C1',name:'Cliente QA',ownerId:'V1',ownerName:'Vendedor QA',ownerSellerNumber:'V-001'}];
  state['nexo-access-v1']={users:[{id:'V1',name:'Vendedor QA',sellerNumber:'V-001',role:'seller',status:'active'}]};
  state['nexo-order-operations-v1'].requisitions[0].responsible='Administrador QA';
  const before=JSON.stringify(state),ui=reportUI(state),record=(await ui.api.reportData()).records[0];
  assert.equal(record.seller,'V-001 · Vendedor QA');assert.equal(record.createdBy,'Administrador QA');
  await ui.api.exportReport();const row=sheetRows(ui.workbook(),'Resumen pedidos')[0];
  assert.equal(row.Vendedor,'V-001 · Vendedor QA');assert.equal(row['Registrado por'],'Administrador QA');
  assert.equal(row.Total,491.74);assert.equal(JSON.stringify(state),before);
});

test('C8-01: la API de Operativo respeta el IVA de origen sin consultar catálogos masivos', async () => {
  const db = await createTestDatabase(); let server;
  try {
    const state = historicalFixture();
    state['nexo-access-v1'] = { users: [{ id: 'USR-QA', name: 'QA', email: 'c8@example.test', role: 'administrator', status: 'active' }] };
    await importSnapshot(db, state);
    const session = await setupAdministrator(db, 'c8@example.test', 'Fixture-C8-only!123');
    server = await createApp({ db }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const queries = [], query = db.query.bind(db);
    db.query = (...args) => { queries.push(String(args[0])); return query(...args); };
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/reports/internal-orders?export=all`, { headers: { Cookie: `bio_session=${session.token}` } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.records[0].amount, 491.74); assert.equal(body.records[0].financialTotals[0].taxAmount, 0);
    assert.ok(queries.some(sql => sql.includes('SELECT state_key,payload_json FROM app_state WHERE state_key IN')));
    assert.ok(!queries.some(sql => sql.includes('SELECT state_key,payload_json FROM app_state WHERE state_key NOT LIKE')));
    assert.equal((await readStateKeys(db, ['nexo-commercial-orders']))['nexo-commercial-orders'][0].total, 570.41);
  } finally { if (server) await new Promise(resolve => server.close(resolve)); await db.end(); }
});
