const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const view=require('../receipt-presentation'),core=require('../orders-core'),{jsPDF}=require('jspdf');
const source=fs.readFileSync(require.resolve('../orders.js'),'utf8');
function fixture(){
 const requestId='PI-261106-0001',lines=[1,2,3].map(index=>({id:`LIN-${requestId}-00${index}`,requisitionId:requestId,description:`Producto ${index}`,quantityRequested:1,quantityDelivered:1}));
 const shipment={id:'S1',folio:'REM-261108-0002',requisitionId:requestId,items:lines.map(line=>({orderLineId:line.id,quantity:1}))};
 const plans=lines.map(line=>({id:`AUD-RES-${line.id}`,action:'mixed_fulfillment_planned',at:'2026-11-06T22:05:49.336Z',user:'Administrador QA',entityId:line.id,reference:requestId,after:{reservedQuantity:1}}));
 const deliveries=lines.map(line=>({id:`AUD-1794191875655-${line.id}`,action:'delivery_total',at:'2026-11-09T02:37:55.655Z',user:'QA',entityId:line.id,reference:shipment.folio,after:{quantityDelivered:1}}));
 return {entries:[...plans,...deliveries],context:{requestId,lines,shipments:[shipment]}};
}
test('C8-11: seis registros por partida se presentan como dos operaciones con su trazabilidad completa',()=>{
 const {entries,context}=fixture(),before=JSON.stringify(entries),events=view.auditEntries(entries,[],context);
 assert.equal(events.length,2);for(const event of events){assert.equal(event.eventIds.length,3);assert.equal(event.relatedLineIds.length,3);assert.equal(event.eventEntries.length,3);assert.equal(view.auditScopeLabel(event),'3 partidas vinculadas · 3 registros de auditoría')}
 assert.deepEqual(events.flatMap(event=>event.eventEntries),entries);assert.equal(JSON.stringify(entries),before);
});
test('C8-11: no agrupa otras remisiones, usuarios, horas ni eventos sin vínculo verificable',()=>{
 const {entries,context}=fixture(),deliveries=entries.slice(3),other={...context.shipments[0],id:'S2',folio:'REM-OTRA'};context.shipments.push(other);
 const events=[deliveries[0],{...deliveries[1],reference:other.folio},{...deliveries[2],user:'Otro usuario'},{...deliveries[0],id:'OTHER-TIME',at:'2026-11-09T02:37:55.656Z'},{...deliveries[0],id:'UNKNOWN',reference:'REM-DESCONOCIDA'}];
 assert.equal(view.auditEntries(events,[],context).length,5);
 assert.equal(view.auditEntries(deliveries,[]).length,3);
 const independent=entries.slice(0,3).map((entry,index)=>({...entry,id:`NUEVO-${index}`}));assert.equal(view.auditEntries(independent,[],context).length,3);
});
test('C8-11: las incidencias y evidencias simultáneas siguen siendo eventos individuales',()=>{
 const {entries,context}=fixture(),incidents=entries.slice(0,3).map((entry,index)=>({...entry,id:`INC-${index}`,action:'tracking_incident',evidence:[{id:`FILE-${index}`,name:`Evidencia ${index}`}]}));
 const rows=view.auditEntries(incidents,[],context);assert.equal(rows.length,3);assert.deepEqual(rows.flatMap(row=>row.evidence),incidents.flatMap(row=>row.evidence));
});
test('C8-11: el PDF y la pestaña de línea de tiempo usan los mismos dos eventos agrupados',async()=>{
 const {entries,context}=fixture(),request={id:context.requestId,status:'delivered',customerName:'Cliente QA'},elements=new Map(),texts=[];
 const store={requisitions:[request],orderLines:context.lines,auditLog:entries,shipments:context.shipments,inventoryReservations:[],supplierOrderLines:[],supplierOrders:[],receipts:[],inventoryMovements:[],supplierInvoices:[],customerInvoices:[]};
 const q=selector=>{if(!elements.has(selector))elements.set(selector,{open:true,showModal(){}});return elements.get(selector)};
 function PDF(options){const pdf=new jsPDF(options),text=pdf.text.bind(pdf);pdf.text=(value,...args)=>{texts.push(String(value));return text(value,...args)};pdf.save=()=>{};return pdf}
 const label=action=>action==='delivery_total'?'Remisión total generada':'Abastecimiento de inventario planificado';
 const c=vm.createContext({store,core,activeRequestId:null,activeDossierTab:'timeline',processedOperationNotice:null,q,financialRequestLines:()=>context.lines,requestProgress:()=>({requested:3,delivered:3,overDelivered:0}),dossierCurrency:()=> 'MXN',dossierFinancialTotals:()=>[{currency:'MXN',total:0}],dossierDate:String,dossierMoney:String,dossierTotalsLabel:()=> 'MXN 0',requestLines:()=>context.lines,quotations:()=>[],commercialOrders:()=>[],catalogProducts:()=>[],formatDate:String,auditActionLabel:label,escapeHtml:String,requestStatusClass:()=>'',canDossierProgress:()=>false,shipmentTypeLabel:()=> 'Entrega completa',shipmentDateLabel:()=> '',resolveOperationalRequest:id=>store.requisitions.find(item=>item.id===id),can:()=>true,lineSupply:()=>({purchased:1,received:1,pendingPurchase:0}),notify:message=>{throw Error(message)},BRAND:{name:'PROBIOLAB'},BUSINESS_TIME_ZONE:'America/Mexico_City',window:{jspdf:{jsPDF:PDF},BioReceiptPresentation:view,lucide:{createIcons(){}}}});
 const start=source.indexOf('  function dossierData('),end=source.indexOf('  function renderSellerOrderTrace',start);vm.runInContext(source.slice(start,end),c);c.renderOrderDetail(request.id,'timeline');
 const html=elements.get('#orderDetailBody').innerHTML;assert.equal((html.match(/Remisión total generada/g)||[]).length,1);assert.equal((html.match(/Abastecimiento de inventario planificado/g)||[]).length,1);assert.ok(html.includes('3 partidas vinculadas'));
 const pdfStart=source.indexOf('  async function downloadOrderAudit('),pdfEnd=source.indexOf('  const progressGrid =',pdfStart);vm.runInContext(source.slice(pdfStart,pdfEnd),c);await c.downloadOrderAudit(request.id);
 assert.equal(texts.filter(text=>text.includes('Remisión total generada')).length,1);assert.equal(texts.filter(text=>text.includes('Abastecimiento de inventario planificado')).length,1);assert.equal(texts.filter(text=>text.includes('3 partidas vinculadas')).length,2);assert.equal(store.auditLog.length,6);
});
