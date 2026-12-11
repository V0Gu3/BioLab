const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const core=require('../orders-core');
const {buildInternalOrdersReport}=require('../internal-orders-report-core');

const source=fs.readFileSync(require.resolve('../orders.js'),'utf8');

test('C10-02: Seguimiento ofrece completar la compra pendiente y deja de ofrecerla al crear la nueva OC',()=>{
  const store=core.createEmptyStore();
  store.requisitions=[{id:'PI-261207-0001',type:'customer_order',status:'active'}];
  store.orderLines=[{id:'L-QA',requisitionId:'PI-261207-0001',productId:'1652262',catalog:'1652262',unit:'ud.',quantityRequested:2,quantityPurchased:2,quantityReceived:1,quantityDelivered:0}];
  store.supplierOrders=[{id:'OCP-261207-0001',supplierId:'S-ORIGINAL',supplierName:'ABALAT BIORAD',status:'partially_received'}];
  store.supplierOrderLines=[{id:'SOL-ORIGINAL',supplierOrderId:'OCP-261207-0001',requisitionId:'PI-261207-0001',orderLineId:'L-QA',quantity:2,unitPrice:100}];
  store.receipts=[{id:'REC-QA',requisitionId:'PI-261207-0001',supplierOrderId:'OCP-261207-0001',receivedAt:'2026-12-07T15:00:00Z',items:[{orderLineId:'L-QA',quantity:2,quantityAccepted:1,quantityRejected:1}],shortage:{quantity:1,resolution:'other_supplier',notes:'Proveedor original no surtirá la unidad',status:'open'}}];
  const start=source.indexOf('  function pendingSupplierChange(requestId) {'),end=source.indexOf('  function openQuickReceipt(',start);
  const panel={innerHTML:''},context=vm.createContext({store,core,q:()=>panel,can:()=>true,canManageSupplierOrders:()=>true,escapeHtml:String});
  vm.runInContext(`${source.slice(start,end)}\nglobalThis.pending=pendingSupplierChange;globalThis.renderPanel=renderTrackingQuickPanel`,context);
  assert.equal(context.pending('PI-261207-0001').quantity,1);
  const record={request:store.requisitions[0],progress:{purchased:2,purchaseRequired:2,received:1,delivered:0,requested:2,lines:[{}]},stage:{id:'receive',label:'Pendiente de recibir',next:'Registrar recepción'}};
  context.renderPanel(record);
  assert.match(panel.innerHTML,/1 unidad por comprar con otro proveedor/);
  assert.match(panel.innerHTML,/Crear propuesta de compra/);

  store.supplierOrderLines[0].quantity=3;
  assert.equal(context.pending('PI-261207-0001').quantity,1);
  store.orderLines[0].reservedQuantity=1;
  context.renderPanel(record);
  assert.doesNotMatch(panel.innerHTML,/Crear propuesta de compra/);
  store.supplierOrderLines[0].quantity=2;
  store.orderLines[0].reservedQuantity=0;

  const result=core.resolveReceiptShortage(store,{receiptId:'REC-QA',lineId:'L-QA',mode:'other_supplier',reason:'Proveedor original no surtirá la unidad',actor:'QA',at:'2026-12-08T15:00:00Z',supplier:{id:'S-ALTERNO',name:'Proveedor alterno',active:true},unitPrice:120,currency:'MXN',supplierSku:'MICRO-ALT',newSupplierOrderId:'OCP-261208-0001',proof:{reference:'COT-PROV-ALT',evidence:[{name:'cotizacion.pdf',id:'EVID-QA'}]}});
  assert.equal(result.store.supplierOrders.find(order=>order.id==='OCP-261207-0001').status,'received');
  assert.equal(result.store.supplierOrders.find(order=>order.id==='OCP-261208-0001').status,'draft');
  assert.equal(result.store.supplierOrderLines.find(link=>link.id==='SOL-ORIGINAL').quantityCancelled,1);
  assert.equal(result.store.orderLines[0].quantityPurchased,1);
  assert.equal(result.store.auditLog.at(-1).action,'shortage_supplier_changed');
  const report=buildInternalOrdersReport({'nexo-order-operations-v1':result.store,'nexo-commercial-orders':[{id:'PI-261207-0001',client:'Cliente QA'}]}, {id:'QA',role:'administrator'}).records[0];
  assert.deepEqual(report.purchaseOrders.map(order=>[order.id,order.status,order.items[0].quantity]),[['OCP-261207-0001','received',1],['OCP-261208-0001','draft',1]]);
  assert.equal(report.products[0].purchased,1);
  context.store=result.store;
  assert.equal(context.pending('PI-261207-0001'),null);
});
