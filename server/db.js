'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const commercialMoney = require('../commercial-money');
const clientReadiness = require('../client-readiness');
const clientAdvances = require('../client-advances');
const productIdentities = require('./product-identities');
const { isExpired: quotationIsExpired, isSuperseded: quotationIsSuperseded } = require('../quotation-conversion');

const STATE_KEYS = Object.freeze([
  'nexo-access-v1', 'nexo-products', 'nexo-suppliers', 'nexo-clients', 'nexo-movements', 'nexo-price-loads', 'nexo-price-catalog-entries', 'nexo-product-supplier-relations', 'nexo-purchase-orders',
  'nexo-sales-quotations', 'nexo-commercial-orders', 'nexo-quotation-sequences', 'nexo-order-operations-v1', 'nexo-fx-v1', 'nexo-quotation-terms-v1'
]);
const ROOT = path.resolve(__dirname, '..');
const number = input => Number.isFinite(Number(input)) ? Number(input) : 0;
const value = (item, ...keys) => keys.map(key => item?.[key]).find(candidate => candidate !== undefined && candidate !== null && candidate !== '') ?? null;
const timestamp = () => new Date().toISOString();
const searchKey = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const parseJson = input => typeof input === 'string' ? JSON.parse(input) : input;
// Sólo vive durante una transacción. Conserva la versión final que pasó las
// protecciones del servidor, nunca una copia anterior enviada por el cliente.
const materializationStates = new WeakMap();
async function materializationState(db, keys = STATE_KEYS) {
  const saved = materializationStates.get(db) || new Map();
  const state = await readStateKeys(db, keys.filter(key => !saved.has(key)));
  for (const key of keys) if (saved.has(key)) state[key] = saved.get(key);
  return state;
}
const canonicalJson = value => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
};
const digest = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const approvalTypes = new Set(['high_discount', 'sale_price_change', 'cancellation', 'client_transfer', 'warehouse_exit']);
const ARRAY_STATE_KEYS = new Set(['nexo-products', 'nexo-suppliers', 'nexo-clients', 'nexo-movements', 'nexo-price-loads', 'nexo-price-catalog-entries', 'nexo-product-supplier-relations', 'nexo-purchase-orders', 'nexo-sales-quotations', 'nexo-commercial-orders']);
const OBJECT_STATE_KEYS = new Set(['nexo-access-v1', 'nexo-quotation-sequences', 'nexo-order-operations-v1', 'nexo-fx-v1', 'nexo-quotation-terms-v1']);
const USER_ROLES = new Set(['administrator', 'developer', 'auditor', 'supervisor', 'seller']);
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
function invalidState(message) { throw Object.assign(new Error(message), { status: 400 }); }
function validateStatePayload(stateKey, payload) {
  if (ARRAY_STATE_KEYS.has(stateKey)) {
    if (!Array.isArray(payload)) invalidState(`El estado ${stateKey} debe ser una lista.`);
    if (payload.length > 20000 || payload.some(item => !isObject(item))) invalidState(`El estado ${stateKey} contiene registros inválidos o excede el límite.`);
  }
  if (OBJECT_STATE_KEYS.has(stateKey) && !isObject(payload)) invalidState(`El estado ${stateKey} debe ser un objeto.`);
  if (stateKey === 'nexo-access-v1') {
    if (!Array.isArray(payload.users) || payload.users.length > 1000) invalidState('La configuración de usuarios no es válida.');
    for (const user of payload.users) {
      if (!isObject(user) || !String(user.id || '').trim() || !String(user.name || '').trim() || !String(user.email || '').trim() || !USER_ROLES.has(user.role) || !['active', 'inactive'].includes(user.status)) invalidState('La configuración de usuarios contiene un perfil inválido.');
      if ('password' in user || 'passwordHash' in user || 'password_hash' in user) invalidState('Las contraseñas no se almacenan dentro del estado operativo.');
    }
  }
  const size = Buffer.byteLength(JSON.stringify(payload));
  if (size > 10 * 1024 * 1024) invalidState('El estado excede el tamaño máximo permitido.');
}
function validateFxState(payload) {
  if (!payload || typeof payload !== 'object') throw Object.assign(new Error('El estado de divisas no es válido.'), { status: 400 });
  const records = Array.isArray(payload.records) ? payload.records : [], dates = new Set();
  for (const record of records) {
    const date = String(record.operationalDate || record.consultedDate || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || dates.has(date)) throw Object.assign(new Error('Solo puede existir un registro de divisas por fecha operativa.'), { status: 400 });
    dates.add(date);
    if (record.validated !== false && !['USD', 'CAD', 'EUR'].every(code => Number.isFinite(Number(record.rates?.[code])) && Number(record.rates[code]) > 0)) throw Object.assign(new Error('Un registro validado requiere valores positivos para USD, CAD y EUR.'), { status: 400 });
  }
}
// La columna materializada de moneda debe reflejar los importes estructurados,
// no una etiqueta heredada que pudo quedar desactualizada en el documento.
function documentCurrency(item) {
  const totals = Array.isArray(item?.totalsByCurrency) ? item.totalsByCurrency : [];
  const fromTotals = totals.map(entry => entry?.currency).filter(Boolean);
  const fromItems = (item?.items || []).map(line => line?.currency || line?.sourceCurrency).filter(Boolean);
  const currencies = [...new Set((fromTotals.length ? fromTotals : fromItems).map(code => String(code).trim().toUpperCase()))];
  return currencies.length > 1 ? 'MULTI' : (currencies[0] || String(value(item, 'currency') || 'MXN').toUpperCase());
}

async function openDatabase(options = {}) {
  const connectionString = options.connectionString || process.env.DATABASE_URL || process.env.BIO_DATABASE_URL;
  if (!options.pool && !connectionString) throw new Error('Falta DATABASE_URL. Configura la conexión PostgreSQL antes de iniciar PROBIOLAB.');
  // Supabase exige TLS para sus conexiones remotas. La detección conserva la
  // experiencia local sin TLS y evita depender de una variable adicional en Vercel.
  const supabaseConnection = /(?:^|\.)supabase\.co(?::|\/|$)/i.test(connectionString);
  const ssl = process.env.PGSSL === 'require' || supabaseConnection
    ? { rejectUnauthorized: false }
    : undefined;
  const pool = options.pool || new Pool({ connectionString, max: Number(process.env.BIO_DB_POOL_SIZE || 10), ssl });
  // En Vercel varias funciones pueden arrancar al mismo tiempo. El bloqueo
  // asesor serializa la única ruta que puede ejecutar DDL. Antes se ejecutaba
  // schema.sql en cada arranque, aun con el esquema listo; esas sentencias
  // concurrentes eran la causa de los deadlocks en las consultas de pedidos.
  const migrationDb = typeof pool.connect === 'function' ? await pool.connect() : pool;
  let migrationLock = false;
  try {
    try {
      const lock = await migrationDb.query('SELECT pg_try_advisory_lock($1) AS locked', [90226001]);
      migrationLock = lock.rows[0]?.locked === true;
    } catch (error) {
      // pg-mem no implementa advisory locks; las pruebas usan una sola conexión.
      if (!/pg-mem|advisory_lock|does not exist|not supported/i.test(error?.message || '')) throw error;
    }
    let schemaExists = true;
    try { await migrationDb.query('SELECT 1 FROM schema_migrations LIMIT 1'); }
    catch (error) {
      if (error?.code === '42P01' || /schema_migrations.*does not exist|relation.*does not exist/i.test(error?.message || '')) schemaExists = false;
      else throw error;
    }
    // Si otra función conserva el bloqueo pero el esquema ya existe, ésta es
    // una consulta normal: no debe esperar ni intentar DDL. En una base nueva
    // el primer arranque mantiene el bloqueo y termina la inicialización.
    if (!migrationLock && schemaExists) { await backfillRequiredQuotationLocks(pool); return pool; }
    if (!migrationLock && !schemaExists && !options.pool) throw Object.assign(new Error('La base de datos se está inicializando; intenta de nuevo en unos segundos.'), { status: 503 });
    if (!schemaExists) await migrationDb.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
    const migration = await migrationDb.query('SELECT 1 FROM schema_migrations WHERE version=3');
    if (!migration.rows.length) {
      await rebuildMaterialized(migrationDb);
      await migrateRelationalModel(migrationDb);
      await migrationDb.query('INSERT INTO schema_migrations(version) VALUES (3) ON CONFLICT (version) DO NOTHING');
    }
    const transitionMigration = await migrationDb.query('SELECT 1 FROM schema_migrations WHERE version=4');
    if (!transitionMigration.rows.length) {
      // El esquema ya contiene las tablas; esta migración marca el inicio del
      // diario relacional sin reescribir ni perder el historial operativo.
      await enforceAppendOnlyLedger(migrationDb);
      await migrationDb.query('INSERT INTO schema_migrations(version) VALUES (4) ON CONFLICT (version) DO NOTHING');
    }
    const dashboardHistoryMigration = await migrationDb.query('SELECT 1 FROM schema_migrations WHERE version=5');
    if (!dashboardHistoryMigration.rows.length) {
      await migrationDb.query("CREATE TABLE IF NOT EXISTS dashboard_monthly_snapshots (period_key TEXT PRIMARY KEY, orders_count INTEGER NOT NULL DEFAULT 0, order_totals JSONB NOT NULL DEFAULT '[]'::jsonb, quotations_count INTEGER NOT NULL DEFAULT 0, quotation_totals JSONB NOT NULL DEFAULT '[]'::jsonb, captured_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)");
      await migrationDb.query('INSERT INTO schema_migrations(version) VALUES (5) ON CONFLICT (version) DO NOTHING');
    }
    const additiveColumnsMigration = await migrationDb.query('SELECT 1 FROM schema_migrations WHERE version=6');
    if (!additiveColumnsMigration.rows.length) {
      // Las bases creadas antes de la numeración de vendedores ya tenían el
      // esquema principal y por eso no volvían a ejecutar schema.sql. Mantener
      // aquí las adiciones idempotentes permite actualizar producción sin
      // reconstruir ni eliminar información existente.
      const statements = [
        'ALTER TABLE users ADD COLUMN IF NOT EXISTS seller_number TEXT',
        'ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP',
        "ALTER TABLE products ADD COLUMN IF NOT EXISTS search_key TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE clients ADD COLUMN IF NOT EXISTS search_key TEXT NOT NULL DEFAULT ''",
        'ALTER TABLE clients ADD COLUMN IF NOT EXISTS owner_seller_number TEXT',
        'ALTER TABLE quotations ADD COLUMN IF NOT EXISTS client_id TEXT',
        'ALTER TABLE quotations ADD COLUMN IF NOT EXISTS owner_id TEXT',
        'ALTER TABLE quotations ADD COLUMN IF NOT EXISTS owner_name TEXT',
        'ALTER TABLE quotations ADD COLUMN IF NOT EXISTS owner_seller_number TEXT',
        'ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS client_id TEXT',
        'ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS owner_id TEXT',
        'ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS owner_name TEXT',
        'ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS owner_seller_number TEXT',
        'ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS seller TEXT',
        'ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS created_by TEXT',
        'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_seller_number_unique ON users(seller_number) WHERE seller_number IS NOT NULL'
      ];
      for (const statement of statements) await migrationDb.query(statement);
      await migrationDb.query('INSERT INTO schema_migrations(version) VALUES (6) ON CONFLICT (version) DO NOTHING');
    }
    const productNumberMigration=await migrationDb.query('SELECT 1 FROM schema_migrations WHERE version=7');
    if(!productNumberMigration.rows.length){
      await productIdentities.initialize(migrationDb);
      await migrationDb.query('INSERT INTO schema_migrations(version) VALUES (7) ON CONFLICT (version) DO NOTHING');
    }
    const evidenceMigration=await migrationDb.query('SELECT 1 FROM schema_migrations WHERE version=8');
    if(!evidenceMigration.rows.length){
      await migrationDb.query("CREATE TABLE IF NOT EXISTS evidence_objects (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, owner_id TEXT NOT NULL, storage_path TEXT NOT NULL UNIQUE, name TEXT NOT NULL, mime_type TEXT NOT NULL, byte_size INTEGER NOT NULL, sha256 TEXT NOT NULL, created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, ready BOOLEAN NOT NULL DEFAULT FALSE)");
      await migrationDb.query('CREATE INDEX IF NOT EXISTS idx_evidence_objects_owner ON evidence_objects(workspace, owner_id) WHERE ready = TRUE');
      await migrationDb.query('INSERT INTO schema_migrations(version) VALUES (8) ON CONFLICT (version) DO NOTHING');
    }
  } finally {
    if (migrationLock) await migrationDb.query('SELECT pg_advisory_unlock($1)', [90226001]);
    migrationDb.release?.();
  }
  await backfillRequiredQuotationLocks(pool);
  return pool;
}

async function enforceAppendOnlyLedger(db) {
  // PostgreSQL impide cambios o borrados incluso si una futura ruta de la API
  // los intentara. pg-mem no implementa PL/pgSQL; allí la cadena hash sigue
  // cubierta por las pruebas de integración.
  try {
    await db.query("CREATE OR REPLACE FUNCTION bio_prevent_ledger_mutation() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'El diario de auditoría es inmutable'; END; $$ LANGUAGE plpgsql");
    for (const table of ['audit_ledger', 'state_commits']) {
      await db.query(`DROP TRIGGER IF EXISTS bio_${table}_immutable ON ${table}`);
      await db.query(`CREATE TRIGGER bio_${table}_immutable BEFORE UPDATE OR DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION bio_prevent_ledger_mutation()`);
    }
  } catch (error) {
    if (!/pg-mem|plpgsql|language.*not supported/i.test(error?.message || '')) throw error;
  }
}

