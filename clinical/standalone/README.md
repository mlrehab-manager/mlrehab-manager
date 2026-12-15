# Alojamiento independiente de MLREHAB

La interfaz estática puede publicarse en Cloudflare Workers Static Assets o Pages. El usuario entra con su cuenta de Supabase y MFA; el uso cotidiano no requiere ChatGPT. La demo pública permanece separada. No debe compartirse su origen con el acceso clínico.

## Construcción pública

Guarda fuera del repositorio un JSON con `origin` (HTTPS exacto, sin barra final), `url` y `publishableKey` de Supabase. Opcionalmente incluye `recovery: { url, publishableKey }` para el proyecto de ensayo previamente autorizado. Solo se admiten claves modernas `sb_publishable_`; nunca claves de servidor.

```sh
npm run build:standalone -- work/standalone-build.json
```

El resultado limpio está en `clinical/standalone-dist/`. Incluye solo los archivos de `PUBLIC_ASSET_NAMES` y, si se configura, su acceso separado `/recovery/`. No contiene PDFs originales, datos de pacientes, perfil profesional ni guías privadas. Conserva `_headers` al subir el ZIP y comprueba su aplicación real en el alojamiento; el CSP de cada HTML limita la conexión a su propio proyecto. La cabecera común incluye los dos destinos para evitar combinar reglas CSP incompatibles. No se incluye un service worker ni se ofrece lectura clínica sin conexión.

## Configuración privada, instalada una vez tras MFA

Aplica la migración `private_practice_configuration` sobre el esquema vigente. Sus RPC exigen el usuario admitido, sesión actual y AAL2. No hay acceso directo de clientes a las tablas nuevas. El catálogo devuelve metadatos; perfil, modelos y guías se descargan expresamente después del acceso.

Para trasladar los originales desde un checkout privado autorizado:

```sh
node clinical/standalone/prepare-configuration.mjs /ruta/checkout-privado work/MLREHAB-configuracion-privada.json
```

Se necesitan `privacy-profile.json`, `consent-reviews.json` y `consent-models/`. Las aprobaciones se validan contra la huella exacta de cada PDF. El generador conserva los seis originales y actualiza la documentación de alojamiento, sin trasladar fichas ni credenciales.

El profesional importa ese JSON en **Acceso → Configuración privada de la consulta**, después de entrar con MFA. El archivo se valida íntegramente antes de guardarlo. La escritura es atómica, comprueba la revisión y permite repetir sin duplicar la misma instalación. En modo clínico se rechazan modelos sintéticos o pendientes. Las pestañas de paciente solo pueden leer catálogo, perfil y los seis modelos permitidos; no pueden instalar, exportar la configuración ni descargar las guías.

**El JSON privado se importa dentro de MLREHAB; nunca se añade al ZIP público.** Contiene los modelos y contacto profesional, sin pacientes, contraseñas ni autenticadores. Descarga una nueva copia después de actualizarlo y custódiala en almacenamiento protegido.

## Continuidad y comprobación

El cambio de alojamiento conserva el proyecto Supabase habitual. La copia clínica v7 sigue incluyendo sus evidencias firmadas y modelos históricos; no incorpora esta configuración operativa. Para reconstruir el servicio se necesitan por separado el código/paquete público, configuración de consulta, copia clínica cifrada y recuperación de las cuentas/MFA. No ensayes sobre la base habitual ni retires el acceso anterior hasta comprobar inicio, pestañas, guardado, consentimientos y copias en el nuevo origen.

El inicio por contraseña no usa redirecciones de OAuth. Revisa también la URL de sitio y las redirecciones permitidas de Supabase para los enlaces de recuperación de cuenta. Mantén las anteriores durante la transición y retíralas cuando dejen de ser necesarias. La configuración de Auth se gestiona por separado del esquema; la migración no cambia cuentas, contraseñas, MFA ni habilita registros.

La entrada habitual independiente incluye [recuperación por código de correo y autenticador](./password-recovery.md). Requiere configurar la plantilla de recuperación y comprobar la entrega del correo; la actualización del código no configura el servicio de envío.

La ampliación de [domicilio, DNI/NIE y citas de una hora](./patient-contact.md) requiere la migración `patient_contact_fields` y el esquema reconstruible de 20 migraciones. Sus instrucciones describen la compatibilidad con las fichas y copias anteriores.

Las pruebas usan documentos y cuentas ficticios: validación, permisos, aislamiento, auditoría atómica, revisiones, exposición de archivos públicos, firma/archivo/descarga y limpieza de respuestas tardías. Chromium y WebKit no sustituyen la comprobación en el iPad físico. La publicación y las pruebas técnicas no certifican el cumplimiento global de las obligaciones de la consulta.
