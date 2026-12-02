# dev-lite

Plugin de Claude Code que usa Superpowers tal como viene y le suma una capa chica de garantías:

- **PROD sólo con el OK del usuario.** Un hook niega todo push, merge de PR o escritura de Supabase a PROD hasta que haya una frase del usuario registrada para el RQ, y hasta que lo que se publica sea lo que se aprobó.
- **Seguridad seria sobre lo sensible.** Si el diff toca las rutas que el proyecto marca como `sensible`, hace falta una pasada de seguridad sin críticos sobre el último commit.
- **Modelos por rol.** Opus diseña, revisa y audita; Sonnet construye, prueba y explora. Un subagente sin modelo explícito se rechaza.
- **Trazabilidad en el repo del proyecto:** backlog, changelog, log de RQ y de agentes. El plugin no guarda nada fuera del repo.
- **Lineamientos por rol** (qué documentos leer y qué comandos correr según los archivos que se tocan) y una **corrida nocturna** que hace el ciclo completo sin supervisión y espera al usuario sólo para el pase a PROD.

El diseño completo está en [`docs/spec.md`](docs/spec.md).

## Instalación

Dentro de Claude Code, en el proyecto donde lo querés usar:

```
/plugin marketplace add nkick25/dev-lite
/plugin install dev-lite@dev-lite
```

Instalalo **a nivel proyecto** (scope `project`), no de usuario: así sólo actúa en los repos que lo piden. Requiere Node 18 o más y `git`; `gh` si el proyecto usa PRs.

dev-lite y otros plugins de ciclo que también actúan sobre `.dev-fullflow/` (por ejemplo `dev-fullflow`) no se activan juntos en el mismo repo: apagá el otro en ese repo (`"<plugin>@<marketplace>": false` en `enabledPlugins` de `.claude/settings.local.json`).

## Primeros pasos

La CLI es `node "${CLAUDE_PLUGIN_ROOT}/scripts/lite.mjs"` (en esta guía, `lite`). Sin argumentos imprime el uso.

1. `lite init` crea `.dev-fullflow/` en la raíz del repo con una plantilla comentada: `proyecto.yml`, `lineamientos.yml` y `reglas.md`. Completá `proyecto.yml` con lo que uses; todo es opcional.
2. `lite docs crear` arma la base documental que falte (backlog, changelog, reglas de negocio, arquitectura, UI/UX) sin pisar nada. `lite docs` lista qué hay.
3. `lite abrir <código> --tipo rq|bug --tarea "<tarea>"` abre un RQ: crea `docs/rq/<código>/` y la fila del backlog. A partir de ahí, la skill `ciclo` guía el proceso.

Comandos de Claude Code: `/dev-lite:estado` (RQ activo y qué le falta) y `/dev-lite:noche [--simular]`.

## El ciclo

Encuadre → diseño y plan (`dev-lite:disenador`) → construcción con TDD (`dev-lite:constructor`) → revisión (`dev-lite:revisor`) → seguridad si toca rutas `sensible` (`dev-lite:seguridad`) → E2E del RQ (`lite e2e`) → PR a `main` → OK de PROD → PROD → cierre (`lite cerrar`).

Agentes de rol: `disenador`, `revisor` y `seguridad` corren con `opus`; `constructor`, `tester` y `explorador`, con `sonnet`.

Otros comandos: `lite estado`, `lite seguridad registrar`, `lite ok-prod "<frase>"`, `lite cola agregar|sacar|listar`, `lite auditar`, `lite medir <código>…`, `lite lineamientos --rol <r> --archivos <a…>`.

## Día y noche

El proceso es el mismo; cambia quién resuelve las dudas.

- **De día** las dudas de diseño y de riesgo se le consultan al usuario.
- **De noche** (`/dev-lite:noche`, desde una tarea programada o una rutina) el diseñador resuelve las dudas de diseño y las anota como *Decisión asumida*; las de riesgo dejan el RQ en *Necesita tu respuesta* y sigue con el siguiente. Procesa la cola (`docs/noche/cola.yml`, se llena de día con `lite cola agregar <código>`), hasta `noche.max_rq` RQ y sin empezar nada pasada la hora de `noche.corte`. Además corre los trabajos fijos (suite completa, seguridad completa, auditoría de agentes externos) y deja `docs/noche/AAAA-MM-DD.md`. **Nunca mergea, nunca escribe en PROD y nunca edita `.dev-fullflow/`.**
- **El OK de un PR nocturno se da de día**, en una sesión de Claude Code parada en la rama del PR (`noche/<código>`): `lite abrir <código>` retoma el RQ, el usuario escribe su frase y se registra con `lite ok-prod "<su frase>"`. Con eso la compuerta deja pasar el merge o el push.

