const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),{execFileSync}=require('node:child_process');
const {createTestDatabase}=require('../tests/helpers/postgres'),current=require('../server/db');
const baselineModule=new Module(path.resolve(__dirname,'../server/db-baseline.js'),module);
baselineModule.filename=path.resolve(__dirname,'../server/db-baseline.js');baselineModule.paths=Module._nodeModulePaths(path.dirname(baselineModule.filename));
baselineModule._compile(execFileSync('git',['show','cc57b7c:server/db.js'],{encoding:'utf8'}),baselineModule.filename);
const baseline=baselineModule.exports;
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

test('lotes: catálogo de 1000 productos y tres guardados conservan las 25 tablas y reducen consultas',async t=>{
 const old=await createTestDatabase(),fresh=await createTestDatabase();try{
  const state=fixture();await seed(old,state);await seed(fresh,state);const a=observe(old),b=observe(fresh);
  await baseline.rebuildMaterialized(a);await current.rebuildMaterialized(b);assert.deepEqual(await snapshot(fresh),await snapshot(old));const first={antes:a.stats.calls,despues:b.stats.calls};assert.ok(first.despues<first.antes/5);
  a.stats.calls=b.stats.calls=0;
  for(const [key,payload]of [['nexo-clients',[{id:'C',name:'Cliente QA',contact:'Actualizado'}]],['nexo-sales-quotations',state['nexo-sales-quotations']],['nexo-movements',[{id:'MOV',productId:1,type:'entrada',quantity:1}]]]){await baseline.saveState(a,key,structuredClone(payload),'QA');await current.saveState(b,key,structuredClone(payload),'QA');assert.deepEqual(await snapshot(fresh),await snapshot(old));}
  assert.ok(b.stats.calls<a.stats.calls/5);t.diagnostic(JSON.stringify({catalogo1000:first,tresGuardados:{antes:a.stats.calls,despues:b.stats.calls},tablasComparadas:tables.length,medicion:'pg-mem sin latencia de red; se excluyen únicamente updated_at y linked_at generados al ejecutar cada versión'}));
 }finally{await old.end();await fresh.end();}
});

test('comparación SQL: productos y operaciones no descargan JSON de sus tablas ni catálogos para obtener IDs',async t=>{
 const old=await createTestDatabase(),fresh=await createTestDatabase();try{
  const state=fixture(300);await seed(old,state);await seed(fresh,state);await baseline.rebuildMaterialized(old);await current.rebuildMaterialized(fresh);
  const results=[];
  for(const key of ['nexo-products','nexo-order-operations-v1']){
   const payload=structuredClone(state[key]);if(Array.isArray(payload))payload[0].a1=9;else payload.orderLines[0].quantityReceived=1;
   const a=observe(old),b=observe(fresh);await baseline.saveState(a,key,structuredClone(payload),'QA');await current.saveState(b,key,structuredClone(payload),'QA');assert.deepEqual(await snapshot(fresh),await snapshot(old));
   assert.ok(b.stats.bytes<a.stats.bytes/2);assert.ok(!b.stats.queries.some(q=>/SELECT id,payload_json FROM/.test(q.sql)));assert.ok(!b.stats.queries.some(q=>/SELECT state_key,payload_json FROM app_state/.test(q.sql)));
   results.push({key,bytesAntes:a.stats.bytes,bytesDespues:b.stats.bytes});
   const before=(await fresh.query('SELECT updated_at FROM products WHERE id=$1',['1'])).rows[0].updated_at;await current.saveState(fresh,key,payload,'QA');if(key==='nexo-products')assert.deepEqual((await fresh.query('SELECT updated_at FROM products WHERE id=$1',['1'])).rows[0].updated_at,before);
  }
  t.diagnostic(JSON.stringify({lecturas:results,medicion:'Bytes JSON de filas devueltas en pg-mem; no facturación Supabase'}));
 }finally{await old.end();await fresh.end();}
});

test('estado validado: materializar cliente conserva saldo aplicado aunque llegue una ficha obsoleta',async()=>{
 const db=await createTestDatabase();try{
  const client={id:'C',name:'Cliente QA',advances:[{id:'A',amount:100,currency:'USD',availableAmount:40,applications:[{orderId:'PI',amount:60}]}]};await seed(db,{'nexo-clients':[client]});
  const stale={...client,contact:'Editado',advances:[{...client.advances[0],availableAmount:100,applications:[]}]};await current.saveState(db,'nexo-clients',[stale],'QA');
  const state=await current.readState(db),materialized=(await db.query('SELECT payload_json FROM clients WHERE id=$1',['C'])).rows[0].payload_json;
  assert.equal(materialized.advances[0].availableAmount,40);assert.equal(materialized.advances[0].applications.length,1);assert.deepEqual(materialized,state['nexo-clients'][0]);
 }finally{await db.end();}
});
