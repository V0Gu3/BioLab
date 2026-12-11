const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('el alta de cliente explica el formato del RFC inválido junto al campo', () => {
  const listeners = new Map(), messages = [];
  const label = { classList: { add() {}, remove() {} }, querySelector() { return null; }, append(node) { messages.push(node.textContent); } };
  const field = {
    id: 'newClientRfc', type: 'text', value: 'RFC-INVALIDO', required: false, disabled: false,
    validity: { valueMissing: false, typeMismatch: false, patternMismatch: true },
    classList: { add() {}, remove() {} },
    closest(selector) { return selector === '[hidden]' ? null : label; },
    matches() { return true; }, getAttribute() { return null; }, setAttribute() {}, removeAttribute() {},
    checkValidity() { return !this.validity.patternMismatch; }
  };
  const document = {
    addEventListener(name, callback) { listeners.set(name, callback); }, querySelector() { return null; },
    createElement() { return { dataset: {}, className: '', setAttribute() {}, append(...parts) { this.textContent = parts.map(part => part.textContent || '').join(''); } }; },
    createTextNode(text) { return { textContent: text }; }
  };
  const window = { lucide: { createIcons() {} } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../form-validation.js'), 'utf8'), { document, window, CSS: { escape: value => value } });
  listeners.get('invalid')({ target: field, preventDefault() {} });
  assert.match(messages.join(' '), /RFC válido: 12 caracteres para persona moral o 13 para persona física/);
  field.value = 'ABC010101ABC'; field.validity.patternMismatch = false;
  assert.equal(window.BioFormValidation.validateField(field), true);
});
