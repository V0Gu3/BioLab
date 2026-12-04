const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadAudit(seed, allowed = true, options = {}) {
  const values = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.stringify(value)]));
  const window = { localStorage: { getItem: key => values.get(key) ?? null }, BioAccess: { can: permission => permission === 'audit' && allowed }, addEventListener() {},...options };
  const context = { window, URL, URLSearchParams, Blob, console };
  vm.runInNewContext(fs.readFileSync(require.resolve('../audit.js'), 'utf8'), context);
  return window.BioAudit;
}

test('consolida documentos, movimientos, operación, divisas y accesos', () => {
  const audit = loadAudit({
    'nexo-order-operations-v1': { auditLog: [{ id: 'AUD-1', action: 'Pedido confirmado', at: '2026-08-30T10:00:00Z' }], inventoryMovements: [{ id: 'INV-1', type: 'entry', quantity: 2, at: '2026-08-30T11:00:00Z' }], supplierOrders: [{ id: 'OCP-1', createdAt: '2026-08-30' }], supplierInvoices: [], receipts: [], customerInvoices: [], shipments: [{ id: 'REM-1', date: '2026-08-30' }] },
    'nexo-sales-quotations': [{ id: 'COT-1', createdAtISO: '2026-08-30T09:00:00Z' }],
    'nexo-commercial-orders': [{ id: 'OC-1', createdAtISO: '2026-08-30T09:30:00Z' }],
    'nexo-fx-v1': { audit: [{ id: 'FXA-1', event: 'rates_updated', at: '2026-08-30T07:00:00Z' }] },
    'nexo-access-v1': { audit: [{ id: 'ACL-1', type: 'user_updated', at: '2026-08-30T08:00:00Z' }] }
  });
  const rows = audit.collect();
  assert.deepEqual([...new Set(rows.map(row => row.category))].sort(), ['access', 'currency', 'document', 'movement', 'operation']);
  assert.equal(rows.some(row => row.id === 'OCP-1' && row.downloadKind === 'supplier_order'), true);
  assert.equal(rows.some(row => row.id === 'REM-1' && row.downloadKind === 'remision'), true);
});

test('la API conserva la comprobación del permiso de auditoría', () => {
  const audit = loadAudit({}, false);
  assert.equal(typeof audit.collect, 'function');
  assert.equal(typeof audit.render, 'function');
  assert.match(fs.readFileSync(require.resolve('../audit.js'), 'utf8'), /BioAccess\?\.can\('audit'\)/);
});

test('C9-02: Vercel publica la consulta permanente por el servidor de auditoría', () => {
  const config = JSON.parse(fs.readFileSync(require.resolve('../vercel.json'), 'utf8'));
  const route = config.rewrites.find(item => item.source === '/api/audit/quotation-history');
  assert.equal(route?.destination, '/api/internal-orders-handler?__forward_path=audit/quotation-history');
  assert.equal(typeof require('../api/internal-orders-handler'), 'function');
});

test('C9-02: una respuesta HTML 404 muestra un aviso legible', async () => {
  const status = { textContent: '' };
  const audit = loadAudit({}, true, {
    location: { hash: '#auditoria' },
    document: { querySelector: selector => selector === '#auditPermanentStatus' ? status : null, querySelectorAll: () => [] },
    fetch: async () => ({ ok: false, status: 404, json: async () => { throw new SyntaxError('Unexpected token'); } })
  });
  await audit.refreshQuotationHistory();
  assert.match(status.textContent, /servicio de bajas permanentes no está publicado \(404\)/);
  assert.doesNotMatch(status.textContent, /Unexpected token/);
});

test('C8-04: Auditoría conserva una fila por cancelación con folio, motivo y responsable',()=>{
  const audit=loadAudit({'nexo-sales-quotations':[{id:'COT-QA',status:'cancelled',createdAtISO:'2026-11-30T12:00:00Z',statusHistory:[{status:'cancelled',at:'2026-11-30T13:00:00Z',by:'Usuario QA',reason:'Motivo de cancelación QA'}]}]});
  const row=audit.collect().find(row=>row.title==='Cotización cancelada');
  assert.equal(row.reference,'COT-QA');assert.equal(row.user,'Usuario QA');assert.equal(row.detail,'Motivo de cancelación QA');assert.equal(row.downloadId,'COT-QA');
});

