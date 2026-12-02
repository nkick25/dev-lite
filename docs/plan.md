# dev-lite Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un plugin de Claude Code, agnóstico de proyectos, que suma a Superpowers nativo la compuerta de PROD, la compuerta de seguridad, la trazabilidad (backlog, changelog, log), el E2E con lock, los modelos forzados por rol, los lineamientos del proyecto y un modo nocturno que hace el ciclo completo y espera el OK de PROD.

**Architecture:** Repo propio `nkick25/dev-lite` (carpeta local `<carpeta del repo>`) con marketplace en la raíz y el plugin en `plugin/`. Node ESM sin dependencias salvo `js-yaml` vendorizado. Hooks (`PreToolUse`, `PostToolUse`, `SessionStart`) chicos que delegan en módulos de `plugin/scripts/lib/`, una CLI `lite.mjs`, seis agentes de rol con modelo fijo y dos skills (`ciclo`, `noche`). Toda la configuración y el estado de cada proyecto viven en su repo (`.dev-fullflow/`, `docs/`).

**Tech Stack:** Node ≥ 20 (`.mjs`), `node:test`, `js-yaml` vendorizado (copiado de dev-fullflow 4.8.0 `scripts/vendor/js-yaml.mjs` con su licencia), git y `gh`.

**Spec:** `docs/superpowers/specs/2026-11-30-dev-lite-design.md` (en el repo del proyecto piloto; se copia a `docs/spec.md` del repo dev-lite en la tarea 1).

## Global Constraints

- Agnóstico: ningún módulo lee ni escribe datos de un proyecto fuera de su repo. Fuera del repo sólo locks en `os.tmpdir()/dev-lite-locks/` y salidas compactadas en `os.tmpdir()/dev-lite-salidas/`. Sin `~/.claude/dev-lite.json`, sin `proyectos/`, sin `registro.yml`.
- Configuración del proyecto: `.dev-fullflow/proyecto.yml` (mismas claves que dev-fullflow: `id`, `repos`, `circuito_prod`, `sensible`, `tests`) más `.dev-fullflow/lineamientos.yml`. Claves nuevas en `proyecto.yml`: `modelos`, `noche`, `seguridad`.
- Estado del proyecto en su repo: `docs/backlog.md`, `docs/rq/<código>/{spec.md,estado.yml}`, `docs/log/{changelog/AAAA-MM.md,rq.jsonl,agentes.jsonl}`, `docs/noche/{cola.yml,ultima-completa.yml,AAAA-MM-DD.md}`.
- Modelos permitidos: sólo `opus` y `sonnet`. Roles: `disenador`, `revisor`, `seguridad` → `opus`; `constructor`, `tester`, `explorador` → `sonnet`.
- Hooks de PROD, seguridad y modelos fallan cerrados (deny si el handler lanza o la entrada no es JSON); el resto falla abierto con `systemMessage`.
- La única frase literal del usuario que se exige es la del OK de PROD, una por RQ.
- `SessionStart` inyecta ≤ 1500 caracteres.
- Noche: nunca mergea, nunca escribe en PROD, nunca edita `.dev-fullflow/`; límites `noche.max_rq` (default 3) y `noche.corte` (default `"07:00"`); dos intentos por falla.
- Corrida nocturna válida para PROD: `ok: true`, de menos de 36 h, y su commit de `main` ancestro de la base del RQ.
- Textos para el usuario en español rioplatense; comentarios del código en español.
- Corre en Windows (PowerShell y Git Bash) y en Linux (nube): rutas con `path`, comandos con `spawnSync` sin depender del shell.
- Tests: `node --test tests/` desde la raíz del repo dev-lite, todos en verde antes de cada commit.

## Review Focus

1. Pushes disfrazados (`git push origin HEAD:main`, `git push --all`, `git -C <dir> push`, `gh api -X PUT repos/o/r/pulls/1/merge`, el mismo comando por PowerShell) → deny sin OK de PROD. Test en tarea 4.
2. `execute_sql` con escritura escondida (CTE con `insert`, varias sentencias separadas por `;`, `select … for update`) → se trata como escritura. Test en tarea 4.
3. Llamada a subagente sin `subagent_type` (cae en `general-purpose`) o sin `model` → deny con "usá un agente de rol". Test en tarea 7.
4. RQ encolado cuyo `spec.md` cambió después de encolarlo → la noche no lo toma y lo informa como "cambió desde que lo encolaste". Test en tarea 10.
5. Entrada del hook truncada o no JSON en Bash/MCP/Agent → deny (falla cerrada). Test en tareas 4 y 7.

---

## File Structure (repo `<carpeta del repo>`)

