const test=require('node:test');
const assert=require('node:assert/strict');
const conversion=require('../quotation-conversion');
const {enforceRequiredQuotationLock}=require('../server/server');
const {saveState,listClientQuotations,createInternalOrder}=require('../server/db');
const {createTestDatabase}=require('./helpers/postgres');
const {renderQuotation,renderQuotationExcel}=require('./helpers/quotation-pdf');

const original=()=>({id:'COT-261208-0001',clientId:'CLI-QA',client:'Cliente QA',status:'sent',expiresAtISO:'2099-12-31T23:59:59Z',items:[{productId:1,sku:'QA-1',name:'Producto QA',quantity:2,unitPrice:100,currency:'MXN'}],statusHistory:[{status:'sent',at:'2026-12-08T10:00:00Z',by:'QA'}]});

test('C10-03: emitir una revisión sustituye la original y deja una sola versión convertible',()=>{
  const source=original(),before=JSON.stringify(source),newQuotation={...source,id:'COT-261208-0002',items:[...source.items,{productId:2,name:'Nuevo producto',quantity:1,unitPrice:50,currency:'MXN'}],statusHistory:[{status:'sent',at:'2026-12-08T11:00:00Z',by:'QA'}]};
  const result=conversion.revise([source],source.id,newQuotation,{reason:'Se agregó el tercer producto',actor:'Administrador',at:'2026-12-08T11:00:00Z'});
  assert.equal(JSON.stringify(source),before);
  assert.equal(result.previous.status,'superseded');
  assert.equal(result.previous.supersededBy,newQuotation.id);
  assert.equal(result.current.revisionOf,source.id);
  assert.equal(result.current.revisionNumber,2);
  assert.equal(conversion.assess(result.previous,{now:new Date('2026-12-08T12:00:00Z')}).checks.some(item=>item.code==='quotation_superseded'),true);
  assert.equal(conversion.assess(result.current,{now:new Date('2026-12-08T12:00:00Z')}).ok,true);
  assert.doesNotThrow(()=>enforceRequiredQuotationLock({'nexo-sales-quotations':[source]},result.quotations));
  assert.throws(()=>enforceRequiredQuotationLock({'nexo-sales-quotations':result.quotations},[result.current,source]),/debe sustituir|ya fue sustituida/);
  assert.throws(()=>conversion.revise(result.quotations,source.id,{...newQuotation,id:'COT-261208-0003'},{reason:'Otra',actor:'QA',at:'2026-12-08T12:00:00Z'}),/ya no está vigente/);
});

test('C10-03: el servidor exige un folio nuevo para sustituir una cotización vigente', () => {
  const source = original(), replacement = { ...source, id: 'COT-261208-0002' };
  const { quotations } = conversion.revise([source], source.id, replacement, { reason: 'Cambio de partida', actor: 'QA', at: '2026-12-08T11:00:00Z' });
  assert.throws(() => enforceRequiredQuotationLock({ 'nexo-sales-quotations': [source] }, [{ ...source, supersededBy: replacement.id }]), /requiere una versión nueva/);
  assert.throws(() => enforceRequiredQuotationLock({ 'nexo-sales-quotations': [source, replacement] }, quotations), /requiere una versión nueva/);
  assert.throws(() => enforceRequiredQuotationLock({ 'nexo-sales-quotations': [{ ...source, status: 'cancelled' }] }, quotations), /requiere una versión nueva/);
  assert.throws(() => enforceRequiredQuotationLock({ 'nexo-sales-quotations': [] }, quotations), /debe sustituir su cotización de origen/);
});

test('C10-03: una revisión conserva el cliente aunque existan nombres iguales o registros antiguos', () => {
  const source = original(), replacement = { ...source, id: 'COT-261208-0002' };
  const options = { reason: 'Cambio de partida', actor: 'QA', at: '2026-12-08T11:00:00Z' };
  const otherClient = { ...replacement, clientId: 'CLI-OTRO' };
  assert.throws(() => conversion.revise([source], source.id, otherClient, options), /mismo cliente/);
  const { current, previous } = conversion.revise([source], source.id, replacement, options);
  assert.throws(() => enforceRequiredQuotationLock({ 'nexo-sales-quotations': [source] }, [{ ...current, clientId: otherClient.clientId }, previous]), /mismo cliente/);
  assert.throws(() => enforceRequiredQuotationLock({ 'nexo-sales-quotations': [source] }, [{ ...current, clientId: undefined }, previous]), /mismo cliente/);
  const next = conversion.revise([current, previous], current.id, { ...replacement, id: 'COT-261208-0003' }, options);
  assert.doesNotThrow(() => enforceRequiredQuotationLock({ 'nexo-sales-quotations': [current, previous] }, next.quotations));
  const legacySource = { ...source, clientId: undefined };
  assert.doesNotThrow(() => conversion.revise([legacySource], source.id, replacement, options));
});

