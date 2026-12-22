# Identificación, plan, alta y detalles de las sesiones

La ficha incorpora sexo, plan de tratamiento y alta clínica con fecha y resumen. El alta clínica es un registro asistencial y no archiva automáticamente la ficha. Fecha de nacimiento y DNI/NIE dejan de llevar «opcional» y son obligatorios al crear un paciente desde la interfaz clínica. Las fichas anteriores pueden seguir editándose aunque carezcan de esos datos; no se completan por suposición. El sexo se deja sin registrar hasta que se indique.

Cada sesión muestra la fecha y hora del servicio, el profesional y, tras guardar, la fecha de registro. La identidad de la cuenta y las fechas ya se conservaban en el servidor. El guardado nuevo añade una copia del nombre y colegiado de la configuración privada; el cliente no puede enviar otro autor y las ediciones posteriores conservan esa identificación. Las sesiones antiguas mantienen su identidad de cuenta y muestran el perfil actual como referencia hasta su primer guardado con esta versión.

Junto a Tratamiento pasivo, «Registro de EPI y punción seca» permite anotar para cada técnica zona, parámetros y número de agujas. «Incidencias de la sesión» es un campo separado. Se dejan vacíos hasta que el profesional los complete: no se sugieren dosis ni se presupone que una técnica se haya realizado. Los campos participan en guardar y cerrar, detección de borradores y limpieza al cerrar sesión.

## Actualización y compatibilidad

Aplicar `20261222094649_clinical_record_details.sql` antes de instalar el paquete público. El esquema reconstruible pasa a 24 migraciones. Se mantienen los protocolos anteriores para los clientes ya abiertos; no se reescriben los contenidos ni las versiones previas. Antes de subir el paquete, guardar y cerrar las pestañas de trabajo y abrir la versión nueva después de la carga.

La ampliación mantiene propietario, admisión, AAL2, sesión vigente, revisión esperada, auditoría y rechazo de fichas archivadas o citas canceladas. Los nuevos puntos públicos son invoker y no conceden acceso directo a tablas ni a los auxiliares de validación. Cada guardado de sesión produce una única revisión con todos sus campos en la misma transacción.

## Copias y pruebas

Se mantienen los formatos de copia v1–v8. Las identidades y notas nuevas son adiciones opcionales; los detalles de sesión también son opcionales en las colecciones que existen desde v5. El lector conserva las versiones antiguas sin inventar campos. Para recuperar los nuevos detalles se utiliza esta revisión o una posterior compatible, incluyendo el esquema y el código de restauración actualizados.

Las pruebas con datos sintéticos comprueban actualización sin alterar historias anteriores, identificación obligatoria en altas nuevas, edición de fichas antiguas, permisos y conflictos, autor asignado por el servidor, compatibilidad de escrituras antiguas y recuperación tanto en la copia cifrada como en un servicio aislado. La prueba de interfaz guarda, cierra y vuelve a abrir ficha y sesión con todos los campos nuevos.
