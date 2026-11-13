# Revisión de licencias — CodeQL, lote 001

- Repositorio de origen: `github/codeql`
- Commit fijado: `d1caf2a1b4e8f0209fa7af81be129278e6dd8f56`
- Licencia raíz consultada: MIT (`LICENSE`, blob `d7e60ca2fa32f4463c43b49713cd3d2bc2ddf379`)
- Archivos fuente inspeccionados individualmente en este lote: **87** (55 `.qll`, 32 `.ql`)
- Alcance: muestra obtenida de búsqueda de código en el commit fijado; **no representa todavía los 1.000 archivos de la selección total**.
- Estado: clasificación preliminar de elegibilidad, no dictamen jurídico ni aprobación de entrenamiento.

## Criterio de las tres categorías

1. **Permiso MIT aparente — usar conservando avisos.** El archivo está dentro del repositorio cubierto por la licencia raíz MIT y en el fragmento inspeccionado no se detectó una licencia individual incompatible. Deben conservarse copyright y texto MIT. No es una autorización para el producto CodeQL CLI/engine ni para dependencias externas.
2. **Permiso aparente con limitaciones de uso.** La licencia raíz MIT parece aplicar, pero el archivo es interno, experimental, obsoleto, de pruebas/ejemplos o auxiliar. Mantenerlo fuera del corpus principal hasta revisión de finalidad, mantenimiento, generación y dependencias.
3. **Sin permiso verificable / excluir.** Archivo con licencia incompatible, derechos de terceros no resueltos o ausencia de evidencia suficiente. No usar hasta resolverlo.

## Resultado del lote 001

| Categoría | Archivos | Decisión |
|---|---:|---|
| 1. MIT aparente, conservar avisos | 63 | Candidato; aprobación humana pendiente |
| 2. MIT aparente con limitaciones | 24 | Cuarentena de revisión adicional |
| 3. Sin permiso verificable | 0 | No se confirmó ninguno en esta muestra |
| **Total** | **87** | **Ninguno autorizado aún para entrenamiento** |

La categoría 3 queda en cero porque en los 87 archivos .ql/.qll de esta muestra no apareció una licencia individual incompatible y la licencia raíz del repositorio declara MIT. Esto **no** significa que todos los archivos del repositorio sean MIT: hay archivos de terceros fuera de esta muestra. La búsqueda de SPDX detectó, por ejemplo, stubs Java bajo `java/ql/test/stubs/` con `EPL-2.0 OR GPL-2.0 WITH Classpath-exception-2.0`; no se incluyen aquí ni deben mezclarse con los candidatos .ql/.qll sin revisión independiente.

## Categoría 1 — MIT aparente, conservar avisos

- `ql/ql/src/codeql_ql/style/RedundantImportQuery.qll`
- `ql/ql/src/codeql_ql/style/DeadCodeQuery.qll`
- `ql/ql/src/codeql_ql/ast/Ast.qll`
- `go/ql/lib/Customizations.qll`
- `cpp/ql/lib/Customizations.qll`
- `java/ql/lib/Customizations.qll`
- `rust/ql/lib/Customizations.qll`
- `ruby/ql/lib/Customizations.qll`
- `swift/ql/lib/Customizations.qll`
- `csharp/ql/lib/Customizations.qll`
- `python/ql/lib/Customizations.qll`
- `javascript/ql/lib/Customizations.qll`
- `cpp/ql/lib/Options.qll`
- `cpp/ql/lib/semmle/code/cpp/ir/PrintIR.qll`
- `cpp/ql/lib/DefaultOptions.qll`
- `shared/concepts/codeql/concepts/ConceptsShared.qll`
- `cpp/ql/lib/semmle/code/cpp/security/SensitiveExprs.qll`
- `cpp/ql/lib/semmle/code/cpp/models/interfaces/Taint.qll`
- `cpp/ql/lib/semmle/code/cpp/models/interfaces/DataFlow.qll`
- `cpp/ql/lib/semmle/code/cpp/security/OutputWrite.qll`
- `cpp/ql/lib/semmle/code/cpp/security/PrivateData.qll`
- `cpp/ql/lib/semmle/code/cpp/models/interfaces/Deallocation.qll`
- `cpp/ql/lib/semmle/code/cpp/models/interfaces/ArrayFunction.qll`
- `cpp/ql/lib/semmle/code/cpp/internal/AddressConstantExpression.qll`
- `csharp/ql/lib/Linq/Helpers.qll`
- `actions/ql/lib/codeql/actions/dataflow/internal/DataFlowImplSpecific.qll`
- `javascript/ql/lib/semmle/javascript/security/TaintedObjectCustomizations.qll`
- `actions/ql/lib/codeql/actions/dataflow/internal/TaintTrackingImplSpecific.qll`
- `cpp/ql/lib/semmle/code/cpp/dataflow/EscapesTree.qll`
- `cpp/ql/lib/semmle/code/cpp/ir/dataflow/MustFlow.qll`
- `csharp/ql/lib/semmle/code/csharp/frameworks/OData.qll`
- `csharp/ql/lib/semmle/code/csharp/Comments.qll`
- `ruby/ql/lib/codeql/ruby/ApiGraphs.qll`
- `cpp/ql/lib/semmle/code/cpp/Function.qll`
- `cpp/ql/lib/semmle/code/cpp/commons/Scanf.qll`
- `cpp/ql/lib/semmle/code/cpp/commons/Synchronization.qll`
- `ruby/ql/lib/codeql/ruby/frameworks/core/Hash.qll`
- `ql/ql/src/queries/style/ConsistentCasing.ql`
- `ql/ql/src/queries/performance/AbstractClassImport.ql`
- `ql/ql/src/queries/style/ToStringInQueryLogic.ql`
- `cpp/ql/src/Critical/SizeCheck2.ql`
- `cpp/ql/src/Critical/NotInitialised.ql`
- `cpp/ql/src/jsf/4.09 Style/AV Rule 60.ql`
- `cpp/ql/src/jsf/4.09 Style/AV Rule 43.ql`
- `cpp/ql/src/jsf/4.09 Style/AV Rule 61.ql`
- `cpp/ql/src/jsf/4.09 Style/AV Rule 44.ql`
- `cpp/ql/src/jsf/4.09 Style/AV Rule 41.ql`
- `cpp/ql/src/jsf/4.14 Comments/AV Rule 127.ql`
- `cpp/ql/src/jsf/4.04 Environment/AV Rule 9.ql`
- `java/ql/src/Likely Bugs/Nullness/NullMaybe.ql`
- `cpp/ql/src/jsf/4.04 Environment/AV Rule 12.ql`
- `cpp/ql/src/jsf/4.04 Environment/AV Rule 11.ql`
- `cpp/ql/src/Security/CWE/CWE-120/OverrunWrite.ql`
- `cpp/ql/src/Security/CWE/CWE-120/UnboundedWrite.ql`
- `ql/ql/src/queries/performance/DontUseGetAQlClass.ql`
- `javascript/ql/src/meta/alerts/ThreatModelSources.ql`
- `cpp/ql/src/Security/CWE/CWE-120/OverrunWriteFloat.ql`
- `cpp/ql/src/Security/CWE/CWE-120/BadlyBoundedWrite.ql`
- `cpp/ql/src/Security/CWE/CWE-120/VeryLikelyOverrunWrite.ql`
- `cpp/ql/src/jsf/4.24 Control Flow Structures/AV Rule 201.ql`
- `cpp/ql/src/Security/CWE/CWE-468/IncorrectPointerScalingChar.ql`
- `cpp/ql/src/Security/CWE/CWE-468/IncorrectPointerScalingVoid.ql`
- `cpp/ql/src/Likely Bugs/Likely Typos/ExprHasNoEffect.ql`