test('una renovación sustituye únicamente la cotización vencida y exige una nueva vigencia',()=>{
  const source={...original(),expiresAtISO:'2020-12-01T23:59:59Z'};
  const next={...original(),id:'COT-261208-0002'};
  const options={kind:'renewal',reason:'El cliente reactivó la compra',actor:'Administrador',at:'2026-12-08T11:00:00Z'};
  const result=conversion.revise([source],source.id,next,options);
  assert.equal(result.previous.supersededBy,next.id);
  assert.equal(result.previous.editHistory.at(-1).kind,'renewal');
  assert.equal(result.current.revisionOf,source.id);
  assert.equal(result.current.revisionKind,'renewal');
  assert.equal(result.current.statusHistory.at(-1).status,'renewal_issued');
  assert.equal(conversion.assess(result.previous,{now:new Date(options.at)}).ok,false);
  assert.equal(conversion.assess(result.current,{now:new Date(options.at)}).ok,true);
  assert.doesNotThrow(()=>enforceRequiredQuotationLock({'nexo-sales-quotations':[source]},result.quotations));
  assert.throws(()=>enforceRequiredQuotationLock({'nexo-sales-quotations':[original()]},result.quotations),/requiere una cotización vencida/);
  assert.throws(()=>conversion.revise([source],source.id,{...next,expiresAtISO:null},options),/nueva vigencia/);
  assert.throws(()=>conversion.revise([{...source,internalOrderId:'PI-1'}],source.id,next,options),/no admite renovación/);
});

test('C10-03: el servidor oculta la versión vieja y rechaza crear otro pedido con ella',async()=>{
  const db=await createTestDatabase();
  try{
    const user={id:'USR-ADMIN',name:'Administrador',email:'admin@example.test',role:'administrator',status:'active'};
    const seller={id:'USR-SELLER',name:'Vendedor QA',email:'seller@example.test',role:'seller',status:'active',sellerNumber:'V-001'};
    const client={id:'CLI-QA',name:'Cliente QA',internalNumber:'C-00006',ownerId:seller.id,ownerName:seller.name};
    const revised=conversion.revise([original()],original().id,{...original(),id:'COT-261208-0002',statusHistory:[{status:'sent',at:'2026-12-08T11:00:00Z',by:'QA'}]},{reason:'Producto adicional',actor:user.name,at:'2026-12-08T11:00:00Z'});
    await saveState(db,'nexo-access-v1',{version:1,users:[user,seller]},user.name,user.id,'training');
    await saveState(db,'nexo-clients',[client],user.name,user.id,'training');
    await saveState(db,'nexo-products',[{id:1,sku:'QA-1',name:'Producto QA',unit:'pieza',price:100}],user.name,user.id,'training');
    await saveState(db,'nexo-sales-quotations',revised.quotations,user.name,user.id,'training');
    const available=await listClientQuotations(db,client.id,user,'training');
    assert.deepEqual(available.map(item=>item.id),['COT-261208-0002']);
    await assert.rejects(createInternalOrder(db,{clientId:client.id,quotationIds:['COT-261208-0001'],items:[]},user,'training'),/fue sustituida/);
  }finally{await db.end()}
});

test('C10-03: los documentos de la versión anterior indican que fue sustituida',async()=>{
  const quotation={...original(),supersededBy:'COT-261208-0002',status:'superseded'};
  const pdf=await renderQuotation(quotation,true),excel=renderQuotationExcel(quotation).Sheets['Cotización'];
  assert.equal(pdf.calls.filter(call=>String(call.value).includes('SUSTITUIDA POR COT-261208-0002')).length,pdf.document.getNumberOfPages());
  assert.equal(excel.D1.v,'COTIZACIÓN SUSTITUIDA');
  assert.match(excel.A3.v,/SUSTITUIDA POR COT-261208-0002/);
});
