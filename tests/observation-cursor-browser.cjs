// Edición real en Edge; textos ficticios y todas las peticiones interceptadas.
'use strict';
let chromium;
try { ({chromium}=require('playwright')); } catch (_) { ({chromium}=require('playwright-core')); }
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');

async function setup(browser,file){
  const context=await browser.newContext(),page=await context.newPage(),calls=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',dialog=>dialog.accept());
  await context.addInitScript(()=>localStorage.setItem('autocor_auth',JSON.stringify({user:'PRUEBA',token:'fixture-observaciones',expiresAt:Date.now()+3600000})));
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname==='script.google.com'&&route.request().method()==='POST'){
      const body=route.request().postDataJSON();calls.push(body.action);
      return route.fulfill({contentType:'application/json',body:JSON.stringify(body.action==='validateSession'?{ok:true,session:{user:'PRUEBA',displayName:'PRUEBA FICTICIA',isAdmin:false,expiresAt:Date.now()+3600000}}:{ok:false,message:'Operación no permitida por la prueba.'})});
    }
    if(url.hostname!=='autocor.test')return route.fulfill({contentType:'application/javascript',body:''});
    if(url.pathname==='/js/apps-script-transport.js')return route.fulfill({contentType:'application/javascript',body:'window.AutoCorTransport={request:async()=>null,connect:async()=>null};'});
    const filename=path.resolve(root,decodeURIComponent(url.pathname).slice(1));
    if(!filename.startsWith(root+path.sep)||!fs.existsSync(filename)||!fs.statSync(filename).isFile())return route.fulfill({status:404,body:''});
    return route.fulfill({contentType:filename.endsWith('.html')?'text/html':filename.endsWith('.js')?'application/javascript':filename.endsWith('.css')?'text/css':'image/png',body:fs.readFileSync(filename)});
  });
  await page.goto('https://autocor.test/'+file);
  await page.waitForFunction(()=>window.AutoCorWork&&AutoCorSession.snapshot().authenticated);
  await page.locator('#placaValue').fill('ABC1234');
  return {context,page,calls,errors};
}
async function select(input,value,start,end=start,direction='none'){
  await input.fill(value);
  await input.evaluate((el,range)=>{el.focus();el.setSelectionRange(...range);window.__editingObservation=el;},[start,end,direction]);
}
async function expectEdit(input,value,start,end=start,direction){
  const actual=await input.evaluate(el=>({value:el.value,start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection,focused:document.activeElement===el,sameNode:window.__editingObservation===el}));
  assert.equal(actual.value,value);
  assert.equal(actual.start,start,'Conservar posición del cursor/inicio de selección');
  assert.equal(actual.end,end,'Conservar fin de selección');
  if(direction)assert.equal(actual.direction,direction);
  assert.equal(actual.focused,true,'Conservar foco');assert.equal(actual.sameNode,true,'No reemplazar el input');
}
async function waitForDraft(page,module){
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
    const records=await page.evaluate(()=>new Promise((resolve,reject)=>{
      const request=indexedDB.open('autocor-work',1);
      request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{
        const db=request.result,get=db.transaction('drafts','readonly').objectStore('drafts').getAll();
        get.onsuccess=()=>{resolve(get.result);db.close();};get.onerror=()=>reject(get.error);
      };
    }));
    const draft=records.find(record=>record.module===module&&record.plate==='ABC1234');
    const data=draft?.data.data;
    if(data?.docs[0].c===''&&data.docs.at(-1).c==='BORRADOR FICTICIO Ñ'&&
      (module!=='ventas'||data.terceros?.[0].docs[0].c==='TERCERO FICTICIO Ñ')) return;
    await page.waitForTimeout(50);
  }
  assert.fail('El autoguardado local no reflejó las observaciones editadas en '+module);
}
async function compose(input,text){
  await input.evaluate((el,text)=>{
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''}));
    el.setRangeText(text,el.selectionStart,el.selectionEnd,'end');
    el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',data:text,isComposing:true}));
    el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:text}));
  },text);
}
async function exercise(page,input){
  await select(input,'INICIO MEDIO FINAL',0);await page.keyboard.type('a');await expectEdit(input,'AINICIO MEDIO FINAL',1);
  await select(input,'INICIO MEDIO FINAL',7);await page.keyboard.insertText('ñ');await expectEdit(input,'INICIO ÑMEDIO FINAL',8);
  await select(input,'INICIO MEDIO FINAL',18);await page.keyboard.type('z');await expectEdit(input,'INICIO MEDIO FINALZ',19);
  await select(input,'ABCD',0);await page.keyboard.press('Delete');await expectEdit(input,'BCD',0);
  await select(input,'ABCD',2);await page.keyboard.press('Backspace');await expectEdit(input,'ACD',1);
  await select(input,'ABCD',4);await page.keyboard.press('Backspace');await expectEdit(input,'ABC',3);
  await select(input,'PAGO PENDIENTE',5,14,'backward');await page.keyboard.type('listo');await expectEdit(input,'PAGO LISTO',10);
  await select(input,'PAGO RESTO',5,10);
  // Pegado de texto sin utilizar ni leer el portapapeles del usuario.
  await input.evaluate(el=>{
    const text='José Muñoz, revisión ágil',clipboardData=new DataTransfer();clipboardData.setData('text/plain',text);
    if(!el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData})))return;
    if(!el.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType:'insertFromPaste',data:text})))return;
    el.setRangeText(text,el.selectionStart,el.selectionEnd,'end');
    el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:text}));
  });
  await expectEdit(input,'PAGO JOSÉ MUÑOZ, REVISIÓN ÁGIL',30);
  await select(input,'FINAL',0);await page.keyboard.insertText('ß');await expectEdit(input,'SSFINAL',2);
  await input.evaluate(el=>{el.value='área final';el.setSelectionRange(0,4,'backward');el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertReplacementText'}));});
  await expectEdit(input,'ÁREA FINAL',0,4,'backward');
  await select(input,'FINAL',0);
  await input.evaluate(el=>{
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''}));
    el.setRangeText('ñ',0,0,'end');
    el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',data:'ñ',isComposing:true}));
  });
  await expectEdit(input,'ñFINAL',1);
  await input.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'ñ'})));
  await expectEdit(input,'ÑFINAL',1);
}

