const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{jsPDF}=require('jspdf');
const docs=require('../flow-documents'),app=fs.readFileSync(require.resolve('../app.js'),'utf8');
const movement={id:'MOV-01583588-BL5',type:'traspaso',quantity:1,qty:'1 uds.',warehouseId:'2',toWarehouseId:'1',reference:'QA-TRA-C8-001',reason:'Traspaso de prueba QA',detail:'Producto QA',evidence:[{id:'EV',hash:'hash-QA'}]};
test('C8-13: vista previa y descarga identifican el traspaso, referencia y almacenes sin cambiar el registro',()=>{
 const before=JSON.stringify(movement),calls=[],root={jspdf:{jsPDF},BioFlowDocs:{...docs,preview:(kind,payload)=>calls.push({kind,payload}),download:(kind,payload)=>calls.push({kind,payload})}},source=fs.readFileSync(require.resolve('../document-preview.js'),'utf8');
 const c=vm.createContext({root});vm.runInContext(source.slice(source.indexOf('  function previewMovement('),source.indexOf('  function previewPurchaseOrder(')),c);c.previewMovement(movement);
 const d=vm.createContext({window:root,products:[],movementMeta:record=>record});vm.runInContext(app.slice(app.indexOf('function downloadMovementRecord('),app.indexOf('function downloadPurchaseOrderRecord(')),d);d.downloadMovementRecord(movement);
 assert.deepEqual(calls[0],calls[1]);assert.equal(calls[0].kind,'inventory_transfer');assert.equal(calls[0].payload.reference,'QA-TRA-C8-001');assert.match(calls[0].payload.warehouse,/Origen: Almacén 02.*Destino: Almacén 01/);
 const pdf=docs.create(calls[0].kind,calls[0].payload,jsPDF),text=pdf.output();assert.match(text,/TRASPASO ENTRE ALMACENES/);assert.match(text,/QA-TRA-C8-001/);assert.equal(JSON.stringify(movement),before);
 for(const [type,kind]of [['entrada','inventory_entry'],['salida','inventory_exit'],['merma','inventory_waste']])assert.equal(docs.movementDocument({...movement,type}).kind,kind);
});
function form(){
 const fields=new Map(),$=selector=>{if(!fields.has(selector)){const field={value:'',hidden:true,style:{},dataset:{},textContent:'',innerHTML:'',removeAttribute(){},toggleAttribute(name,value){this[name]=value}};field.owner={hidden:false,style:{}};field.closest=()=>field.owner;fields.set(selector,field)}return fields.get(selector)};
 const products=[{id:'P1',supplierId:'S1',a1:2,a2:0}],window={BioOrders:{manualMovementAvailability:(_productId,_warehouseId,physical)=>({physical,available:physical,reserved:0,committed:0})}},context=vm.createContext({$,products,window,document:{querySelectorAll:()=>[]},lucide:{createIcons(){}},generatePurchaseOrderFolio:()=> 'OCP-QA',renderMovementProductResults(){},movementStockFeedbackElement:()=>$('#feedback')});
 for(const prefix of ['function movementWarehouseLabel(','function movementStockCheck(','function movementStockMessage(','function updateMovementStockFeedback(','function updateForm(','function changeMovementWarehouse('])vm.runInContext(app.split('\n').find(line=>line.startsWith(prefix)),context);
 $('#type').value='traspaso';$('#from').value='2';$('#to').value='2';$('#product').value='P1';$('#quantity').value='1';$('#movementProductSearch').value='Producto seleccionado';$('#movementProductResults').hidden=true;
 return {fields,$,context,products};
}
test('C8-13: cambiar almacén conserva el producto y señala falta de existencia sin modificar inventario',()=>{
 const ui=form(),before=JSON.stringify(ui.products);ui.context.changeMovementWarehouse('from');assert.equal(ui.$('#product').value,'P1');assert.equal(ui.$('#movementProductSearch').value,'Producto seleccionado');assert.equal(ui.$('#to').value,'1');assert.match(ui.$('#feedback').textContent,/libre: 0/);assert.equal(ui.$('#quantity')['aria-invalid'],true);
 ui.$('#from').value='1';ui.context.changeMovementWarehouse('from');assert.equal(ui.$('#product').value,'P1');assert.equal(ui.$('#quantity')['aria-invalid'],false);assert.equal(JSON.stringify(ui.products),before);
});
test('C8-13: las operaciones con respaldo obligatorio no muestran campos opcionales que serían ignorados',()=>{
 const ui=form();for(const type of ['salida','merma','traspaso']){ui.$('#type').value=type;ui.context.updateForm();assert.equal(ui.$('#movementRequiredProofInfo').hidden,false);assert.equal(ui.$('#note').owner.style.display,'none');assert.equal(ui.$('#movementEvidence').owner.style.display,'none');assert.equal(ui.$('#movementForm .submit span').textContent,'Continuar y validar respaldo')}
 ui.$('#type').value='entrada';ui.context.updateForm();assert.equal(ui.$('#movementRequiredProofInfo').hidden,true);assert.equal(ui.$('#note').owner.hidden,false);assert.equal(ui.$('#movementEvidence').owner.hidden,false);assert.equal(ui.$('#quotationFile').required,true);
});
