---
name: ciclo
description: Usar antes de cualquier cambio de código o de base de datos en un repo con .dev-fullflow/ (o cuando el usuario pide un RQ, un BUG, o /dev-lite:estado). Es el proceso único de dev-lite, igual de día y de noche: encuadre, diseño y plan, construcción con TDD, revisión, seguridad si toca rutas sensibles, E2E, PR a main, OK de PROD, PROD y cierre.
---

# Ciclo de dev-lite

La CLI es `node "${CLAUDE_PLUGIN_ROOT}/scripts/lite.mjs"` (abajo, `lite`). Sin argumentos imprime el uso. Un repo nuevo se prepara con `lite init` (crea `.dev-fullflow/` con la plantilla). Superpowers se usa como viene (`brainstorming`, `writing-plans`, `test-driven-development`, `subagent-driven-development`, `requesting-code-review`, `verification-before-completion`, `systematic-debugging`); este plugin no exige registrar skills.

## Agentes de rol

Llamá siempre a los agentes del plugin, nunca a uno genérico:

| Agente | Modelo | Hace |
|---|---|---|
| `dev-lite:disenador` | Opus | encuadre, diseño, decisiones asumidas, plan |
| `dev-lite:revisor` | Opus | revisión del diff contra spec, plan y lineamientos |
| `dev-lite:seguridad` | Opus | pasada de seguridad |
| `dev-lite:constructor` | Sonnet | una tarea del plan por vez, con TDD |
| `dev-lite:tester` | Sonnet | specs E2E, correr tests y resumir salidas |
| `dev-lite:explorador` | Sonnet | búsquedas, barridos, resúmenes de logs |

Un agente de rol con otro modelo se niega. A un agente de terceros pasale `model` = el modelo que se espera de él: `pr-review-toolkit:code-reviewer`, `pr-review-toolkit:pr-test-analyzer`, `pr-review-toolkit:silent-failure-hunter`, `feature-dev:code-architect`, `feature-dev:code-reviewer` y `Plan` → `opus`; `Explore` y `feature-dev:code-explorer` → `sonnet` (o lo que diga `modelos` en `proyecto.yml`). Un genérico (`general-purpose`, `claude`) exige `model` `opus` o `sonnet` explícito; sin `subagent_type` o sin `model` el hook niega con "usá un agente de rol". La sesión principal va en Opus. Cada agente corre `lite lineamientos --rol <rol> --archivos <archivos>` al empezar y lee sólo lo que imprime.

## El proceso

1. **Encuadre.** `lite abrir <código> --tipo rq|bug --tarea "<tarea>" [--prioridad P] [--impacto I]` crea `docs/rq/<código>/` y la fila del backlog. `lite estado` muestra el RQ activo y qué tiene registrado. No hace falta pedir aprobaciones con frase: la única es la de PROD.
2. **Diseño y plan** con `dev-lite:disenador`; deja `docs/rq/<código>/spec.md` y el plan. Si el RQ toca pantallas, el diseño lleva el **journey** (3 pasos o más), de día y de noche.
3. **Construcción** con `dev-lite:constructor`, una tarea por vez, con TDD. Cada tarea termina con sus tests en verde y un commit.
4. **Revisión** con `dev-lite:revisor` sobre el diff, y arreglo de lo que marque.
5. **Seguridad** con `dev-lite:seguridad` si el diff toca rutas de `sensible.rutas`. Si hay críticos, se arreglan y se vuelve a correr. Se registra con `lite seguridad registrar --criticos <n> --informe <ruta>` sobre el HEAD actual.
6. **E2E del RQ** con `lite e2e [<spec>…]` (sin specs, usa los del diff) sobre árbol limpio. Con rojos, `superpowers:systematic-debugging`. La suite completa la corre la noche (`lite e2e --completa`).
7. **PR a `main`**: se abre y queda esperando. Nunca se mergea sin el paso siguiente.
8. **OK de PROD.** Se le pide al usuario una frase suya, textual. Se registra con `lite ok-prod "<frase literal del usuario>"` **después del último commit del RQ**; es una frase por RQ y no se reusa. Si se commitea de nuevo, hay que pedir otra.
9. **PROD** según `circuito_prod` del proyecto (p. ej. aplicar las migraciones con `apply_migration`, una por una, en orden, antes del push) y después push o merge a `main`.
10. **Cierre**: `lite cerrar [<código>] --resumen "<qué quedó hecho>"` (changelog, backlog y log).

Tests de una tarea: `tests.unit` del proyecto. Cuando termina un lote de cambios, `verification-before-completion` antes de afirmar que está listo.

