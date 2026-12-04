'use strict';
const crypto = require('node:crypto');
const { createClient } = require('@supabase/supabase-js');

const BUCKET = 'probiolab-evidencias';
const MAX_BYTES = 5 * 1024 * 1024;
const validType = type => type === 'application/pdf' || /^image\/(?:png|jpeg|webp|gif)$/.test(type);
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
function storageClient() {
  const url = process.env.BIO_SUPABASE_URL;
  const key = process.env.BIO_SUPABASE_STORAGE_SECRET_KEY;
  if (!url || !key) fail('El almacenamiento de evidencias aún no está configurado.', 503);
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }).storage.from(BUCKET);
}
const publicRecord = row => ({ id: row.id, movementId: row.owner_id, name: row.name, type: row.mime_type, size: row.byte_size, hash: row.sha256, createdAt: row.created_at, remote: true });

async function prepare(db, workspace, user, input) {
  const ownerId = String(input.ownerId || '').trim(), name = String(input.name || '').trim().slice(0, 255);
  const type = String(input.type || '').toLowerCase(), size = Number(input.size), hash = String(input.hash || '').toLowerCase();
  if (!ownerId || ownerId.length > 150 || !name || !validType(type) || !Number.isInteger(size) || size < 1 || size > MAX_BYTES || !/^[a-f0-9]{64}$/.test(hash)) fail('Los datos de la evidencia no son válidos.');
  const legacyId = String(input.legacyId || '').trim();
  if (legacyId && !/^[A-Za-z0-9._:-]{1,180}$/.test(legacyId)) fail('El identificador anterior de la evidencia no es válido.');
  const id = legacyId || crypto.randomUUID(), ext = type === 'application/pdf' ? 'pdf' : type.split('/')[1] === 'jpeg' ? 'jpg' : type.split('/')[1];
  const objectPath = `${workspace}/${id}.${ext}`;
  const { data, error } = await storageClient().createSignedUploadUrl(objectPath);
  if (error || !data?.signedUrl) fail('No fue posible autorizar la subida a Supabase.', 502);
  await db.query('INSERT INTO evidence_objects(id,workspace,owner_id,storage_path,name,mime_type,byte_size,sha256,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id,workspace,ownerId,objectPath,name,type,size,hash,user.id]);
  return { id, uploadUrl: data.signedUrl, record: { id, movementId: ownerId, name, type, size, hash, createdAt: new Date().toISOString(), remote: true } };
}

async function finish(db, workspace, id, user) {
  const { rows } = await db.query('SELECT * FROM evidence_objects WHERE id=$1 AND workspace=$2 AND created_by=$3', [id,workspace,user.id]);
  const row = rows[0];
  if (!row) fail('La evidencia no existe en este espacio.', 404);
  if (!row.ready) {
    const { data, error } = await storageClient().info(row.storage_path);
    if (error || !data) fail('La subida de la evidencia no se completó.', 409);
    if (Number(data.size) !== Number(row.byte_size)) fail('El tamaño del archivo no coincide con el registro.', 409);
    await db.query('UPDATE evidence_objects SET ready=TRUE WHERE id=$1 AND workspace=$2', [id,workspace]);
  }
  return publicRecord(row);
}

async function find(db, workspace, id) {
  const { rows } = await db.query('SELECT * FROM evidence_objects WHERE id=$1 AND workspace=$2 AND ready=TRUE', [id,workspace]);
  if (!rows[0]) fail('La evidencia no está disponible en este espacio.', 404);
  return rows[0];
}

async function list(db, workspace, ownerId) {
  if (!ownerId || ownerId.length > 150) fail('Indica el expediente de la evidencia.');
  const { rows } = await db.query('SELECT * FROM evidence_objects WHERE workspace=$1 AND owner_id=$2 AND ready=TRUE ORDER BY created_at', [workspace,ownerId]);
  return rows.map(publicRecord);
}

async function signedDownload(db, workspace, id) {
  const row = await find(db, workspace, id);
  const { data, error } = await storageClient().createSignedUrl(row.storage_path, 60);
  if (error || !data?.signedUrl) fail('No fue posible abrir la evidencia.', 502);
  return { record: publicRecord(row), url: data.signedUrl };
}

module.exports = { prepare, finish, find, list, signedDownload, validType, publicRecord };
