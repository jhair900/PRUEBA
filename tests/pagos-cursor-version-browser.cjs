// Pagos o Ventas aislados con API ficticia. Parámetro opcional: ventas.
'use strict';
const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const moduleName=process.argv[2]||'pagos';
assert.ok(['pagos','ventas'].includes(moduleName));
const pageFile=moduleName+'.html';
const rowIndex=moduleName==='pagos'?0:5; // Contrato de prestación / Recibo de venta.
const readAction=moduleName==='pagos'?'getPagoByPlaca':'getVentaByPlaca';
const currentHtml=fs.readFileSync(path.join(root,pageFile),'utf8');
const currentVersion=JSON.parse(fs.readFileSync(path.join(root,'version.json'),'utf8')).version;
const oldVersion='20261028T161839136537Z';
const cachedHtml=currentHtml.replace('content="'+currentVersion+'"','content="'+oldVersion+'"');
// Funciones leídas en la pestaña antigua de Pagos, utilizadas como control de regresión.
const legacyUppercase="function toUpperInPlace(el){\n  el.value = String(el.value || '').toUpperCase();\n}";
const legacyBinding=`function bindUppercaseInputs(scope=document){
  scope.querySelectorAll('input[type="text"]').forEach(inp => {
    inp.addEventListener('input', () => toUpperInPlace(inp));
    toUpperInPlace(inp);
  });
}`;

async function setup(browser,options={}){
 const context=await browser.newContext({viewport:{width:1360,height:900}});
 const page=await context.newPage(),errors=[],calls=[],navigations=[];
 let releaseManifest;
 const manifestGate=options.holdManifest?new Promise(resolve=>releaseManifest=resolve):Promise.resolve();
 page.on('pageerror',error=>errors.push(error.message));
 page.on('dialog',dialog=>dialog.accept());
 await context.addInitScript(preload=>{
  localStorage.setItem('autocor_auth',JSON.stringify({user:'PRUEBA',token:'fixture-pagos-cursor'}));
  if(preload)sessionStorage.setItem('autocor_placa_preload','ABC1234');
 },Boolean(options.preload));
 await context.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.hostname==='script.google.com'&&request.method()==='POST'){
   const body=request.postDataJSON();calls.push(body.action);
   assert.ok(['validateSession',readAction].includes(body.action),'Sólo sesión y consulta ficticias');
   const session={user:'PRUEBA',expiresAt:Date.now()+3600000};
   return route.fulfill({json:body.action==='validateSession'?{ok:true,session}:{ok:true,data:{placaValue:'ABC1234',clienteValue:'CLIENTE FICTICIO',docs:[],sri:[],matricula:[]},session}});
  }
  if(url.hostname!=='autocor.test')return route.fulfill({body:'',contentType:'application/javascript'});
  if(url.pathname==='/version.json'){
   await manifestGate;
   return route.fulfill({json:{version:currentVersion}});
  }
  if(url.pathname==='/'+pageFile){
   if(request.isNavigationRequest())navigations.push(url.href);
   let html=options.cached&&!url.searchParams.has('_autocorVersion')?cachedHtml:currentHtml;
   if(options.legacy)html=html.replace(/function toUpperInPlace\(el\)\{[\s\S]*?\n\}/,legacyUppercase)
    .replace(/function bindUppercaseInputs\(scope=document\)\{[\s\S]*?\n\}/,legacyBinding);
   return route.fulfill({body:html,contentType:'text/html'});
  }
  if(url.pathname==='/js/apps-script-transport.js')return route.fulfill({body:'window.AutoCorTransport={request:async()=>null};',contentType:'application/javascript'});
  const file=path.resolve(root,url.pathname.slice(1));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
  return route.fulfill({path:file});
 });
 await page.goto('https://autocor.test/'+pageFile);
 if(!options.cached||options.holdManifest||options.preload)await page.waitForFunction(()=>window.AutoCorWork&&AutoCorSession.snapshot().authenticated);
 return {context,page,calls,errors,navigations,releaseManifest};
}

