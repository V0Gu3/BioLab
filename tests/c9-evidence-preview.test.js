const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('C9-04: una evidencia de imagen se presenta en la página sin cargarla en un iframe', () => {
  const source = fs.readFileSync(require.resolve('../flow-documents.js'), 'utf8');
  const elements = {};
  const area = { innerHTML: '', children: [], replaceChildren(...children) { this.children = children; }, remove() { this.removed = true; } };
  const frame = { hidden: false, before(element) { elements.area = element; } };
  const dialog = { dataset: {}, showModal() { this.open = true; } };
  const download = { lastChild: { textContent: ' Descargar PDF' } };
  const document = {
    querySelector(selector) { return ({ '#documentPreviewDialog': dialog, '#documentPreviewFrame': frame, '#documentPreviewTitle': { set textContent(value) { elements.title = value; } }, '#documentPreviewFolio': { set textContent(value) { elements.folio = value; } }, '#documentPreviewDownload': download })[selector]; },
    createElement(tag) { return tag === 'div' ? area : { tagName: tag.toUpperCase() }; }
  };
  const root = { document };
  const context = vm.createContext({ root, URL: { createObjectURL() { return 'blob:qa-image'; }, revokeObjectURL() {} }, BRAND: { name: 'PROBIOLAB' }, clean: String });
  vm.runInContext(source.slice(source.indexOf('  function previewBlob('), source.indexOf('  function present(', source.indexOf('  function previewBlob('))), context);
  const blob = new Blob(['evidencia'], { type: 'image/jpeg' });
  context.previewBlob(blob, { title: 'EVIDENCIA DE INCIDENCIA', folio: 'QA-C8-evidencia-incidencia.png', filename: 'QA-C8-evidencia-incidencia.png' });
  assert.equal(dialog.open, true);
  assert.equal(frame.hidden, true);
  assert.equal(frame.src, undefined);
  assert.equal(area.children[0].tagName, 'IMG');
  assert.equal(area.children[0].src, 'blob:qa-image');
  assert.equal(area.children[0].alt, 'Vista previa de QA-C8-evidencia-incidencia.png');
  assert.equal(download.lastChild.textContent, ' Descargar archivo');
  assert.equal(elements.title, 'EVIDENCIA DE INCIDENCIA');
  assert.equal(elements.folio, 'QA-C8-evidencia-incidencia.png');
});

test('C9-04: la política permite el visor PDF de respaldo y las imágenes blob', () => {
  const policies = [
    JSON.parse(fs.readFileSync(require.resolve('../vercel.json'), 'utf8')).headers.at(-1).headers.find(header => header.key === 'Content-Security-Policy').value,
    ...['../server/server.js', '../server/local-preview.js'].map(file => fs.readFileSync(require.resolve(file), 'utf8').match(/'Content-Security-Policy': "([^"]+)"/)[1])
  ];
  for (const policy of policies) {
    assert.match(policy, /frame-src 'self' blob:/);
    assert.match(policy, /img-src 'self' data: blob:/);
    assert.match(policy, /object-src 'none'/);
  }
});
