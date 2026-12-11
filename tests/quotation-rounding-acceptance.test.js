const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const commercialMoney = require('../commercial-money');
const {renderQuotation,renderQuotationExcel}=require('./helpers/quotation-pdf');

const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
const calculation = app.match(/function roundQuotationMoney[\s\S]*?(?=function currencyAmountLabel)/);

function quotationTotals(items, taxRate) {
  assert.ok(calculation, 'No se encontró el cálculo monetario de cotizaciones.');
  const context = {window:{BioCommercialMoney:commercialMoney}};
  vm.runInNewContext(`${calculation[0]} globalThis.calculateQuotationTotals=quotationTotals;`, context);
  return context.calculateQuotationTotals(items, taxRate);
}

test('aceptación: una cotización con tres decimales redondea partida, IVA y total a dos decimales', () => {
  const totals = quotationTotals([
    { quantity: 1, unitPrice: 14376.647, discount: 0, currency: 'MXN' }
  ], 16);

  assert.equal(totals.subtotal, 14376.65);
  assert.equal(totals.taxAmount, 2300.26);
  assert.equal(totals.total, 16676.91);
});

test('aceptación: el total conserva la suma de partidas ya redondeadas', () => {
  const totals = quotationTotals([
    { quantity: 1, unitPrice: 0.335, discount: 0, currency: 'MXN' },
    { quantity: 1, unitPrice: 0.335, discount: 0, currency: 'MXN' }
  ], 0);

  assert.equal(totals.subtotal, 0.68);
  assert.equal(totals.total, 0.68);
});

test('aceptación: un descuento monetario se conserva y el IVA se calcula sobre la base descontada', () => {
  const totals = quotationTotals([
    { quantity: 2, unitPrice: 667.484, discountAmount: 100, currency: 'CAD' }
  ], 16);

  assert.equal(totals.subtotal, 1334.96);
  assert.equal(totals.discountTotal, 100);
  assert.equal(totals.taxable, 1234.96);
  assert.equal(totals.taxAmount, 197.59);
  assert.equal(totals.total, 1432.55);
});

test('C10-08: pantalla, PDF y Excel muestran el IVA redondeado por partida', async () => {
  const items = [3000.04,3360.04].map((unitPrice,index)=>({name:`Producto ${index+1}`,quantity:1,unitPrice,currency:'MXN'}));
  const draft = quotationTotals(items.map(item=>({...item,taxRate:8})),16);
  const quote = {id:'COT-261208-0002',client:'Cliente QA',createdAt:'2026-12-08',currency:'MXN',taxRate:16,items};
  const order = commercialMoney.snapshot({quotationId:quote.id,items},[quote]);
  assert.equal(draft.taxAmount,1017.62);
  assert.equal(draft.total,7377.70);
  assert.equal(draft.taxAmount,order.taxAmount);
  assert.equal(draft.total,order.total);
  const pdf = await renderQuotation(quote,true);
  const text = pdf.calls.map(call=>String(call.value)).join(' ');
  assert.match(text,/1,017\.62/);
  assert.match(text,/7,377\.70/);
  const excel = renderQuotationExcel(quote).Sheets['Cotización'];
  const cells = Object.values(excel).map(cell=>cell?.v);
  assert.ok(cells.includes(draft.taxAmount));
  assert.ok(cells.includes(draft.total));
});
