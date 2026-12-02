'use strict';
const $=id=>document.getElementById(id);
const DB_NAME='asistencia-qr-v1';
let db,scanner,reading=false,busy=false,feedbackTimer=0,syncRunning=false,syncRetry=null;
let lastVisibleQR='',lastVisibleAt=0;
let audioContext=null;
function unlockAudio(){
 try{const A=window.AudioContext||window.webkitAudioContext;if(!A)return;
  audioContext=audioContext||new A();if(audioContext.state==='suspended')void audioContext.resume().catch(()=>{});
 }catch(e){console.warn('Audio no disponible',e)}
}
function playConfirmation(ok){
 try{
  if(!audioContext||audioContext.state!=='running')return;
  const notes=ok?[[880,0,.10],[1175,.12,.13]]:[[280,0,.16],[210,.18,.18]];
  for(const [hz,delay,duration] of notes){
   const oscillator=audioContext.createOscillator(),gain=audioContext.createGain(),at=audioContext.currentTime+delay;
   oscillator.type='sine';oscillator.frequency.setValueAtTime(hz,at);
   gain.gain.setValueAtTime(.0001,at);gain.gain.exponentialRampToValueAtTime(.14,at+.012);
   gain.gain.exponentialRampToValueAtTime(.0001,at+duration);
   oscillator.connect(gain);gain.connect(audioContext.destination);oscillator.start(at);oscillator.stop(at+duration+.02);
  }
 }catch(e){console.warn('Sonido no reproducido',e)}
}

