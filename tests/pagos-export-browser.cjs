// Navegador real; API, librerías y descargas aisladas. No transmite datos a servicios externos.
'use strict';
let chromium;
try { ({chromium} = require('playwright')); } catch (_) { ({chromium} = require('playwright-core')); }
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');

const captureLibrary = `
window.html2canvas = async function(target) {
  const state = window.__exportTest;
  state.captures.push({
    text: target.innerText,
    isClone: target.classList.contains('capture-clone'),
    ids: [target, ...target.querySelectorAll('[id]')].filter(el=>el.id).map(el=>el.id),
    controls: target.querySelectorAll('input,select,textarea').length,
    duplicateIds: [...document.querySelectorAll('[id]')].map(el=>el.id).filter((id,i,ids)=>ids.indexOf(id)!==i),
    originalConnected: window.__originalPaymentNodes.every(el=>el.isConnected),
    originalValues: window.__originalPaymentControls.map(el=>el.value)
  });
  const renderFrame=document.createElement('iframe');
  renderFrame.className='html2canvas-container';
  renderFrame.setAttribute('data-html2canvas-ignore','true');
  renderFrame.dataset.fixtureCapture='true';
  renderFrame.style.display='none';document.body.appendChild(renderFrame);
  if(state.captureFailure) throw new Error('Captura fallida ficticia');
  if(state.rotateSession) AutoCorSession.login({sessionToken:'fixture-pagos-renovada',user:{username:'PRUEBA',displayName:'USUARIO FICTICIO'},expiresAt:Date.now()+3600000});
  renderFrame.remove();
  const canvas = document.createElement('canvas');
  canvas.width = 4; canvas.height = 4;
  canvas.getContext('2d').fillRect(0,0,4,4);
  if(state.nullBlob) canvas.toBlob=callback=>callback(null);
  return canvas;
};`;
const zipLibrary = `
window.JSZip = class {
  constructor() { this.files=[]; }
  folder(name) { this.prefix=name+'/'; return this; }
  file(name,data) { this.files.push({name:this.prefix+name,data}); return this; }
  async generateAsync() {
    const entries=[];
    for(const file of this.files) entries.push({name:file.name,type:typeof file.data==='string'?'text/plain':file.data.type,text:typeof file.data==='string'?file.data:await file.data.text(),size:typeof file.data==='string'?file.data.length:file.data.size});
    window.__exportTest.archives.push(entries);
    return new Blob(['ZIP FICTICIO'],{type:'application/zip'});
  }
};`;

