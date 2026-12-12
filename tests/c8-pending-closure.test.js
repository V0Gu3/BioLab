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
test('cierre C8: preparar un documento no regenera los iconos de otros paneles',()=>{
 const preview=fs.readFileSync(require.resolve('../document-preview.js'),'utf8'),calls=[],marked=new Set();
 const icon={attrs:{'data-lucide':'download'},getAttribute(k){return this.attrs[k]},setAttribute(k,v){this.attrs[k]=v;marked.add(this)},removeAttribute(k){delete this.attrs[k];marked.delete(this)}};
 const button={dataset:{},matches:s=>s.includes('.download-record'),querySelector:()=>icon,querySelectorAll:()=>[icon],getAttribute:()=>null};
 const document={querySelectorAll:()=>[...marked]};
 const c=vm.createContext({root:{document,lucide:{createIcons:options=>calls.push(options)}}});
 vm.runInContext(preview.slice(preview.indexOf('  function enhance('),preview.indexOf("  root.document.addEventListener('click'")),c);
 const subtree={querySelectorAll:()=>[button]};c.enhance(subtree);c.enhance(subtree);
 assert.equal(calls.length,1);assert.equal(calls[0].nameAttr,'data-bio-preview-icon');assert.equal(marked.size,0);assert.equal(button.dataset.previewEnhanced,'true');
});
test('OC a proveedor: la vista previa conserva el botón de solo ojo y su ayuda diferida',()=>{
 const preview=fs.readFileSync(require.resolve('../document-preview.js'),'utf8'),marked=new Set();
 const icon={attrs:{'data-lucide':'eye'},getAttribute(key){return this.attrs[key]},setAttribute(key,value){this.attrs[key]=value;marked.add(this)},removeAttribute(key){delete this.attrs[key];marked.delete(this)}};
 const button={dataset:{tooltip:'Ver PDF'},innerHTML:'<i data-lucide="eye"></i>',title:'',matches:selector=>selector.includes('[data-download-supplier-order]'),getAttribute:()=> 'Ver PDF de OCP-1',setAttribute(){},removeAttribute(key){if(key==='title')this.title=''},querySelector:()=>icon,querySelectorAll:()=>[icon]};
 const document={querySelectorAll:()=>[...marked]},context=vm.createContext({root:{document,lucide:{createIcons(){}}}});
 vm.runInContext(preview.slice(preview.indexOf('  function enhance('),preview.indexOf("  root.document.addEventListener('click'")),context);
 context.enhance({querySelectorAll:()=>[button]});
 assert.equal(button.innerHTML,'<i data-lucide="eye"></i>');assert.equal(button.dataset.tooltip,'Ver PDF');assert.equal(button.title,'');
});
test('cierre C8: sólo una recepción individual con permiso administrativo admite excedente en el formulario',()=>{
 const start=source.indexOf('  function setReceiptExcessLimit('),end=source.indexOf('  const toggleReceiptFields',start);let cleared=0;
 const c=vm.createContext({window:{BioFormValidation:{clearFieldError:()=>cleared++}}});vm.runInContext(source.slice(start,end),c);
 for(const options of [{receipt:false,totalReceipt:false,override:true,administrator:true},{receipt:true,totalReceipt:true,override:true,administrator:true},{receipt:true,totalReceipt:false,override:false,administrator:true},{receipt:true,totalReceipt:false,override:true,administrator:false}]){const field={max:'1',removeAttribute(){delete this.max}};c.setReceiptExcessLimit(field,options);assert.equal(field.max,'1')}
 const field={max:'1',value:'2',removeAttribute(){delete this.max}};c.setReceiptExcessLimit(field,{receipt:true,totalReceipt:false,override:true,administrator:true});assert.equal(field.max,undefined);assert.equal(field.value,'2');assert.equal(cleared,1);
});
test('cierre C8: el excedente queda libre y una salida nunca descuenta el compromiso de otro pedido',()=>{
 const start=source.indexOf('  const committedReceiptsByWarehouse ='),end=source.indexOf('  const warehousePlan =',start),c=vm.createContext({core});vm.runInContext(source.slice(start,end)+'this.commitments=committedReceiptsByWarehouse;',c);
 const store=core.createEmptyStore();store.requisitions=[{id:'A',type:'customer_order'},{id:'B',type:'customer_order'}];store.orderLines=[{id:'LA',requisitionId:'A',productId:1,quantityRequested:1,quantityDelivered:0},{id:'LB',requisitionId:'B',productId:1,quantityRequested:1,quantityDelivered:0}];
 store.receipts=[{warehouseId:'1',items:[{orderLineId:'LA',quantityAccepted:2},{orderLineId:'LB',quantityAccepted:1}]}];assert.equal(c.commitments(store,1)['1'],2);
 store.orderLines[0].quantityDelivered=1;store.inventoryMovements=[{type:'exit',productId:1,orderLineId:'LA',warehouseId:'1',quantity:1,purchasedQuantityUsed:1}];assert.equal(c.commitments(store,1)['1'],1);
 store.inventoryMovements[0].quantity=2;store.inventoryMovements[0].purchasedQuantityUsed=2;assert.equal(c.commitments(store,1)['1'],1);
 store.orderLines[1].quantityCancelled=1;assert.equal(c.commitments(store,1)['1'],0);
});
test('cierre C8: entrar por el menú y descargar después de redibujar el botón usan los últimos datos, sin consultas en Pruebas',async()=>{
 const report=fs.readFileSync(require.resolve('../reports.js'),'utf8'),events={},elements=new Map(),state={'nexo-commercial-orders':[],'nexo-order-operations-v1':{requisitions:[],orderLines:[]}};
 const $=s=>{if(!elements.has(s))elements.set(s,{value:s==='#internalOrdersPeriod'?'all':'',dataset:{},setAttribute(){},removeAttribute(){}});return elements.get(s)};
 const c=vm.createContext({document:{querySelector:$,addEventListener:(name,fn)=>events[name]=fn},window:{__BIO_TRAINING__:true,BioInternalOrdersReport:require('../internal-orders-report-core'),BioDeliveryPresentation:require('../delivery-presentation'),lucide:{createIcons(){}},XLSX:{utils:{book_new:()=>({}),book_append_sheet(){},json_to_sheet:()=>({}),encode_col:()=> 'A'},writeFile:()=>{c.downloaded=true}}},localStorage:{getItem:k=>JSON.stringify(state[k]??null)},URLSearchParams,fetch:()=>{throw Error('No debe consultar la red')}});
 c.XLSX={...require('xlsx-js-style'),writeFile:()=>{c.downloaded=true}};c.window.XLSX=c.XLSX;vm.runInContext(report,c);state['nexo-commercial-orders'].push({id:'PI-QA',currency:'USD',items:[{quantity:1,unitPrice:10,currency:'USD'}]});state['nexo-order-operations-v1'].requisitions.push({id:'PI-QA',type:'customer_order'});state['nexo-order-operations-v1'].orderLines.push({id:'L',requisitionId:'PI-QA',quantityRequested:1});
 await events.click({target:{closest:s=>s.includes('data-view')?{}:null}});assert.equal(elements.get('#internalOrdersCount').textContent,'1 pedido');
 // El mismo evento delegado sirve para un botón nuevo; no depende del nodo inicial.
 let prevented=false;await events.click({target:{closest:s=>s==='#internalOrdersExport'?{}:null},preventDefault(){prevented=true}});assert.equal(prevented,true);assert.equal(c.downloaded,true);
});
