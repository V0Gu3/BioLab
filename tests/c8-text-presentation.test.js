const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const app=fs.readFileSync(require.resolve('../app.js'),'utf8'),orders=fs.readFileSync(require.resolve('../orders.js'),'utf8'),receipt=require('../receipt-presentation');
const {renderQuotation}=require('./helpers/quotation-pdf');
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
});
test('C8-14: limpiar borrador describe una limpieza local sin prometer registro en auditoría',()=>{
 const fields=new Map(),$=selector=>{if(!fields.has(selector))fields.set(selector,{value:'QA',style:{},addEventListener(type,callback){this.callback=callback},showModal(){}});return fields.get(selector)},c=vm.createContext({$,quotationDraftItems:[{}],quotationTotals:()=>({}),quotationAmountsLabel:()=> 'USD 100.00',setModalBackgroundBlur(){},lucide:{createIcons(){}},resetQuotationDraft(){},showToast(){}});
 vm.runInContext(app.split('\n').find(line=>line.startsWith('function showActionConfirmation('))+app.split('\n').find(line=>line.startsWith("$('#cancelQuotation').addEventListener(")),c);$('#cancelQuotation').callback();assert.match($('#actionConfirmNote').textContent,/Se limpiará la captura actual/);assert.doesNotMatch($('#actionConfirmNote').textContent,/bitácora|auditoría/);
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
