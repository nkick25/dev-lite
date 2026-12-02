// Auditoría de commits de agentes sin el plugin (Lovable u otros de agentes_externos): lo que llega a la rama sin
// pasar por las compuertas. La marca `docs/log/auditoria-lovable.yml` guarda hasta qué commit se revisó;
// `lite auditar` lista lo posterior y `lite auditar --cerrar "<nota>"` mueve la marca y lo anota en docs/log/rq.jsonl.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import yaml from '../vendor/js-yaml.mjs';
import { globARegExp } from './glob.mjs';

export const AUTORES_LOVABLE = ['gpt-engineer-app[bot]', 'lovable-dev[bot]', 'Lovable'];
export const RUTA_MARCA = join('docs', 'log', 'auditoria-lovable.yml');
const DIAS_SIN_MARCA = 30;
// Carpetas habituales de migraciones (`**/migrations/**` ya cubre `supabase/migrations/`).
const MIGRACIONES_POR_DEFECTO = ['**/migrations/**'];

const lista = (x) => (Array.isArray(x) ? x.filter((s) => typeof s === 'string' && s.trim() !== '') : []);

/** Autores de git de los agentes externos: agentes_externos.autores o lovable.autores; con proyectos de Lovable, los por defecto. */
export function autoresExternos(proyecto) {
  const propios = [...lista(proyecto?.agentes_externos?.autores), ...lista(proyecto?.lovable?.autores)];
  if (propios.length) return [...new Set(propios)];
  return Object.keys(proyecto?.lovable?.proyectos ?? {}).length > 0 ? AUTORES_LOVABLE : [];
}

/** ¿La ruta (relativa al repo) es una migración del proyecto? `datos.migraciones` o las carpetas habituales. */
export function esMigracion(ruta, proyecto) {
  const r = String(ruta ?? '').replace(/\\/g, '/');
  const m = proyecto?.datos?.migraciones;
  const globs = Array.isArray(m) ? lista(m) : MIGRACIONES_POR_DEFECTO;
  return globs.some((g) => globARegExp(g).test(r));
}

const nombreAgentes = (proyecto) => {
  const n = proyecto?.agentes_externos?.nombre;
  if (typeof n === 'string' && n.trim()) return n.trim();
  const autores = autoresExternos(proyecto);
  return autores.length > 0 && autores.every((x) => AUTORES_LOVABLE.includes(x)) ? 'Lovable' : 'agentes externos';
};

// Tests: los de JS/TS (*.test.*, *.spec.*), carpetas test/ o tests/ y test_*.py.
const RE_TEST = /\.(test|spec)\.[jt]sx?$|(?:^|\/)tests?\/|(?:^|\/)test_[^/]*\.py$/;
// Lo que no es código de producto (como LIBRES de dev-fullflow). La configuración del plugin y de Claude
// (.dev-fullflow/**, .claude/**) nunca es libre, ni sus .md: un agente externo que la toca se marca.
const esLibre = (a) => {
  if (/^(\.dev-fullflow|\.claude)\//.test(a)) return false;
  return /^(docs|e2e|\.lovable|\.agents)\//.test(a) || /\.(md|txt)$/i.test(a);
};

export function leerMarca(raiz) {
  try {
    const m = yaml.load(readFileSync(join(raiz, RUTA_MARCA), 'utf8'));
    return m && typeof m.revisado_hasta === 'string' ? m : null;
  } catch {
    return null;
  }
}

function git(raiz, args) {
  const r = spawnSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: raiz, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

/**
 * Commits de los autores auditados posteriores a la marca (o de los últimos 30 días sin marca), del más nuevo al
 * más viejo: { marca, commits: [{ hash, autor, fecha, asunto, archivos, migraciones, sensible, sinTests }] }. null si git falla.
 */
export function commitsAuditables(raiz, proyecto, { ref = 'HEAD' } = {}) {
  const autores = autoresExternos(proyecto);
  const marca = leerMarca(raiz);
  if (autores.length === 0) return { marca, commits: [] };
  const rango = marca ? [`${marca.revisado_hasta}..${ref}`] : [`--since=${DIAS_SIN_MARCA}.days`, ref];
  // -F: el nombre es texto literal ("[bot]" no es una clase); " <" lo ancla al final del nombre.
  const out = git(raiz, ['log', '-F', '--format=@@%H%x09%an%x09%cs%x09%s', '--name-only', ...autores.map((a) => `--author=${a} <`), ...rango]);
  if (out === null) return null;
  const sensibles = lista(proyecto?.sensible?.rutas).map((g) => globARegExp(g.replace(/\\/g, '/')));
  const commits = [];
  for (const bloque of out.split('@@').slice(1)) {
    const [cabecera, ...resto] = bloque.split('\n');
    const [hash, autor, fecha, ...asunto] = cabecera.split('\t');
    const archivos = resto.map((l) => l.trim()).filter(Boolean);
    const codigo = archivos.filter((a) => a.includes('/') && !esLibre(a) && !esMigracion(a, proyecto) && !RE_TEST.test(a));
    commits.push({
      hash,
      autor,
      fecha,
      asunto: asunto.join('\t'),
      archivos,
      migraciones: archivos.some((a) => esMigracion(a, proyecto)),
      sensible: archivos.some((a) => sensibles.some((re) => re.test(a))),
      sinTests: codigo.length > 0 && !archivos.some((a) => RE_TEST.test(a) || a.startsWith('e2e/')),
    });
  }
  return { marca, commits };
}

/** Línea corta para el arranque de sesión, o null si no hay nada que auditar. */
export function avisoAuditoria(raiz, proyecto) {
  const r = commitsAuditables(raiz, proyecto);
  if (!r || r.commits.length === 0) return null;
  const n = r.commits.length;
  const mig = r.commits.filter((c) => c.migraciones).length;
  const desde = r.marca ? `desde la última auditoría (${r.marca.revisado_hasta.slice(0, 9)})` : `en los últimos ${DIAS_SIN_MARCA} días (auditoría sin iniciar)`;
  return `Auditoría: ${n} commit(s) de ${nombreAgentes(proyecto)} sin revisar ${desde}${mig ? `, ${mig} con migraciones` : ''}. Revisalos con lite auditar.`;
}

/** Mueve la marca a `hasta` y devuelve la línea que va a docs/log/rq.jsonl. */
export function cerrarAuditoria(raiz, { hasta, nota, commits, fecha }) {
  const archivo = join(raiz, RUTA_MARCA);
  mkdirSync(dirname(archivo), { recursive: true });
  writeFileSync(archivo, yaml.dump({ revisado_hasta: hasta, fecha, nota }, { lineWidth: 120 }));
  return {
    fecha,
    tipo: 'auditoria-lovable',
    hasta,
    commits: commits.length,
    migraciones: commits.filter((c) => c.migraciones).length,
    sensible: commits.filter((c) => c.sensible).length,
    sin_tests: commits.filter((c) => c.sinTests).length,
    nota,
  };
}