(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    for(const file of ['pagos.html','ventas.html']){
      const state=await setup(browser,file),{page}=state;
      try{
        const row=page.locator('#tbodyDocs tr').first(),obs=row.locator('td').nth(3).locator('input');
        await exercise(page,obs);
        await row.locator('select').selectOption('FIDEVAL');
        assert.equal(await obs.inputValue(),'REGULARIZA FIDEVAL ()');
        await select(obs,'REGULARIZA FIDEVAL ()',0,23);await page.keyboard.press('Backspace');await expectEdit(obs,'',0);
        await row.locator('td').first().locator('input').fill(file==='pagos.html'?'ENCARGO FIDUCIARIO':'RECIBO DE VENTA');
        await row.locator('select').selectOption('CORRECTO');
        assert.equal(await obs.inputValue(),file==='pagos.html'?'FIRMADOS DIGITALMENTE ANEFI':'FIRMA TITULAR');
        await obs.focus();await page.keyboard.press('Control+A');await page.keyboard.press('Backspace');await expectEdit(obs,'',0);
        await page.locator('button[onclick="agregarFilaDocumento()"]').click();
        const added=page.locator('#tbodyDocs tr').last().locator('td').nth(3).locator('input');await exercise(page,added);
        await select(added,'BORRADOR FICTICIO ','BORRADOR FICTICIO '.length);await compose(added,'ñ');
        if(file==='ventas.html'){
          await page.locator('button[onclick="agregarTercero()"]').click();
          const third=page.locator('#tercerosContainer [id^="tbodyT_"] tr').first().locator('td').nth(3).locator('input');
          await exercise(page,third);await third.fill('TERCERO FICTICIO Ñ');
          const thirdRow=page.locator('#tercerosContainer [id^="tbodyT_"] tr').first();await thirdRow.locator('select').selectOption('PENDIENTE');await third.fill('AUTORIZADO FICTICIO');
          assert.ok((await thirdRow.getAttribute('class')).includes('estado-sininfo'),'La regla visual AUTORIZADO se conserva');
          await third.fill('TERCERO FICTICIO Ñ');
        }
        await waitForDraft(page,file==='pagos.html'?'pagos':'ventas');
        await page.reload();await page.waitForFunction(()=>window.AutoCorWork&&AutoCorSession.snapshot().authenticated);
        await page.getByRole('button',{name:'Borradores',exact:true}).click();
        await page.getByRole('button',{name:'Recuperar',exact:true}).click();
        await page.getByRole('dialog',{name:'Borradores recuperables'}).waitFor({state:'hidden'});
        assert.equal(await page.locator('#tbodyDocs tr').first().locator('td').nth(3).locator('input').inputValue(),'','Restaurar un borrado manual sin volver a autocompletar');
        assert.equal(await page.locator('#tbodyDocs tr').last().locator('td').nth(3).locator('input').inputValue(),'BORRADOR FICTICIO Ñ');
        if(file==='ventas.html')assert.equal(await page.locator('#tercerosContainer [id^="tbodyT_"] tr').first().locator('td').nth(3).locator('input').inputValue(),'TERCERO FICTICIO Ñ');
        await exercise(page,page.locator('#tbodyDocs tr').last().locator('td').nth(3).locator('input'));
        assert.deepEqual(state.errors,[]);assert.ok(state.calls.every(action=>action==='validateSession'),'Editar y recuperar no ejecuta guardados remotos');
        console.log('OK '+file+': cursor al inicio/medio/final, borrado, selección, reemplazo, pegado con tildes, composición, foco, filas nuevas y borrador'+(file==='ventas.html'?', también terceros.':'.'));
      }finally{await state.context.close();}
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
