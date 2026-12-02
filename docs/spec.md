# dev-lite: Superpowers nativo con una capa mínima de control

Fecha: 2026-11-30 · Estado: diseño aprobado en conversación, spec para revisión · Nombre provisorio: `dev-lite` (repo propio `nkick25/dev-lite`, mismo marketplace) · Reemplaza a: dev-fullflow, a prueba primero en el proyecto piloto.

Antecedente: `docs/analisis/2026-11-30-e2e-completo-por-rq.md` (costo del E2E completo por RQ) y la evaluación del 30/11: el valor de dev-fullflow está en el control de PROD y la trazabilidad; la velocidad y la calidad del desarrollo las pone Superpowers, y el resto de las compuertas (frases literales, registro de skills, revisión triple, mockups y capturas obligatorios, E2E completo por RQ, un commit de docs por paso) cuesta más de lo que aporta.

## 1. Objetivo y criterios de éxito

- Desarrollar con Superpowers tal como viene, más una capa chica que garantiza: PROD sólo con OK del usuario, seguridad seria sobre lo sensible, trazabilidad (backlog, changelog, log), modelos por rol y lineamientos del proyecto aplicados en cada etapa.
- Un modo nocturno que hace el ciclo completo sin el usuario y lo espera sólo para el pase a PROD.
- Éxito (prueba comparativa, sección 10): al menos 30 % menos de tiempo de punta a punta y de tokens por RQ que con dev-fullflow, sin más bugs en PROD.

## 2. Principio 0: el plugin es agnóstico

- El plugin **no guarda nada de ningún proyecto**. Trae sólo mecanismos (hooks, CLI, agentes de rol) y contenido genérico (checklist OWASP, tabla de modelos por defecto para agentes de terceros, plantilla vacía que `lite init` copia al repo). No hay carpeta `proyectos/`, `registro.yml`, copia central de lineamientos ni `~/.claude/dev-lite.json` con datos de proyectos.
- Todo lo del proyecto vive en su repo, local y remoto: `.dev-fullflow/` (`proyecto.yml`, `reglas.md`, `lineamientos.yml`, `adr/`), `docs/estandares/`, `docs/DECISIONES.md`, `docs/backlog.md`, `docs/rq/`, `docs/log/` (changelog, `rq.jsonl`, `agentes.jsonl`) y `docs/noche/` (cola e informes). La nube y cualquier PC ven lo mismo clonando el repo.
- Fuera del repo sólo hay estado efímero de la máquina: locks (E2E, noche) y salidas compactadas de comandos. Borrable sin pérdida; en la nube vive dentro de la sesión. Lo propio de la máquina (puerto del E2E) va por variables de entorno.
- Lo ajustable por proyecto se declara en su repo (p. ej. `proyecto.yml` puede sobrescribir la tabla de modelos).
- Se mantiene el nombre de carpeta `.dev-fullflow/` y sus claves (`tests`, `repos`, `circuito_prod`, `sensible`) para poder volver a dev-fullflow apagando un plugin y prendiendo el otro.

## 3. Un solo proceso, dos modos

Mismo proceso de día y de noche:

encuadre → diseño y plan (Opus) → construcción con TDD (Sonnet) → revisión (Opus) → pasada de seguridad si el diff toca rutas `sensible` (Opus) → E2E del RQ → PR a `main` → **espera el OK de PROD** → PROD → cierre.

Mismas etapas, agentes, evidencia y compuertas. Superpowers se usa como viene (`brainstorming`, `writing-plans`, `test-driven-development`, `executing-plans` / `subagent-driven-development`, `requesting-code-review`, `verification-before-completion`, `systematic-debugging`); el plugin no registra ni exige skills.

| | Día | Noche |
|---|---|---|
| Dudas de diseño | Se consultan al usuario | Las resuelve Opus y las anota en `spec.md` como **Decisión asumida** (alternativas descartadas incluidas) |
| Dudas de riesgo (negocio ambiguo, borrar datos, contratos con otros sistemas) | Se consultan | El RQ queda en **necesita tu respuesta** y la noche sigue con el siguiente |
| Mockup | Opcional: si el RQ toca pantallas y el agente ve que podría servir (pantalla nueva, cambio de layout o flujo), lo sugiere en una línea y el usuario elige | Nunca |
| Fin | El usuario puede frenar o corregir en cualquier paso | Todo queda frenado en la compuerta de PROD; el OK de la mañana es el pase |

