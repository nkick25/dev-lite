// Compuerta de PROD: ¿esta herramienta publica? Si sí, exige el OK de PROD del RQ activo y, en orden, el circuito_prod,
// la pasada de seguridad, el E2E del RQ y la corrida completa nocturna.
//
// PROD = `git push` o merge de un PR a una rama de `repos[].ramas_prod` (default ['main']) de un repo cuyo
// `push_prod` no sea false, o una escritura del conector de Supabase (apply_migration, execute_sql que no es de lectura,
// deploy_edge_function). Lo que no se puede resolver (push --all, base de un PR ilegible) se trata como PROD.
// Fuera de un proyecto dev-lite (sin .dev-fullflow/proyecto.yml hacia arriba) no hay nada que evaluar.
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buscarRaiz, cargarProyecto } from './proyecto.mjs';
import { leerEstado, rqActivo, rutasDelRq, soloDocsDelRq, soloDocsEntre } from './rq.mjs';
import { operaciones, baseDePrConGh, headDePrConGh } from './git-ops.mjs';
import { entradaSoloLectura } from './sql.mjs';
import { pasadaVigente } from './seguridad.mjs';
import { e2eVigente, completaVigente } from './e2e.mjs';
import { esMigracion } from './auditoria.mjs';

export const MENSAJE_SIN_OK = 'PROD sin OK: pedile al usuario el OK de PROD y registralo con lite ok-prod "<su frase>".';

// Dependencias reemplazables (los tests inyectan las suyas).
export const DEPS_POR_DEFECTO = {
  pasadaVigente: ({ raiz, proyecto, estado }) => pasadaVigente(raiz, proyecto, estado),
  e2eVigente: ({ raiz, estado }) => e2eVigente(raiz, estado),
  completaVigente: ({ raiz, estado, proyecto }) => completaVigente(raiz, estado, new Date(), proyecto),
  baseDePr: baseDePrConGh,
  headDePr: headDePrConGh,
};

const TERMINALES = [['start_process', 'command'], ['run_in_terminal', 'command'], ['execute_command', 'command'], ['interact_with_process', 'input']];
// Misma lista que MCP_CRITICAS de hooks/pre-tool.mjs (un test las compara).
const MCP_PROD = [
  'apply_migration', 'execute_sql', 'deploy_project', 'deploy_edge_function', 'merge_branch', 'reset_branch',
  'restore_project', 'pause_project', 'query_database', 'respond_to_approval',
];
// Herramientas que llevan SQL: sólo la lectura pura pasa sin OK.
const CON_SQL = ['execute_sql', 'query_database'];

const lista = (x) => (Array.isArray(x) ? x : []);
const esObjeto = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const sufijo = (nombre, s) => nombre.toLowerCase().endsWith(`__${s}`);

// Entrada de `repos` que corresponde a la carpeta (por nombre de carpeta o del remoto origin), o null.
function entradaDelRepo(proyecto, raiz) {
  const nombres = new Set([basename(raiz).toLowerCase()]);
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: raiz, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 });
  if (r.status === 0) nombres.add(basename(r.stdout.trim().replace(/\.git$/i, '')).toLowerCase());
  return lista(proyecto?.repos).find((x) => esObjeto(x) && typeof x.nombre === 'string' && nombres.has(x.nombre.toLowerCase())) ?? null;
}

const ramasProd = (proyecto, entrada) => {
  const r = lista(entrada?.ramas_prod).length ? entrada.ramas_prod : lista(proyecto?.ramas_prod).length ? proyecto.ramas_prod : ['main'];
  return r.filter((x) => typeof x === 'string');
};

/** ¿La operación va a PROD? (async porque resolver la base de un PR puede consultar a gh). */
async function esProd(op, proyecto, deps) {
  const entrada = entradaDelRepo(proyecto, op.raiz);
  if (entrada?.push_prod === false) return false;
  const ramas = ramasProd(proyecto, entrada);
  if (op.op === 'push') return op.amplio || op.destinos.length === 0 || op.destinos.some((d) => ramas.includes(d));
  const base = op.amplio ? null : await deps.baseDePr(op);
  return !base || ramas.includes(base);
}

const nombreMigracion = (ruta) => basename(ruta).replace(/\.sql$/i, '');
const sinVersion = (n) => n.replace(/^\d+_/, '');