async function setup(browser, options = {}) {
  const context = await browser.newContext({viewport:{width:1360,height:900}});
  const page = await context.newPage();
  const calls = [], errors = [], dialogs = [], unexpectedApi = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => { dialogs.push(dialog.message()); dialog.accept(); });
  await context.addInitScript(() => {
    localStorage.setItem('autocor_auth', JSON.stringify({user:'PRUEBA',token:'fixture-pagos',isAdmin:false,expiresAt:Date.now()+3600000}));
    window.__exportTest = {captures:[],archives:[],downloads:[],captureFailure:false};
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function() {
      if(this.download) { window.__exportTest.downloads.push({name:this.download,href:this.href}); return; }
      return originalClick.call(this);
    };
  });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if(url.hostname === 'script.google.com' && request.method() === 'POST') {
      const body = request.postDataJSON();
      const action = body.action || url.searchParams.get('action');
      calls.push({action,body});
      const session = {user:'PRUEBA',displayName:'USUARIO FICTICIO',isAdmin:false,expiresAt:Date.now()+3600000};
      let response;
      if(action === 'validateSession') response = {ok:true,session};
      else if(action === 'savePago') response = {ok:true,data:{...body.data,asesorCreador:'PRUEBA',asesorEditor:'',historialUsuarios:['PRUEBA']},session};
      else { unexpectedApi.push(action); response = {ok:false,message:'Acción no permitida por esta prueba.'}; }
      return route.fulfill({contentType:'application/json',body:JSON.stringify(response)});
    }
    if(url.hostname === 'cdnjs.cloudflare.com') {
      const capture = url.pathname.includes('html2canvas');
      const library = capture ? captureLibrary : url.pathname.includes('jszip') ? zipLibrary : '';
      return route.fulfill({contentType:'application/javascript',body:(capture && options.missingCapture) || (!capture && options.missingZip) ? '' : library});
    }
    if(url.hostname !== 'autocor.test') return route.fulfill({contentType:'text/plain',body:''});
    if(url.pathname === '/js/apps-script-transport.js') return route.fulfill({contentType:'application/javascript',body:'window.AutoCorTransport={request:async()=>null,connect:async()=>null};'});
    const filename = path.resolve(root,decodeURIComponent(url.pathname).slice(1));
    if(!filename.startsWith(root+path.sep) || !fs.existsSync(filename) || !fs.statSync(filename).isFile()) return route.fulfill({status:404,body:''});
    return route.fulfill({contentType:filename.endsWith('.html')?'text/html':filename.endsWith('.js')?'application/javascript':filename.endsWith('.css')?'text/css':'image/png',body:fs.readFileSync(filename)});
  });
  await page.goto('https://autocor.test/pagos.html');
  await page.waitForFunction(() => window.AutoCorWork && AutoCorSession.snapshot().authenticated);
  await page.evaluate(withPrints => {
    document.getElementById('placaValue').value = 'ABC1234';
    document.getElementById('clienteValue').value = 'CLIENTE FICTICIO';
    document.getElementById('responsableValue').value = 'RESPONSABLE FICTICIO';
    document.querySelector('#tbodyDocs tr input').value = 'DOCUMENTO FICTICIO';
    document.querySelector('#tbodyDocs tr select').value = 'CORRECTO';
    document.querySelector('#tbodyDocs tr').dispatchEvent(new Event('change',{bubbles:true}));
    const canvas = document.createElement('canvas'); canvas.width=2;canvas.height=2;
    supportPrints = withPrints ? [{title:'PRINT FICTICIO',note:'NOTA FICTICIA',src:canvas.toDataURL('image/png'),mime:'image/png'}] : [];
    renderSupportPrints();
    window.__originalPaymentNodes = [...document.querySelectorAll('#captureArea,#captureArea [id]')];
    window.__originalPaymentControls = [...document.querySelectorAll('#captureArea input,#captureArea select')];
    window.__originalPaymentValues = window.__originalPaymentControls.map(el=>el.value);
    window.__originalPaymentPrints = structuredClone(supportPrints);
    window.__originalPaymentData = structuredClone(obtenerDatosPago());
  }, !!options.withPrints);
  return {context,page,calls,errors,dialogs,unexpectedApi};
}

