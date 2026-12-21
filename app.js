'use strict';
const $=id=>document.getElementById(id);
const DB_NAME='asistencia-qr-v1';
const MEALS=['DESAYUNO','COMIDA','CENA'];
function mealLabel(value){return MEALS.includes(value)?value:'SIN CLASIFICAR';}
function selectedMeal(){const v=$('mealType').value;return MEALS.includes(v)?v:'';}
function initMealSelector(){
 const el=$('mealType');
 // Seleccionar explícitamente el servicio en cada apertura, sin asumir un horario.
 try{const saved=localStorage.getItem('comedorMealType');el.value=MEALS.includes(saved)?saved:'';}catch(e){el.value='';}
 el.addEventListener('change',()=>{
  try{localStorage.setItem('comedorMealType',selectedMeal());}catch(e){}
  status(selectedMeal()?'Servicio seleccionado: '+selectedMeal():'Selecciona el tipo de servicio');
  updateScanTimer();
 });
 updateScanTimer();
}
let db,scanner,reading=false,busy=false,previousPayload='',previousAt=0,feedbackTimer=0;
let preparedExcel=null,reportRevision=0,reportTask=null,reportExpiry=null;
function invalidateReport(){reportRevision++;preparedExcel=null;clearTimeout(reportExpiry);$('shareWhatsApp').textContent='Enviar por WhatsApp';}
let audioContext=null;
function unlockAudio(){
 try{const A=window.AudioContext||window.webkitAudioContext;if(!A)return;
  audioContext=audioContext||new A();if(audioContext.state==='suspended')void audioContext.resume().catch(()=>{});
 }catch(e){console.warn('Audio no disponible',e)}
}
function playConfirmation(ok){
 try{
  if(!audioContext||audioContext.state!=='running')return;
  // Frecuencias audibles en altavoces pequeños; señales sin solapamiento.
  const notes=ok?[[1400,0,.23],[2100,.27,.38]]:[[700,0,.28],[480,.33,.28],[700,.66,.38]];
  const base=audioContext.currentTime+.015;
  for(const [hz,delay,duration] of notes){
   const oscillator=audioContext.createOscillator(),gain=audioContext.createGain(),at=base+delay;
   oscillator.type='square';oscillator.frequency.setValueAtTime(hz,at);
   gain.gain.setValueAtTime(.0001,at);
   gain.gain.linearRampToValueAtTime(.95,at+.015);
   gain.gain.setValueAtTime(.95,at+duration-.035);
   gain.gain.linearRampToValueAtTime(0,at+duration);
   oscillator.connect(gain);gain.connect(audioContext.destination);
   oscillator.start(at);oscillator.stop(at+duration+.02);
   oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
  }
 }catch(e){console.warn('Sonido no reproducido',e)}
}

