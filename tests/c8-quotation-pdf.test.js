const test = require('node:test'), assert = require('node:assert/strict');
const { renderQuotation, renderQuotationExcel } = require('./helpers/quotation-pdf');
const money = require('../commercial-money');
function quote(items,taxRate=16) { return {id:'COT-QA-C8-02',client:'Cliente QA',createdAt:'2026-11-30',taxRate,currency:'MXN',validityDays:30,items:items.map(item=>({name:'Producto QA',quantity:1,currency:'MXN',...item}))}; }
const amounts = result => result.calls.filter(call => call.x===190 && typeof call.value==='string' && call.value!=='IMPORTE').map(call=>call.value);
const format = (value,currency='MXN') => new Intl.NumberFormat('es-MX',{style:'currency',currency,currencyDisplay:'code',maximumFractionDigits:2}).format(value).replace(/\u00a0/g,' ');

test('C8-02: el PDF muestra importes sin IVA que suman el subtotal de las dos partidas reportadas',async()=>{
  const input=quote([{unitPrice:705.15},{unitPrice:4392.84}]),before=JSON.stringify(input);
  const result=await renderQuotation(input),canonical=money.snapshot(input);
  assert.deepEqual(amounts(result),[format(705.15),format(4392.84)]);
  assert.equal(canonical.subtotal,5097.99); assert.equal(canonical.total,5913.66);
  assert.ok(result.calls.some(call=>call.x===188&&call.value===format(canonical.total)));
  assert.equal(JSON.stringify(input),before);
});
test('C8-02: vista previa y descarga separan IVA para cantidad uno, descuentos, IVA cero y CAD',async()=>{
  for(const input of [quote([{unitPrice:1214.48}]),quote([{unitPrice:100,quantity:2,discount:10}]),quote([{unitPrice:100}],0),{...quote([{unitPrice:100,currency:'CAD'}]),currency:'CAD'}]){
    const canonical=money.snapshot(input);
    for(const preview of [false,true]){
      const result=await renderQuotation(input,preview);
      assert.deepEqual(amounts(result),canonical.items.map(item=>format(item.subtotal,item.currency)));
      assert.equal(result.presented,preview);
      assert.ok(result.calls.some(call=>call.x===188&&call.value===format(canonical.taxAmount,canonical.currency)));
      assert.ok(result.calls.some(call=>call.x===188&&call.value===format(canonical.total,canonical.currency)));
    }
  }
});
test('C8-02: el Excel de cotización también separa importes sin IVA y conserva totales por moneda',()=>{
  for(const input of [quote([{unitPrice:1214.48}]),quote([{unitPrice:100,quantity:2,discount:10}]),quote([{unitPrice:100}],0),quote([{unitPrice:100,currency:'CAD'},{unitPrice:50,currency:'MXN'}])]){
    const canonical=money.snapshot(input),book=renderQuotationExcel(input),sheet=book.Sheets['Cotización'];
    canonical.items.forEach((item,i)=>assert.equal(sheet[`E${12+i}`].v,item.subtotal));
    const rows=require('xlsx-js-style').utils.sheet_to_json(sheet,{header:1});
    for(const total of canonical.totalsByCurrency){
      assert.ok(rows.some(row=>row[3]===`IVA ${canonical.taxRate}% ${total.currency}`&&row[4]===total.taxAmount));
      assert.ok(rows.some(row=>row[3]===`TOTAL ${total.currency}`&&row[4]===total.total));
    }
  }
});
test('C8-02: las partidas de varias monedas conservan su moneda e importe sin IVA',async()=>{
  const input=quote([{unitPrice:100,currency:'MXN'},{unitPrice:50,currency:'CAD'}]);
  const result=await renderQuotation(input);
  assert.deepEqual(amounts(result),[format(100),format(50,'CAD')]);
  assert.ok(result.calls.some(call=>call.value===format(116)));
  assert.ok(result.calls.some(call=>call.value===format(58,'CAD')));
});

test('C10-10: dos productos con condiciones comerciales mantienen la firma en la primera página',async()=>{
  const input={...quote([1,2].map(index=>({
    name:`Reactivo ${index} preparado para pruebas de sensibilidad, con empaque protegido y accesorios de calibración`,
    unitPrice:100,deliveryDate:'2026-12-12'
  }))),
    paymentDate:'2026-12-10',
    paymentTerms:'Contado. Cuenta bancaria para el pago: BBVA No. 0112390566 CLABE 012680001123905664.',
    pricePolicy:'Los precios están sujetos a modificación sin previo aviso. En caso de una devaluación fortuita mayor al 5%, se recotizará.',
    cancellationPolicy:'Una vez fincada la orden de compra no se aceptan cancelaciones.',
    issuer:{legalName:'PROBIOLAB',office:'Oficina comercial',address:'Ciudad de México',salesEmail:'ventas@example.test'}
  };
  for(const preview of [false,true]){
    const {document,calls}=await renderQuotation(input,preview);
    assert.equal(document.getNumberOfPages(),1);
    const signature=calls.find(call=>call.value==='ATENTAMENTE');
    const cancellation=calls.find(call=>String(call.value)==='CANCELACIÓN');
    assert.ok(signature.y>cancellation.y&&signature.page===1);
    assert.ok(calls.find(call=>String(call.value).includes('RFC')).y<269);
  }
  const notes='Nota de entrega con plazo y condiciones de resguardo. '.repeat(135);
  const long=await renderQuotation({...input,notes},true);
  assert.ok(long.document.getNumberOfPages()>1);
  const lastPage=long.document.getNumberOfPages();
  assert.equal(long.calls.find(call=>call.value==='ATENTAMENTE').page,lastPage);
  assert.ok(long.calls.some(call=>call.page===lastPage&&String(call.value).includes('condiciones de resguardo')));
});
