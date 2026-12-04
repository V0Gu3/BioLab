# PROBIOLAB · Expediente de evidencias de correcciones del Ciclo 9

**Estado:** informe final de evidencia al corte. **Fecha:** 3 de diciembre de 2026, Ciudad de México. **Origen:** `PROBIOLAB_Reporte_de_Pruebas_Ciclo9.pdf`, páginas 9 a 14. **Entorno observado:** espacio Pruebas de `https://probiolab.vercel.app/`.

Este expediente documenta las correcciones implementadas, las pruebas ejecutadas y lo observado en la aplicación publicada. Las capturas originales se conservan en `output/pdf/ciclo9/evidencias/`. El archivo vigente para entrega es `output/pdf/ciclo9/PROBIOLAB_Informe_de_Cierre_Ciclo9.pdf`: incluye el estado final de los ocho puntos, imágenes de evidencia y la excepción histórica de C9-04. Documenta el cierre técnico; no sustituye la aceptación formal del equipo de QA.

## Cierre acordado de C9-04 · 4 de diciembre de 2026

**C9-04 queda cerrado con excepción histórica explícita, por decisión del usuario.** La vista previa de evidencias nuevas respaldadas en Supabase Storage se comprobó en Pruebas. Permanecen 16 referencias históricas cuyos archivos originales no están disponibles; el usuario confirmó que no dispone de ellos. Esas referencias se conservan en los expedientes, pero sus imágenes no pueden recuperarse ni presentarse como vistas previas verificadas. La captura E3 documenta la indisponibilidad, no una recuperación. No se crearán archivos sustitutos ni se atribuirá contenido a evidencias ausentes.

Las secciones de cortes anteriores que siguen abajo conservan lo observado en esas fechas; este acuerdo es el estado vigente de C9-04.

## Cierre de C9-05 · 4 de diciembre de 2026

**C9-05 queda comprobado en los archivos PDF descargados del espacio Pruebas.** `OCP-261202-0001.pdf` contiene `COT-261202-0003` y `COT-261202-0002` tanto en la relación de cotizaciones de origen como en las partidas correspondientes. La OC también incluye `COT-261202-0004` porque agrupa otro pedido; esto no sustituye ni oculta las dos referencias del pedido `PI-261202-0002`. `REM-261202-0002` cita `COT-261202-0003` y `REM-261202-0003` cita `COT-261202-0002`. Se conservaron copias locales identificadas de los tres PDF en `output/pdf/ciclo9/evidencias/` y sus SHA-256 en el manifiesto. No se detectó otra corrección funcional pendiente en C9-05.

**Estado vigente del ciclo:** no quedan correcciones funcionales pendientes entre C9-01 y C9-08. La aceptación formal del ciclo por el equipo de QA no consta en este expediente y corresponde a ese equipo.

## Comprobaciones complementarias · 4 de diciembre de 2026

Esta sección actualiza los resultados posteriores al corte inicial. La cotización y el anticipo de prueba se registraron **solo en el espacio Pruebas**, con datos aislados de la operación.

