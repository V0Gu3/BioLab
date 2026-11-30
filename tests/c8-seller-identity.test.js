const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const policy=require('../client-readiness');
const {renderQuotation,renderQuotationExcel}=require('./helpers/quotation-pdf');
const {createTestDatabase}=require('./helpers/postgres');
const {importSnapshot,saveState,readStateKeys,listClientQuotations,createInternalOrder}=require('../server/db');
const seller={id:'V1',email:'seller@example.test',name:'Vendedor QA',sellerNumber:'V-001',role:'seller',status:'active'};
const admin={id:'A1',email:'admin@example.test',name:'Administrador QA',role:'administrator',status:'active'};
const client={id:'C1',name:'Cliente QA',ownerId:'V1',ownerName:seller.name,ownerSellerNumber:seller.sellerNumber};
const quote={id:'Q1',clientId:'C1',client:client.name,seller:admin.name,createdBy:admin.name,currency:'CAD',taxRate:16,createdAt:'2026-11-30',expiresAtISO:'2099-12-31',issuer:{sellerRole:'Gerente de Ventas'},items:[{name:'Producto QA',quantity:1,unitPrice:100,currency:'CAD'}]};

test('C8-03: PDF y Excel firman con el vendedor asignado y conservan al administrador como autor',async()=>{
  const before=JSON.stringify(quote),context={clients:[client],users:[admin,seller]};
  const pdf=await renderQuotation(quote,false,context);
  assert.ok(pdf.calls.some(call=>call.value==='V-001 · Vendedor QA'));
  assert.ok(!pdf.calls.some(call=>String(call.value).includes('Gerente de Ventas')));
  const book=renderQuotationExcel(quote,context),rows=require('xlsx-js-style').utils.sheet_to_json(book.Sheets['Cotización'],{header:1});
  assert.ok(rows.some(row=>String(row[0]).includes('ATENTAMENTE · V-001 · Vendedor QA · Vendedor')));
  assert.equal(JSON.stringify(quote),before);
  assert.equal(policy.identity({ownerId:'A1',ownerName:admin.name},[],[admin]).label,'Sin vendedor asignado');
});

test('C8-03: expediente del cliente muestra su vendedor aunque todavía no tenga pedidos',()=>{
  const source=fs.readFileSync(require.resolve('../orders.js'),'utf8'),start=source.indexOf('  function renderClientDossier('),end=source.indexOf("\n  q('#backToClientOrders')",start),elements=new Map();
  const q=selector=>{if(!elements.has(selector))elements.set(selector,{showModal(){}});return elements.get(selector)};
  const context=vm.createContext({store:{requisitions:[]},activeRequestId:null,activeDossierTab:'',q,searchKey:value=>String(value).toLowerCase(),escapeHtml:value=>String(value),actor:admin,window:{BioClientReadiness:policy,BioAccess:{getState:()=>({users:[admin,seller]})}}});
  vm.runInContext(source.slice(start,end),context);context.renderClientDossier({client,clientName:client.name});
  assert.match(elements.get('#orderDetailBody').innerHTML,/VENDEDOR ASIGNADO[\s\S]*V-001 · Vendedor QA/);
});

test('C8-03: la API explica la falta de vendedor antes del error de cotización y atribuye correctamente pedidos nuevos',async()=>{
  const db=await createTestDatabase();
  try{
    const access={'nexo-access-v1':{users:[admin,seller]}};
    await importSnapshot(db,{...access,'nexo-clients':[{...client,ownerId:''}],'nexo-sales-quotations':[quote]});
    const input={clientId:'C1',quotationIds:['NO-EXISTE'],items:[{name:'Producto QA',quantity:1,unitPrice:100,currency:'CAD',sources:[{quotationId:'Q1',quotationLineNo:1}]}]};
    await assert.rejects(createInternalOrder(db,input,admin),/El cliente no tiene vendedor activo/);
    await assert.rejects(listClientQuotations(db,'C1',admin),/El cliente no tiene vendedor activo/);
    await saveState(db,'nexo-clients',[client],admin.name,admin.id);
    await saveState(db,'nexo-access-v1',{users:[admin,{...seller,status:'inactive'}]},admin.name,admin.id);
    await assert.rejects(createInternalOrder(db,input,admin),/El cliente no tiene vendedor activo/);
    await saveState(db,'nexo-access-v1',access['nexo-access-v1'],admin.name,admin.id);
    const order=await createInternalOrder(db,{...input,quotationIds:['Q1']},admin);
    assert.equal(order.seller,seller.name);assert.equal(order.ownerId,seller.id);assert.equal(order.ownerSellerNumber,'V-001');assert.equal(order.createdBy,admin.name);assert.equal(order.timeline[0].by,admin.name);
    assert.equal(order.total,116);
    const stored=await readStateKeys(db,['nexo-commercial-orders']);assert.equal(stored['nexo-commercial-orders'][0].createdBy,admin.name);
  }finally{await db.end()}
});