```
.claude-plugin/marketplace.json        marketplace con el plugin en ./plugin
plugin/.claude-plugin/plugin.json      manifiesto (name dev-lite, version 0.1.0)
plugin/hooks/hooks.json                cableado de hooks
plugin/scripts/lite.mjs                CLI: despacha subcomandos a lib/cli/*.mjs
plugin/scripts/hooks/pre-tool.mjs      entrada PreToolUse (Bash, PowerShell, mcp__*, Agent)
plugin/scripts/hooks/post-tool.mjs     entrada PostToolUse (Agent, Bash)
plugin/scripts/hooks/session-start.mjs entrada SessionStart
plugin/scripts/lib/salida.mjs          denegar / contexto / falla / responder (copiado)
plugin/scripts/lib/proyecto.mjs        buscarRaiz, cargarProyecto, cargarLineamientos
plugin/scripts/lib/rq.mjs              estado corto del RQ: leer/guardar, rutas del RQ
plugin/scripts/lib/backlog.mjs         upsert de fila (copiado y recortado)
plugin/scripts/lib/registro.mjs        changelog del mes y rq.jsonl
plugin/scripts/lib/frase.mjs           verificación de frase en el transcript (de transcript.mjs)
plugin/scripts/lib/git-ops.mjs         operaciones git/gh de un comando y sus ramas destino
plugin/scripts/lib/sql.mjs             esSqlSoloLectura
plugin/scripts/lib/prod.mjs            evaluarProd: decide deny/allow para PROD
plugin/scripts/lib/seguridad.mjs       tocaSensible, pasada vigente
plugin/scripts/lib/lock.mjs            locks (copiado), lockE2e, lockNoche
plugin/scripts/lib/e2e.mjs             correr E2E del RQ y la completa, registrar
plugin/scripts/lib/modelos.mjs         evaluarAgente, tabla de modelos
plugin/scripts/lib/lineamientos.mjs    lineamientosPara(rol, archivos)
plugin/scripts/lib/contexto.mjs        texto del SessionStart
plugin/scripts/lib/auditoria.mjs       commits de Lovable (copiado)
plugin/scripts/lib/cola.mjs            cola nocturna con hash del spec
plugin/scripts/lib/noche.mjs           planNoche, informeNoche
plugin/scripts/lib/medir.mjs           métricas por RQ para la prueba comparativa
plugin/scripts/lib/cli/*.mjs           un archivo por subcomando
plugin/scripts/vendor/js-yaml.mjs      vendorizado (+ LICENSE-js-yaml)
plugin/agents/{disenador,revisor,seguridad,constructor,tester,explorador}.md
plugin/skills/ciclo/SKILL.md           el proceso único de día y de noche
plugin/skills/noche/SKILL.md           orquestación de una noche
plugin/commands/noche.md, estado.md
plugin/general/seguridad.md            checklist OWASP (copiado de dev-fullflow general/seguridad.md)
plugin/plantilla/.dev-fullflow/{proyecto.yml,lineamientos.yml,reglas.md}
tests/*.test.mjs                       node:test; tests/helpers.mjs arma repos git temporales
docs/spec.md                           copia de la spec
```

Origen de los copiados: `~/.claude/plugins/cache/dev-fullflow/dev-fullflow/4.8.0/scripts/` (en adelante `DFF`).

---

### Task 1: Esqueleto, manifiestos y carga del proyecto

**Files:**
- Create: `.claude-plugin/marketplace.json`, `plugin/.claude-plugin/plugin.json`, `plugin/hooks/hooks.json`, `plugin/scripts/lib/salida.mjs`, `plugin/scripts/lib/proyecto.mjs`, `plugin/scripts/vendor/js-yaml.mjs`, `plugin/scripts/vendor/LICENSE-js-yaml`, `package.json` (`"type":"module"`, script `test`), `tests/helpers.mjs`, `docs/spec.md`, `README.md`
- Test: `tests/proyecto.test.mjs`

**Interfaces:**
- Produces: `buscarRaiz(cwd: string): string | null` (sube hasta encontrar `.dev-fullflow/proyecto.yml`); `cargarProyecto(raiz: string): object` (lanza `Error('No hay .dev-fullflow/proyecto.yml en <raiz>')`); `cargarLineamientos(raiz): object` (`{}` si no existe); `salida.mjs` igual que `DFF/lib/salida.mjs` con el texto de falla "Compuerta de dev-lite no pudo evaluarse (…). Se bloquea por seguridad.". `tests/helpers.mjs`: `repoTemporal({ proyecto, archivos, commits }): { raiz, limpiar }` crea un repo git con `.dev-fullflow/proyecto.yml` y un remoto bare con rama `main`.

- [ ] **Step 1: Crear el repo** `<carpeta del repo>` (`git init`, rama `main`), copiar la spec a `docs/spec.md` y el vendor de `DFF/vendor/`.
- [ ] **Step 2: Test que falla** — `tests/proyecto.test.mjs`:
  - `buscarRaiz` desde `<raiz>/src/a` devuelve `<raiz>`; desde un directorio sin `.dev-fullflow` devuelve `null`.
  - `cargarProyecto` devuelve `id`, `sensible.rutas`, `tests.e2e` del yml.
  - Agnóstico: con `HOME` y `USERPROFILE` apuntando a una carpeta que tiene `.claude/dev-fullflow.json` con `{"proyectos":{"x":{"tests":{"e2e":"MAL"}}}}`, `cargarProyecto(raiz).tests.e2e` sigue siendo el del repo.
- [ ] **Step 3:** `node --test tests/proyecto.test.mjs` → FAIL (módulo no existe).
- [ ] **Step 4: Implementar** `proyecto.mjs` y `salida.mjs`; manifiestos: `plugin.json` `{ "name": "dev-lite", "version": "0.1.0", "description": "Superpowers nativo con compuerta de PROD, seguridad, modelos por rol, lineamientos y modo nocturno.", "license": "UNLICENSED" }`; `marketplace.json` con `{ "name": "dev-lite", "plugins": [{ "name": "dev-lite", "source": "./plugin" }] }`; `hooks.json` vacío de eventos (se llenan en tareas 4, 7 y 9).
- [ ] **Step 5:** `node --test tests/` → PASS. `claude plugin validate plugin` → sin errores.
- [ ] **Step 6: Commit** `feat: esqueleto del plugin y carga del proyecto desde el repo`.

### Task 2: RQ, backlog y registro (abrir, estado, cerrar)

**Files:**
- Create: `plugin/scripts/lite.mjs`, `plugin/scripts/lib/rq.mjs`, `plugin/scripts/lib/backlog.mjs`, `plugin/scripts/lib/registro.mjs`, `plugin/scripts/lib/cli/{abrir,estado,cerrar}.mjs`
- Test: `tests/rq.test.mjs`

