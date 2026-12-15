# Recuperación de contraseña en el acceso independiente

El flujo funciona en la entrada habitual independiente. La entrada de ensayo `/recovery/` y la construcción incluida por defecto mantienen esta opción deshabilitada. No se modifican cuentas, contraseñas ni autenticadores al construir o subir la actualización.

## Configuración del responsable

En el proyecto habitual de Supabase, conserva una copia de los valores actuales de Authentication → URL Configuration y de la plantilla **Reset password** antes de editarlos.

1. Configura **Site URL** con el origen HTTPS exacto de la aplicación independiente, sin barra final. Conserva durante la transición las redirecciones previamente autorizadas que aún se necesiten. No habilites registros ni elimines MFA.
2. En Authentication → Emails / Email Templates → **Reset password**, usa el contenido de [recovery-email.html](./recovery-email.html). El asunto puede ser «MLREHAB · Código para recuperar la contraseña». La variable `{{ .Token }}` entrega un código que el usuario introduce expresamente; la plantilla no incluye enlaces con credenciales.
3. Prueba la entrega con la cuenta propia desde **He olvidado mi contraseña**. La aplicación no solicita enviar contraseñas, códigos o copias clínicas al chat. Un correo de vista previa del editor no sustituye un código de recuperación real.

Cambiar solamente Site URL no configura esta recuperación. El uso de código requiere la plantilla anterior; los enlaces heredados con tokens se descartan y no abren una sesión.

## Entrega de correo y límites

La documentación de Supabase indica que su SMTP predeterminado está pensado para pruebas, envía solo a direcciones autorizadas del equipo, tiene actualmente un límite de dos correos por hora y no garantiza entrega ni disponibilidad. La pantalla usa una respuesta genérica y una espera de 60 segundos antes de reenviar; una petición aceptada por la interfaz no prueba la recepción del mensaje.

Para disponer de entrega operativa, configura un proveedor SMTP adecuado en Supabase o conserva el que ya esté contratado y revisado. El SMTP personalizado es compatible con el plan Free, aunque sus costes y condiciones dependen del proveedor. No se activa un servicio de pago ni se cambian credenciales de SMTP desde esta actualización. La configuración alojada de correo no ha sido leída ni modificada por el código: la disponibilidad real debe comprobarla el responsable.

## Comportamiento y seguridad

El usuario introduce el código de correo y después demuestra que controla un TOTP que ya estaba verificado. No se ofrece alta o sustitución de MFA desde recuperación. Antes de cambiar la contraseña se comprueban AAL2, la identidad en el servicio Auth y la admisión mediante `clinical_access_check`. La identidad se vuelve a verificar al enviar la nueva contraseña.

El cliente de recuperación es distinto del cliente clínico y mantiene su sesión únicamente en memoria. No utiliza enlaces con tokens, cookies ni almacenamiento persistente. El área clínica permanece oculta durante todo el flujo. La contraseña y los códigos se retiran de los campos al enviarlos y no aparecen en mensajes de diagnóstico.

Después de cambiar la contraseña se solicita el cierre global con el JWT de esa sesión. Se exige una respuesta HTTP 200/204: el SDK considera también exitosos ciertos errores 401/403/404 de cierre y ese resultado no acredita una revocación global. A continuación, el mismo JWT debe quedar rechazado por la función clínica con 401/403 y código 42501. Hasta entonces la interfaz mantiene pendiente la comprobación y permite reintentar sin volver a escribir la contraseña.

Si la respuesta al cambio es incierta, se intenta cerrar las sesiones y se informa de que el cambio no quedó confirmado. Los rechazos explícitos de validación permiten elegir otra contraseña. Los accesos de recuperación caducan en la interfaz por cinco minutos de inactividad. Tras concluir, se exige un acceso ordinario nuevo con contraseña y autenticador.

La copia clínica y el JSON de configuración profesional no incluyen contraseñas o factores. Recuperar la contraseña no restaura un autenticador perdido, el correo, la cuenta administrativa de Supabase ni la de Cloudflare. Sus procedimientos y la custodia independiente de copias se conservan por separado.

## Validación

Las pruebas usan cuentas, contraseñas y correos sintéticos: código inválido, ausencia de MFA, TOTP rechazado, AAL1, identidad distinta, admisión suspendida, contraseñas rechazadas, cierres no confirmados, respuestas tardías, inactividad, límites de reenvío, credenciales en URL y ausencia de persistencia. No se envían correos reales ni se cambia la contraseña alojada durante las pruebas automáticas.

Fuentes consultadas:

- https://supabase.com/docs/reference/javascript/auth-resetpasswordforemail
- https://supabase.com/docs/reference/javascript/auth-verifyotp
- https://supabase.com/docs/guides/auth/auth-email-templates
- https://supabase.com/docs/guides/auth/auth-smtp
- https://supabase.com/docs/guides/auth/password-security
- https://supabase.com/docs/guides/auth/sessions
