(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.BioClientAdvances=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const cents=value=>Math.round((Number(value||0)+Number.EPSILON)*100);
  const cash=value=>value/100;
  const day=at=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at));
  const totals=order=>order.totalsByCurrency?.length?order.totalsByCurrency:[{currency:order.currency,total:order.total}];
  function applied(order,currency){return cash((order.advanceApplications||[]).filter(row=>row.currency===currency).reduce((sum,row)=>sum+cents(row.amount),0));}
  function outstanding(order,currency){return cash(Math.max(0,cents(totals(order).find(row=>row.currency===currency)?.total)-cents(applied(order,currency))));}
  function summary(order){return totals(order).map(row=>({currency:row.currency,total:Number(row.total||0),applied:applied(order,row.currency),outstanding:outstanding(order,row.currency)}));}
  function reconcile(client,orders,actor,at){
    const next=JSON.parse(JSON.stringify(client));let changed=false;
    for(const order of orders){
      if(String(order.clientId)!==String(client.id)||order.status!=='active')continue;
      for(const application of order.advanceApplications||[]){
        const advance=(next.advances||[]).find(row=>row.id===application.advanceId);
        if(!advance||advance.currency!==application.currency)throw Error('No se encontró el saldo que respalda la aplicación del pedido.');
        const exists=(advance.applications||[]).some(row=>row.orderId===order.id&&row.currency===application.currency&&cents(row.amount)===cents(application.amount)&&row.at===application.at);
        if(exists)continue;
        if(cents(advance.availableAmount)<cents(application.amount))throw Error('El historial del saldo requiere conciliación antes de registrar otro pago.');
        advance.applications=[...(advance.applications||[]),{...application,orderId:order.id}];advance.availableAmount=cash(cents(advance.availableAmount)-cents(application.amount));
        for(const reservation of advance.reservations||[])if(reservation.status==='reserved'&&reservation.quotationId===application.quotationId)Object.assign(reservation,{status:'consumed',orderId:order.id,consumedAt:application.at,consumedAmount:application.amount,releasedAmount:cash(Math.max(0,cents(reservation.amount)-cents(application.amount)))});
        if(advance.availableAmount===0)advance.status='applied';changed=true;
      }
    }
    if(changed){next.updatedAt=at;next.auditHistory=[...(next.auditHistory||[]),{at,by:actor,title:'Saldo conciliado con aplicaciones confirmadas',reason:'Se preserva la aplicación ya registrada en el pedido; no se cobra de nuevo.'}];}
    return next;
  }
  function settle(order,client,quotations,actor,at){
    const next=JSON.parse(JSON.stringify({order,client,quotations})),o=next.order,c=next.client,remaining=new Map(totals(o).map(row=>[row.currency,cents(outstanding(o,row.currency))])),applications=[];
    for(const q of next.quotations){
      const reservations=(q.advanceReservations||[]).filter(row=>row.status==='reserved');
      if(Object.values(q.advanceRequestedByCurrency||{}).some(value=>Number(value)>0)&&!reservations.length)throw Error(`El saldo solicitado en ${q.id} no tiene una reserva disponible. Actualiza la cotización.`);
      for(const reservation of reservations){
        const a=(c.advances||[]).find(row=>row.id===reservation.advanceId),ledger=a?.reservations?.find(row=>row.quotationId===q.id&&row.status==='reserved'&&row.currency===reservation.currency&&cents(row.amount)===cents(reservation.amount));
        if(!a||!ledger||a.currency!==reservation.currency||!remaining.has(a.currency)||['expired','cancelled'].includes(a.status)||!a.expiresAtISO||String(a.expiresAtISO).slice(0,10)<day(at))throw Error(`La reserva de saldo de ${q.id} ya no está disponible en su moneda y vigencia.`);
        const reserved=cents(reservation.amount),available=cents(a.availableAmount),amount=Math.min(reserved,remaining.get(a.currency));
        const others=(a.reservations||[]).filter(row=>row!==ledger&&row.status==='reserved').reduce((sum,row)=>sum+cents(row.amount),0);
        if(reserved<=0||available-others<amount)throw Error(`El saldo reservado de ${q.id} no alcanza; no se activó el pedido.`);
        a.availableAmount=cash(available-amount);if(a.availableAmount===0)a.status='applied';
        const state={status:'consumed',orderId:o.id,consumedAt:at,consumedAmount:cash(amount),releasedAmount:cash(reserved-amount)};Object.assign(ledger,state);Object.assign(reservation,state);
        if(amount>0){const application={advanceId:a.id,quotationId:q.id,orderId:o.id,amount:cash(amount),currency:a.currency,at,by:actor};a.applications=[...(a.applications||[]),application];applications.push(application);remaining.set(a.currency,remaining.get(a.currency)-amount);}
      }
    }
    o.advanceApplications=[...(o.advanceApplications||[]),...applications];o.advanceReservations=next.quotations.flatMap(q=>q.advanceReservations||[]);o.advanceSettlementChecked=true;o.advanceReservationSettlementChecked=true;o.advanceSettlementAt=at;
    o.paymentSummary=summary(o);
    if(o.advanceReservations.length){c.updatedAt=at;c.auditHistory=[...(c.auditHistory||[]),{at,by:actor,title:'Saldo a favor aplicado al pedido',reason:o.id,applications}];}
    return {...next,applications};
  }
  function register(client,order,input,actor,at,id){
    const c=JSON.parse(JSON.stringify(client)),o=order?JSON.parse(JSON.stringify(order)):null,currency=String(input.currency||'').toUpperCase(),amount=cents(input.amount),today=day(at);
    if(!Number.isFinite(Number(input.amount))||amount<=0||!['MXN','USD','CAD','EUR'].includes(currency)||!String(input.reason||'').trim())throw Error('Indica importe positivo, moneda y motivo del saldo.');
    const received=String(input.receivedAtISO||''),expires=String(input.expiresAtISO||'');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(received)||!/^\d{4}-\d{2}-\d{2}$/.test(expires)||received>today||expires<received||expires<today)throw Error('Revisa las fechas de recepción y vigencia del saldo.');
    if(o&&(o.status!=='active'||!totals(o).some(row=>row.currency===currency)))throw Error('Selecciona un pedido activo que tenga pendiente en la moneda del saldo.');
    const used=o?Math.min(amount,cents(outstanding(o,currency))):0;
    if(o&&used<=0)throw Error('El pedido ya está liquidado en esta moneda.');
    const application=o?{advanceId:id,orderId:o.id,amount:cash(used),currency,at,by:actor}:null;
    const advance={id,requestId:input.requestId,amount:cash(amount),availableAmount:cash(amount-used),currency,receivedAtISO:received,expiresAtISO:expires,status:amount===used?'applied':'available',reason:String(input.reason).trim(),applications:application?[application]:[]};
    c.advances=[...(c.advances||[]),advance];c.updatedAt=at;c.auditHistory=[...(c.auditHistory||[]),{at,by:actor,title:'Anticipo registrado',reason:advance.reason,advanceId:id,amount:advance.amount,currency,orderId:o?.id||null,applied:cash(used)}];
    if(o){o.advanceApplications=[...(o.advanceApplications||[]),application];o.paymentSummary=summary(o);o.advanceSettlementChecked=true;}
    return {client:c,order:o,advance,applied:cash(used)};
  }
  return {applied,outstanding,summary,settle,register,reconcile};
});
