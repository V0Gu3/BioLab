const test=require('node:test'),assert=require('node:assert/strict');
const {createTestDatabase}=require('./helpers/postgres');
const {saveState,readStateKeys,importSnapshot,listAudit}=require('../server/db');
const {enforceRequiredQuotationLock}=require('../server/server');
const key='nexo-sales-quotations',actor='Usuario QA',actorId='QA1';
const quote=id=>({id,status:'sent',client:'QA',createdAtISO:'2026-11-30T12:00:00Z',items:[{name:'Producto QA',quantity:1,unitPrice:100,currency:'MXN'}]});

test('C8-04: Pruebas y Operativo rechazan pérdida de cotizaciones por sincronización o importación',async()=>{
  const db=await createTestDatabase();try{
    for(const workspace of ['training','operational']){
      const first=quote('COT-QA-1'),second=quote('COT-QA-2');
      await saveState(db,key,[first],actor,actorId,workspace);
      await saveState(db,key,[first,second],actor,actorId,workspace);
      await assert.rejects(saveState(db,key,[first],actor,actorId,workspace),error=>error.status===409&&/No se puede eliminar.*COT-QA-2/.test(error.message));
      const state=await readStateKeys(db,[key],workspace);assert.deepEqual(state[key].map(row=>row.id),['COT-QA-1','COT-QA-2']);
    }
    await assert.rejects(importSnapshot(db,{[key]:[]},actor),/No se puede eliminar/);
    const ledger=await listAudit(db);assert.equal(ledger.filter(row=>row.action==='quotation_created').length,4);
    assert.ok(ledger.filter(row=>row.action==='quotation_created').every(row=>row.detail.snapshot.items[0].unitPrice===100));
  }finally{await db.end()}
});

test('C8-04: cancelar conserva el folio y exige motivo; la auditoría inmutable registra al usuario autenticado',async()=>{
  const db=await createTestDatabase();try{
    const original=quote('COT-QA-CANCEL');await saveState(db,key,[original],actor,actorId,'training');
    await assert.rejects(saveState(db,key,[{...original,status:'cancelled'}],actor,actorId,'training'),/requiere una justificación/);
    const cancelled={...original,status:'cancelled',cancelledAt:'2026-11-30T13:00:00Z',statusHistory:[{status:'cancelled',at:'2026-11-30T13:00:00Z',by:'Otro nombre enviado por el cliente',reason:'Corrección de propuesta QA'}]};
    await saveState(db,key,[cancelled],actor,actorId,'training');await saveState(db,key,[cancelled],actor,actorId,'training');
    const ledger=(await listAudit(db)).filter(row=>row.action==='quotation_cancelled');assert.equal(ledger.length,1);
    assert.equal(ledger[0].actor_name,actor);assert.equal(ledger[0].actor_id,actorId);assert.equal(ledger[0].entity_id,original.id);assert.equal(ledger[0].detail.workspace,'training');assert.equal(ledger[0].detail.reason,'Corrección de propuesta QA');
    assert.equal((await readStateKeys(db,[key],'training'))[key][0].status,'cancelled');
    await assert.rejects(saveState(db,key,[original],actor,actorId,'training'),/está cancelada/);
  }finally{await db.end()}
});

test('C8-04: una cotización vigente tampoco puede perder su bitácora por una copia antigua',()=>{
  const original={...quote('COT-QA'),statusHistory:[{status:'issued',by:actor,at:'2026-11-30T12:00:00Z'}]};
  assert.throws(()=>enforceRequiredQuotationLock({[key]:[original]},[]),/No se puede eliminar/);
  assert.throws(()=>enforceRequiredQuotationLock({[key]:[original]},[{...original,statusHistory:[]}]),/bitácora/);
  assert.doesNotThrow(()=>enforceRequiredQuotationLock({[key]:[original]},[{...original,statusHistory:[...original.statusHistory,{status:'cancelled',reason:'QA',by:actor}]}]));
});