**Interfaces:**
- Consumes: `buscarRaiz`, `cargarProyecto`.
- Produces:
  - `leerEstado(raiz, codigo): Estado` / `guardarEstado(raiz, codigo, estado)`; `Estado = { codigo, tipo: 'rq'|'bug', titulo, abierto: ISO, base: sha, ok_prod?: { frase, fecha }, seguridad?: { commit, criticos: number, informe }, e2e?: { commit, ok, specs: string[] }, pr?: number, cerrado?: ISO, transcripts: string[] }` en `docs/rq/<código>/estado.yml`.
  - `rqActivo(raiz): string | null` (lee `docs/rq/ACTIVO`, una línea).
  - `rutasDelRq(raiz, estado): string[]` = `git diff --name-only <base>...HEAD` más lo no commiteado.
  - `upsertFila(raiz, codigo, { Tarea, Prioridad, Estado, Impacto, Link })` sobre la tabla de `docs/backlog.md` (columnas `COLUMNAS` de `DFF/lib/backlog.mjs`; copiar `parsearBacklog`, `upsertEnArchivo`, `columnasDe`).
  - `registrarCierre(raiz, { codigo, tipo, titulo, resumen, fecha })` agrega 4 líneas a `docs/log/changelog/AAAA-MM.md` (sin duplicar el código) y una línea JSON a `docs/log/rq.jsonl`.
  - CLI: `lite abrir <código> --tipo rq|bug --tarea "<t>" [--prioridad] [--impacto]` (crea `spec.md` con el encabezado de la spec §4.3 si no existe, `estado.yml`, `ACTIVO`, fila "En curso"); `lite estado`; `lite cerrar --resumen "<r>"` (backlog "Hecho dd/mm/aaaa", registro, un commit `docs(<código>): cierre [skip ci]` sólo con esos archivos).

- [ ] **Step 1: Test que falla** — `tests/rq.test.mjs`:
  - `abrir` sobre repo temporal crea `docs/rq/X-1/spec.md`, `estado.yml` con `base` = HEAD, `ACTIVO` = `X-1` y la fila `| X-1 | … | En curso |`.
  - `abrir` sobre un código ya "Hecho" en el backlog lanza `Error` con "ya figura Hecho".
  - `cerrar` deja la fila en `Hecho`, una entrada en `changelog/<mes>.md`, una línea en `rq.jsonl`, y `git log -1 --format=%s` = `docs(X-1): cierre [skip ci]`; `git show --name-only HEAD` lista sólo esos tres archivos y el `estado.yml`.
  - `cerrar` dos veces no duplica la entrada del changelog.
- [ ] **Step 2:** `node --test tests/rq.test.mjs` → FAIL.
- [ ] **Step 3: Implementar** los módulos y subcomandos. `lite.mjs` resuelve la raíz con `buscarRaiz(process.cwd())`, despacha `process.argv[2]` a `cli/<sub>.mjs` (export `default async function (args, { raiz, proyecto, io })`) e imprime el uso si no existe.
- [ ] **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Commit** `feat: abrir, estado y cerrar con backlog y registro`.

### Task 3: OK de PROD con frase del usuario

**Files:**
- Create: `plugin/scripts/lib/frase.mjs`, `plugin/scripts/lib/cli/ok-prod.mjs`
- Test: `tests/frase.test.mjs`

**Interfaces:**
- Consumes: `leerEstado`, `guardarEstado`.
- Produces: `textosDelUsuario(transcriptPath): Promise<string[]>` (mensajes `type: "user"` con texto propio, sin `tool_result` ni bloques `<system-reminder>`); `fraseValida(frase, textos): boolean` (copiar `normalizar` y `vecesQueLoDijo` de `DFF/lib/transcript.mjs`, sin el modo flexible: la frase tiene que ser un mensaje entero o una oración entera del usuario); `lite ok-prod "<frase>" [--rq <código>]` guarda `ok_prod` y rechaza la misma frase ya usada para otro RQ.
- La ruta del transcript la da la variable `CLAUDE_TRANSCRIPT_PATH` si existe; si no, el último `transcripts` del `estado.yml` (lo anota el post-tool, tarea 7).

- [ ] **Step 1: Test que falla**: con un transcript JSONL de fixture (`tests/fixtures/transcript-ok.jsonl`), `fraseValida('Dale, pasalo a PROD', textos)` → `true`; una paráfrasis (`'dale pasalo a prod ya'`) → `false`; un texto que sólo aparece dentro de un `tool_result` → `false`; `ok-prod` con frase válida deja `estado.ok_prod.frase`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Commit** `feat: OK de PROD con la frase literal del usuario`.

### Task 4: Compuerta de PROD (Bash, PowerShell y MCP)

**Files:**
- Create: `plugin/scripts/lib/git-ops.mjs`, `plugin/scripts/lib/sql.mjs`, `plugin/scripts/lib/prod.mjs`, `plugin/scripts/hooks/pre-tool.mjs`
- Modify: `plugin/hooks/hooks.json` (PreToolUse `Bash|PowerShell|mcp__.*` → `pre-tool.mjs`, timeout 30)
- Test: `tests/prod.test.mjs`

**Interfaces:**
- Consumes: `cargarProyecto`, `leerEstado`, `rqActivo`, `rutasDelRq`, `salida.*`, `pasadaVigente` (tarea 5, se importa como dependencia opcional: hasta la tarea 5 devuelve `{ requerida: false }`), `e2eVigente` y `completaVigente` (tarea 6, mismo criterio).
- Produces:
  - `operaciones(comando: string, cwd: string): Array<{ op: 'push'|'merge-pr', raiz: string, destinos: string[] }>` — portar de `DFF/lib/compuerta-bash.mjs` `operacionesGit` y `ramasDestino` sólo lo necesario para: `git [-C dir] push [remote] [refspecs…|--all|--mirror]`, `git push` sin refspec (rama actual y su upstream), `gh pr merge`, `gh api … pulls/<n>/merge`; normaliza comillas como `limpiar` de `DFF/hooks/pre-tool.mjs`.
  - `esSqlSoloLectura(sql: string): boolean` — copiar de `DFF/lib/compuerta-mcp.mjs` (`esSqlSoloLectura`, `entradaSoloLectura`).
  - `evaluarProd({ toolName, toolInput, cwd, transcriptPath }): { deny: string } | null` — PROD = push o merge a una rama de `repos[].ramas_prod` (default `['main']`) de un repo con `push_prod` distinto de `false`; o `apply_migration` / `execute_sql` no de lectura / `deploy_edge_function` del conector Supabase. Sin RQ activo con `ok_prod` → deny `"PROD sin OK: pedile al usuario el OK de PROD y registralo con lite ok-prod \"<su frase>\"."`. Con OK, verifica en orden: `circuito_prod` (las migraciones del RQ aplicadas antes del push: `apply_migration` registrado en `estado.migraciones_prod`), seguridad, E2E del RQ y completa; cada falta da un deny que nombra qué correr.
  - `pre-tool.mjs`: sin imports estáticos (como `DFF/hooks/pre-tool.mjs`); criticidad por texto: push/merge/MCP crítico/Agent → falla cerrada.

