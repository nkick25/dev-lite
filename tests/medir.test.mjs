import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardarEstado } from '../plugin/scripts/lib/rq.mjs';
import { medirRq } from '../plugin/scripts/lib/medir.mjs';
import medir from '../plugin/scripts/lib/cli/medir.mjs';
import { repoTemporal } from './helpers.mjs';

// Ventana del RQ de los fixtures: 10:00 a 11:30. Sin `ts`, el mensaje cae adentro (10:30).
const DENTRO = '2026-12-01T10:30:00.000Z';
const usuario = (texto, ts = DENTRO) => JSON.stringify({ type: 'user', timestamp: ts, message: { role: 'user', content: texto } });
const asistente = (id, usage, ts = DENTRO) => JSON.stringify({ type: 'assistant', timestamp: ts, message: { id, role: 'assistant', usage } });
const resultado = () => JSON.stringify({ type: 'user', timestamp: DENTRO, message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } });

function transcript(lineas) {
  const ruta = join(mkdtempSync(join(tmpdir(), 'dl-med-')), 't.jsonl');
  writeFileSync(ruta, lineas.join('\n') + '\n');
  return ruta;
}

function fixture() {
  const t1 = transcript([
    usuario('hola'),
    asistente('m1', { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 }),
    asistente('m1', { input_tokens: 10, output_tokens: 7, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 }),
    resultado(),
    asistente('m2', { input_tokens: 20, output_tokens: 3 }),
  ]);
  const t2 = transcript([usuario('seguí'), usuario('dale'), asistente('m3', { input_tokens: 1, output_tokens: 1 })]);
  const r = repoTemporal();
  guardarEstado(r.raiz, 'A-1', {
    codigo: 'A-1', tipo: 'rq', titulo: 'A', abierto: '2026-12-01T10:00:00.000Z', cerrado: '2026-12-01T11:30:00.000Z',
    transcripts: [t1, t2, join(tmpdir(), 'no-existe-dl.jsonl')],
  });
  mkdirSync(join(r.raiz, 'docs', 'log'), { recursive: true });
  writeFileSync(
    join(r.raiz, 'docs', 'log', 'agentes.jsonl'),
    [
      { rq: 'A-1', modelo: 'opus' },
      { rq: 'A-1', modelo: 'sonnet' },
      { rq: 'A-1', modelo: 'sonnet' },
      { rq: 'OTRO', modelo: 'opus' },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n',
  );
  return r;
}

test('medirRq devuelve los totales exactos', async () => {
  const r = fixture();
  try {
    const avisos = [];
    const m = await medirRq(r.raiz, 'A-1', { avisar: (a) => avisos.push(a) });
    assert.deepEqual(m, {
      minutos: 90,
      tokens_entrada: 10 + 100 + 1000 + 20 + 1,
      tokens_salida: 7 + 3 + 1,
      agentes: { opus: 1, sonnet: 2 },
      rojos_e2e: 0,
      intervenciones: 3,
    });
    assert.equal(avisos.length, 1);
    assert.match(avisos[0], /no-existe-dl/);
  } finally {
    r.limpiar();
  }
});

test('lite medir imprime una tabla con fila por RQ y total', async () => {
  const r = fixture();
  try {
    const salida = [];
    await medir(['A-1'], { raiz: r.raiz, io: { log: (t) => salida.push(t) } });
    const txt = salida.join('\n');
    assert.match(txt, /\| A-1 \| 90 \| 1131 \| 11 \| 1 \| 2 \| 0 \| 3 \|/);
    assert.match(txt, /\| Total \| 90 \|/);
  } finally {
    r.limpiar();
  }
});

test('I5: sólo cuentan los mensajes entre abierto y cerrado, y un transcript repetido cuenta una vez', async () => {
  const antes = '2026-12-01T09:59:59.000Z';
  const despues = '2026-12-01T11:30:01.000Z';
  const t1 = transcript([
    usuario('antes', antes),
    asistente('a0', { input_tokens: 1000, output_tokens: 1000 }, antes),
    usuario('adentro'),
    asistente('a1', { input_tokens: 10, output_tokens: 5 }),
    usuario('después', despues),
    asistente('a2', { input_tokens: 2000, output_tokens: 2000 }, despues),
    // sin timestamp no se puede ubicar: no cuenta
    JSON.stringify({ type: 'assistant', message: { id: 'a3', usage: { input_tokens: 5000, output_tokens: 5000 } } }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'sin fecha' } }),
    // los bordes de la ventana cuentan
    usuario('justo al abrir', '2026-12-01T10:00:00.000Z'),
    usuario('justo al cerrar', '2026-12-01T11:30:00.000Z'),
  ]);
  const r = repoTemporal();
  try {
    guardarEstado(r.raiz, 'B-1', { codigo: 'B-1', tipo: 'rq', abierto: '2026-12-01T10:00:00.000Z', cerrado: '2026-12-01T11:30:00.000Z', transcripts: [t1, t1, t1.replaceAll('\\', '/')] });
    const m = await medirRq(r.raiz, 'B-1', { avisar: () => {} });
    assert.equal(m.tokens_entrada, 10);
    assert.equal(m.tokens_salida, 5);
    assert.equal(m.intervenciones, 3);
    // un RQ abierto mide hasta ahora
    guardarEstado(r.raiz, 'B-2', { codigo: 'B-2', tipo: 'rq', abierto: '2026-12-01T10:00:00.000Z', transcripts: [t1] });
    const abierto = await medirRq(r.raiz, 'B-2', { avisar: () => {}, ahora: new Date('2026-12-01T12:00:00.000Z') });
    assert.equal(abierto.tokens_entrada, 10 + 2000 + 0);
    assert.equal(abierto.minutos, 120);
  } finally { r.limpiar(); }
});
