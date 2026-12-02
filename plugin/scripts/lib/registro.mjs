// Registro de cierre en el repo: changelog mensual legible y rq.jsonl una línea por RQ.
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { rutasDocs } from './docs.mjs';
import { cargarProyecto } from './proyecto.mjs';

const escapar = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Carpeta del changelog del proyecto (`documentacion.rutas.changelog` dentro de `documentacion.repo`). */
export function carpetaChangelog(raiz, proyecto) {
  let p = proyecto;
  if (!p) {
    try { p = cargarProyecto(raiz); } catch { p = {}; }
  }
  const { base, rutas } = rutasDocs(raiz, p);
  return join(base, rutas.changelog);
}

/**
 * Agrega 4 líneas a <changelog>/AAAA-MM.md (docs/log/changelog/ por defecto) y una línea JSON a docs/log/rq.jsonl
 * del repo del proyecto. Si el código ya figura en ese mes (o en rq.jsonl) no se duplica. `fecha` = AAAA-MM-DD.
 */
export function registrarCierre(raiz, { codigo, tipo, titulo, resumen, fecha }, proyecto) {
  const dirLog = join(raiz, 'docs', 'log');
  const dirCl = carpetaChangelog(raiz, proyecto);
  mkdirSync(dirCl, { recursive: true });
  mkdirSync(dirLog, { recursive: true });
  const archivo = join(dirCl, `${fecha.slice(0, 7)}.md`);
  const previo = existsSync(archivo) ? readFileSync(archivo, 'utf8') : `# Changelog ${fecha.slice(0, 7)}\n`;
  if (!new RegExp(`^## ${escapar(codigo)} ·`, 'm').test(previo)) {
    const bloque = `\n## ${codigo} · ${titulo}\n- Tipo: ${String(tipo).toUpperCase()}\n- Fecha: ${fecha}\n- Resumen: ${resumen}\n`;
    writeFileSync(archivo, previo.replace(/\n*$/, '\n') + bloque);
  }
  const jsonl = join(dirLog, 'rq.jsonl');
  const lineas = existsSync(jsonl) ? readFileSync(jsonl, 'utf8').split('\n').filter(Boolean) : [];
  const ya = lineas.some((l) => {
    try {
      return JSON.parse(l).codigo === codigo;
    } catch {
      return false;
    }
  });
  if (!ya) appendFileSync(jsonl, `${JSON.stringify({ codigo, tipo, titulo, resumen, fecha })}\n`);
}
