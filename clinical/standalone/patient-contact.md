# Domicilio, DNI/NIE y citas de una hora

El alta y la ficha permiten guardar domicilio y DNI/NIE como datos opcionales. Se conservan con las revisiones del paciente y en las copias cifradas. No se incluyen en el listado de pacientes ni en la dirección de las pestañas. El domicilio admite hasta 500 caracteres. El identificador se guarda en mayúsculas, sin espacios o guiones, con entre 3 y 20 letras o números cuando se proporciona; no se presenta esa comprobación como una verificación de identidad.

La ampliación de [historia clínica](clinical-record-details.md) exige fecha de nacimiento y DNI/NIE para las nuevas altas clínicas. El domicilio sigue siendo opcional y las fichas anteriores conservan la compatibilidad descrita aquí.

La interfaz programa las citas nuevas y los cambios de hora con 60 minutos, usando ese valor en la petición de guardado. La duración deja de ser un campo editable. Las citas anteriores conservan su duración al consultarlas o cancelarlas, y la cancelación mantiene su intervalo en el historial. Al reprogramarlas se usa una hora y se comprueba el solapamiento completo. El protocolo anterior del servidor se conserva para compatibilidad con los registros y las versiones anteriores.

## Actualización

1. Aplicar la migración `patient_contact_fields` incluida en esta revisión: el esquema reconstruible pasa a 20 migraciones. Sustituye cuatro funciones de identificación/guardado; no reescribe fichas ni añade permisos o llamadas públicas.
2. Construir y subir el paquete público del acceso independiente. Cerrar las pestañas anteriores después de guardar y abrir la versión nueva. La configuración privada y los modelos originales ya instalados se conservan.
3. Las fichas anteriores pueden carecer de los campos nuevos. Al actualizar otro dato, los valores de domicilio/DNI ya guardados se conservan. Se admite su borrado explícito dejándolos vacíos.

## Copias y recuperación

Se mantiene la lectura de las copias anteriores v1–v7. Los campos nuevos son adiciones opcionales al contenido de la ficha clínica; se conserva el historial mixto de versiones anteriores y nuevas. Para restaurar una copia que los contenga, utilizar el código y el esquema de esta revisión o de una posterior compatible, no un checkout anterior que desconozca los campos. Conservar con la copia la referencia de la versión utilizada y las instrucciones de recuperación vigentes.

La restauración del servicio sigue realizándose en un destino separado, autorizado y vacío. La importación clínica requiere autorización administrativa explícita y arranca suspendida hasta su verificación. La actualización no restaura ni modifica datos del proyecto habitual durante las pruebas.