// circuito_prod con un paso sql: las migraciones nuevas del RQ (las carpetas de `datos.migraciones`, o `**/migrations/**`) tienen que estar en estado.migraciones_prod.
function faltaCircuito(raiz, proyecto, estado, codigo) {
  const pasos = lista(proyecto?.circuito_prod).map((p) => (typeof p?.paso === 'string' ? p.paso.toLowerCase() : ''));
  if (!pasos.some((p) => p.startsWith('sql'))) return null;
  const migraciones = rutasDelRq(raiz, estado).filter((r) => /\.sql$/i.test(r) && esMigracion(r, proyecto) && existsSync(`${raiz}/${r}`));
  const hechas = new Set(lista(estado.migraciones_prod).map((n) => String(n)));
  const faltan = migraciones.map(nombreMigracion).filter((n) => !hechas.has(n) && !hechas.has(sinVersion(n)));
  if (faltan.length === 0) return null;
  return `PROD bloqueado por circuito_prod: faltan aplicar a PROD las migraciones del RQ ${codigo}: ${faltan.join(', ')}. Aplicalas con apply_migration (una por una, en orden) antes del push.`;
}

const NO_APROBADO = (que) => `PROD bloqueado: lo que se publica no es lo que se aprobó (${que}). El OK de PROD vale para el HEAD de este RQ: publicá HEAD (git push origin HEAD:main) o el PR de esta rama.`;

// Lado fuente de un refspec: lo que está antes de ":" (sin "+"); sin ":" el origen es el propio nombre.
const fuenteDe = (refspec) => {
  const sinMas = refspec.replace(/^[+]/, '');
  const k = sinMas.indexOf(':');
  return k === -1 ? sinMas : sinMas.slice(0, k);
};

