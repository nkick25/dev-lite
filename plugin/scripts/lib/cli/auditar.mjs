// lite auditar [--cerrar "<nota>"]: commits de Lovable (o agentes externos) sin revisar; --cerrar mueve la marca.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parsearArgs } from './args.mjs';
import { RUTA_MARCA, cerrarAuditoria, commitsAuditables } from '../auditoria.mjs';
import { git } from '../rq.mjs';

const fechaLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export default async function auditar(args, { raiz, proyecto, io }) {
  const { opciones } = parsearArgs(args);
  const r = commitsAuditables(raiz, proyecto);
  if (r === null) throw new Error('No pude leer el historial con git log.');
  const { marca, commits } = r;
  if ('cerrar' in opciones) {
    const nota = opciones.cerrar === true ? '' : String(opciones.cerrar).trim();
    if (!nota) throw new Error('La nota no puede estar vacía: lite auditar --cerrar "<qué se revisó y qué se abrió>"');
    const hasta = git(raiz, 'rev-parse', 'HEAD');
    const linea = cerrarAuditoria(raiz, { hasta, nota, commits, fecha: fechaLocal() });
    mkdirSync(join(raiz, 'docs', 'log'), { recursive: true });
    appendFileSync(join(raiz, 'docs', 'log', 'rq.jsonl'), `${JSON.stringify(linea)}\n`);
    io?.log?.(`Auditoría cerrada hasta ${hasta.slice(0, 9)} (${commits.length} commit(s)). Marca: ${RUTA_MARCA.split('\\').join('/')}; línea en docs/log/rq.jsonl. Commitealos (son docs).`);
    return;
  }
  const l = [marca ? `Auditoría de Lovable desde ${marca.revisado_hasta.slice(0, 9)} (${marca.fecha ?? '?'})` : 'Auditoría de Lovable sin iniciar: últimos 30 días'];
  if (commits.length === 0) {
    l.push('Nada que revisar.');
  } else {
    const de = (f) => commits.filter(f).length;
    l.push(`${commits.length} commit(s): ${de((c) => c.migraciones)} con migraciones, ${de((c) => c.sensible)} en rutas sensibles, ${de((c) => c.sinTests)} con código sin tests.`, '');
    for (const c of commits.slice(0, 50)) {
      const marcas = [c.migraciones && 'MIGRACIÓN', c.sensible && 'SENSIBLE', c.sinTests && 'sin tests'].filter(Boolean);
      l.push(`- ${c.hash.slice(0, 9)} ${c.fecha} ${c.asunto}${marcas.length ? `  [${marcas.join(', ')}]` : ''}`);
    }
    if (commits.length > 50) l.push(`… y ${commits.length - 50} más.`);
    l.push('', 'Revisá primero los marcados y regularizá lo que corresponda como RQ o BUG. Después: lite auditar --cerrar "<qué se revisó y qué se abrió>".');
  }
  io?.log?.(l.join('\n'));
}
