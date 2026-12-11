const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {renderQuotation,renderQuotationExcel}=require('./helpers/quotation-pdf');
const source=fs.readFileSync(require.resolve('../app.js'),'utf8');
const quote=status=>({id:'COT-261202-0001',status,client:'Cliente QA',createdAt:'2026-12-02',currency:'MXN',taxRate:16,items:[{name:'Producto de prueba',quantity:1,unitPrice:100,currency:'MXN'}]});

function justificationHarness(overrides={}){
  const fields=new Map(),element=id=>{if(!fields.has(id))fields.set(id,{value:'',hidden:true,textContent:'',attributes:{},focus(){this.focused=true},showModal(){this.open=true},close(){this.open=false},setAttribute(name,value){this.attributes[name]=value},removeAttribute(name){delete this.attributes[name]}});return fields.get(id)};
  const context=vm.createContext({$:element,canManageQuotation:()=>true,canManageClient:()=>true,currentActor:()=>({name:'Administrador'}),renderQuotationHistory(){},renderClients(){},showToast(){},...overrides});
  const start=source.indexOf('const justificationActions ='),end=source.indexOf('\nconst applyClientAdvancesToOrderLegacy',start);
  assert.ok(start>0&&end>start);vm.runInContext(source.slice(start,end),context);
  return {context,element,submit:()=>context.confirmJustifiedAction({preventDefault(){}})};
}

test('C9-06: el motivo vacío muestra un error y no cancela la cotización',()=>{
  const quotation=quote('active');
  let saves=0,restores=0;
  const {context,element,submit}=justificationHarness({quotations:[quotation],restoreQuotationAdvances:()=>{restores++},save:()=>{saves++}});
  context.openQuotationCancellationDialog(quotation);
  assert.equal(element('#quotationCancelDialog').open,true);
  submit();
  assert.equal(quotation.status,'active');assert.equal(saves,0);assert.equal(restores,0);
  assert.equal(element('#quotationCancelError').textContent,'Escribe el motivo de cancelación para continuar.');
  assert.equal(element('#quotationCancelReason').attributes['aria-invalid'],'true');
  element('#quotationCancelReason').value='  Pedido duplicado  ';
  submit();
  assert.equal(quotation.status,'cancelled');assert.equal(quotation.statusHistory[0].reason,'Pedido duplicado');
  assert.equal(saves,1);assert.equal(restores,1);assert.equal(element('#quotationCancelDialog').open,false);
});

test('C10-05: editar una cotización exige motivo y pasa la justificación a la revisión',()=>{
  const quotation=quote('sent'),edits=[];
  const {context,element,submit}=justificationHarness({quotations:[quotation],quotationStatus:()=>['Vigente'],openQuotationForEditing:(record,reason)=>edits.push([record.id,reason])});
  context.openQuotationEditingDialog(quotation);
  element('#quotationCancelReason').value='  ';
  submit();
  assert.equal(edits.length,0);
  assert.equal(element('#quotationCancelError').textContent,'Escribe el motivo para continuar.');
  assert.equal(element('#quotationCancelDialog').open,true);
  element('#quotationCancelReason').value='  Corregir el plazo  ';
  submit();
  assert.deepEqual(edits,[[quotation.id,'Corregir el plazo']]);
  assert.equal(element('#quotationCancelDialog').open,false);
});

test('Renovar abre una revisión justificada de una cotización vencida',()=>{
  const quotation=quote('expired'),revisions=[];
  const {context,element,submit}=justificationHarness({quotations:[quotation],quotationStatus:()=>['Vencida'],openQuotationForEditing:(record,reason,kind)=>revisions.push([record.id,reason,kind])});
  context.openQuotationEditingDialog(quotation,'renewal');
  assert.equal(element('#justificationTitle').textContent,'Renovar cotización');
  submit();
  assert.equal(revisions.length,0);
  element('#quotationCancelReason').value='  Nueva vigencia solicitada  ';
  submit();
  assert.deepEqual(revisions,[[quotation.id,'Nueva vigencia solicitada','renewal']]);
});

test('C10-05: las cuatro acciones de cliente exigen motivo y guardan la justificación',()=>{
  const client={id:'CLI-1',name:'Cliente QA'},audits=[];
  const {context,element,submit}=justificationHarness({clients:[client],registerClientAudit:(_client,title,reason)=>audits.push([title,reason]),save(){}});
  for(const [action,key,value,title] of [
    ['blockClient','blocked',true,'Cliente bloqueado'],
    ['unblockClient','blocked',false,'Cliente desbloqueado'],
    ['retireClient','retired',true,'Cliente dado de baja comercial'],
    ['reactivateClient','retired',false,'Cliente reactivado']
  ]){
    const before=Boolean(client[key]), count=audits.length;
    context.openJustificationDialog(action,client.id,client.name);
    submit();
    assert.equal(audits.length,count);
    assert.equal(Boolean(client[key]),before);
    assert.equal(element('#quotationCancelReason').attributes['aria-invalid'],'true');
    element('#quotationCancelReason').value='  Revisión con el cliente  ';
    submit();
    assert.equal(client[key],value);
    assert.deepEqual(audits.at(-1),[title,'Revisión con el cliente']);
  }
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
