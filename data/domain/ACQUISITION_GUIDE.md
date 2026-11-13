# AXYRON ATOMIC — guía operativa de adquisición del corpus

Estado: **PROCEDIMIENTO PREPARADO; NINGUNA FUENTE APROBADA NI ADQUIRIDA**.

Esta guía evita convertir una descarga pública en una autorización de entrenamiento. La lista de `candidate_sources` de `sources.registry.json` es solo una cola de revisión; no habilita ingestión automática.

## 1. Bloqueo legal antes de descargar o incorporar

Para cada dataset o repositorio, registrar en una ficha de revisión:

- Identificador de fuente y URL canónica.
- Revisión inmutable: commit Git, tag, snapshot/revision de Hugging Face o fecha y SHA-256 del archivo oficial.
- Texto exacto de licencia y URL de su texto legal.
- Confirmación documentada de que el uso previsto permite entrenamiento y uso comercial, si corresponde.
- Obligaciones aplicables a redistribución de pesos, extractos, atribución, avisos, share-alike y datos de terceros.
- Evidencia independiente que respalde la autorización. No copiar el nombre de la licencia en `authorization`.
- Persona/fecha de revisión y decisión: `APPROVED`, `REJECTED` o `NEEDS_REVIEW`.

Si la licencia varía por archivo, ejemplo o registro, la aprobación debe existir a ese nivel. Una licencia del repositorio raíz no se propaga automáticamente a archivos de terceros.

## 2. Prioridad de adquisición por dominio

| Dominio | Candidato | Condición de admisión |
|---|---|---|
| `software_engineering` | Ejemplos de documentación Python | Limitarse al alcance dual PSF-2.0/0BSD documentado; fijar commit y revisar avisos por archivo |
| `cybersecurity_defensive` | CISA KEV | Descargar solo el JSON oficial; comprobar términos vigentes, conservar CVE y referencias; usarlo como metadatos defensivos, no como corpus completo |
| `cybersecurity_defensive` | `mvd001/cyberset` | No descargar en bloque; resolver licencia upstream registro por registro y excluir GPL/unknown/no verificable |
| `reasoning` | GSM8K | Fijar revisión y MIT; mantener benchmark/evaluación separado; reconocer que cubre principalmente matemáticas escolares |

No añadir fuentes adicionales ni marcar una fuente como aprobada solo porque el dataset sea accesible públicamente.

## 3. Contrato JSONL de entrenamiento

Una fila por documento. Todos los campos deben ser valores verificables:

```json
{
  "id": "source-revision-record-id",
  "text": "Contenido autorizado y normalizado",
  "source": "dataset o repositorio",
  "license": "identificador exacto de licencia",
  "provenance": "URL + revisión inmutable + ruta/ID de registro",
  "authorization": "https://referencia-independiente-a-la-evidencia",
  "domain": "software_engineering",
  "group_id": "identificador-del-grupo-de-origen"
}
```

- `domain` debe ser exactamente uno de: `software_engineering`, `cybersecurity_defensive`, `reasoning`.
- `group_id` debe agrupar documentos derivados de la misma conversación, proyecto, repositorio o fuente relacionada cuando separarlos pudiera filtrar contenido entre train/validation/test.
- No usar `group_id` para agrupar todo el dataset: debe representar una unidad real de dependencia.
- Mantener la atribución y los avisos exigidos por la licencia en metadatos laterales o en el registro de procedencia.

## 4. Normalización y controles antes de entrenamiento

1. Convertir únicamente registros aprobados a UTF-8 JSONL, una fila por línea.
2. Preservar el identificador upstream y construir IDs estables con fuente + revisión + registro.
3. No fabricar autorizaciones, licencias, procedencia, dominios ni textos faltantes.
4. Normalizar saltos de línea sin reescribir el significado del contenido.
5. Excluir credenciales, claves, tokens, datos personales, información privada y registros con procedencia dudosa.
6. Deduplicar por ID y texto normalizado; rechazar colisiones, no escoger silenciosamente una copia.
7. Comprobar balance por dominio y revisar manualmente muestras representativas.
8. Crear una suite de evaluación separada; no reciclar filas del corpus ni usar respuestas de benchmark en entrenamiento.
9. Calcular y conservar SHA-256 de archivos fuente, JSONL final y manifiesto.
10. Solo entonces copiar los dos archivos finales a Google Drive:
   - `MyDrive/axyron_atomic_domain_v1/input/axyron_domain_corpus.jsonl`
   - `MyDrive/axyron_atomic_domain_v1/input/axyron_domain_eval.jsonl`

## 5. Umbrales y preflight de entrenamiento

- Corpus: mínimo 1.000 documentos, mínimo 100 por cada dominio.
- Cada documento: al menos 80 caracteres después de normalizar.
- Suite de evaluación: mínimo 150 casos, mínimo 50 por dominio.
- IDs y contenido exacto sin solapamiento entre entrenamiento y evaluación.
- Metadatos completos y autorización con referencia independiente.
- Cualquier fallo bloquea la ingestión y el entrenamiento; no reducir umbrales para hacer pasar una corrida.

## 6. Estado real

| Entregable | Estado |
|---|---|
| Contrato de datos y dominios canónicos | Definido |
| Registro de candidatos | Identificado; ninguno aprobado |
| Procedimiento de revisión legal | Documentado aquí |
| Descarga/adquisición de fuentes | Pendiente |
| Corpus JSONL real auditado | Pendiente |
| Suite JSONL de evaluación auditada | Pendiente |
| Entrenamiento, evaluación y publicación | Bloqueados hasta completar entradas y ejecución |

La guía es un procedimiento, no una certificación legal. La aprobación de derechos debe basarse en evidencia real y revisión humana.