async function saveAndExport(page) {
  await page.locator('button[onclick="guardarYExportarTodo()"]').click();
  await page.waitForFunction(() => !AutoCorWork.busy && !/^(GUARDANDO|CAPTURANDO|GENERANDO|CUADRO GUARDADO\. PREPARANDO)/.test(document.getElementById('statusBar').textContent));
}
const saves = state => state.calls.filter(call=>call.action === 'savePago');
async function verifyPreserved(state, expectedCaptures = 1) {
  const result = await state.page.evaluate(async () => {
    await AutoCorWork.persist();
    const drafts = await new Promise((resolve,reject) => {
      const request=indexedDB.open('autocor-work',1);
      request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{
        const db=request.result;
        const get=db.transaction('drafts','readonly').objectStore('drafts').getAll();
        get.onsuccess=()=>{resolve(get.result);db.close();};get.onerror=()=>reject(get.error);
      };
    });
    return {
      clones:document.querySelectorAll('.capture-clone').length,
      renderFrames:document.querySelectorAll('iframe[data-fixture-capture]').length,
      sameNodes:__originalPaymentNodes.every(el=>el.isConnected && document.getElementById(el.id)===el),
      sameValues:JSON.stringify(__originalPaymentControls.map(el=>el.value))===JSON.stringify(__originalPaymentValues),
      prints:structuredClone(supportPrints), originalPrints:__originalPaymentPrints,
      data:obtenerDatosPago(),drafts,exportState:__exportTest
    };
  });
  assert.equal(result.clones,0,'Todo clon de captura se retira también al fallar');
  assert.equal(result.renderFrames,0,'Retirar iframe huérfano de html2canvas al fallar');
  assert.equal(result.sameNodes,true,'Conservar los nodos originales y sus IDs');
  assert.equal(result.sameValues,true,'Conservar los valores del formulario original');
  assert.deepEqual(result.prints,result.originalPrints,'Conservar prints y notas');
  assert.equal(result.exportState.captures.length,expectedCaptures);
  for(const capture of result.exportState.captures) {
    assert.equal(capture.isClone,true);
    assert.deepEqual(capture.ids,[],'El clon no conserva IDs funcionales');
    assert.deepEqual(capture.duplicateIds,[],'No aparecen IDs duplicados durante la captura');
    assert.equal(capture.controls,0,'El clon contiene texto, no controles del formulario');
    assert.equal(capture.originalConnected,true);
    assert.ok(capture.text.includes('CLIENTE FICTICIO'));
    assert.ok(capture.text.includes('DOCUMENTO FICTICIO'));
  }
  const draft=result.drafts.find(item=>item.module==='pagos' && item.plate==='ABC1234');
  assert.ok(draft,'Borrador recuperable de la placa');
  assert.equal(draft.data.data.clienteValue,'CLIENTE FICTICIO');
  assert.deepEqual(draft.data.prints,result.originalPrints,'Los prints permanecen en el borrador local');
  assert.deepEqual(state.errors,[],'Sin errores JS no capturados');
  assert.deepEqual(state.unexpectedApi,[],'No se llaman otras operaciones de backend');
  for(const save of saves(state)) {
    assert.equal(save.body.data.clienteValue,'CLIENTE FICTICIO');
    assert.equal(save.body.data.placaValue,'ABC1234');
    assert.ok(!JSON.stringify(save.body.data).includes('data:image/'),'Los prints no se envían al registro de Pagos');
  }
  return result;
}

