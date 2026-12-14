(function (root) {
  'use strict';
  const BRAND = root.PROBIOLAB_BRAND || { filePrefix: 'probiolab' };
  const q = selector => root.document?.querySelector(selector);
  const read = (key, fallback) => { try { return JSON.parse(root.localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; } };
  const text = value => String(value ?? '').trim();
  const escapeHtml = value => text(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
  const dateOf = item => item.at || item.createdAtISO || item.createdAtTimestamp || item.createdAt || item.appliedAt || item.updatedAt || item.date || item.deliveredAt || new Date(0).toISOString();
  const displayDate = value => {
    const raw = text(value), dateOnly = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dateOnly) return { date: `${dateOnly[3]}/${dateOnly[2]}/${dateOnly[1]}`, time: 'Sin hora' };
    const parsed = new Date(raw); if (Number.isNaN(parsed.getTime()) || parsed.getFullYear() <= 1970) return { date: 'Registro histórico', time: 'Sin fecha exacta' };
    return { date: parsed.toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' }), time: parsed.toLocaleTimeString('es-MX', { timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', second:'2-digit' }) };
  };
  const labels = { document: 'Documento', movement: 'Movimiento', operation: 'Operación', currency: 'Divisas', access: 'Acceso' };
  const icons = { document: 'file-check-2', movement: 'arrow-right-left', operation: 'workflow', currency: 'landmark', access: 'key-round' };
  const accessTitles={session_user_changed:'Cambio de usuario de sesión',workspace_mode_changed:'Cambio de espacio de trabajo',workspace_training_changed:'Cambio de configuración de Pruebas',user_updated:'Usuario actualizado',user_created:'Usuario creado',user_deleted:'Usuario eliminado',role_permissions_updated:'Permisos del perfil actualizados'};
  const technicalId=value=>/^(?:RECEIPT|DELIVERY|ACL)-?\d+$|^(?:AUD|LIN)-|^FXA-[a-z0-9-]+$|^quotation-cancelled:|^QUOTATION:[0-9a-f-]+$|^(?:advance|advance-application|quotation-revision|quotation-terms):/i.test(text(value));
  const deliveryStateLabel=value=>({partial:'Entrega parcial',complete:'Entrega completa',delivered:'Entregada',pending:'Pendiente de entrega',cancelled:'Entrega cancelada'})[text(value).toLowerCase()]||text(value);
  const historicalDetail=value=>text(value).replace(/(\d+) recepción\(es\) duplicadas/g,(_,count)=>`${count} ${Number(count)===1?'recepción duplicada':'recepciones duplicadas'}`);
  const manualOperationOrigins = new Map([
    ['Cliente editado', 'Clientes'],
    ['Proveedor editado', 'Proveedores'],
    ['Producto editado', 'Catálogo de productos'],
    ['Borrador de cotización descartado', 'Cotizaciones']
  ]);

  function displayReference(item,operations){
    const resolve=value=>{
      const raw=text(value);if(!raw)return '';
      if(raw.startsWith('quotation-cancelled:'))return raw.split(':')[1]||'';
      const receipt=(operations.receipts||[]).find(entry=>text(entry.id)===raw);
      if(receipt)return root.BioReceiptPresentation?.folioLabel?.(receipt)||'Recepción sin folio comercial';
      const shipment=(operations.shipments||[]).find(entry=>text(entry.id)===raw);
      if(shipment)return root.BioDeliveryPresentation?.folioLabel?.(shipment)||'Remisión sin folio comercial';
      const movement=(operations.inventoryMovements||[]).find(entry=>text(entry.id)===raw||text(entry.folio)===raw);
      if(movement)return root.BioFlowDocs?.inventoryMovementReference(movement,operations)||movement.requisitionId||'';
      if(/^LIN-/i.test(raw))return text((operations.orderLines||[]).find(entry=>text(entry.id)===raw)?.requisitionId);
      return technicalId(raw)?'':raw;
    };
    const visibleId = item.category !== 'movement' && /^MOV-/i.test(item.id) ? '' : resolve(item.id);
    return [...new Set([resolve(item.reference),visibleId].filter(value=>value&&value!=='Sin referencia'))].join(' · ')||'Sin referencia comercial';
  }
  let visible = [], auditPage = 1;
  let permanentHistory=[],historyTimer,historySequence=0;
  const workspace=()=>root.__BIO_TRAINING__===true?'training':'operational';
  function historyStatus(message){const status=q('#auditPermanentStatus');if(status)status.textContent=message;}
  async function refreshQuotationHistory(){
    if(!root.BioAccess?.can('audit')||!root.fetch||root.location?.hash!=='#auditoria')return;
    const request=++historySequence,space=workspace(),params=new URLSearchParams();
    [['q','auditSearch'],['from','auditDateFrom'],['to','auditDateTo']].forEach(([key,id])=>{const value=q(`#${id}`)?.value;if(value)params.set(key,value);});
    historyStatus('Consultando bajas en la auditoría permanente…');
    try{
      const response=await root.fetch(`/api/audit/quotation-history?${params}`,{credentials:'same-origin',headers:{'X-Bio-Workspace':space}}),body=await response.json().catch(()=>null);
      if(!response.ok)throw Error(body?.error||(response.status===404?'El servicio de bajas permanentes no está publicado (404).':'No fue posible consultar las bajas permanentes.'));
      if(!Array.isArray(body?.records))throw Error('El servicio de bajas permanentes devolvió una respuesta inválida.');
      if(request!==historySequence||workspace()!==space)return;
      permanentHistory=body.records||[];
      historyStatus(`${space==='training'?'Pruebas':'Operativo'} · ${body.truncated?'Últimas 200 bajas; usa el folio o las fechas para consultar registros anteriores.':`${permanentHistory.length} ${permanentHistory.length===1?'baja verificada':'bajas verificadas'} en el servidor.`} Horario de Ciudad de México.`);
      render();
    }catch(error){if(request===historySequence){permanentHistory=[];historyStatus(`No fue posible verificar la auditoría permanente: ${error.message}`);render();}}
  }
  function queueQuotationHistory(){root.clearTimeout?.(historyTimer);historyTimer=root.setTimeout?.(()=>refreshQuotationHistory(),300);}
  const pageSize = () => Math.max(1, Number(q('#auditPageSize')?.value || 25));

  const record = (category, origin, item, options = {}) => ({
    id: text(item.id || item.folio || `${origin}-${dateOf(item)}`), category, origin,
    title: text(options.title || item.action || item.event || item.title || item.folio || item.id || origin),
    reference: text(options.reference || item.reference || item.sourceDocumentId || item.quotationId || item.clientOrderId || item.requisitionId || item.entityId || 'Sin referencia'),
    user: text(options.user || item.userName || item.user || item.createdBy || item.updatedBy || item.by || item.confirmedBy || item.actorId || (item.eventKind==='system_reconciliation'?'Sistema':'Responsable no registrado')),
    at: dateOf(item), detail: text(options.detail || item.detail || item.notes || item.observations || item.reason || item.source || origin),
    downloadKind: options.downloadKind || '', downloadId: text(options.downloadId || item.id || item.folio || '')
  });

  const auditAmount = (amount, currency = 'MXN') => Number(amount || 0).toLocaleString('es-MX', { style: 'currency', currency, currencyDisplay: 'code' });

  function collect() {
    const operational = read('nexo-order-operations-v1', {}), rows = [];
    const access = read('nexo-access-v1', {});
    const userNames = new Map((access.users || []).map(user => [text(user.id), text(user.name)]));
    (operational.auditLog || []).forEach(item => rows.push(record('operation', 'Flujo operativo', item, { title: root.BioOrderLabels?.auditActionLabel(item.action) || item.action, reference: item.reference || item.entityId, detail: historicalDetail(item.detail || item.notes || item.observations || item.reason || item.source) })));
    const manual=read('nexo-movements',[])||[],manualIds=new Set(manual.map(item=>String(item.id)));
    (operational.inventoryMovements || []).filter(item=>!manualIds.has(String(item.id))&&!manualIds.has(String(item.folio))).forEach(item => rows.push(record('movement', 'Inventario operativo', item, { title: `${item.type === 'entry' ? 'Entrada' : 'Salida'} de almacén`, reference: item.sourceDocumentId || item.requisitionId, detail: `${item.catalog || 'Producto'} · ${item.quantity || 0} ${Number(item.quantity)===1?'ud.':'uds.'} · ${item.reason || ''}`, downloadKind: 'inventory', downloadId: item.id })));
    manual.forEach(item => {
      const origin = manualOperationOrigins.get(item.title);
      const warehouseMovement = !origin && ['entrada','salida','traspaso','merma'].includes(text(item.type).toLowerCase());
      const reference = origin ? item.reference || text(item.detail).split(' · ',1)[0] : item.reference || item.detail;
      rows.push(record(warehouseMovement?'movement':'operation', origin || (warehouseMovement?'Movimientos':'Operación'), item, {
        title:item.title || item.type || 'Movimiento', reference,
        detail: `${item.detail || item.title || item.type || 'Movimiento'}${item.evidence?.length ? ` · ${item.evidence.length} evidencia${item.evidence.length===1?'':'s'} con huella SHA-256` : ''}`
      }));
    });

    const supplierRegistrations = new Set(manual.filter(item => item.title === 'Proveedor registrado').map(item => String(item.reference)));
    for (const supplier of read('nexo-suppliers', [])) {
      if (!supplier.createdAtISO || supplierRegistrations.has(String(supplier.id))) continue;
      rows.push(record('operation', 'Proveedores', { ...supplier, id: `supplier-registration:${supplier.id}` }, {
        title: 'Proveedor registrado', reference: supplier.id, detail: `${supplier.name} · Alta de proveedor`
      }));
    }
    for (const client of read('nexo-clients', [])) {
      for (const event of (client.auditHistory || []).filter(item => item.title === 'Cartera traspasada')) {
        if (manual.some(item => item.title === 'Cartera traspasada' && String(item.reference) === String(client.internalNumber || client.id) && String(item.detail || '').includes(event.reason || ''))) continue;
        rows.push(record('operation', 'Clientes', { id: `portfolio:${client.id}:${event.at}`, at: event.at }, {
          title: 'Cartera traspasada', reference: client.internalNumber || client.id, user: event.by,
          detail: `${client.name} · ${event.before?.ownerName || 'Sin asignar'} → ${event.after?.ownerName || 'Sin asignar'} · Motivo: ${event.reason || 'No registrado'}`
        }));
      }
      const registrations = new Map((client.auditHistory || []).filter(event => event.title === 'Anticipo registrado').map(event => [event.advanceId, event]));
      for (const advance of client.advances || []) {
        const event = registrations.get(advance.id);
        const reason = event?.reason || advance.reason || 'Sin motivo registrado';
        if (event) {
          const applicationDetail = event.orderId ? ` · Aplicado a ${event.orderId}: ${auditAmount(event.applied, advance.currency)}` : '';
          rows.push(record('operation', 'Anticipos', { id: `advance:${advance.id}`, at: event.at }, {
            title: 'Anticipo registrado', reference: event.orderId || client.internalNumber || client.id, user: event.by,
            detail: `${client.name} · ${auditAmount(advance.amount, advance.currency)} · Motivo: ${reason}${applicationDetail}`
          }));
        }
        (advance.applications || []).forEach((application, index) => {
          if (!application.orderId || (application.orderId === event?.orderId && application.at === event.at && Number(application.amount) === Number(event.applied))) return;
          rows.push(record('operation', 'Anticipos', { id: `advance-application:${advance.id}:${application.orderId}:${index}`, at: application.at }, {
            title: 'Anticipo aplicado al pedido', reference: application.orderId, user: application.by,
            detail: `${client.name} · ${auditAmount(application.amount, application.currency || advance.currency)} · Anticipo ${advance.id} · Motivo del anticipo: ${reason}`
          }));
        });
      }
    }
    for (const [key, origin] of [['nexo-sales-quotations', 'Cotizaciones'], ['nexo-commercial-orders', 'Pedidos internos']]) {
      for (const document of read(key, []) || []) (document.assignmentHistory || []).forEach((event, index) => rows.push(record('document', origin, { id: `portfolio:${document.id}:${index}`, at: event.at }, {
        title: 'Responsable comercial cambiado', reference: document.id, user: event.by,
        detail: `${event.from?.name || 'Sin asignar'} → ${event.to?.name || 'Sin asignar'} · Motivo: ${event.reason || 'No registrado'}`
      })));
    }
    (read('nexo-sales-quotations',[])||[]).forEach(quotation=>(quotation.editHistory||[]).forEach((event,index)=>rows.push(record('document','Cotizaciones',{id:`quotation-revision:${quotation.id}:${index}`,at:event.at},{
      title:event.kind==='renewal'?'Cotización renovada':event.newQuotationId?'Cotización editada y sustituida':'Edición justificada de cotización',reference:quotation.id,user:event.by,
      detail:`${event.newQuotationId?`Nueva versión ${event.newQuotationId} · `:''}Motivo: ${event.reason||'No registrado'}`,downloadKind:'quotation',downloadId:quotation.id
    }))));
    (read('nexo-quotation-terms-v1',{}).audit||[]).forEach(change=>rows.push(record('operation','Configuración comercial',{id:`quotation-terms:${change.version}`,at:change.at},{title:'Textos predeterminados de cotización actualizados',reference:`Versión ${change.version}`,user:change.by,detail:`Motivo: ${change.reason||'No registrado'}`})));

    const documentSources = [
      ['nexo-sales-quotations', 'Cotizaciones', 'Cotización', 'quotation'],
      ['nexo-commercial-orders', 'Pedidos internos', 'Pedido interno', 'client_order'],
      ['nexo-purchase-orders', 'Compras internas', 'Orden de compra interna', 'purchase_order'],
      ['nexo-price-loads', 'Listas de precios', 'Comprobante de carga de precios', 'price_load']
    ];
    documentSources.forEach(([key, origin, title, kind]) => (read(key, []) || []).forEach(item => rows.push(record('document', origin, item, { title, reference: item.quotationId || item.supplierName || item.movementId, detail: item.client || item.fileName || item.productName || item.status, downloadKind: kind }))));
    (read('nexo-commercial-orders', []) || []).filter(order => order.status === 'cancelled').forEach(order => rows.push(record('document', 'Pedidos internos', { id: `order-cancelled:${order.id}`, at: order.cancelledAtISO }, { title: 'Pedido interno cancelado', reference: order.id, user: order.cancelledBy, detail: `Motivo: ${order.cancellationReason || 'No registrado'}`, downloadKind: 'client_order', downloadId: order.id })));
    const verifiedHistory=permanentHistory.filter(event=>event.workspace===workspace());
    const verifiedCancellations=new Set(verifiedHistory.filter(event=>event.eventType==='quotation_cancelled').map(event=>event.quotationId));
    (read('nexo-sales-quotations',[])||[]).filter(quotation=>!verifiedCancellations.has(quotation.id)).forEach(quotation=>(quotation.statusHistory||[]).filter(event=>event.status==='cancelled').forEach((event,index)=>rows.push(record('document','Cotizaciones',{...event,id:`quotation-cancelled:${quotation.id}:${index}`},{title:'Cotización cancelada',reference:quotation.id,user:event.by,detail:event.reason||'Motivo histórico no registrado',downloadKind:'quotation',downloadId:quotation.id}))));
    verifiedHistory.forEach(event=>rows.push(record('document',`Auditoría permanente · ${event.workspace==='training'?'Pruebas':'Operativo'}`,{id:event.id,at:event.occurredAt},{title:event.eventType==='quotation_cancelled'?'Cotización cancelada':'Cotización eliminada por restablecimiento',reference:event.quotationId,user:event.actorName||userNames.get(text(event.actorId)),detail:event.reason||'Motivo no registrado'})));
    const operationalDocuments = [
      ['supplierOrders', 'OC a proveedores', 'Orden de compra a proveedor', 'supplier_order'],
      ['supplierInvoices', 'Facturas de proveedor', 'Factura de proveedor', 'generic_document'],
      ['receipts', 'Recepciones', 'Recepción de almacén', 'generic_document'],
      ['customerInvoices', 'Facturas a clientes', 'Factura al cliente', 'generic_document'],
      ['shipments', 'Remisiones', 'Remisión de entrega', 'remision']
    ];
    operationalDocuments.forEach(([key, origin, title, kind]) => (operational[key] || []).forEach(item => {
      const document = key==='supplierOrders'&&item.approvedAt ? {...item,at:item.approvedAt} : item;
      rows.push(record('document', origin, document, { title, reference: item.supplierOrderId || item.requisitionId || (item.supplierOrderIds || []).join(', '), detail: item.supplierName || item.observations || (key==='shipments'?deliveryStateLabel(item.type||item.status):item.type||item.status), downloadKind: kind }));
    }));
    (read('nexo-fx-v1', {}).audit || []).forEach(item => rows.push(record('currency', 'Divisas', item, { title: root.BioFX?.auditPresentation?.(item)?.title || ({daily_rates_confirmed:'Actualización diaria confirmada',daily_sources_consulted:'Fuentes diarias consultadas'})[item.event] || 'Evento de divisas', reference: item.source || item.reason || (item.event==='daily_sources_consulted'?'Consulta de fuentes cambiarias':item.event==='daily_rates_confirmed'?'Tipos de cambio confirmados':'Registro de divisas'), user: item.userName })));
    (access.audit || []).forEach(item => rows.push(record('access', 'Seguridad', item, { title: accessTitles[item.type]||'Evento de acceso', reference: item.type==='session_user_changed'?'Cambio de sesión':item.entityId || `${item.before || ''} → ${item.after || ''}` })));
    const seen = new Set();
    return rows.filter(item => { const key = `${item.category}|${item.id}`; if (seen.has(key)) return false; seen.add(key); return true; }).map(item => {
      const name = userNames.get(item.user);
      if (name || /^USR-[\w-]+$/i.test(item.user)) return {...item,user:name||'Responsable no registrado'};
      return item;
    }).sort((a, b) => new Date(b.at) - new Date(a.at));
  }

  function filtered(rows = collect()) {
    const term = text(q('#auditSearch')?.value).toLocaleLowerCase('es-MX'), category = q('#auditCategory')?.value || '', from = q('#auditDateFrom')?.value || '', to = q('#auditDateTo')?.value || '';
    const day=value=>/^\d{4}-\d{2}-\d{2}$/.test(text(value))?text(value):Number.isNaN(new Date(value).getTime())?'':new Date(value).toLocaleDateString('en-CA',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'});
    return rows.filter(item => (!category || item.category === category) && (!from || day(item.at) >= from) && (!to || day(item.at) <= to) && (!term || [item.id, item.title, item.origin, item.reference, item.user, item.detail].some(value => text(value).toLocaleLowerCase('es-MX').includes(term))));
  }

  function paginate(rows, requestedPage = 1, requestedSize = 25) {
    const size = Math.max(1, Number(requestedSize) || 25), totalPages = Math.max(1, Math.ceil(rows.length / size));
    const page = Math.min(Math.max(1, Number(requestedPage) || 1), totalPages), first = (page - 1) * size, last = Math.min(first + size, rows.length);
    return { page, size, totalPages, first, last, rows: rows.slice(first, last) };
  }

  function render(resetPage = false) {
    if (!q('#auditList') || !root.BioAccess?.can('audit')) return;
    if (resetPage) auditPage = 1;
    const all = collect(); visible = filtered(all);
    const page = paginate(visible, auditPage, pageSize()); auditPage = page.page;
    const { size, totalPages, first, last, rows: pageRows } = page;
    q('#auditTotal').textContent = all.length; q('#auditDocuments').textContent = all.filter(item => item.category === 'document').length; q('#auditMovements').textContent = all.filter(item => item.category === 'movement').length; q('#auditUsers').textContent = new Set(all.map(item => item.user).filter(Boolean)).size; q('#auditResultCount').textContent = visible.length ? `Mostrando ${first + 1}–${last} de ${visible.length} registros${visible.length !== all.length ? ` · ${all.length} totales` : ''}` : `0 de ${all.length} registros`;
    const operations=read('nexo-order-operations-v1',{});
    q('#auditList').innerHTML = pageRows.map(item => { const shown = displayDate(item.at); return `<article class="audit-entry"><div class="audit-entry-main"><span class="audit-entry-icon"><i data-lucide="${icons[item.category]}"></i></span><div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.detail || (technicalId(item.id)?'Registro histórico':item.id))}</small><span class="audit-kind">${labels[item.category]}</span></div></div><div><strong>${escapeHtml(item.origin)}</strong><small>${escapeHtml(displayReference(item,operations))}</small></div><div><strong>${escapeHtml(item.user)}</strong><small>Responsable registrado</small></div><div><strong>${escapeHtml(shown.date)}</strong><small>${escapeHtml(shown.time)}</small></div>${item.downloadKind ? `<button class="audit-download" data-audit-download="${escapeHtml(item.id)}" title="Descargar documento"><i data-lucide="download"></i></button>` : '<span></span>'}</article>`; }).join('') || '<div class="audit-empty"><i data-lucide="file-search"></i><strong>No hay registros con estos filtros</strong><span>Ajusta la búsqueda o el periodo consultado.</span></div>';
    const pagination = q('#auditPagination'); if (pagination) pagination.hidden = visible.length === 0;
    if (q('#auditPageInfo')) q('#auditPageInfo').textContent = `Página ${auditPage} de ${totalPages}`;
    if (q('#auditPrevious')) q('#auditPrevious').disabled = auditPage <= 1;
    if (q('#auditNext')) q('#auditNext').disabled = auditPage >= totalPages;
    root.lucide?.createIcons();
  }

  function download(item, preview = false) {
    if (!item || !root.BioAccess?.can('audit')) return;
    const operational = read('nexo-order-operations-v1', {}), find = (key, id) => (read(key, []) || []).find(row => text(row.id || row.folio) === text(id));
    if (preview && root.BioDocumentPreview) return root.BioDocumentPreview.previewByKind(item.downloadKind, item.downloadId);
    if (item.downloadKind === 'quotation') return root.downloadSalesQuotationV2?.(find('nexo-sales-quotations', item.downloadId));
    if (item.downloadKind === 'client_order') return root.downloadCommercialOrderDocument?.(find('nexo-commercial-orders', item.downloadId));
    if (item.downloadKind === 'purchase_order') return root.downloadPurchaseOrderRecord?.(find('nexo-purchase-orders', item.downloadId));
    if (item.downloadKind === 'price_load') return root.downloadPriceLoadRecord?.(find('nexo-price-loads', item.downloadId));
    if (item.downloadKind === 'supplier_order') return root.BioOrderDocuments?.downloadSupplierOrder(item.downloadId);
    if (item.downloadKind === 'inventory') return root.BioOrderDocuments?.downloadInventoryDocument(item.downloadId);
    if (item.downloadKind === 'remision') return root.BioOrderDocuments?.downloadShipmentDocument(item.downloadId);
    const collections = ['supplierInvoices', 'receipts', 'customerInvoices'];
    const source = collections.flatMap(key => operational[key] || []).find(row => text(row.id || row.folio) === item.downloadId);
    if (source && root.BioFlowDocs) return root.BioFlowDocs.download('audit', { id: source.id || source.folio, date: source.date || source.createdAt, status: source.status || source.type || 'Registrado', client: source.customerName || source.requisitionId, supplier: source.supplierName, currency: source.currency || 'MXN', reference: item.reference, description: item.title, total: source.amount || source.amountOriginal || source.total, notes: source.observations || source.observation || item.detail });
  }

  function exportCsv() {
    if (!root.BioAccess?.can('audit')) return;
    const localDate = value => { const shown = displayDate(value); return shown.time === 'Sin hora' || shown.time === 'Sin fecha exacta' ? shown.date : `${shown.date} ${shown.time}`; };
    const quote = value => `"${text(value).replaceAll('"', '""')}"`, body = [['ID', 'Categoría', 'Registro', 'Origen', 'Referencia', 'Usuario', 'Fecha (Ciudad de México)', 'Detalle'], ...visible.map(item => [item.id, labels[item.category], item.title, item.origin, item.reference, item.user, localDate(item.at), item.detail])].map(row => row.map(quote).join(',')).join('\r\n');
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const link = root.document.createElement('a'); link.href = URL.createObjectURL(new Blob([`\uFEFF${body}`], { type: 'text/csv;charset=utf-8' })); link.download = `auditoria-${BRAND.filePrefix}-${day}.csv`; link.click(); URL.revokeObjectURL(link.href);
  }

  q('#auditList')?.addEventListener('click', event => { const button = event.target.closest('[data-audit-download]'); if (button) download(visible.find(item => item.id === button.dataset.auditDownload)); });
  [['auditTotal', ''], ['auditDocuments', 'document'], ['auditMovements', 'movement'], ['auditUsers', 'access']].forEach(([id, category]) => { const card = q(`#${id}`)?.closest('article'); if (!card) return; card.classList.add('interactive-summary'); card.tabIndex = 0; card.setAttribute('role', 'button'); card.addEventListener('click', () => { q('#auditCategory').value = category; render(true); q('#auditList').scrollIntoView({ behavior: 'smooth', block: 'start' }); }); card.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); card.click(); } }); });
  ['auditSearch', 'auditDateFrom', 'auditDateTo'].forEach(id => q(`#${id}`)?.addEventListener('input', () => {render(true);queueQuotationHistory();})); q('#auditCategory')?.addEventListener('change', () => render(true)); q('#auditPageSize')?.addEventListener('change', () => render(true));
  q('#auditPrevious')?.addEventListener('click', () => { if (auditPage > 1) { auditPage -= 1; render(); q('#auditList').scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
  q('#auditNext')?.addEventListener('click', () => { if (auditPage * pageSize() < visible.length) { auditPage += 1; render(); q('#auditList').scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
  q('#auditReset')?.addEventListener('click', () => { ['auditSearch', 'auditCategory', 'auditDateFrom', 'auditDateTo'].forEach(id => { q(`#${id}`).value = ''; }); render(true);queueQuotationHistory(); });
  q('#exportAudit')?.addEventListener('click', exportCsv); root.document?.querySelectorAll('[data-view="auditView"]').forEach(link => link.addEventListener('click', render)); root.addEventListener?.('bio:access-changed', render); root.addEventListener?.('bio:fx-changed', render);
  root.addEventListener?.('hashchange',()=>{if(root.location?.hash==='#auditoria')refreshQuotationHistory();});
  root.BioAudit = { collect, paginate, render, exportCsv, refreshQuotationHistory, preview: id => download(collect().find(item => item.id === id), true) }; render();refreshQuotationHistory();
})(window);
