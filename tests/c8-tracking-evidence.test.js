const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../orders.js'),'utf8');
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const incidents=[['evidencia_avance_c7.png','TRACK-1795532441093-1795532441093-0'],['QA-C8-evidencia-incidencia.png','TRACK-1795801314846-1795801314846-0']].map(([name,id],i)=>({id:`AUD-${i}`,entityId:'LINE-OLD',reference:'PI-QA',action:'tracking_incident',eventKind:'manual_tracking',user:'Administrador QA',at:`2026-11-${i?27:24}T15:00:00Z`,notes:'Incidencia QA',evidence:[{name,id,hash:`hash-${i}`,type:'image/jpeg',size:12667}]}));

function dossierUI(audits){
  const elements=new Map(),q=selector=>{if(!elements.has(selector))elements.set(selector,{showModal(){}});return elements.get(selector)};
  const data={lines:[],supplierLinks:[],supplierOrders:[],receipts:[],movements:[],shipments:[],supplierInvoices:[],customerInvoices:[],audits,progress:{delivered:0,overDelivered:0},authorized:1,percent:0,currency:'MXN'};
  const request={id:'PI-QA',status:'confirmed',customerName:'Cliente QA'},context=vm.createContext({q,store:{requisitions:[request],inventoryReservations:[]},activeRequestId:null,activeDossierTab:'documents',processedOperationNotice:null,dossierData:()=>data,quotations:()=>[],commercialOrders:()=>[],catalogProducts:()=>[],core:{numberValue:Number,STATUS_LABELS:{}},escapeHtml:esc,dossierMoney:String,dossierTotalsLabel:(totals,value,currency)=>totals.length?totals.map(row=>row.currency+' '+row.total).join(' · '):currency+' '+value,dossierDate:String,formatDate:String,auditActionLabel:()=> 'Incidencia registrada',requestStatusClass:()=>'',can:()=>true,window:{lucide:{createIcons(){}}}});
  const start=source.indexOf('  const dossierTab ='),end=source.indexOf('  function renderSellerOrderTrace',start);
  vm.runInContext(source.slice(start,end),context);return {context,elements};
}

test('C8-05: Documentos y línea de tiempo muestran las evidencias históricas y su contador',()=>{
  const before=JSON.stringify(incidents),ui=dossierUI(incidents);
  for(const tab of ['documents','timeline']){
    ui.context.renderOrderDetail('PI-QA',tab);const html=ui.elements.get('#orderDetailBody').innerHTML;
    for(const event of incidents){assert.ok(html.includes(event.evidence[0].name));assert.ok(html.includes(event.evidence[0].id));}
    assert.match(html,/Documentos<b>2<\/b>/);assert.match(html,/data-dossier-evidence-title="EVIDENCIA DE INCIDENCIA"/);
  }
  assert.equal(JSON.stringify(incidents),before);
  ui.context.renderOrderDetail('PI-QA','documents');assert.match(ui.elements.get('#orderDetailBody').innerHTML,/Evidencias de incidencias y seguimiento/);
});

test('C8-05: el expediente encuentra incidencias por referencia aunque cambie el identificador de la partida',()=>{
  const store={orderLines:[{id:'LINE-NEW',requisitionId:'PI-QA'}],supplierOrderLines:[],supplierOrders:[],receipts:[],inventoryMovements:[],shipments:[],supplierInvoices:[],customerInvoices:[],auditLog:[...incidents,{id:'OTHER',entityId:'OTHER-LINE',reference:'PI-OTRO',action:'tracking_incident',evidence:[{name:'Ajeno.png'}]}]};
  const context=vm.createContext({store,financialRequestLines:()=>store.orderLines,window:{BioReceiptPresentation:require('../receipt-presentation')},requestProgress:()=>({requested:1,delivered:0}),dossierCurrency:()=> 'MXN',dossierFinancialTotals:()=>[{currency:'MXN',total:100}]});
  vm.runInContext(source.slice(source.indexOf('  function dossierData('),source.indexOf('  const dossierTab =')),context);
  assert.deepEqual(Array.from(context.dossierData({id:'PI-QA'}).audits,event=>event.id),['AUD-1','AUD-0']);
});

test('C8-05: la evidencia histórica se abre por ID sin depender del identificador del evento',async()=>{
  const calls=[],messages=[],blob=new Blob(['imagen QA'],{type:'image/png'}),context=vm.createContext({window:{BioMediaStore:{getById:async(store,id)=>{calls.push({store,id});return {blob,name:'QA-C8-evidencia-incidencia.png',hash:'hash-1'};},load:async record=>record.blob},BioFlowDocs:{previewBlob:(data,options)=>calls.push({data,options})}},notify:text=>messages.push(text)});
  const start=source.indexOf('  async function previewDossierEvidence('),end=source.indexOf("  qa('[data-close-order-dialog]'",start);
  vm.runInContext(source.slice(start,end),context);
  await context.previewDossierEvidence('',incidents[1].evidence[0].id,'EVIDENCIA DE INCIDENCIA','hash-1');
  assert.equal(calls[0].id,incidents[1].evidence[0].id);assert.equal(calls[1].data,blob);assert.equal(calls[1].options.title,'EVIDENCIA DE INCIDENCIA');assert.equal(messages.length,0);
  await context.previewDossierEvidence('',incidents[1].evidence[0].id,'EVIDENCIA DE INCIDENCIA','otra-huella');assert.match(messages[0],/huella.*no coincide/);
  context.window.BioMediaStore.getById=async()=>null;
  await context.previewDossierEvidence('',incidents[1].evidence[0].id);assert.match(messages[1],/archivo original no está disponible/);
});

test('C8-05: los avances nuevos conservan un vínculo estable y no se guardan si falla el archivo obligatorio',async()=>{
  const store={requisitions:[{id:'PI-QA',responsible:'QA'}],orderLines:[{id:'L1',requisitionId:'PI-QA'}],auditLog:[]},fields={orderProgressType:'incident',orderProgressNotes:'Seguimiento QA',orderProgressResult:'blocked',orderProgressNextAction:'Revisar',orderProgressCommitmentDate:'',orderProgressBlockers:'Bloqueo QA',orderProgressAssignee:'QA',orderProgressPriority:'high'},calls=[],notices=[];let saved;
  const context=vm.createContext({store,actor:{name:'QA'},q:selector=>({value:fields[selector.slice(1)]||'',files:[{name:'QA.png',type:'image/png',size:12}]}),can:()=>true,canManageSupplierOrders:()=>true,pastBusinessDate:()=>false,notify:text=>notices.push(text),saveStore:next=>{saved=next;return true},trackingTypes:{incident:'Incidencia'},returnToDossierAfterOperation(){},window:{BioMediaStore:{store:async(kind,field,owner,files)=>{calls.push({kind,field,owner,files});return [{id:`${owner}-file`,hash:'sha-qa'}];}}}});
  vm.runInContext(source.slice(source.indexOf('  async function recordTrackingProgress('),source.indexOf('  async function applyProgress(')),context);
  await context.recordTrackingProgress('L1');assert.ok(saved);const event=saved.auditLog[0];assert.equal(event.id,`AUD-${event.evidenceOwnerId}`);assert.equal(event.evidence[0].ownerId,event.evidenceOwnerId);assert.equal(calls[0].owner,event.evidenceOwnerId);assert.equal(store.auditLog.length,0);
  saved=null;context.window.BioMediaStore=undefined;await context.recordTrackingProgress('L1');assert.equal(saved,null);assert.match(notices.at(-1),/seguimiento no se registró/);
});
