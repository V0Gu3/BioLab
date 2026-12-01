const test=require('node:test'),assert=require('node:assert/strict'),XLSX=require('xlsx-js-style');
const {renderQuotation,renderQuotationExcel,quotationFxSummary}=require('./helpers/quotation-pdf');
const money=require('../commercial-money');
function fixture(){return {id:'COT-QA-C8-12',client:'Cliente QA',currency:'USD',taxRate:0,createdAt:'2026-11-30',validityDays:30,items:[{name:'Conversión CAD',quantity:1,unitPrice:69.92,currency:'USD',sourceCurrency:'CAD',fx:{sourceCurrency:'CAD',targetCurrency:'USD',rate:0.6991985306395058,protectionPercent:10}},{name:'Misma moneda',quantity:1,unitPrice:100,currency:'USD',sourceCurrency:'USD',protectionPercent:0}]}}
test('C8-12: PDF y Excel usan el mismo tipo de cambio legible, sin alterar tasa ni totales',async()=>{
 const quote=fixture(),before=JSON.stringify(quote),totals=money.snapshot(quote).totalsByCurrency,summary=quotationFxSummary(quote);
 assert.match(summary,/CAD a USD · T.C. aplicado 0\.699199/);assert.match(summary,/USD: sin conversión de moneda/);assert.doesNotMatch(summary,/→|0\.6991985306395058/);
 for(const preview of [false,true]){
  const pdf=await renderQuotation(quote,preview),parts=pdf.calls.filter(call=>call.x===62&&Array.isArray(call.value)&&call.value.some(line=>line.includes('T.C. aplicado')));
  assert.equal(parts.length,1);assert.ok(parts[0].value.some(line=>line.includes('CAD a USD')));assert.ok(parts[0].widths.every(width=>width<=127.01));assert.equal(parts[0].fontSize,7);
  assert.ok(pdf.calls.some(call=>String(call.value).includes('sin conversión de moneda')));
 }
 const book=renderQuotationExcel(quote),sheet=book.Sheets['Cotización'],rows=XLSX.utils.sheet_to_json(sheet,{header:1}),index=rows.findIndex(row=>row[0]==='PRECIOS');assert.equal(rows[index][1],summary);assert.ok(sheet['!rows'][index].hpt>=32);
 assert.equal(JSON.stringify(quote),before);assert.deepEqual(money.snapshot(quote).totalsByCurrency,totals);
});
test('C8-12: una tasa de cuatro decimales conserva su presentación y las conversiones repetidas no se duplican',()=>{
 const quote=fixture();quote.items[0].fx={sourceCurrency:'USD',targetCurrency:'MXN',rate:19.1648};quote.items.push({...quote.items[0]});const text=quotationFxSummary(quote);assert.equal((text.match(/USD a MXN/g)||[]).length,1);assert.match(text,/T.C. aplicado 19\.1648/);assert.doesNotMatch(text,/19\.164800/);
});
test('C8-12: las condiciones extensas continúan en otra página sin salir del margen del PDF',async()=>{
 const quote=fixture();quote.pricePolicy=Array.from({length:120},(_,i)=>`Condición ${i+1}: texto de validación del ajuste automático de líneas.`).join(' ');
 const pdf=await renderQuotation(quote),chunks=pdf.calls.filter(call=>call.x===62&&Array.isArray(call.value)&&call.value.some(line=>line.includes('Condición')));
 assert.ok(chunks.length>1);assert.ok(pdf.document.getNumberOfPages()>1);
 for(const chunk of chunks){assert.ok(chunk.widths.every(width=>width<=127.01));assert.ok(chunk.y+(chunk.value.length-1)*3.3<269)}
 assert.ok(pdf.calls.some(call=>String(call.value).includes('PRECIOS')||String(call.value).includes('POLÍTICA DE PRECIOS (CONTINUACIÓN)')));
});