| Punto | Comprobación nueva | Resultado |
| --- | --- | --- |
| C9-02 | Se publicó la corrección de estilos (`fea3f40`). Tras recargar la versión publicada, el perfil Desarrollo con permiso vio el enlace Auditoría y pudo abrir la bitácora. La cancelación `COT-261204-0001` mostró folio, motivo, responsable y fecha. | Función y acceso visibles comprobados en Pruebas. Las tres cotizaciones eliminadas del Ciclo 8 no se reconstruyen, conforme a la decisión de cierre de C8-04. |
| C9-03 | Se registró un anticipo ficticio de **MXN 1.00** para `PI-261123-0001`. El sistema confirmó pendiente **MXN 3,680.75** y, al reabrir el selector, mostró ese mismo importe; el otro pedido conservó **MXN 1,548.55**. | Actualización posterior al registro comprobada de extremo a extremo en Pruebas. |
| C9-04 | La vista previa de una evidencia nueva respaldada por Supabase abrió en Pruebas. Se detectaron **16 referencias históricas sin archivo** y el usuario confirmó que no dispone de los originales. | **Cerrado con excepción histórica aceptada por el usuario.** La función nueva está comprobada; los archivos ausentes no se recuperan. |
| C9-05 | La vista previa y el PDF descargado de `OCP-261202-0001` citan `COT-261202-0003` y `COT-261202-0002`; los PDF descargados de `REM-261202-0002` y `REM-261202-0003` citan respectivamente esas cotizaciones. | **Comprobado y cerrado funcionalmente** en los tres PDF descargados de Pruebas. |
| C9-06 | En la cotización ficticia `COT-261204-0001`, el botón de cancelar abrió el formulario propio. Enviarlo sin motivo mostró el error en el formulario y no canceló. Tras escribir el motivo, la cotización quedó Cancelada y auditada. | Flujo visual completo comprobado en Pruebas. |
| C9-07 | La vista previa PDF de `COT-261204-0001` mostró “COTIZACIÓN CANCELADA” y “CANCELADA · SIN VALIDEZ COMERCIAL”. Se descargó y leyó el archivo Excel de esa cotización; contiene el folio y la misma marca. | PDF y Excel cotejados. |
| C9-08 | Se observaron en Pruebas formas como “1 disponible”, “1 ud.”, “1 unidad autorizada” y “1 unidad reservada”, además de folios de remisión y recepción en Movimientos. Se corrigió una frase defectuosa en condiciones de pago y se comprobó la plantilla nueva en una cotización sin emitir. Auditoría muestra el folio comercial de la baja. Tras publicar `8edae52`, la interfaz mostró “Consulta de fuentes cambiarias” en lugar del identificador interno y “Perfiles con permiso de Auditoría” en la leyenda. | Textos y referencias corregidos y cotejados en la versión publicada. |

Las comprobaciones técnicas posteriores aprobaron **399 pruebas, sin fallas**, y `npm run build:public`. Los cambios se publicaron en `fea3f40` y `8edae52`. El Excel cotejado está en el Escritorio local como `cotizacion-COT-261204-0001.xlsx`; no contiene datos de operación real.

## Revisión posterior de cierre · 4 de diciembre de 2026

Esta revisión contrasta el informe del 3 de diciembre con la versión publicada después de integrar Supabase Storage (`488a0e4`). El PDF `PROBIOLAB_Expediente_Evidencias_Ciclo9_Revision_C9-08.pdf` representa ese corte anterior; el informe de cierre indicado arriba incorpora las comprobaciones posteriores.

| Punto | Resultado de la revisión | Estado para cierre |
| --- | --- | --- |
| C9-01 | La salida manual y la reserva se comprobaron en Pruebas con las capturas del expediente. | Corrección comprobada; falta la aceptación formal de QA. |
| C9-02 | La consulta permanente de bajas respondió y mostró folio, motivo, responsable y fecha. El ajuste de navegación se publicó, pero en la sesión actual de Pruebas con perfil Desarrollo no apareció el enlace a Auditoría. | **Pendiente:** comprobar y resolver el acceso visible para un perfil con permiso antes de cerrar. |
| C9-03 | El selector mostró los pendientes correctos de los dos pedidos reportados; la prueba automatizada cubre el tope del servidor. No se registró un anticipo en la comprobación visual. | Pendiente de prueba visual de registro y actualización posterior de la lista. |
| C9-04 | El 4 de diciembre se abrió en Pruebas la vista previa de `probiolab-logo-transparent.png` adjunta a `PI-261201-0009` y respaldada en Supabase. Las 16 referencias históricas sin archivo original siguen sin poder previsualizarse ni recuperarse con los datos disponibles. | **Cerrado con la excepción histórica indicada arriba.** |
| C9-05 | Se abrió la vista previa de `OCP-261202-0001`: cita `COT-261202-0003` y `COT-261202-0002`. Las vistas previas `REM-261202-0002` y `REM-261202-0003` citan respectivamente esas cotizaciones. | Comprobado en las vistas previas publicadas; no se cotejaron archivos descargados. |
| C9-06 | El formulario y la validación de motivo vacío están cubiertos por la prueba automatizada. No hay comprobación visual nueva del formulario en Pruebas. | Pendiente de comprobación visual sin cancelar un registro vigente de operación. |
| C9-07 | La marca de cancelación en el PDF publicado se comprobó visualmente. La prueba automatizada cubre el Excel; no se obtuvo cotejo visual de un archivo Excel descargado. | PDF comprobado; Excel pendiente de cotejo visual. |
| C9-08 | Los cambios están publicados y en Seguimiento se observaron formas correctas como “1 unidad autorizada” y “1 unidad reservada”. Falta cotejo visual de los demás textos y referencias reportados, incluido Auditoría. | Validación visual parcial; pendiente de revisión completa. |

