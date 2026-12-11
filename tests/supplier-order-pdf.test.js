const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../orders-core');
const docs = require('../flow-documents');

class PdfCapture {
  constructor() { this.texts = []; }
  setFillColor() {} rect() {} setTextColor() {} setFont() {} setFontSize() {} roundedRect() {} setDrawColor() {} line() {} addPage() {} setPage() {}
  getNumberOfPages() { return 1; }
  splitTextToSize(text) { return [String(text)]; }
  text(value) { this.texts.push(Array.isArray(value) ? value.join(' ') : String(value)); }
}

test('la OC en USD muestra contacto e IVA calculado por partida', () => {
  const links = [{ orderLineId: 'L-1', quantity: 2, unitPrice: 25, currency: 'USD' }];
  const financial = core.supplierOrderPdfFinancials(links, [{ id: 'L-1', taxRate: 16 }]);
  assert.deepEqual(financial, { items: [{ subtotal: 50, taxRate: 16, taxAmount: 8, total: 58 }], subtotal: 50, taxAmount: 8, total: 58 });
  const doc = docs.create('supplier_order', {
    id: 'OC-QA', supplier: 'Proveedor QA', supplierContact: 'Ana Pérez', supplierPhone: '5551234567', supplierEmail: 'ana@example.test',
    currency: 'USD', items: [{ catalog: 'QA-1', description: 'Reactivo', quantity: 2, unitPrice: 25, currency: 'USD', ...financial.items[0] }],
    totalsByCurrency: [{ currency: 'USD', subtotal: financial.subtotal, taxAmount: financial.taxAmount, total: financial.total }], total: financial.total
  }, PdfCapture);
  for (const expected of ['PROVEEDOR', 'Proveedor QA', 'CONTACTO', 'Ana Pérez', 'TELÉFONO', '5551234567', 'CORREO', 'ana@example.test', 'IVA USD', 'TOTAL USD']) assert.ok(doc.texts.includes(expected), expected);
  assert.ok(doc.texts.some(text => text.includes('USD') && text.includes('8.00')));
  assert.ok(doc.texts.some(text => text.includes('USD') && text.includes('58.00')));
});

test('la tasa cero se conserva y no agrega IVA a la OC', () => {
  const financial = core.supplierOrderPdfFinancials([{ orderLineId: 'L-0', quantity: 1, unitPrice: 25 }], [{ id: 'L-0', taxRate: 0 }]);
  assert.equal(financial.taxAmount, 0);
  assert.equal(financial.total, 25);
});
