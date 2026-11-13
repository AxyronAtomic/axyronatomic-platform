# AXYRON ATOMIC — corpus de dominio real

Este directorio es la entrada canónica para el corpus real de entrenamiento. No contiene datos sintéticos ni se debe rellenar con ejemplos inventados para hacer pasar una validación.

## Objetivos de dominio

- Ingeniería de software: diseño, implementación, depuración, pruebas, arquitectura, sistemas y documentación técnica.
- Ciberseguridad defensiva: secure coding, análisis de vulnerabilidades, hardening, auditoría, respuesta a incidentes y detección.
- Razonamiento avanzado: problemas técnicos con solución verificable, explicación de supuestos y evidencia.

## Archivo de entrada

Crear `data/domain/axyron_domain_corpus.jsonl`, una fila JSON por documento:

```json
{
  "id": "identificador-unico-estable",
  "text": "Contenido autorizado del documento",
  "source": "nombre-del-dataset-o-repositorio",
  "license": "identificador-exacto-de-la-licencia",
  "provenance": "URL-o-identificador-de-la-versión-y-el-registro-de-origen",
  "authorization": "https://.../independent-permission-evidence",
  "domain": "software_engineering",
  "group_id": "grupo-de-origen-relacionado"
}
```

Todos los campos son obligatorios. `domain` debe ser exactamente `software_engineering`, `cybersecurity_defensive` o `reasoning`; `group_id` debe identificar la unidad de origen relacionada y se usa para mantenerla en un único split. `domain` debe ser exactamente `software_engineering`, `cybersecurity_defensive` o `reasoning`; `group_id` debe identificar la unidad de origen relacionada y se usa para mantenerla en un único split. `authorization` debe ser una referencia verificable independiente de la etiqueta de licencia. El validador nativo rechaza valores genéricos como `public`, `MIT` o `Apache` usados como autorización.

## Reglas de admisión

1. Admitir solo datos cuya licencia permita el uso previsto para entrenamiento y redistribución de los artefactos derivados; revisar obligaciones de atribución, compartir-igual, restricciones y excepciones.
2. Registrar dataset, versión, URL, fecha de adquisición, licencia exacta y referencia a la evidencia de derechos.
3. No incorporar credenciales, claves, tokens, datos personales, información privada, dumps, exploits con payloads operativos no necesarios ni material de procedencia incierta.
4. Mantener documentos relacionados bajo el mismo `group_id` cuando se requiera evitar fuga entre train/validation/test.
5. No modificar ni eliminar el fixture histórico de `data/test/`.
6. No considerar el corpus listo hasta completar auditoría de licencias, deduplicación, inspección de secretos/PII, balance por dominio, calidad y manifiesto criptográfico.

## Estado inicial

La estructura y el contrato de datos están definidos. El corpus real no se considera preparado hasta que los archivos de origen autorizados se incorporen y pasen las validaciones. No se debe convertir este estado en un porcentaje de datos completados sin evidencia.

## Canonical evaluation domain keys

Use exactly these values in evaluation rows and source metadata: `software_engineering`, `cybersecurity_defensive`, and `reasoning`. The third key is named `reasoning` in `atomic_native.evaluate.DOMAINS`; descriptive prose may call it advanced reasoning, but JSON records must use the canonical key.
## Procedimiento de adquisición

Consulta [`ACQUISITION_GUIDE.md`](./ACQUISITION_GUIDE.md) para el flujo de revisión de derechos, procedencia, normalización, deduplicación, balance por dominio y preparación del bundle de entrenamiento en OnlineGPU. Los candidatos del registro no están aprobados automáticamente; actualmente no se declara corpus real adquirido.
