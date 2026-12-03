const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
test('caché: ambos HTML versionan JS, CSS e imágenes por contenido y el acceso conserva no-store',()=>{
 execFileSync(process.execPath,[path.join(root,'scripts/build-public.js')]);
 for(const page of ['index.html','login.html']){
  const html=fs.readFileSync(path.join(root,'public',page),'utf8');let found=0;
  for(const match of html.matchAll(/["']((?:assets\/)?[a-z0-9_./-]+\.(?:js|mjs|css|png|webp|svg|ico))\?v=([a-f0-9]{16})["']/gi)){
   const expected=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,match[1]))).digest('hex').slice(0,16);assert.equal(match[2],expected);found++;
  }
  assert.ok(found>5);assert.match(html,/login\.css\?v=[a-f0-9]{16}|styles\.css\?v=[a-f0-9]{16}/);
  assert.doesNotMatch(html,/(?:src|href)=["'][^"']+\.(?:js|css)\?v=2026/);
 }
 const config=require('../vercel.json');for(const route of ['/','/index.html','/login.html'])assert.ok(config.headers.find(row=>row.source===route).headers.some(row=>row.key==='Cache-Control'&&row.value.includes('no-store')));
 const immutable=config.headers.find(row=>row.headers.some(header=>header.value.includes('immutable')));assert.ok(immutable);assert.deepEqual(immutable.has,[{type:'query',key:'v',value:'[a-f0-9]{16}'}]);assert.ok(!immutable.source.includes('html'));
 assert.ok(fs.existsSync(path.join(root,'public/assets/probiolab-login-lab-background.webp')));
});
test('imágenes: los logotipos PNG conservan transparencia y resolución de impresión, y el login usa WebP',()=>{
 for(const name of ['probiolab-logo-transparent.png','probiolab-logo-print-transparent.png']){
  const file=fs.readFileSync(path.join(root,'assets',name));assert.equal(file.readUInt32BE(16),720);assert.ok(file.length<70000);assert.ok(file.includes(Buffer.from('tRNS'))||file[25]===6);
 }
 assert.ok(fs.statSync(path.join(root,'assets/probiolab-login-lab-background.webp')).size<100000);assert.ok(!fs.readFileSync(path.join(root,'login.css'),'utf8').includes('probiolab-login-lab-background.png'));
});