async function storedObservation(page,expected){
 const deadline=Date.now()+4000;
 while(Date.now()<deadline){
  const found=await page.evaluate(({value,moduleName,rowIndex})=>new Promise((resolve,reject)=>{
   const request=indexedDB.open('autocor-work',1);
   request.onerror=()=>reject(request.error);
   request.onsuccess=()=>{
    const db=request.result;
    const get=db.transaction('drafts','readonly').objectStore('drafts').getAll();
    get.onsuccess=()=>{resolve(get.result.some(record=>record.module===moduleName&&record.plate==='ABC1234'&&record.data.data.docs[rowIndex]?.c===value));db.close();};
    get.onerror=()=>reject(get.error);
   };
  }),{value:expected,moduleName,rowIndex});
  if(found)return;
  await page.waitForTimeout(50);
 }
 assert.fail('El borrador automático no recibió la observación esperada');
}

const observation=page=>page.locator('#tbodyDocs tr').nth(rowIndex).locator('td').nth(3).locator('input');
async function positionByMouse(page,input,prefix){
 await input.scrollIntoViewIfNeeded();
 const point=await input.evaluate((el,text)=>{
  const style=getComputedStyle(el),canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
  ctx.font=style.font;
  const rect=el.getBoundingClientRect();
  return {x:rect.x+el.clientLeft+parseFloat(style.paddingLeft)+ctx.measureText(text).width-el.scrollLeft,
   y:rect.y+rect.height/2};
 },prefix);
 await page.mouse.click(point.x,point.y);
 assert.equal(await input.evaluate(el=>el.selectionStart),prefix.length,'Clic real justo antes de la palabra');
}

async function trace(input){
 await input.evaluate(el=>{
  window.__cursorEvents=[];
  const descriptor=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
  Object.defineProperty(el,'value',{configurable:true,get(){return descriptor.get.call(this);},set(value){
   const before=this.selectionStart;
   descriptor.set.call(this,value);
   __cursorEvents.push({event:'value setter',before,after:this.selectionStart,stack:new Error().stack.split('\n').slice(1,5).join('\n')});
  }});
  el.addEventListener('input',()=>__cursorEvents.push({event:'input',caret:el.selectionStart}));
  el.addEventListener('selectionchange',()=>__cursorEvents.push({event:'selectionchange',caret:el.selectionStart}));
 });
}

async function typePaused(page,input,{prefix='PAGO ',base='PAGO REVISIÓN',legacy=false}={}){
 await input.click();await page.keyboard.press('Control+A');await page.keyboard.insertText(base);
 await trace(input);
 await positionByMouse(page,input,prefix);
 await page.keyboard.type('e');
 const first=await input.evaluate(el=>({value:el.value,caret:el.selectionStart}));
 assert.equal(first.value,prefix+'E'+base.slice(prefix.length));
 await storedObservation(page,first.value); // Espera el autoguardado real tras la primera letra.
 assert.equal(await input.evaluate(el=>el.selectionStart),first.caret,'El autoguardado no desplaza el cursor');
 await page.keyboard.type('n');await page.keyboard.type(' ');
 const result=await input.evaluate(el=>({value:el.value,caret:el.selectionStart,focused:document.activeElement===el}));
 if(legacy){
  assert.equal(first.caret,first.value.length);
  assert.notEqual(result.value,prefix+'EN '+base.slice(prefix.length));
  const writes=await page.evaluate(()=>__cursorEvents.filter(event=>event.event==='value setter'));
  assert.ok(writes.some(event=>event.stack.includes('toUpperInPlace')),'Se identifica la escritura que pierde la selección');
  console.log('OK control con código antiguo: toUpperInPlace mueve el cursor al final antes de la segunda letra.');
 }else{
  assert.equal(first.caret,prefix.length+1);
  assert.deepEqual(result,{value:prefix+'EN '+base.slice(prefix.length),caret:prefix.length+3,focused:true});
  await storedObservation(page,result.value);
  assert.equal(await input.evaluate(el=>el.selectionStart),prefix.length+3);
  console.log('OK ratón y teclado con pausa de borrador: '+result.value+'; cursor antes de la siguiente palabra.');
 }
}