## Compuertas

Las aplican hooks; no se negocian.

**PROD.** PROD es un `git push` o el merge de un PR a una rama de PROD (`main` por defecto, o las `ramas_prod` del repo), y una escritura del conector de Supabase (`apply_migration`, `deploy_edge_function`, `execute_sql` que no es de lectura, entre otras). Un push que no se puede resolver (`--all`, `--mirror`, variables) cuenta como PROD. Sin el OK del RQ activo se deniega, y con OK se exige, en orden:

1. que el OK sea posterior al último cambio de código del RQ (`lite ok-prod` ata el OK al commit);
2. que lo que se publica sea lo aprobado: el origen del push es `HEAD` (o difiere de él sólo en `docs/rq/<código>/`) y la cabeza del PR es el commit del OK (`gh pr view` tiene que poder leerla); el push o el merge tienen que ir **solos en su comando**: si antes, en la misma línea, hay un `git` que mueve HEAD o ramas (`pull`, `merge`, `rebase`, `reset`, `checkout`, `switch`, `cherry-pick`, `commit`, `branch -f`, `fetch` con refspec local…), se deniega; tiene que correr en el repo del proyecto (`git -C <otro repo>` se deniega); y `gh pr merge --auto` sólo pasa con `--match-head-commit <sha del commit aprobado>`;
3. el `circuito_prod` del proyecto (por ejemplo, migraciones aplicadas a PROD antes del push);
4. la pasada de seguridad vigente, si el diff toca `sensible.rutas`;
5. el E2E del RQ en verde, sobre árbol limpio y sobre el último commit;
6. la última corrida completa nocturna en verde, de menos de 36 h y de un commit ancestro de la base del RQ.

**OK de PROD.** Es una frase del usuario, una por RQ, que `lite ok-prod` verifica contra el transcript de la conversación (mensaje u oración entera, posterior al último commit, nunca reutilizada).

**Seguridad.** `dev-lite:seguridad` revisa el diff con el checklist de `plugin/general/seguridad.md` (y `claude-security` y los advisors de Supabase si están disponibles) y registra la pasada con `lite seguridad registrar`. Vale sobre el commit registrado.

**Modelos.** Un agente de rol con otro modelo se niega; un genérico (`general-purpose`) exige `model` `opus` o `sonnet`. Sólo corre dentro de proyectos con `.dev-fullflow/proyecto.yml`.

Las compuertas de PROD, seguridad y modelos fallan cerradas (si el hook no puede evaluar, deniegan); el resto falla abierto con un aviso.

## Referencia de `.dev-fullflow/proyecto.yml`

Todo es opcional. La plantilla (`lite init`) trae cada clave comentada.

