// Compuerta de seguridad: si el diff del RQ toca rutas `sensible`, hace falta una pasada de seguridad registrada
// sobre el HEAD actual y sin hallazgos críticos.
import { git, rutasDelRq, soloDocsDelRq, LOG_AGENTES } from './rq.mjs';
import { globARegExp } from './glob.mjs';

export { globARegExp };

const patrones = (proyecto) => {
  const rutas = proyecto?.sensible?.rutas;
  return (Array.isArray(rutas) ? rutas : []).filter((s) => typeof s === 'string').map((g) => globARegExp(g.replace(/\\/g, '/')));
};
const coincide = (res, r) => res.some((re) => re.test(r.replace(/\\/g, '/')));
const lineas = (t) => t.split('\n').map((l) => l.trim()).filter(Boolean);

/** ¿El diff del RQ toca alguna ruta de `sensible.rutas`? */
export function tocaSensible(raiz, proyecto, estado) {
  const res = patrones(proyecto);
  if (res.length === 0) return false;
  return rutasDelRq(raiz, estado).some((r) => coincide(res, r));
}

/**
 * Estado de la pasada de seguridad: requerida si toca sensible; ok si está registrada, sin críticos, vigente
 * (HEAD es el commit registrado o sólo cambió docs/rq/<código>/**) y sin cambios sin commitear en rutas sensibles.
 */
export function pasadaVigente(raiz, proyecto, estado) {
  if (!tocaSensible(raiz, proyecto, estado)) return { requerida: false, ok: true };
  const no = (motivo) => ({ requerida: true, ok: false, motivo });
  const s = estado?.seguridad;
  if (!s || !s.commit) return no('no hay pasada de seguridad registrada');
  if (!(Number.isInteger(s.criticos) && s.criticos === 0)) {
    return no(`la pasada de seguridad tiene ${s.criticos} hallazgo(s) crítico(s) sin resolver`);
  }
  const vencio = no('la pasada de seguridad venció: hubo commits después de registrarla');
  if (s.commit !== git(raiz, 'rev-parse', 'HEAD')) {
    if (!soloDocsDelRq(raiz, s.commit, estado.codigo)) return vencio;
  }
  const res = patrones(proyecto);
  const pendientes = [
    ...lineas(git(raiz, '-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', 'HEAD')),
    ...lineas(git(raiz, '-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard')),
  ];
  if (pendientes.filter((r) => !r.startsWith('docs/noche/') && r !== LOG_AGENTES).some((r) => coincide(res, r))) return no('cambios sin commitear en rutas sensibles');
  return { requerida: true, ok: true };
}
