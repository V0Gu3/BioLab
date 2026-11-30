const { newDb } = require('pg-mem');
const { openDatabase } = require('../../server/db');

async function createTestDatabase() {
  const memory = newDb({ autoCreateForeignKeyIndices: true });
  memory.public.registerFunction({ name: 'octet_length', args: ['text'], returns: 'integer', implementation: value => Buffer.byteLength(String(value || '')) });
  memory.public.registerFunction({name:'jsonb_path_query_array',args:['jsonb','text'],returns:'jsonb',implementation:(value,path)=>{
    if(path==='$[*].id')return value.map(row=>row.id).filter(id=>id!=null);
    if(path==='$[*] ? (@.status == "cancelled").id')return value.filter(row=>row.status==='cancelled').map(row=>row.id).filter(id=>id!=null);
    throw Error('Ruta JSON no cubierta por la prueba: '+path);
  }});
  const adapter = memory.adapters.createPg(), pool = new adapter.Pool();
  await openDatabase({ pool });
  return pool;
}

module.exports = { createTestDatabase };
