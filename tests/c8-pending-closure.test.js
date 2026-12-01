const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),core=require('../orders-core');
const source=fs.readFileSync(require.resolve('../orders.js'),'utf8');
function purchasing(){
 let store=core.createEmptyStore(),writes=0;
 const product={id:1,supplierId:'S1',price:10,priceCurrency:'USD'},context=vm.createContext({store,core,actor:{name:'QA'},catalogProducts:()=>[product],catalogSuppliers:()=>[{id:'S1',name:'QA proveedor'}],catalogRelations:()=>[],reconcileInventoryReservations:()=>false,localDateKey:()=> '2026-12-01',supplierOrderFolio:next=>`OCP-QA-${next.supplierOrders.length+1}`,saveStore:next=>{context.store=next;store=next;writes++;return true}});
 vm.runInContext(source.slice(source.indexOf('  function syncSupplierPurchaseOrders('),source.indexOf('  function ',source.indexOf('  function syncSupplierPurchaseOrders(')+12)),context);
 const add=(id,fields={})=>{store.requisitions.push({id,clientOrderId:id,source:'quotation_client_order',clientOrderStatus:'active'});store.orderLines.push({id:`L-${id}`,requisitionId:id,productId:1,quantityRequested:2,quantityCancelled:0,reservedQuantity:0,quantityPurchased:0,...fields})};
 return {context,add,store:()=>store,writes:()=>writes};
}
test('cierre C8: pedidos sucesivos compatibles amplían una propuesta del día, con asignaciones y auditoría separadas',()=>{
 const h=purchasing();h.add('PI-A');h.context.syncSupplierPurchaseOrders();const id=h.store().supplierOrders[0].id;
 h.add('PI-B');h.context.syncSupplierPurchaseOrders();const order=h.store().supplierOrders[0];
 assert.equal(h.store().supplierOrders.length,1);assert.equal(order.id,id);assert.equal(order.total,40);assert.equal(order.version,2);assert.equal(order.consolidated,true);assert.deepEqual(Array.from(order.requisitionIds),['PI-A','PI-B']);
 assert.equal(new Set(h.store().supplierOrderLines.map(row=>row.id)).size,2);assert.equal(h.store().supplierOrderLines[0].requisitionId,'PI-A');assert.equal(h.store().auditLog.at(-1).action,'purchase_proposal_extended');
 const before=h.writes();h.context.syncSupplierPurchaseOrders();assert.equal(h.writes(),before);
});
test('cierre C8: no altera OC autorizadas ni propuestas históricas o de otro destino',()=>{
 for(const variant of ['confirmed','historical','warehouse']){
  const h=purchasing();h.add('PI-A');h.context.syncSupplierPurchaseOrders();const order=h.store().supplierOrders[0];
  if(variant==='confirmed'){order.status='confirmed';order.locked=true;order.confirmedAt='2026-12-01T15:00:00Z'}
  if(variant==='historical')order.createdAt='2026-11-30';
  const before=JSON.stringify(order);h.add('PI-B',variant==='warehouse'?{deliveryWarehouse:'2'}:{});h.context.syncSupplierPurchaseOrders();
  assert.equal(h.store().supplierOrders.length,2);assert.equal(JSON.stringify(h.store().supplierOrders.find(row=>row.id===order.id)),before);
 }
});
test('cierre C8: el ajuste de texto agrupa cambios y evita recorrer de nuevo toda la página',()=>{
 const theme=fs.readFileSync(require.resolve('../theme.js'),'utf8'),frames=[];let callback,fullScans=0;
 const old={dataset:{bioBaseFontSize:'12'},style:{},matches:()=>true,childNodes:[]},main={dataset:{},style:{},childNodes:[],querySelectorAll:()=>{fullScans++;return [old]}};
 const element={nodeType:1,parentElement:main,dataset:{},style:{},childNodes:[],matches:()=>true,querySelectorAll:()=>[]};
 const c=vm.createContext({document:{querySelector:()=>main},root:{getComputedStyle:()=>({fontSize:'12px'}),requestAnimationFrame:fn=>frames.push(fn)},state:{fontScale:1.1},CONTENT_TEXT_BASE:1,MutationObserver:class{constructor(fn){callback=fn}observe(){}}});
 vm.runInContext('let textObserver=null;'+theme.slice(theme.indexOf('  function scaleContentText('),theme.indexOf('  function apply(',theme.indexOf('  function scaleContentText('))),c);c.observeContentText();const initial=fullScans;
 callback([{addedNodes:[element]}]);callback([{addedNodes:[element]}]);assert.equal(frames.length,1);frames[0]();assert.equal(fullScans,initial);assert.equal(element.style.fontSize,'13.2px');
});
