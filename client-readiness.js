(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.BioClientReadiness=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
  const message='Cliente pendiente de activación: asigna un vendedor activo para generar cotizaciones.';
  function sellerFor(client,users=[]){return client?.ownerId?users.find(user=>String(user.id)===String(client.ownerId)&&user.role==='seller'&&user.status==='active'):null;}
  function issue(client,users=[]){if(!client)return 'Primero registra el cliente y asígnale un vendedor activo.';if(client.retired||client.blocked||client.status==='inactive')return 'El cliente no está activo para generar cotizaciones.';return sellerFor(client,users)?'':message;}
  function assertNewQuotations(before=[],next=[],clients=[],users=[]){const prior=new Set(before.map(item=>String(item.id)));for(const quote of next){if(prior.has(String(quote.id)))continue;const client=quote.clientId?clients.find(client=>String(client.id)===String(quote.clientId)):clients.find(client=>String(client.name||'').trim().toLowerCase()===String(quote.client||'').trim().toLowerCase());const error=issue(client,users);if(error)throw Object.assign(new Error(error),{status:409});}}
  function orderIssue(client,users=[]) {
    if(!client)return 'El cliente del pedido interno ya no está disponible.';
    if(client.retired||client.blocked||client.status==='inactive')return 'El cliente no está activo para generar pedidos internos.';
    return sellerFor(client,users)?'':'El cliente no tiene vendedor activo. Asigna un vendedor activo antes de crear el pedido interno.';
  }
  function identity(record={},clients=[],users=[]) {
    const client=clients.find(client=>record.clientId&&String(client.id)===String(record.clientId))||clients.find(client=>String(client.name||'').trim().toLowerCase()===String(record.client||'').trim().toLowerCase());
    const owner=client||record;
    const seller=users.find(user=>user.role==='seller'&&String(user.id)===String(owner.ownerId||''))||users.find(user=>user.role==='seller'&&owner.ownerSellerNumber&&String(user.sellerNumber||'')===String(owner.ownerSellerNumber))||users.find(user=>user.role==='seller'&&String(user.name||'').trim().toLowerCase()===String(owner.ownerName||record.ownerName||record.seller||'').trim().toLowerCase());
    const invalidOwner=users.some(user=>user.role!=='seller'&&((owner.ownerId&&String(user.id)===String(owner.ownerId))||(owner.ownerName&&String(user.name||'').trim().toLowerCase()===String(owner.ownerName).trim().toLowerCase())));
    const name=seller?.name||(invalidOwner?'':owner.ownerName||record.ownerName||''),number=seller?.sellerNumber||(invalidOwner?'':owner.ownerSellerNumber||record.ownerSellerNumber||'');
    return {id:seller?.id||owner.ownerId||'',name,number,label:[number,name].filter(Boolean).join(' · ')||'Sin vendedor asignado'};
  }
  return {message,sellerFor,issue,orderIssue,identity,assertNewQuotations};
});
