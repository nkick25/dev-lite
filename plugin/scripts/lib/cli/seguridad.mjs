// lite seguridad registrar --criticos <n> --informe <ruta>: guarda la pasada de seguridad sobre el HEAD actual.
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parsearArgs } from './args.mjs';
import { git, guardarEstado, leerEstado, rqActivo } from '../rq.mjs';

export default async function seguridad(args, { raiz, io }) {
  const { opciones, pos } = parsearArgs(args);
  if (pos[0] !== 'registrar') throw new Error('Uso: lite seguridad registrar --criticos <n> --informe <ruta> [--rq <código>]');
  const criticos = Number(opciones.criticos);
  if (typeof opciones.criticos !== 'string' || !/^\d+$/.test(opciones.criticos)) {
    throw new Error('Falta --criticos <n> (entero, 0 o más): cantidad de hallazgos críticos sin resolver.');
  }
  const informe = opciones.informe === true ? '' : opciones.informe;
  if (!informe) throw new Error('Falta --informe <ruta> (docs/rq/<código>/seguridad.md).');
  const codigo = (opciones.rq === true ? '' : opciones.rq) || rqActivo(raiz);
  if (!codigo) throw new Error('No hay RQ activo: pasá --rq <código>');
  const estado = leerEstado(raiz, codigo);
  const esperado = `docs/rq/${codigo}/seguridad.md`;
  if (informe.replace(/\\/g, '/').replace(/^\.\//, '') !== esperado) throw new Error(`El informe tiene que ser ${esperado}.`);
  const archivo = join(raiz, esperado);
  if (!existsSync(archivo) || statSync(archivo).size === 0) throw new Error(`No existe el informe ${esperado} o está vacío: escribilo antes de registrar.`);
  estado.seguridad = { commit: git(raiz, 'rev-parse', 'HEAD'), criticos, informe: esperado };
  guardarEstado(raiz, codigo, estado);
  io?.log?.(`Pasada de seguridad registrada para ${codigo}: ${criticos} crítico(s).`);
}
