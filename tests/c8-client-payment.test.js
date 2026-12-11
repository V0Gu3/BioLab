const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {renderQuotation}=require('./helpers/quotation-pdf');
const source=fs.readFileSync(require.resolve('../app.js'),'utf8');
function paymentUI(clients){
 const elements=new Map(),el=selector=>{if(!elements.has(selector))elements.set(selector,{get value(){return this._value||''},set value(value){this._value=String(value??'')},dataset:{},hidden:false,style:{},options:[0,15,30,45,60,90].map(value=>({value:String(value)})),setAttribute(){},focus(){},closest(){return {hidden:false,style:{}}},insertAdjacentHTML(where,html){this.options.push({value:html.match(/value="([^"]+)"/)[1]})}});return elements.get(selector)};
 el('#quotationForm').reset=()=>{for(const field of elements.values())field.value=''};
 const c=vm.createContext({$,clients,commercialOrders:[],quotations:[],selectedFrequentQuotationClientId:'',lastQuotationCreditDays:0,lastQuotationCreditClient:'',document:{querySelector:()=>({click(){}})},setTimeout:callback=>callback(),currentActor:()=>({name:'QA',role:'administrator'}),clientMatchesName:(client,name)=>client.name===name,searchKey:value=>String(value||'').toLowerCase(),nextClientInternalNumber:()=> 'C-QA',dateInputValue:date=>date.toISOString().slice(0,10),quotationAdvanceApplication:()=>({requested:{},context:{rows:[]}}),renderQuotationAdvanceSummary(){},renderQuotationAdvanceControls(){},renderQuotationDraft(){},renderQuotationProductResults(){},refreshQuotationClientNumber(){},showToast(){},toggleCustomQuotationValidity(){},enforceQuotationDateLimits(){},updateQuotationFxContext(){},defaultQuotationCurrency:()=> 'MXN',nextQuotationFolio:()=> 'COT-QA',money:()=>'',quotationTermsEditingExisting:false,quotationTermsSettings:{paymentTemplate:'{paymentCondition}. Condición general.',pricePolicy:'Precios QA',cancellationPolicy:'Cancelación QA'},frequentQuotationClients:()=>clients.map(client=>({...client,client:client.name}))});
 function $(selector){return el(selector)}
 const slice=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
 const line=prefix=>source.split('\n').filter(row=>row.startsWith(prefix)).at(-1);
 vm.runInContext(slice('function syncQuotationPaymentTerms(){','function applyClientAdvancesToOrder(')+line('function quotationPaymentCondition(')+line('function renderQuotationTermsTemplate(')+line('function applyQuotationCommercialDefaults(')+slice('const syncQuotationPaymentTermsWithCommercialDefaults=','[\'quotationPaymentTerms\',\'quotationPricePolicy\'')+source.split('\n').filter(row=>row.startsWith('const quotationPaymentAccountText=')||row.startsWith('const baseSyncQuotationPaymentTerms=')).join('\n')+slice('const paymentTermsWithCreditFix=','\nfunction quotationProtectedReference')+line('function resetQuotationDraft(){')+line('function selectFrequentQuotationClient(')+line('function upsertClientFromQuotation(')+line('function syncClientsFromCommercialOrders(')+slice('function openQuotationForEditing(','function openQuotationCorrection(')+'\nthis.api={sync:syncQuotationPaymentTerms,reset:resetQuotationDraft,select:selectFrequentQuotationClient,upsert:upsertClientFromQuotation,syncClients:syncClientsFromCommercialOrders,edit:openQuotationForEditing};',c);
 return {api:c.api,el,context:c};
}
const fixtures=()=>[{id:'C1',name:'Escuela Superior',paymentMethod:'cash',creditDays:30},{id:'C2',name:'Cliente crédito',paymentMethod:'credit',creditDays:45}];

test('C8-09: seleccionar al cliente carga su forma de pago y limpia condiciones del cliente anterior',()=>{
 const ui=paymentUI(fixtures());ui.api.select('C2');assert.equal(ui.el('#quotationPaymentMethod').value,'credit');assert.equal(ui.el('#quotationCreditDays').value,'45');assert.match(ui.el('#quotationPaymentTerms').value,/Crédito de 45 días/);
 ui.api.select('C1');assert.equal(ui.el('#quotationPaymentMethod').value,'cash');assert.equal(ui.el('#quotationCreditDays').value,'0');assert.equal(ui.el('#quotationCreditDaysField').hidden,true);assert.match(ui.el('#quotationPaymentTerms').value,/Pago de contado/);assert.doesNotMatch(ui.el('#quotationPaymentTerms').value,/Crédito/);
 ui.api.select('C2');assert.equal(ui.el('#quotationCreditDays').value,'45');
});
test('C8-09: emitir y reiniciar no deja crédito ni plazo del cliente anterior',()=>{
 const ui=paymentUI(fixtures());ui.api.select('C2');ui.api.reset();assert.equal(ui.el('#quotationPaymentMethod').value,'cash');assert.equal(ui.el('#quotationCreditDays').value,'0');assert.equal(ui.el('#quotationCreditDays').dataset.clientId,'');assert.doesNotMatch(ui.el('#quotationPaymentTerms').value,/Crédito/);
 ui.api.select('C1');assert.equal(ui.el('#quotationPaymentMethod').value,'cash');assert.equal(ui.el('#quotationCreditDays').value,'0');
});
test('C8-09: ajustar esta cotización conserva la selección y no modifica la ficha del cliente',()=>{
 const clients=fixtures(),ui=paymentUI(clients);ui.api.select('C1');ui.el('#quotationPaymentMethod').value='credit';ui.el('#quotationCreditDays').value='15';ui.api.sync();assert.match(ui.el('#quotationPaymentTerms').value,/Crédito de 15 días/);
 ui.el('#quotationPaymentMethod').value='cash';ui.api.sync();ui.el('#quotationPaymentMethod').value='credit';ui.api.sync();assert.equal(ui.el('#quotationCreditDays').value,'15');
 ui.api.upsert({client:'Escuela Superior',paymentMethod:'credit',creditDays:15,contact:'QA',ownerId:'V1'});assert.equal(clients[0].paymentMethod,'cash');assert.equal(clients[0].creditDays,30);
 ui.context.commercialOrders.push({id:'PI-QA',client:'Cliente crédito'});ui.api.syncClients();assert.equal(clients[1].paymentMethod,'credit');assert.equal(clients[1].creditDays,45);
});
test('C8-09: el plazo personalizado del cliente se carga y la fecha manual de contado se conserva',()=>{
 const ui=paymentUI([{id:'C1',name:'QA',paymentMethod:'credit',creditDays:37}]);ui.api.select('C1');assert.equal(ui.el('#quotationCreditDays').value,'37');assert.ok(ui.el('#quotationCreditDays').options.some(option=>option.value==='37'));
 ui.el('#quotationPaymentMethod').value='cash';ui.api.sync();ui.el('#quotationPaymentDate').value='2026-12-15';ui.api.sync();assert.equal(ui.el('#quotationPaymentDate').value,'2026-12-15');
});
test('C8-09: revisar una cotización conserva las condiciones y fecha que tenía documentadas',()=>{
 const ui=paymentUI(fixtures());const quote={id:'COT-ANTERIOR',client:'Escuela Superior',paymentMethod:'credit',creditDays:45,paymentDate:'2026-12-25',paymentTerms:'Condición especial documentada: crédito de 45 días.',items:[]};
 ui.api.edit(quote,'Revisión QA');assert.equal(ui.el('#quotationPaymentMethod').value,'credit');assert.equal(ui.el('#quotationCreditDays').value,'45');assert.equal(ui.el('#quotationPaymentTerms').value,quote.paymentTerms);assert.equal(ui.el('#quotationPaymentDate').value,quote.paymentDate);
 ui.api.reset();ui.api.select('C1');assert.equal(ui.el('#quotationPaymentMethod').value,'cash');
});
test('Renovar conserva las partidas y pide fechas nuevas sin copiar la solicitud de anticipo',()=>{
 const ui=paymentUI(fixtures());const quote={id:'COT-ANTERIOR',client:'Escuela Superior',paymentMethod:'cash',paymentDate:'2020-12-25',deliveryDate:'2020-12-31',advanceApplicationMode:'manual',items:[{name:'Producto QA',quantity:2,unitPrice:100,deliveryDate:'2020-12-29'}]};
 ui.el('#quotationDeliveryDate').value='2020-12-31';
 ui.api.edit(quote,'Nueva vigencia','renewal');
 assert.equal(ui.el('#quotationDeliveryDate').value,'');
 assert.equal(ui.el('#quotationPaymentDate').value,'');
 assert.equal(ui.el('#quotationAdvanceMode').value,'none');
 assert.equal(ui.context.quotationDraftItems[0].deliveryDate,'');
 assert.equal(ui.context.quotationDraftItems[0].quantity,2);
 assert.equal(quote.items[0].deliveryDate,'2020-12-29');
});
test('C8-09: un cliente nuevo conserva el plazo capturado y no recibe 30 días fijos',()=>{
 const clients=[],ui=paymentUI(clients);ui.api.upsert({client:'Nuevo QA',paymentMethod:'credit',creditDays:45});assert.equal(clients[0].creditDays,45);assert.equal(clients[0].paymentMethod,'credit');
});
test('C8-09: el PDF de una cotización nueva conserva la condición de contado precargada',async()=>{
 const ui=paymentUI(fixtures());ui.api.select('C2');ui.api.reset();ui.api.select('C1');
 const quotation={id:'COT-QA-C8-09',client:'Escuela Superior',createdAt:'30 nov 2026',expiresAt:'30 dic 2026',currency:'MXN',taxRate:16,validityDays:30,paymentMethod:ui.el('#quotationPaymentMethod').value,creditDays:Number(ui.el('#quotationCreditDays').value),paymentTerms:ui.el('#quotationPaymentTerms').value,items:[{name:'Producto QA',number:'QA',quantity:1,unitPrice:100,discount:0,currency:'MXN'}]};
 const pdf=await renderQuotation(quotation);const text=pdf.calls.map(call=>String(call.value)).join(' ');assert.match(text,/Pago de contado/);assert.doesNotMatch(text,/Crédito de (30|45) días/);
});
