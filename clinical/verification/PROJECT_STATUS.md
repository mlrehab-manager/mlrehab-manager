# Estado del código y verificación

## Organización táctil de citas y aprobación de modelos

La semana ofrece **Organizar citas**: cambiar fecha/hora, elegir un hueco incluso en otra semana y cancelar con confirmación conservando el historial. Reutiliza el guardado con revisión y control de solapamientos, mantiene paciente/duración/tipo, bloquea reorganización con borradores remotos y limpia el cuadro al salir. Las citas realizadas permanecen en lectura. La semana completa sigue cabiendo en los tamaños de iPad comprobados.

La aprobación de cada modelo original se configura en privado con su huella exacta y referencia de decisión. No se convierte una revisión pendiente en aprobación automática ni se modifica un PDF firmado. Una sustitución del maestro invalida la aprobación anterior. Acceso incluye una guía descargable de contratos/proveedores con ficha de decisión; los datos profesionales solo se rellenan en el despliegue privado.

Verificación de esta ampliación: batería completa de 118 recorridos de interfaz correcta y un caso adicional de citas realizadas en lectura; tres pruebas nuevas de configuración de aprobación, seis de recuperación y compilación/verificación del Worker privado correctas. La CI comprueba también los perfiles WebKit; no se confunde su resultado con una prueba en hardware real.

El repositorio contiene una interfaz privada con agenda semanal, fichas y citas en pestañas, historias, sesiones, catálogo, copias cifradas y gestión documental. La demo pública permanece separada. Los nuevos consentimientos recuperan el formato original v1 con anexo y perfil profesional fijo; la lectura y recuperación v2 se conserva para documentos ya firmados. Los maestros originales y el perfil real no forman parte del repositorio público.

El esquema contiene dieciocho migraciones. La transición administrativa preserva y verifica las once colecciones ficticias antes de abrir un conjunto clínico vacío. No tiene permisos cliente. El registro privado de despliegue conserva estados de cuentas, recuentos, referencias y huellas operativas; este documento describe el código y sus pruebas, sin divulgar esos datos o enlaces privados.

Validación local del cambio:

- 92 casos SQL/PDF/permisos, incluidos conservación/restauración exactas, rechazo de clientes/recuentos cambiados, alta clínica y reversión completa ante fallo de auditoría.
- 6 comprobaciones de recuperación y compilación del Worker privado, incluidos PDF de privacidad y maestros originales, separación de rutas/backends y cabeceras sin caché.
- Formato y comprobación del diff correctos.
- La batería de interfaz completó 110 casos; un cierre de contexto agotó tiempo después de pasar sus aserciones. El mismo caso pasó con traza y en tres repeticiones. Los recorridos de alta clínica y consentimientos afectados también pasaron.
- Consultar los checks de la PR 9 para el commit exacto y los perfiles WebKit iPad/Mac. Las pruebas de motor no sustituyen comprobar el dispositivo real.

La firma de modelos pendientes está bloqueada en modo clínico. La habilitación técnica no certifica cumplimiento o adecuación de proveedores/custodia. El archivo administrativo de pruebas no sustituye una copia externa. Véanse [el procedimiento y los límites](../CLINICAL_ACTIVATION.md), [los consentimientos](../access/CONSENTS.md) y [las copias](../backups/README.md).