| Clave | Qué hace |
|---|---|
| `id` | Nombre corto del proyecto (lo muestra el arranque y nombra los locks). |
| `repos[].nombre` | Nombre del repo (carpeta o remoto `origin`). |
| `repos[].push_prod` | `false` = un push a ese repo no cuenta como PROD. |
| `repos[].ramas_prod` | Ramas que son PROD en ese repo (default `[main]`). |
| `ramas_prod` | Ramas PROD por defecto para los repos que no declaran las suyas. |
| `entornos.prod.supabase_refs` | Refs de los proyectos de Supabase que son PROD. Con un `project_id` fuera de la lista no se exige OK; sin lista o sin `project_id`, sí. |
| `circuito_prod[].paso` | Pasos previos a publicar. `sql…` exige que las migraciones nuevas del RQ estén aplicadas a PROD (las registra el hook al ver un `apply_migration` exitoso). |
| `sensible.rutas` | Globs de rutas que exigen pasada de seguridad. |
| `tests.unit` | Tests del RQ; `{archivos}` = los archivos tocados (lo leen los agentes). |
| `tests.e2e` | Comando del E2E; `{specs}` = los specs elegidos. Si sale con 78, el entorno no está listo (no cuenta como rojo). |
| `tests.e2e_url` | URL base del E2E (se pasa como `E2E_URL` y `BASE_URL`). |
| `tests.unit_completa` | Suite unitaria completa (corrida nocturna). |
| `tests.sql` | Tests de base de datos (corrida nocturna y pasada de seguridad). |
| `modelos` | `{ "<agente de terceros>": opus\|sonnet }`: modelo esperado de agentes de terceros. Los agentes de rol no se tocan. |
| `noche.max_rq` | RQ máximos por noche (default 3). |
| `noche.corte` | Hora `HH:MM` a partir de la cual no se empieza nada (default `07:00`). |
| `noche.fijos` | Frecuencia (`diaria`\|`semanal`) de `suite_completa`, `seguridad_completa` y `auditoria`. `{}` apaga todos; sin la clave corren los de por defecto. |
| `noche.necesita` | Lo que la noche exige de la PC: `docker`, `supabase_local`. Sin declararlo: ambos si hay `tests.sql` o `datos.motor: supabase`; si no, nada. |
| `noche.preparar` | Comando que prepara cada worktree de la noche (por ejemplo `npm ci`). |
| `noche.copiar` | Archivos sin versionar que se copian al worktree. Cada uno tiene que estar en el `.gitignore`. |
| `agentes_externos.nombre` / `.autores` | Agentes que commitean sin el plugin (Lovable u otros) y sus autores de git, para `lite auditar`. (`lovable.autores` y `lovable.proyectos` son la forma vieja, todavía leída.) |
| `datos.motor` | Motor de datos (`supabase` activa las necesidades de Docker y Supabase local en la noche). |
| `datos.migraciones` | Globs de las carpetas de migraciones, si no son las habituales (`**/migrations/**`). Las usan el `circuito_prod` y la auditoría. |
| `documentacion.repo` | Otro repo donde viven los documentos (ruta absoluta o relativa); vacío = este repo. |
| `documentacion.rutas.backlog` / `.changelog` / `.negocio` / `.arq` / `.ui_ux` | Dónde está cada pieza de la base documental, dentro de ese repo. |
| `diseno.sistema` | Link `https://` a un sistema de diseño hecho en Claude (o variable `DEV_LITE_DISENO_URL`). |

## Referencia de `.dev-fullflow/lineamientos.yml`

Un índice de qué leer y qué correr, que apunta a documentos que ya existen en el repo. `lite lineamientos --rol <rol> --archivos <…>` imprime sólo lo que corresponde, y cada agente de rol lo corre al empezar.

```yaml
areas:
  ui:
    docs: [docs/estandares/ui-ux.md]   # archivos o carpetas; "archivo#título" apunta a una sección
    rutas: [src/components/**]         # globs; vacío = todo el repo
    roles: [disenador, constructor, revisor]
    verificar: [npm run lint:ui]       # comandos que corre el revisor
```

Cada área tiene `docs`, `rutas`, `roles` (`disenador`, `constructor`, `revisor`, `seguridad`, `tester`, `explorador`) y `verificar`. La plantilla trae cuatro: `negocio`, `ui`, `ux` y `backend`.

## Límites de confianza

dev-lite ordena el trabajo de un agente que colabora; no es una barrera contra un agente decidido a esquivarla.

- `docs/rq/<código>/estado.yml` (OK de PROD, E2E, seguridad) y `docs/noche/ultima-completa.yml` los puede escribir el propio agente: son un registro, no una firma. Lo que no puede fabricar a ciegas es la frase del OK, que se contrasta con el transcript.
- Los transcripts se leen de `~/.claude/projects/` (o `CLAUDE_CONFIG_DIR`): la verificación de la frase confía en que esa carpeta es del harness.
- La compuerta lee el comando que ve el hook: la indirección por scripts (`bash ./x.sh`, `npm run …`, `pwsh -File …`) no se detecta, y un `gh $X` cuyo subcomando sale de una variable tampoco.
- `circuito_prod` sólo comprueba que las migraciones del RQ estén registradas como aplicadas (pasos `sql…`); no evalúa el orden entre pasos (`despues_de` no se evalúa).
- `noche.copiar` sólo copia archivos ignorados por git: cada ruta tiene que estar en el `.gitignore`, o `lite noche preparar` falla sin copiar nada. La noche nunca corre `git add -A` ni `git add .`: stagea rutas explícitas.
- La comparación de lo que se publica se hace con el HEAD y las ramas del momento del hook: por eso el push va solo en su comando. Un script o un alias que mueva ramas antes de publicar queda fuera de lo que se ve (ver la indirección por scripts).
- Cada llamada a un subagente se registra en `docs/log/agentes.jsonl`; ese archivo no cuenta como cambio de código.

## Tests

`npm test` corre `node --test` sobre `tests/` (repos git temporales, sin red).

## Licencia

Todos los derechos reservados (`UNLICENSED`). Autor: Nico Lopez.
