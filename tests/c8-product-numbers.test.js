const test=require('node:test'),assert=require('node:assert/strict');
const {createTestDatabase}=require('./helpers/postgres');
const {saveState,readStateKeys,resetOperationalData,listAudit}=require('../server/db');
const identities=require('../server/product-identities');
const {createApp}=require('../server/server');
const {setupAdministrator,createSessionForUser}=require('../server/auth');
const fs=require('node:fs'),vm=require('node:vm');
const product=(id=21,name='Producto de prueba')=>({id,number:'1560021',sku:'PRV-001-001',supplierId:'PRV-001',name,active:true,a1:0,a2:0,price:0});
const proposal=(db,workspace,description='Otro producto')=>identities.propose(db,workspace,{supplierId:'PRV-001',description,number:'1560021',sku:'PRV-001-002'});

test('C8-07: recuperar un producto inactivo conserva su inventario y fotografías anteriores',()=>{
 const source=fs.readFileSync(require.resolve('../app.js'),'utf8'),start=source.indexOf('const originalIndex=products.findIndex'),end=source.indexOf('if(priceEntry)',start);
 const products=[{...product(),active:false,a1:5,a2:3,images:[{id:'foto-original'}]}];
 vm.runInNewContext(source.slice(start,end),{products,id:21,stock:2,product:{...product(),a1:2,a2:0,images:[]}});
 assert.equal(products.length,1);assert.equal(products[0].id,21);assert.equal(products[0].a1,7);assert.equal(products[0].a2,3);assert.equal(products[0].images[0].id,'foto-original');assert.equal(products[0].active,true);
});

test('C8-07: borrar conserva el número; solo misma descripción y proveedor recuperan la identidad original en ambos espacios',async()=>{
 const db=await createTestDatabase();try{
  for(const workspace of ['training','operational']){
   await saveState(db,'nexo-products',[product()],'Ana QA','QA-1',workspace);
   await saveState(db,'nexo-products',[],'Ana QA','QA-1',workspace);
   assert.equal((await proposal(db,workspace)).number,'1560022');
   const reuse=await proposal(db,workspace,'  PRODUCTO de   prueba ');
   assert.equal(reuse.number,'1560021');assert.equal(reuse.productId,21);assert.equal(reuse.reused,true);
   await assert.rejects(saveState(db,'nexo-products',[product(22)],'Ana QA','QA-1',workspace),/identidad original/);
   await assert.rejects(saveState(db,'nexo-products',[product(21,'Otro producto')],'Ana QA','QA-1',workspace),/identidad original/);
   await assert.rejects(saveState(db,'nexo-products',[{...product(),supplierId:'PRV-OTHER'}],'Ana QA','QA-1',workspace),/identidad original/);
   await saveState(db,'nexo-products',[product()],'Ana QA','QA-1',workspace);
   assert.equal((await readStateKeys(db,['nexo-products'],workspace))['nexo-products'][0].id,21);
  }
  const events=await listAudit(db);assert.equal(events.filter(row=>row.action==='product_number_reactivated').length,2);
  assert.ok(events.filter(row=>row.action.startsWith('product_number_')).every(row=>row.actor_id==='QA-1'));
 }finally{await db.end()}
});

test('C8-07: consultar o cancelar no consume números; un restablecimiento conserva la reserva sin afectar Pruebas',async()=>{
 const db=await createTestDatabase();try{
  assert.equal((await proposal(db,'training')).number,'1560021');
  assert.equal((await proposal(db,'training')).number,'1560021');
  await saveState(db,'nexo-products',[product()],'Ana QA','QA-1');
  await resetOperationalData(db,{id:'QA-1',name:'Ana QA',email:'qa@example.test',role:'developer',status:'active'},'Prueba autorizada de restablecimiento');
  assert.equal((await proposal(db,'operational')).number,'1560022');
  assert.equal((await proposal(db,'training')).number,'1560021');
 }finally{await db.end()}
});

test('C8-07: la migración reserva los tres números de QA sin inventar sus descripciones',async()=>{
 const db=await createTestDatabase();try{
  await saveState(db,'nexo-suppliers',[{id:'PRV-001',name:'ABALAT BIORAD'}],'Ana QA','QA-1','training');
  await identities.seedLegacyNumbers(db);
  assert.equal((await proposal(db,'training')).number,'1560024');
  assert.equal((await proposal(db,'training','Producto prueba 1')).reused,false);
  await assert.rejects(saveState(db,'nexo-products',[product()],'Ana QA','QA-1','training'),/identidad original/);
 }finally{await db.end()}
});

test('C8-07: movimientos y ediciones de un producto activo conservan la identidad sin recrearla',async()=>{
 const db=await createTestDatabase();try{
  await saveState(db,'nexo-products',[product()],'Ana QA','QA-1','training');
  await saveState(db,'nexo-products',[{...product(),name:'Descripción corregida',a1:5}],'Ana QA','QA-1','training');
  await saveState(db,'nexo-products',[],'Ana QA','QA-1','training');
  assert.equal((await proposal(db,'training','Descripción corregida')).productId,21);
  assert.equal((await proposal(db,'training','Producto de prueba')).reused,false);
  assert.equal((await listAudit(db)).filter(row=>row.action==='product_number_registered').length,1);
 }finally{await db.end()}
});

test('C8-07: la propuesta exige sesión y permiso, respeta el espacio y responde solo con la numeración',async()=>{
 assert.equal(require('../vercel.json').rewrites.find(route=>route.source==='/api/catalog/product-number')?.destination,'/api/internal-orders-handler?__forward_path=catalog/product-number');
 const db=await createTestDatabase();let server;try{
  const admin={id:'ADMIN',name:'Admin QA',email:'numbers@example.test',role:'administrator',status:'active'},seller={id:'SELLER',name:'Vendedor QA',email:'seller-numbers@example.test',role:'seller',status:'active'};
  await saveState(db,'nexo-access-v1',{users:[admin,seller]});
  const session=await setupAdministrator(db,admin.email,'Numbers-QA-only!123'),sellerSession=await createSessionForUser(db,seller);
  for(const workspace of ['training','operational'])await saveState(db,'nexo-suppliers',[{id:'PRV-001',name:'ABALAT BIORAD'}],admin.name,admin.id,workspace);
  await identities.seedLegacyNumbers(db);
  server=await createApp({db});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/api/catalog/product-number`,body=JSON.stringify({supplierId:'PRV-001',description:'QA nuevo',number:'1560021',sku:'PRV-001-001'});
  assert.equal((await fetch(url,{method:'POST',body})).status,401);
  assert.equal((await fetch(url,{method:'POST',headers:{Cookie:`bio_session=${sellerSession.token}`},body})).status,403);
  for(const workspace of ['training','operational']){
   const response=await fetch(url,{method:'POST',headers:{Cookie:`bio_session=${session.token}`,'X-Bio-Workspace':workspace},body});
   assert.equal(response.status,200);const result=await response.json();assert.equal(result.number,workspace==='training'?'1560024':'1560021');
   assert.deepEqual(Object.keys(result).sort(),['number','ok','productId','reused','sku']);
  }
 }finally{if(server)await new Promise(resolve=>server.close(resolve));await db.end()}
});
