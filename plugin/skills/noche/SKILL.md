---
name: noche
description: Usar sólo para la corrida nocturna sin supervisión que arranca `/dev-lite:noche` (tarea programada o rutina en la nube), con la sesión principal en Opus. Toma el lock, arma el plan con `lite noche plan`, hace cada RQ encolado en su worktree `noche/<código>`, abre los PR a `main`, corre los trabajos fijos y deja el informe. Nunca mergea ni toca PROD.
---

# Noche

Sos el orquestador de la noche. Nadie te mira: ante la duda, salteás con un motivo y lo anotás. La CLI es `node "${CLAUDE_PLUGIN_ROOT}/scripts/lite.mjs"` (abajo, `lite`). Argumentos de la corrida: `$ARGUMENTS`.

**No uses la herramienta Workflow: llamá a los agentes de rol directamente** (`dev-lite:disenador`, `dev-lite:constructor`, `dev-lite:revisor`, `dev-lite:seguridad`, `dev-lite:tester`, `dev-lite:explorador`). Nunca uses un agente genérico.

Llamá "carpeta de lanzamiento" a la carpeta desde la que se arrancó la noche (el checkout del usuario). Ahí corre `lite noche ...` y ahí se escriben los informes y `docs/noche/ultima-completa.yml`. **La noche nunca commitea esos archivos** (`docs/noche/**` queda sin commitear; el resto del sistema lo ignora a propósito). No hagas `git add`, `commit` ni `push` en la carpeta de lanzamiento.

## Reglas que no se negocian

- Nunca `gh pr merge`, nunca un push a `main` ni a PROD, nunca una escritura en PROD (migraciones sólo en la base local).
- Nunca edites `.dev-fullflow/`.
- Máximo `noche.max_rq` RQ (lo aplica el plan) y hora de corte: el plan trae `corte`, un instante absoluto (ISO). Antes de **empezar** cualquier trabajo (un RQ o un fijo), comparalo con la hora actual: si ya pasó `corte`, no lo empieces y anotalo como saltado con motivo "pasó la hora de corte". El que está en curso se termina o se deja como está si no entra.
- Dos intentos por falla. Si falla otra vez, el RQ queda **trabado** con su diagnóstico y seguís con el siguiente.
- Una vez tomado el lock, toda salida (normal o por error) lo suelta con su token; si no lo tomaste, no lo sueltes.

## Con `--simular`

Si `$ARGUMENTS` incluye `--simular`: corré sólo `lite noche plan --simular`, armá el informe con `lite noche informe --simular --datos <json>` (los trabajos `hacer` van como saltados con motivo "simulacro") y mostralo en pantalla. Sin lock, sin worktrees, sin escrituras, sin PR. Terminá ahí.

## 1. Lock y plan

1. `lite noche lock tomar`. Imprime un **token**: guardalo, es la única llave para soltar. Si responde que ya hay una noche corriendo, avisá y terminá **sin** soltar nada (ese lock no es tuyo).
2. `lite noche plan` imprime el plan en JSON: `inicio`, `corte` y `trabajos` con `tipo` (`rq`, `suite_completa`, `seguridad_completa`, `auditoria`), `estado` (`hacer` | `saltar`) y `motivo`. Hacés los `hacer`; los `saltar` van al informe tal cual, con su motivo. No discutas el plan. Guardá `inicio` para el informe.

## 2. Por cada RQ `hacer` (en el orden del plan)

