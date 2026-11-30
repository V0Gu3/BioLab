'use strict';
// La identidad sobrevive al borrado y al restablecimiento del inventario.
const normalize = value => String(value || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es-MX');
const manual = product => !['price_list', 'price_catalog_master'].includes(product.source);
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const conflict = number => Object.assign(new Error(`El número ${number} pertenece a un producto anterior. Solo puede recuperarse con el mismo proveedor, descripción e identidad original. Actualiza el formulario.`), {status:409});
const ddl = `CREATE TABLE IF NOT EXISTS product_number_history (
 workspace TEXT NOT NULL, product_number TEXT NOT NULL, supplier_id TEXT NOT NULL,
 identity_json JSONB NOT NULL, active BOOLEAN NOT NULL DEFAULT FALSE,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(workspace,product_number))`;

async function put(db, workspace, product, active) {
  await db.query(`INSERT INTO product_number_history(workspace,product_number,supplier_id,identity_json,active) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(workspace,product_number) DO UPDATE SET identity_json=EXCLUDED.identity_json,active=EXCLUDED.active,updated_at=CURRENT_TIMESTAMP`,
  [workspace, String(product.number).trim(), String(product.supplierId || ''), JSON.stringify({id:product.id ?? null,name:product.name || null,sku:product.sku || null}), active]);
}
async function initialize(db) {
  await db.query(ddl);
  // Una sola lectura al migrar; nunca se descarga el catálogo para proponer números.
  const states=await db.query('SELECT state_key,payload_json FROM app_state WHERE state_key IN ($1,$2)', ['nexo-products','training:nexo-products']);
  for(const row of states.rows)for(const product of parse(row.payload_json)||[])if(manual(product)&&product.number)await put(db,row.state_key.startsWith('training:')?'training':'operational',product,product.active!==false);
  await seedLegacyNumbers(db);
}
async function seedLegacyNumbers(db) {
  const suppliers=await db.query('SELECT payload_json FROM app_state WHERE state_key=$1',['training:nexo-suppliers']);
  if((parse(suppliers.rows[0]?.payload_json)||[]).some(row=>row.id==='PRV-001'&&normalize(row.name)==='abalat biorad')) {
    for(const number of ['1560021','1560022','1560023'])await db.query(`INSERT INTO product_number_history(workspace,product_number,supplier_id,identity_json,active) VALUES($1,$2,$3,$4,FALSE) ON CONFLICT(workspace,product_number) DO NOTHING`,['training',number,'PRV-001',JSON.stringify({id:null,name:null,sku:null,origin:'C8-07: número histórico reportado; descripción sin verificar'})]);
  }
}
async function rows(db,workspace) {
  return (await db.query('SELECT product_number,supplier_id,identity_json,active FROM product_number_history WHERE workspace=$1',[workspace])).rows.map(row=>({...row,identity:parse(row.identity_json)}));
}
function nextNumber(value) {
  const match=String(value).match(/^(.*?)(\d+)$/);
  if(!match||match[2].length>14)throw Object.assign(new Error('El número de producto no tiene un consecutivo válido.'),{status:400});
  return match[1]+String(Number(match[2])+1).padStart(match[2].length,'0');
}
async function propose(db,workspace,{supplierId,description,number,sku}) {
  const history=await rows(db,workspace),matches=history.filter(row=>!row.active&&row.supplier_id===supplierId&&row.identity.id!=null&&normalize(row.identity.name)&&normalize(row.identity.name)===normalize(description));
  if(matches.length===1){const row=matches[0];return {number:row.product_number,sku:row.identity.sku||sku,productId:row.identity.id,reused:true};}
  let candidate=String(number||'').trim();nextNumber(candidate);
  const used=new Set(history.map(row=>row.product_number));
  while(used.has(candidate))candidate=nextNumber(candidate);
  let nextSku=String(sku)===String(number)?candidate:String(sku||'');
  const usedSkus=new Set(history.map(row=>row.identity.sku).filter(Boolean));
  while(usedSkus.has(nextSku))nextSku=nextNumber(nextSku);
  return {number:candidate,sku:nextSku,productId:null,reused:false};
}
async function protect(db,payload,storageKey,workspace) {
  // Serializa con otras escrituras del mismo catálogo; la PK cubre el primer alta.
  try{await db.query('SELECT pg_advisory_xact_lock($1)',[workspace==='training'?90226017:90226018]);}
  catch(error){if(!/pg-mem|advisory_xact_lock.*does not exist|not supported/i.test(error.message||''))throw error;}
  await db.query('SELECT revision FROM app_state WHERE state_key=$1 FOR UPDATE',[storageKey]);
  const history=await rows(db,workspace),byNumber=new Map(history.map(row=>[row.product_number,row])),seen=new Set(),events=[];
  for(const product of payload){
    const number=String(product.number||'').trim(),old=byNumber.get(number);
    if(!number||(!manual(product)&&!old))continue;
    if(seen.has(number))throw conflict(number);seen.add(number);
    if(history.some(row=>row.product_number!==number&&row.identity.sku&&row.identity.sku===product.sku))throw conflict(number);
    if(old){
      const sameId=old.identity.id!=null&&String(old.identity.id)===String(product.id),sameSupplier=old.supplier_id===String(product.supplierId||'');
      if(!sameId||!sameSupplier||(!old.active&&normalize(old.identity.name)!==normalize(product.name)))throw conflict(number);
    }
    const active=product.active!==false;
    if(!old||old.active!==active)events.push({eventType:!old?'product_number_registered':active?'product_number_reactivated':'product_number_retired',entityType:'product',entityId:String(product.id),detail:{workspace,number,supplierId:product.supplierId,name:product.name}});
  }
  // Validar todo antes de modificar la reserva de ningún número.
  for(const product of payload)if(product.number&&(manual(product)||byNumber.has(String(product.number).trim()))){
    const old=byNumber.get(String(product.number).trim());
    if(!old||old.active!==(product.active!==false)||old.identity.name!==product.name||old.identity.sku!==product.sku)await put(db,workspace,product,product.active!==false);
  }
  for(const old of history)if(old.active&&!seen.has(old.product_number)){
    await db.query('UPDATE product_number_history SET active=FALSE,updated_at=CURRENT_TIMESTAMP WHERE workspace=$1 AND product_number=$2',[workspace,old.product_number]);
    events.push({eventType:'product_number_retired',entityType:'product',entityId:String(old.identity.id),detail:{workspace,number:old.product_number,supplierId:old.supplier_id,name:old.identity.name}});
  }
  return events;
}
module.exports={initialize,seedLegacyNumbers,propose,protect};
