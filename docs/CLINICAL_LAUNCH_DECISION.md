# Puesta en marcha · procedimiento para revisar

Este documento describe el procedimiento técnico. Las decisiones del responsable y la evidencia operativa concreta se conservan en el registro privado del despliegue, fuera del repositorio público. La habilitación técnica no certifica cumplimiento ni aprueba por sí sola las condiciones del tratamiento.

## Condiciones del tratamiento

Identificar los contratos aplicables al proveedor de datos, alojamiento y custodia; documentar datos sensibles, transferencias, continuidad, información al paciente y derechos. Los DPA estándar no se convierten en una compra genérica de protección de datos. El responsable puede gestionar directamente estas obligaciones, sin contratar una asesoría como requisito universal. Véase [la revisión documental](CLINICAL_PROVIDER_REVIEW.md).

## Copias y transición

Antes de separar las pruebas, verificar que el conjunto es ficticio y conservar una copia cifrada actual que incluya documentos posteriores. Revisar los recuentos y conservar cuenta, contraseña y MFA. La demo y el destino de recuperación quedan fuera de la operación.

La migración administrativa bloquea la admisión, comprueba los recuentos revisados, archiva íntegramente las once colecciones y verifica su igualdad antes de retirar sus filas activas. La activación exige conjunto clínico vacío y referencia de decisión. Todos los pasos son atómicos y una auditoría fallida revierte el conjunto. El archivo administrativo permanece en el mismo proveedor y no acredita una copia externa.

El procedimiento de copias sigue siendo manual: cifrar tras jornadas con cambios, verificar desde el destino, conservar una segunda copia independiente y separar la frase. La restauración se ensaya en un destino aislado vacío, sin sobreescribir la base habitual ni otro destino ocupado. Véanse [la rutina](CLINICAL_BACKUP_OPERATIONS.md) y [el control técnico](../clinical/CLINICAL_ACTIVATION.md).

## Consentimientos

Conservar las versiones ya firmadas y su evidencia. Los textos pendientes de revisión siguen bloqueados para firma en modo clínico. Una revisión crea una versión nueva sin corregir silenciosamente documentos anteriores. El nuevo flujo recupera el formato original y mantiene los lectores históricos; no certifica la adecuación clínica o jurídica de los modelos.