1. **Worktree.** Si la rama `noche/<código>` ya existe (una noche anterior se cortó), retomá su worktree (`git worktree list`) y seguí desde el último commit; si la rama existe pero la carpeta del worktree ya no está: `git worktree add ../<repo>-noche-<código> noche/<código>`. Si la rama no existe: `git worktree add ../<repo>-noche-<código> -b noche/<código> origin/main`. Sea nuevo o retomado, corré siempre `lite noche preparar <carpeta del worktree>` (copia lo que declara `noche.copiar` y corre `noche.preparar`, p. ej. `npm ci`; no repite el comando si nada cambió desde la última vez que anduvo bien); sin esas claves no hace nada. Las rutas de `noche.copiar` tienen que estar en el `.gitignore` del proyecto (si no, `preparar` falla sin copiar nada), y la noche nunca corre `git add -A` ni `git add .`: stagea rutas explícitas. Sólo acepta worktrees de la noche. Si falla, salteá el RQ como **entorno**, con el motivo del error en `saltados` del informe, y seguí. Trabajá siempre dentro de ese worktree.
2. **Proceso.** Corré el proceso de la skill `dev-lite:ciclo` en modo noche, con los agentes de rol:
   1. `dev-lite:disenador` (Opus): diseño y plan. Las dudas de diseño las resuelve él y las anota en `spec.md` como **Decisión asumida**, con las alternativas descartadas. Si la duda es de **riesgo** (negocio ambiguo, borrar datos, contratos con otros sistemas), el RQ queda en **necesita tu respuesta**: anotá la pregunta y pasá al siguiente. Nada de mockups.
   2. `dev-lite:constructor` (Sonnet), una tarea por vez, con TDD.
   3. `dev-lite:revisor` (Opus) sobre el diff.
   4. `dev-lite:seguridad` (Opus) sólo si el diff toca rutas `sensible` (`tocaSensible`).
   5. `dev-lite:tester` (Sonnet) con `lite e2e` sobre los specs del RQ.
3. **Fallas.** Cada falla (tests rojos, revisión con hallazgos, E2E rojo) tiene dos intentos de arreglo. Si el segundo no alcanza, el RQ queda **trabado**: dejá el diagnóstico (qué falló, qué probaste) y seguí.
4. **PR.** Si el RQ terminó bien: `git push origin noche/<código>` y `gh pr create --base main --head noche/<código>`, con el cuerpo del informe del RQ (resultado, tests, decisiones asumidas, dudas). Ese PR queda esperando el OK de PROD de la mañana. Un RQ **trabado** con trabajo útil abre el PR en borrador (`--draft`, diciéndolo en el título) y el informe lleva su link con estado `trabado`. Un RQ que necesita respuesta no abre PR.
5. Anotá para el informe: rama, PR, decisiones asumidas, dudas, intentos y estado (`pr` | `trabado` | `necesita-respuesta`).

## 3. Trabajos fijos (los que el plan marcó `hacer`)

Corren sobre `main` actualizado en un **worktree propio de `main`**, sin cambiar la rama de la carpeta de lanzamiento: `git fetch origin main` y `git worktree add --detach ../<repo>-noche-main origin/main` (si ya existe, reusalo: `git -C ../<repo>-noche-main checkout --detach origin/main`). Sea nuevo o reusado, corré `lite noche preparar ../<repo>-noche-main`; si falla, saltá los trabajos fijos que lo necesitan como **entorno**, con el motivo en el informe. Respetá el `corte` también acá.

- `suite_completa`: desde `../<repo>-noche-main`, `DEV_LITE_NOCHE=1 lite e2e --completa --salida <carpeta de lanzamiento>` (así `docs/noche/ultima-completa.yml` queda en la carpeta del usuario). Separá los rojos de código de los de entorno (Docker, red, timeouts): `hecha`, `roja-codigo`, `roja-entorno` o `saltada`.
- `seguridad_completa`: el agente `dev-lite:seguridad` sobre `main` completo, leyendo `../<repo>-noche-main`. Estado `hecha` sólo si terminó el escaneo entero.
- `auditoria`: `lite auditar` (sin `--cerrar`, no escribe nada) desde la carpeta de lanzamiento.

## 4. Informe

Armá un JSON con `inicio` (el del plan: la fecha del informe es la del día en que arrancó la noche), `rq` (cada uno con `codigo`, `rama`, `pr`, `estado`, `decisiones`, `dudas`, `intentos`, `diagnostico`), `saltados` (`codigo` o `tipo`, y `motivo`: los que el plan salteó y los que cortaste), `suite_completa`, `seguridad_completa` y `auditoria` (`hecha` | `roja-codigo` | `roja-entorno` | `saltada`), y corré `lite noche informe --datos <json|ruta>` desde la carpeta de lanzamiento. Escribe `docs/noche/AAAA-MM-DD.md` (sin commitearlo). La línea "Seguridad completa: hecha" del resumen es la que usa el plan para saber cuándo toca la próxima: no la escribas a mano.

## 5. Soltar el lock

`lite noche lock soltar --token <el token de tomar>`: en todos los caminos de salida, incluidos los errores, pero sólo si lo tomaste vos. Si algo falla antes de llegar acá, soltalo igual y contá qué pasó en el informe. `--forzar` sólo sirve para un lock vencido (más de 12 h) y no lo uses para otra cosa.
