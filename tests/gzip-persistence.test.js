const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{Readable}=require('node:stream'),{gzipSync,gunzipSync}=require('node:zlib');
const {readJson}=require('../server/request-body'),{createApp}=require('../server/server'),{createTestDatabase}=require('./helpers/postgres'),{saveState,readState}=require('../server/db'),{createSessionForUser}=require('../server/auth');
const source=fs.readFileSync(require.resolve('../persistence'),'utf8'),packCode=source.slice(source.indexOf('  async function packBody('),source.indexOf('  const renderStatus'));
function packer(overrides={}){const context=vm.createContext({root:{Blob,Response,CompressionStream,...overrides}});vm.runInContext(packCode+'\nthis.pack=packBody;',context);return context.pack;}
function request(bytes,encoding='identity',headers={}){const r=Readable.from([bytes]);r.headers={'content-encoding':encoding,...headers};return r;}

test('gzip: comprime sólo por encima de 32 KB y conserva JSON, Unicode y cantidades exactas',async()=>{
 const pack=packer(),small={value:'a'.repeat(32768-12)};assert.equal(Buffer.byteLength(JSON.stringify(small)),32768);assert.equal(typeof (await pack(small)).body,'string');
 const payload={value:'á🙂漢'.repeat(10000),amount:1548.55,zero:0,items:[{id:'QA',quantity:2}]},packed=await pack(payload);assert.equal(packed.headers['Content-Encoding'],'gzip');assert.ok(packed.body.byteLength<Buffer.byteLength(JSON.stringify(payload))/10);
 assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(packed.body))),payload);assert.deepEqual(await readJson(request(Buffer.from(packed.body),'gzip')),payload);
});
test('gzip: navegador sin soporte o error al comprimir conserva JSON plano antes de enviar',async()=>{
 const payload={value:'Prueba'.repeat(10000)};
 for(const overrides of [{CompressionStream:undefined},{CompressionStream:class{constructor(){throw Error('Fallo local')}}}]){const packed=await packer(overrides)(payload);assert.equal(typeof packed.body,'string');assert.equal(packed.headers['Content-Encoding'],undefined);assert.deepEqual(JSON.parse(packed.body),payload);}
});
test('lectura: rechaza gzip inválido, JSON inválido y formatos no soportados',async()=>{
 for(const bytes of [Buffer.from('no es gzip'),gzipSync('test').subarray(0,12)])await assert.rejects(readJson(request(bytes,'gzip')),e=>e.status===400);
 await assert.rejects(readJson(request(gzipSync('{no es JSON}'),'gzip')),e=>e.status===400);
 await assert.rejects(readJson(request(Buffer.from('{}'),'br')),e=>e.status===415);
 assert.deepEqual(await readJson(request(Buffer.from(''))),{});assert.deepEqual(await readJson(request(Buffer.from('{"á":1}'))),{'á':1});
});
test('lectura: limita bytes comprimidos y descomprimidos antes de persistir',async()=>{
 await assert.rejects(readJson(request(Buffer.alloc(100),'gzip'),64),e=>e.status===413);
 const bomb=gzipSync(JSON.stringify({value:'x'.repeat(10000)}));
 await assert.rejects(readJson(request(bomb,'gzip'),128),e=>e.status===413);
 await assert.rejects(readJson(request(Buffer.from('{}'),'gzip',{'content-length':'129'}),128),e=>e.status===413);
});
function flushHarness({batch=false,fail}={}){
 const pending=new Map([['a',{value:'Guardar á🙂'.repeat(6000)}]]);if(batch)pending.set('b',{value:'Segundo estado'});
 const requests=[],status={connected:true,error:null},context=vm.createContext({root:{Blob,Response,CompressionStream},pending,status,timer:null,actor:()=> 'QA',workspaceHeaders:()=>({'X-Bio-Workspace':'training'}),safePayload:(_k,v)=>v,writableKeys:new Set(),notify(){},bootstrapMeta:()=>null,saveBootstrapMeta(){},console:{warn(){}},fetch:async(url,options)=>{requests.push({url,...options});if(fail==='network')throw Error('Conexión interrumpida');return{ok:!fail,status:fail||200,json:async()=>fail?{error:'Solicitud rechazada'}:{revisions:{a:{revision:1},b:{revision:1}},revision:1}}}});
 vm.runInContext(packCode+source.slice(source.indexOf('  async function flushPending('),source.indexOf('  function queue('))+'\nthis.flush=flushPending;',context);return{context,requests,pending,status};
}
test('guardado: estados individuales y lotes usan gzip con el mismo espacio y una sola solicitud',async()=>{
 for(const batch of [false,true]){const h=flushHarness({batch});await h.context.flush({throwOnError:true});assert.equal(h.requests.length,1);const sent=h.requests[0];assert.equal(sent.headers['Content-Encoding'],'gzip');assert.equal(sent.headers['X-Bio-Workspace'],'training');const body=JSON.parse(gunzipSync(Buffer.from(sent.body)));assert.ok(batch?body.state.b:body.payload);assert.equal(h.pending.size,0);}
});
test('guardado: red incierta, 504 o rechazo no reenvían en plano ni confirman el pendiente',async()=>{
 for(const fail of ['network',500,502,503,504,413,415]){const h=flushHarness({fail});await assert.rejects(h.context.flush({throwOnError:true}));assert.equal(h.requests.length,1);assert.equal(h.requests[0].headers['Content-Encoding'],'gzip');assert.equal(h.pending.size,1);assert.ok(h.status.error);}
});
test('API: acepta guardado gzip y lote en Pruebas, rechaza cuerpos dañados sin cambiar datos ni auditoría',async()=>{
 const db=await createTestDatabase();let server;try{
  const user={id:'QA-ADMIN',name:'QA',email:'gzip@example.test',role:'administrator',status:'active'};await saveState(db,'nexo-access-v1',{users:[user]});const session=await createSessionForUser(db,user);server=await createApp({db});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`,headers={Cookie:`bio_session=${session.token}`,'Content-Type':'application/json','Content-Encoding':'gzip','X-Bio-Workspace':'training'},product={id:1,number:'QA-1',name:'Producto QA',notes:'Respaldo á🙂'.repeat(4000)};
  let result=await fetch(base+'/api/state/nexo-products',{method:'PUT',headers,body:gzipSync(JSON.stringify({payload:[product]}))});assert.equal(result.status,200);
  result=await fetch(base+'/api/state-batch',{method:'PUT',headers,body:gzipSync(JSON.stringify({state:{'nexo-products':[{...product,a1:2}],'nexo-suppliers':[{id:'S',name:'Proveedor QA'}]}}))});assert.equal(result.status,200);
  const before=await readState(db,'training'),commits=(await db.query('SELECT id FROM state_commits')).rows;
  assert.equal(before['nexo-products'][0].a1,2);assert.equal(before['nexo-products'][0].notes,product.notes);assert.equal((await readState(db))['nexo-products'],undefined);
  for(const body of [Buffer.from('gzip dañado'),gzipSync('{JSON dañado}')]){result=await fetch(base+'/api/state/nexo-products',{method:'PUT',headers,body});assert.equal(result.status,400);}
  assert.deepEqual(await readState(db,'training'),before);assert.deepEqual((await db.query('SELECT id FROM state_commits')).rows,commits);
 }finally{if(server)await new Promise(r=>server.close(r));await db.end();}
});
