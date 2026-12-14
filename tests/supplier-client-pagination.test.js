'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const supplierRenderer = app.slice(app.indexOf('function renderSupplierGrid(){'), app.indexOf('function render(){'));
const clientRenderer = app.slice(app.indexOf("function renderClients(query=''){"), app.indexOf('const baseRenderClients=renderClients;'));

test('proveedores busca por contacto y producto y pagina toda la lista', () => {
  const fields = new Map();
  const $ = selector => {
    if (!fields.has(selector)) fields.set(selector, { value: '', innerHTML: '', textContent: '', querySelectorAll: () => [] });
    return fields.get(selector);
  };
  $('#supplierPageSize').value = '12';
  const suppliers = Array.from({ length: 29 }, (_, index) => ({
    id: `PR-${index + 1}`, name: `Proveedor ${String(index + 1).padStart(2, '0')}`,
    contact: `Contacto ${index + 1}`, email: `p${index + 1}@ejemplo.com`, phone: '',
  }));
  const products = [{ id: 'P1', supplierId: 'PR-29', number: '16999', sku: 'GLY-QA', name: 'Glycine' }];
  const context = vm.createContext({ $, suppliers, products, searchKey: value => String(value || '').toLowerCase(), escapeHtml: String, lucide: { createIcons() {} } });
  vm.runInContext(`let supplierPage=1;\n${supplierRenderer}`, context);
  vm.runInContext('renderSupplierGrid()', context);
  assert.equal(($('#supplierGrid').innerHTML.match(/class="supplier-card"/g) || []).length, 12);
  assert.equal($('#supplierPageInfo').textContent, 'Página 1 de 3');
  vm.runInContext('supplierPage=3;renderSupplierGrid()', context);
  assert.equal(($('#supplierGrid').innerHTML.match(/class="supplier-card"/g) || []).length, 5);
  $('#supplierSearch').value = 'GLY-QA';
  vm.runInContext('renderSupplierGrid()', context);
  assert.match($('#supplierGrid').innerHTML, /Proveedor 29/);
  assert.equal($('#supplierResultCount').textContent, '1 de 29 proveedores');
  $('#supplierSearch').value = 'contacto 4';
  vm.runInContext('renderSupplierGrid()', context);
  assert.match($('#supplierGrid').innerHTML, /Proveedor 04/);
});

test('clientes pagina registros y encuentra números fuera de la primera página', () => {
  const fields = new Map();
  const $ = selector => {
    if (!fields.has(selector)) fields.set(selector, { value: '', innerHTML: '', textContent: '' });
    return fields.get(selector);
  };
  $('#clientPageSize').value = '25';
  const clients = Array.from({ length: 31 }, (_, index) => ({
    id: `CLI-${index + 1}`, internalNumber: `C-${String(index + 1).padStart(4, '0')}`,
    name: `Cliente ${String(index + 1).padStart(2, '0')}`, contact: 'QA',
    paymentMethod: 'cash', balance: 0,
  }));
  const context = vm.createContext({
    $, clients, commercialOrders: [], searchKey: value => String(value || '').toLowerCase(),
    currentActor: () => ({ role: 'administrator' }), expireClientAdvances: () => false,
    syncClientsFromCommercialOrders: () => false, save() {}, clientMatchesName: () => false,
    clientAdvanceLabel: () => '$0', money: () => '$0', escapeHtml: String,
    window: { BioClientReadiness: { issue: () => '' }, BioAccess: { getState: () => ({ users: [] }) } },
    lucide: { createIcons() {} },
  });
  vm.runInContext(`let clientPage=1;\n${clientRenderer}`, context);
  vm.runInContext("renderClients('')", context);
  assert.equal(($('#clientList').innerHTML.match(/class="quotation-history-row client-dossier-row"/g) || []).length, 25);
  vm.runInContext("clientPage=2;renderClients('')", context);
  assert.equal(($('#clientList').innerHTML.match(/class="quotation-history-row client-dossier-row"/g) || []).length, 6);
  vm.runInContext("renderClients('C-0031')", context);
  assert.match($('#clientList').innerHTML, /Cliente 31/);
  assert.equal($('#clientPageInfo').textContent, 'Página 1 de 1');
});