No se registraron operaciones ni cancelaciones durante esta revisión. C8-04 permanece cerrado con el alcance acordado: no recuperar las cotizaciones ya eliminadas.

## Resultado al corte del 3 de diciembre

| Punto | Corrección y evidencia | Conclusión al corte |
| --- | --- | --- |
| C9-01 | La salida manual respeta la existencia comprometida; `tests/c9-manual-movement-reservations.test.js`. Capturas de `PI-261130-0001` y producto `2239955`. | **Comprobado en Pruebas:** salida, traspaso y merma bloqueados con 1 ud. física, 1 ud. comprometida y 0 uds. libres. El intento de continuar con la salida fue rechazado; inventario y pedido permanecieron disponibles para la remisión formal. |
| C9-02 | Servicio y consulta del historial permanente de cotizaciones; `tests/audit.test.js`. Captura de `COT-261202-0001` en Auditoría de Pruebas. | **Comprobado en Pruebas:** el servidor devolvió una baja y el filtro por folio mostró la cancelación, el motivo, el responsable y la fecha. Se corrigió en código local la navegación de Auditoría en Pruebas; falta publicar ese ajuste de menú. |
| C9-03 | Pendiente vigente en el selector de anticipos. Capturas de `PI-261123-0001` y `PI-261109-0002`. | Comprobado visualmente: MXN 3,681.75 y MXN 1,548.55. No se registró anticipo. |
| C9-04 | Vista previa de evidencias; `tests/c9-evidence-preview.test.js`. | La prueba automatizada pasó, pero el archivo histórico `QA-C8-evidencia-incidencia.png` no abrió en la sesión publicada: se mostró un aviso de archivo no disponible en este equipo. **Validación del caso histórico pendiente.** |
| C9-05 | Origen de ambas cotizaciones en los documentos de `PI-261202-0002`; `tests/c9-multi-quotation-documents.test.js`. | Comprobado visualmente en el pedido: `COT-261202-0003` en USD y `COT-261202-0002` en MXN. No se descargaron ni cotejaron la OC y la remisión en esta sesión. |
| C9-06 | Formulario de cancelación y motivo obligatorio; `tests/c9-quotation-cancellation.test.js`. | Prueba automatizada aprobada. Sin caso visual nuevo en Pruebas. |
| C9-07 | Marca de cancelación en documentos; `tests/c9-quotation-cancellation.test.js`. | Comprobado visualmente en la vista previa PDF de `COT-261202-0001`: “CANCELADA · SIN VALIDEZ COMERCIAL”. Excel no se cotejó visualmente en esta sesión. |
| C9-08 | Textos, plurales y referencias; `tests/c8-text-presentation.test.js`, `tests/audit.test.js` y `tests/c8-cancelled-money.test.js`. | **Corregido en código local:** concordancia de unidades y avisos; folios comerciales en Movimientos y Auditoría en lugar de identificadores técnicos. Las formas vistas antes en la aplicación publicada aún requieren cotejo después de publicar esta revisión. |

## Decisión de cierre de C8-04

El reporte de QA marcó C8-04 como “Sigue” porque el registro permanente de bajas no respondía y aludía a tres cotizaciones eliminadas: `COT-261123-0004`, `COT-261128-0003` y `COT-261201-0012`. El servicio del historial se corrigió en C9-02. **Por decisión expresa del usuario, las tres cotizaciones ya eliminadas no se recuperarán ni reconstruirán. C8-04 queda cerrado con ese alcance.** No se atribuye autoría ni se inventan eventos históricos ausentes.

## Evidencia visual incorporada

### C1-A a C1-C · C9-01 · Salida manual y reserva

El pedido `PI-261130-0001` conserva una unidad del producto `2239955` reservada para entrega. En el Almacén 01 había 1 unidad física y 0 libres para una salida manual. Los formularios de salida, traspaso y merma mostraron ese bloqueo. Al intentar continuar con la salida, el sistema rechazó la operación antes de solicitar el respaldo; Movimientos siguió en 105 registros, el inventario conservó 1 unidad y el pedido siguió mostrando “Generar remisión”. No se registró una salida ni una remisión durante esta comprobación. Las capturas completas se guardan como `C9-01-*.png`.

### C2-A · C9-02 · Historial permanente de bajas