Qué sale respecto de dev-fullflow: clasificación y aprobaciones con frase literal (queda sólo la de PROD), registro de skills, saltos, revisión triple obligatoria, mockups y capturas a tres anchos obligatorios, `systematic-debugging` forzado por rojos del E2E, suite E2E completa por RQ (pasa a la noche), un commit de docs por paso y el `estado.yml` largo.

## 4. Componentes

Cada uno es un módulo con una sola función y tests propios.

### 4.1 Compuerta de PROD (hook PreToolUse sobre Bash y MCP)

- Niega sin OK de PROD del RQ: push o merge a las ramas PROD del proyecto (`main` en el proyecto piloto), `gh pr merge` / `gh api … /merge` hacia ellas, `apply_migration` y `execute_sql` de escritura contra el proyecto PROD declarado. `execute_sql` de lectura pasa.
- Exige el orden del `circuito_prod` del proyecto (en el proyecto piloto: migraciones a PROD antes del push).
- Exige además, para el código del RQ: specs E2E del RQ en verde en el HEAD, la corrida nocturna completa más reciente sobre `main` en verde, de menos de 36 h y cuyo commit de `main` sea ancestro de la base del RQ (sección 6; si `main` avanzó con código desde esa corrida, se espera la noche siguiente o se corre la suite a mano con el lock) y, si toca `sensible`, la pasada de seguridad sin críticos (4.2).
- El OK de PROD es una frase del usuario por RQ, registrada con `lite ok-prod "<frase>"`; la compuerta verifica que la frase esté en la conversación. Es la única frase literal que queda.

### 4.2 Compuerta de seguridad

- Aplica sólo si el diff del RQ toca rutas `sensible` de `proyecto.yml` (en el proyecto piloto: `supabase/migrations/**`, `supabase/functions/**`, `src/lib/auth*`).
- La pasada la hace el agente `seguridad` (Opus): `claude-security` sobre el diff, checklist OWASP del plugin (secretos, RLS, checklist de aplicaciones), advisors de seguridad de Supabase si hay migraciones y los tests pgTAP en verde.
- Queda registrada contra el commit revisado. Un hallazgo crítico bloquea la compuerta de PROD; si entra código después, la pasada vence y se repite.
- Semanal, de noche: escaneo de seguridad completo de `main` y advisors, con informe.

### 4.3 CLI (`lite.mjs`)

- `init`: copia la plantilla vacía de `.dev-fullflow/` al repo (sólo si no existe).
- `abrir <código>`: fila del backlog y `docs/rq/<código>/spec.md` con el encuadre.
- `ok-prod "<frase>"`, `estado`.
- `cola agregar|sacar|listar <código>` y trabajos fijos (sección 5).
- `lineamientos --rol <rol> --archivos <…>` (sección 8).
- `cerrar`: backlog en Hecho, changelog del mes, línea en `docs/log/rq.jsonl` y **un solo** commit de docs con `[skip ci]`.
- Estado del RQ en `docs/rq/<código>/estado.yml` corto: OK de PROD, pasada de seguridad (commit), E2E del RQ (commit), PR.

### 4.4 Lock del E2E y chequeo previo

- Un solo E2E a la vez por proyecto y máquina. Si `tests.e2e` empieza con un chequeo previo del proyecto (en el proyecto piloto), corre antes; su falla corta en segundos y se informa como entorno, no como rojo del código.
- Mientras corre la noche, un lock propio avisa a las sesiones de día ("noche en curso").

### 4.5 Contexto al arrancar (SessionStart)

≤ 1,5 KB: proyecto, RQ abierto, cola nocturna, resumen de la última noche (5 líneas), índice de lineamientos, aviso si la sesión principal no es Opus y si hay commits de Lovable sin auditar.

### 4.6 Auditoría de Lovable

Igual que en dev-fullflow: lista los commits de agentes sin el plugin desde la última marca y destaca migraciones, rutas sensibles y código sin tests. Corre cada noche.

## 5. Modo nocturno