- [ ] **Step 1: Test que falla** — tabla de casos con repo temporal, sin OK de PROD: `git push origin main`, `git push origin HEAD:main`, `git push --all`, `git -C <raiz> push`, `gh pr merge 3 --squash`, `gh api -X PUT repos/o/r/pulls/3/merge` → `deny`; `git push origin rq/X-1` → `null`; `git push` con upstream `origin/rq/X-1` → `null`. MCP: `execute_sql` `select 1` → `null`; `with x as (insert into t values (1) returning *) select * from x` → deny; `select 1; delete from t` → deny; `apply_migration` → deny. Entrada `'{no json'` en Bash → deny (falla cerrada). Con `ok_prod` y sin seguridad, E2E ni completa requeridos → `git push origin main` → `null`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Commit** `feat: compuerta de PROD para push, merge y SQL`.

### Task 5: Compuerta de seguridad y agente `seguridad`

**Files:**
- Create: `plugin/scripts/lib/seguridad.mjs`, `plugin/scripts/lib/cli/seguridad.mjs`, `plugin/agents/seguridad.md`, `plugin/general/seguridad.md` (copiar `DFF/../general/seguridad.md` sin las secciones "PROD" y "Límites conocidos de las compuertas", que son de dev-fullflow)
- Test: `tests/seguridad.test.mjs`

**Interfaces:**
- Consumes: `rutasDelRq`, `leerEstado`, `guardarEstado`, `globARegExp` (copiar de `DFF/lib/rutas.mjs` a `seguridad.mjs`).
- Produces: `tocaSensible(raiz, proyecto, estado): boolean` (`sensible.rutas` contra `rutasDelRq`); `pasadaVigente(raiz, proyecto, estado): { requerida: boolean, ok: boolean, motivo?: string }` — `ok` si `estado.seguridad.commit` = HEAD y `criticos === 0`; `lite seguridad registrar --criticos <n> --informe <ruta>` guarda `{ commit: HEAD, criticos, informe }` (el informe vive en `docs/rq/<código>/seguridad.md`).
- `agents/seguridad.md`: frontmatter `name: seguridad`, `model: opus`, `tools: ["Read","Grep","Glob","Bash","Skill"]`; cuerpo: correr `lite lineamientos --rol seguridad --archivos <diff>`, Skill `claude-security:claude-security` sobre el diff de la rama, el checklist de `${CLAUDE_PLUGIN_ROOT}/general/seguridad.md`, advisors de seguridad de Supabase si hay migraciones y `tests.sql` del proyecto (pgTAP); escribe el informe con hallazgos clasificados crítico/alto/medio/bajo y termina con `lite seguridad registrar`.

- [ ] **Step 1: Test que falla**: diff que toca `supabase/migrations/x.sql` → `requerida: true, ok: false`; con `seguridad` registrada en HEAD y `criticos: 0` → `ok: true`; un commit nuevo después → `ok: false, motivo` contiene "venció"; `criticos: 1` → `ok: false`; diff sólo en `src/pages/x.tsx` → `requerida: false`. En `tests/prod.test.mjs`: con `ok_prod` y pasada requerida no vigente, `git push origin main` → deny que menciona "pasada de seguridad".
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Commit** `feat: compuerta de seguridad sobre rutas sensibles`.

### Task 6: E2E con lock, chequeo previo y corrida nocturna

**Files:**
- Create: `plugin/scripts/lib/lock.mjs` (copiar `DFF/lib/lock.mjs` cambiando el directorio a `dev-lite-locks`; sumar `lockE2e(id)`, `lockNoche(id)`), `plugin/scripts/lib/e2e.mjs`, `plugin/scripts/lib/cli/e2e.mjs`
- Test: `tests/e2e.test.mjs`

**Interfaces:**
- Consumes: `cargarProyecto`, `leerEstado`, `guardarEstado`, `rutasDelRq`.
- Produces:
  - `lite e2e [<spec>…]`: corre `tests.e2e` con `{specs}` = los dados o los `e2e/**`/`*.spec.*` del diff; sin specs → error "pasá el spec de la pantalla tocada" (nunca la suite entera). Con lock por proyecto. Registra `estado.e2e = { commit: HEAD, ok, specs }`. Exit 78 del comando = entorno: imprime "entorno no listo", no registra.
  - `lite e2e --completa`: sólo con `DEV_LITE_NOCHE=1` o `--a-mano`; corre `tests.e2e` sin specs más `tests.unit_completa` y `tests.sql` si están declarados; escribe `docs/noche/ultima-completa.yml` `{ fecha, commit, ok, rojos: [{ suite, test, clase: 'codigo'|'entorno' }] }`. Clase `entorno` si el comando salió con 78 o el test no está en specs tocados desde `commit` anterior y el mismo test falló en la corrida previa con el mismo error (heurística simple; documentada).
  - `e2eVigente(raiz, estado): { ok: boolean, motivo? }` (`estado.e2e.ok` y `commit` = HEAD).
  - `completaVigente(raiz, estado, ahora = new Date()): { ok: boolean, motivo? }` (regla de Global Constraints: `ok`, < 36 h, commit ancestro de `estado.base` vía `git merge-base --is-ancestor`).