test('C8-04: la vista consulta la identidad autenticada y conserva bajas sin documento, aisladas por espacio',async()=>{
  const location={hash:'#panel'},requests=[];
  const audit=loadAudit({'nexo-sales-quotations':[{id:'COT-QA',status:'cancelled',statusHistory:[{status:'cancelled',by:'Nombre de la copia local',reason:'Motivo local'}]}]},true,{__BIO_TRAINING__:true,location,fetch:async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>({records:[{id:'IMM-1',quotationId:'COT-QA',eventType:'quotation_cancelled',actorName:'Usuario autenticado',actorId:'QA1',occurredAt:'2026-12-01T04:00:00Z',reason:'Motivo verificado',workspace:'training'},{id:'IMM-2',quotationId:'COT-BORRADA',eventType:'quotation_removed_by_reset',actorName:'Desarrollo',actorId:'DEV1',occurredAt:'2026-11-30T15:00:00Z',reason:'Restablecimiento autorizado',workspace:'training'},{id:'OTRO',quotationId:'COT-OPERATIVO',eventType:'quotation_cancelled',workspace:'operational'}]})};}});
  assert.equal(requests.length,0);location.hash='#auditoria';await audit.refreshQuotationHistory();
  assert.equal(requests.length,1);assert.equal(requests[0].options.headers['X-Bio-Workspace'],'training');
  const rows=audit.collect(),cancelled=rows.filter(row=>row.title==='Cotización cancelada');
  assert.equal(cancelled.length,1);assert.equal(cancelled[0].user,'Usuario autenticado · QA1');assert.equal(cancelled[0].detail,'Motivo verificado');
  assert.ok(rows.some(row=>row.reference==='COT-BORRADA'&&row.user==='Desarrollo · DEV1'));
  assert.ok(!rows.some(row=>row.reference==='COT-OPERATIVO'));
});

test('separa cambios de catálogo de movimientos físicos y evita duplicados por folio',()=>{
  const audit=loadAudit({'nexo-movements':[{id:'SAL-1',type:'salida',user:'Andrés Torres'},{id:'EDIT-1',type:'precio',title:'Producto editado',updatedBy:'Andrés Torres'}],'nexo-order-operations-v1':{inventoryMovements:[{id:'TECH-1',folio:'SAL-1',type:'exit'}]}});
  const rows=audit.collect();
  assert.equal(rows.filter(row=>row.category==='movement').length,1);
  assert.equal(rows.find(row=>row.id==='EDIT-1').category,'operation');
  assert.equal(rows.find(row=>row.id==='EDIT-1').user,'Andrés Torres');
});

