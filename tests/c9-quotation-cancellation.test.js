const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {renderQuotation,renderQuotationExcel}=require('./helpers/quotation-pdf');
const source=fs.readFileSync(require.resolve('../app.js'),'utf8');
const quote=status=>({id:'COT-261202-0001',status,client:'Cliente QA',createdAt:'2026-12-02',currency:'MXN',taxRate:16,items:[{name:'Producto de prueba',quantity:1,unitPrice:100,currency:'MXN'}]});

test('C9-06: el motivo vacío muestra un error y no cancela la cotización',()=>{
  const quotation=quote('active'),fields=new Map(),element=id=>{if(!fields.has(id))fields.set(id,{value:'',hidden:true,textContent:'',attributes:{},focus(){this.focused=true},showModal(){this.open=true},close(){this.open=false},setAttribute(name,value){this.attributes[name]=value},removeAttribute(name){delete this.attributes[name]}});return fields.get(id)};
  let saves=0,restores=0;
  const context=vm.createContext({$:selector=>element(selector),quotations:[quotation],canManageQuotation:()=>true,currentActor:()=>({name:'Administrador'}),restoreQuotationAdvances:()=>{restores++},save:()=>{saves++},renderQuotationHistory(){},renderClients(){},showToast(){}});
  const start=source.indexOf('function openQuotationCancellationDialog('),end=source.indexOf('\nconst applyClientAdvancesToOrderLegacy',start);
  assert.ok(start>0&&end>start);vm.runInContext(source.slice(start,end),context);
  context.openQuotationCancellationDialog(quotation);
  assert.equal(element('#quotationCancelDialog').open,true);
  context.confirmQuotationCancellation({preventDefault(){}});
  assert.equal(quotation.status,'active');assert.equal(saves,0);assert.equal(restores,0);
  assert.equal(element('#quotationCancelError').textContent,'Escribe el motivo de cancelación para continuar.');
  assert.equal(element('#quotationCancelReason').attributes['aria-invalid'],'true');
  element('#quotationCancelReason').value='  Pedido duplicado  ';
  context.confirmQuotationCancellation({preventDefault(){}});
  assert.equal(quotation.status,'cancelled');assert.equal(quotation.statusHistory[0].reason,'Pedido duplicado');
  assert.equal(saves,1);assert.equal(restores,1);assert.equal(element('#quotationCancelDialog').open,false);
});

test('C9-07: PDF y Excel marcan la cancelación y los vigentes no llevan esa marca',async()=>{
  for(const status of ['active','cancelled']){
    const quotation=quote(status),pdf=await renderQuotation(quotation,true),excel=renderQuotationExcel(quotation).Sheets['Cotización'];
    const marks=pdf.calls.filter(call=>call.value==='CANCELADA · SIN VALIDEZ COMERCIAL');
    assert.equal(marks.length,status==='cancelled'?pdf.document.getNumberOfPages():0);
    assert.equal(excel.D1.v,status==='cancelled'?'COTIZACIÓN CANCELADA':'COTIZACIÓN');
    assert.equal(excel.A3?.v,status==='cancelled'?'CANCELADA · SIN VALIDEZ COMERCIAL':undefined);
  }
});
