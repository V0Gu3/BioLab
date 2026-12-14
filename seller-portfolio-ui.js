(function () {
  'use strict';
  const list = document.querySelector('#accessUserList');
  if (!list || !window.BioAccess) return;
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const toast = message => { if (window.showToast) window.showToast(message); else window.alert(message); };
  const workspace = () => window.__BIO_TRAINING__ === true ? 'training' : 'operational';
  const request = async (url, options = {}) => {
    const response = await fetch(url, { credentials: 'same-origin', ...options, headers: { 'x-bio-workspace': workspace(), ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No fue posible consultar la cartera.');
    return result;
  };
  function addButtons() {
    const users = window.BioAccess.getState().users || [];
    list.querySelectorAll('.access-user-row').forEach((row, index) => {
      const user = users[index], actions = row.querySelector('.access-user-actions');
      if (user?.role !== 'seller' || !actions || actions.hidden || actions.querySelector('[data-review-seller-portfolio]')) return;
      actions.insertAdjacentHTML('afterbegin', `<button type="button" data-review-seller-portfolio="${escapeHtml(user.id)}" title="Revisar y traspasar cartera" aria-label="Revisar cartera de ${escapeHtml(user.name)}"><i data-lucide="users-round"></i></button>`);
    });
    window.lucide?.createIcons();
  }
  new MutationObserver(addButtons).observe(list, { childList: true });
  addButtons();
  function itemMarkup(kind, item, checked = false) {
    const client = kind === 'client';
    const title = client ? `${item.number ? `${item.number} · ` : ''}${item.name}` : `${item.id} · ${item.client || 'Sin cliente identificado'}`;
    const docs = client ? [...item.quotationIds, ...item.orderIds] : [];
    return `<label class="portfolio-item"><input type="checkbox" data-portfolio-${kind}="${escapeHtml(item.id)}" ${checked ? 'checked' : ''} /><span><strong>${escapeHtml(title)}</strong><small>${client ? `${item.quotationIds.length} cotización(es) · ${item.orderIds.length} pedido(s)` : kind === 'quotation' ? 'Cotización sin cliente asignado en esta cartera' : 'Pedido sin cliente asignado en esta cartera'}</small>${docs.length ? `<span class="portfolio-folios">${docs.map(escapeHtml).join(' · ')}</span>` : ''}</span></label>`;
  }
  async function openPortfolio(userId) {
    const state = window.BioAccess.getState(), user = state.users.find(item => item.id === userId);
    if (!user || user.role !== 'seller') return;
    let data;
    try { data = await request(`/api/seller-portfolio/${encodeURIComponent(userId)}`); }
    catch (error) { toast(error.message); return; }
    const targets = state.users.filter(item => item.role === 'seller' && item.status === 'active' && item.id !== userId);
    const { clients, orphanQuotations, orphanOrders, counts } = data.portfolio;
    const rows = [...clients.map(item => itemMarkup('client', item)), ...orphanQuotations.map(item => itemMarkup('quotation', item)), ...orphanOrders.map(item => itemMarkup('order', item))].join('');
    const dialog = document.createElement('dialog');
    dialog.className = 'system-dialog seller-portfolio-dialog';
    dialog.innerHTML = `<form><div class="modal-title"><div class="modal-heading"><span class="modal-icon"><i data-lucide="users-round"></i></span><div><p class="eyebrow">CARTERA COMERCIAL</p><h2>Revisar cartera de ${escapeHtml(user.name)}</h2></div></div><button type="button" class="close" data-close-portfolio aria-label="Cerrar"><i data-lucide="x"></i></button></div><div class="modal-body"><p class="portfolio-summary">${counts.clients} ${counts.clients===1?'cliente':'clientes'} · ${counts.quotations} ${counts.quotations===1?'cotización':'cotizaciones'} · ${counts.orders} ${counts.orders===1?'pedido':'pedidos'}. Selecciona los registros que pasarán al nuevo responsable.</p><label class="portfolio-select-all"><input type="checkbox" id="portfolioSelectAll" /> Seleccionar todo</label><div class="portfolio-list">${rows || '<p>No hay cartera pendiente de reasignar.</p>'}</div><div class="form-grid"><label class="field wide"><span>Nuevo vendedor responsable</span><select id="portfolioTarget" required><option value="">Selecciona un vendedor</option>${targets.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.sellerNumber || 'Sin número')} · ${escapeHtml(item.name)}</option>`).join('')}</select></label><label class="field wide"><span>Motivo del traspaso</span><textarea id="portfolioReason" rows="3" required placeholder="Indica por qué se reasigna la cartera"></textarea></label></div><p class="confirm-note">La autoría y los eventos históricos permanecen. Desde el traspaso, el vendedor elegido figurará como responsable de los registros seleccionados.</p></div><div class="modal-actions"><button type="button" class="cancel" data-close-portfolio>Cerrar</button><button type="submit" class="submit" ${!targets.length || !rows ? 'disabled' : ''}>Confirmar traspaso <i data-lucide="arrow-right-left"></i></button></div></form>`;
    document.body.append(dialog);
    const close = () => { dialog.close(); dialog.remove(); };
    dialog.querySelectorAll('[data-close-portfolio]').forEach(button => button.addEventListener('click', close));
    const checks = () => [...dialog.querySelectorAll('.portfolio-list input[type="checkbox"]')];
    dialog.querySelector('#portfolioSelectAll').addEventListener('change', event => checks().forEach(input => { input.checked = event.target.checked; }));
    dialog.querySelector('.portfolio-list').addEventListener('change', () => { dialog.querySelector('#portfolioSelectAll').checked = checks().length > 0 && checks().every(input => input.checked); });
    dialog.querySelector('form').addEventListener('submit', async event => {
      event.preventDefault();
      const selected = kind => [...dialog.querySelectorAll(`[data-portfolio-${kind}]:checked`)].map(input => input.getAttribute(`data-portfolio-${kind}`));
      const body = { sourceId: userId, targetId: dialog.querySelector('#portfolioTarget').value, reason: dialog.querySelector('#portfolioReason').value.trim(), clientIds: selected('client'), quotationIds: selected('quotation'), orderIds: selected('order') };
      if (!body.targetId || !body.reason || !(body.clientIds.length || body.quotationIds.length || body.orderIds.length)) return toast('Selecciona registros, vendedor de destino y motivo.');
      const button = dialog.querySelector('[type="submit"]'); button.disabled = true;
      try { await window.BioPersistence?.flush?.({ throwOnError: true }); const result = await request('/api/seller-portfolio/transfer', { method: 'POST', body: JSON.stringify(body) }); toast(`Se traspasaron ${result.moved.clients} clientes, ${result.moved.quotations} cotizaciones y ${result.moved.orders} pedidos.`); window.location.reload(); }
      catch (error) { button.disabled = false; toast(error.message); }
    });
    dialog.showModal(); window.lucide?.createIcons();
  }
  list.addEventListener('click', event => { const button = event.target.closest('[data-review-seller-portfolio]'); if (button) openPortfolio(button.dataset.reviewSellerPortfolio); });
})();
