/**
 * Ejemplo de receptor Apps Script. No implementar como Web App pública.
 * Google Apps Script no es compatible con la respuesta CORS autenticada que
 * requiere la PWA. Usar un proxy/API HTTPS con sesión autenticada delante.
 * Configurar SPREADSHEET_ID en Script Properties; nunca en el repositorio.
 * Exigir autenticación y autorizar cada dispositivo en el proxy.
 */
function sheet_(){
 const id=PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
 const name=PropertiesService.getScriptProperties().getProperty('SHEET_NAME')||'Hoja 1';
 if(!id)throw Error('Falta configurar SPREADSHEET_ID');
 const sh=SpreadsheetApp.openById(id).getSheetByName(name);
 if(!sh)throw Error('No existe la hoja de destino');
 return sh;
}
// Debe invocarse solo desde infraestructura autenticada; la función expuesta
// por Apps Script permanece deshabilitada deliberadamente para impedir envíos anónimos.
function doPost(){return ContentService.createTextOutput(JSON.stringify({ok:false,error:'AUTH_REQUIRED'})).setMimeType(ContentService.MimeType.JSON)}
function doGet(){return ContentService.createTextOutput(JSON.stringify({ok:false,error:'AUTH_REQUIRED'})).setMimeType(ContentService.MimeType.JSON)}
// El intermediario seguro puede llamar a esta función después de autenticar.
function guardarConfirmados_(records){
 if(!Array.isArray(records)||records.length<1||records.length>20)throw Error('Lote inválido');
 const lock=LockService.getScriptLock();lock.waitLock(25000);
 try{
  const sh=sheet_(),last=sh.getLastRow();
  const known=new Set(last>1?sh.getRange(2,1,last-1,1).getDisplayValues().flat():[]);
  const ack=[],rows=[];
  const safe=v=>{const s=String(v??'').slice(0,180);return /^[=+@\-]/.test(s)?"'"+s:s};
  for(const r of records){
   const id=String(r.id||'');
   if(!/^[0-9a-f-]{36}$/i.test(id)||!Number.isFinite(Number(r.timestamp)))continue;
   if(!known.has(id)){
    const date=new Date(Number(r.timestamp)),tz='America/Mexico_City';
    rows.push([id,safe(r.number),safe(r.name),safe(r.administrativeArea),safe(r.role),
     Utilities.formatDate(date,tz,'yyyy-MM-dd'),Utilities.formatDate(date,tz,'HH:mm:ss'),
     safe(r.movement),safe(r.deviceId),safe(r.physicalArea),
     safe(r.chiefName),safe(r.chiefNumber)]);
    known.add(id);
   }
   ack.push(id);
  }
  if(rows.length)sh.getRange(sh.getLastRow()+1,1,rows.length,12).setValues(rows);
  SpreadsheetApp.flush();
  return {ok:true,acknowledgedIds:ack};
 }finally{lock.releaseLock()}
}
