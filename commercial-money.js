(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BioCommercialMoney = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const n = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  const round = value => Math.round((n(value) + Number.EPSILON) * 100) / 100;
  const uniqueIds = values => [...new Set(values.filter(Boolean).map(String))];
  function itemQuotationIds(item = {}) {
    item ||= {};
    return uniqueIds([...(item.sources || []).map(source => source.quotationId), item.quotationId]);
  }
  function orderQuotationIds(order = {}) {
    const explicit = [...(order.quotationIds || []), ...(order.sourceQuotations || []).map(source => source.quotationId), ...(order.items || []).flatMap(itemQuotationIds)];
    const ids = uniqueIds(explicit);
    return ids.length ? ids : uniqueIds([order.quotationId]);
  }
  function lineQuotationIds(order = {}, line = {}, orderLines = []) {
    const direct = itemQuotationIds(line);
    if (direct.length) return direct;
    const index = orderLines.findIndex(candidate => String(candidate.id) === String(line.id));
    const byId = line.id ? (order.items || []).find(item => String(item.orderLineId || '') === String(line.id)) : null;
    const item = byId || (index >= 0 ? order.items?.[index] : null);
    const fromItem = itemQuotationIds(item);
    if (fromItem.length) return fromItem;
    const orderIds = orderQuotationIds(order);
    return orderIds.length === 1 ? orderIds : [];
  }
  function taxRate(record) {
    if (record.taxRate != null && record.taxRate !== '') return Math.max(0, n(record.taxRate));
    const buckets = record.totalsByCurrency || record.byCurrency || [];
    const taxable = buckets.reduce((sum, row) => sum + n(row.taxable ?? (n(row.subtotal) - n(row.discountTotal))), 0);
    if (taxable > 0) return round(buckets.reduce((sum, row) => sum + n(row.taxAmount), 0) / taxable * 100);
    const base = (record.items || []).reduce((sum, item) => sum + n(item.quantity) * n(item.unitPrice) * (1 - n(item.discount) / 100), 0);
    if (base > 0 && record.total != null && n(record.total) >= base - 0.01) return Math.max(0, Math.round((n(record.total) / base - 1) * 100));
    return 16;
  }
  function snapshot(record = {}, quotations = []) {
    const ids = (record.quotationIds || [record.quotationId]).filter(Boolean).map(String);
    const origins = quotations.filter(quote => ids.includes(String(quote.id)));
    const buckets = new Map();
    const items = (record.items || []).map(item => {
      const source = (item.sources || []).find(source => source.quotationId);
      const quote = origins.find(quote => String(quote.id) === String(source?.quotationId)) || (origins.length === 1 ? origins[0] : null);
      const original = quote?.items?.[n(source?.quotationLineNo) - 1] || quote?.items?.find(line => (item.productId && String(line.productId) === String(item.productId)) || (item.sku && line.sku === item.sku) || (item.number && line.number === item.number));
      const quantity = Math.max(0, n(item.quantity)), unitPrice = round(item.unitPrice ?? item.price), discount = Math.min(100, Math.max(0, n(item.discount ?? original?.discount))), rate = quote ? taxRate(quote) : item.taxRate == null ? taxRate(record) : n(item.taxRate);
      const explicitDiscount = item.discountTotal ?? item.lineDiscount ?? item.discountAmount;
      const subtotal = round(quantity * unitPrice), discountTotal = round(Math.min(subtotal, Math.max(0, explicitDiscount == null ? subtotal * discount / 100 : n(explicitDiscount)))), taxable = round(subtotal - discountTotal), taxAmount = round(taxable * rate / 100), total = round(taxable + taxAmount), currency = String(item.currency || item.sourceCurrency || quote?.currency || record.currency || 'MXN').toUpperCase();
      const row = buckets.get(currency) || { currency, subtotal: 0, discountTotal: 0, taxable: 0, taxAmount: 0, total: 0 };
      for (const [key, amount] of Object.entries({ subtotal, discountTotal, taxable, taxAmount, total })) row[key] = round(row[key] + amount);
      buckets.set(currency, row);
      return { ...item, quantity, unitPrice, discount, discountTotal, subtotal, taxable, taxRate: rate, taxAmount, total, lineTotal: total, currency };
    });
    const totalsByCurrency = [...buckets.values()], single = totalsByCurrency.length === 1 ? totalsByCurrency[0] : null;
    return { ...record, items, totalsByCurrency, currency: single?.currency || (totalsByCurrency.length > 1 ? 'MULTI' : record.currency || 'MXN'), ...(single || {}), taxRate: items.length && items.every(item => item.taxRate === items[0].taxRate) ? items[0].taxRate : null };
  }
  function effectiveSnapshot(record = {}, quotations = [], operations = {}) {
    const requestIds = new Set([record.id, ...(operations.requisitions || []).filter(request => String(request.clientOrderId) === String(record.id)).map(request => request.id)].map(String));
    const lines = (operations.orderLines || []).filter(line => requestIds.has(String(line.requisitionId)));
    const items = (record.items || []).map((item,index) => {
      const generatedId=`LIN-${record.id}-${String(index+1).padStart(3,'0')}`;
      const identityMatch=line=>(item.productId&&String(line.productId)===String(item.productId))||(item.sku&&String(line.catalog||line.sku)===String(item.sku))||(item.number&&String(line.catalog)===String(item.number));
      const matching=lines.filter(identityMatch);
      const line=lines.find(line=>String(line.id)===String(item.orderLineId||generatedId)||String(line.commercialItemId||'')===String(item.id)) || (matching.length===1?matching[0]:!lines[index]?.productId&&!lines[index]?.catalog?lines[index]:null);
      const originalQuantity=Math.max(0,n(item.quantityOriginal ?? item.quantity)), cancelled=Math.min(originalQuantity,Math.max(0,n(line?.quantityCancelled ?? item.quantityCancelled))),quantity=originalQuantity-cancelled;
      const discount=item.discountTotal ?? item.lineDiscount ?? item.discountAmount;
      return {...item,orderLineId:line?.id||item.orderLineId,quantityOriginal:originalQuantity,quantityCancelled:cancelled,quantity,
        ...(discount!=null?{discountTotal:round(n(discount)*(n(item.quantity)>0?quantity/n(item.quantity):0))}:{}),
        cancellationReason:line?.cancellationReason||item.cancellationReason||''};
    });
    return snapshot({...record,items},quotations);
  }
  function deliveryAmounts(item,quantity,previousQuantity=0) {
    const qty=Math.max(0,n(quantity)),previous=Math.max(0,n(previousQuantity)),subtotal=round(qty*n(item.unitPrice));
    const accumulatedDiscount=quantity=>round(n(item.quantity)>0?n(item.discountTotal)*quantity/n(item.quantity):quantity*n(item.unitPrice)*n(item.discount)/100);
    const discountTotal=round(accumulatedDiscount(previous+qty)-accumulatedDiscount(previous)),taxable=round(subtotal-discountTotal);
    return {quantity:qty,unitPrice:n(item.unitPrice),discount:n(item.discount),discountTotal,subtotal,taxable,total:taxable,currency:item.currency,netUnitPrice:qty?round(taxable/qty):0};
  }
  return { round, taxRate, snapshot, effectiveSnapshot, deliveryAmounts, itemQuotationIds, orderQuotationIds, lineQuotationIds };
});
