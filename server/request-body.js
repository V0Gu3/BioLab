'use strict';
const {createGunzip}=require('node:zlib');

// Limitar por separado los bytes recibidos y el JSON descomprimido. Un cuerpo
// inválido se rechaza antes de ejecutar cualquier operación de persistencia.
function readJson(request,maxBytes=15*1024*1024){
  return new Promise((resolve,reject)=>{
    const encoding=String(request.headers?.['content-encoding']||'identity').trim().toLowerCase();
    if(!['identity','gzip'].includes(encoding)){
      request.on('error',()=>{});request.resume();reject(Object.assign(new Error('La codificación de la solicitud no está soportada.'),{status:415}));return;
    }
    let received=0,decoded=0,done=false;const chunks=[],decoder=encoding==='gzip'?createGunzip():null,input=decoder||request;
    const fail=(message,status=400)=>{
      if(done)return;done=true;chunks.length=0;
      if(decoder){request.unpipe(decoder);decoder.destroy();}
      request.resume();reject(Object.assign(new Error(message),{status}));
    };
    if(Number(request.headers?.['content-length']||0)>maxBytes){fail('La solicitud supera el límite permitido.',413);return;}
    request.on('aborted',()=>fail('La solicitud se interrumpió antes de completarse.'));
    request.on('error',()=>fail('No fue posible leer la solicitud.'));
    request.on('data',chunk=>{received+=Buffer.byteLength(chunk);if(received>maxBytes)fail('La solicitud supera el límite permitido.',413);});
    input.on('data',chunk=>{
      if(done)return;const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);decoded+=bytes.length;
      if(decoded>maxBytes){fail('La solicitud descomprimida supera el límite permitido.',413);return;}
      chunks.push(bytes);
    });
    input.on('error',()=>fail('El cuerpo gzip no es válido.'));
    input.on('end',()=>{
      if(done)return;done=true;
      try{const body=Buffer.concat(chunks,decoded).toString('utf8');resolve(body?JSON.parse(body):{});}
      catch{reject(Object.assign(new Error('El cuerpo JSON no es válido.'),{status:400}));}
    });
    if(decoder)request.pipe(decoder);
  });
}
module.exports={readJson};
