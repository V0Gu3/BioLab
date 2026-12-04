const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const money=require('../commercial-money'),docs=require('../flow-documents'),{jsPDF}=require('jspdf');
function fixture(){
 const order={id:'PI-261123-0001',quotationId:'COT-261123-0001',client:'QA',currency:'MXN',total:5522.62,items:[{id:'PIL-A',sku:'1610718',number:'1610718',name:'Glycine 1 KG',quantity:3,unitPrice:1763.29,discount:10,discountTotal:528.99,taxRate:16,currency:'MXN'}]};
 const quote={id:order.quotationId,taxRate:16};
 const line={id:'LIN-PI-261123-0001-001',requisitionId:order.id,productId:'P1',catalog:'1610718',description:'Glycine 1 KG',quantityRequested:3,quantityCancelled:1,quantityDelivered:2,cancellationReason:'Cancelación autorizada QA',unitPrice:1763.29,discount:10,currency:'MXN'};
 const operations={requisitions:[{id:order.id,clientOrderId:order.id,customerName:'QA',type:'customer_order'}],orderLines:[line],shipments:[{id:'S1',folio:'REM-261123-0001',requisitionId:order.id,items:[{orderLineId:line.id,quantity:2}]}]};
 return {order,quotes:[quote],operations};
}
test('C8-08: cancela 1 de 3 y prorratea el descuento sin cambiar la cotización ni el pedido autorizado',()=>{
 const {order,quotes,operations}=fixture(),before=JSON.stringify({order,quotes,operations}),result=money.effectiveSnapshot(order,quotes,operations);
 assert.equal(result.items[0].quantity,2);assert.equal(result.items[0].quantityOriginal,3);assert.equal(result.items[0].quantityCancelled,1);
 assert.equal(result.subtotal,3526.58);assert.equal(result.discountTotal,352.66);assert.equal(result.taxable,3173.92);assert.equal(result.taxAmount,507.83);assert.equal(result.total,3681.75);
 assert.deepEqual(money.effectiveSnapshot(result,quotes,operations).totalsByCurrency,result.totalsByCurrency);
 assert.equal(JSON.stringify({order,quotes,operations}),before);
 const remission=money.deliveryAmounts(result.items[0],2);assert.equal(remission.netUnitPrice,1586.96);assert.equal(remission.total,3173.92);assert.equal(remission.discountTotal,352.66);
});
test('C8-08: una cancelación completa queda en cero y no reduce otras partidas ni monedas',()=>{
 const {order,quotes,operations}=fixture();operations.orderLines[0].quantityCancelled=3;
 order.items.push({id:'B',sku:'CAD',quantity:1,unitPrice:100,taxRate:0,currency:'CAD'});
 quotes.length=0;
 const result=money.effectiveSnapshot(order,quotes,operations);assert.equal(result.items[0].quantity,0);assert.equal(result.items[0].total,0);assert.equal(result.items[1].total,100);assert.equal(result.currency,'MULTI');
});
test('C8-08: varias remisiones parciales conservan el descuento monetario exacto al cerrar la entrega',()=>{
 const item={quantity:3,unitPrice:10,discountTotal:1,currency:'MXN'};
 const parts=[0,1,2].map(previous=>money.deliveryAmounts(item,1,previous));
 assert.deepEqual(parts.map(part=>part.discountTotal),[0.33,0.34,0.33]);
 assert.equal(money.round(parts.reduce((sum,part)=>sum+part.total,0)),29);
});
test('C8-08: no redondea cantidades fraccionarias ni modifica partidas sin cancelación',()=>{
 const order={id:'PI-FRAC',items:[{quantity:1.005,unitPrice:100,discount:10,taxRate:0}]};
 const original=money.snapshot(order),current=money.effectiveSnapshot(order);
 assert.equal(current.items[0].quantity,1.005);assert.deepEqual(current.totalsByCurrency,original.totalsByCurrency);
});
test('C8-08: los PDF reales del pedido y remisión reciben cantidades y descuentos corregidos',()=>{
 const {order,quotes,operations}=fixture(),window={BioCommercialMoney:money,BioOrders:{financialOperations:()=>operations}},payloads=[],pdfTexts=[];
 const format=(value,currency='MXN')=>`${currency} ${Number(value||0).toFixed(2)}`;
 window.BioFlowDocs={preview(kind,payload){payloads.push({kind,payload});function PDF(options){const pdf=new jsPDF(options),text=pdf.text.bind(pdf);pdf.text=(value,...args)=>{pdfTexts.push(String(value));return text(value,...args)};return pdf}return docs.create(kind,payload,PDF)},download(...args){return this.preview(...args)}};
 const app=fs.readFileSync(require.resolve('../app.js'),'utf8'),start=app.indexOf('function commercialOrderFinancialSnapshot('),end=app.indexOf('\nfunction formatFileSize',start);
 const context=vm.createContext({window,quotations:quotes,clients:[],clientMatchesName:()=>false,money:format,roundQuotationMoney:money.round,documentCurrencyProfile:record=>({currency:record.currency,totals:record.totalsByCurrency}),showToast:message=>{throw Error(message)}});
 vm.runInContext(app.slice(start,end)+'\nthis.generate=downloadCommercialOrderDocument',context);context.generate(order,true);
 const source=fs.readFileSync(require.resolve('../orders.js'),'utf8'),fnStart=source.indexOf('  function downloadShipmentDocument('),fnEnd=source.indexOf('\n  function ',fnStart+12),finStart=source.indexOf('  function financialRequestLines('),finEnd=source.indexOf('  function dossierData(',finStart),originStart=source.indexOf('  function quotationIdsForRequestLine('),originEnd=source.indexOf('  function downloadSupplierOrder(',originStart);
 const c=vm.createContext({window,store:operations,commercialOrders:()=>[order],quotations:()=>quotes,requestLines:id=>operations.orderLines.filter(line=>line.requisitionId===id),documentSupplyContext:()=>({supplier:'ABALAT BIORAD'}),dossierMoney:format,shipmentTypeLabel:()=> 'Entrega completa',notify:message=>{throw Error(message)}});
 vm.runInContext(source.slice(finStart,finEnd)+source.slice(originStart,originEnd)+source.slice(fnStart,fnEnd)+'\nthis.generate=downloadShipmentDocument',c);c.generate('S1',true);
 assert.equal(payloads[0].payload.items[0].quantity,2);assert.equal(payloads[0].payload.total,3681.75);assert.match(payloads[0].payload.notes,/Cantidad original: 3 unidades; cantidad cancelada: 1 unidad/);
 assert.equal(payloads[1].payload.items[0].quantity,2);assert.equal(payloads[1].payload.total,3173.92);assert.equal(payloads[1].payload.discountTotal,352.66);
 assert.ok(pdfTexts.some(text=>/1586\.96|1,586\.96/.test(text)));assert.ok(pdfTexts.some(text=>/3,681\.75/.test(text)));assert.ok(pdfTexts.some(text=>/3,173\.92/.test(text)));
});