function message(msg,kind=''){const el=$('result');el.className=kind;el.textContent=msg;clearTimeout(feedbackTimer);feedbackTimer=setTimeout(()=>{el.className='';el.textContent='Listo para el siguiente código.'},6500)}
function status(msg){$('status').textContent=msg}
// Mantener el nombre de la base de datos conserva los registros de instalaciones anteriores.
const DB_VERSION=2;
const MIN_INTERVAL_MS=20*60*1000; // 20 minutos entre registros del mismo empleado
function openDB(){return new Promise((resolve,reject)=>{
 const q=indexedDB.open(DB_NAME,DB_VERSION);
 q.onupgradeneeded=()=>{
  const d=q.result;
  if(!d.objectStoreNames.contains('employees'))d.createObjectStore('employees',{keyPath:'token'});
  const records=d.objectStoreNames.contains('records')?q.transaction.objectStore('records'):d.createObjectStore('records',{keyPath:'id'});
  if(!records.indexNames.contains('byNumberTime'))records.createIndex('byNumberTime',['number','timestamp'],{unique:false});
  if(!records.indexNames.contains('byTime'))records.createIndex('byTime','timestamp',{unique:false});
  if(!records.indexNames.contains('bySync'))records.createIndex('bySync','sync',{unique:false});
  if(!d.objectStoreNames.contains('config'))d.createObjectStore('config',{keyPath:'key'});
 };
 q.onsuccess=()=>{q.result.onversionchange=()=>q.result.close();resolve(q.result)};
 q.onerror=()=>reject(q.error||Error('No se pudo abrir IndexedDB'));
 q.onblocked=()=>reject(Error('Cierra las otras pestañas de Asistencia QR para actualizar el almacenamiento'));
})}
function readAll(store){return new Promise((resolve,reject)=>{
 const t=db.transaction(store,'readonly'),r=t.objectStore(store).getAll();
 r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
})}
function get(store,key){return new Promise((resolve,reject)=>{
 const r=db.transaction(store,'readonly').objectStore(store).get(key);
 r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
})}
function save(store,value){return new Promise((resolve,reject)=>{
 const t=db.transaction(store,'readwrite');t.objectStore(store).put(value);
 t.oncomplete=()=>resolve();t.onerror=()=>reject(t.error||Error('No se guardó el registro'));
 t.onabort=()=>reject(t.error||Error('Se canceló el guardado'));
})}
function recordsForToday(){
 const start=new Date();start.setHours(0,0,0,0);
 const end=new Date(start);end.setDate(end.getDate()+1);
 return new Promise((resolve,reject)=>{
  const t=db.transaction('records','readonly'),index=t.objectStore('records').index('byTime');
  const r=index.getAll(IDBKeyRange.bound(start.getTime(),end.getTime(),false,true));
  r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
 });
}
function lastRecordAndSave(employee,raw,device){
 // La lectura del último movimiento y el guardado comparten transacción, evitando carreras.
 return new Promise((resolve,reject)=>{
  const tx=db.transaction('records','readwrite'),store=tx.objectStore('records');
  const range=IDBKeyRange.bound([employee.number,0],[employee.number,Number.MAX_SAFE_INTEGER]);
  const request=store.index('byNumberTime').openCursor(range,'prev');
  let row=null,duplicate=false,remainingMs=0;
  request.onsuccess=()=>{
   const prior=request.result?.value||null,now=Date.now();
   if(prior&&now-Number(prior.timestamp)<MIN_INTERVAL_MS){duplicate=true;remainingMs=MIN_INTERVAL_MS-(now-Number(prior.timestamp));return}
   const movement=!prior||prior.movement==='SALIDA'?'ENTRADA':'SALIDA';
   const dt=new Date(now);
   row={
    id:crypto.randomUUID(),qrPayload:raw,timestamp:now,iso:dt.toISOString(),
    localTime:dt.toLocaleString('es-MX'),number:employee.number,name:employee.name,
    administrativeArea:employee.area,role:employee.role,movement,
    deviceId:device.id||'ANDROID',physicalArea:device.area,
    chiefName:device.chiefName,chiefNumber:device.chiefNumber,sync:'PENDING'
   };
   store.add(row);
  };
  tx.oncomplete=()=>resolve(duplicate?{duplicate:true,remainingMs}:{row});
  tx.onabort=()=>reject(tx.error||Error('No se pudo confirmar el registro'));
  tx.onerror=()=>reject(tx.error||Error('Error al escribir la asistencia'));
 });
}
function parsePayload(value){
 if(typeof value!=='string'||!value.trim())throw Error('QR vacío');
 let d;
 try{d=JSON.parse(value.trim())}catch{throw Error('Código QR malformado: se requiere JSON válido')}
 if(!d||typeof d!=='object'||Array.isArray(d))throw Error('El QR debe contener datos del empleado');
 const read=(keys,required)=>{
  for(const key of keys){
   if(d[key]===undefined||d[key]===null)continue;
   if(typeof d[key]!=='string'&&typeof d[key]!=='number')throw Error('Campo inválido: '+key);
   if(typeof d[key]==='number'&&!Number.isSafeInteger(d[key]))throw Error('Número de empleado inválido');
   const text=String(d[key]).trim();if(text)return text;
  }
  if(required)throw Error('Falta el '+required+' del empleado');
  return '';
 };
 const number=read(['numeroEmpleado','numero_empleado','numero','number'],'número de empleado');
 const name=read(['nombreCompleto','nombre_completo','nombre','name'],'nombre completo');
 const area=read(['area'],'')||'SIN AREA';
 const role=read(['puesto','role'],'')||'SIN PUESTO';
 if([number,name,area,role].some(x=>x.length>150))throw Error('Un campo del QR supera 150 caracteres');
 if(/[\u0000-\u001f\u007f]/.test(number+name))throw Error('El QR contiene caracteres de control');
 return {number,name,area,role};
}
async function record(raw){
 if(busy)return;
 busy=true;
 try{
  const employee=parsePayload(raw);
  const device=(await get('config','device'))?.value;
  if(!device?.chiefName||!device?.chiefNumber||!device?.area)throw Error('Configura primero el responsable y el área');
  const {row,duplicate,remainingMs}=await lastRecordAndSave(employee,raw,device);
  if(duplicate){
   const minutes=Math.ceil(remainingMs/60000);
   message('⚠ YA REGISTRADO\n'+employee.name+'\nEspera '+minutes+' minuto'+(minutes===1?'':'s')+' para registrar otro movimiento.','bad');
   status('Registro rechazado: intervalo mínimo de 20 minutos');playConfirmation(false);return;
  }
  message('✅ REGISTRO CORRECTO\n'+row.name+'\n'+row.number+' · '+row.movement+'\n'+row.localTime,'ok');
  status('Asistencia confirmada en este dispositivo');playConfirmation(true);
  // Las acciones siguientes son visuales; un fallo al actualizar la lista no revierte el guardado.
  void renderToday().catch(e=>console.warn('Lista:',e));
  void syncPending().catch(e=>console.warn('Sincronización:',e));
 }catch(err){message('❌ NO REGISTRADO\n'+(err?.message||err),'bad');status('No se guardó la asistencia');playConfirmation(false)}
 finally{busy=false}
}
function localDay(timestamp){const d=new Date(timestamp);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function safe(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
async function renderToday(){
 const records=(await recordsForToday()).sort((a,b)=>b.timestamp-a.timestamp);
 $('todayList').innerHTML=records.length?records.map(r=>'<div class="entry"><b>'+safe(r.name)+'</b> · '+safe(r.number)+'<br><span>'+safe(r.movement)+' · '+new Date(r.timestamp).toLocaleTimeString('es-MX')+' · ✓ Guardado localmente'+'</span></div>').join(''):'Sin registros todavía';
}
function xml(s){return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'')}
function zipXlsx(rows){
 const files={};
 const sheetRows=rows.map((row,i)=>'<row r="'+(i+1)+'">'+row.map((value,j)=>{let n=j+1,letters='';while(n){n--;letters=String.fromCharCode(65+n%26)+letters;n=Math.floor(n/26)}return '<c r="'+letters+(i+1)+'" t="inlineStr"><is><t>'+xml(value)+'</t></is></c>'}).join('')+'</row>').join('');
 files['[Content_Types].xml']='<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>';
 files['_rels/.rels']='<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
 files['xl/workbook.xml']='<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Asistencias" sheetId="1" r:id="rId1"/></sheets></workbook>';
 files['xl/_rels/workbook.xml.rels']='<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>';
 files['xl/worksheets/sheet1.xml']='<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetData>'+sheetRows+'</sheetData></worksheet>';
 // ZIP sin compresión: XLSX Office Open XML sin dependencias externas, disponible offline.
 const encoder=new TextEncoder(),chunks=[],directory=[];let offset=0;
 const u16=x=>[x&255,(x>>>8)&255],u32=x=>[x&255,(x>>>8)&255,(x>>>16)&255,(x>>>24)&255];
 const add=a=>{chunks.push(new Uint8Array(a));offset+=a.length};
 const crcTable=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0});
 function crc(bytes){let c=0xffffffff;for(let b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0}
 for(const [path,content] of Object.entries(files)){
  const name=encoder.encode(path),data=encoder.encode(content),checksum=crc(data),start=offset;
  add([...u32(0x04034b50),...u16(20),...u16(0),...u16(0),...u16(0),...u16(0),...u32(checksum),...u32(data.length),...u32(data.length),...u16(name.length),...u16(0),...name]);add(data);
  directory.push([...u32(0x02014b50),...u16(20),...u16(20),...u16(0),...u16(0),...u16(0),...u16(0),...u32(checksum),...u32(data.length),...u32(data.length),...u16(name.length),...u16(0),...u16(0),...u16(0),...u16(0),...u32(0),...u32(start),...name]);
 }
 const dirStart=offset;directory.forEach(add);const dirSize=offset-dirStart;
 add([...u32(0x06054b50),...u16(0),...u16(0),...u16(directory.length),...u16(directory.length),...u32(dirSize),...u32(dirStart),...u16(0)]);
 return new Blob(chunks,{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
async function createExcel(){
 const records=(await readAll('records')).sort((a,b)=>a.timestamp-b.timestamp),config=(await get('config','device'))?.value;
 const headers=['Número de empleado','Nombre completo','Área del empleado (QR)','Puesto (QR)','Fecha','Hora','Movimiento','Área de registro (equipo)','Jefe directo','Número de empleado del jefe'];
 const rows=[headers,...records.map(r=>{const date=new Date(r.timestamp),d=String(date.getDate()).padStart(2,'0'),m=String(date.getMonth()+1).padStart(2,'0');return [r.number,r.name||'',r.administrativeArea||'',r.role||'',d+'/'+m+'/'+date.getFullYear(),date.toLocaleTimeString('es-MX',{hour12:false}),r.movement||'',r.physicalArea||config?.area||'',r.chiefName||config?.chiefName||'',r.chiefNumber||config?.chiefNumber||'']})];
 const area=(config?.area||'Area').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9_-]+/g,'_').slice(0,50);
 const now=new Date(),stamp=localDay(now)+'_'+String(now.getHours()).padStart(2,'0')+'-'+String(now.getMinutes()).padStart(2,'0')+'-'+String(now.getSeconds()).padStart(2,'0');
 return {blob:zipXlsx(rows),name:'Asistencias_'+area+'_'+stamp+'.xlsx',count:records.length};
}
function downloadFile(blob,name){
 const url=URL.createObjectURL(blob),link=document.createElement('a');
 link.href=url;link.download=name;document.body.appendChild(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function saveReportToFolder(dir){
 const latest=await createExcel();
 const folder=await dir.getDirectoryHandle('Reportes de Accesos de Areas',{create:true});
 const file=await folder.getFileHandle(latest.name,{create:true});
 const writable=await file.createWritable();
 await writable.write(latest.blob);await writable.close();
 status('Archivo guardado en Reportes de Accesos de Areas: '+latest.name);
}
function exportExcel(){
 // Abrir el selector inmediatamente mientras existe activación del usuario.
 if(typeof window.showDirectoryPicker==='function'){
  window.showDirectoryPicker({mode:'readwrite'}).then(dir=>saveReportToFolder(dir)).catch(err=>{
   if(err?.name==='AbortError')status('Guardado cancelado; registros conservados.');
   else status('No se pudo guardar en la carpeta: '+(err?.message||err));
  });
 }else{
  status('Generando reporte Excel…');
  createExcel().then(({blob,name})=>{
   downloadFile(blob,name);status('Descarga solicitada: '+name+'. Conserva el archivo como respaldo.');
  }).catch(err=>status('Error al generar el Excel: '+(err?.message||err)));
 }
}
// Sincronización opcional: solo se habilita con un servicio HTTPS autenticado.
// El servicio debe verificar la sesión y responder JSON con acknowledgedIds tras persistirlos.
function pendingBatch(limit=20){
 return new Promise((resolve,reject)=>{
  const tx=db.transaction('records','readonly'),index=tx.objectStore('records').index('bySync');
  const items=[],states=['PENDING','LOCAL'],requests=states.map(state=>index.getAll(state,limit));
  let left=requests.length;
  for(const request of requests){
   request.onerror=()=>reject(request.error);
   request.onsuccess=()=>{
    items.push(...request.result);
    if(!--left)resolve(items.sort((a,b)=>a.timestamp-b.timestamp).slice(0,limit));
   };
  }
 });
}
function acknowledgeRecords(ids){
 return new Promise((resolve,reject)=>{
  const tx=db.transaction('records','readwrite'),store=tx.objectStore('records');
  for(const id of ids){
   const request=store.get(id);
   request.onsuccess=()=>{
    const row=request.result;
    if(row&&(row.sync==='PENDING'||row.sync==='LOCAL')){
     row.sync='SYNCED';row.syncedAt=Date.now();store.put(row);
    }
   };
  }
  tx.oncomplete=resolve;
  tx.onerror=()=>reject(tx.error||Error('Error confirmando registros sincronizados'));
  tx.onabort=()=>reject(tx.error||Error('Transacción de confirmación cancelada'));
 });
}
async function syncPending(){
 if(syncRunning||!navigator.onLine)return;
 const settings=(await get('config','sync'))?.value;
 if(!settings?.enabled||!settings.url)return;
 const endpoint=new URL(settings.url,location.href);
 if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password)throw Error('Solo se permite HTTPS autenticado');
 syncRunning=true;
 try{
  for(let n=0;n<20;n++){
   const pending=await pendingBatch(20);
   if(!pending.length)break;
   const response=await fetch(endpoint.href,{
    method:'POST',mode:'cors',credentials:'include',
    headers:{'Content-Type':'application/json','Accept':'application/json'},
    body:JSON.stringify({records:pending})
   });
   if(!response.ok)throw Error('Servidor de sincronización: HTTP '+response.status);
   const payload=await response.json();
   if(payload?.ok!==true||!Array.isArray(payload.acknowledgedIds))throw Error('Falta confirmación válida del servidor');
   const valid=new Set(pending.map(x=>x.id));
   const ids=[...new Set(payload.acknowledgedIds.filter(id=>valid.has(id)))];
   if(!ids.length)throw Error('El servidor no confirmó ningún registro');
   await acknowledgeRecords(ids);
   if(ids.length<pending.length)break;
  }
  if(syncRetry){clearTimeout(syncRetry);syncRetry=null}
 }catch(err){
  if(!syncRetry)syncRetry=setTimeout(()=>{syncRetry=null;void syncPending().catch(e=>console.warn(e))},60000);
  throw err;
 }finally{syncRunning=false}
}
function eraseAllRecords(){
 return new Promise((resolve,reject)=>{
  const tx=db.transaction('records','readwrite');
  tx.objectStore('records').clear();
  tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Transacción cancelada'));
 });
}
async function clearCurrentRecords(){
 const records=await readAll('records');
 if(!records.length){status('No hay registros para borrar.');return}
 const ok=window.confirm('¿Borrar los '+records.length+' registros de asistencia guardados en este dispositivo? Esta acción es irreversible. Primero exporta el Excel si deseas un respaldo. La configuración del jefe y el área se conservará.');
 if(!ok)return;
 try{
  // No borrar movimientos pendientes de entrega al servidor.
  const pending=records.filter(r=>r.sync==='PENDING'||r.sync==='LOCAL');
  if(pending.length){status('No se pueden borrar '+pending.length+' registros locales sin confirmar. Consérvalos hasta sincronizar; el Excel puede servir como respaldo adicional.');return}
  await eraseAllRecords();
  lastVisibleQR='';lastVisibleAt=0;
  await renderToday();
  status('Registros eliminados correctamente. Puedes escanear nuevas asistencias.');
  message('✅ Registros borrados. Configuración conservada.','ok');
 }catch(err){status('No se pudieron borrar los registros: '+(err?.message||err))}
}
async function showConfiguration(){
 await stopCamera();
 $('scanPanel').hidden=true;$('configPanel').hidden=false;
 const c=(await get('config','device'))?.value||{};
 $('chiefName').value=c.chiefName||'';$('chiefNumber').value=c.chiefNumber||'';$('chiefArea').value=c.area||'';
 const sync=(await get('config','sync'))?.value||{};
 $('syncURL').value=sync.url||'';$('syncEnabled').checked=!!sync.enabled;
}
async function saveConfiguration(e){
 e.preventDefault();
 const chiefName=$('chiefName').value.trim(),chiefNumber=$('chiefNumber').value.trim(),area=$('chiefArea').value.trim();
 if(!chiefName||!chiefNumber||!area){$('configError').textContent='Los tres campos son obligatorios';return}
 const old=(await get('config','device'))?.value||{};
 const syncURL=$('syncURL').value.trim(),syncEnabled=$('syncEnabled').checked;
 if(syncEnabled){
  try{const url=new URL(syncURL);if(url.protocol!=='https:'||url.username||url.password)throw Error('HTTPS requerido')}
  catch{ $('configError').textContent='La sincronización requiere una URL HTTPS válida de un servidor autenticado';return }
 }
 await save('config',{key:'device',value:{...old,id:old.id||crypto.randomUUID(),chiefName,chiefNumber,area}});
 await save('config',{key:'sync',value:{url:syncURL,enabled:syncEnabled}});
 $('configError').textContent='';$('configPanel').hidden=true;$('scanPanel').hidden=false;
 $('responsibleInfo').textContent='Área: '+area+' · Responsable: '+chiefName+' ('+chiefNumber+')';
 await renderToday();await start();void syncPending().catch(err=>console.warn('Sincronización:',err));
}
async function stopCamera(){if(scanner&&reading){try{await scanner.stop()}catch(e){console.warn(e)}reading=false}}
async function start(){
 if(reading)return;status('Iniciando lector de QR y barras…');
 if(!window.Html5Qrcode){status('Error: no cargó el lector de cámara. Se requiere internet para la primera instalación.');message('❌ LECTOR NO DISPONIBLE','bad');$('retry').hidden=false;return}
 try{
  scanner=scanner||new Html5Qrcode('reader',{verbose:false,formatsToSupport:[Html5QrcodeSupportedFormats.QR_CODE,Html5QrcodeSupportedFormats.CODE_128,Html5QrcodeSupportedFormats.CODE_39,Html5QrcodeSupportedFormats.EAN_13,Html5QrcodeSupportedFormats.EAN_8,Html5QrcodeSupportedFormats.UPC_A,Html5QrcodeSupportedFormats.PDF_417],useBarCodeDetectorIfSupported:false});
  await scanner.start({facingMode:'environment'},{fps:12,aspectRatio:1.3333,disableFlip:false},value=>{const now=Date.now();if(value===lastVisibleQR&&now-lastVisibleAt<1700){lastVisibleAt=now;return}lastVisibleQR=value;lastVisibleAt=now;if(!busy){status('Código detectado · validando datos…');void record(value)}},()=>{});
  reading=true;status('Cámara activa · acerca el código QR');$('retry').hidden=true;
 }catch(e){status('No se pudo activar la cámara: '+(e?.message||e));message('❌ ERROR DE CÁMARA\n'+(e?.message||e),'bad');$('retry').hidden=false}
}
(async()=>{
 try{
  db=await openDB();
  if(navigator.storage?.persist)navigator.storage.persist().catch(()=>{});
  document.addEventListener('pointerdown',unlockAudio,{passive:true});
  document.addEventListener('keydown',unlockAudio);
  $('retry').onclick=()=>start();
  if('serviceWorker'in navigator){navigator.serviceWorker.register('./sw.js').then(r=>r.update()).catch(()=>{});}
  $('configForm').addEventListener('submit',e=>{void saveConfiguration(e)});
  $('editConfig').onclick=()=>{void showConfiguration()};
  $('clearRecords').onclick=()=>{void clearCurrentRecords()};
  $('downloadXlsx').onclick=()=>{exportExcel()};

  await renderToday();
  const c=(await get('config','device'))?.value;
  if(!c?.chiefName||!c?.chiefNumber||!c?.area)await showConfiguration();
  else{$('responsibleInfo').textContent='Área: '+c.area+' · Responsable: '+c.chiefName+' ('+c.chiefNumber+')';await start()}
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){void renderToday();void syncPending().catch(e=>console.warn(e))}});
  window.addEventListener('online',()=>{void syncPending().catch(e=>console.warn(e))});
  void syncPending().catch(e=>console.warn(e));
 }catch(e){status('No se pudo abrir el almacenamiento local');message('❌ '+e.message,'bad')}
})();