- **Cola** en `docs/noche/cola.yml` (versionada). Sólo entra lo que el usuario marca de día con `lite cola agregar <código>`: cualquier RQ del backlog, con o sin diseño. Trabajos fijos con su frecuencia: suite completa sobre `main` (vitest, Playwright y pgTAP) cada noche, seguridad completa semanal, auditoría de Lovable cada noche.
- **Arranque:** `claude -p "/dev-lite:noche" --model opus`, desde una tarea programada en esta PC (app de Claude o Programador de tareas de Windows) o una rutina de Claude Code en la nube. Cada trabajo declara lo que necesita (Docker, Supabase local, E2E); si el entorno no lo tiene, lo saltea, lo anota y queda para una noche en la PC.
- **Por RQ:** el orquestador (sesión principal, Opus) crea un worktree propio con rama `noche/<código>` desde `main`; corre el proceso de la sección 3 completo con los agentes de rol; el E2E levanta la app de ese worktree; abre el PR a `main` con resultado, tests, decisiones asumidas y dudas.
- **Límites:** máximo N RQ por noche y hora de corte (configurables en `proyecto.yml`, p. ej. 3 y 07:00); dos intentos por falla y después el RQ queda **trabado** con su diagnóstico; nunca mergea, escribe en PROD ni toca `.dev-fullflow/`; migraciones sólo en la base local.
- **A la mañana:** `docs/noche/AAAA-MM-DD.md` (PR abiertos, trabados, necesita tu respuesta, suite completa separando rojos de código y de entorno, seguridad, Lovable) y el resumen de 5 líneas al arrancar la primera sesión.

## 6. Testing y QA

- Superpowers aporta disciplina (TDD con buenos tests, verificación con evidencia, depuración sistemática), no QA de aplicación.
- El QA es del proyecto (en el proyecto piloto: vitest, Playwright, pgTAP y CI); el plugin lo orquesta:
  - **Día y noche, por RQ:** tests relacionados en cada commit (`tests.unit` con `{archivos}`) y specs E2E del RQ (`tests.e2e` con `{specs}`), con lock y chequeo previo.
  - **Noche, sobre `main`:** suite completa de las tres capas, con informe que separa rojos de código y de entorno.
  - **Para PROD:** specs del RQ en verde en el HEAD más la última noche completa en verde.

## 7. Modelos por rol

| Rol (agente del plugin) | Modelo | Hace |
|---|---|---|
| `disenador` | Opus | encuadre, diseño, decisiones asumidas de noche, plan |
| `revisor` | Opus | revisión de código contra spec, plan y lineamientos (una pasada por RQ; la triple sólo en cambios grandes) |
| `seguridad` | Opus | pasada de seguridad (4.2) |
| `constructor` | Sonnet | tareas con TDD, correcciones |
| `tester` | Sonnet | specs E2E, correr tests y resumir salidas |
| `explorador` | Sonnet | búsquedas, barridos, resúmenes de logs |

- La sesión principal es el control y va en Opus; la nocturna arranca con `--model opus`; de día el arranque avisa si es otro modelo (un hook no puede cambiarlo).
- Hook PreToolUse sobre la herramienta de subagentes:
  - agente de rol con otro modelo pedido → niega;
  - agentes de terceros → modelo según la tabla por defecto del plugin (`pr-review-toolkit:code-reviewer`, `feature-dev:code-architect` → Opus; `Explore` → Sonnet), sobrescribible en `proyecto.yml`;
  - agentes genéricos (`general-purpose`, `claude`) → modelo explícito obligatorio, sólo Opus o Sonnet; si no, niega con "usá un agente de rol".
- Cada llamada se anota en `docs/log/agentes.jsonl` (fecha, RQ, rol, modelo, duración) para la prueba comparativa.
- A verificar al implementar: si el hook ve los agentes lanzados desde un Workflow. Si no, la noche no usa Workflows y el orquestador llama a los agentes directo.

## 8. Lineamientos

Índice por proyecto en `.dev-fullflow/lineamientos.yml`: apunta a documentos que ya existen en el repo, no los copia. Ejemplo (un CRM sobre Supabase):

| Área | Documentos | Rutas | Etapas | Verificación automática |
|---|---|---|---|---|
| Negocio | `docs/negocio/reglas.md`, `docs/arq/`, `docs/contexto.md`, `.dev-fullflow/adr/` | todo | diseño, revisión | — |
| UI | `docs/estandares/ui-ux.md`, `docs/estandares/hoja-estilos/` | `src/components/**`, `src/pages/**` | diseño, construcción, revisión | `npm run lint:ui` |
| UX | journey en el diseño y secciones de flujo del estándar de UI/UX | igual que UI | diseño, revisión | E2E del recorrido |
| Backend | `CLAUDE.md` (base de datos y esquema), `.dev-fullflow/reglas.md` | `supabase/**`, `src/lib/data/**` | diseño, construcción, revisión | pgTAP, advisors, tipos |

- `lite lineamientos --rol <rol> --archivos <…>` imprime sólo las rutas de documentos y los comandos de verificación que corresponden; cada agente de rol lo corre al empezar y lee sólo esas secciones. El revisor recorre las cuatro áreas como checklist y corre sus verificaciones.
- UX: el journey (3 pasos o más) es obligatorio en el diseño de todo RQ que toca pantallas, de día y de noche. Un `ux.md` propio queda para cuando haga falta.

