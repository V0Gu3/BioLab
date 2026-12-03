const test=require('node:test'),assert=require('node:assert/strict');
const {createTestDatabase}=require('./helpers/postgres'),current=require('../server/db');
const tables=['products','clients','suppliers','product_supplier_relations','price_catalog_entries','movements','price_loads','quotations','quotation_items','client_orders','client_order_items','internal_order_quotations','internal_order_item_sources','requisitions','order_lines','supplier_orders','supplier_order_lines','supplier_invoices','receipts','customer_invoices','shipments','documents','audit_events','fx_records','users'];
function fixture(count=1000){return{
 'nexo-products':Array.from({length:count},(_,i)=>({id:i+1,number:'QA-'+i,sku:'SKU-'+i,name:'Producto QA '+i,description:'.'.repeat(600),a1:i%3,a2:1,price:10,currency:'USD'})),
 'nexo-suppliers':[{id:'S',name:'Proveedor QA'}], 'nexo-clients':[{id:'C',name:'Cliente QA'}],
 'nexo-sales-quotations':[{id:'Q',clientId:'C',client:'Cliente QA',status:'sent',currency:'USD',total:11.6,items:[{productId:1,name:'Producto QA',quantity:1,unitPrice:10}]}],
 'nexo-commercial-orders':[{id:'PI',clientId:'C',quotationId:'Q',quotationIds:['Q'],status:'draft',total:11.6,currency:'USD',items:[{productId:1,quantity:1,unitPrice:10,sourceType:'quotation',quotationId:'Q'}]}],
 'nexo-order-operations-v1':{requisitions:[{id:'PI',clientOrderId:'PI',quotationId:'Q'}],orderLines:[{id:'L',requisitionId:'PI',productId:1,quantityRequested:1}],supplierOrders:[{id:'OC',supplierId:'S',clientOrderId:'PI',quotationId:'Q'}],supplierOrderLines:[{id:'LINK',supplierOrderId:'OC',requisitionId:'PI',orderLineId:'L',quantity:1}],receipts:[{id:'REC',supplierOrderId:'OC',requisitionId:'PI',reference:'QA-REC'}],shipments:[{id:'DEL',folio:'REM-QA',requisitionId:'PI',date:'2026-12-02'}],inventoryMovements:[{id:'INV',productId:1,type:'entry',quantity:1}],auditLog:[{id:'A',action:'receipt',at:'2026-12-02T12:00:00Z',reference:'REC'}]},
 'nexo-product-supplier-relations':[{id:'REL',productId:1,supplierId:'S',supplierSku:'QA',purchasePrice:5,createdAt:'2026-12-02T12:00:00Z'}],
 'nexo-fx-v1':{records:[{id:'FX',rateDate:'2026-12-02',rates:{USD:20,CAD:15,EUR:22}}],audit:[]}
};}
async function seed(db,state){for(const [key,value]of Object.entries(state))await db.query('INSERT INTO app_state(state_key,payload_json,updated_at) VALUES($1,$2,CURRENT_TIMESTAMP)',[key,JSON.stringify(value)]);}
function observe(db){const stats={calls:0,bytes:0,queries:[]};return{stats,query:async(sql,args)=>{const result=await db.query(sql,args);stats.calls++;stats.bytes+=Buffer.byteLength(JSON.stringify(result.rows));stats.queries.push({sql,args});return result;}};}
function normalize(value){if(value instanceof Date)return value.toISOString();if(Array.isArray(value))return value.map(normalize);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().filter(k=>!['updated_at','linked_at'].includes(k)).map(k=>[k,normalize(value[k])]));return value;}
async function snapshot(db){const result={};for(const table of tables){const rows=(await db.query('SELECT * FROM '+table)).rows.map(normalize);result[table]=rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));}return result;}

test('lotes: reconstruir 300 productos conserva tablas, relaciones y auditoría al repetir',async()=>{
 const db=await createTestDatabase();try{
  const state=fixture(300);await seed(db,state);const watched=observe(db);await current.rebuildMaterialized(watched);
  assert.ok(watched.stats.calls<80);const before=await snapshot(db);assert.equal(before.products.length,300);assert.equal(before.quotation_items[0].product_id,'1');assert.equal(before.supplier_order_lines[0].order_line_id,'L');assert.equal(before.internal_order_item_sources[0].quotation_id,'Q');assert.equal(before.audit_events.length,1);
  await current.rebuildMaterialized(db);assert.deepEqual(await snapshot(db),before);
 }finally{await db.end();}
});
test('comparación SQL: cambios y filas sin cambios conservan inventario sin descargar tablas completas',async()=>{
 const db=await createTestDatabase();try{
  const state=fixture(300);await seed(db,state);await current.rebuildMaterialized(db);
  const prior=(await db.query('SELECT updated_at FROM products WHERE id=$1',['2'])).rows[0].updated_at;
  state['nexo-products'][0].a1=9;const watched=observe(db);await current.saveState(watched,'nexo-products',state['nexo-products'],'QA');
  assert.equal((await db.query('SELECT warehouse_1 FROM products WHERE id=$1',['1'])).rows[0].warehouse_1,9);assert.deepEqual((await db.query('SELECT updated_at FROM products WHERE id=$1',['2'])).rows[0].updated_at,prior);
  state['nexo-order-operations-v1'].orderLines[0].quantityReceived=1;await current.saveState(watched,'nexo-order-operations-v1',state['nexo-order-operations-v1'],'QA');
  assert.equal((await db.query('SELECT received FROM order_lines WHERE id=$1',['L'])).rows[0].received,1);
  assert.ok(!watched.stats.queries.some(q=>/SELECT id,payload_json FROM/.test(q.sql)));assert.ok(!watched.stats.queries.some(q=>/SELECT state_key,payload_json FROM app_state/.test(q.sql)));
 }finally{await db.end();}
});
test('estado validado: materializar cliente conserva saldo aplicado aunque llegue una ficha obsoleta',async()=>{
 const db=await createTestDatabase();try{
  const client={id:'C',name:'Cliente QA',advances:[{id:'A',amount:100,currency:'USD',availableAmount:40,applications:[{orderId:'PI',amount:60}]}]};await seed(db,{'nexo-clients':[client]});
  const stale={...client,contact:'Editado',advances:[{...client.advances[0],availableAmount:100,applications:[]}]};await current.saveState(db,'nexo-clients',[stale],'QA');
  const state=await current.readState(db),materialized=(await db.query('SELECT payload_json FROM clients WHERE id=$1',['C'])).rows[0].payload_json;
  assert.equal(materialized.advances[0].availableAmount,40);assert.equal(materialized.advances[0].applications.length,1);assert.deepEqual(materialized,state['nexo-clients'][0]);
 }finally{await db.end();}
});