## Compuerta de PROD

Estos hechos los aplica un hook; no se negocian. PROD es un push o merge a `main` (o a las `ramas_prod` del repo; un push que no se puede resolver, como `--all`, cuenta como PROD), `gh pr merge` o su equivalente por API, y estas escrituras del conector de Supabase: `apply_migration`, `execute_sql` y `query_database` que no son de lectura, `deploy_edge_function`, `deploy_project`, `merge_branch`, `reset_branch`, `restore_project`, `pause_project` y `respond_to_approval`. Sin `supabase_refs` declarados, o sin `project_id` en la llamada, se trata como PROD. Sin OK de PROD se niega. El OK vale para el código que había al registrarlo: un commit posterior fuera de `docs/rq/<código>/` (o `docs/rq/ACTIVO`) lo invalida y hay que pedirlo de nuevo. Con el OK vigente, exige en este orden:

- `circuito_prod` (sólo en push o merge): p. ej. las migraciones del RQ ya aplicadas a PROD;
- si el diff toca rutas `sensible`, la pasada de seguridad sin críticos;
- el E2E del RQ en verde, sobre árbol limpio y sobre el último commit (los cambios sólo de `docs/rq/<código>/` no lo invalidan);
- la última corrida completa nocturna en verde (`docs/noche/ultima-completa.yml`: `ok: true`, de menos de 36 h y con su commit de `main` ancestro de la base del RQ).

Un push o un merge tiene que publicar lo aprobado: el origen del push es `HEAD` (usá `git push origin HEAD:main`) y la cabeza del PR, el commit del OK. Si falta algo, el hook dice qué; se arregla eso y se reintenta. No intentes rodear la compuerta con otro comando.

## Día y noche

Mismo proceso, mismos agentes y mismas compuertas. Cambia quién resuelve las dudas:

| | Día | Noche |
|---|---|---|
| Dudas de diseño | Se le consultan al usuario | `dev-lite:disenador` las resuelve y las anota como **Decisión asumida** |
| Dudas de riesgo (negocio ambiguo, borrar datos, contratos con otros sistemas) | Se consultan | El RQ queda frenado en **Necesita tu respuesta** y la noche sigue con el siguiente |
| Mockup | Opcional | Nunca |
| Fin | El usuario puede frenar o corregir en cualquier paso | Todo queda frenado en la compuerta de PROD: el OK de la mañana es el pase |

- **Mockup (de día).** Si el RQ toca pantallas y podría servir (pantalla nueva, cambio de layout o de flujo), sugerilo al usuario en una línea y que él elija. No se hace sin su sí.
- **Decisión asumida.** En `spec.md`, una sección por duda: `### Decisión asumida: <tema>` con lo elegido, las alternativas descartadas y por qué. Se ven en el PR y el usuario las revisa antes del OK de PROD.
- **Necesita tu respuesta.** Una sección `## Necesita tu respuesta` en `spec.md` con la pregunta concreta. Mientras esté sin responder, el RQ no se sigue construyendo ni se abre PR; la noche lo informa como "necesita tu respuesta" y pasa al siguiente.
- **Noche.** La corrida nocturna (cola, plan, worktrees, informe) está en `dev-lite:noche`: se lanza con `/dev-lite:noche`. Nunca mergea, nunca escribe en PROD y nunca edita `.dev-fullflow/`. Se encola un RQ con `lite cola agregar <código>` (su `spec.md` no puede cambiar después de encolarlo, o no lo toma).

## Base documental y sistema de diseño

Se fomenta, no se exige. `lite docs` lista las piezas (backlog, changelog, negocio, arq, ui_ux) y `lite docs crear [<pieza>…]` arma las que faltan sin pisar nada.

- Antes de diseñar pantallas, leé el sistema de diseño enlazado (`diseno.sistema` de `proyecto.yml` o `DEV_LITE_DISENO_URL`; `lite lineamientos` lo imprime en ui y ux). Si no hay, sugerilo una sola vez por día: crearlo en Claude y enlazarlo así.
- Al cerrar un RQ que cambió reglas de negocio, de UI/UX o de arquitectura, actualizá esa pieza (reglas, ui-ux o un ADR en `arq`).

## Reglas

- Una falla tiene dos intentos de arreglo; si el segundo no alcanza, se frena y se cuenta qué falló y qué se probó.
- Los commits stagean rutas explícitas, nunca `git add -A`.
- Lo que Lovable u otros agentes externos commitean sin el plugin se revisa con `lite auditar`.