- [ ] **Step 1: Test que falla** (comando E2E de fixture: `node tests/fixtures/fake-e2e.mjs {specs}` que sale 0, 1 o 78 según `FAKE_E2E`): sin specs en el diff → error con "pasá el spec"; con `e2e/a.spec.ts` en el diff → corre con `"e2e/a.spec.ts"` y registra `ok: true`; exit 78 → no registra; segundo `lite e2e` con el lock tomado por un PID vivo → error "E2E en curso"; `completaVigente` con corrida de hace 37 h → `ok: false`; con commit no ancestro → `ok: false`; ok y reciente y ancestro → `ok: true`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Commit** `feat: E2E del RQ con lock y corrida completa nocturna`.

### Task 7: Modelos por rol, agentes y registro de llamadas

**Files:**
- Create: `plugin/scripts/lib/modelos.mjs`, `plugin/scripts/hooks/post-tool.mjs`, `plugin/agents/{disenador,revisor,constructor,tester,explorador}.md`
- Modify: `plugin/scripts/hooks/pre-tool.mjs` (rama `Agent`/`Task`), `plugin/hooks/hooks.json` (PreToolUse matcher suma `Agent|Task`; PostToolUse `Agent|Task|Bash` → `post-tool.mjs`)
- Test: `tests/modelos.test.mjs`

**Interfaces:**
- Consumes: `cargarProyecto`, `rqActivo`, `leerEstado`, `guardarEstado`.
- Produces:
  - `ROLES = { disenador: 'opus', revisor: 'opus', seguridad: 'opus', constructor: 'sonnet', tester: 'sonnet', explorador: 'sonnet' }` (los agentes del plugin se llaman `dev-lite:<rol>`).
  - `TERCEROS = { 'pr-review-toolkit:code-reviewer': 'opus', 'pr-review-toolkit:pr-test-analyzer': 'opus', 'pr-review-toolkit:silent-failure-hunter': 'opus', 'feature-dev:code-architect': 'opus', 'feature-dev:code-reviewer': 'opus', 'Plan': 'opus', 'Explore': 'sonnet', 'feature-dev:code-explorer': 'sonnet' }`, sobrescribible con `proyecto.modelos` (`{ "<subagent_type>": "opus"|"sonnet" }`).
  - `evaluarAgente({ subagent_type, model }, proyecto): { deny: string } | null`:
    - `dev-lite:<rol>` con `model` distinto de `ROLES[rol]` → deny;
    - en `TERCEROS` con `model` presente y distinto → deny; sin `model` → `null` (el hook no puede imponer el modelo de un agente ajeno sin `model`: se registra como `modelo: 'heredado'` y la skill `ciclo` exige pasarlo);
    - genéricos (`general-purpose`, `claude`, ausente) sin `model` o con un modelo fuera de `opus|sonnet` → deny `"Subagente genérico sin modelo: usá un agente de rol (dev-lite:constructor, dev-lite:revisor…) o pasá model opus|sonnet."`;
    - cualquier otro `subagent_type` desconocido sin `model` → deny con el mismo texto.
    - `fork` → `null` (hereda la sesión principal).
  - `post-tool.mjs`: por cada `Agent`/`Task`, agrega a `docs/log/agentes.jsonl` `{ fecha, rq, subagent_type, rol, modelo, duracion_ms }`; por cada evento con `transcript_path`, lo suma a `estado.transcripts` del RQ activo si no está; por cada `apply_migration` exitoso contra PROD, agrega su `name` a `estado.migraciones_prod` (lo usa el `circuito_prod` de la tarea 4: cada archivo de `supabase/migrations/` del diff del RQ tiene que tener su nombre ahí antes del push). PostToolUse matcher: `Agent|Task|Bash|mcp__.*__apply_migration`.
  - Agentes: frontmatter con `model:` fijo; `tools` acotadas (`constructor`: Read, Edit, Write, Grep, Glob, Bash, Skill; `revisor`/`disenador`: Read, Grep, Glob, Bash, Skill; `tester`: Read, Write, Edit, Grep, Glob, Bash; `explorador`: Read, Grep, Glob, Bash). Cada cuerpo empieza con "Corré `node \"${CLAUDE_PLUGIN_ROOT}/scripts/lite.mjs\" lineamientos --rol <rol> --archivos <archivos de tu tarea>` y leé sólo esas secciones." `disenador` usa `superpowers:brainstorming` y `superpowers:writing-plans`; `constructor` usa `superpowers:test-driven-development`; `revisor` usa la checklist de `requesting-code-review` más las cuatro áreas de lineamientos y corre sus verificaciones.
- [ ] **Step 1: Test que falla**: `{subagent_type:'dev-lite:constructor', model:'opus'}` → deny; `{subagent_type:'dev-lite:constructor'}` → `null`; `{subagent_type:'general-purpose'}` → deny; `{}` → deny; `{subagent_type:'general-purpose', model:'haiku'}` → deny; `{subagent_type:'general-purpose', model:'sonnet'}` → `null`; `{subagent_type:'Explore', model:'opus'}` → deny; override `modelos: { Explore: opus }` → `null`; hook con entrada no JSON y `tool_name` Agent → deny; post-tool agrega una línea a `agentes.jsonl` con `rol: 'constructor'`, `modelo: 'sonnet'`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Verificación manual en una sesión real:** con el plugin cargado por `claude --plugin-dir plugin`, pedir un subagente `general-purpose` sin modelo → se ve el deny. Pedir un Workflow con un `agent()` y anotar en `README.md` si el hook lo vio (riesgo de la spec §7). Si no lo ve, agregar a la skill `noche` "no uses Workflow".
- [ ] **Step 6: Commit** `feat: modelos forzados por rol, agentes y registro de llamadas`.

### Task 8: Lineamientos por rol y archivos

**Files:**
- Create: `plugin/scripts/lib/lineamientos.mjs`, `plugin/scripts/lib/cli/lineamientos.mjs`, `plugin/plantilla/.dev-fullflow/lineamientos.yml`
- Test: `tests/lineamientos.test.mjs`

