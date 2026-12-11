(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.BioQuotationConversion=api;
})(typeof window!=='undefined'?window:globalThis,function(){
  const validDate=value=>{if(!value)return null;const date=new Date(value);return !Number.isNaN(date.getTime())?date:null};
  const expirationDate=quotation=>validDate(quotation?.expiresAtISO)||validDate(quotation?.expiresAt);
  function isExpired(quotation,{now=new Date(),missingIsExpired=false}={}){
    if(['expired','vencida'].includes(String(quotation?.status||'').trim().toLowerCase()))return true;
    const expires=expirationDate(quotation);
    return expires?expires.getTime()<now.getTime():missingIsExpired;
  }
  const isSuperseded=quotation=>String(quotation?.status||'').toLowerCase()==='superseded'||Boolean(quotation?.supersededBy);
  function sameRevisionClient(source, replacement) {
    if (source.clientId) return String(source.clientId) === String(replacement.clientId || '');
    const clientKey = value => String(value || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const original = clientKey(source.client);
    return Boolean(original) && original === clientKey(replacement.client);
  }
  function validRenewal(source,replacement,now=new Date()){
    return isExpired(source,{now})&&!isExpired(replacement,{now,missingIsExpired:true});
  }
  function revise(quotations,sourceId,newQuotation,{reason,actor,at,kind='edit'}={}){
    const source=quotations.find(item=>String(item.id)===String(sourceId));
    const now=new Date(at||Date.now()),renewal=kind==='renewal';
    if(!source||isSuperseded(source)||['cancelled','required'].includes(String(source.status||'').toLowerCase())||source.locked||source.commercialOrderId||source.internalOrderId||(!renewal&&isExpired(source,{now})))throw new Error(renewal?'La cotización original ya no admite renovación. Actualiza el historial.':'La cotización original ya no está vigente para editarse. Actualiza el historial.');
    if(!String(reason||'').trim()||!String(actor||'').trim()||!at||!newQuotation?.id||quotations.some(item=>String(item.id)===String(newQuotation.id)))throw new Error('La nueva versión requiere folio, justificación y responsable.');
    if(!sameRevisionClient(source,newQuotation))throw new Error('La nueva versión debe conservar el mismo cliente.');
    if(renewal&&!validRenewal(source,newQuotation,now))throw new Error('La renovación requiere una cotización vencida y una nueva vigencia.');
    const revisionNumber=Math.max(1,Number(source.revisionNumber)||1)+1;
    const previous={...source,status:'superseded',supersededBy:newQuotation.id,supersededAtISO:at,supersededReason:String(reason).trim(),editHistory:[...(source.editHistory||[]),{at,by:actor,reason:String(reason).trim(),newQuotationId:newQuotation.id,...(renewal?{kind}: {})}],statusHistory:[...(source.statusHistory||[]),{status:'superseded',at,by:actor,reason:String(reason).trim(),reference:newQuotation.id}]};
    const current={...newQuotation,revisionOf:source.id,rootQuotationId:source.rootQuotationId||source.id,revisionNumber,revisionReason:String(reason).trim(),...(renewal?{revisionKind:kind}: {}),statusHistory:[...(newQuotation.statusHistory||[]),{status:renewal?'renewal_issued':'revision_issued',at,by:actor,reference:source.id,reason:String(reason).trim()}]};
    return {quotations:[current,...quotations.map(item=>String(item.id)===String(source.id)?previous:item)],previous,current};
  }
  const itemIsComplete=item=>Number(item?.quantity)>0&&Number.isFinite(Number(item?.unitPrice))&&Number(item?.unitPrice)>=0;
  const check=(state,code,message,section,action,role,fix)=>({state,code,message,section,action,role,fix});
  function assess(quotation,{canConvert=true,now=new Date()}={}){
    const checks=[];
    if(!quotation)return {ok:false,checks:[check('blocking','quotation_missing','No se encontró la cotización seleccionada.','Historial de cotizaciones','Actualiza el historial e inténtalo de nuevo.',null,'refresh')]};
    if(!canConvert)checks.push(check('blocking','permission_denied','No tienes permiso para convertir esta cotización. Solicita autorización a un supervisor o administrador.','Permisos','Solicita el permiso “Convertir cotizaciones en OC”.','Supervisor o administrador'));
    if(quotation.status==='cancelled')checks.push(check('blocking','quotation_cancelled','La cotización está cancelada y no puede convertirse.','Historial de cotizaciones','Genera una nueva cotización si la operación continúa.',null,'new'));
    if(isSuperseded(quotation))checks.push(check('blocking','quotation_superseded',`La cotización fue sustituida por ${quotation.supersededBy||'una versión nueva'} y no puede convertirse.`,'Historial de cotizaciones','Usa la versión vigente para crear el pedido interno.',null,'refresh'));
    if(quotation.commercialOrderId)checks.push(check('blocking','already_converted',`La cotización ya fue convertida al pedido interno ${quotation.commercialOrderId}.`,'Pedidos internos','Abre el pedido vinculado para continuar el flujo.',null,'order'));
    if(!quotation.commercialOrderId&&isExpired(quotation,{now,missingIsExpired:true}))checks.push(check('blocking','quotation_expired',`La cotización venció el ${quotation.expiresAt||'día registrado'}. Actualiza la vigencia o genera una nueva versión.`,'Vigencia','Genera una nueva cotización con vigencia vigente.',null,'new'));
    const items=Array.isArray(quotation.items)?quotation.items:[];
    if(!items.length)checks.push(check('blocking','missing_items','La cotización no tiene productos para convertir.','Productos','Agrega al menos una partida con cantidad y precio válidos.',null,'new'));
    const invalidItems=items.filter(item=>!itemIsComplete(item));
    if(invalidItems.length)checks.push(check('blocking','invalid_items',`Hay ${invalidItems.length} partida${invalidItems.length===1?'':'s'} sin cantidad o precio válido.`,`Productos y condiciones`,`Corrige las partidas incompletas antes de emitir una nueva versión.`,null,'new'));
    if(!String(quotation.client||'').trim())checks.push(check('blocking','missing_client','Falta el cliente de la cotización.','Datos comerciales','Completa el cliente antes de emitir una nueva versión.',null,'new'));
    const identity=[quotation.contact,quotation.email,quotation.phone].filter(value=>String(value||'').trim());
    if(!identity.length)checks.push(check('warning','client_contact_missing','El cliente no tiene datos de contacto en esta cotización. La conversión es posible, pero conviene completar el expediente comercial.','Clientes','Abrir cliente para complementar los datos.',null,'clients'));
    if(!quotation.acceptance)checks.push(check('warning','acceptance_pending','La aceptación del cliente todavía no está registrada. Podrás capturar el documento del cliente, cotización firmada, correo o depósito antes de activar el pedido.','Pedidos internos','Continuar al pedido generado y registrar la aceptación.',null,'acceptance'));
    if(!checks.some(item=>item.state==='blocking'))checks.unshift(check('correct','ready','Cotización vigente, con cliente y partidas válidas para generar el pedido interno.','Conversión','Puedes generar el pedido interno.'));
    return {ok:!checks.some(item=>item.state==='blocking'),checks};
  }
  return {assess,isExpired,isSuperseded,sameRevisionClient,validRenewal,revise};
});
