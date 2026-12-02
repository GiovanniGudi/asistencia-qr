# Sincronización segura de Asistencia QR

**Estado de esta versión:** la PWA funciona localmente sin cuenta de Google ni servidor. No hay un endpoint de sincronización configurado ni credenciales almacenadas en el repositorio. No se transmiten datos de los trabajadores por defecto.

## Contrato para habilitar sincronización
Un administrador deberá proporcionar un servicio HTTPS autenticado mediante sesión segura, con validación de dispositivos, autorización, CORS restrictivo y protección CSRF. La configuración local `config/sync` de IndexedDB admite `{enabled:true,url:"https://..."}`; no se habilita automáticamente.

La PWA guarda cada escaneo primero en IndexedDB con `sync:"PENDING"`. Cuando tiene internet y la sincronización está habilitada, envía lotes de hasta 20 registros, con `credentials:"include"`. El servidor debe ser **idempotente por `id`**, confirmar solo registros realmente persistidos y devolver:

```json
{"ok":true,"acknowledgedIds":["uuid-confirmado"]}
```

La PWA solo cambia a `SYNCED` los IDs confirmados; los demás siguen pendientes. Reintenta los errores cuando vuelve internet, al abrir la aplicación y después de un minuto mientras permanezca abierta. Los registros `LOCAL` históricos también se consideran pendientes.

## Google Apps Script
`apps-script/Code.gs` incluye la función interna `guardarConfirmados_` como referencia para integraciones detrás de un servicio autenticado. **Los endpoints públicos `doPost` y `doGet` están deshabilitados deliberadamente**: Apps Script por sí solo, en una web pública y sin autenticación real, no permite implementar la respuesta CORS autenticada que requiere el cliente. No publicar el ID de la hoja, claves ni tokens en GitHub Pages.

**Se requiere desarrollar y desplegar el servicio seguro antes de activar la sincronización en producción.** El cliente no se conecta directamente a SQL Server ni a Google Sheets, y la captura local no depende de estos servicios.

## Privacidad y respaldo
Los datos de asistencia permanecen en IndexedDB del dispositivo. Si se borran datos del navegador o se desinstala la PWA, podrían perderse. El archivo XLSX sirve como respaldo manual. La opción de borrar registros no elimina movimientos con estado `PENDING` o `LOCAL`.
