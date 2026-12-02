ASISTENCIA QR — PWA DE CONTROL DE ACCESOS (VERSIÓN 28)

ARCHIVOS PRINCIPALES
- index.html: interfaz, cámara, configuración y acciones.
- app.js: compatibilidad EmpleadosQR, almacenamiento IndexedDB, sonidos, XLSX y sincronización opcional.
- sw.js: caché de recursos para funcionamiento sin conexión tras carga inicial.
- manifest.webmanifest: instalación PWA en Android y computadoras.
- apps-script/Code.gs y SINCRONIZACION.md: ejemplo y contrato de integración segura; sincronización deshabilitada por defecto.

FORMATO DE CÓDIGO QR
{"numeroEmpleado":"00712","nombreCompleto":"AARON SEGUNDO MARCELINO","area":"SIN AREA","puesto":"SIN PUESTO"}
Solo son obligatorios numeroEmpleado y nombreCompleto; area y puesto vacíos se convierten a SIN AREA y SIN PUESTO.
También se admiten las claves anteriores numero_empleado, numero, number, nombre_completo, nombre, name y role.

ALMACENAMIENTO
La base de datos mantiene su nombre asistencia-qr-v1 y evoluciona a versión 2 para incorporar índices.
No se borra el historial existente. Cada asistencia conserva qrPayload original, empleado, hora, movimiento, dispositivo, área, responsable y estado PENDING.
Se confirma éxito solamente al completar la transacción IndexedDB.
Las asistencias sin confirmar (PENDING o LOCAL históricas) no se eliminan mediante el botón Borrar registros actuales.

SINCRONIZACIÓN
Opcional y apagada. Solo habilitar en Configuración con una URL HTTPS de API autenticada.
El servicio debe aceptar lotes JSON y devolver {"ok":true,"acknowledgedIds":["UUID"]} únicamente después de guardar los datos; debe deduplicar por UUID.
La PWA usa cookies de sesión y CORS; no almacena usuarios/contraseñas ni tokens en el repositorio.
El ejemplo Apps Script no es un servidor de autenticación. Consulta SINCRONIZACION.md antes de habilitar.

INSTALACIÓN
Publicar en un sitio HTTPS, abrir online por primera vez e instalar desde el menú de Chrome Android.
Autorizar la cámara; probar con el código QR del empleado y comprobar almacenamiento y descarga.
El funcionamiento offline necesita haber cacheado la biblioteca html5-qrcode durante la primera conexión.
No borrar datos del sitio: IndexedDB se perderá. Guardar respaldos XLSX regularmente.

CONTROL DE INTERVALO
Para cada número de empleado, se exige esperar 20 minutos completos (1,200,000 ms) desde la última asistencia registrada en este dispositivo. Antes de cumplirse ese plazo el nuevo escaneo se rechaza, no se guarda y se indica el tiempo restante. Al cumplirse 20 minutos se registra el siguiente movimiento ENTRADA/SALIDA. El control se aplica mediante el índice IndexedDB byNumberTime; no cambia los registros anteriores.