## 9. Fallas

- Compuertas de PROD, seguridad y modelos fallan cerradas: si el hook da error, niegan y lo dicen. El resto falla abierto con aviso.
- Noche cortada a mitad de un RQ: la siguiente lo retoma desde su rama; el informe lo dice.
- Entorno roto: el chequeo previo lo detecta, la noche saltea los trabajos con E2E y lo informa.
- En la nube, lo que pide Docker o base local se saltea y queda para la PC.

## 10. Pruebas del plugin, convivencia y prueba comparativa

- Tests con `node:test` de cada decisión de las compuertas, de la CLI y del hook de modelos; repo de ejemplo para humo; `/dev-lite:noche --simular` recorre la cola sin escribir.
- Convivencia: dev-fullflow y dev-lite no se activan en el mismo repo (los dos actúan sobre `.dev-fullflow/`). En la prueba, dev-lite se activa en el proyecto piloto y dev-fullflow se apaga sólo ahí, a nivel proyecto; los demás proyectos siguen con dev-fullflow.
- Prueba comparativa en el proyecto piloto: 3 o 4 RQ (uno de pantalla de día, uno que toque `sensible`, uno o dos de noche) contra los últimos RQ con dev-fullflow. Se mide tiempo de punta a punta, tokens, rojos de tests, bugs en PROD a las dos semanas e intervenciones del usuario. Adopción si hay al menos 30 % menos de tiempo y de tokens sin más bugs en PROD.

## 11. Fuera de alcance

- Mergear o escribir en PROD sin el usuario, de día o de noche.
- Paralelizar la suite E2E o cambiar los tests del proyecto (eso es de cada proyecto).
- Migrar otros proyectos antes de la prueba comparativa.
- Un tercer modelo (Haiku) para tareas mecánicas.

## 12. Riesgos

- Sin compuertas por etapa, el agente puede saltear TDD o la verificación; lo mitigan la revisión de Opus, la compuerta de PROD (tests y E2E en verde) y la prueba comparativa.
- Decisiones asumidas de noche mal tomadas: se ven en el PR y en el OK de PROD; las de riesgo frenan el RQ.
- Hook de modelos que no vea los agentes de un Workflow (sección 7).
- Dos plugins activos a la vez en un repo: se evita apagando dev-fullflow a nivel proyecto durante la prueba.
- Tareas programadas locales: la PC tiene que quedar prendida y sin suspender; si no, la noche no corre y la mañana lo avisa.

## 13. Base documental y sistema de diseño (agregado el 2026-12-02)

El plugin **fomenta**, sin compuerta, que cada proyecto tenga su base documental en el repo que el usuario defina, y un sistema de diseño en Claude enlazado.

- **Dónde vive:** `proyecto.yml` → `documentacion.repo` (ruta local de otro repo, o vacío = este repo) y `documentacion.rutas` con estos defaults: `backlog: docs/backlog.md`, `changelog: docs/log/changelog/`, `negocio: docs/negocio/reglas.md` (motor y reglas de negocio: entidades, estados, invariantes, cálculos), `arq: docs/arq/` (decisiones de arquitectura, un ADR por archivo), `ui_ux: docs/estandares/ui-ux.md` (reglas de UI y UX).
- **Sistema de diseño:** `proyecto.yml` → `diseno.sistema` (link a un sistema de diseño hecho en Claude) o, si no está en el repo, la variable de entorno `DEV_LITE_DISENO_URL` (local o del entorno remoto). Nunca se guarda en el plugin.
- **`lite docs`:** lista qué piezas existen y cuáles faltan, con la ruta resuelta. `lite docs crear [<pieza>…]` crea las que faltan desde plantillas vacías y comentadas del plugin, sin pisar nada.
- **Arranque:** una línea `Docs: faltan <piezas> (lite docs crear)` si falta alguna, y `Sistema de diseño: sin enlazar` si no hay link.
- **Lineamientos:** `lite init` arma `lineamientos.yml` apuntando a esas rutas (negocio → negocio y arq; ui y ux → ui_ux; backend → arq), y `lite lineamientos` suma el link del sistema de diseño a las áreas ui y ux.
- **Skill `ciclo`:** antes de diseñar pantallas lee el sistema de diseño enlazado; si no hay, sugiere una vez (de día) crearlo en Claude y enlazarlo con `diseno.sistema` o `DEV_LITE_DISENO_URL`. Al cerrar un RQ que cambió reglas de negocio, de UI/UX o de arquitectura, actualiza la pieza correspondiente.
