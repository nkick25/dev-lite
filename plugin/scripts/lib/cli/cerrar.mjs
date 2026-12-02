// lite cerrar [<código>] --resumen "<r>": backlog Hecho, registro y un commit sólo con esos archivos.
// El backlog y el changelog viven donde diga `documentacion` (por defecto, este repo); si es otro repo, el cierre
// commitea ahí sólo esos archivos, con el mismo mensaje, y en este repo el estado del RQ y rq.jsonl.
import { dirname, join, relative } from 'node:path';
import { realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parsearArgs } from './args.mjs';
import { upsertFila, rutaBacklog } from '../backlog.mjs';
import { registrarCierre, carpetaChangelog } from '../registro.mjs';
import { git, guardarEstado, leerEstado, limpiarActivo, rqActivo, rutaActivo, rutaEstado } from '../rq.mjs';

const sinBarras = (p) => p.split('\\').join('/');

// Raíz del repo git que contiene `carpeta` (realpath), o null si no es un repo.
function raizGit(carpeta) {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: carpeta, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status !== 0 || !r.stdout.trim()) return null;
  try {
    return realpathSync(r.stdout.trim());
  } catch {
    return r.stdout.trim();
  }
}

/** Agrega `archivos` (absolutos) y commitea sólo esos en el repo `toplevel`. Devuelve true si hubo commit. */
function commitear(toplevel, archivos, mensaje) {
  const rel = [...new Set(archivos.map((a) => sinBarras(relative(toplevel, a))))];
  git(toplevel, 'add', '--', ...rel);
  if (git(toplevel, 'diff', '--cached', '--name-only', '--', ...rel) === '') return false;
  git(toplevel, 'commit', '-m', mensaje, '--', ...rel);
  return true;
}

export default async function cerrar(args, { raiz, proyecto, io }) {
  const { opciones, pos } = parsearArgs(args);
  const codigo = pos[0] ?? rqActivo(raiz);
  if (!codigo) throw new Error('No hay RQ activo: pasá el código (lite cerrar <código> --resumen "<r>")');
  const resumen = opciones.resumen === true ? '' : String(opciones.resumen ?? '').trim();
  if (!resumen) throw new Error('Falta --resumen "<qué quedó hecho>"');
  const estado = leerEstado(raiz, codigo);
  const ahora = new Date();
  const dd = String(ahora.getDate()).padStart(2, '0');
  const mm = String(ahora.getMonth() + 1).padStart(2, '0');
  estado.cerrado = estado.cerrado ?? ahora.toISOString();
  guardarEstado(raiz, codigo, estado);
  upsertFila(raiz, codigo, { Estado: `Hecho ${dd}/${mm}/${ahora.getFullYear()}` }, proyecto);
  registrarCierre(raiz, { codigo, tipo: estado.tipo, titulo: estado.titulo, resumen, fecha: estado.cerrado.slice(0, 10) }, proyecto);

  const mes = estado.cerrado.slice(0, 7);
  const backlog = rutaBacklog(raiz, proyecto);
  // Los docs (backlog y changelog del mes) y lo propio del proyecto (estado, rq.jsonl, ACTIVO si está versionado).
  const docs = [backlog, join(carpetaChangelog(raiz, proyecto), `${mes}.md`)];
  const propios = [rutaEstado(raiz, codigo), join(raiz, 'docs', 'log', 'rq.jsonl')];
  // ACTIVO sólo entra al commit si está versionado (si no, borrarlo no deja rastro)
  if (rqActivo(raiz) === codigo) {
    const ruta = rutaActivo(raiz);
    const versionado = git(raiz, 'ls-files', sinBarras(relative(raiz, ruta))) !== '';
    limpiarActivo(raiz);
    if (versionado) propios.push(ruta);
  }

  const mensaje = `docs(${codigo}): cierre [skip ci]`;
  const repoProyecto = raizGit(raiz) ?? raiz;
  const repoDocs = raizGit(dirname(backlog));
  let commit = false;
  if (repoDocs && repoDocs !== repoProyecto) {
    commit = commitear(repoDocs, docs, mensaje);
    commit = commitear(repoProyecto, propios, mensaje) || commit;
  } else if (repoDocs) {
    commit = commitear(repoProyecto, [...docs, ...propios], mensaje);
  } else {
    commit = commitear(repoProyecto, propios, mensaje);
    io?.log?.('Aviso: la carpeta de los docs no es un repo git: el backlog y el changelog quedaron sin commitear.');
  }
  io?.log?.(commit ? `Cerrado ${codigo}` : `${codigo} ya estaba cerrado: nada que commitear`);
}
