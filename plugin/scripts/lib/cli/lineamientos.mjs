// lite lineamientos --rol <r> [--archivos <a>…]: qué docs y comandos de verificación aplican.
import { cargarLineamientos, cargarProyecto } from '../proyecto.mjs';
import { sistemaDiseno } from '../docs.mjs';
import { lineamientosPara } from '../lineamientos.mjs';
import { parsearArgs } from './args.mjs';

export default async function lineamientos(args, { raiz, proyecto, io }) {
  const { opciones } = parsearArgs(args, { listas: ['archivos'] });
  const lin = cargarLineamientos(raiz);
  if (!lin.areas || !Object.keys(lin.areas).length) {
    io?.log?.('El proyecto no declara lineamientos');
    return;
  }
  const rol = typeof opciones.rol === 'string' ? opciones.rol : '';
  if (!rol) throw new Error('Falta --rol <disenador|constructor|revisor|seguridad|tester|explorador>.');
  const archivos = Array.isArray(opciones.archivos) ? opciones.archivos : [];
  const diseno = sistemaDiseno(proyecto ?? cargarProyecto(raiz));
  const r = lineamientosPara(lin, rol, archivos, { diseno });
  if (!r.length) {
    io?.log?.(`Ningún área de lineamientos aplica al rol ${rol}.`);
    return;
  }
  for (const { area, docs, verificar } of r) {
    const partes = [`${area}: ${docs.join(', ')}`];
    if (verificar.length) partes.push(`verificar: ${verificar.join(', ')}`);
    io?.log?.(partes.join(' · '));
  }
}
