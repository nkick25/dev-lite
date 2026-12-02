// lite medir <código>…: tabla Markdown con una fila por RQ y un total.
import { medirRq } from '../medir.mjs';

export default async function medir(args, { raiz, io }) {
  if (args.length === 0) throw new Error('Uso: lite medir <código> [<código>…]');
  const filas = [];
  for (const codigo of args) {
    filas.push([codigo, await medirRq(raiz, codigo, { avisar: (t) => io?.log?.(t) })]);
  }
  const celdas = (n, m) => [n, m.minutos, m.tokens_entrada, m.tokens_salida, m.agentes.opus, m.agentes.sonnet, m.rojos_e2e, m.intervenciones];
  const total = { minutos: 0, tokens_entrada: 0, tokens_salida: 0, agentes: { opus: 0, sonnet: 0 }, rojos_e2e: 0, intervenciones: 0 };
  for (const [, m] of filas) {
    total.minutos = Math.round((total.minutos + m.minutos) * 10) / 10;
    total.tokens_entrada += m.tokens_entrada;
    total.tokens_salida += m.tokens_salida;
    total.agentes.opus += m.agentes.opus;
    total.agentes.sonnet += m.agentes.sonnet;
    total.rojos_e2e += m.rojos_e2e;
    total.intervenciones += m.intervenciones;
  }
  const fila = (c) => `| ${c.join(' | ')} |`;
  io?.log?.(
    [
      fila(['RQ', 'Minutos', 'Tokens entrada', 'Tokens salida', 'Agentes opus', 'Agentes sonnet', 'Rojos E2E', 'Intervenciones']),
      fila(['---', '---', '---', '---', '---', '---', '---', '---']),
      ...filas.map(([c, m]) => fila(celdas(c, m))),
      fila(celdas('Total', total)),
    ].join('\n'),
  );
}