(async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true});
  try {
    for(const withPrints of [false,true]) {
      const state = await setup(browser,{withPrints,missingZip:!withPrints});
      try {
        await saveAndExport(state.page);
        assert.equal(saves(state).length,1);
        const result=await verifyPreserved(state);
        assert.deepEqual(result.exportState.downloads.map(item=>item.name),[withPrints?'ABC1234.zip':'ABC1234.png']);
        assert.match(await state.page.locator('#statusBar').innerText(),/COMPLETO|DESCARG/i);
        if(withPrints) {
          assert.deepEqual(result.exportState.archives[0].map(item=>item.name),['ABC1234/PAGOS ABC1234.png','ABC1234/PRINT_1.png','ABC1234/PRINT_1.txt']);
          assert.equal(result.exportState.archives[0][2].text,'NOTA FICTICIA');
          assert.ok(result.exportState.archives[0][0].size>0);
        } else assert.deepEqual(result.exportState.archives,[]);
        console.log('OK Pagos: guardado confirmado y '+(withPrints?'ZIP con prints/notas':'PNG')+', originales y borrador conservados.');
      } finally { await state.context.close(); }
    }
    for(const options of [{missingCapture:true},{missingZip:true,withPrints:true}]) {
      const state = await setup(browser,options);
      try {
        await saveAndExport(state.page);
        assert.equal(saves(state).length,0,'Validar librerías antes del guardado remoto');
        const result=await verifyPreserved(state,0);
        assert.equal(result.exportState.downloads.length,0);
        const status=await state.page.locator('#statusBar').innerText();
        assert.match(status,options.missingCapture?/html2canvas/i:/JSZip/i);
        assert.match(status,/no se (?:guard[oó]|inici[oó].*guardado)/i);
        console.log('OK Pagos: '+(options.missingCapture?'html2canvas':'JSZip')+' ausente detectado antes de guardar.');
      } finally { await state.context.close(); }
    }
    {
      const state = await setup(browser,{withPrints:true});
      try {
        await state.page.evaluate(()=>{__exportTest.captureFailure=true;});
        await saveAndExport(state.page);
        assert.equal(saves(state).length,1);
        const status=await state.page.locator('#statusBar').innerText();
        assert.match(status,/CUADRO GUARDADO/i);
        assert.match(status,/NO SE PUDO EXPORTAR/i);
        let result=await verifyPreserved(state);
        assert.equal(result.exportState.downloads.length,0);
        await state.page.evaluate(()=>{
          supportPrints[0].note='NOTA MODIFICADA FICTICIA';renderSupportPrints();
          __originalPaymentPrints=structuredClone(supportPrints);
          __exportTest.captureFailure=false;
        });
        await saveAndExport(state.page);
        assert.equal(saves(state).length,1,'Reintentar el mismo cuadro confirmado sólo exporta');
        result=await verifyPreserved(state,2);
        assert.deepEqual(result.exportState.downloads.map(item=>item.name),['ABC1234.zip']);
        assert.equal(result.exportState.archives.at(-1).find(file=>file.name.endsWith('.txt')).text,'NOTA MODIFICADA FICTICIA','Exportar los prints actuales sin volver a guardar el cuadro confirmado');
        console.log('OK Pagos: fallo de captura conserva confirmación, retira clon y reintenta exportación sin otro savePago.');
      } finally { await state.context.close(); }
    }
    {
      const state=await setup(browser);
      try {
        await state.page.evaluate(()=>{__exportTest.captureFailure=true;});
        await saveAndExport(state.page);
        assert.equal(saves(state).length,1);
        await state.page.locator('#clienteValue').fill('CLIENTE MODIFICADO FICTICIO');
        await state.page.evaluate(()=>{__exportTest.captureFailure=false;});
        await saveAndExport(state.page);
        assert.equal(saves(state).length,2,'Un cambio real del cuadro exige nuevo guardado aunque haya exportación pendiente');
        assert.equal(saves(state)[1].body.data.clienteValue,'CLIENTE MODIFICADO FICTICIO');
        assert.equal(await state.page.evaluate(()=>__exportTest.downloads.length),1);
        assert.deepEqual(state.errors,[]);
        console.log('OK Pagos: editar el cuadro invalida la reutilización de la confirmación pendiente.');
      } finally { await state.context.close(); }
    }
    {
      const state=await setup(browser);
      try {
        await state.page.evaluate(()=>{__exportTest.nullBlob=true;});
        await saveAndExport(state.page);
        assert.equal(saves(state).length,1);
        assert.match(await state.page.locator('#statusBar').innerText(),/CUADRO GUARDADO/i);
        assert.match(await state.page.locator('#statusBar').innerText(),/NO SE PUDO EXPORTAR/i);
        const result=await verifyPreserved(state);
        assert.equal(result.exportState.downloads.length,0,'Un PNG nulo no se anuncia como descargado');
        console.log('OK Pagos: toBlob nulo conserva guardado confirmado y no genera una descarga falsa.');
      } finally { await state.context.close(); }
    }
    {
      const state=await setup(browser);
      try {
        await state.page.evaluate(()=>{__exportTest.rotateSession=true;});
        await saveAndExport(state.page);
        assert.equal(saves(state).length,1);
        const result=await verifyPreserved(state);
        assert.equal(result.exportState.downloads.length,0,'No descargar si cambió la sesión durante la captura');
        assert.match(await state.page.locator('#statusBar').innerText(),/NO SE PUDO EXPORTAR/i);
        console.log('OK Pagos: cambio de generación de sesión durante captura impide descargar.');
      } finally { await state.context.close(); }
    }
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
