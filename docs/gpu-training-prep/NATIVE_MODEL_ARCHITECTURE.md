# Native Model Architecture

Implementación en `training/native/atomic_native/torch_model.py` y `config.py`. Los valores por defecto preservan el comportamiento v1 (embeddings aprendidos, LayerNorm, GELU, MHA) para no romper checkpoints ni tests históricos. Las capacidades nuevas son opt-in mediante configuración.

## 1. Configuración

| Campo | Valores | Default v1 | Uso |
|---|---|---|---|
| `position_encoding` | `learned`, `rope` | `learned` | Posición absoluta o rotatoria |
| `max_context_length` | entero | `None` | Capacidad declarada; no implica calidad real |
| `rope_theta` | float | `10000.0` | Base de frecuencias |
| `rope_scaling_type` | `none`, `linear`, `ntk`, `dynamic` | `none` | Extensión de contexto |
| `rope_scaling_factor` | float > 0 | `1.0` | Factor de extensión |
| `norm_type` | `layernorm`, `rmsnorm` | `layernorm` | Normalización |
| `mlp_type` | `gelu`, `swiglu` | `gelu` | Feed-forward |
| `n_kv_heads` | entero, divide `n_heads` | `None` (= `n_heads`) | GQA |
| `tie_embeddings` | bool | `False` | Compartir embedding de entrada/salida |
| `init_std` | float > 0 | `0.02` | Inicialización normal |
| `context_length` | entero | requerido | Longitud de entrenamiento |

`effective_max_context_length` devuelve `max_context_length` si existe; si no, `context_length`. `effective_n_kv_heads` devuelve `n_kv_heads` o `n_heads`. `head_dim = d_model // n_heads`.

## 2. Componentes

### RMSNorm
`x * rsqrt(mean(x^2) + eps) * weight`. Sin centrado, sin bias. Equivalente funcional a LayerNorm para el objetivo.

### RoPE
- Frecuencias `theta_i = rope_theta^(-2i/head_dim)`.
- `linear`: posiciones escaladas por `1/factor`.
- `ntk`: `rope_theta` elevado a `head_dim/(head_dim-2)` y ajustado por factor.
- `dynamic`: mismo esquema NTK aplicado de forma determinista a la longitud actual.
- Se aplica a `q` y `k` por cabeza; soporta offset para KV cache.

### Atención causal
- Proyecciones `q`, `k`, `v` con GQA (`n_kv_heads` menor que `n_heads`).
- Backend solicitado/real/efectivo reportado; `sdpa` usa el kernel disponible de PyTorch, `math` implementa la atención manual.
- Máscara causal explícita cuando hay KV cache y offset, para no depender de alineación implícita.
- `forward_with_cache` devuelve logits y caché `(k, v)` por capa.

### MLP
- `gelu`: `Linear → GELU → Linear` en `nn.Sequential` (compatible con `growth.py`, que usa `ff[2]`).
- `swiglu`: `w1(x) * silu(w3(x)) → w2`, con `d_ff` como dimensión intermedia declarada.

### Decoder
- Embedding de token; embeddings de posición solo si `position_encoding=learned`.
- `n_layers` bloques pre-norm con residual.
- Gradient checkpointing opcional por bloque.
- Cabeza de salida; si `tie_embeddings`, reutiliza la matriz de embedding.
- `generate` usa KV cache y muestreo temperature/top-k/top-p.

## 3. Conteo de parámetros

`AtomicModelConfig.parameter_count()` calcula analíticamente:
- embedding de tokens `V*d`;
- posición aprendida `T*d` si aplica;
- por capa: atenciones `d*(n_heads+n_kv_heads*2)*head_dim`, proyección `o`, normas, MLP `gelu` (`2*d*d_ff`) o `swiglu` (`3*d*d_ff`);
- norma final y cabeza (omitida si hay tying).

La fórmula se contrastó contra `model.parameter_count()` para siete variantes y para todos los presets.

## 4. Presets

Generados en `scaling.py`. Usan RoPE dinámico, RMSNorm, SwiGLU, GQA con 8 KV heads, embeddings atados, vocabulario de producción 65.536, contexto de entrenamiento 8.192 y contexto declarado 125.000.

| Preset | Parámetros reales | Precisión | Bloqueado |
|---|---:|---|---|
| smoke_test | 623.232 | fp32 | no |
| small_model | 128.994.048 | bf16 | no |
| 1B | 1.002.539.008 | bf16 | no |
| 3B | 3.020.073.984 | bf16 | no |
| 7B | 7.046.696.960 | bf16 | no |
| 14B | 14.019.875.840 | bf16 | no |
| 32B | 32.017.963.008 | bf16 | no |
| 70B | 69.995.864.064 | bf16 | no |
| 120B | 119.967.261.696 | bf16 | no |
| 250B | 249.572.438.016 | bf16 | **sí** |

## 5. Datos y tokenizer en el trainer

- `train_from_manifest` usa streaming por defecto. Con `atomic-compact-corpus-manifest-v2` verifica progresivamente el manifiesto sin textos y consume `train.jsonl`/`validation.jsonl` verificados con SHA-256; exige tokenizer preentrenado. El formato v1 con textos queda como compatibilidad legacy para fixtures pequeños. El test split no se pasa al trainer.
- Cada ventana es `(x, y)` de longitud `context_length`; no se construye un tensor con todo el corpus.
- El checkpoint incluye `dataset_state` (`source_fingerprint`, `windows_consumed`, rank/mundo); el resume exige coincidencia exacta.
- `ByteBPETokenizer` aprende merges de forma incremental y soporta `special_tokens=("bos","eos","pad")` opcionales. Sin especiales, hash/ids históricos no cambian.
- El vocabulario de producción (65.536) es un objetivo de datos; el fixture pequeño no lo alcanza ni lo valida.

## 6. Compatibilidad y límites

- `growth.py` solo entiende la arquitectura v1 (`ff[2]`, `position_embedding`). Usar presets v2 con crecimiento requiere adaptación explícita; no se finge soporte.
- Un forward correcto a una longitud no demuestra recuperación ni coherencia. La evaluación de capacidad está en `long_context.py` y se declara `NOT_EVALUATED` sin modelo entrenado.
- El estimador de memoria usa atención materializada; es una cota conservadora, no un pico medido.