En Auditoría del espacio Pruebas, el historial permanente informó **1 baja verificada en el servidor**. La búsqueda de `COT-261202-0001` mostró “Cotización cancelada”, motivo “QA C9 prueba de baja”, responsable “Administrador PROBIOLAB · USR-003” y fecha 2 de diciembre de 2026. La captura original es `C9-02-auditoria-permanente-pruebas.png`. La navegación directa a Auditoría estaba oculta en Pruebas pese a contar con permiso; el ajuste del menú se verificó con pruebas locales y queda por publicar. Esta evidencia no implica recuperar los tres folios históricos del Ciclo 8.

### E1 y E2 · C9-03 · Pendientes de pedidos

En el formulario “Registrar anticipo” del cliente Escuela Superior, el selector muestra `PI-261123-0001 · pendiente MXN 3,681.75` y `PI-261109-0002 · pendiente MXN 1,548.55`. Las capturas se tomaron antes de guardar y no modificaron saldos.

### E3 · C9-04 · Límite observado en archivo histórico

Al previsualizar `QA-C8-evidencia-incidencia.png` desde `PI-261109-0002`, la aplicación presentó: “La evidencia está registrada, pero el archivo no está disponible en este equipo. Consúltalo en el equipo donde se adjuntó”. Esta imagen **documenta el límite**, no una vista previa exitosa.

### E4 y E5 · C9-05 · Dos cotizaciones en un pedido

La vista previa de `PI-261202-0002` muestra ambas cotizaciones de origen. Las partidas citan por separado `COT-261202-0003` para USD y `COT-261202-0002` para MXN.

### E6 · C9-07 · PDF cancelado

La vista previa de `COT-261202-0001` muestra el título “COTIZACIÓN CANCELADA” y la franja roja “CANCELADA · SIN VALIDEZ COMERCIAL”.

### C9-08 · Plurales y referencias comprensibles

Se corrigieron en el código local los contadores de pedidos, propuestas y recepciones pendientes; las unidades autorizadas, reservadas, disponibles, vigentes y canceladas; y textos con “aceptada(s)” o “recepción(es)”. Las pruebas confirman “1 disponible” en Conteos, “1 unidad autorizada · 1 unidad reservada” en Seguimiento y “1 unidad disponible de 2 solicitadas” en la entrega parcial. Movimientos conserva los identificadores internos para sus vínculos, pero muestra el folio comercial de recepción o remisión. Auditoría omite `RECEIPT-…`, `DELIVERY-…`, `quotation-cancelled:…` y `QUOTATION:…` de las referencias visibles y mantiene la etiqueta legible “Cambio de usuario de sesión”. El PDF del pedido ya usa “Cantidad original: 3 unidades; cantidad cancelada: 1 unidad”. **La captura C2-A es anterior a esta corrección y todavía muestra `QUOTATION:…`; falta una captura posterior a la publicación para sustituirla.**

## Verificación técnica

El 3 de diciembre de 2026 se ejecutó `npm test` sobre el código local: **394 pruebas aprobadas, 0 fallidas, 0 omitidas**. `npm run build:public` terminó con código 0. Los registros completos se conservan en `output/pdf/ciclo9/pruebas-finales.txt` y `output/pdf/ciclo9/compilacion-final.txt`. El pase técnico no resuelve por sí solo los resultados visuales pendientes descritos arriba.

## Alcance y próximos contrastes de QA al 3 de diciembre

1. C9-02: publicar el ajuste de navegación que muestra Auditoría en Pruebas a los perfiles con permiso. No recuperar los tres folios del Ciclo 8.
2. C9-04: verificar la disponibilidad del archivo original de `QA-C8-evidencia-incidencia.png` y repetir la vista previa en otro equipo o con un adjunto nuevo respaldado.
3. C9-05: cotejar las dos referencias también en OC y remisión descargadas.
4. C9-06: validar el formulario con una cotización de prueba vigente.
5. C9-07: cotejar la marca de cancelación en Excel descargado.
6. C9-08: publicar esta revisión y cotejar en Pruebas los plurales y folios comerciales en Conteos, Seguimiento, Movimientos, Auditoría y el PDF de `PI-261123-0001`.

## Archivos de respaldo

El índice con SHA-256 de las capturas, los registros de pruebas y el PDF se encuentra en `output/pdf/ciclo9/MANIFIESTO_SHA256.txt`.
