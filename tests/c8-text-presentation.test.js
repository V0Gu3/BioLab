const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');

test('C9-08: la plantilla inicial se corrige sin cambiar textos comerciales personalizados', () => {
 const source=fs.readFileSync(require.resolve('../app.js'),'utf8');
 const lines=source.split('\n').filter(line=>line.startsWith('const quotationTermsFallback=')||line.startsWith('const legacyPaymentTemplates=')||line.startsWith('function normalizeQuotationTermsSettings('));
 assert.equal(lines.length,3);
 const normalize=vm.runInNewContext(`${lines.join('\n')}\nnormalizeQuotationTermsSettings`);
 const old='{paymentCondition}. El pago se realizará conforme a esta condición.';
 const corrected=normalize({version:1,paymentTemplate:old});
 assert.match(corrected.paymentTemplate,/Cuenta bancaria para el pago/);
 assert.doesNotMatch(corrected.paymentTemplate,/conforme a esta condición/);
 assert.equal(normalize({version:2,paymentTemplate:old,updatedAt:'2026-11-30'}).paymentTemplate,old);
 assert.equal(normalize({version:1,paymentTemplate:'{paymentCondition}. Condiciones especiales.'}).paymentTemplate,'{paymentCondition}. Condiciones especiales.');
});
const app=fs.readFileSync(require.resolve('../app.js'),'utf8'),orders=fs.readFileSync(require.resolve('../orders.js'),'utf8'),receipt=require('../receipt-presentation');
const {renderQuotation}=require('./helpers/quotation-pdf');
const flowDocs=require('../flow-documents'),delivery=require('../delivery-presentation');
test('C8-14: el buscador usa cotización y cotizaciones sin acento incorrecto',()=>{
 const results={},field={setAttribute(){}},clients=[{id:'C1',client:'QA uno',uses:1},{id:'C2',client:'QA trece',uses:13}],context=vm.createContext({$:selector=>selector==='#quotationClientResults'?results:field,clients,frequentQuotationClients:()=>clients,escapeHtml:String,window:{BioClientReadiness:{issue:()=>''}}});
 vm.runInContext(app.split('\n').filter(line=>line.startsWith('function renderFrequentQuotationClients(')).at(-1),context);context.renderFrequentQuotationClients();assert.match(results.innerHTML,/1 cotización</);assert.match(results.innerHTML,/13 cotizaciones</);assert.doesNotMatch(results.innerHTML,/cotizaciónes/);
});
test('C8-14: las unidades concuerdan y el traspaso conserva su signo neutral',()=>{
 const c=vm.createContext({movementQuantity:movement=>Number(movement.quantity)});vm.runInContext(app.split('\n').find(line=>line.startsWith('function movementQuantityLabel(')),c);
 assert.equal(c.movementQuantityLabel({type:'traspaso',quantity:1}),'1 ud.');assert.equal(c.movementQuantityLabel({type:'traspaso',quantity:2}),'2 uds.');assert.equal(c.movementQuantityLabel({type:'salida',quantity:1}),'− 1 ud.');assert.equal(c.movementQuantityLabel({type:'entrada',quantity:1}),'+ 1 ud.');
});
test('C8-14: Auditoría traduce los eventos de divisas sin cambiar sus identificadores',()=>{
 const state={'nexo-fx-v1':{audit:[{id:'A',event:'daily_rates_confirmed',at:'2026-11-30'},{id:'B',event:'daily_sources_consulted',at:'2026-11-30'}]}},before=JSON.stringify(state),window={localStorage:{getItem:key=>JSON.stringify(state[key]||null)},BioAccess:{can:()=>true},addEventListener(){}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../audit.js'),'utf8'),{window,URL,URLSearchParams,Blob});const rows=window.BioAudit.collect();assert.equal(rows.find(row=>row.id==='A').title,'Actualización diaria confirmada');assert.equal(rows.find(row=>row.id==='B').title,'Fuentes diarias consultadas');assert.equal(JSON.stringify(state),before);
});
test('C8-14: una recepción muestra la referencia comercial y conserva el ID técnico para sus vínculos',()=>{
 const item={id:'RECEIPT1794192036990',reference:'QA-REM-C8-001'},before=JSON.stringify(item);assert.equal(receipt.folioLabel(item),'QA-REM-C8-001');assert.match(receipt.folioLabel({...item,reference:item.id}),/no capturado/);assert.match(receipt.folioLabel({...item,reference:'foto.jpeg'}),/no capturado/);assert.equal(JSON.stringify(item),before);
 assert.match(receipt.reference({...item,reference:item.id}),/no capturado/);
});

test('C9-08: los avisos y la entrega parcial concuerdan con una sola unidad',()=>{
 const source=app.match(/function notificationProcesses\(\)\{[\s\S]*?\n\}/)?.[0];assert.ok(source);
 const context=vm.createContext({products:[{id:'P1',active:true}],isInventoryTracked:()=>true,status:()=>['Bajo','low'],commercialOrders:[{status:'draft'}],localStorage:{getItem:()=>JSON.stringify({supplierOrders:[{status:'draft'}],supplierOrderLines:[],receipts:[]})},serverAlerts:[]});
 vm.runInContext(source,context);const alerts=context.notificationProcesses();assert.equal(alerts.find(item=>item.id==='inventory').detail,'1 producto requiere atención');assert.equal(alerts.find(item=>item.id==='client-orders').detail,'1 pedido pendiente');assert.equal(alerts.find(item=>item.id==='supplier-orders').detail,'1 propuesta pendiente');
 const line=orders.split('\n').find(item=>item.includes('const readiness = state ==='));assert.ok(line);const readiness=vm.runInNewContext(`${line}\nreadiness`,{state:'partial',availability:{ready:false,available:1,requested:2},needsSupplierRelation:false});assert.equal(readiness,'1 unidad disponible de 2 solicitadas; abre el expediente para una entrega parcial.');
});

test('C9-08: Conteos escribe una unidad disponible',()=>{
 const fields=new Map(),$=selector=>{if(!fields.has(selector))fields.set(selector,{innerHTML:'',textContent:''});return fields.get(selector)};
 const render=app.slice(app.indexOf('function renderCountBody(){'),app.indexOf('function renderInventoryTable(){'));assert.ok(render.startsWith('function renderCountBody(){'));
 vm.runInNewContext(`${render}\nrenderCountBody()`,{$,countPage:1,countDrafts:new Map(),countDraftKey:(warehouse,id)=>`${warehouse}|${id}`,countWarehouseId:()=> '1',products:[{id:'P1',name:'Producto QA'}],countWarehouseStock:()=>1,inventoryAvailability:()=>({available:1,reserved:0,committed:0}),countWarehouseQuarantine:()=>0,productImageMarkup:()=>'',escapeHtml:String,signedUnitsLabel:()=> '0 uds.',updateCountControls(){}});
 assert.match(fields.get('#countBody').innerHTML,/1 disponible/);assert.doesNotMatch(fields.get('#countBody').innerHTML,/1 disponibles/);
});

test('C9-08: Movimientos conserva el vínculo interno y muestra el folio comercial',()=>{
 const source=app.split('\n').find(item=>item.startsWith('function integratedInventoryMovements()'));assert.ok(source);
 const orderStore={inventoryMovements:[{id:'INV-IN-QA',sourceDocumentId:'RECEIPT-1796251431178',type:'entry',quantity:1,productId:'P1'}],receipts:[{id:'RECEIPT-1796251431178',reference:'FACT-QA-08'}],shipments:[]};
 const context=vm.createContext({localStorage:{getItem:()=>JSON.stringify(orderStore)},products:[{id:'P1',name:'Producto QA'}],movements:[],window:{BioFlowDocs:flowDocs},isWarehouseMovement:()=>true,movementDate:()=>new Date(0)});
 vm.runInContext(source,context);const row=context.integratedInventoryMovements()[0];assert.equal(row.id,'INV-IN-QA');assert.equal(row.displayFolio,'FACT-QA-08');
 assert.equal(delivery.folioLabel({id:'DELIVERY-1796163953032',folio:'REM-QA-08'}),'REM-QA-08');
 assert.equal(delivery.folioLabel({id:'DELIVERY-1796163953032',folio:'DELIVERY-1796163953032'}),'Remisión sin folio comercial');
});

test('C10-07: expediente y comprobante muestran folio, marca y número comerciales',()=>{
 const reference=orders.split('\n').find(line=>line.includes('const inventoryMovementDisplayFolio ='));
 const context=vm.createContext({window:{BioFlowDocs:flowDocs},store:{shipments:[{id:'DELIVERY-123',folio:'REM-42'}]}});
 vm.runInContext(`${reference}\nglobalThis.folio=inventoryMovementDisplayFolio`,context);
 assert.equal(context.folio({id:'SAL-261208-0001',sourceDocumentId:'DELIVERY-123'}),'REM-42');
 const brandStart=orders.indexOf('  function dossierLineBrand('),brandEnd=orders.indexOf('  function dossierAdvanceMarkup(',brandStart);
 const brand=vm.runInNewContext(`${orders.slice(brandStart,brandEnd)}\ndossierLineBrand`);
 const products=[{id:'PRD-PRV-001-1662404',number:'1662404',sku:'TWEEN',brand:'Marca QA'}];
 assert.equal(brand({productId:products[0].id,brandName:'Sin marca'},new Map([[products[0].id,products[0]]])),'Marca QA');
 const start=app.indexOf('function downloadMovementRecord('),end=app.indexOf('\nfunction ',start+1);
 const download=vm.runInNewContext(`${app.slice(start,end)}\ndownloadMovementRecord`,{
   products,movementMeta:item=>item,
   window:{jspdf:{jsPDF:class {}},BioFlowDocs:{...flowDocs,download:(_kind,payload)=>payload}}
 });
 const payload=download({type:'traspaso',id:'MOV-QA',productId:products[0].id,quantity:1});
 assert.equal(payload.items[0].catalog,'1662404');
});

test('C10-07: una diferencia de menos una unidad usa singular y el aviso evita el punto doble',()=>{
 const lines=app.split('\n').filter(line=>line.startsWith('function signedUnitsLabel(')||line.startsWith('function movementStockMessage('));
 const context=vm.createContext({movementWarehouseLabel:()=> 'Almacén 01'});
 vm.runInContext(lines.join('\n'),context);
 assert.equal(context.signedUnitsLabel(-1,'out'),'−1 ud.');
 assert.doesNotMatch(context.movementStockMessage({verified:true,allowed:true,physical:1,reserved:0,available:1},'traspaso','1'),/ud\.\./);
});

test('C10-01: Seguimiento muestra una unidad autorizada y apartada',()=>{
 const line=orders.split('\n').find(item=>item.includes('class="order-tracking-row ${request.id'));assert.ok(line);
 const request={id:'PI-QA',customerName:'Cliente QA',requestDate:'2026-12-03',type:'customer_order'},progress={lines:[{}],requested:1,reserved:1,setAside:1,purchasePercent:0,receivePercent:0,deliverPercent:0,invoicePercent:0,purchased:0,purchaseRequired:0,received:0,delivered:0},stage={id:'pending',label:'Pendiente'};
 const html=vm.runInNewContext(`(function(){${line}})()`,{request,progress,stage,trackingSelectedRequestId:'PI-QA',escapeHtml:String,formatDate:String,stageDisplay:()=>''});
 assert.match(html,/1 unidad autorizada · 1 unidad apartada/);assert.doesNotMatch(html,/1 autorizadas|1 apartadas/);
});
test('C9-08: descartar el borrador deja un registro auditable',()=>{
 const fields=new Map(),$=selector=>{if(!fields.has(selector))fields.set(selector,{value:'QA',style:{},addEventListener(type,callback){this.callback=callback},showModal(){}});return fields.get(selector)},movements=[],c=vm.createContext({$,movements,quotationDraftFolio:'COT-QA-08',quotationDraftItems:[{}],quotationTotals:()=>({}),quotationAmountsLabel:()=> 'USD 100.00',setModalBackgroundBlur(){},lucide:{createIcons(){}},newMovement:data=>({...data,id:'MOV-QA'}),save(){this.saved=true},resetQuotationDraft(){},showToast(){}});
 vm.runInContext(app.split('\n').find(line=>line.startsWith('function showActionConfirmation('))+app.split('\n').find(line=>line.startsWith("$('#cancelQuotation').addEventListener(")),c);$('#cancelQuotation').callback();assert.match($('#actionConfirmNote').textContent,/registrado en Auditoría/);vm.runInContext('pendingConfirmedAction()',c);assert.equal(movements.length,1);assert.match(movements[0].detail,/COT-QA-08/);assert.equal(movements[0].title,'Borrador de cotización descartado');
});
test('C8-14: el compromiso se presenta como fecha local y el seguimiento usa una confirmación sin error de género',()=>{
 const field={},line={committedDate:'2026-11-30',quantityRequested:1,quantityReceived:1,quantityDelivered:0},request={id:'PI-QA',customerName:'QA',status:'active'},dossierDate=require('../delivery-presentation').format,context={q:()=>field,line,request,actor:{name:'QA'},core:{STATUS_LABELS:{}},escapeHtml:String,dossierDate};
 vm.runInNewContext(orders.split('\n').find(line=>line.includes("q('#orderProgressContext').innerHTML =")),context);assert.match(field.innerHTML,/30 nov 2026/);assert.doesNotMatch(field.innerHTML,/Compromiso: 2026-11-30/);
 let message;vm.runInNewContext(orders.split('\n').find(line=>line.includes('notify(warning || `${label}')),{warning:'',label:'Seguimiento',reference:'',notify:text=>message=text});assert.equal(message,'Seguimiento: operación registrada correctamente.');
});
test('C8-14: una cotización de una partida con condiciones habituales cabe en una página sin perder importes',async()=>{
 const quote={id:'COT-QA-C8-14',client:'Cliente QA',createdAt:'2026-11-30',currency:'MXN',taxRate:16,validityDays:30,paymentDate:'2026-12-30',paymentTerms:'Pago de contado mediante depósito o transferencia. El pago se realizará conforme a esta condición. con depósito o transferencia a nuestra cuenta bancaria BBVA No. 0112390566 CLABE 012680001123905664.',pricePolicy:'Los precios están sujetos a modificación sin previo aviso. En caso de una devaluación fortuita mayor al 5%, se recotizará.',cancellationPolicy:'Una vez fincada la orden de compra no se aceptan cancelaciones.',items:[{name:'Glycine 1 KG',quantity:1,unitPrice:1214.48,currency:'MXN'}]};
 const before=JSON.stringify(quote),pdf=await renderQuotation(quote),text=pdf.calls.map(call=>String(call.value)).join(' ');assert.equal(pdf.document.getNumberOfPages(),1);assert.match(text,/1,408\.80/);assert.match(text,/0112390566/);assert.match(text,/cancelaciones/);assert.equal(JSON.stringify(quote),before);
});
test('C9-08: la firma comparte página con la última condición en una cotización de dos partidas',async()=>{
 const quote={id:'COT-QA-C9-08',client:'Escuela Superior',contact:'Enrique Martinez',createdAt:'2026-11-30',validityDays:30,currency:'MXN',taxRate:16,paymentTerms:'Pago de contado mediante depósito o transferencia. El pago se realizará conforme a esta condición. con depósito o transferencia a nuestra cuenta bancaria BBVA No. 0112390566 CLABE 012680001123905664.',pricePolicy:'Los precios están sujetos a modificación sin previo aviso. En caso de una devaluación fortuita mayor al 5%, se recotizará.',cancellationPolicy:'Una vez fincada la orden de compra no se aceptan cancelaciones.',items:[{name:'Producto A',quantity:1,unitPrice:705.15},{name:'Producto B',quantity:1,unitPrice:4392.84}]};
 const pdf=await renderQuotation(quote),signature=pdf.calls.find(call=>call.value==='ATENTAMENTE'),lastCondition=pdf.calls.findLast(call=>Array.isArray(call.value)&&call.value.includes('CANCELACIÓN'));
 assert.equal(pdf.document.getNumberOfPages(),1);assert.ok(signature);assert.ok(lastCondition);assert.equal(signature.page,lastCondition.page);
});
