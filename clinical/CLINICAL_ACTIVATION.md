# Transición técnica al modo clínico

El código distingue los modos administrados `test`, `clinical` y `suspended`. Ningún cliente puede activarse mediante un botón, metadata de usuario o acceso directo a tablas. La habilitación técnica no certifica condiciones de proveedores, cumplimiento o custodia clínica. Los estados de las cuentas, recuentos reales, huellas e identificadores de operaciones se conservan en el registro privado del despliegue, fuera de este repositorio público.

## Conservación de pruebas

La migración `20261213173226_preserve_tests_for_clinical_launch.sql` incorpora un archivo administrativo privado y una función invoker sin permisos cliente ni wrapper público. La función bloquea la admisión, exige modo de prueba y marcadores ficticios, compara los recuentos revisados y conserva las once colecciones completas con SHA-256. Verifica igualdad antes de retirar las filas activas y cambiar a modo clínico vacío. Un fallo revierte archivo, retirada y cambio de modo. La referencia documenta la decisión administrativa, no una aprobación jurídica.

El archivo está en el mismo proveedor; no sustituye una copia cifrada externa. Su recuperación requiere administración y no importa automáticamente pruebas sobre una cuenta clínica. Los ensayos sintéticos verifican rechazo de clientes, recuentos cambiados sin modificaciones, conservación exacta, restauración en una base nueva, alta clínica tras la transición y reversión completa si falla la auditoría. La restauración excluye columnas generadas de las inserciones y compara el resultado con el original.

## Preparación y operación

Antes de la transición, comprobar que el conjunto es ficticio, conservar y verificar una copia actual que incluya los documentos, revisar los recuentos bajo bloqueo y registrar la decisión del responsable. La operación conserva Auth/MFA; no implica cambiar plan o facturación. La cuenta de recuperación y la demo quedan fuera del alcance. Cerrar pestañas antiguas y volver a entrar carga el modo autorizado por el servidor.

El modo clínico exige identidad validada, cuenta confirmada/admitida, MFA AAL2, sesión actual y máximo de ocho horas. La aplicación se bloquea por inactividad y no persiste fichas o tokens en el navegador. Los modelos de consentimiento pendientes de revisión se rechazan en servidor e interfaz. Los nuevos documentos recuperan el formato original v1; los documentos v2 ya firmados y sus copias siguen admitidos sin modificar su evidencia.

La información de privacidad se genera con un perfil privado de compilación. El responsable debe documentar condiciones de proveedores/transferencias, información al paciente, conservación, gestión de derechos e incidencias y custodia. Los documentos descargables no acreditan por sí solos estas decisiones. No es obligatorio contratar una asesoría. Véanse [la revisión documental](../docs/CLINICAL_PROVIDER_REVIEW.md) y [el procedimiento de transición](../docs/CLINICAL_LAUNCH_DECISION.md).

Mantener la [rutina de copias](../docs/CLINICAL_BACKUP_OPERATIONS.md) tras jornadas con cambios, con verificación desde el destino, segunda copia independiente y frase separada. No hay copias automáticas. Los archivos v7 incluyen documentos y todas las colecciones; versiones anteriores siguen admitidas. La recuperación clínica exige origen distinto y destino vacío, comienza suspendida y reconstruye Auth/configuración aparte. Los [límites de copia](backups/README.md) son explícitos y fallan sin truncar; evaluar también pausas, capacidad y continuidad del plan contratado.
