const test=require('node:test'),assert=require('node:assert/strict');
const {createTestDatabase}=require('./helpers/postgres');
const {saveState,importSnapshot,listQuotationHistory,resetOperationalData}=require('../server/db');
const {createApp}=require('../server/server');
const {setupAdministrator,createSessionForUser}=require('../server/auth');

test('C8-04: la auditoría permanente identifica bajas en ambos espacios incluso después del restablecimiento',async()=>{
  const db=await createTestDatabase();let server;
  const user={id:'QA-ADMIN',name:'Administrador QA',email:'audit@example.test',role:'administrator',status:'active'};
  try{
    const seller={id:'QA-SELLER',name:'Vendedor QA',email:'seller-audit@example.test',role:'seller',status:'active'};
    await importSnapshot(db,{'nexo-access-v1':{users:[user,seller]}});
    const session=await setupAdministrator(db,user.email,'Audit-QA-only!123');
    for(const workspace of ['training','operational']){
      const quote={id:`COT-${workspace}`,status:'sent',items:[{name:'Producto QA',quantity:1,unitPrice:100}]};
      await saveState(db,'nexo-sales-quotations',[quote],user.name,user.id,workspace);
      await saveState(db,'nexo-sales-quotations',[{...quote,status:'cancelled',statusHistory:[{status:'cancelled',by:'Nombre enviado por el navegador',reason:`Prueba ${workspace}`}]}],user.name,user.id,workspace);
    }
    server=await createApp({db});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${server.address().port}/api/audit/quotation-history`;
    assert.equal((await fetch(base)).status,401);
    const sellerSession=await createSessionForUser(db,seller);
    assert.equal((await fetch(base,{headers:{Cookie:`bio_session=${sellerSession.token}`,'X-Bio-Workspace':'training'}})).status,403);
    for(const workspace of ['training','operational']){
      const response=await fetch(`${base}?q=COT-${workspace}`,{headers:{Cookie:`bio_session=${session.token}`,'X-Bio-Workspace':workspace}});
      assert.equal(response.status,200);const body=await response.json();
      assert.equal(body.records.length,1);assert.equal(body.records[0].actorName,user.name);assert.equal(body.records[0].actorId,user.id);assert.equal(body.records[0].workspace,workspace);assert.ok(body.records[0].occurredAt);assert.equal(body.records[0].reason,`Prueba ${workspace}`);assert.equal(body.records[0].snapshot,undefined);
      assert.equal((await listQuotationHistory(db,workspace,{query:workspace==='training'?'COT-operational':'COT-training'})).records.length,0);
    }
    await resetOperationalData(db,user,'Restablecimiento QA autorizado');
    const removed=await listQuotationHistory(db,'operational',{query:'COT-operational'});
    assert.ok(removed.records.some(row=>row.eventType==='quotation_removed_by_reset'&&row.actorId===user.id&&row.reason==='Restablecimiento QA autorizado'));
    assert.ok(removed.records.some(row=>row.eventType==='quotation_cancelled'));
    assert.equal((await listQuotationHistory(db,'training')).records.length,1);
  }finally{if(server)await new Promise(resolve=>server.close(resolve));await db.end();}
});

test('C8-04: las fechas de búsqueda usan el día de Ciudad de México y nunca devuelven la copia del documento',async()=>{
  const db=await createTestDatabase();try{
    await db.query('INSERT INTO audit_ledger(id,event_type,entity_type,entity_id,actor_id,actor_name,detail_json,event_hash,occurred_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',['EDGE-QA','quotation_cancelled','quotation','COT-EDGE','QA1','Usuario QA',JSON.stringify({workspace:'training',reason:'Prueba de horario',snapshot:{private:'No retornar'}}),'hash-qa-fecha','2026-12-01T04:00:00Z']);
    const found=await listQuotationHistory(db,'training',{from:'2026-11-30',to:'2026-11-30'});assert.equal(found.records.length,1);assert.equal(found.records[0].snapshot,undefined);
    assert.equal((await listQuotationHistory(db,'training',{from:'2026-12-01',to:'2026-12-01'})).records.length,0);
  }finally{await db.end()}
});