**Interfaces:**
- Consumes: `cargarLineamientos`, `globARegExp`.
- Produces: esquema de `lineamientos.yml`:
  ```yaml
  areas:
    <area>:                     # negocio | ui | ux | backend (otras se aceptan)
      docs: [<ruta>…]           # archivos o carpetas del repo; "<archivo>#<título>" apunta a una sección
      rutas: [<glob>…]          # vacío = todo el repo
      roles: [<rol>…]           # disenador, constructor, revisor, seguridad, tester, explorador
      verificar: [<comando>…]   # comandos que el revisor corre
  ```
  `lineamientosPara(lin, rol, archivos): Array<{ area, docs, verificar }>` — un área aplica si `rol` está en `roles` y (rutas vacío o algún archivo coincide). `lite lineamientos --rol <r> --archivos <a…>` imprime una línea por área: `<area>: <docs separados por coma> · verificar: <comandos>`; sin `lineamientos.yml`, una línea "El proyecto no declara lineamientos".
- La plantilla trae las cuatro áreas con `docs: []` y un comentario por área de qué va.
- [ ] **Step 1: Test que falla** con un `lineamientos.yml` de fixture de un lineamientos.yml típico (tarea 13): `('constructor', ['src/pages/A.tsx'])` → `ui` (con `npm run lint:ui`), no `negocio`; `('constructor', ['supabase/migrations/1.sql'])` → `backend`; `('disenador', ['src/pages/A.tsx'])` → `negocio`, `ui`, `ux`; `('revisor', [])` → las cuatro.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Commit** `feat: lineamientos del proyecto por rol y archivos`.

### Task 9: Contexto de arranque y auditoría de Lovable

**Files:**
- Create: `plugin/scripts/lib/contexto.mjs`, `plugin/scripts/hooks/session-start.mjs`, `plugin/scripts/lib/auditoria.mjs` (copiar `DFF/lib/auditoria.mjs` y lo que importa de `stack.mjs`: `AUTORES_LOVABLE`, `autoresExternos`, `esMigracion`), `plugin/scripts/lib/cli/auditar.mjs`
- Modify: `plugin/hooks/hooks.json` (SessionStart `startup|resume|clear|compact`)
- Test: `tests/contexto.test.mjs`

**Interfaces:**
- Consumes: `cargarProyecto`, `rqActivo`, `leerEstado`, `leerCola` (tarea 10; hasta entonces lista vacía), `commitsAuditables`.
- Produces: `textoArranque(raiz, { modeloSesion }): string` con, en este orden y una línea cada uno: `dev-lite · <id del proyecto>`; RQ activo y qué le falta para PROD (OK, seguridad, E2E, completa); cola nocturna (`n en cola`); resumen de la última noche (de `docs/noche/<última fecha>.md`, primeras 5 líneas de `## Resumen`); `Lineamientos: <áreas>`; aviso si `modeloSesion` no contiene `opus` ("La sesión principal es el control: usá Opus"); aviso de commits de Lovable sin auditar; "Noche en curso: no corras E2E ni cambies de rama en esta carpeta" si `lockNoche` está tomado por un proceso vivo. Se corta a 1500 caracteres. `lite auditar [--cerrar "<nota>"]` como en dev-fullflow.
- El modelo de la sesión sale de la entrada del hook (`model` si viene) o de `ANTHROPIC_MODEL`; si no se sabe, no se avisa.
- [ ] **Step 1: Test que falla**: el texto de un repo con RQ activo, cola de 2, informe de noche y 3 commits de Lovable mide ≤ 1500, contiene "2 en cola" y "Lovable"; con `modeloSesion: 'claude-sonnet-5-5'` contiene "usá Opus"; sin `.dev-fullflow` el hook no escribe nada.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Commit** `feat: contexto de arranque corto y auditoría de Lovable`.

### Task 10: Cola nocturna

**Files:**
- Create: `plugin/scripts/lib/cola.mjs`, `plugin/scripts/lib/cli/cola.mjs`
- Test: `tests/cola.test.mjs`

**Interfaces:**
- Produces: `docs/noche/cola.yml` = `{ rq: [{ codigo, agregado: ISO, hash_spec: string|null }], fijos: { suite_completa: 'diaria', seguridad_completa: 'semanal', auditoria: 'diaria' } }` (los `fijos` por defecto salen de `proyecto.noche.fijos` si existe). `hash_spec` = sha256 de `docs/rq/<código>/spec.md` al encolar, `null` si no hay spec (la noche lo diseña). `leerCola(raiz)`, `lite cola agregar <código>` (exige fila en el backlog; si no existe, error "abrilo antes con lite abrir"), `lite cola sacar <código>`, `lite cola listar`. `estadoEnCola(raiz, item): 'listo' | 'cambio-el-spec' | 'cerrado'`.
- [ ] **Step 1: Test que falla**: encolar con spec guarda el hash; modificar `spec.md` → `cambio-el-spec`; encolar sin spec → `hash_spec: null` y `listo`; encolar un código sin fila → error; RQ cerrado → `cerrado`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Commit** `feat: cola nocturna con hash del spec`.

### Task 11: Orquestación de la noche (plan, informe y skill)

**Files:**
- Create: `plugin/scripts/lib/noche.mjs`, `plugin/scripts/lib/cli/noche.mjs`, `plugin/skills/noche/SKILL.md`, `plugin/commands/noche.md`
- Test: `tests/noche.test.mjs`