async function cursorCases(browser){
 const old=await setup(browser,{legacy:true});
 try{
  await old.page.locator('#placaValue').fill('ABC1234');
  await old.page.locator('#tbodyDocs tr select').nth(rowIndex).selectOption('CORRECTO');
  await typePaused(old.page,observation(old.page),{legacy:true});
 }finally{await old.context.close();}
 const state=await setup(browser),{page}=state;
 try{
  await page.locator('#placaValue').fill('ABC1234');
  const row=page.locator('#tbodyDocs tr').nth(rowIndex);
  await row.locator('select').selectOption('CORRECTO');
  const automatic=moduleName==='pagos'?'FIRMADOS DIGITALMENTE ANEFI':'FIRMA TITULAR';
  const prefix=moduleName==='pagos'?'FIRMADOS ':'FIRMA ';
  assert.equal(await observation(page).inputValue(),automatic);
  await typePaused(page,observation(page),{prefix,base:automatic});
  await typePaused(page,observation(page));
  // Recuperar una observación preparada con teclado y guardada por el autosave.
  await observation(page).click();await page.keyboard.press('Control+A');await page.keyboard.insertText('PAGO REVISIÓN');
  await storedObservation(page,'PAGO REVISIÓN');
  await page.reload();await page.waitForFunction(()=>window.AutoCorWork&&AutoCorSession.snapshot().authenticated);
  await page.getByRole('button',{name:'Borradores',exact:true}).click();
  await page.getByRole('button',{name:'Recuperar',exact:true}).click();
  await page.getByRole('dialog',{name:'Borradores recuperables'}).waitFor({state:'hidden'});
  assert.equal(await observation(page).inputValue(),'PAGO REVISIÓN');
  await typePaused(page,observation(page));
  assert.deepEqual(state.errors,[]);
 }finally{await state.context.close();}
}

async function updateCases(browser){
 const idle=await setup(browser,{cached:true});
 try{
  await idle.page.waitForURL(url=>url.searchParams.get('_autocorVersion')===currentVersion);
  assert.equal(await idle.page.locator('meta[name="autocor-version"]').getAttribute('content'),currentVersion);
  assert.equal(idle.navigations.length,2,'Apertura antigua sin trabajo actualiza una sola vez');
 }finally{await idle.context.close();}
 const active=await setup(browser,{cached:true,holdManifest:true});
 try{
  await active.page.locator('#placaValue').fill('ABC1234');
  await observation(active.page).fill('TRABAJO EN CURSO');
  await storedObservation(active.page,'TRABAJO EN CURSO');
  const manifestResponse=active.page.waitForResponse(response=>response.url().includes('/version.json'));
  active.releaseManifest();
  await manifestResponse;
  await active.page.waitForTimeout(100);
  assert.equal(active.navigations.length,1);
  assert.equal(await observation(active.page).inputValue(),'TRABAJO EN CURSO');
 }finally{active.releaseManifest();await active.context.close();}
 const preload=await setup(browser,{cached:true,preload:true});
 try{
  await preload.page.waitForFunction(()=>document.getElementById('placaValue').value==='ABC1234');
  await preload.page.waitForTimeout(100);
  assert.equal(preload.navigations.length,1,'La actualización respeta la consulta precargada');
  assert.equal(preload.calls.filter(action=>action===readAction).length,1);
 }finally{await preload.context.close();}
 console.log('OK actualización de '+moduleName+' al abrir, trabajo editado conservado y precarga protegida.');
}

(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{await cursorCases(browser);await updateCases(browser);}
 finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
