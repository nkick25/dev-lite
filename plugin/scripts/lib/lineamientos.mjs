// Lineamientos del proyecto por rol y archivos (.dev-fullflow/lineamientos.yml).
import { globARegExp } from './glob.mjs';

const lista = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const norm = (r) => r.replace(/\\/g, '/');

/**
 * Áreas que aplican a un rol: `rol` figura en `roles` y (`rutas` vacío, o `archivos` vacío = sin filtro de
 * archivos, o algún archivo coincide con algún glob). El orden es el del yml.
 * @returns {Array<{ area: string, docs: string[], verificar: string[] }>}
 */
export function lineamientosPara(lin, rol, archivos = [], { diseno = null } = {}) {
  const areas = lin?.areas && typeof lin.areas === 'object' ? lin.areas : {};
  const files = lista(archivos).map(norm);
  const salida = [];
  for (const [area, def] of Object.entries(areas)) {
    if (!def || !lista(def.roles).includes(rol)) continue;
    const res = lista(def.rutas).map((g) => globARegExp(norm(g)));
    if (res.length && files.length && !files.some((f) => res.some((re) => re.test(f)))) continue;
    const docs = lista(def.docs);
    // El sistema de diseño enlazado (hecho en Claude) es parte de lo que se lee en ui y ux.
    if (diseno && (area === 'ui' || area === 'ux')) docs.push(diseno);
    salida.push({ area, docs, verificar: lista(def.verificar) });
  }
  return salida;
}
