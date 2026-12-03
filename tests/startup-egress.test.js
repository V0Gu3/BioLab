const test=require('node:test'),assert=require('node:assert/strict');
const {createTestDatabase}=require('./helpers/postgres');
const {createApp}=require('../server/server');
const {openDatabase,readState,hasOperationalState}=require('../server/db');
async function seed(db,key,payload){await db.query('INSERT INTO app_state(state_key,payload_json,updated_at) VALUES($1,$2,CURRENT_TIMESTAMP)',[key,JSON.stringify(payload)]);}
function observe(db){const queries=[];return {queries,query:async(sql,args)=>{const result=await db.query(sql,args);queries.push({sql,args,bytes:Buffer.byteLength(JSON.stringify(result.rows)),rows:result.rows});return result;}};}

test('egress: una petición sin sesión o con sesión inválida no descarga el estado para devolver 401',async()=>{
 const db=await createTestDatabase();let server;try{
  await seed(db,'nexo-products',[{id:'P',name:'Catálogo pesado '+'.'.repeat(250000)}]);
  const watched=observe(db);server=await createApp({db:watched,bootstrapToken:'QA-bootstrap'});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
  for(const headers of [{},{Cookie:'bio_session=sesion-invalida'},{'x-bio-bootstrap-token':'incorrecto'}]){
   for(const route of ['/api/bootstrap','/api/products','/api/auth/passkey/status']) assert.equal((await fetch(base+route,{headers})).status,401);
  }
  assert.equal(watched.queries.filter(q=>/FROM app_state/i.test(q.sql)).length,0);
  assert.equal((await fetch(base+'/',{redirect:'manual'})).status,302);
  assert.equal((await fetch(base+'/api/auth/me')).status,200);
 }finally{if(server)await new Promise(r=>server.close(r));await db.end();}
});

test('egress: la inicialización autorizada comprueba existencia sin devolver documentos y no admite una base ya inicializada',async()=>{
 const db=await createTestDatabase();let server;try{
  // Los datos de Pruebas no cambian la definición previa de base operativa vacía.
  await seed(db,'training:nexo-products',[{id:'QA',name:'Sólo Pruebas'}]);
  const watched=observe(db);assert.equal(await hasOperationalState(watched),false);
  server=await createApp({db:watched,bootstrapToken:'QA-bootstrap'});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`,headers={'x-bio-bootstrap-token':'QA-bootstrap'};
  const response=await fetch(base+'/api/bootstrap',{headers});assert.equal(response.status,200);assert.equal((await response.json()).empty,true);
  await seed(db,'nexo-products',[{id:'P',name:'.'.repeat(250000)}]);assert.equal(await hasOperationalState(watched),true);
  assert.equal((await fetch(base+'/api/bootstrap',{headers})).status,401);
  assert.ok(watched.queries.some(q=>/SELECT EXISTS\(SELECT 1 FROM app_state/.test(q.sql)));
  assert.ok(watched.queries.filter(q=>/FROM app_state/.test(q.sql)).every(q=>!/SELECT state_key,\s*payload_json/.test(q.sql)));
 }finally{if(server)await new Promise(r=>server.close(r));await db.end();}
});

test('egress: el arranque sólo lee los dos bloques de conciliación sin trasladar el catálogo',async()=>{
 const db=await createTestDatabase();try{
  const quote={id:'Q',status:'required',locked:true,total:116,items:[]},order={id:'PI',status:'active',quotationIds:['Q'],items:[]};
  await seed(db,'nexo-products',[{id:'P',name:'.'.repeat(500000)}]);await seed(db,'nexo-sales-quotations',[quote]);await seed(db,'nexo-commercial-orders',[order]);
  const before=await readState(db),watched=observe(db);await openDatabase({pool:watched});
  const stateReads=watched.queries.filter(q=>/SELECT state_key,\s*payload_json FROM app_state/.test(q.sql));assert.equal(stateReads.length,1);
  assert.deepEqual(stateReads[0].args,['nexo-commercial-orders','nexo-sales-quotations']);assert.ok(stateReads[0].bytes<1000);assert.ok(Buffer.byteLength(JSON.stringify(before))>500000);
  assert.deepEqual(await readState(db),before);
 }finally{await db.end();}
});

test('egress: la lectura dirigida conserva la conciliación histórica de cotizaciones de pedidos activos',async()=>{
 const db=await createTestDatabase();try{
  await seed(db,'nexo-commercial-orders',[{id:'PI-LEGACY',status:'active',quotationIds:['Q1'],items:[]}]);
  const untouched={id:'Q2',status:'sent',total:23,items:[]};await seed(db,'nexo-sales-quotations',[{id:'Q1',status:'sent',total:116,items:[]},untouched]);
  await openDatabase({pool:db});const first=await readState(db),quote=first['nexo-sales-quotations'][0];assert.equal(quote.locked,true);assert.equal(quote.status,'required');assert.equal(quote.internalOrderId,'PI-LEGACY');assert.equal(quote.total,116);assert.deepEqual(first['nexo-sales-quotations'][1],untouched);
  await openDatabase({pool:db});assert.deepEqual(await readState(db),first);
 }finally{await db.end();}
});
