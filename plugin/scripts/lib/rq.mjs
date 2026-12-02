// Estado de un RQ en su repo: docs/rq/<código>/estado.yml y docs/rq/ACTIVO (una línea).
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import yaml from '../vendor/js-yaml.mjs';

const CODIGO_RQ = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** El código de un RQ nombra una carpeta (docs/rq/<código>/): letras, números, - y _, sin barras ni "..". Lanza si no. */
export function validarCodigoRq(codigo) {
  if (typeof codigo !== 'string' || !CODIGO_RQ.test(codigo)) {
    throw new Error(`Código de RQ inválido: "${codigo ?? ''}". Usá letras, números, - y _ (empezando con una letra o un número).`);
  }
  return codigo;
}

export const dirRq = (raiz, codigo) => join(raiz, 'docs', 'rq', validarCodigoRq(codigo));
export const rutaEstado = (raiz, codigo) => join(dirRq(raiz, codigo), 'estado.yml');
export const rutaActivo = (raiz) => join(raiz, 'docs', 'rq', 'ACTIVO');

export function git(raiz, ...args) {
  const r = spawnSync('git', args, { cwd: raiz, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${(r.stderr || '').trim()}`);
  return r.stdout.trim();
}

/** Lee el estado de un RQ; lanza si no existe. */
export function leerEstado(raiz, codigo) {
  const ruta = rutaEstado(raiz, codigo);
  if (!existsSync(ruta)) throw new Error(`No hay estado del RQ ${codigo} (${ruta})`);
  const e = yaml.load(readFileSync(ruta, 'utf8')) ?? {};
  return { ...e, transcripts: e.transcripts ?? [] };
}

export function guardarEstado(raiz, codigo, estado) {
  const ruta = rutaEstado(raiz, codigo);
  mkdirSync(dirname(ruta), { recursive: true });
  // JSON ida y vuelta para descartar claves undefined (js-yaml no las acepta)
  writeFileSync(ruta, yaml.dump(JSON.parse(JSON.stringify(estado))));
}

/** Código del RQ activo o null. */
export function rqActivo(raiz) {
  const ruta = rutaActivo(raiz);
  if (!existsSync(ruta)) return null;
  return readFileSync(ruta, 'utf8').split(/\r?\n/)[0].trim() || null;
}

export function fijarActivo(raiz, codigo) {
  mkdirSync(dirname(rutaActivo(raiz)), { recursive: true });
  writeFileSync(rutaActivo(raiz), `${codigo}\n`);
}

export function limpiarActivo(raiz) {
  rmSync(rutaActivo(raiz), { force: true });
}

/** Rutas tocadas por el RQ: `git diff --name-only <base>...HEAD` más lo no commiteado (modificado o nuevo). */
export function rutasDelRq(raiz, estado) {
  const lineas = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean);
  const commiteado = lineas(git(raiz, '-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', `${estado.base}...HEAD`));
  const pendiente = lineas(git(raiz, '-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', 'HEAD'));
  const nuevo = lineas(git(raiz, '-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard'));
  return [...new Set([...commiteado, ...pendiente, ...nuevo])];
}

const lineasDe = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean);

/** Registro de las llamadas a subagentes: lo escribe el post-tool en cada llamada, así que nunca cuenta como cambio de código. */
export const LOG_AGENTES = 'docs/log/agentes.jsonl';

/** ¿Lo cambiado entre `a` y `b` es sólo docs/rq/<código>/** (o el puntero docs/rq/ACTIVO y el log de agentes)? false si un commit no existe. */
export function soloDocsEntre(raiz, a, b, codigo) {
  try {
    const cambios = lineasDe(git(raiz, '-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', a, b));
    return cambios.every((r) => r === 'docs/rq/ACTIVO' || r === LOG_AGENTES || r.startsWith(`docs/rq/${codigo}/`));
  } catch {
    return false;
  }
}

/** ¿Lo cambiado entre `commit` y HEAD es sólo docs/rq/<código>/** (o ACTIVO y el log de agentes)? false si el commit ya no existe. */
export const soloDocsDelRq = (raiz, commit, codigo) => soloDocsEntre(raiz, commit, 'HEAD', codigo);

/** Cambios sin commitear (modificados o nuevos) fuera de docs/rq/<código>/. */
export function pendientesFueraDelRq(raiz, codigo) {
  const pendientes = [
    ...lineasDe(git(raiz, '-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', 'HEAD')),
    ...lineasDe(git(raiz, '-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard')),
  ];
  // docs/noche/** (informes, última corrida completa) lo escribe la noche y nunca se commitea: no ensucia el árbol.
  return pendientes.filter((r) => r !== 'docs/rq/ACTIVO' && r !== LOG_AGENTES && !r.startsWith(`docs/rq/${codigo}/`) && !r.startsWith('docs/noche/'));
}