async function migrateRelationalModel(db) {
  const constraints = [
    ['fk_client_orders_client', 'ALTER TABLE client_orders ADD CONSTRAINT fk_client_orders_client FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL'],
    ['fk_client_orders_quotation', 'ALTER TABLE client_orders ADD CONSTRAINT fk_client_orders_quotation FOREIGN KEY (quotation_id) REFERENCES quotations(id) ON DELETE SET NULL'],
    ['fk_requisitions_client_order', 'ALTER TABLE requisitions ADD CONSTRAINT fk_requisitions_client_order FOREIGN KEY (client_order_id) REFERENCES client_orders(id) ON DELETE SET NULL'],
    ['fk_order_lines_requisition', 'ALTER TABLE order_lines ADD CONSTRAINT fk_order_lines_requisition FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE CASCADE'],
    ['fk_order_lines_product', 'ALTER TABLE order_lines ADD CONSTRAINT fk_order_lines_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL'],
    ['fk_quotation_items_product', 'ALTER TABLE quotation_items ADD CONSTRAINT fk_quotation_items_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL'],
    ['fk_client_order_items_product', 'ALTER TABLE client_order_items ADD CONSTRAINT fk_client_order_items_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL'],
    ['fk_supplier_orders_client_order', 'ALTER TABLE supplier_orders ADD CONSTRAINT fk_supplier_orders_client_order FOREIGN KEY (client_order_id) REFERENCES client_orders(id) ON DELETE SET NULL'],
    ['fk_supplier_orders_quotation', 'ALTER TABLE supplier_orders ADD CONSTRAINT fk_supplier_orders_quotation FOREIGN KEY (quotation_id) REFERENCES quotations(id) ON DELETE SET NULL'],
    ['fk_supplier_orders_supplier', 'ALTER TABLE supplier_orders ADD CONSTRAINT fk_supplier_orders_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL'],
    ['fk_supplier_lines_supplier_order', 'ALTER TABLE supplier_order_lines ADD CONSTRAINT fk_supplier_lines_supplier_order FOREIGN KEY (supplier_order_id) REFERENCES supplier_orders(id) ON DELETE CASCADE'],
    ['fk_supplier_lines_order_line', 'ALTER TABLE supplier_order_lines ADD CONSTRAINT fk_supplier_lines_order_line FOREIGN KEY (order_line_id) REFERENCES order_lines(id) ON DELETE SET NULL'],
    ['fk_shipments_requisition', 'ALTER TABLE shipments ADD CONSTRAINT fk_shipments_requisition FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE SET NULL'],
    ['fk_receipts_requisition', 'ALTER TABLE receipts ADD CONSTRAINT fk_receipts_requisition FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE SET NULL'],
    ['fk_receipts_supplier_order', 'ALTER TABLE receipts ADD CONSTRAINT fk_receipts_supplier_order FOREIGN KEY (supplier_order_id) REFERENCES supplier_orders(id) ON DELETE SET NULL'],
    ['fk_customer_invoices_requisition', 'ALTER TABLE customer_invoices ADD CONSTRAINT fk_customer_invoices_requisition FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE SET NULL']
  ];
  for (const [, statement] of constraints) {
    try { await db.query(statement); }
    catch (error) { if (!/already exists|duplicate|exists/i.test(error.message || '')) throw error; }
  }
}

const workspaceStateKey = (workspace, stateKey) => workspace === 'training' && stateKey !== 'nexo-access-v1' ? `training:${stateKey}` : stateKey;

async function hasOperationalState(db) {
  const { rows } = await db.query("SELECT EXISTS(SELECT 1 FROM app_state WHERE state_key NOT LIKE 'training:%') AS has_state");
  return rows[0]?.has_state === true;
}

async function readState(db, workspace = 'operational') {
  const prefix = workspace === 'training' ? 'training:' : '';
  const query = workspace === 'training'
    ? "SELECT state_key, payload_json FROM app_state WHERE state_key LIKE 'training:%'"
    : "SELECT state_key, payload_json FROM app_state WHERE state_key NOT LIKE 'training:%'";
  const { rows } = await db.query(query);
  return Object.fromEntries(rows.map(row => [prefix && row.state_key.startsWith(prefix) ? row.state_key.slice(prefix.length) : row.state_key, parseJson(row.payload_json)]));
}

// Lectura dirigida para comprobaciones de permisos y revalidaciones. Evita
// transferir todos los JSON operativos cuando sólo se necesita, por ejemplo,
// la configuración de acceso antes de responder un 304.
async function readStateKeys(db, stateKeys, workspace = 'operational') {
  const keys = [...new Set((stateKeys || []).filter(key => STATE_KEYS.includes(key)))];
  if (!keys.length) return {};
  const storageKeys = keys.map(key => workspaceStateKey(workspace, key));
  const placeholders = storageKeys.map((_, index) => `$${index + 1}`).join(',');
  const { rows } = await db.query(`SELECT state_key,payload_json FROM app_state WHERE state_key IN (${placeholders})`, storageKeys);
  const prefix = workspace === 'training' ? 'training:' : '';
  return Object.fromEntries(rows.map(row => [prefix && row.state_key.startsWith(prefix) ? row.state_key.slice(prefix.length) : row.state_key, parseJson(row.payload_json)]));
}

// PostgreSQL calcula los tamaños sin devolver los JSON completos. La propia
// medición no debe convertirse en otra descarga costosa desde Supabase.
async function stateEgressDiagnostics(db) {
  const { rows } = await db.query(`
    SELECT state_key, revision, updated_at, updated_by,
           OCTET_LENGTH(CAST(payload_json AS TEXT)) AS payload_bytes
      FROM app_state
     ORDER BY payload_bytes DESC, state_key ASC
  `);
  const summarize = training => {
    const selected = rows.filter(row => String(row.state_key).startsWith('training:') === training);
    const blocks = selected.map(row => ({
      key: training ? String(row.state_key).replace(/^training:/, '') : row.state_key,
      bytes: Number(row.payload_bytes || 0), revision: Number(row.revision || 0),
      updatedAt: row.updated_at || null, updatedBy: row.updated_by || null
    }));
    return { bytes: blocks.reduce((total, block) => total + block.bytes, 0), blocks };
  };
  return { generatedAt: timestamp(), operational: summarize(false), training: summarize(true) };
}

// Corrige pedidos creados antes de que la transición "requerida" existiera.
// Una vez que el pedido ya está activo, sus cotizaciones deben permanecer
// congeladas aunque el flujo haya avanzado hasta compra, recepción o remisión.
async function backfillRequiredQuotationLocks(db) {
  // Esta conciliación sólo depende de pedidos y cotizaciones: el arranque no
  // necesita trasladar catálogos, archivos ni el resto del estado operativo.
  const state = await readStateKeys(db, ['nexo-commercial-orders', 'nexo-sales-quotations']), orders = Array.isArray(state['nexo-commercial-orders']) ? state['nexo-commercial-orders'] : [], quotations = Array.isArray(state['nexo-sales-quotations']) ? state['nexo-sales-quotations'] : [];
  const progressed = orders.filter(order => ['active', 'confirmed', 'purchasing', 'partially_purchased', 'purchased', 'partially_received', 'received', 'delivered', 'completed'].includes(String(order?.status || '').toLowerCase()));
  const origins = new Map();
  for (const order of progressed) for (const quotationId of [...new Set((order.quotationIds || [order.quotationId]).filter(Boolean).map(String))]) origins.set(quotationId, order);
  if (!origins.size) return false;
  const at = timestamp(), next = quotations.map(quotation => {
    const order = origins.get(String(quotation.id));
    if (!order || (quotation.locked && String(quotation.status || '').toLowerCase() === 'required')) return quotation;
    const reason = `Conciliación: pedido interno ${order.id} ya avanzado a compras.`;
    return { ...quotation, status: 'required', locked: true, lockedAtISO: quotation.lockedAtISO || at, lockedBy: quotation.lockedBy || 'Sistema', lockedReason: quotation.lockedReason || reason, requiredAtISO: quotation.requiredAtISO || at, requiredBy: quotation.requiredBy || 'Sistema', internalOrderId: quotation.internalOrderId || order.id, statusHistory: [...(quotation.statusHistory || []), { status: 'required', at, by: 'Sistema', reason, internalOrderId: order.id }] };
  });
  if (next.every((quotation, index) => quotation === quotations[index])) return false;
  await transaction(db, async client => { await writeState(client, 'nexo-sales-quotations', next, 'Sistema · conciliación histórica'); await rebuildMaterialized(client); });
  return true;
}

async function insert(db, table, row) {
  const columns = Object.keys(row), placeholders = columns.map((_, index) => `$${index + 1}`).join(',');
  const jsonColumns = new Set(['payload_json', 'before_json', 'after_json', 'detail_json', 'currencies']);
  await db.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`, columns.map(column => jsonColumns.has(column) && row[column] != null ? JSON.stringify(row[column]) : row[column]));
}

async function upsert(db, table, row, conflictColumn = 'id') {
  const columns = Object.keys(row), placeholders = columns.map((_, index) => `$${index + 1}`).join(','), updates = columns.filter(column => column !== conflictColumn).map(column => `${column}=EXCLUDED.${column}`).join(','), jsonColumns = new Set(['payload_json', 'before_json', 'after_json', 'detail_json', 'currencies']);
  await db.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${placeholders}) ON CONFLICT (${conflictColumn}) DO UPDATE SET ${updates}`, columns.map(column => jsonColumns.has(column) && row[column] != null ? JSON.stringify(row[column]) : row[column]));
}

