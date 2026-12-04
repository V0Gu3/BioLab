'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const evidence = require('../server/evidence-storage');

test('Vercel reenvía las rutas de evidencia al servidor autenticado', () => {
  const routes = require('../vercel.json').rewrites;
  assert.equal(routes.find(route => route.source === '/api/evidence')?.destination, '/api/internal-orders-handler?__forward_path=evidence');
  assert.equal(routes.find(route => route.source === '/api/evidence/(.*)')?.destination, '/api/internal-orders-handler?__forward_path=evidence/$1');
});

test('una evidencia de Pruebas no se puede consultar desde Operación ni antes de confirmar la subida', async () => {
  const memory = newDb(), { Pool } = memory.adapters.createPg(), db = new Pool();
  await db.query('CREATE TABLE evidence_objects (id TEXT PRIMARY KEY, workspace TEXT, ready BOOLEAN, owner_id TEXT)');
  await db.query("INSERT INTO evidence_objects(id,workspace,ready,owner_id) VALUES('archivo-qa','training',TRUE,'EXP-QA'),('archivo-pendiente','operational',FALSE,'EXP-1')");
  await assert.rejects(evidence.find(db,'operational','archivo-qa'), { status: 404 });
  await assert.rejects(evidence.find(db,'operational','archivo-pendiente'), { status: 404 });
  await db.end();
});

test('rechaza archivos grandes y tipos no admitidos antes de autorizar la subida', async () => {
  const base = { ownerId:'EXP-1',name:'evidencia.pdf',type:'application/pdf',size:1024,hash:'a'.repeat(64) };
  const db = { query(){ throw Error('No debe escribir en la base.'); } };
  await assert.rejects(evidence.prepare(db,'training',{id:'usuario'}, {...base,size:5*1024*1024+1}), { status: 400 });
  await assert.rejects(evidence.prepare(db,'training',{id:'usuario'}, {...base,type:'text/html'}), { status: 400 });
  await assert.rejects(evidence.prepare(db,'training',{id:'usuario'}, {...base,legacyId:'../../otra-carpeta'}), { status: 400 });
});
