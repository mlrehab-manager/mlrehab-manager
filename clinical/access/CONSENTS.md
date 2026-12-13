# Consentimientos propios en iPad

En una ficha o pestaña de cita, guarda primero los cambios y pulsa **Consentimientos**. Elige un modelo, completa el diagnóstico; el nombre del fisioterapeuta y su número de colegiado aparecen automáticamente y en solo lectura según el perfil de la consulta. Si firma un representante, completa su nombre y DNI. La identidad del paciente procede de la ficha y vuelve a comprobarse en el servidor al guardar.

**Mostrar documento para firmar** congela esos datos y presenta todas las páginas originales más un anexo. Las páginas se recorren con Anterior/Siguiente. El paciente o representante y el profesional firman en espacios separados con dedo o Apple Pencil. Se confirma la oportunidad de leer el documento completo y resolver dudas, y se pulsa **Firmar y archivar**. La aplicación espera el registro y verifica la evidencia antes de mostrarlo como archivado. El profesional debe supervisar la entrega del iPad; Acceso guiado ayuda a restringir el dispositivo. Esta vista no sustituye un modo quiosco ni controla las demás pestañas de Safari.

El archivo permite volver a mostrar el documento, descargar su PDF y registrar una revocación. Esta conserva íntegros los datos y firmas originales y permite descargar también el original sin el anexo de revocación. La retirada se registra a solicitud del paciente/representante, sin inventar una nueva firma. La firma manuscrita dibujada no se presenta como firma cualificada ni como reconocimiento biométrico.

Una petición de firma tiene identificador estable: si se pierde la confirmación, **Reintentar archivo** conserva exactamente datos y firmas. Los cambios requieren volver a preparar el documento y firmar de nuevo. Los borradores e inserciones pendientes bloquean copias incompletas; salir o perder la sesión cierra y limpia la pantalla. No hay sesiones o documentos en localStorage, sessionStorage o IndexedDB, ni nombres/IDs en la URL o título.

Los seis PDF originales se conservan exclusivamente en el repositorio del Site privado, con acceso solo del titular. El repositorio público contiene código y modelos sintéticos de pruebas. Los maestros utilizados se guardan una vez por propietario en la base privada y se incluyen con datos, firmas y revocaciones en la copia cifrada v7. No se usan buckets públicos ni URLs firmadas persistentes.

El titular eligió conservar los originales y dejar pendientes de revisión la frase sobre investigación de todos los modelos y la referencia a acupuntura del modelo de manipulación. La interfaz y el servidor impiden firmar modelos pendientes en modo clínico. La cuenta sigue en `test`; esta entrega no activa historias reales. Revisar un documento requerirá una versión nueva que conserve las versiones ya firmadas.

La fuente Noto Sans se incluye con su licencia OFL y soporta los alfabetos que contiene. La preparación rechaza caracteres que la fuente no puede representar, antes de recoger firmas, para no generar PDFs con texto perdido. Los textos largos se conservan íntegros en el anexo; el espacio original muestra «Véase anexo». Electroterapia remite sus firmas al anexo porque el espacio original es demasiado pequeño.

Ver los [límites de copia y recuperación](../backups/README.md).

El perfil se configura al compilar mediante `MLREHAB_CLINICIAN_NAME` y `MLREHAB_CLINICIAN_REGISTRATION`; los datos profesionales reales se mantienen en la configuración del Site privado. Las pruebas locales usan un perfil sintético. Se aplica a nuevos consentimientos: la lectura de un documento archivado utiliza su evidencia congelada.
