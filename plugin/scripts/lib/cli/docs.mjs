// lite docs: qué piezas de la base documental existen y cuáles faltan. lite docs crear [<pieza>…]: crea las que faltan.
import { crearDocs, estadoDocs, PIEZAS, sistemaDiseno } from '../docs.mjs';
import { cargarProyecto } from '../proyecto.mjs';

export default async function docs(args, { raiz, proyecto, io }) {
  const p = proyecto ?? cargarProyecto(raiz);
  const [sub, ...piezas] = args;
  if (sub === 'crear') {
    const malas = piezas.filter((x) => !PIEZAS.includes(x));
    if (malas.length) throw new Error(`Pieza desconocida: ${malas.join(', ')}. Las piezas son ${PIEZAS.join(', ')}.`);
    const creadas = crearDocs(raiz, p, piezas);
    if (!creadas.length) io?.log?.('No hay nada para crear: no pisé nada.');
    for (const c of creadas) io?.log?.(`Creé ${c}`);
    return;
  }
  if (sub !== undefined) throw new Error(`Uso: lite docs | lite docs crear [<pieza>…] (piezas: ${PIEZAS.join(', ')}).`);
  for (const e of estadoDocs(raiz, p)) io?.log?.(`${e.existe ? '✓' : '✗'} ${e.pieza} · ${e.ruta}`);
  io?.log?.(`Sistema de diseño: ${sistemaDiseno(p) ?? 'sin enlazar'}`);
}