## Categoría 2 — MIT aparente con limitaciones

- `python/ql/lib/semmle/python/frameworks/internal/SubclassFinder.qll`
- `python/ql/lib/semmle/python/dataflow/new/internal/DataFlowPrivate.qll`
- `java/ql/lib/default.qll`
- `javascript/ql/lib/default.qll`
- `rust/ql/lib/codeql/rust/printast/PrintAstNode.qll`
- `cpp/ql/lib/semmle/code/cpp/ir/implementation/IRConfiguration.qll`
- `cpp/ql/lib/semmle/code/cpp/ir/dataflow/internal/Node0ToString.qll`
- `cpp/ql/lib/semmle/code/cpp/controlflow/SubBasicBlocks.qll`
- `cpp/ql/lib/semmle/code/cpp/dataflow/internal/AddressFlow.qll`
- `cpp/ql/lib/semmle/code/cpp/dataflow/internal/SubBasicBlocks.qll`
- `python/ql/lib/semmle/python/controlflow/internal/Cfg.qll`
- `ql/ql/src/codeql_ql/dataflow/DataFlow.qll`
- `swift/ql/lib/codeql/swift/printast/PrintAstNode.qll`
- `ql/ql/src/codeql_ql/ast/internal/Builtins.qll`
- `python/ql/lib/experimental/cryptography/CryptoArtifact.qll`
- `cpp/ql/lib/semmle/code/cpp/ir/implementation/aliased_ssa/internal/PrintAliasAnalysis.qll`
- `javascript/ql/lib/semmle/javascript/dataflow/internal/sharedlib/DataFlowImplSpecific.qll`
- `ruby/ql/lib/codeql/ruby/ast/internal/Literal.qll`
- `cpp/ql/src/Metrics/Dependencies/ExternalDependenciesSourceLinks.ql`
- `java/ql/src/Metrics/Dependencies/ExternalDependenciesSourceLinks.ql`
- `java/ql/src/experimental/quantum/Examples/BrokenCrypto.ql`
- `python/tools/recorded-call-graph-metrics/ql/query/InternalMetrics.ql`
- `python/ql/src/Metrics/Dependencies/ExternalDependenciesSourceLinks.ql`
- `javascript/ql/src/experimental/Security/CWE-347/decodeJwtWithoutVerificationLocalSource.ql`

## Categoría 3 — Sin permiso verificable / excluir

Ningún archivo de esta muestra. Esta categoría permanece activa para los siguientes lotes y para cualquier archivo que muestre licencia de terceros, aviso restrictivo, procedencia incierta o conflicto de derechos.

## Límites y siguientes controles

- La licencia MIT requiere conservar el aviso de copyright y el texto de permiso en copias o partes sustanciales.
- La clasificación de categoría 1 es provisional: verificar avisos completos, archivos sincronizados, material generado, procedencia de terceros y licencias de dependencias antes de aprobación.
- Los archivos en categoría 2 no se incorporan al corpus principal hasta decisión humana específica.
- No se creó aprobación humana, no se creó ledger, no se modificó el corpus y no se autorizó entrenamiento.
- Este lote es una revisión real de 87 archivos, no una extrapolación a 1.000. Los siguientes lotes deben continuar hasta revisar la selección completa, con ruta, blob SHA y evidencia de licencia por archivo.
