// lite abrir <código> --tipo rq|bug --tarea "<t>" [--prioridad] [--impacto]
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsearArgs } from './args.mjs';
import { leerBacklog, rangoEstado, upsertFila } from '../backlog.mjs';
import { dirRq, fijarActivo, git, guardarEstado, rutaEstado, validarCodigoRq } from '../rq.mjs';

const texto = (v) => (v === true || v === undefined ? '' : String(v).trim());

export default async function abrir(args, { raiz, proyecto, io }) {
  const { opciones, pos } = parsearArgs(args);
  const codigo = pos[0];
  if (!codigo) throw new Error('Falta el código: lite abrir <código> --tipo rq|bug --tarea "<t>"');
  validarCodigoRq(codigo);
  const tipo = String(opciones.tipo ?? 'rq').toLowerCase();
  if (!['rq', 'bug'].includes(tipo)) throw new Error('--tipo debe ser rq o bug');
  const tarea = texto(opciones.tarea);
  if (!tarea) throw new Error('Falta --tarea "<descripción>"');
  const fila = leerBacklog(raiz, proyecto).find((f) => f['Código'] === codigo);
  if (fila && rangoEstado(fila.Estado) === 3) throw new Error(`${codigo} ya figura Hecho en el backlog (${fila.Estado})`);

  const dir = dirRq(raiz, codigo);
  mkdirSync(dir, { recursive: true });
  const spec = join(dir, 'spec.md');
  if (!existsSync(spec)) {
    const secciones = ['Qué', 'Por qué', 'Alcance', 'Criterio de aceptación', 'Diseño', 'Tareas'];
    writeFileSync(spec, `# ${codigo} · ${tarea}\n\nTipo: ${tipo.toUpperCase()}\n\n${secciones.map((s) => `## ${s}\n`).join('\n')}`);
  }
  // Si el RQ ya existe se retoma: el estado (base, ok_prod, etc.) no se toca.
  if (!existsSync(rutaEstado(raiz, codigo))) guardarEstado(raiz, codigo, { codigo, tipo, titulo: tarea, abierto: new Date().toISOString(), base: git(raiz, 'rev-parse', 'HEAD'), transcripts: [] });
  fijarActivo(raiz, codigo);
  upsertFila(raiz, codigo, { Tarea: tarea, Prioridad: texto(opciones.prioridad), Estado: 'En curso', Impacto: texto(opciones.impacto) }, proyecto);
  io?.log?.(`Abierto ${codigo} (${tipo.toUpperCase()}): ${tarea}`);
}