test('la vista de auditoría pagina los registros filtrados sin limitar la exportación', () => {
  const source = fs.readFileSync(require.resolve('../audit.js'), 'utf8');
  const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
  assert.match(source, /paginate\(visible, auditPage, pageSize\(\)\)/);
  assert.match(source, /auditPageSize/);
  assert.match(source, /Página \$\{auditPage\} de \$\{totalPages\}/);
  assert.match(source, /\.\.\.visible\.map\(item =>/);
  assert.match(html, /id="auditPagination"/);
  assert.match(html, /id="auditPrevious"/);
  assert.match(html, /id="auditNext"/);
});

test('la paginación limita a 25 registros y ajusta páginas fuera de rango', () => {
  const audit = loadAudit({});
  const rows = Array.from({ length: 61 }, (_, index) => ({ id: `AUD-${index + 1}` }));
  const second = audit.paginate(rows, 2, 25);
  assert.equal(second.page, 2);
  assert.equal(second.totalPages, 3);
  assert.equal(second.first, 25);
  assert.equal(second.last, 50);
  assert.equal(second.rows.length, 25);
  const adjusted = audit.paginate(rows, 99, 25);
  assert.equal(adjusted.page, 3);
  assert.equal(adjusted.rows.length, 11);
});

test('C9-08: Auditoría muestra referencias comerciales y traduce el cambio de sesión',()=>{
  const fields=new Map(),document={querySelector(selector){if(!fields.has(selector))fields.set(selector,{value:'',textContent:'',innerHTML:'',hidden:false,addEventListener(){},closest(){return null}});return fields.get(selector)},querySelectorAll(){return[]}};
  const audit=loadAudit({'nexo-order-operations-v1':{receipts:[{id:'RECEIPT-1796251431178',reference:'FACT-QA-08'}],shipments:[{id:'DELIVERY-1796163953032',folio:'REM-QA-08',type:'partial'}]},'nexo-sales-quotations':[{id:'COT-QA-08',statusHistory:[{status:'cancelled',at:'2026-12-02T12:00:00Z',by:'QA',reason:'Prueba'}]}],'nexo-fx-v1':{audit:[{id:'FXA-1796388094832-ik8k',event:'daily_sources_consulted',at:'2026-12-02T11:00:00Z'}]},'nexo-access-v1':{audit:[{id:'ACL-1796358429595',type:'session_user_changed',at:'2026-12-02T13:00:00Z'}]}},true,{document,BioReceiptPresentation:require('../receipt-presentation'),BioDeliveryPresentation:require('../delivery-presentation'),lucide:{createIcons(){}}});
  audit.render();const html=fields.get('#auditList').innerHTML;
  assert.match(html,/Cambio de usuario de sesión/);assert.match(html,/COT-QA-08/);
  assert.match(html,/FACT-QA-08/);assert.match(html,/REM-QA-08/);assert.match(html,/Entrega parcial/);assert.match(html,/Consulta de fuentes cambiarias/);
  assert.doesNotMatch(html.replace(/<[^>]*>/g,''),/quotation-cancelled:|RECEIPT-1796251431178|DELIVERY-1796163953032|ACL-1796358429595|FXA-1796388094832-ik8k|session_user_changed|Remisión de entrega partial/);
});

test('C9-08: la baja permanente muestra el folio sin su identificador técnico',async()=>{
  const fields=new Map(),document={querySelector(selector){if(!fields.has(selector))fields.set(selector,{value:'',textContent:'',innerHTML:'',hidden:false,addEventListener(){},closest(){return null}});return fields.get(selector)},querySelectorAll(){return[]}};
  const audit=loadAudit({},true,{document,location:{hash:'#auditoria'},fetch:async()=>({ok:true,json:async()=>({records:[{id:'QUOTATION:3e255608-f8f2-4444-afbd-4c1432221fc5',quotationId:'COT-261202-0001',eventType:'quotation_cancelled',actorName:'Administrador PROBIOLAB',occurredAt:'2026-12-02T16:39:46Z',reason:'QA C9 prueba de baja',workspace:'training'}]})}),__BIO_TRAINING__:true,lucide:{createIcons(){}}});
  await audit.refreshQuotationHistory();const html=fields.get('#auditList').innerHTML.replace(/<[^>]*>/g,'');
  assert.match(html,/COT-261202-0001/);assert.match(html,/QA C9 prueba de baja/);assert.doesNotMatch(html,/QUOTATION:3e255608/);
  assert.match(fields.get('#auditPermanentStatus').textContent,/Pruebas · 1 baja verificada en el servidor\./);
});

test('C9-08: los detalles históricos de conciliación muestran recepciones con número correcto',()=>{
  const audit=loadAudit({'nexo-order-operations-v1':{auditLog:[
    {id:'AUD-ZERO',action:'historical_purchase_receipt_reconciled',notes:'0 partidas conciliadas y 0 recepción(es) duplicadas excluidas del avance sin eliminar su evidencia.'},
    {id:'AUD-ONE',action:'historical_purchase_receipt_reconciled',detail:'1 partida conciliada y 1 recepción(es) duplicadas excluidas del avance sin eliminar su evidencia.'}
  ]}});
  const rows=audit.collect();
  assert.match(rows.find(row=>row.id==='AUD-ZERO').detail,/0 recepciones duplicadas/);
  assert.match(rows.find(row=>row.id==='AUD-ONE').detail,/1 recepción duplicada/);
});
