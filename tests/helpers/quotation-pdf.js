const fs = require('node:fs');
const vm = require('node:vm');
const { jsPDF } = require('jspdf');
const money = require('../../commercial-money');
const docs = require('../../flow-documents');
function quotationFxSummary(record){const source=fs.readFileSync(require.resolve('../../app.js'),'utf8'),context=vm.createContext({});vm.runInContext(source.slice(source.indexOf('function quotationFxRateLabel('),source.indexOf('function operationalGlobalResults(')),context);return context.quotationFxSummary(record)}

async function renderQuotation(quotation, preview = false, {clients = [], users = []} = {}) {
  const source = fs.readFileSync(require.resolve('../../app.js'), 'utf8');
  const start = source.indexOf('function documentSellerIdentity(');
  const end = source.indexOf('\nfunction downloadQuotationExcel(', start);
  const calls = []; let document, filename, presented = false;
  function PDF(options) {
    document = new jsPDF(options);
    const text = document.text.bind(document);
    document.text = (value, x, y, ...rest) => { calls.push({value,x,y,fontSize:document.getFontSize(),widths:(Array.isArray(value)?value:[value]).map(line=>document.getTextWidth(String(line))),page:document.getCurrentPageInfo().pageNumber}); return text(value, x, y, ...rest); };
    document.save = name => { filename = name; };
    return document;
  }
  const context = vm.createContext({
    window: { jspdf: { jsPDF: PDF }, BioClientReadiness: require('../../client-readiness'), BioQuotationConversion: require('../../quotation-conversion'), BioAccess:{getState:()=>({users})}, BioCommercialMoney: money, BioFlowDocs: { drawHeader: docs.drawHeader, present(doc, options) { presented = true; filename = options.filename; } } }, clients,
    BRAND: {name:'PROBIOLAB', documentName:'PROBIOLAB', documentSubtitle:'Documento comercial'},
    quotationIssuer: quotation.issuer || {},
    loadQuotationDocumentLogo: async () => 'data:image/png;base64,' + fs.readFileSync(require.resolve('../../assets/probiolab-logo-print-transparent.png')).toString('base64'),
    money: (value,currency) => new Intl.NumberFormat('es-MX',{style:'currency',currency,currencyDisplay:'code',maximumFractionDigits:2}).format(value).replace(/\u00a0/g,' '),
    storedQuotationTotals: record => money.snapshot(record).totalsByCurrency,
    quotationFxSummary,
    showToast: message => {throw Error(message);}
  });
  if (start < 0 || end < 0) throw Error('Generador de cotización no encontrado');
  vm.runInContext(source.slice(start,end),context);
  await context.downloadSalesQuotationV2(quotation,preview);
  return { document, calls, filename, presented };
}
function renderQuotationExcel(quotation, {clients = [], users = []} = {}) {
  const source = fs.readFileSync(require.resolve('../../app.js'), 'utf8'), start = source.lastIndexOf('function downloadQuotationExcel('), end = source.indexOf("\nconst OPERATION_FEEDBACK_KEY",start);
  const XLSX = require('xlsx-js-style'); let workbook;
  const excel = {...XLSX, write(book,options) { const bytes=XLSX.write(book,options); workbook=XLSX.read(bytes,{type:'array',cellStyles:true}); return bytes; }};
  const context = vm.createContext({window:{BioCommercialMoney:money,BioQuotationConversion:require('../../quotation-conversion'),XLSX:excel},XLSX:excel,BRAND:{name:"PROBIOLAB",documentName:"PROBIOLAB"},quotationIssuer:quotation.issuer||{},documentSellerIdentity:record=>require('../../client-readiness').identity(record,clients,users),storedQuotationTotals:record=>money.snapshot(record).totalsByCurrency,quotationFxSummary,Blob,URL:{createObjectURL:()=> 'blob:test-only',revokeObjectURL(){}},document:{body:{append(){}},createElement:()=>({style:{},click(){},remove(){}})},setTimeout(){},showToast(){}});
  if(start<0||end<0)throw Error('Generador de Excel no encontrado');
  vm.runInContext(source.slice(start,end),context);context.downloadQuotationExcel(quotation);
  return workbook;
}
module.exports = { renderQuotation, renderQuotationExcel, quotationFxSummary };