const JSON_COLUMNS = new Set(['payload_json', 'before_json', 'after_json', 'detail_json', 'currencies']);
function rowChunks(rows, maxRows = 250) {
  const chunks = []; let chunk = [], bytes = 0;
  for (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row));
    if (chunk.length && (chunk.length >= maxRows || bytes + size > 512 * 1024)) { chunks.push(chunk); chunk = []; bytes = 0; }
    chunk.push(row); bytes += size;
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
}
async function insertRows(db, table, rows, conflictColumn = null) {
  if (!rows.length) return;
  // Un UPSERT múltiple no puede actualizar dos veces el mismo ID. Mantener la
  // última fila reproduce las actualizaciones secuenciales anteriores.
  if (conflictColumn) rows = [...new Map(rows.map(row => [String(row[conflictColumn]), row])).values()];
  for (const chunk of rowChunks(rows)) {
    const columns = Object.keys(chunk[0]), args = [];
    const values = chunk.map(row => `(${columns.map(column => {
      const value = row[column]; args.push(JSON_COLUMNS.has(column) && value != null ? JSON.stringify(value) : value);
      return `$${args.length}`;
    }).join(',')})`);
    const conflict = conflictColumn ? `(${conflictColumn}) DO UPDATE SET ${columns.filter(column => column !== conflictColumn).map(column => `${column}=EXCLUDED.${column}`).join(',')}` : 'DO NOTHING';
    await db.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES ${values.join(',')} ON CONFLICT ${conflict}`, args);
  }
}
async function changedMaterializedRows(db, table, rows) {
  const changed = new Set();
  for (const chunk of rowChunks(rows)) {
    const args = [], values = chunk.map(row => { args.push(String(row.id), JSON.stringify(row.payload_json)); return `($${args.length - 1}::text,$${args.length}::jsonb)`; });
    const result = await db.query(`SELECT incoming.id FROM (VALUES ${values.join(',')}) AS incoming(id,payload_json) LEFT JOIN ${table} AS stored ON stored.id=incoming.id WHERE stored.id IS NULL OR stored.payload_json <> incoming.payload_json`, args);
    for (const row of result.rows) changed.add(String(row.id));
  }
  return rows.filter(row => changed.has(String(row.id)));
}
function materializedWriter(db, compare = false) {
  const tables = new Map();
  return {
    put(table, row, conflictColumn = null) {
      if (!tables.has(table)) tables.set(table, { rows: [], conflictColumn });
      tables.get(table).rows.push(row);
    },
    async flush() {
      // El orden de primera aparición conserva padres antes de hijos. Los
      // documentos y eventos no eliminan ni sustituyen la bitácora inmutable.
      for (const [table, batch] of tables) {
        const rows = compare && batch.conflictColumn ? await changedMaterializedRows(db, table, batch.rows) : batch.rows;
        await insertRows(db, table, rows, batch.conflictColumn);
      }
    }
  };
}

function documentRow(sourceKey, type, item, entityType, relatedId) {
  const folio = String(value(item, 'folio', 'id') || 'SIN-FOLIO');
  return { id: `${type}:${folio}`, source_key: sourceKey, document_type: type, folio, entity_type: entityType, entity_id: String(value(item, 'id', 'folio') || folio), related_id: relatedId ? String(relatedId) : null, status: String(value(item, 'status', 'type') || 'registrado'), issued_at: value(item, 'createdAtISO', 'createdAt', 'date', 'appliedAt', 'deliveredAt'), payload_json: item, updated_at: timestamp() };
}

function auditRow(sourceKey, category, item, index = 0) {
  const rawId = value(item, 'id') || `${category}-${index}`;
  return { id: `${sourceKey}:${rawId}`, source_key: sourceKey, category, action: String(value(item, 'action', 'event', 'type', 'title') || 'actualización'), entity_type: value(item, 'entityType', 'entity_type'), entity_id: value(item, 'entityId', 'entity_id'), reference: value(item, 'reference', 'sourceDocumentId'), actor_id: value(item, 'actorId', 'userId'), actor_name: value(item, 'user', 'userName', 'createdBy'), before_json: item?.before ?? null, after_json: item?.after ?? null, detail_json: item, occurred_at: String(value(item, 'at', 'createdAtISO', 'createdAt', 'updatedAt', 'date') || timestamp()) };
}

async function rebuildMaterialized(db) {
  // Cada actualización reconstruye las tablas de consulta a partir del estado
  // completo. En producción varias peticiones pueden llegar a la vez (por
  // ejemplo, al cambiar de espacio), así que se serializa la reconstrucción
  // dentro de la misma transacción para evitar bloqueos cruzados en PostgreSQL.
  try {
    await db.query('SELECT pg_advisory_xact_lock(8042601)');
  } catch (error) {
    // pg-mem, usado exclusivamente por las pruebas, no implementa esta
    // función nativa de PostgreSQL.
    if (!(/pg_advisory_xact_lock/.test(error?.message || '') && /pg-mem/i.test(error?.message || ''))) throw error;
  }
  const state = await materializationState(db), updated = timestamp();
  const ids = {
    products: new Set((state['nexo-products'] || []).map(item => String(value(item, 'id', 'sku', 'number')))),
    quotations: new Set((state['nexo-sales-quotations'] || []).map(item => String(item.id))),
    clientOrders: new Set((state['nexo-commercial-orders'] || []).map(item => String(item.id))),
    requisitions: new Set(((state['nexo-order-operations-v1'] || {}).requisitions || []).map(item => String(item.id))),
    supplierOrders: new Set(((state['nexo-order-operations-v1'] || {}).supplierOrders || []).map(item => String(item.id))),
    suppliers: new Set((state['nexo-suppliers'] || []).map(item => String(value(item, 'id', 'code'))))
  };
  const linked = (id, collection) => id != null && collection.has(String(id)) ? String(id) : null;
  // Los eventos de auditoría son históricos: nunca se reconstruyen borrando la
  // tabla, incluso si una instantánea de estado ya no contiene el evento.
  const materializedTables = ['internal_order_item_sources', 'internal_order_quotations', 'quotation_items', 'client_order_items', 'supplier_order_lines', 'documents', 'movements', 'order_lines', 'supplier_invoices', 'receipts', 'customer_invoices', 'shipments', 'supplier_orders', 'requisitions', 'client_orders', 'quotations', 'price_loads', 'price_catalog_entries', 'product_supplier_relations', 'fx_records', 'clients', 'products', 'suppliers'];
  for (const table of materializedTables) await db.query(`DELETE FROM ${table}`);
  const writer = materializedWriter(db), put = (table, row) => writer.put(table, row);

  const access = state['nexo-access-v1'] || {};
  for (const item of access.users || []) writer.put('users', { id: String(item.id), name: String(item.name || ''), email: String(item.email || ''), role: String(item.role || 'seller'), status: String(item.status || 'active'), seller_number: item.sellerNumber || null, payload_json: item, updated_at: item.updatedAt || item.createdAt || updated }, 'id');
  for (const [index, item] of (access.audit || []).entries()) await put('audit_events', auditRow('nexo-access-v1', 'access', item, index));

  for (const item of state['nexo-products'] || []) { const sku = value(item, 'sku'), productNumber = value(item, 'number', 'productNumber'), name = String(value(item, 'name', 'description') || 'Sin nombre'); await put('products', { id: String(value(item, 'id', 'sku', 'number')), sku, product_number: productNumber, name, search_key: searchKey([productNumber, sku, name].join(' ')), supplier_id: value(item, 'supplierId'), unit: value(item, 'unit'), currency: String(value(item, 'currency', 'priceCurrency') || 'MXN'), price: number(item.price), warehouse_1: number(value(item, 'a1', 'warehouse1')), warehouse_2: number(value(item, 'a2', 'warehouse2')), payload_json: item, updated_at: updated }); }
  for (const item of state['nexo-clients'] || []) { const internalNumber = value(item, 'internalNumber', 'number'), name = String(value(item, 'name', 'businessName') || 'Sin nombre'), contact = value(item, 'contact'); await put('clients', { id: String(value(item, 'id', 'internalNumber')), internal_number: internalNumber, name, contact, email: value(item, 'email'), phone: value(item, 'phone'), search_key: searchKey([internalNumber, name, contact].join(' ')), owner_id: value(item, 'ownerId'), owner_name: value(item, 'ownerName'), owner_seller_number: value(item, 'ownerSellerNumber'), payload_json: item, updated_at: value(item, 'updatedAt', 'createdAt') || updated }); }
  for (const item of state['nexo-suppliers'] || []) await put('suppliers', { id: String(value(item, 'id', 'code')), code: value(item, 'code'), name: String(value(item, 'name', 'businessName') || 'Sin nombre'), email: value(item, 'email'), phone: value(item, 'phone'), payload_json: item, updated_at: updated });
  for (const item of state['nexo-product-supplier-relations'] || []) await put('product_supplier_relations', { id: String(item.id), product_id: String(item.productId), supplier_id: String(item.supplierId), supplier_sku: String(item.supplierSku), supplier_description: value(item, 'supplierDescription'), purchase_unit: value(item, 'purchaseUnit'), purchase_price: number(item.purchasePrice), currency: String(item.currency || 'MXN'), lead_time_days: number(item.leadTimeDays), minimum_order_quantity: number(item.minimumOrderQuantity), is_active: item.active !== false, is_preferred: Boolean(item.preferred), valid_from: value(item, 'validFrom'), valid_to: value(item, 'validTo'), created_by: value(item, 'createdBy'), created_at: value(item, 'createdAt') || updated, updated_by: value(item, 'updatedBy'), payload_json: item, updated_at: value(item, 'updatedAt') || updated });
  for (const item of state['nexo-price-catalog-entries'] || []) await put('price_catalog_entries', { id: String(item.id), supplier_id: String(item.supplierId), product_id: value(item, 'linkedProductId'), relation_id: value(item, 'supplierRelationId'), supplier_sku: value(item, 'code'), description: value(item, 'description'), purchase_unit: value(item, 'unit'), purchase_price: number(item.price), currency: String(item.currency || 'MXN'), batch_id: value(item, 'batchId'), is_current: item.isCurrent !== false, payload_json: item, updated_at: updated });
  for (const [index, item] of (state['nexo-movements'] || []).entries()) await put('movements', { id: String(value(item, 'id') || `MOV-${index}`), movement_type: String(value(item, 'type') || 'movimiento'), product_id: value(item, 'productId'), reference: value(item, 'reference', 'detail'), quantity: number(value(item, 'quantity', 'qty')), warehouse_id: value(item, 'warehouseId', 'warehouse'), occurred_at: value(item, 'createdAt', 'at', 'time'), user_name: value(item, 'user', 'createdBy'), payload_json: item, updated_at: updated });

  for (const item of state['nexo-price-loads'] || []) { await put('price_loads', { id: String(item.id), supplier_id: value(item, 'supplierId'), supplier_name: value(item, 'supplierName'), file_name: value(item, 'fileName'), file_hash: value(item, 'fileHash'), currencies: item.currencies || [], applied_at: value(item, 'appliedAt'), payload_json: item, updated_at: updated }); await put('documents', documentRow('nexo-price-loads', 'price_list_load', item, 'price_load', item.supplierId)); }
  for (const item of state['nexo-purchase-orders'] || []) await put('documents', documentRow('nexo-purchase-orders', 'internal_purchase_order', item, 'purchase_order', item.movementId));

  for (const item of state['nexo-sales-quotations'] || []) {
    const clientId = value(item, 'clientId') || (state['nexo-clients'] || []).find(client => String(client?.name || '').trim().toLowerCase() === String(item?.client || '').trim().toLowerCase())?.id || null;
    await put('quotations', { id: String(item.id), client_id: clientId, client_name: value(item, 'client'), status: value(item, 'status'), currency: documentCurrency(item), subtotal: number(item.subtotal), tax_amount: number(item.taxAmount), total: number(item.total), created_at: value(item, 'createdAtISO', 'createdAt'), created_by: value(item, 'createdBy', 'seller'), owner_id: value(item, 'ownerId'), owner_name: value(item, 'ownerName'), owner_seller_number: value(item, 'ownerSellerNumber'), payload_json: item, updated_at: updated });
    for (const [index, line] of (item.items || []).entries()) await put('quotation_items', { quotation_id: String(item.id), line_no: index + 1, product_id: linked(value(line, 'productId'), ids.products), sku: value(line, 'sku', 'number'), description: value(line, 'name', 'description'), quantity: number(line.quantity), unit_price: number(line.unitPrice), total: number(value(line, 'lineTotal', 'total')), payload_json: line });
    await put('documents', documentRow('nexo-sales-quotations', 'quotation', item, 'quotation', item.commercialOrderId));
  }
  for (const item of state['nexo-commercial-orders'] || []) {
    const clientId = value(item, 'clientId') || (state['nexo-clients'] || []).find(client => String(client?.name || '').trim().toLowerCase() === String(item?.client || '').trim().toLowerCase())?.id || null;
    await put('client_orders', { id: String(item.id), quotation_id: linked(value(item, 'quotationId'), ids.quotations), client_id: clientId, client_name: value(item, 'client'), owner_id: value(item, 'ownerId'), owner_name: value(item, 'ownerName'), owner_seller_number: value(item, 'ownerSellerNumber'), seller: value(item, 'seller'), created_by: value(item, 'createdBy'), status: value(item, 'status'), currency: documentCurrency(item), total: number(item.total), created_at: value(item, 'createdAtISO', 'createdAt'), payload_json: item, updated_at: updated });
    for (const quotationId of [...new Set(item.quotationIds || item.sourceQuotations?.map(source => source.quotationId) || [item.quotationId].filter(Boolean))]) if (ids.quotations.has(String(quotationId))) await put('internal_order_quotations', { internal_order_id: String(item.id), quotation_id: String(quotationId) });
    for (const [index, line] of (item.items || []).entries()) { await put('client_order_items', { client_order_id: String(item.id), line_no: index + 1, product_id: linked(value(line, 'productId'), ids.products), sku: value(line, 'sku', 'number'), description: value(line, 'name', 'description'), quantity: number(line.quantity), payload_json: line }); for (const [sourceIndex, source] of (line.sources || [{ sourceType: line.sourceType || 'manual', quotationId: line.quotationId || null, quotationLineNo: line.quotationLineNo || null, originalQuantity: line.originalQuantity || null, originalUnitPrice: line.originalUnitPrice || null, currency: line.currency || null }]).entries()) await put('internal_order_item_sources', { id: `${item.id}:${index + 1}:${sourceIndex + 1}`, internal_order_id: String(item.id), line_no: index + 1, quotation_id: source.quotationId && ids.quotations.has(String(source.quotationId)) ? String(source.quotationId) : null, quotation_line_no: source.quotationLineNo == null ? null : Number(source.quotationLineNo), source_type: source.sourceType === 'quotation' && source.quotationId ? 'quotation' : 'manual', original_quantity: source.originalQuantity == null ? null : number(source.originalQuantity), original_unit_price: source.originalUnitPrice == null ? null : number(source.originalUnitPrice), currency: source.currency || line.currency || null }); }
    await put('documents', documentRow('nexo-commercial-orders', 'client_order', item, 'client_order', item.quotationId));
  }

  const operations = state['nexo-order-operations-v1'] || {};
  for (const item of operations.requisitions || []) await put('requisitions', { id: String(item.id), quotation_id: linked(value(item, 'quotationId'), ids.quotations), client_order_id: linked(value(item, 'clientOrderId'), ids.clientOrders), customer_name: value(item, 'customerName'), status: value(item, 'status'), request_date: value(item, 'requestDate'), responsible: value(item, 'responsible'), payload_json: item, updated_at: value(item, 'updatedAt', 'createdAt') || updated });
  const lineIds = new Set((operations.orderLines || []).filter(item => ids.requisitions.has(String(item.requisitionId))).map(item => String(item.id)));
  for (const item of operations.orderLines || []) { if (!ids.requisitions.has(String(item.requisitionId))) continue; await put('order_lines', { id: String(item.id), requisition_id: String(item.requisitionId), product_id: linked(value(item, 'productId'), ids.products), sku: value(item, 'catalog', 'sku'), description: value(item, 'description'), requested: number(item.quantityRequested), purchased: number(item.quantityPurchased), received: number(item.quantityReceived), delivered: number(item.quantityDelivered), cancelled: number(item.quantityCancelled), status: value(item, 'status'), payload_json: item, updated_at: updated }); }
  for (const item of operations.supplierOrders || []) { await put('supplier_orders', { id: String(item.id), client_order_id: linked(value(item, 'clientOrderId'), ids.clientOrders), quotation_id: linked(value(item, 'quotationId'), ids.quotations), supplier_id: linked(value(item, 'supplierId'), ids.suppliers), supplier_name: value(item, 'supplierName'), status: value(item, 'status'), currency: String(value(item, 'currency') || 'MXN'), total: number(item.total), created_at: value(item, 'createdAt'), payload_json: item, updated_at: updated }); await put('documents', documentRow('nexo-order-operations-v1', 'supplier_order', item, 'supplier_order', item.clientOrderId)); }
  for (const item of operations.supplierOrderLines || []) { if (!ids.supplierOrders.has(String(item.supplierOrderId))) continue; await put('supplier_order_lines', { id: String(item.id), supplier_order_id: String(item.supplierOrderId), requisition_id: linked(value(item, 'requisitionId'), ids.requisitions), order_line_id: linked(value(item, 'orderLineId'), lineIds), quantity: number(item.quantity), unit_price: number(item.unitPrice), payload_json: item, updated_at: updated }); }
  for (const item of operations.supplierInvoices || []) { await put('supplier_invoices', { id: String(value(item, 'id', 'folio')), folio: value(item, 'folio', 'id'), supplier_name: value(item, 'supplierName'), currency: String(value(item, 'currency') || 'MXN'), amount_original: number(value(item, 'amountOriginal', 'amount')), exchange_rate: number(item.exchangeRate), total_mxn: number(item.totalMXN), invoice_date: value(item, 'date'), payload_json: item, updated_at: updated }); await put('documents', documentRow('nexo-order-operations-v1', 'supplier_invoice', item, 'supplier_invoice', (item.supplierOrderIds || [])[0])); }
  for (const item of operations.receipts || []) { await put('receipts', { id: String(item.id), supplier_order_id: linked(value(item, 'supplierOrderId'), ids.supplierOrders), requisition_id: linked(value(item, 'requisitionId'), ids.requisitions), receipt_type: value(item, 'type'), receipt_date: value(item, 'date'), user_name: value(item, 'user'), payload_json: item, updated_at: updated }); await put('documents', documentRow('nexo-order-operations-v1', 'receipt', item, 'receipt', item.supplierOrderId)); }
  for (const item of operations.inventoryMovements || []) await put('movements', { id: String(item.id), movement_type: String(value(item, 'type') || 'movimiento'), product_id: value(item, 'productId'), reference: value(item, 'sourceDocumentId', 'requisitionId'), quantity: number(item.quantity), warehouse_id: value(item, 'warehouseId'), occurred_at: value(item, 'at'), user_name: value(item, 'user'), payload_json: item, updated_at: updated });
  for (const item of operations.customerInvoices || []) { await put('customer_invoices', { id: String(value(item, 'id', 'folio')), folio: value(item, 'folio', 'id'), requisition_id: linked(value(item, 'requisitionId'), ids.requisitions), invoice_type: value(item, 'type'), currency: String(value(item, 'currency') || 'MXN'), amount: number(item.amount), invoice_date: value(item, 'date'), payload_json: item, updated_at: updated }); await put('documents', documentRow('nexo-order-operations-v1', 'customer_invoice', item, 'customer_invoice', item.requisitionId)); }
  for (const item of operations.shipments || []) { await put('shipments', { id: String(value(item, 'id', 'folio')), folio: value(item, 'folio', 'id'), requisition_id: linked(value(item, 'requisitionId'), ids.requisitions), shipment_type: value(item, 'type'), shipment_date: value(item, 'date'), delivered_at: value(item, 'deliveredAt'), payload_json: item, updated_at: updated }); await put('documents', documentRow('nexo-order-operations-v1', 'shipment', item, 'shipment', item.requisitionId)); }
  for (const [index, item] of (operations.auditLog || []).entries()) await put('audit_events', auditRow('nexo-order-operations-v1', 'operation', item, index));

  const fx = state['nexo-fx-v1'] || {};
  for (const [index, item] of (fx.records || []).entries()) await put('fx_records', { id: String(value(item, 'id') || `FX-${index}`), rate_date: value(item, 'rateDate', 'date'), source: value(item, 'source'), method: value(item, 'method'), usd: number(item.rates?.USD ?? item.USD), cad: number(item.rates?.CAD ?? item.CAD), eur: number(item.rates?.EUR ?? item.EUR), payload_json: item, updated_at: updated });
  for (const [index, item] of (fx.audit || []).entries()) await put('audit_events', auditRow('nexo-fx-v1', 'currency', item, index));
  await writer.flush();
}

// Las divisas cambian con frecuencia y sólo alimentan su propia vista
// materializada. Reconstruir inventario, pedidos y catálogos completos al
// confirmar una tasa no aporta nada y podía impedir guardar la actualización
// si algún dato histórico ajeno requería conciliación.
async function rebuildFxMaterialized(db, fxState) {
  const fx = fxState || {}, updated = timestamp();
  await db.query('DELETE FROM fx_records');
  for (const [index, item] of (fx.records || []).entries()) {
    await insert(db, 'fx_records', {
      id: String(value(item, 'id') || `FX-${index}`),
      rate_date: value(item, 'rateDate', 'date'),
      source: value(item, 'source'),
      method: value(item, 'method'),
      usd: number(item.rates?.USD ?? item.USD),
      cad: number(item.rates?.CAD ?? item.CAD),
      eur: number(item.rates?.EUR ?? item.EUR),
      payload_json: item,
      updated_at: updated
    });
  }
  // La bitácora es acumulativa; insert() conserva los eventos ya existentes.
  for (const [index, item] of (fx.audit || []).entries()) await insert(db, 'audit_events', auditRow('nexo-fx-v1', 'currency', item, index));
}

async function lockMaterialized(db) {
  try { await db.query('SELECT pg_advisory_xact_lock(8042601)'); }
  catch (error) { if (!(/pg_advisory_xact_lock/.test(error?.message || '') && /pg-mem/i.test(error?.message || ''))) throw error; }
}

async function materializeProductsIncrementally(db, state) {
  const items = state['nexo-products'] || [], updated = timestamp(), writer = materializedWriter(db, true);
  for (const item of items) {
    const id = String(value(item, 'id', 'sku', 'number'));
    const sku = value(item, 'sku'), productNumber = value(item, 'number', 'productNumber'), name = String(value(item, 'name', 'description') || 'Sin nombre');
    writer.put('products', { id, sku, product_number: productNumber, name, search_key: searchKey([productNumber, sku, name].join(' ')), supplier_id: value(item, 'supplierId'), unit: value(item, 'unit'), currency: String(value(item, 'currency', 'priceCurrency') || 'MXN'), price: number(item.price), warehouse_1: number(value(item, 'a1', 'warehouse1')), warehouse_2: number(value(item, 'a2', 'warehouse2')), payload_json: item, updated_at: updated }, 'id');
  }
  await writer.flush();
  const ids = items.map(item => String(value(item, 'id', 'sku', 'number')));
  if (ids.length) await db.query('DELETE FROM products WHERE NOT (id = ANY($1::text[])) AND id NOT IN (SELECT product_id FROM product_supplier_relations)', [ids]);
}

async function materializeRelationsIncrementally(db, state) {
  const items = state['nexo-product-supplier-relations'] || [], updated = timestamp(), writer = materializedWriter(db, true);
  for (const item of items) {
    const id = String(item.id);
    writer.put('product_supplier_relations', { id, product_id: String(item.productId), supplier_id: String(item.supplierId), supplier_sku: String(item.supplierSku), supplier_description: value(item, 'supplierDescription'), purchase_unit: value(item, 'purchaseUnit'), purchase_price: number(item.purchasePrice), currency: String(item.currency || 'MXN'), lead_time_days: number(item.leadTimeDays), minimum_order_quantity: number(item.minimumOrderQuantity), is_active: item.active !== false, is_preferred: Boolean(item.preferred), valid_from: value(item, 'validFrom'), valid_to: value(item, 'validTo'), created_by: value(item, 'createdBy'), created_at: value(item, 'createdAt') || updated, updated_by: value(item, 'updatedBy'), payload_json: item, updated_at: value(item, 'updatedAt') || updated });
  }
  await writer.flush();
  const ids = items.map(item => String(item.id));
  if (ids.length) await db.query('DELETE FROM product_supplier_relations WHERE NOT (id = ANY($1::text[]))', [ids]);
  else await db.query('DELETE FROM product_supplier_relations');
}

async function materializeOperationsIncrementally(db, state) {
  const operations = state['nexo-order-operations-v1'] || {}, updated = timestamp();
  const references = (await db.query("SELECT 'products' AS kind,id FROM products UNION ALL SELECT 'quotations' AS kind,id FROM quotations UNION ALL SELECT 'clientOrders' AS kind,id FROM client_orders UNION ALL SELECT 'suppliers' AS kind,id FROM suppliers")).rows;
  const ids = Object.fromEntries(['products','quotations','clientOrders','suppliers'].map(kind => [kind,new Set(references.filter(row => row.kind === kind).map(row => String(row.id)))]));
  ids.requisitions = new Set((operations.requisitions || []).map(item => String(item.id)));
  ids.supplierOrders = new Set((operations.supplierOrders || []).map(item => String(item.id)));
  const linked = (id, collection) => id != null && collection.has(String(id)) ? String(id) : null;
  const mutableTables = ['requisitions', 'order_lines', 'supplier_orders', 'supplier_order_lines', 'supplier_invoices', 'receipts', 'customer_invoices', 'shipments'];
  const writer = materializedWriter(db, true);
  const currentIds = Object.fromEntries(mutableTables.map(table => [table, new Set()]));
  const documentIds = new Set();
  const sync = async (table, row) => {
    const id = String(row.id); currentIds[table].add(id);
    writer.put(table, row, 'id');
  };
  const syncDocument = async row => {
    const id = String(row.id); documentIds.add(id);
    writer.put('documents', row, 'id');
  };
  const removeMissing = async (table, values, condition = '') => {
    const list = [...values];
    const prefix = condition ? `${condition} AND ` : '';
    if (list.length) await db.query(`DELETE FROM ${table} WHERE ${prefix}NOT (id = ANY($1::text[]))`, [list]);
    else await db.query(`DELETE FROM ${table}${condition ? ` WHERE ${condition}` : ''}`);
  };
  for (const item of operations.requisitions || []) await sync('requisitions', { id: String(item.id), quotation_id: linked(value(item, 'quotationId'), ids.quotations), client_order_id: linked(value(item, 'clientOrderId'), ids.clientOrders), customer_name: value(item, 'customerName'), status: value(item, 'status'), request_date: value(item, 'requestDate'), responsible: value(item, 'responsible'), payload_json: item, updated_at: value(item, 'updatedAt', 'createdAt') || updated });
  const lineIds = new Set((operations.orderLines || []).filter(item => ids.requisitions.has(String(item.requisitionId))).map(item => String(item.id)));
  for (const item of operations.orderLines || []) if (ids.requisitions.has(String(item.requisitionId))) await sync('order_lines', { id: String(item.id), requisition_id: String(item.requisitionId), product_id: linked(value(item, 'productId'), ids.products), sku: value(item, 'catalog', 'sku'), description: value(item, 'description'), requested: number(item.quantityRequested), purchased: number(item.quantityPurchased), received: number(item.quantityReceived), delivered: number(item.quantityDelivered), cancelled: number(item.quantityCancelled), status: value(item, 'status'), payload_json: item, updated_at: updated });
  for (const item of operations.supplierOrders || []) { await sync('supplier_orders', { id: String(item.id), client_order_id: linked(value(item, 'clientOrderId'), ids.clientOrders), quotation_id: linked(value(item, 'quotationId'), ids.quotations), supplier_id: linked(value(item, 'supplierId'), ids.suppliers), supplier_name: value(item, 'supplierName'), status: value(item, 'status'), currency: String(value(item, 'currency') || 'MXN'), total: number(item.total), created_at: value(item, 'createdAt'), payload_json: item, updated_at: updated }); await syncDocument(documentRow('nexo-order-operations-v1', 'supplier_order', item, 'supplier_order', item.clientOrderId)); }
  for (const item of operations.supplierOrderLines || []) if (ids.supplierOrders.has(String(item.supplierOrderId))) await sync('supplier_order_lines', { id: String(item.id), supplier_order_id: String(item.supplierOrderId), requisition_id: linked(value(item, 'requisitionId'), ids.requisitions), order_line_id: linked(value(item, 'orderLineId'), lineIds), quantity: number(item.quantity), unit_price: number(item.unitPrice), payload_json: item, updated_at: updated });
  for (const item of operations.supplierInvoices || []) { await sync('supplier_invoices', { id: String(value(item, 'id', 'folio')), folio: value(item, 'folio', 'id'), supplier_name: value(item, 'supplierName'), currency: String(value(item, 'currency') || 'MXN'), amount_original: number(value(item, 'amountOriginal', 'amount')), exchange_rate: number(item.exchangeRate), total_mxn: number(item.totalMXN), invoice_date: value(item, 'date'), payload_json: item, updated_at: updated }); await syncDocument(documentRow('nexo-order-operations-v1', 'supplier_invoice', item, 'supplier_invoice', (item.supplierOrderIds || [])[0])); }
  for (const item of operations.receipts || []) { await sync('receipts', { id: String(item.id), supplier_order_id: linked(value(item, 'supplierOrderId'), ids.supplierOrders), requisition_id: linked(value(item, 'requisitionId'), ids.requisitions), receipt_type: value(item, 'type'), receipt_date: value(item, 'date'), user_name: value(item, 'user'), payload_json: item, updated_at: updated }); await syncDocument(documentRow('nexo-order-operations-v1', 'receipt', item, 'receipt', item.supplierOrderId)); }
  for (const item of operations.inventoryMovements || []) { const row = { id: String(item.id), movement_type: String(value(item, 'type') || 'movimiento'), product_id: value(item, 'productId'), reference: value(item, 'sourceDocumentId', 'requisitionId'), quantity: number(item.quantity), warehouse_id: value(item, 'warehouseId'), occurred_at: value(item, 'at'), user_name: value(item, 'user'), payload_json: item, updated_at: updated }; writer.put('movements', row, 'id'); }
  for (const item of operations.customerInvoices || []) { await sync('customer_invoices', { id: String(value(item, 'id', 'folio')), folio: value(item, 'folio', 'id'), requisition_id: linked(value(item, 'requisitionId'), ids.requisitions), invoice_type: value(item, 'type'), currency: String(value(item, 'currency') || 'MXN'), amount: number(item.amount), invoice_date: value(item, 'date'), payload_json: item, updated_at: updated }); await syncDocument(documentRow('nexo-order-operations-v1', 'customer_invoice', item, 'customer_invoice', item.requisitionId)); }
  for (const item of operations.shipments || []) { await sync('shipments', { id: String(value(item, 'id', 'folio')), folio: value(item, 'folio', 'id'), requisition_id: linked(value(item, 'requisitionId'), ids.requisitions), shipment_type: value(item, 'type'), shipment_date: value(item, 'date'), delivered_at: value(item, 'deliveredAt'), payload_json: item, updated_at: updated }); await syncDocument(documentRow('nexo-order-operations-v1', 'shipment', item, 'shipment', item.requisitionId)); }
  for (const [index, item] of (operations.auditLog || []).entries()) { const row = auditRow('nexo-order-operations-v1', 'operation', item, index); writer.put('audit_events', row); }
  await writer.flush();
  for (const table of mutableTables) await removeMissing(table, currentIds[table]);
  await removeMissing('documents', documentIds, "source_key='nexo-order-operations-v1'");
}

async function materializeAccessIncrementally(db, access) {
  const writer = materializedWriter(db, true);
  for (const item of access.users || []) {
    writer.put('users', { id: String(item.id), name: String(item.name || ''), email: String(item.email || ''), role: String(item.role || 'seller'), status: String(item.status || 'active'), seller_number: item.sellerNumber || null, payload_json: item, updated_at: item.updatedAt || item.createdAt || timestamp() }, 'id');
  }
  for (const [index, item] of (access.audit || []).entries()) {
    const row = auditRow('nexo-access-v1', 'access', item, index);
    writer.put('audit_events', row);
  }
  await writer.flush();
}

async function materializeChangedStates(db, stateKeys) {
  const keys = new Set(stateKeys), supported = new Set(['nexo-access-v1', 'nexo-products', 'nexo-product-supplier-relations', 'nexo-order-operations-v1']);
  if (![...keys].every(key => supported.has(key))) return false;
  await lockMaterialized(db);
  // No descargar todo app_state para una remisión. Las listas de precios y sus
  // cargas masivas son, con diferencia, los estados más grandes y no participan
  // en la salida de almacén. Leer sólo las dependencias reales reduce tiempo y
  // egress entre PostgreSQL y la función serverless.
  const state = await materializationState(db, [...keys]);
  if (keys.has('nexo-access-v1')) await materializeAccessIncrementally(db, state['nexo-access-v1'] || {});
  if (keys.has('nexo-products')) await materializeProductsIncrementally(db, state);
  if (keys.has('nexo-product-supplier-relations')) await materializeRelationsIncrementally(db, state);
  if (keys.has('nexo-order-operations-v1')) await materializeOperationsIncrementally(db, state);
  return true;
}

async function transaction(db, task) {
  const client = typeof db.connect === 'function' ? await db.connect() : db;
  const prior = materializationStates.get(client);
  materializationStates.set(client, new Map(prior));
  try { await client.query('BEGIN'); const result = await task(client); await client.query('COMMIT'); return result; }
  catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { if (prior) materializationStates.set(client, prior); else materializationStates.delete(client); client.release?.(); }
}

async function appendLedger(db, event) {
  const { rows } = await db.query('SELECT event_hash FROM audit_ledger ORDER BY occurred_at DESC, id DESC LIMIT 1');
  const previousHash = rows[0]?.event_hash || null, occurredAt = event.occurredAt || timestamp();
  const detail = event.detail || {};
  const eventHash = digest(canonicalJson({ id: event.id, eventType: event.eventType, entityType: event.entityType || null, entityId: event.entityId || null, actorId: event.actorId || null, actorName: event.actorName, detail, previousHash, occurredAt }));
  await db.query('INSERT INTO audit_ledger(id,event_type,entity_type,entity_id,actor_id,actor_name,detail_json,previous_hash,event_hash,occurred_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [event.id, event.eventType, event.entityType || null, event.entityId || null, event.actorId || null, event.actorName || 'Sistema', JSON.stringify(detail), previousHash, eventHash, occurredAt]);
  return { ...event, previousHash, eventHash, occurredAt };
}

async function protectQuotationHistory(client, payload, storageKey, actor, actorId, workspace, options) {
  const { rows } = await client.query("SELECT jsonb_path_query_array(payload_json, '$[*].id') AS quotation_ids, jsonb_path_query_array(payload_json, '$[*] ? (@.status == \"cancelled\").id') AS cancelled_ids FROM app_state WHERE state_key=$1 FOR UPDATE",[storageKey]);
  const previous=new Set((parseJson(rows[0]?.quotation_ids)||[]).map(String)), cancelled=new Set((parseJson(rows[0]?.cancelled_ids)||[]).map(String));
  const submitted=new Set(payload.map(quote=>String(quote.id))),missing=[...previous].filter(id=>!submitted.has(id));
  if(missing.length&&!options.allowQuotationReset)throw Object.assign(new Error(`No se puede eliminar la cotización ${missing[0]}. Conserva el historial y cancélala con justificación. Actualiza los datos antes de volver a guardar.`),{status:409});
  const events=[];
  for(const quote of payload){
    const id=String(quote.id),isCancelled=String(quote.status||'').toLowerCase()==='cancelled';
    if(cancelled.has(id)&&!isCancelled)throw Object.assign(new Error(`La cotización ${id} está cancelada. Conserva el historial y genera una nueva versión.`),{status:409});
    if(!previous.has(id))events.push({eventType:'quotation_created',entityType:'quotation',entityId:id,detail:{workspace,snapshot:quote}});
    if(isCancelled&&!cancelled.has(id)){
      const entry=[...(quote.statusHistory||[])].reverse().find(entry=>entry.status==='cancelled'),reason=String(entry?.reason||quote.cancellationReason||'').trim();
      if(previous.has(id)&&!reason)throw Object.assign(new Error(`La cancelación de ${id} requiere una justificación.`),{status:409});
      if(reason)events.push({eventType:'quotation_cancelled',entityType:'quotation',entityId:id,detail:{workspace,reason,snapshot:quote}});
    }
  }
  for(const id of missing)events.push({eventType:'quotation_removed_by_reset',entityType:'quotation',entityId:id,detail:{workspace,reason:options.reason}});
  for(const event of events)await appendLedger(client,{...event,id:`QUOTATION:${crypto.randomUUID()}`,actorName:actor,actorId});
}

async function writeState(client, stateKey, payload, actor = 'Sistema', actorId = null, workspace = 'operational', options = {}) {
  if (!STATE_KEYS.includes(stateKey)) throw new Error(`Estado no permitido: ${stateKey}`);
  validateStatePayload(stateKey, payload);
  if (stateKey === 'nexo-fx-v1') validateFxState(payload);
  const storageKey = workspaceStateKey(workspace, stateKey), updated = timestamp();
  // Una ficha atrasada puede editar contacto y reservas nuevas, pero nunca
  // restaurar dinero consumido ni borrar aplicaciones confirmadas por la API.
  if(stateKey==='nexo-clients'&&!options.allowAdvanceSettlement&&!options.allowQuotationReset){
    const {rows}=await client.query('SELECT payload_json FROM app_state WHERE state_key=$1 FOR UPDATE',[storageKey]);
    const prior=parseJson(rows[0]?.payload_json)||[];
    payload=JSON.parse(JSON.stringify(payload));
    const reservationKey=row=>[row.quotationId,row.currency,row.amount,row.at||''].join('|');
    for(const old of prior){
      const customer=payload.find(row=>String(row.id)===String(old.id));
      if(!customer){if((old.advances||[]).length)throw Object.assign(new Error('No se puede eliminar un cliente con aplicaciones de saldo registradas.'),{status:409});continue;}
      // Una ficha antigua puede llegar después de un desbloqueo confirmado.
      // Sólo una acción nueva y auditada puede cambiar el estado comercial.
      for(const [field,reasonField,titles] of [['blocked','blockReason',['Cliente bloqueado','Cliente desbloqueado']],['retired','retiredReason',['Cliente dado de baja comercial','Cliente reactivado']]]){
        if(Boolean(old[field])===Boolean(customer[field]))continue;
        const latest=[...(customer.auditHistory||[])].reverse().find(row=>titles.includes(row.title));
        const expected=field==='blocked'?(customer.blocked?'Cliente bloqueado':'Cliente desbloqueado'):(customer.retired?'Cliente dado de baja comercial':'Cliente reactivado');
        const fresh=latest?.title===expected&&!(old.auditHistory||[]).some(row=>row.at===latest.at&&row.title===latest.title);
        if(!fresh){
          customer[field]=old[field];customer[reasonField]=old[reasonField]||'';
        }
      }
      for(const advance of old.advances||[]){
        const submitted=(customer.advances||[]).find(row=>row.id===advance.id);
        if(!advance.applications?.length&&submitted?.applications?.length)throw Object.assign(new Error('Registra la aplicación de saldo desde su operación autorizada.'),{status:409});
        if(!submitted){customer.advances=[...(customer.advances||[]),advance];continue;}
        const rowsByKey=new Map((submitted.reservations||[]).map(row=>[reservationKey(row),row]));
        for(const row of advance.reservations||[])if(row.status!=='reserved')rowsByKey.set(reservationKey(row),row);
        const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(updated));
        const expiration=submitted.status==='expired'&&advance.expiresAtISO&&String(advance.expiresAtISO).slice(0,10)<today?{status:'expired',availableAmount:0,expiredAtISO:submitted.expiredAtISO||updated}:{};
        Object.assign(submitted,{...advance,reservations:[...rowsByKey.values()]});
        Object.assign(submitted,expiration);
      }
      if(old.auditHistory?.length){const audit=new Map([...(customer.auditHistory||[]),...old.auditHistory].map(row=>[row.id||canonicalJson(row),row]));customer.auditHistory=[...audit.values()];}
    }
  }
  if(stateKey==='nexo-sales-quotations')await protectQuotationHistory(client,payload,storageKey,actor,actorId,workspace,options);
  if(stateKey==='nexo-products')for(const event of await productIdentities.protect(client,payload,storageKey,workspace))await appendLedger(client,{...event,id:`PRODUCT-NUMBER:${crypto.randomUUID()}`,actorName:actor,actorId});
  const result = await client.query(`INSERT INTO app_state(state_key,payload_json,revision,updated_at,updated_by) VALUES($1,$2,1,$3,$4) ON CONFLICT(state_key) DO UPDATE SET payload_json=EXCLUDED.payload_json,revision=app_state.revision+1,updated_at=EXCLUDED.updated_at,updated_by=EXCLUDED.updated_by RETURNING state_key,revision,updated_at,updated_by`, [storageKey, JSON.stringify(payload), updated, actor]);
  const revision = result.rows[0], payloadHash = digest(canonicalJson(payload)), commitId = `STATE:${storageKey}:${revision.revision}`;
  await client.query('INSERT INTO state_commits(id,state_key,revision,payload_hash,previous_hash,actor_name,committed_at) VALUES($1,$2,$3,$4,(SELECT payload_hash FROM state_commits WHERE state_key=$2 ORDER BY revision DESC LIMIT 1),$5,$6) ON CONFLICT(state_key,revision) DO NOTHING', [commitId, storageKey, revision.revision, payloadHash, actor, updated]);
  await appendLedger(client, { id: commitId, eventType: workspace === 'training' ? 'training_state_committed' : 'state_committed', entityType: 'state', entityId: storageKey, actorId, actorName: actor, detail: { revision: revision.revision, payloadHash, workspace } });
  materializationStates.get(client)?.set(storageKey, payload);
  return revision;
}

async function saveState(db, stateKey, payload, actor = 'Sistema', actorId = null, workspace = 'operational') {
  const revisions = await saveStates(db, [[stateKey, payload]], actor, actorId, workspace);
  return revisions[stateKey];
}

async function saveStates(db, entries, actor = 'Sistema', actorId = null, workspace = 'operational') {
  const normalized = [...new Map((entries || []).map(([key, payload]) => [key, payload])).entries()];
  if (!normalized.length) throw Object.assign(new Error('No hay cambios para guardar.'), { status: 400 });
  return transaction(db, async client => {
    const revisions = {};
    for (const [stateKey, payload] of normalized) revisions[stateKey] = await writeState(client, stateKey, payload, actor, actorId, workspace);
    // Los usuarios son compartidos entre espacios; sus credenciales necesitan
    // el directorio central incluso al dar de alta desde Pruebas. No reconstruir
    // por ello inventario, pedidos ni otros datos de la operación real.
    if (workspace === 'training') {
      const access = normalized.find(([key]) => key === 'nexo-access-v1');
      if (access) { await lockMaterialized(client); await materializeAccessIncrementally(client, access[1]); }
    }
    if (workspace !== 'training') {
      if (normalized.length === 1 && normalized[0][0] === 'nexo-fx-v1') await rebuildFxMaterialized(client, normalized[0][1]);
      else if (!await materializeChangedStates(client, normalized.map(([key]) => key))) await rebuildMaterialized(client);
    }
    return revisions;
  });
}

async function importSnapshot(db, snapshot, actor = 'Migración local') {
  return transaction(db, async client => {
    const entries = Object.entries(snapshot || {}).filter(([key]) => STATE_KEYS.includes(key));
    for (const [key, payload] of entries) await writeState(client, key, payload, actor);
    await rebuildMaterialized(client); return { imported: entries.length };
  });
}

function emptyStateForReset(actor) {
  const user = { id: actor.id, name: actor.name, email: actor.email, role: 'developer', status: 'active', createdAt: timestamp() };
  return {
    'nexo-access-v1': { version: 3, currentUserId: actor.id, users: [user], roleOverrides: {}, workspace: { sandboxEnabled: true, modes: {} }, audit: [] },
    'nexo-products': [], 'nexo-suppliers': [], 'nexo-clients': [], 'nexo-movements': [], 'nexo-price-loads': [], 'nexo-price-catalog-entries': [], 'nexo-product-supplier-relations': [], 'nexo-purchase-orders': [],
    'nexo-sales-quotations': [], 'nexo-commercial-orders': [], 'nexo-quotation-sequences': {},
    'nexo-order-operations-v1': { version: 1, requisitions: [], orderLines: [], supplierOrders: [], supplierOrderLines: [], supplierInvoices: [], receipts: [], inventoryMovements: [], customerInvoices: [], shipments: [], auditLog: [] },
    'nexo-fx-v1': { records: [], audit: [] },
    'nexo-quotation-terms-v1': { version: 1, paymentTemplate: '{paymentCondition}. Cuenta bancaria para el pago: BBVA No. 0112390566 CLABE 012680001123905664.', pricePolicy: '', cancellationPolicy: '', audit: [] }
  };
}

// Estructura base del espacio compartido de capacitación. Deliberadamente no
// contiene información operativa ni usuarios; éstos se consultan del espacio
// operativo exclusivamente para autenticar y aplicar permisos.
function emptyTrainingState() {
  const state = emptyStateForReset({ id: 'TRAINING', name: 'Área de pruebas', email: 'training@probiolab.local' });
  delete state['nexo-access-v1'];
  return state;
}

async function resetOperationalData(db, actor, reason) {
  const justification = String(reason || '').trim();
  if (justification.length < 8) throw Object.assign(new Error('La justificación del restablecimiento debe tener al menos 8 caracteres.'), { status: 400 });
  return transaction(db, async client => {
    const state = emptyStateForReset(actor);
    for (const key of STATE_KEYS) await writeState(client, key, state[key], actor.name, actor.id, 'operational', {allowQuotationReset:true,reason:justification});
    // El perfil de Desarrollo que ejecuta el restablecimiento permanece para
    // evitar una base inaccesible; las demás cuentas y sesiones se eliminan.
    await client.query('DELETE FROM users WHERE id<>$1', [actor.id]);
    await rebuildMaterialized(client);
    const event = await appendLedger(client, { id: `RESET:${Date.now()}:${crypto.randomBytes(4).toString('hex')}`, eventType: 'operational_data_reset', entityType: 'system', entityId: 'operational-data', actorId: actor.id, actorName: actor.name, detail: { reason: justification, preserved: ['audit_ledger', 'state_commits', 'audit_events'], cleared: 'operational_data_and_non_developer_accounts' } });
    return { resetAt: event.occurredAt, preservedAuditTrail: true };
  });
}

async function listResource(db, resource) {
  const tables = { products: 'products', suppliers: 'suppliers', movements: 'movements', quotations: 'quotations', 'client-orders': 'client_orders', requisitions: 'requisitions', 'supplier-orders': 'supplier_orders', receipts: 'receipts', shipments: 'shipments', documents: 'documents' };
  const table = tables[resource]; if (!table) return null;
  const { rows } = await db.query(`SELECT payload_json FROM ${table} ORDER BY updated_at DESC`); return rows.map(row => parseJson(row.payload_json));
}

async function listQuotationHistory(db, workspace = 'operational', filters = {}) {
  const values=[workspace],clauses=["event_type IN ('quotation_cancelled','quotation_removed_by_reset')","detail_json->>'workspace'=$1"];
  const search=String(filters.query||'').trim().toLowerCase();
  if(search){values.push(`%${search}%`);clauses.push(`(LOWER(entity_id) LIKE $${values.length} OR LOWER(actor_name) LIKE $${values.length} OR LOWER(detail_json->>'reason') LIKE $${values.length})`);}
  if(/^\d{4}-\d{2}-\d{2}$/.test(String(filters.from||''))){values.push(`${filters.from}T00:00:00-06:00`);clauses.push(`occurred_at >= $${values.length}`);}
  if(/^\d{4}-\d{2}-\d{2}$/.test(String(filters.to||''))){const end=new Date(`${filters.to}T00:00:00-06:00`);end.setUTCDate(end.getUTCDate()+1);values.push(end.toISOString());clauses.push(`occurred_at < $${values.length}`);}
  const {rows}=await db.query(`SELECT id,event_type,entity_id,actor_id,actor_name,occurred_at,detail_json->>'reason' AS reason FROM audit_ledger WHERE ${clauses.join(' AND ')} ORDER BY occurred_at DESC,id DESC LIMIT 201`,values);
  return {workspace,truncated:rows.length>200,records:rows.slice(0,200).map(row=>({id:row.id,eventType:row.event_type,quotationId:row.entity_id,actorId:row.actor_id,actorName:row.actor_name,occurredAt:row.occurred_at,reason:row.reason,workspace}))};
}

async function listAudit(db, limit = 500) {
  const safeLimit = Math.max(1, Math.min(5000, Number(limit) || 500));
  const [legacy, ledger] = await Promise.all([db.query('SELECT * FROM audit_events ORDER BY occurred_at DESC LIMIT $1', [safeLimit]), db.query('SELECT * FROM audit_ledger ORDER BY occurred_at DESC LIMIT $1', [safeLimit])]);
  return [...legacy.rows.map(row => ({ ...row, before: parseJson(row.before_json), after: parseJson(row.after_json), detail: parseJson(row.detail_json), immutable: false })), ...ledger.rows.map(row => ({ ...row, category: 'ledger', action: row.event_type, detail: parseJson(row.detail_json), immutable: true, occurred_at: row.occurred_at }))].sort((left, right) => String(right.occurred_at).localeCompare(String(left.occurred_at))).slice(0, safeLimit);
}

function readApproval(row) { return { ...row, payload: parseJson(row.payload_json) }; }
async function createApproval(db, input) {
  if (!approvalTypes.has(input.actionType)) throw Object.assign(new Error('El tipo de aprobación no es válido.'), { status: 400 });
  const justification = String(input.justification || '').trim();
  if (justification.length < 8) throw Object.assign(new Error('La justificación debe explicar la solicitud (mínimo 8 caracteres).'), { status: 400 });
  const id = `APR-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`, requestedAt = timestamp();
  const row = { id, actionType: input.actionType, entityType: String(input.entityType || 'operation'), entityId: input.entityId == null ? null : String(input.entityId), justification, payload: input.payload && typeof input.payload === 'object' ? input.payload : {}, status: 'pending', requestedById: input.actor.id, requestedByName: input.actor.name, requestedAt };
  await transaction(db, async client => { await client.query('INSERT INTO approval_requests(id,action_type,entity_type,entity_id,justification,payload_json,status,requested_by_id,requested_by_name,requested_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [row.id, row.actionType, row.entityType, row.entityId, row.justification, JSON.stringify(row.payload), row.status, row.requestedById, row.requestedByName, row.requestedAt]); await appendLedger(client, { id: `LEDGER:${id}:requested`, eventType: 'approval_requested', entityType: row.entityType, entityId: row.entityId || id, actorId: row.requestedById, actorName: row.requestedByName, detail: { approvalId: id, actionType: row.actionType, justification, payload: row.payload } }); });
  return row;
}
async function listApprovals(db, options = {}) {
  const values = [], clauses = [];
  if (options.status) { values.push(options.status); clauses.push(`status=$${values.length}`); }
  if (options.requestedById) { values.push(options.requestedById); clauses.push(`requested_by_id=$${values.length}`); }
  const { rows } = await db.query(`SELECT * FROM approval_requests ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY requested_at DESC`, values);
  return rows.map(readApproval);
}
async function executiveDashboard(db, user, period = 'today') {
  const seller = false, scope = [];
  const [productsResult, ordersResult, quotationsResult, approvalsResult] = await Promise.all([
    db.query('SELECT id,name,price,warehouse_1,warehouse_2,payload_json FROM products'),
    db.query(`SELECT id,status,total,currency,owner_id,created_at,payload_json FROM client_orders${seller ? ' WHERE owner_id=$1' : ''}`, scope),
    db.query('SELECT id,status,total,currency,created_at,payload_json FROM quotations'),
    db.query(`SELECT status FROM approval_requests${['administrator','supervisor'].includes(user?.role) ? '' : ' WHERE requested_by_id=$1'}`, ['administrator','supervisor'].includes(user?.role) ? [] : [user?.id])
  ]);
  const products = productsResult.rows.map(row => ({ ...row, payload: parseJson(row.payload_json) })), orders = ordersResult.rows, quotations = quotationsResult.rows;
  const today = new Date(), annual = period === 'year', periodDate = period === 'closed-month' ? new Date(today.getFullYear(), today.getMonth() - 1, 1) : today, month = `${periodDate.getFullYear()}-${String(periodDate.getMonth() + 1).padStart(2, '0')}`;
  const dateMonth = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? String(value || '').slice(0, 7) : date.toISOString().slice(0, 7); };
  const belongsToSeller = () => true;
  const scopedOrders = orders.map(order => ({ ...order, payload: parseJson(order.payload_json) })).filter(belongsToSeller), scopedQuotations = quotations.map(quotation => ({ ...quotation, payload: parseJson(quotation.payload_json) })).filter(belongsToSeller);
  const withinPeriod = record => annual ? dateMonth(record.created_at).startsWith(String(periodDate.getFullYear())) : dateMonth(record.created_at) === month;
  const ordersInPeriod = scopedOrders.filter(withinPeriod), quotationsInPeriod = scopedQuotations.filter(withinPeriod);
  const totalsFor = records => {
    const totals = new Map();
    for (const record of records) {
      const structured = Array.isArray(record.payload?.totalsByCurrency) ? record.payload.totalsByCurrency : [];
      const rows = structured.length ? structured.map(entry => ({ currency: String(entry.currency || record.currency || 'MXN').toUpperCase(), total: number(entry.total) })) : (() => {
        const items = Array.isArray(record.payload?.items) ? record.payload.items : [];
        if (items.length && !number(record.total)) return items.reduce((rows, item) => { const currency = String(item.currency || item.sourceCurrency || record.currency || 'MXN').toUpperCase(), total = number(item.lineTotal ?? item.total ?? (number(item.quantity) * number(item.unitPrice))); const found = rows.find(row => row.currency === currency); if (found) found.total += total; else rows.push({ currency, total }); return rows; }, []);
        return [{ currency: String(record.currency || record.payload?.currency || 'MXN').toUpperCase(), total: number(record.total) }];
      })();
      rows.forEach(row => totals.set(row.currency, number(totals.get(row.currency)) + number(row.total)));
    }
    return { byCurrency: [...totals.entries()].map(([currency, total]) => ({ currency, total: Math.round(total * 1000000) / 1000000 })) };
  };
  const orderTotals = totalsFor(ordersInPeriod), quotationTotals = totalsFor(quotationsInPeriod);
  if (period === 'closed-month') await db.query('INSERT INTO dashboard_monthly_snapshots(period_key,orders_count,order_totals,quotations_count,quotation_totals) VALUES($1,$2,$3,$4,$5) ON CONFLICT(period_key) DO NOTHING', [month, ordersInPeriod.length, JSON.stringify(orderTotals.byCurrency), quotationsInPeriod.length, JSON.stringify(quotationTotals.byCurrency)]);
  const lowStock = products.filter(product => Number(product.payload?.min || 0) > 0 && Number(product.warehouse_1) + Number(product.warehouse_2) <= Number(product.payload.min));
  return { inventory: { references: products.length, units: products.reduce((sum, product) => sum + Number(product.warehouse_1) + Number(product.warehouse_2), 0), lowStock: lowStock.length }, commercial: { period: annual ? String(periodDate.getFullYear()) : month, periodLabel: annual ? String(periodDate.getFullYear()) : periodDate.toLocaleDateString('es-MX', { month: 'long', year: 'numeric' }), openOrders: scopedOrders.filter(order => !['completed', 'cancelled'].includes(String(order.status || '').toLowerCase())).length, orders: ordersInPeriod.length, orderTotals, quotations: quotationsInPeriod.length, quotationTotals }, approvals: { pending: approvalsResult.rows.filter(row => row.status === 'pending').length } };
}
async function operationalAlerts(db, user) {
  const seller = user?.role === 'seller', scope = seller ? [user.id] : [];
  const [productsResult, ordersResult, approvals] = await Promise.all([
    db.query('SELECT id,name,warehouse_1,warehouse_2,payload_json FROM products'),
    db.query(`SELECT id,client_name,status,owner_id FROM client_orders${seller ? ' WHERE owner_id=$1' : ''}`, scope),
    listApprovals(db, ['administrator','supervisor'].includes(user?.role) ? { status: 'pending' } : { requestedById: user?.id, status: 'pending' })
  ]), alerts = [];
  for (const product of productsResult.rows) { const payload = parseJson(product.payload_json), stock = Number(product.warehouse_1) + Number(product.warehouse_2), minimum = Number(payload?.min || 0); if (minimum > 0 && stock <= minimum) alerts.push({ id: `stock:${product.id}`, severity: stock <= 0 ? 'critical' : 'warning', title: stock <= 0 ? 'Sin existencia' : 'Inventario mínimo', detail: `${product.name}: ${stock} uds. disponibles de mínimo ${minimum}.`, entityType: 'product', entityId: product.id }); }
  for (const order of ordersResult.rows.filter(row => ['pending','draft'].includes(String(row.status || '').toLowerCase()))) alerts.push({ id: `order:${order.id}`, severity: 'warning', title: 'Pedido pendiente de activar', detail: `${order.id} · ${order.client_name || 'Cliente por definir'}.`, entityType: 'client_order', entityId: order.id });
  for (const approval of approvals) alerts.push({ id: `approval:${approval.id}`, severity: 'info', title: 'Aprobación pendiente', detail: `${approval.action_type} · ${approval.justification}`, entityType: approval.entity_type, entityId: approval.entity_id, approvalId: approval.id });
  return alerts.slice(0, 40);
}
function quotationBelongsToClient(quotation, client) {
  const quotationClientId = String(quotation?.clientId || '').trim();
  if (quotationClientId) return quotationClientId === String(client?.id || '').trim();
  return String(quotation?.client || '').trim().toLowerCase() === String(client?.name || '').trim().toLowerCase();
}
function validateInternalOrderQuotations(selectedIds, quotations, client, allowedOrderId = null) {
  if (!selectedIds.length) throw Object.assign(new Error('Selecciona al menos una cotización para crear el pedido interno.'), { status: 400 });
  if (quotations.length !== selectedIds.length) throw Object.assign(new Error('Una o más cotizaciones seleccionadas ya no están disponibles. Actualiza la lista e inténtalo nuevamente.'), { status: 404 });
  const superseded = quotations.find(quotationIsSuperseded);
  if (superseded) throw Object.assign(new Error(`La cotización ${superseded.id} fue sustituida por ${superseded.supersededBy || 'una versión nueva'} y no puede convertirse.`), { status: 409 });
  const unavailable = quotations.find(quotation => quotation.locked || String(quotation.status || '').toLowerCase() === 'required');
  if (unavailable) throw Object.assign(new Error(`La cotización ${unavailable.id} ya está requerida o vinculada a otro pedido interno.`), { status: 409 });
  const associated = quotations.find(quotation => {
    const orderId = quotation.internalOrderId || quotation.commercialOrderId;
    return orderId && String(orderId) !== String(allowedOrderId || '');
  });
  if (associated) throw Object.assign(new Error(`La cotización ${associated.id} ya fue convertida al pedido interno ${associated.internalOrderId || associated.commercialOrderId}.`), { status: 409 });
  const foreign = quotations.find(quotation => !quotationBelongsToClient(quotation, client));
  if (foreign) throw Object.assign(new Error(`La cotización ${foreign.id} no pertenece al cliente seleccionado.`), { status: 400 });
}
function internalOrderQuantityVariances(items) {
  return (items || []).map(item => {
    const quotedQuantity = (item.sources || []).filter(source => source.sourceType === 'quotation').reduce((sum, source) => sum + number(source.originalQuantity), 0), requestedQuantity = number(item.quantity);
    return quotedQuantity > 0 && Math.abs(requestedQuantity - quotedQuantity) > 0.000001 ? { itemId: item.id, productId: item.productId || null, catalog: item.number || item.sku || '', description: item.name || item.description || 'Producto', quotedQuantity, requestedQuantity } : null;
  }).filter(Boolean);
}
function validateInternalOrderQuantityAcknowledgement(items, acknowledgement, user) {
  const variances = internalOrderQuantityVariances(items);
  if (variances.length && acknowledgement?.confirmed !== true) throw Object.assign(new Error('Confirma la diferencia entre las cantidades cotizadas y las solicitadas antes de guardar el pedido.'), { status: 409, variances });
  return variances.length ? { confirmed: true, confirmedAt: timestamp(), confirmedBy: user?.name || 'Usuario', confirmedById: user?.id || null, variances } : null;
}
function userOwnsClient(client, user) { return user?.role !== 'seller' || (String(client?.ownerId || '') === String(user?.id || '') || (!client?.ownerId && String(client?.ownerName || '').trim().toLowerCase() === String(user?.name || '').trim().toLowerCase())); }
function internalOrderFolio(orders, date = new Date()) { const code = `${String(date.getFullYear()).slice(-2)}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`, pattern = new RegExp(`^PI-${code}-(\\d{4,})$`), last = orders.reduce((highest, order) => Math.max(highest, Number(String(order?.id || '').match(pattern)?.[1] || 0)), 0); return `PI-${code}-${String(last + 1).padStart(4, '0')}`; }
function internalOrderPaymentOverride(input) { const raw = input && typeof input === 'object' ? input : {}, paymentMethod = raw.paymentMethod === 'cash' ? 'cash' : raw.paymentMethod === 'credit' ? 'credit' : null, creditDays = Math.max(0, number(raw.creditDays)); return paymentMethod ? { paymentMethod, creditDays: paymentMethod === 'credit' ? creditDays : 0 } : null; }
function internalOrderTerms(quotations, date = new Date(), override = null) { return quotations.map(quotation => { const paymentMethod = override?.paymentMethod || quotation.paymentMethod || null, creditDays = paymentMethod === 'credit' ? (override ? override.creditDays : Math.max(0, number(quotation.creditDays))) : 0, due = creditDays ? new Date(date) : null; if (due) due.setDate(due.getDate() + creditDays); return { quotationId: quotation.id, orderDate: date.toISOString(), paymentMethod, creditDays: creditDays || null, paymentDueDate: due?.toISOString() || null, paymentTerms: String(quotation.paymentTerms || '').trim(), pricePolicy: String(quotation.pricePolicy || '').trim(), cancellationPolicy: String(quotation.cancellationPolicy || '').trim(), instructions: String(quotation.notes || '').trim() }; }); }
const roundInternalOrderMoney = value => Math.round((number(value) + Number.EPSILON) * 100) / 100;
function quotationTaxRate(quotation) {
  if (quotation?.taxRate != null && quotation.taxRate !== '') return Math.max(0, number(quotation.taxRate));
  const saved = Array.isArray(quotation?.totalsByCurrency) ? quotation.totalsByCurrency : [];
  const taxable = saved.reduce((sum, entry) => sum + number(entry.taxable ?? (number(entry.subtotal) - number(entry.discountTotal))), 0), taxAmount = saved.reduce((sum, entry) => sum + number(entry.taxAmount), 0);
  if (taxable > 0 && taxAmount >= 0) return roundInternalOrderMoney(taxAmount / taxable * 100);
  const itemSubtotal = (quotation?.items || []).reduce((sum, item) => { const gross = number(item.quantity) * number(item.unitPrice), discount = gross * number(item.discount) / 100; return sum + gross - discount; }, 0);
  if (itemSubtotal > 0 && number(quotation?.total) >= itemSubtotal) return roundInternalOrderMoney((number(quotation.total) / itemSubtotal - 1) * 100);
  return 16;
}
function internalOrderFinancialSnapshot(items, quotations) {
  return commercialMoney.snapshot({ items, quotationIds: quotations.map(quote => quote.id) }, quotations);
}
function normalizeInternalOrderItems(items, quotations, products, relations) {
  const quoteMap = new Map(quotations.map(quotation => [String(quotation.id), quotation]));
  return (Array.isArray(items) ? items : []).map((item, index) => {
    const product = products.find(candidate => String(candidate.id) === String(item.productId)) || products.find(candidate => String(candidate.sku || '') === String(item.sku || '')) || null;
    const sources = (Array.isArray(item.sources) ? item.sources : []).filter(source => !(source.sourceType === 'manual' && !source.quotationId && source.quotationLineNo == null)).map(source => {
      const quote = quoteMap.get(String(source.quotationId)), sourceLine = quote?.items?.[Number(source.quotationLineNo) - 1];
      if (!quote || !sourceLine) throw Object.assign(new Error('Una partida referencia una cotización o renglón que no fue seleccionado.'), { status: 400 });
      return { sourceType: 'quotation', quotationId: quote.id, quotationLineNo: Number(source.quotationLineNo), originalQuantity: number(sourceLine.quantity), originalUnitPrice: roundInternalOrderMoney(sourceLine.unitPrice), discount: Math.max(0, number(sourceLine.discount)), discountTotal: sourceLine.discountTotal ?? sourceLine.lineDiscount ?? sourceLine.discountAmount ?? null, taxRate: quotationTaxRate(quote), currency: sourceLine.currency || quote.currency || 'MXN' };
    });
    const activeRelations = relations.filter(candidate => String(candidate.productId) === String(product?.id) && candidate.active !== false);
    const relation = activeRelations.find(candidate => item.supplierRelationId && String(candidate.id) === String(item.supplierRelationId))
      || activeRelations.find(candidate => item.supplierId && String(candidate.supplierId) === String(item.supplierId))
      || activeRelations.find(candidate => candidate.preferred)
      || (activeRelations.length === 1 ? activeRelations[0] : null);
    const inheritedDiscountTotal = sources.length && sources.every(source => source.discountTotal != null) ? roundInternalOrderMoney(sources.reduce((sum, source) => sum + number(source.discountTotal), 0)) : null;
    return { id: item.id || `PIL-${index + 1}`, productId: product?.id || item.productId || null, number: item.number || product?.number || '', sku: item.sku || product?.sku || '', name: item.name || product?.name || 'Producto manual', description: item.description || item.name || product?.name || 'Producto manual', unit: item.unit || product?.unit || 'unidad', quantity: Math.max(0, number(item.quantity)), unitPrice: roundInternalOrderMoney(Math.max(0, number(item.unitPrice))), discount: item.discount == null ? Math.max(0, number(sources[0]?.discount)) : Math.max(0, number(item.discount)), discountTotal: item.discountTotal ?? item.lineDiscount ?? item.discountAmount ?? inheritedDiscountTotal, taxRate: item.taxRate == null ? (sources[0]?.taxRate ?? quotationTaxRate(quotations[0])) : Math.max(0, number(item.taxRate)), purchaseCost: item.purchaseCost == null || item.purchaseCost === '' ? (relation ? number(relation.purchasePrice) : null) : Math.max(0, number(item.purchaseCost)), currency: String(item.currency || sources[0]?.currency || product?.salePriceCurrency || product?.priceCurrency || 'MXN').toUpperCase(), supplierId: item.supplierId || relation?.supplierId || null, supplierRelationId: item.supplierRelationId || relation?.id || null, observations: String(item.observations || '').trim(), sourceType: sources.length ? 'quotation' : 'manual', sources: sources.length ? sources : [{ sourceType: 'manual', quotationId: null, quotationLineNo: null, originalQuantity: null, originalUnitPrice: null, discount: 0, discountTotal: null, taxRate: quotationTaxRate(quotations[0]), currency: String(item.currency || product?.priceCurrency || 'MXN').toUpperCase() }] };
  }).filter(item => item.quantity > 0);
}
async function assertOrderClientReady(db, client, accessState) {
  const access=accessState || await readStateKeys(db,['nexo-access-v1']);
  const users=access['nexo-access-v1']?.users||[], issue=clientReadiness.orderIssue(client,users);
  if(issue)throw Object.assign(new Error(issue),{status:409});
  return clientReadiness.sellerFor(client,users);
}
async function listClientQuotations(db, clientId, user, workspace = 'operational', accessState = null) {
  const state = await readStateKeys(db, ['nexo-clients', 'nexo-commercial-orders', 'nexo-sales-quotations'], workspace), client = (state['nexo-clients'] || []).find(item => String(item.id) === String(clientId));
  if (!client || !userOwnsClient(client, user)) throw Object.assign(new Error('El cliente no está disponible para tu cartera.'), { status: 404 });
  await assertOrderClientReady(db,client,accessState);
  const convertedIds = new Set((state['nexo-commercial-orders'] || []).filter(order => String(order.status || '').toLowerCase() !== 'cancelled').flatMap(order => (order.quotationIds || [order.quotationId]).filter(Boolean).map(String)));
  return (state['nexo-sales-quotations'] || []).filter(quotation => !['cancelled', 'required'].includes(String(quotation.status || '').toLowerCase()) && !quotationIsSuperseded(quotation) && !quotation.locked && !quotation.internalOrderId && !quotation.commercialOrderId && !convertedIds.has(String(quotation.id)) && !quotationIsExpired(quotation) && quotationBelongsToClient(quotation, client)).map(quotation => ({ ...quotation, clientId: client.id }));
}
async function createInternalOrder(db, input, user, workspace = 'operational', accessState = null) {
  const state = await readStateKeys(db, ['nexo-clients', 'nexo-sales-quotations', 'nexo-commercial-orders', 'nexo-products', 'nexo-product-supplier-relations'], workspace), client = (state['nexo-clients'] || []).find(item => String(item.id) === String(input.clientId));
  if (!client || !userOwnsClient(client, user)) throw Object.assign(new Error('Selecciona un cliente de tu cartera.'), { status: 400 });
  const assignedSeller=await assertOrderClientReady(db,client,accessState);
  const selectedIds = [...new Set(Array.isArray(input.quotationIds) ? input.quotationIds.map(String) : [])], quotations = (state['nexo-sales-quotations'] || []).filter(quotation => selectedIds.includes(String(quotation.id)));
  const previousOrder = (state['nexo-commercial-orders'] || []).find(order => String(order.status || '').toLowerCase() !== 'cancelled' && (order.quotationIds || [order.quotationId]).filter(Boolean).map(String).some(id => selectedIds.includes(id)));
  if (previousOrder) throw Object.assign(new Error(`Una cotización seleccionada ya fue convertida al pedido interno ${previousOrder.id}.`), { status: 409 });
  validateInternalOrderQuotations(selectedIds, quotations, client);
  if (quotations.some(quotation => quotationIsExpired(quotation))) throw Object.assign(new Error('No puedes crear un pedido con una cotización vencida. Genera una nueva versión vigente.'), { status: 409 });
  const items = normalizeInternalOrderItems(input.items, quotations, state['nexo-products'] || [], state['nexo-product-supplier-relations'] || []);
  if (!items.length) throw Object.assign(new Error('El pedido interno requiere al menos una partida con cantidad positiva.'), { status: 400 });
  const quantityVarianceAcknowledgement = validateInternalOrderQuantityAcknowledgement(items, input.quantityVarianceAcknowledgement, user), now = new Date(), orders = Array.isArray(state['nexo-commercial-orders']) ? state['nexo-commercial-orders'] : [], id = internalOrderFolio(orders, now), commercialTermsOverride = internalOrderPaymentOverride(input.commercialTermsOverride), financial = internalOrderFinancialSnapshot(items, quotations);
  const order = { id, clientId: client.id, client: client.name, clientNumber: client.internalNumber || '', ownerId: assignedSeller.id, ownerName: assignedSeller.name, ownerSellerNumber: assignedSeller.sellerNumber || '', seller: assignedSeller.name, quotationId: selectedIds[0], quotationIds: selectedIds, sourceQuotations: quotations.map(quotation => ({ quotationId: quotation.id, status: 'converted', linkedAt: now.toISOString() })), commercialTerms: internalOrderTerms(quotations, now, commercialTermsOverride), commercialTermsOverride, ...financial, status: 'draft', observations: String(input.observations || '').trim(), quantityVarianceAcknowledgement, createdAtISO: now.toISOString(), createdAt: now.toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'medium', timeStyle: 'short' }), createdBy: user.name, timeline: [{ status: 'draft', label: 'Pedido interno creado; cotizaciones marcadas como convertidas', at: now.toISOString(), by: user.name }, ...(quantityVarianceAcknowledgement ? [{ status: 'quantity_variance_confirmed', label: 'Diferencia de cantidades contra cotización confirmada', at: quantityVarianceAcknowledgement.confirmedAt, by: quantityVarianceAcknowledgement.confirmedBy, variances: quantityVarianceAcknowledgement.variances }] : [])] };
  const convertedQuotations = (state['nexo-sales-quotations'] || []).map(quotation => selectedIds.includes(String(quotation.id)) ? { ...quotation, commercialOrderId: id, internalOrderId: id, convertedAt: now.toISOString(), statusHistory: [...(quotation.statusHistory || []), { status: 'converted', at: now.toISOString(), by: user.name, reference: id }] } : quotation);
  await saveStates(db, [['nexo-commercial-orders', [order, ...orders]], ['nexo-sales-quotations', convertedQuotations]], user.name, user.id, workspace); return order;
}
async function updateInternalOrder(db, id, input, user, workspace = 'operational') {
  const state = await readStateKeys(db, ['nexo-clients', 'nexo-sales-quotations', 'nexo-commercial-orders', 'nexo-products', 'nexo-product-supplier-relations'], workspace), orders = Array.isArray(state['nexo-commercial-orders']) ? state['nexo-commercial-orders'] : [], current = orders.find(order => String(order.id) === String(id));
  if (!current || !userOwnsClient({ ownerId: current.ownerId, ownerName: current.ownerName }, user)) throw Object.assign(new Error('El pedido interno no está disponible.'), { status: 404 });
  if (current.status !== 'draft') throw Object.assign(new Error('Un pedido interno activado no puede editarse.'), { status: 409 });
  const selectedIds = [...new Set(Array.isArray(input.quotationIds) ? input.quotationIds.map(String) : current.quotationIds || [current.quotationId])], quotations = (state['nexo-sales-quotations'] || []).filter(quotation => selectedIds.includes(String(quotation.id))), client = (state['nexo-clients'] || []).find(item => String(item.id) === String(current.clientId));
  if (!client) throw Object.assign(new Error('El cliente del pedido interno ya no está disponible.'), { status: 404 });
  validateInternalOrderQuotations(selectedIds, quotations, client, current.id);
  if (quotations.some(quotation => quotationIsExpired(quotation))) throw Object.assign(new Error('No puedes guardar el pedido con una cotización vencida. Genera una nueva versión vigente.'), { status: 409 });
  const items = normalizeInternalOrderItems(input.items, quotations, state['nexo-products'] || [], state['nexo-product-supplier-relations'] || []); if (!items.length) throw Object.assign(new Error('El pedido interno requiere al menos una partida.'), { status: 400 });
  const quantityVarianceAcknowledgement = validateInternalOrderQuantityAcknowledgement(items, input.quantityVarianceAcknowledgement, user), now = new Date().toISOString(), commercialTermsOverride = internalOrderPaymentOverride(input.commercialTermsOverride), financial = internalOrderFinancialSnapshot(items, quotations), next = { ...current, quotationIds: selectedIds, quotationId: selectedIds[0], sourceQuotations: quotations.map(quotation => ({ quotationId: quotation.id, status: 'converted', linkedAt: now })), commercialTerms: internalOrderTerms(quotations, new Date(now), commercialTermsOverride), commercialTermsOverride, ...financial, observations: String(input.observations || '').trim(), quantityVarianceAcknowledgement, updatedAt: now, timeline: [...(current.timeline || []), { status: 'draft', label: 'Pedido interno actualizado', at: now, by: user.name }, ...(quantityVarianceAcknowledgement ? [{ status: 'quantity_variance_confirmed', label: 'Diferencia de cantidades contra cotización confirmada', at: quantityVarianceAcknowledgement.confirmedAt, by: quantityVarianceAcknowledgement.confirmedBy, variances: quantityVarianceAcknowledgement.variances }] : [])] };
  const linkedQuotations = (state['nexo-sales-quotations'] || []).map(quotation => { const linkedId = quotation.internalOrderId || quotation.commercialOrderId, selected = selectedIds.includes(String(quotation.id)); if (String(linkedId || '') === String(current.id) && !selected) { const released = { ...quotation }; delete released.internalOrderId; delete released.commercialOrderId; delete released.convertedAt; return { ...released, statusHistory: [...(released.statusHistory || []), { status: 'conversion_released', at: now, by: user.name, reference: current.id }] }; } return selected ? { ...quotation, internalOrderId: current.id, commercialOrderId: current.id, convertedAt: quotation.convertedAt || now } : quotation; });
  await saveStates(db, [['nexo-commercial-orders', orders.map(order => String(order.id) === String(id) ? next : order)], ['nexo-sales-quotations', linkedQuotations]], user.name, user.id, workspace); return next;
}
async function lockOrderBalances(db,workspace){
  const keys=['nexo-clients','nexo-commercial-orders','nexo-sales-quotations'].map(key=>workspaceStateKey(workspace,key));
  await db.query('SELECT state_key FROM app_state WHERE state_key IN ($1,$2,$3) ORDER BY state_key FOR UPDATE',keys);
}
async function registerClientAdvance(db,clientId,input,user,workspace='operational'){
  return transaction(db,async db=>{
    await lockOrderBalances(db,workspace);
    const state=await readStateKeys(db,['nexo-clients','nexo-commercial-orders','nexo-sales-quotations','nexo-order-operations-v1'],workspace),clients=state['nexo-clients']||[],orders=state['nexo-commercial-orders']||[],customer=clients.find(row=>String(row.id)===String(clientId));
    if(!customer||!userOwnsClient(customer,user))throw Object.assign(new Error('El cliente no está disponible para tu cartera.'),{status:403});
    if(!/^[A-Za-z0-9-]{12,100}$/.test(String(input.requestId||'')))throw Object.assign(new Error('Actualiza el formulario para identificar esta operación.'),{status:400});
    const prior=(customer.advances||[]).find(row=>row.requestId===input.requestId);
    if(prior){const orderId=prior.applications?.[0]?.orderId;return {client:customer,order:orders.find(row=>row.id===orderId)||null,advance:prior,duplicate:true,applied:(prior.applications||[]).reduce((sum,row)=>sum+Number(row.amount||0),0)};}
    const order=input.orderId?orders.find(row=>String(row.id)===String(input.orderId)):null;
    if(input.orderId&&(!order||String(order.clientId)!==String(customer.id)))throw Object.assign(new Error('El pedido no pertenece al cliente seleccionado.'),{status:400});
    const currentOrder=order?.items?.length?commercialMoney.effectiveSnapshot(order,state['nexo-sales-quotations']||[],state['nexo-order-operations-v1']||{}):order;
    let result;try{result=clientAdvances.register(clientAdvances.reconcile(customer,orders,user.name,timestamp()),currentOrder,input,user.name,timestamp(),'ANT-'+crypto.randomUUID())}catch(error){throw Object.assign(error,{status:400})}
    if(result.order)result.order={...order,advanceApplications:result.order.advanceApplications,paymentSummary:result.order.paymentSummary,advanceSettlementChecked:true};
    await writeState(db,'nexo-clients',clients.map(row=>row.id===customer.id?result.client:row),user.name,user.id,workspace,{allowAdvanceSettlement:true});
    if(result.order)await writeState(db,'nexo-commercial-orders',orders.map(row=>row.id===result.order.id?result.order:row),user.name,user.id,workspace);
    if(workspace!=='training')await rebuildMaterialized(db);
    return result;
  });
}
async function activateInternalOrder(db, id, input, user, workspace = 'operational') {
  return transaction(db, async db => {
  await lockOrderBalances(db,workspace);
  const state = await readStateKeys(db, ['nexo-sales-quotations', 'nexo-commercial-orders'], workspace), orders = Array.isArray(state['nexo-commercial-orders']) ? state['nexo-commercial-orders'] : [], current = orders.find(order => String(order.id) === String(id));
  if (!current || !userOwnsClient({ ownerId: current.ownerId, ownerName: current.ownerName }, user)) throw Object.assign(new Error('El pedido interno no está disponible.'), { status: 404 });
  if (current.status !== 'draft') throw Object.assign(new Error('El pedido interno ya fue activado.'), { status: 409 });
  const now = new Date().toISOString(), acceptance = input.acceptance && typeof input.acceptance === 'object' ? input.acceptance : null;
  if (!acceptance?.reference && !acceptance?.fileName) throw Object.assign(new Error('Registra una referencia o evidencia para activar el pedido interno.'), { status: 400 });
  const quotationIds = [...new Set((current.quotationIds || [current.quotationId]).filter(Boolean).map(String))], quotations = Array.isArray(state['nexo-sales-quotations']) ? state['nexo-sales-quotations'] : [];
  const sourceQuotations = quotations.filter(quotation => quotationIds.includes(String(quotation.id)));
  if (!quotationIds.length || sourceQuotations.length !== quotationIds.length) throw Object.assign(new Error('No se encontraron todas las cotizaciones origen del pedido interno.'), { status: 409 });
  if (sourceQuotations.some(quotation => quotationIsExpired(quotation))) throw Object.assign(new Error('No puedes activar el pedido porque una cotización origen ya venció. Genera una nueva versión vigente.'), { status: 409 });
  const lockReason = `Pedido interno ${current.id} activado y enviado a OC a proveedores.`; let requiredQuotations = quotations.map(quotation => {
    if (!quotationIds.includes(String(quotation.id))) return quotation;
    return { ...quotation, status: 'required', locked: true, lockedAtISO: now, lockedBy: user.name, lockedReason: lockReason, requiredAtISO: now, requiredBy: user.name, internalOrderId: current.id, statusHistory: [...(quotation.statusHistory || []), { status: 'required', at: now, by: user.name, reason: lockReason, internalOrderId: current.id }] };
  });
  const financial = internalOrderFinancialSnapshot(current.items, sourceQuotations); let next = { ...current, ...financial, status: 'active', acceptance, activatedAtISO: now, activatedBy: user.name, sourceQuotations: (current.sourceQuotations || []).map(source => quotationIds.includes(String(source.quotationId)) ? { ...source, status: 'required', requiredAtISO: now } : source), activatedSnapshot: { items: financial.items, totalsByCurrency: financial.totalsByCurrency, quotationIds: current.quotationIds, observations: current.observations }, timeline: [...(current.timeline || []), { status: 'active', label: 'Pedido interno activado; cotizaciones requeridas y bloqueadas', at: now, by: user.name }] };
  const hasReserved=sourceQuotations.some(quote=>(quote.advanceReservations||[]).some(row=>row.status==='reserved')||Object.values(quote.advanceRequestedByCurrency||{}).some(value=>Number(value)>0));
  let updatedClients=null;
  if(hasReserved){
    const clients=(await readStateKeys(db,['nexo-clients'],workspace))['nexo-clients']||[],customer=clients.find(row=>String(row.id)===String(current.clientId));
    if(!customer)throw Object.assign(new Error('No se encontró el cliente del saldo reservado.'),{status:409});
    let settlement;try{settlement=clientAdvances.settle(next,customer,requiredQuotations.filter(q=>quotationIds.includes(String(q.id))),user.name,now)}catch(error){throw Object.assign(error,{status:409})}
    next=settlement.order;updatedClients=clients.map(row=>String(row.id)===String(customer.id)?settlement.client:row);
    const byId=new Map(settlement.quotations.map(quote=>[quote.id,quote]));requiredQuotations=requiredQuotations.map(quote=>byId.get(quote.id)||quote);
  }else{next.advanceSettlementChecked=true;next.advanceReservationSettlementChecked=true;next.paymentSummary=clientAdvances.summary(next);}
  const client=db;
    if(updatedClients)await writeState(client,'nexo-clients',updatedClients,user.name,user.id,workspace,{allowAdvanceSettlement:true});
    await writeState(client, 'nexo-sales-quotations', requiredQuotations, user.name, user.id, workspace);
    await writeState(client, 'nexo-commercial-orders', orders.map(order => String(order.id) === String(id) ? next : order), user.name, user.id, workspace);
    if (workspace !== 'training') await rebuildMaterialized(client);
  return updatedClients?{...next,updatedClient:updatedClients.find(row=>String(row.id)===String(current.clientId))}:next;
  });
}
async function cancelInternalOrder(db, id, input, user, workspace = 'operational') {
  return transaction(db, async client => {
    await lockOrderBalances(client, workspace);
    const reason = String(input?.reason || '').trim();
    if (reason.length < 8) throw Object.assign(new Error('Indica un motivo de al menos 8 caracteres.'), { status: 400 });
    const state = await readStateKeys(client, ['nexo-commercial-orders', 'nexo-sales-quotations', 'nexo-order-operations-v1'], workspace);
    const orders = state['nexo-commercial-orders'] || [], current = orders.find(order => String(order.id) === String(id));
    if (!current || !userOwnsClient({ ownerId: current.ownerId, ownerName: current.ownerName }, user)) throw Object.assign(new Error('El pedido interno no está disponible.'), { status: 404 });
    if (!['draft', 'pending', 'active'].includes(String(current.status || '').toLowerCase())) throw Object.assign(new Error('Este pedido ya no admite cancelación.'), { status: 409 });
    const operations = state['nexo-order-operations-v1'] || {};
    if ((operations.requisitions || []).some(row => String(row.clientOrderId || row.id) === String(id)) ||
      (operations.supplierOrders || []).some(row => String(row.clientOrderId) === String(id) || (row.clientOrderIds || []).map(String).includes(String(id))) ||
      (operations.shipments || []).some(row => String(row.clientOrderId || row.requisitionId) === String(id)) ||
      (operations.customerInvoices || []).some(row => String(row.clientOrderId || row.orderId) === String(id)))
      throw Object.assign(new Error('El pedido ya tiene operaciones posteriores. Cancela o concilia esas operaciones desde su expediente.'), { status: 409 });
    if ((current.advanceApplications || []).some(row => Number(row.amount) > 0)) throw Object.assign(new Error('El pedido tiene anticipos aplicados. Concilia el saldo antes de cancelarlo.'), { status: 409 });
    const quotations = state['nexo-sales-quotations'] || [], linked = quotations.filter(quote => String(quote.internalOrderId || quote.commercialOrderId || '') === String(id));
    if (linked.some(quote => (quote.advanceApplications || []).some(row => Number(row.amount) > 0) || (quote.advanceReservations || []).some(row => row.status === 'reserved')))
      throw Object.assign(new Error('Una cotización tiene anticipos aplicados o reservados. Concilia el saldo antes de cancelar.'), { status: 409 });
    const at = timestamp(), next = { ...current, status: 'cancelled', cancellationReason: reason, cancelledAtISO: at, cancelledBy: user.name, cancelledById: user.id, timeline: [...(current.timeline || []), { status: 'cancelled', label: 'Pedido interno cancelado', reason, at, by: user.name, byId: user.id }] };
    const released = quotations.map(quote => {
      if (!linked.includes(quote)) return quote;
      const result = { ...quote, statusHistory: [...(quote.statusHistory || []), { status: 'conversion_released', at, by: user.name, reason, reference: id }] };
      delete result.internalOrderId; delete result.commercialOrderId; delete result.convertedAt;
      if (result.status === 'required' && result.lockedReason === `Pedido interno ${id} activado y enviado a OC a proveedores.`) {
        result.status = [...(quote.statusHistory || [])].reverse().find(entry => !['required', 'converted'].includes(entry.status))?.status || 'sent'; result.locked = false;
        delete result.lockedAtISO; delete result.lockedBy; delete result.lockedReason; delete result.requiredAtISO; delete result.requiredBy;
      }
      return result;
    });
    await writeState(client, 'nexo-sales-quotations', released, user.name, user.id, workspace);
    await writeState(client, 'nexo-commercial-orders', orders.map(order => String(order.id) === String(id) ? next : order), user.name, user.id, workspace);
    if (workspace !== 'training') await rebuildMaterialized(client);
    return { order: next, quotations: released };
  });
}
async function decideApproval(db, id, decision, reviewer) {
  if (!['approved', 'rejected'].includes(decision.status)) throw Object.assign(new Error('La decisión no es válida.'), { status: 400 });
  const reason = String(decision.reason || '').trim(); if (reason.length < 8) throw Object.assign(new Error('La decisión requiere una justificación de al menos 8 caracteres.'), { status: 400 });
  return transaction(db, async client => {
    const { rows } = await client.query('SELECT * FROM approval_requests WHERE id=$1', [id]); const approval = rows[0] && readApproval(rows[0]);
    if (!approval) throw Object.assign(new Error('La solicitud no existe.'), { status: 404 });
    if (approval.status !== 'pending') throw Object.assign(new Error('La solicitud ya fue resuelta.'), { status: 409 });
    if (String(approval.requested_by_id) === String(reviewer.id)) throw Object.assign(new Error('Quien solicita no puede aprobar su propia operación.'), { status: 403 });
    const reviewedAt = timestamp();
    await client.query('UPDATE approval_requests SET status=$2,reviewed_by_id=$3,reviewed_by_name=$4,reviewed_at=$5,decision_reason=$6 WHERE id=$1', [id, decision.status, reviewer.id, reviewer.name, reviewedAt, reason]);
    await appendLedger(client, { id: `LEDGER:${id}:${decision.status}`, eventType: `approval_${decision.status}`, entityType: approval.entity_type, entityId: approval.entity_id || id, actorId: reviewer.id, actorName: reviewer.name, detail: { approvalId: id, actionType: approval.action_type, reason } });
    return { ...approval, status: decision.status, reviewedById: reviewer.id, reviewedByName: reviewer.name, reviewedAt, decisionReason: reason };
  });
}

module.exports = { STATE_KEYS, openDatabase, hasOperationalState, readState, readStateKeys, stateEgressDiagnostics, saveState, saveStates, importSnapshot, resetOperationalData, emptyTrainingState, listResource, listAudit, listQuotationHistory, rebuildMaterialized, createApproval, listApprovals, decideApproval, executiveDashboard, operationalAlerts, listClientQuotations, createInternalOrder, updateInternalOrder, activateInternalOrder, cancelInternalOrder, registerClientAdvance };