**Interfaces:**
- Consumes: `leerCola`, `estadoEnCola`, `lockNoche`, `cargarProyecto`, `completaVigente`.
- Produces:
  - `capacidades(env = process.env): { docker: boolean, supabase_local: boolean, e2e: boolean, nube: boolean }` (`docker info` responde; `supabase status` responde; `e2e` = las dos anteriores; `nube` = `CLAUDE_CODE_REMOTE` definida).
  - `planNoche(raiz, { ahora, capacidades }): { trabajos: Array<{ tipo: 'rq'|'suite_completa'|'seguridad_completa'|'auditoria', codigo?, necesita: string[], estado: 'hacer'|'saltar', motivo? }> }` — RQ en orden de la cola hasta `noche.max_rq`; `cambio-el-spec` y `cerrado` → `saltar` con motivo; un trabajo cuyas `necesita` no están en `capacidades` → `saltar` ("queda para una noche en la PC"); `seguridad_completa` sólo si la última fue hace ≥ 7 días (de `docs/noche/*.md`).
  - `lite noche plan [--simular]` imprime el plan en JSON; `lite noche informe --datos <json>` escribe `docs/noche/AAAA-MM-DD.md` con `## Resumen` (5 líneas: PR abiertos, trabados, necesita tu respuesta, suite completa, seguridad), `## RQ` (uno por RQ: rama, PR, decisiones asumidas, dudas, intentos) y `## Saltados`; `lite noche lock tomar|soltar`.
  - `skills/noche/SKILL.md` (para la sesión principal en Opus): tomar el lock; `lite noche plan`; por cada RQ `hacer`: si ya existe la rama `noche/<código>` (noche anterior cortada), retomar su worktree y seguir desde el último commit; si no, `git worktree add ../<repo>-noche-<código> -b noche/<código> origin/main`; correr el proceso de la skill `dev-lite:ciclo` en modo noche dentro del worktree con los agentes de rol (`dev-lite:disenador` → `constructor` por tarea → `revisor` → `seguridad` si `tocaSensible` → `tester` con `lite e2e`), dos intentos por falla y si no, "trabado"; `gh pr create --base main --head noche/<código>` con el cuerpo del informe del RQ; nunca `gh pr merge` ni escrituras a PROD; hora de corte `noche.corte`: no empezar un RQ después; trabajos fijos con `DEV_LITE_NOCHE=1 lite e2e --completa`, el agente `seguridad` sobre `main` completo, `lite auditar`; al final `lite noche informe`, commit `docs(noche): informe AAAA-MM-DD [skip ci]` en `main` local sólo de `docs/noche/**` sin push (lo lleva el próximo push del día) y soltar el lock. Con `--simular`: sólo `lite noche plan --simular` e informe en pantalla, sin worktrees ni escrituras.
  - `commands/noche.md`: invoca la skill `dev-lite:noche` con los argumentos.
- [ ] **Step 1: Test que falla**: cola de 4 RQ con `max_rq: 3` → 3 `hacer` y 1 `saltar` ("límite de la noche"); RQ con spec cambiado → `saltar` "cambió desde que lo encolaste"; `capacidades` sin Docker → `suite_completa` `saltar` "queda para una noche en la PC"; `seguridad_completa` con la última hace 3 días → no aparece; `informe` escribe las tres secciones y el resumen tiene 5 líneas.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Commit** `feat: plan, informe y skill de la noche`.

### Task 12: Skill `ciclo` y comando `estado`

**Files:**
- Create: `plugin/skills/ciclo/SKILL.md`, `plugin/commands/estado.md`, `plugin/plantilla/.dev-fullflow/{proyecto.yml,reglas.md}`, `plugin/scripts/lib/cli/init.mjs`
- Test: `tests/ciclo.test.mjs`

**Interfaces:**
- `skills/ciclo/SKILL.md` ≤ 8000 caracteres, con: el proceso único de la spec §3 (encuadre → diseño y plan con `dev-lite:disenador` → construcción con `dev-lite:constructor` por tarea → revisión con `dev-lite:revisor` → seguridad con `dev-lite:seguridad` si toca `sensible` → `lite e2e` → PR a `main` → OK de PROD → PROD según `circuito_prod` → `lite cerrar`); la tabla día/noche de la spec §3; mockup opcional sólo de día (una línea al usuario, sólo si el RQ toca pantallas y podría servir); formato de **Decisión asumida** en `spec.md` (`### Decisión asumida: <tema>` con elegido, alternativas descartadas y por qué); dudas de riesgo → `## Necesita tu respuesta` en `spec.md` y el RQ queda frenado; siempre pasar `model` a agentes de terceros; journey obligatorio en el diseño de todo RQ que toca pantallas.
- `lite init`: copia `plantilla/.dev-fullflow/` al repo sólo si no existe `.dev-fullflow/`; si existe, sólo agrega `lineamientos.yml` si falta.
- [ ] **Step 1: Test que falla**: `SKILL.md` existe, mide ≤ 8000 caracteres y contiene "Decisión asumida", "Necesita tu respuesta", "lite ok-prod" y los seis nombres de agente; `lite init` sobre un repo sin `.dev-fullflow` crea los tres archivos; sobre uno con `proyecto.yml` no lo pisa y agrega `lineamientos.yml`.
- [ ] **Step 2:** FAIL. **Step 3:** escribir la skill, el comando y `init`. **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Commit** `feat: skill del ciclo único, comando estado e init`.

### Task 13: Instalación en el proyecto piloto y medición para la prueba comparativa

**Files (repo dev-lite):**
- Create: `plugin/scripts/lib/medir.mjs`, `plugin/scripts/lib/cli/medir.mjs`
- Test: `tests/medir.test.mjs`

**Files (repo del proyecto piloto, en un RQ abierto con dev-lite; `.dev-fullflow/` lo edita ese RQ):**
- Create: `.dev-fullflow/lineamientos.yml` con la tabla de la spec §8 (negocio: `docs/negocio/reglas.md`, `docs/arq/`, `docs/contexto.md`, `.dev-fullflow/adr/`; ui: `docs/estandares/ui-ux.md`, `docs/estandares/hoja-estilos/`, rutas `src/components/**`, `src/pages/**`, verificar `npm run lint:ui`; ux: `docs/estandares/ui-ux.md`, mismas rutas, roles disenador y revisor; backend: `CLAUDE.md#Base de datos`, `.dev-fullflow/reglas.md`, rutas `supabase/**`, `src/lib/data/**`, verificar `npm run test:db` y `npx tsc --noEmit`)
- Modify: `.dev-fullflow/proyecto.yml` (`noche: { max_rq: 3, corte: "07:00" }`, `tests.sql: "npx supabase test db"`, `tests.unit_completa: "npm test"`)

