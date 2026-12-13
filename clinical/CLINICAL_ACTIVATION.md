# Activación técnica clínica · 13 de diciembre de 2026

La cuenta habitual está habilitada en modo `clinical`, por petición expresa del titular. El titular confirmó que todos los datos anteriores eran inventados y que había guardado y verificado una copia cifrada; esa copia precedía a las últimas firmas. La transición ha conservado además el conjunto ficticio completo, incluidos sus dos consentimientos, en un archivo administrativo privado antes de retirar esos datos de las colecciones activas. No se convierte ningún ejemplo en historia clínica.

La versión privada 31 recupera el formato de consentimiento original y ofrece un PDF de información de privacidad con el perfil profesional configurado solo en el Site privado. Conserva nombre/colegiado fijos. El formato integrado v2 sigue admitido para leer y recuperar documentos ya firmados; los nuevos documentos usan el formato original v1. El código de revisión continúa en una rama separada y la demo pública no cambia.

## Resultado verificado

| Recurso | Resultado |
| --- | --- |
| Cuenta habitual | Una cuenta habilitada `clinical`, ninguna `test` |
| Colecciones activas | Once colecciones vacías tras la transición |
| Pruebas preservadas | 5 fichas, 11 versiones, 9 citas, 16 versiones, 3 sesiones, 3 versiones, 1 ejercicio propio, 1 versión, 2 modelos, 2 consentimientos y 163 eventos |
| Archivo administrativo | Una instantánea íntegra; SHA-256 recalculado coincide |
| Seguridad de tablas | Quince tablas privadas, todas con RLS, cero permisos cliente |
| Decisión técnica | Un evento de cambio de modo; referencia de petición del titular |
| Recuperación | Cuenta independiente permanece en `test` |

La transición no cambia cuenta, contraseña, autenticador, plan ni facturación. No se han leído textos de pacientes ni descargado el contenido del archivo administrativo. La copia cifrada anterior del titular no se presenta como cobertura de las firmas posteriores; el archivo administrativo nuevo conserva esos registros, pero está en el mismo proveedor y no sustituye una copia externa.

## Operación administrativa y reversión

La migración `20261213173226_preserve_tests_for_clinical_launch.sql` se aplicó en ambos proyectos. Su función de transición se ejecutó una sola vez en el habitual. No tiene wrapper público ni permisos de ejecución para clientes.

La función bloquea la admisión, exige modo de prueba y marcadores ficticios, compara los cinco recuentos revisados, conserva las once colecciones completas y verifica su igualdad antes de retirar las filas activas. El archivo, la retirada y el cambio de modo son atómicos: cualquier fallo revierte todo. La referencia documenta la petición, no una aprobación jurídica. Una recuperación del archivo requiere administración; no hay un botón de importación sobre la cuenta clínica.

Los ensayos locales usan exclusivamente datos sintéticos. Verifican rechazo de clientes, recuentos cambiados sin modificaciones, conservación exacta, restauración en una base nueva, alta clínica tras la transición y reversión total si falla la auditoría. La restauración excluye columnas generadas de las inserciones y verifica que el resultado coincide con el original.

## Uso y límites que permanecen

Cerrar las pestañas antiguas y volver a entrar en Safari permite cargar el modo del servidor y abrir la agenda vacía. La autorización sigue exigiendo MFA AAL2, cuenta confirmada/admitida, sesión actual y máximo de ocho horas; la interfaz se bloquea por inactividad. No se escriben fichas o tokens en el almacenamiento persistente del navegador.

Los seis modelos de consentimiento conservan los textos originales pendientes de revisión por decisión del titular. La firma de esos modelos se rechaza en modo clínico tanto en servidor como en interfaz. No se han marcado como revisados para acelerar la activación. La firma dibujada no se presenta como firma cualificada.

La habilitación técnica no certifica cumplimiento. El titular gestiona directamente sus obligaciones, sin que contratar una asesoría sea obligatorio. Las condiciones aplicables a proveedores/transferencias, información al paciente, conservación, gestión de derechos e incidencias y custodia deben quedar documentadas por el responsable. Los documentos descargables no acreditan por sí solos estas decisiones; no se han aceptado nuevas condiciones ni enviado consultas en su nombre. Véase [la revisión documental](../docs/CLINICAL_PROVIDER_REVIEW.md).

Mantener la [rutina de copias](../docs/CLINICAL_BACKUP_OPERATIONS.md): al final de las jornadas con cambios, cifrar, verificar desde el destino y conservar una segunda copia independiente, con frase separada. No hay copias automáticas. Los archivos v7 incluyen documentos y todas las colecciones; versiones anteriores siguen admitidas. La recuperación clínica exige origen distinto y destino vacío, comienza suspendida y reconstruye Auth/configuración aparte.

El conjunto portable tiene límites explícitos: 500 pacientes, citas y sesiones; límites de versiones/auditoría; 500 consentimientos, 24 versiones de modelos y 24 MiB de documentos; hasta 32 MiB de JSON para v7. Al excederlos falla sin truncar. El plan Free conserva sus límites y puede pausar por inactividad: no ofrece continuidad clínica garantizada. Permanece el aviso conocido de protección contra contraseñas filtradas desactivada; no se modifica el plan para resolverlo automáticamente.