/** Commit al que resuelve `ref` en `dir`, o null (nombre ilegible, inexistente o que parece una opción). */
function resolverCommit(dir, ref) {
  if (!ref || ref.startsWith('-') || /[\s]/.test(ref)) return null;
  const r = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

/**
 * Lo que se publica tiene que ser lo aprobado: en un push, el origen de cada refspec es HEAD o un commit que difiere de
 * HEAD sólo en docs/rq/<código>/ (y ACTIVO, agentes.jsonl); en un merge de PR, la cabeza del PR es el commit del OK o
 * difiere de él sólo en esas rutas. Lo que no se puede resolver (--all, --mirror, otra rama, PR ilegible) se deniega.
 */
async function publicaOtraCosa(raiz, ops, estado, codigo, deps) {
  for (const op of ops) {
    if (op.movido) return 'PROD bloqueado: un comando anterior de la misma línea mueve HEAD o ramas. Corré el push solo, en su propio comando, para que la compuerta compare lo que se publica.';
    if (op.fuera) return NO_APROBADO('el comando publica desde una carpeta que no es de este proyecto, así que no se puede comparar con el OK');
    if (op.op === 'push') {
      if (op.amplio) return NO_APROBADO('el push no se puede resolver a una sola rama: --all, --mirror, una variable…');
      const cabeza = resolverCommit(op.dir, 'HEAD');
      for (const refspec of op.refspecs.filter((x) => x !== '')) {
        const origen = fuenteDe(refspec);
        const commit = origen === 'HEAD' || origen === '@' ? cabeza : resolverCommit(op.dir, origen);
        if (!commit || !cabeza) return NO_APROBADO(`no pude resolver el origen "${origen}" del push`);
        if (commit !== cabeza && !soloDocsEntre(raiz, commit, cabeza, codigo)) return NO_APROBADO(`"${origen}" no es el HEAD de este RQ`);
      }
    } else if (op.op === 'merge-pr') {
      const cabeza = op.amplio ? null : await deps.headDePr(op);
      if (!cabeza || !/^[0-9a-f]{40}$/i.test(cabeza)) return NO_APROBADO('no pude leer la cabeza del PR con gh');
      if (op.auto && !(typeof op.matchHead === 'string' && op.matchHead.toLowerCase() === String(estado.ok_prod.commit).toLowerCase())) {
        return 'PROD bloqueado: gh pr merge --auto mergea más tarde, cuando la cabeza del PR ya puede ser otra. Pasá --match-head-commit <sha del commit aprobado> (' + String(estado.ok_prod.commit).slice(0, 12) + ') o mergeá sin --auto.';
      }
      if (cabeza !== estado.ok_prod.commit && !soloDocsEntre(raiz, estado.ok_prod.commit, cabeza, codigo)) return NO_APROBADO('la cabeza del PR no es el commit aprobado');
    }
  }
  return null;
}

/** Con OK registrado, verifica en orden: circuito, seguridad, E2E y completa. Devuelve el motivo del deny o null. */
async function exigir(raiz, { circuito, ops = [] }, deps) {
  const proyecto = cargarProyecto(raiz);
  const codigo = rqActivo(raiz);
  const estado = codigo ? leerEstado(raiz, codigo) : null;
  if (!estado?.ok_prod?.frase) return MENSAJE_SIN_OK;
  // El OK vale para el código que había al registrarlo: sin commit anotado, o con cambios fuera de docs/rq/<código>/ después, no sirve.
  if (!estado.ok_prod.commit || !soloDocsDelRq(raiz, estado.ok_prod.commit, codigo)) {
    return `PROD bloqueado: el OK de PROD es anterior al último cambio de código: pedilo de nuevo y registralo con lite ok-prod "<su frase>".`;
  }
  const noAprobado = await publicaOtraCosa(raiz, ops, estado, codigo, deps);
  if (noAprobado) return noAprobado;
  const ctx = { raiz, proyecto, estado, codigo };
  if (circuito) {
    const falta = faltaCircuito(raiz, proyecto, estado, codigo);
    if (falta) return falta;
  }
  const seg = await deps.pasadaVigente(ctx);
  if (seg?.requerida === true && seg.ok !== true) {
    return `PROD bloqueado: falta una pasada de seguridad vigente del RQ ${codigo}. Corré la pasada de seguridad (agente dev-lite:seguridad) sobre lo que cambió y volvé a intentar.${seg.motivo ? ` (${seg.motivo})` : ''}`;
  }
  const e2e = await deps.e2eVigente(ctx);
  if (e2e?.ok !== true) {
    return `PROD bloqueado: falta un E2E vigente del RQ ${codigo}. Corré lite e2e y esperá que termine en verde.`;
  }
  const completa = await deps.completaVigente(ctx);
  if (completa?.ok !== true) {
    return `PROD bloqueado: falta una corrida completa nocturna vigente (en verde, de menos de 36 h y sobre un main ancestro de la base del RQ ${codigo}). Esperá la corrida completa nocturna o pedí que se corra.`;
  }
  return null;
}

/** Devuelve `{ deny }` si la herramienta publica sin cumplir lo exigido, o null. Lanza ante lo ilegible (falla cerrada). */
export async function evaluarProd({ toolName, toolInput, cwd } = {}, deps = {}) {
  const d = { ...DEPS_POR_DEFECTO, ...deps };
  const nombre = typeof toolName === 'string' ? toolName : '';
  const tool = nombre.toLowerCase();
  const donde = typeof cwd === 'string' && cwd ? cwd : process.cwd();
  const input = esObjeto(toolInput) ? toolInput : {};

  // Shell: Bash, PowerShell y las terminales de MCP.
  const terminal = TERMINALES.find(([s]) => sufijo(nombre, s));
  if (tool === 'bash' || tool === 'powershell' || terminal) {
    const comando = terminal ? input[terminal[1]] : input.command;
    if (typeof comando !== 'string') throw new Error('el comando no es un texto');
    const prods = new Map();
    for (const op of operaciones(comando, donde)) {
      const proyecto = cargarProyecto(op.raiz);
      if (await esProd(op, proyecto, d)) prods.set(op.raiz, [...(prods.get(op.raiz) ?? []), op]);
    }
    for (const [raiz, ops] of prods) {
      const motivo = await exigir(raiz, { circuito: true, ops }, d);
      if (motivo) return { deny: motivo };
    }
    return null;
  }

  // Conector de Supabase.
  if (tool.startsWith('mcp__')) {
    const herramienta = MCP_PROD.find((s) => sufijo(nombre, s));
    if (!herramienta) return null;
    if (CON_SQL.includes(herramienta) && entradaSoloLectura(input)) return null;
    const raiz = buscarRaiz(donde);
    if (!raiz) return null;
    // Con project_id fuera de los refs de PROD declarados no hay nada que exigir; sin project_id, o sin refs declarados, sí.
    const refs = lista(cargarProyecto(raiz)?.entornos?.prod?.supabase_refs).map((x) => String(x).trim().toLowerCase());
    const id = typeof input.project_id === 'string' ? input.project_id.trim().toLowerCase() : null;
    if (refs.length > 0 && id && !refs.includes(id)) return null;
    const motivo = await exigir(raiz, { circuito: false }, d);
    return motivo ? { deny: motivo } : null;
  }
  return null;
}
