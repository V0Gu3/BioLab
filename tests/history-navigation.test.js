const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const app=fs.readFileSync(require.resolve('../app.js'),'utf8'),code=app.slice(app.indexOf("let activeNavigationView = ''"),app.indexOf('const mobileMenuButton='));
function harness({hash='',saved=null}={}){
 const events={},classes=()=>{const set=new Set();return{contains:x=>set.has(x),add:x=>set.add(x),toggle:(x,on)=>on?set.add(x):set.delete(x)};};
 const pages=['panel','inventarioView','newInternalOrderView','reportesView'].map(id=>({id,classList:classes()})),urls=['#panel','#inventario','#nuevo-pedido-interno','#reportes'];
 let extraClicks=0;const links=pages.map((p,i)=>({dataset:{view:p.id},hash:urls[i],hidden:false,textContent:p.id,classList:classes(),closest:()=>null,cloneNode(){return{textContent:this.textContent,querySelector:()=>null}},addEventListener(type,fn){this.handler=fn},click(){extraClicks++;this.handler({preventDefault(){}})}}));
 const crumb={},field={value:'Borrador sin guardar'},location={hash},entries=[{hash,state:null}];let position=0,savedState=saved,refreshes=0;
 const history={scrollRestoration:'auto',get state(){return entries[position].state},replaceState(state,_,url){entries[position]={hash:url??location.hash,state};if(url)location.hash=url;},pushState(state,_,url){entries.splice(position+1);entries.push({hash:url,state});position++;location.hash=url;}};
 const window={location,history,scrollY:0,addEventListener:(type,fn)=>{events[type]=fn},scrollTo:({top})=>{window.scrollY=top}};
 const document={querySelectorAll:selector=>selector==='main > .page'?pages:links};
 const context=vm.createContext({document,window,history,$:()=>crumb,navigationStateKey:()=> 'QA',saveNavigationState:(view,scrollY)=>{savedState={view,scrollY}},readNavigationState:()=>savedState,setNavGroupExpanded(){},refreshOperationalInsights(){refreshes++},requestAnimationFrame:fn=>{fn();return 0}});
 vm.runInContext(code+'\nthis.restore=restoreNavigationState;',context);context.restore();
 const active=()=>pages.find(page=>!page.classList.contains('view-page'))?.id;
 const traverse=offset=>{position+=offset;location.hash=entries[position].hash;events.popstate({state:history.state});events.hashchange({});};
 return{links,pages,history,entries,events,field,window,location,active,traverse,refreshes:()=>refreshes,clicks:()=>extraClicks};
}
test('Atrás y Adelante cambian la vista sin repetir clics, reiniciar captura ni añadir historial',()=>{
 const h=harness();assert.equal(h.active(),'panel');h.links[1].click();h.window.scrollY=320;h.events.scroll();h.links[2].click();h.field.value='Pedido capturado';h.window.scrollY=180;h.events.scroll();const clicks=h.clicks(),count=h.entries.length;
 h.traverse(-1);assert.equal(h.active(),'inventarioView');assert.equal(h.window.scrollY,320);h.traverse(1);assert.equal(h.active(),'newInternalOrderView');assert.equal(h.window.scrollY,180);assert.equal(h.field.value,'Pedido capturado');assert.equal(h.clicks(),clicks);assert.equal(h.entries.length,count);assert.equal(h.history.scrollRestoration,'manual');
});
test('entrar en la misma sección no duplica entradas y la URL inicial tiene prioridad sobre la vista guardada',()=>{
 const h=harness({hash:'#inventario',saved:{view:'reportesView',scrollY:10}});assert.equal(h.active(),'inventarioView');h.links[1].click();assert.equal(h.entries.length,1);h.links[3].click();assert.equal(h.active(),'reportesView');assert.equal(h.entries.length,2);
});
test('el historial no permite volver a una vista restringida y los dos eventos del navegador no duplican el refresco',()=>{
 const h=harness();h.links[1].click();h.links[2].click();h.links[1].hidden=true;const initial=h.refreshes();h.traverse(-1);assert.equal(h.active(),'panel');assert.equal(h.location.hash,'#panel');assert.equal(h.refreshes(),initial+1);
});
test('cambiar el fragmento directamente muestra la sección sin simular clic ni recargar',()=>{
 const h=harness();h.location.hash='#reportes';h.events.hashchange();assert.equal(h.active(),'reportesView');assert.equal(h.clicks(),0);assert.equal(h.entries.length,1);
});
