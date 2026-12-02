// Carga de la configuración del proyecto, siempre desde su propio repo (agnóstico: nada fuera del repo).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import yaml from '../vendor/js-yaml.mjs';

const PROYECTO = join('.dev-fullflow', 'proyecto.yml');
const LINEAMIENTOS = join('.dev-fullflow', 'lineamientos.yml');

/** Sube desde `cwd` hasta encontrar `.dev-fullflow/proyecto.yml`; devuelve esa carpeta o null. */
export function buscarRaiz(cwd) {
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, PROYECTO))) return dir;
    const padre = dirname(dir);
    if (padre === dir) return null;
    dir = padre;
  }
}

export function cargarProyecto(raiz) {
  const ruta = join(raiz, PROYECTO);
  if (!existsSync(ruta)) throw new Error(`No hay .dev-fullflow/proyecto.yml en ${raiz}`);
  return yaml.load(readFileSync(ruta, 'utf8')) ?? {};
}

export function cargarLineamientos(raiz) {
  const ruta = join(raiz, LINEAMIENTOS);
  if (!existsSync(ruta)) return {};
  return yaml.load(readFileSync(ruta, 'utf8')) ?? {};
}