**Interfaces:**
- Produces: `medirRq(raiz, codigo): { minutos: number, tokens_entrada: number, tokens_salida: number, agentes: { opus: number, sonnet: number }, rojos_e2e: number, intervenciones: number }` — minutos de `abierto` a `cerrado`; tokens sumando `message.usage` de los transcripts de `estado.transcripts`; agentes de `docs/log/agentes.jsonl`; intervenciones = mensajes del usuario en esos transcripts. `lite medir <código>…` imprime una tabla.
- [ ] **Step 1: Test que falla**: con dos transcripts de fixture con `usage` conocido y un `agentes.jsonl` de 3 líneas, `medirRq` devuelve los totales exactos.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `node --test tests/` → PASS. **Step 5: Commit** `feat: medición por RQ para la prueba comparativa`.
- [ ] **Step 6: Publicar el repo** `nkick25/dev-lite` (privado) y registrar el marketplace en esta PC: `claude plugin marketplace add nkick25/dev-lite` y `claude plugin install dev-lite@dev-lite --scope user` (con OK del usuario: crea un repo en GitHub).
- [ ] **Step 7: Convivencia en el proyecto piloto:** apagar dev-fullflow sólo en ese repo y prender dev-lite (`enabledPlugins` en `.claude/settings.local.json` del proyecto: `"dev-fullflow@dev-fullflow": false`, `"dev-lite@dev-lite": true`). Lo escribe el usuario (el archivo es de permisos y configuración local). Verificar en una sesión nueva que el arranque muestra `dev-lite · <id del proyecto>` y no el de dev-fullflow.
- [ ] **Step 8: Tarea programada:** en esta PC, una tarea diaria a la 01:00 que corre `claude -p "/dev-lite:noche" --model opus` en la carpeta del proyecto (por la app de Claude o el Programador de tareas de Windows, a elección del usuario). Primera corrida con `--simular`, revisar el plan con el usuario, después real.
- [ ] **Step 9: Línea de base:** `lite medir` no sirve para los RQ de dev-fullflow (no tienen `transcripts`); tomar de esos RQ minutos (`estado.yml`) y, si el usuario los tiene, tokens por sesión; anotar la tabla de base en `docs/analisis/2026-11-30-e2e-completo-por-rq.md` o un `docs/analisis/prueba-dev-lite.md` nuevo.

---

## Execution notes

- Tareas 1–3 son la base de todo; 4–6 dependen de 2; 7 y 8 sólo de 1; 9 de 2 y 10; 11 de 6, 10 y 7; 12 de 7, 8 y 11; 13 al final.
- Las tareas 4 y 7 son las de mayor riesgo (compuertas que fallan cerradas): revisión con Opus antes de seguir.

### Task 14: Base documental y sistema de diseño (spec §13)

**Files:**
- Create: `plugin/scripts/lib/docs.mjs`, `plugin/scripts/lib/cli/docs.mjs`, `plugin/plantilla/docs/{backlog.md,negocio/reglas.md,arq/README.md,estandares/ui-ux.md}`, `plugin/plantilla/docs/log/changelog/.gitkeep`
- Modify: `plugin/scripts/lib/contexto.mjs` (dos líneas nuevas), `plugin/scripts/lib/lineamientos.mjs` + `cli/lineamientos.mjs` (link del sistema de diseño en ui/ux), `plugin/scripts/lib/cli/init.mjs` (lineamientos.yml con las rutas), `plugin/plantilla/.dev-fullflow/proyecto.yml` (claves `documentacion` y `diseno`), `plugin/skills/ciclo/SKILL.md` (≤ 8000 caracteres), `plugin/scripts/lite.mjs` (uso)
- Test: `tests/docs.test.mjs`

**Interfaces:**
- `PIEZAS = ['backlog','changelog','negocio','arq','ui_ux']`; `rutasDocs(raiz, proyecto): { base: string, rutas: Record<pieza, string> }` — `base` = `documentacion.repo` resuelto (relativo a `raiz` o absoluto; tiene que existir y ser un directorio; si no, error en castellano) o `raiz`.
- `estadoDocs(raiz, proyecto): Array<{ pieza, ruta, existe: boolean }>` (una carpeta "existe" si tiene al menos un archivo además de `.gitkeep`).
- `crearDocs(raiz, proyecto, piezas?): string[]` (rutas creadas; nunca pisa; rutas siempre dentro de `base`).
- `sistemaDiseno(proyecto, env = process.env): string | null` — `proyecto.diseno.sistema` o `env.DEV_LITE_DISENO_URL`; sólo `https://` (otro valor → null).
- CLI: `lite docs` (una línea por pieza: `✓|✗ <pieza> · <ruta>` + `Sistema de diseño: <link | sin enlazar>`), `lite docs crear [<pieza>…]`.
- Contexto: `Docs: faltan <piezas separadas por coma> (lite docs crear)` y `Sistema de diseño: sin enlazar (diseno.sistema o DEV_LITE_DISENO_URL)` sólo cuando corresponde; ninguna de las dos es un aviso de seguridad (se pueden recortar).

- [ ] **Step 1: Tests que fallan**: defaults sin `documentacion`; `documentacion.repo` a otra carpeta temporal → rutas bajo esa carpeta; `repo` inexistente → error; `crearDocs` crea las 5 y una segunda vez no crea nada ni pisa un archivo editado; pieza con `..` en la ruta configurada → error; `sistemaDiseno` con `diseno.sistema`, con la variable de entorno, con `http://` (null); `lite docs` lista ✓/✗; contexto con 2 piezas faltantes y sin link muestra las dos líneas y sigue ≤ 1500; `init` arma `lineamientos.yml` con las rutas; `lite lineamientos --rol disenador --archivos src/pages/A.tsx` incluye el link en ui y ux.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat: base documental y sistema de diseño enlazado`.