let successTimer;
function hideScanSuccess(){
 clearTimeout(successTimer);
 $('scanSuccess')?.classList.remove('show');
}
function showScanSuccess(){
 hideScanSuccess();
 const el=$('scanSuccess');if(!el)return;
 el.classList.add('show');
 successTimer=setTimeout(()=>el.classList.remove('show'),1200);
}
function message(msg,kind=''){if(kind==='bad')hideScanSuccess();const el=$('result');el.className=kind;el.textContent=msg;clearTimeout(feedbackTimer);feedbackTimer=setTimeout(()=>{el.className='';el.textContent='Listo para el siguiente código.'},6500)}
function status(msg){$('status').textContent=msg}
function openDB(){return new Promise((resolve,reject)=>{const q=indexedDB.open(DB_NAME,1);q.onupgradeneeded=()=>{const d=q.result;if(!d.objectStoreNames.contains('employees'))d.createObjectStore('employees',{keyPath:'token'});if(!d.objectStoreNames.contains('records'))d.createObjectStore('records',{keyPath:'id'});if(!d.objectStoreNames.contains('config'))d.createObjectStore('config',{keyPath:'key'})};q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)})}
function readAll(store){return new Promise((resolve,reject)=>{const t=db.transaction(store,'readonly'),r=t.objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
function get(store,key){return new Promise((resolve,reject)=>{const r=db.transaction(store,'readonly').objectStore(store).get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
function save(store,value){return new Promise((resolve,reject)=>{const t=db.transaction(store,'readwrite');t.objectStore(store).put(value);t.oncomplete=resolve;t.onerror=()=>reject(t.error)})}
async function latestEmployeeRecord(number){
 const records=await readAll('records');let latest;
 for(const r of records){if(String(r.number)===number&&(!latest||r.timestamp>latest.timestamp))latest=r;}
 return latest;
}
function parsePayload(value){
 if(typeof value!=='string'||!value.trim())throw Error('Código QR vacío');
 let data;
 try{data=JSON.parse(value.trim())}
 catch{throw Error('El código QR no contiene un JSON válido')}
 if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Formato QR incorrecto: se requieren los datos del empleado');
 function field(keys,requiredName){
  for(const key of keys){
   const v=data[key];
   if(v===undefined||v===null)continue;
   if(typeof v!=='string'&&typeof v!=='number')throw Error('Dato inválido: '+key);
   if(typeof v==='number'&&!Number.isSafeInteger(v))throw Error('Número de empleado inválido');
   const result=String(v).trim();
   if(result)return result;
  }
  if(requiredName)throw Error('Falta '+requiredName+' en el QR');
  return '';
 }
 const number=field(['numeroEmpleado','numero_empleado','numero','number'],'el número de empleado');
 const name=field(['nombreCompleto','nombre_completo','nombre','name'],'el nombre completo');
 const area=field(['area'],'')||'SIN AREA';
 const role=field(['puesto','role'],'')||'SIN PUESTO';
 // CURP y NSS son opcionales; nunca deben impedir el registro de un empleado identificado.
 const optional=keys=>{
  for(const key of keys){
   const value=data[key];
   if(typeof value==='string'||(typeof value==='number'&&Number.isSafeInteger(value))){
    const text=String(value).trim();if(text)return text;
   }
  }
  return '';
 };
 const curp=optional(['curp','CURP']);
 const nss=optional(['nss','NSS','numeroSeguroSocial','numeroSeguridadSocial']);
 if([number,name,area,role,curp,nss].some(s=>s.length>150))throw Error('Los datos del QR son demasiado largos');
 if(/[\u0000-\u001f\u007f]/.test(number+name))throw Error('Datos inválidos en el QR');
 return {number,name,area,role,curp,nss};
}
// Separar la pausa entre personas del bloqueo de una hora por empleado.
const QR_PAUSE_MS=5000, QR_RELEASE_MS=2000;
let visiblePayload=null,lastDetectedAt=0,nextScanAt=0,countdownTimer=null;
function resetQrPresence(){
 visiblePayload=null;lastDetectedAt=0;nextScanAt=0;
 clearInterval(countdownTimer);countdownTimer=null;
 updateScanTimer();
}
function updateScanTimer(){
 const el=$('scanTimer');if(!el)return;
 const remaining=Math.max(0,nextScanAt-performance.now());
 const seconds=Math.ceil(remaining/1000);
 el.textContent=busy?'Validando registro…':seconds?'Siguiente registro en '+seconds+' s · retira el QR':!selectedMeal()?'Selecciona Desayuno, Comida o Cena':'Listo para el siguiente registro';
 el.classList.toggle('waiting',busy||remaining>0||!selectedMeal());
 if(!busy&&remaining<=0){clearInterval(countdownTimer);countdownTimer=null;}
}
function beginScanPause(){
 nextScanAt=performance.now()+QR_PAUSE_MS;
 clearInterval(countdownTimer);
 countdownTimer=setInterval(updateScanTimer,250);
 updateScanTimer();
}
function onQrDetected(value){
 if(busy)return;
 if(!selectedMeal()){status('QR detectado. Selecciona Desayuno, Comida o Cena.');return;}
 if(performance.now()<nextScanAt)return;
 if(value===visiblePayload&&performance.now()-lastDetectedAt<QR_RELEASE_MS){lastDetectedAt=performance.now();return;}
 visiblePayload=value;lastDetectedAt=performance.now();
 status('Código detectado · validando datos…');
 void record(value);
}
function onQrNotDetected(){
 if(!busy&&performance.now()-lastDetectedAt>=QR_RELEASE_MS)visiblePayload=null;
}
async function record(raw){
 if(busy||performance.now()<nextScanAt)return;
 const detectedAt=performance.now();
 if(raw===visiblePayload&&detectedAt-lastDetectedAt<QR_RELEASE_MS){lastDetectedAt=detectedAt;return;}
 if(selectedMeal()){visiblePayload=raw;lastDetectedAt=detectedAt;}
 const meal=selectedMeal();if(!meal){status('QR detectado. Selecciona el tipo de servicio.');return;}
 const now=Date.now();
 busy=true;$('mealType').disabled=true;previousPayload=raw;previousAt=now;
 try{
  const employee=parsePayload(raw);
  const prior=await latestEmployeeRecord(employee.number);
  if(prior&&now-prior.timestamp<60*60*1000){
   const nextAt=Number(prior.timestamp)+60*60*1000;
   const minutes=Math.max(1,Math.ceil((nextAt-now)/60000));
   const nextTime=new Date(nextAt).toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
   message('⚠ YA REGISTRADO\n'+employee.name+'\nDisponible nuevamente a las '+nextTime+'\nEspera '+minutes+' min.','bad');
   status('Registro bloqueado: mínimo 1 hora entre registros del mismo empleado');playConfirmation(false);return;
  }
  const device=(await get('config','device'))?.value;
  if(!device?.chiefName||!device?.chiefNumber||!device?.area)throw Error('Falta configurar el responsable y el área');
  const movement=!prior||prior.movement==='SALIDA'?'ENTRADA':'SALIDA';
  const dt=new Date(now);
  const row={id:crypto.randomUUID(),timestamp:now,iso:dt.toISOString(),localTime:dt.toLocaleString('es-MX'),number:employee.number,name:employee.name,administrativeArea:employee.area,role:employee.role,curp:employee.curp,nss:employee.nss,qrPayload:raw,mealType:meal,deviceId:device.id||'ANDROID',physicalArea:device.area,chiefName:device.chiefName,chiefNumber:device.chiefNumber,movement,sync:'LOCAL'};
  await save('records',row);invalidateReport();appendToday(row);
  message('✅ REGISTRO CORRECTO\n'+employee.name+'\n'+employee.number+' · '+meal+' · '+movement+'\n'+row.localTime,'ok');
  status('Guardado en este teléfono');playConfirmation(true);showScanSuccess();
 }catch(err){message('❌ NO REGISTRADO\n'+err.message,'bad');status('QR detectado pero no registrado: '+err.message);playConfirmation(false)}
 finally{busy=false;$('mealType').disabled=false;beginScanPause()}
}

function localDay(timestamp){const d=new Date(timestamp);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function safe(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
let todayRenderedDay='';
function entryHTML(r){return '<div class="entry"><b>'+safe(r.name)+'</b> · '+safe(r.number)+'<br><span>'+safe(mealLabel(r.mealType))+' · '+safe(r.movement)+' · '+new Date(r.timestamp).toLocaleTimeString('es-MX')+' · ✓ Guardado localmente</span></div>';}
function appendToday(row){
 const day=localDay(Date.now()),list=$('todayList');
 if(todayRenderedDay!==day){todayRenderedDay=day;list.textContent='';}
 if(!list.querySelector('.entry'))list.textContent='';
 list.insertAdjacentHTML('afterbegin',entryHTML(row));
 $('todayCount').textContent=list.children.length;
}
async function renderToday(){
 const day=localDay(Date.now()),records=(await readAll('records')).filter(r=>localDay(r.timestamp)===day).sort((a,b)=>b.timestamp-a.timestamp);
 todayRenderedDay=day;$('todayList').innerHTML=records.length?records.map(entryHTML).join(''):'Sin registros todavía';
 $('todayCount').textContent=records.length;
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
 const add=a=>{chunks.push(a instanceof Uint8Array?a:new Uint8Array(a));offset+=a.length};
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
async function createExcel(format='xlsx'){
 const records=(await readAll('records')).sort((a,b)=>a.timestamp-b.timestamp),config=(await get('config','device'))?.value;
 const headers=['Número de empleado','Nombre completo','CURP','NSS','Área del empleado (QR)','Puesto (QR)','Fecha','Hora','Movimiento','Área de registro (equipo)','Jefe directo','Número de empleado del jefe','Tipo de servicio'];
 const rows=[headers,...records.map(r=>{const date=new Date(r.timestamp),d=String(date.getDate()).padStart(2,'0'),m=String(date.getMonth()+1).padStart(2,'0');return [r.number,r.name||'',r.curp||'',r.nss||'',r.administrativeArea||'',r.role||'',d+'/'+m+'/'+date.getFullYear(),date.toLocaleTimeString('es-MX',{hour12:false}),r.movement||'',r.physicalArea||config?.area||'',r.chiefName||config?.chiefName||'',r.chiefNumber||config?.chiefNumber||'',mealLabel(r.mealType)]})];
 const area=(config?.area||'Area').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9_-]+/g,'_').slice(0,50);
 const now=new Date(),stamp=localDay(now)+'_'+String(now.getHours()).padStart(2,'0')+'-'+String(now.getMinutes()).padStart(2,'0')+'-'+String(now.getSeconds()).padStart(2,'0');
 const csvCell=value=>{let v=String(value??'');if(/^[\s]*[=+@-]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"';};
 const csvBlob=format==='csv'?new Blob(['\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')],{type:'text/csv'}):null;
 return {format,blob:format==='xlsx'?zipXlsx(rows):null,csvBlob,name:'Asistencias_'+area+'_'+stamp+'.xlsx',count:records.length};
}
function downloadFile(blob,name){
 const url=URL.createObjectURL(blob),link=document.createElement('a');
 link.href=url;link.download=name;document.body.appendChild(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function prepareExcel(format){
 if(reportTask){await reportTask;return null;}
 const revision=reportRevision;
 reportTask=createExcel(format);
 try{const report=await reportTask;if(revision!==reportRevision)return null;return report;}
 catch(err){status('Error preparando reporte: '+err.message);return null;}
 finally{reportTask=null;}
}
async function downloadReport(){
 if(busy||reportTask){status('Espera a que termine la operación actual.');return;}
 const report=await prepareExcel('xlsx');if(!report)return;
 downloadFile(report.blob,report.name);$('shareStatus').textContent='Excel descargado: '+report.name;
}
async function saveReportToFolder(dir){
 const latest=await createExcel();
 const folder=await dir.getDirectoryHandle('Reportes de Accesos de Areas',{create:true});
 const file=await folder.getFileHandle(latest.name,{create:true});
 const writable=await file.createWritable();
 await writable.write(latest.blob);await writable.close();
 status('Archivo guardado en Reportes de Accesos de Areas: '+latest.name);
}
function exportExcel(share){
 if(busy||reportTask){status('Espera a que termine la operación actual.');return;}
 if(!share){
  if(typeof window.showDirectoryPicker==='function'){
   window.showDirectoryPicker({mode:'readwrite'}).then(dir=>saveReportToFolder(dir)).catch(err=>status('Guardado no completado: '+err.message));return;
  }
  void downloadReport();return;
 }
 const target=whatsAppTarget,note=$('shareStatus');
 if(!target){void showConfiguration();return;}
 if(!preparedExcel||preparedExcel.format!=='csv'){
  note.textContent='Preparando reporte…';
  void prepareExcel('csv').then(report=>{
   if(!report){note.textContent='El reporte cambió o no pudo prepararse. Intenta nuevamente.';return;}
   preparedExcel=report;$('shareWhatsApp').textContent='Compartir reporte preparado';
   note.textContent='Reporte listo. Pulsa nuevamente para compartir al +'+target+'.';
   clearTimeout(reportExpiry);reportExpiry=setTimeout(invalidateReport,60000);
  });return;
 }
 const report=preparedExcel;
 const file=new File([report.csvBlob],report.name.replace(/\.xlsx$/i,'.csv'),{type:'text/csv'});
 const fallback=()=>{$('downloadShareReport').hidden=false;note.textContent='No se pudo compartir. Descarga Excel y adjúntalo desde Archivos al +'+target+'.';};
 $('downloadShareReport').hidden=true;
 try{
  if(typeof navigator.share!=='function'||(navigator.canShare&&!navigator.canShare({files:[file]}))){fallback();return;}
  navigator.share({files:[file]}).then(()=>note.textContent='Reporte entregado al menú de compartir. Verifica el envío.').catch(err=>{if(err.name==='AbortError')note.textContent='Envío cancelado.';else fallback();});
 }catch(err){fallback();}
 finally{invalidateReport();}
}

let whatsAppTarget='';
function normalizeWhatsApp(value){
 let number=String(value||'').replace(/\D/g,'');
 if(number.length===10)number='52'+number;
 return /^\d{11,15}$/.test(number)?number:'';
}
function initWhatsAppTarget(){
 const supplied=new URLSearchParams(location.hash.slice(1)).get('whatsapp');
 try{whatsAppTarget=normalizeWhatsApp(supplied||localStorage.getItem('comedorWhatsAppTarget'));}catch(e){whatsAppTarget=normalizeWhatsApp(supplied);}
 if(supplied&&whatsAppTarget){try{localStorage.setItem('comedorWhatsAppTarget',whatsAppTarget);}catch(e){}}
 if(supplied){try{history.replaceState(null,'',location.pathname+location.search);}catch(e){}}
}

// Eliminar exclusivamente reportes exportados en la carpeta dedicada.
const REPORT_FOLDER='Reportes de Accesos de Areas';
const REPORT_FILE=/^Asistencias_[a-zA-Z0-9_-]{1,50}_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?: \(\d+\))?\.(xlsx|csv)$/i;
async function deleteLocalReports(){
 const note=$('reportDeleteStatus');
 const manual='En Archivos de Android, abre Descargas y elimina solo los archivos Asistencias_ (.xlsx o .csv). No borres datos de la aplicación.';
 if(typeof window.showDirectoryPicker!=='function'){
  note.textContent='El navegador no permite eliminar archivos descargados. '+manual;return;
 }
 let removed=0,failed=0;
 try{
  const dir=await window.showDirectoryPicker({mode:'readwrite',startIn:'downloads',id:'comedor-reportes'});
  const folders=[dir];
  if(dir.name!==REPORT_FOLDER){
   try{folders.push(await dir.getDirectoryHandle(REPORT_FOLDER,{create:false}));}catch(e){if(e.name!=='NotFoundError')throw e;}
  }
  const reports=[];
  for(const folder of folders){
   for await(const [name,handle] of folder.entries()){
    if(handle.kind==='file'&&REPORT_FILE.test(name))reports.push({folder,name,handle});
   }
  }
  if(!reports.length){note.textContent='No hay reportes Asistencias_ en la carpeta seleccionada. '+manual;return;}
  if(!window.confirm('¿Estás seguro de eliminar estos '+reports.length+' reportes locales?\n\n'+reports.map(r=>r.folder.name+'/'+r.name).join('\n')+'\n\nLas checadas y la configuración NO se borrarán.')){note.textContent='Eliminación cancelada. No se borró ningún reporte.';return;}
  for(const r of reports){
   try{
    const current=await r.folder.getFileHandle(r.name,{create:false});
    if(!(await current.isSameEntry(r.handle))){failed++;continue;}
    await r.folder.removeEntry(r.name,{recursive:false});removed++;
   }catch(e){failed++;}
  }
  note.textContent='Reportes eliminados: '+removed+'. No eliminados: '+failed+'. Checadas y configuración conservadas.';
 }catch(err){
  note.textContent='No se eliminó ningún reporte: '+(err?.message||err)+'. '+manual;
 }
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
  await eraseAllRecords();
  previousPayload='';previousAt=0;invalidateReport();
  await renderToday();
  status('Registros eliminados correctamente. Puedes escanear nuevas asistencias.');
  message('✅ Registros borrados. Configuración conservada.','ok');
 }catch(err){status('No se pudieron borrar los registros: '+(err?.message||err))}
}
async function showConfiguration(){
 await stopCamera();
 $('scanPanel').hidden=true;$('configPanel').hidden=false;
 const c=(await get('config','device'))?.value||{};
 $('chiefName').value=c.chiefName||'';$('chiefNumber').value=c.chiefNumber||'';$('chiefArea').value=c.area||'';$('whatsNumber').value=whatsAppTarget;
}
async function saveConfiguration(e){
 e.preventDefault();
 const chiefName=$('chiefName').value.trim(),chiefNumber=$('chiefNumber').value.trim(),area=$('chiefArea').value.trim();
 if(!chiefName||!chiefNumber||!area){$('configError').textContent='Los tres campos son obligatorios';return}
 const rawTarget=$('whatsNumber').value.trim(),target=normalizeWhatsApp(rawTarget);
 if(rawTarget&&!target){$('configError').textContent='Número de WhatsApp inválido. Usa 10 dígitos en México o el código de país.';return;}
 try{localStorage.setItem('comedorWhatsAppTarget',target);}catch(e){$('configError').textContent='No se pudo guardar el número de WhatsApp.';return;}
 whatsAppTarget=target;
 $('shareStatus').textContent=target?'Destinatario configurado: +'+target:'Configura el número receptor.';
 const old=(await get('config','device'))?.value||{};
 await save('config',{key:'device',value:{...old,id:old.id||'ANDROID',chiefName,chiefNumber,area}});
 $('configError').textContent='';$('configPanel').hidden=true;$('scanPanel').hidden=false;
 $('responsibleInfo').textContent='Área: '+area+' · Responsable: '+chiefName+' ('+chiefNumber+')';
 invalidateReport();await renderToday();await start();
}
let cameraTransition=Promise.resolve();
async function stopCamera(){resetQrPresence();if(scanner&&reading){try{await scanner.stop()}catch(e){console.warn(e);const video=$('reader').querySelector('video');video?.srcObject?.getTracks().forEach(t=>t.stop());}try{scanner.clear()}catch(e){console.warn(e)}$('reader').replaceChildren();scanner=null;reading=false}}
function recoverCamera(){cameraTransition=cameraTransition.catch(()=>{}).then(async()=>{if(document.hidden||$('scanPanel').hidden)return;await stopCamera();await start();});return cameraTransition;}
async function start(){
 if(reading)return;status('Iniciando lector de QR y barras…');
 if(!window.Html5Qrcode){status('Error: no cargó el lector de cámara. Se requiere internet para la primera instalación.');message('❌ LECTOR NO DISPONIBLE','bad');$('retry').hidden=false;return}
 try{
  scanner=scanner||new Html5Qrcode('reader',{verbose:false,formatsToSupport:[Html5QrcodeSupportedFormats.QR_CODE,Html5QrcodeSupportedFormats.CODE_128,Html5QrcodeSupportedFormats.CODE_39,Html5QrcodeSupportedFormats.EAN_13,Html5QrcodeSupportedFormats.EAN_8,Html5QrcodeSupportedFormats.UPC_A,Html5QrcodeSupportedFormats.PDF_417],useBarCodeDetectorIfSupported:false});
  await scanner.start({facingMode:'environment'},{fps:12,aspectRatio:1.3333,disableFlip:false},value=>{if(!busy){status('Código detectado · validando datos…');void record(value)}},()=>{});
  reading=true;status('Cámara activa · acerca el código QR');$('retry').hidden=false;
 }catch(e){status('No se pudo activar la cámara: '+(e?.message||e));message('❌ ERROR DE CÁMARA\n'+(e?.message||e),'bad');$('retry').hidden=false}
}
(async()=>{
 try{
  db=await openDB();
  if(navigator.storage?.persist)navigator.storage.persist().catch(()=>{});
  document.addEventListener('pointerdown',unlockAudio,{passive:true});
  document.addEventListener('keydown',unlockAudio);
  $('enableSound').onclick=async()=>{unlockAudio();try{if(audioContext?.state!=='running')await audioContext?.resume();if(audioContext?.state==='running'){playConfirmation(true);$('enableSound').textContent='Probar sonido';}else status('No se pudo activar el sonido. Revisa el volumen multimedia.');}catch(e){status('No se pudo activar el sonido.');}};
  $('retry').onclick=()=>{void recoverCamera()};
  if('serviceWorker'in navigator){navigator.serviceWorker.register('./sw.js').then(r=>r.update()).catch(()=>{});}
  $('configForm').addEventListener('submit',e=>{void saveConfiguration(e)});
  $('editConfig').onclick=()=>{void showConfiguration()};
  $('clearRecords').onclick=()=>{void clearCurrentRecords()};
  $('deleteLocalReports').onclick=()=>{void deleteLocalReports()};
  $('downloadXlsx').onclick=()=>{void exportExcel(false)};
  $('downloadShareReport').onclick=()=>{void downloadReport()};
  initMealSelector();
  initWhatsAppTarget();
  $('shareStatus').textContent=whatsAppTarget?'Destinatario configurado: +'+whatsAppTarget:'Configura el número receptor.';
  $('shareWhatsApp').onclick=()=>{if(busy){status('Espera a que termine el registro actual.');return}exportExcel(true);};

  await renderToday();
  const c=(await get('config','device'))?.value;
  if(!c?.chiefName||!c?.chiefNumber||!c?.area)await showConfiguration();
  else{$('responsibleInfo').textContent='Área: '+c.area+' · Responsable: '+c.chiefName+' ('+c.chiefNumber+')';await start()}
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!$('scanPanel').hidden){cameraTransition=cameraTransition.catch(()=>{}).then(async()=>{if(document.hidden||$('scanPanel').hidden)return;const v=$('reader').querySelector('video');if(!reading||!v||v.paused||!v.srcObject?.getVideoTracks().some(t=>t.readyState==='live')){await stopCamera();await start();}});}});
 }catch(e){status('No se pudo abrir el almacenamiento local');message('❌ '+e.message,'bad')}
})();
