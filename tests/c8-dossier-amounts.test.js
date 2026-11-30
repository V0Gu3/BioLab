const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../orders.js'),'utf8');
function loadFinancials(orders,quotes,lines){
  const context=vm.createContext({store:{orderLines:lines},commercialOrders:()=>orders,quotations:()=>quotes,requestLines:()=>lines,window:{BioCommercialMoney:require('../commercial-money')}});
  const start=source.indexOf('  const dossierCurrency ='),end=source.indexOf('  const dossierDate =',start),lineStart=source.indexOf('  function financialRequestLines('),lineEnd=source.indexOf('  function dossierData(',lineStart);
  vm.runInContext(source.slice(start,end)+source.slice(lineStart,lineEnd)+'\nthis.financialView={dossierCurrency,dossierMoney,dossierFinancialTotals,dossierTotalsLabel,dossierRecordAmount,financialRequestLines};',context);
  return context.financialView;
}

test('C8-06: la compra en USD no convierte una venta MXN o CAD en multidivisa',()=>{
  for(const [currency,price,quantity,taxRate,expected]of [['MXN',667.483,2,16,1548.55],['CAD',491.74,1,0,491.74],['USD',3698.4,1,0,3698.4]]){
    const orders=[{id:'PI-QA',quotationId:'Q',currency,items:[{quantity,unitPrice:price,currency}]}],quotes=[{id:'Q',taxRate,currency}],lines=[{id:'L',requisitionId:'PI-QA',currency:'USD',quantityRequested:quantity,total:999}],before=JSON.stringify({orders,quotes,lines});
    const view=loadFinancials(orders,quotes,lines),request={id:'PI-QA'},financialLines=view.financialRequestLines(request),totals=view.dossierFinancialTotals(request,financialLines);
    assert.equal(totals.length,1);assert.equal(totals[0].currency,currency);assert.equal(totals[0].total,expected);
    assert.equal(view.dossierCurrency(request,financialLines,[{currency:'USD'}]),currency);
    assert.ok(view.dossierTotalsLabel(totals).startsWith(currency+' '));assert.equal(view.dossierRecordAmount(orders[0]),view.dossierTotalsLabel(totals));
    assert.equal(JSON.stringify({orders,quotes,lines}),before);
  }
});

test('C8-06: el desglose real de varias monedas conserva totales y moneda de cada partida',()=>{
  const orders=[{id:'PI-QA',taxRate:16,currency:'MULTI',items:[{quantity:1,unitPrice:100,currency:'MXN'},{quantity:1,unitPrice:50,currency:'CAD'}]}],lines=[{id:'L1'},{id:'L2'}],view=loadFinancials(orders,[],lines),request={id:'PI-QA'},financialLines=view.financialRequestLines(request),totals=view.dossierFinancialTotals(request,financialLines);
  assert.equal(view.dossierTotalsLabel(totals),'MXN 116.00 · CAD 58.00');
  assert.deepEqual(Array.from(financialLines,line=>view.dossierMoney(line.total,line.currency)),['MXN 116.00','CAD 58.00']);
  assert.equal(view.dossierCurrency(request,financialLines,[{currency:'USD'}]),'MULTI');
});

test('C8-06: los registros históricos sin partidas conservan sus importes estructurados',()=>{
  for(const field of ['totalsByCurrency','byCurrency']){
    const order={id:'PI-HISTORICO',currency:'MULTI',[field]:[{currency:'EUR',total:54.69},{currency:'USD',total:20}]},before=JSON.stringify(order),view=loadFinancials([order],[],[]);
    assert.equal(view.dossierTotalsLabel(view.dossierFinancialTotals({id:order.id},[])),'EUR 54.69 · USD 20.00');
    assert.equal(view.dossierRecordAmount(order),'EUR 54.69 · USD 20.00');assert.equal(JSON.stringify(order),before);
  }
});

test('C8-06: el expediente del cliente usa los montos del pedido, sin sustituirlos por etiquetas',()=>{
  const orders=[{id:'PI-QA',currency:'MXN',taxRate:16,items:[{quantity:1,unitPrice:100,currency:'MXN'}]}],view=loadFinancials(orders,[],[]),request={id:'PI-QA',customerName:'Cliente QA',status:'confirmed',createdAt:'2026-11-30'},elements=new Map();
  const q=selector=>{if(!elements.has(selector))elements.set(selector,{showModal(){}});return elements.get(selector)};
  const context=vm.createContext({q,store:{requisitions:[request]},activeRequestId:null,activeDossierTab:'',actor:{role:'administrator'},searchKey:value=>String(value).toLowerCase(),escapeHtml:String,dossierDate:String,dossierTotalsLabel:view.dossierTotalsLabel,dossierData:()=>({financialTotals:view.dossierFinancialTotals(request,[]),lines:[],currency:'MXN',progress:{delivered:0},authorized:1,percent:0}),window:{BioClientReadiness:require('../client-readiness')},core:{STATUS_LABELS:{},numberValue:Number}});
  const start=source.indexOf('  function renderClientDossier('),end=source.indexOf("\n  q('#backToClientOrders')",start);
  vm.runInContext(source.slice(start,end),context);context.renderClientDossier({clientName:'Cliente QA',client:{name:'Cliente QA'}});
  const html=elements.get('#orderDetailBody').innerHTML;assert.match(html,/MXN 116\.00/);assert.doesNotMatch(html,/Importe por divisa|Multidivisa/);
});
