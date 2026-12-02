import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { repoTemporal, git } from './helpers.mjs';
import { cargarProyecto } from '../plugin/scripts/lib/proyecto.mjs';
import { leerEstado, guardarEstado, rqActivo, rutasDelRq } from '../plugin/scripts/lib/rq.mjs';
import abrir from '../plugin/scripts/lib/cli/abrir.mjs';
import estado from '../plugin/scripts/lib/cli/estado.mjs';
import cerrar from '../plugin/scripts/lib/cli/cerrar.mjs';

const ctx = (raiz) => ({ raiz, proyecto: cargarProyecto(raiz), io: { log: () => {} } });
const leer = (raiz, rel) => readFileSync(join(raiz, rel), 'utf8');

test('abrir crea spec, estado, ACTIVO y la fila En curso', async () => {
  const r = repoTemporal();
  try {
    await abrir(['X-1', '--tipo', 'rq', '--tarea', 'Hacer algo'], ctx(r.raiz));
    assert.match(leer(r.raiz, 'docs/rq/X-1/spec.md'), /^# X-1 · Hacer algo/);
    const e = leerEstado(r.raiz, 'X-1');
    assert.equal(e.base, git(r.raiz, 'rev-parse', 'HEAD'));
    assert.equal(e.tipo, 'rq');
    assert.equal(rqActivo(r.raiz), 'X-1');
    assert.match(leer(r.raiz, 'docs/backlog.md'), /\| X-1 \| Hacer algo \|.*\| En curso \|/);
    await estado([], ctx(r.raiz));
    assert.ok(rutasDelRq(r.raiz, e).includes('docs/rq/X-1/spec.md'));
  } finally { r.limpiar(); }
});

test('abrir sobre un código ya Hecho lanza', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': '# Backlog\n\n| Código | Tarea | Prioridad | Estado | Impacto | Link |\n|---|---|---|---|---|---|\n| X-1 | Vieja | | Hecho 01/01/2026 | | |\n' } });
  try {
    await assert.rejects(abrir(['X-1', '--tipo', 'rq', '--tarea', 'Otra'], ctx(r.raiz)), /ya figura Hecho/);
  } finally { r.limpiar(); }
});

test('cerrar pasa a Hecho, registra, commitea sólo lo suyo y es idempotente en el changelog', async () => {
  const r = repoTemporal();
  try {
    await abrir(['X-1', '--tipo', 'rq', '--tarea', 'Hacer algo'], ctx(r.raiz));
    await cerrar(['--resumen', 'Quedó hecho'], ctx(r.raiz));
    assert.match(leer(r.raiz, 'docs/backlog.md'), /\| X-1 \|.*\| Hecho \d\d\/\d\d\/\d{4} \|/);
    const mes = new Date().toISOString().slice(0, 7);
    assert.match(leer(r.raiz, `docs/log/changelog/${mes}.md`), /X-1/);
    const linea = JSON.parse(leer(r.raiz, 'docs/log/rq.jsonl').trim());
    assert.equal(linea.codigo, 'X-1');
    assert.equal(git(r.raiz, 'log', '-1', '--format=%s'), 'docs(X-1): cierre [skip ci]');
    const archivos = git(r.raiz, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort();
    assert.deepEqual(archivos, ['docs/backlog.md', `docs/log/changelog/${mes}.md`, 'docs/log/rq.jsonl', 'docs/rq/X-1/estado.yml']);
    assert.equal(rqActivo(r.raiz), null);
    // segunda vez: sin duplicados
    await cerrar(['X-1', '--resumen', 'Quedó hecho'], ctx(r.raiz));
    const cl = leer(r.raiz, `docs/log/changelog/${mes}.md`);
    assert.equal(cl.split('X-1').length - 1, 1);
    assert.equal(leer(r.raiz, 'docs/log/rq.jsonl').trim().split('\n').length, 1);
  } finally { r.limpiar(); }
});

test('abrir sobre un RQ existente lo retoma sin pisar su estado', async () => {
  const r = repoTemporal();
  try {
    await abrir(['X-1', '--tipo', 'rq', '--tarea', 'Hacer algo'], ctx(r.raiz));
    const antes = leerEstado(r.raiz, 'X-1');
    guardarEstado(r.raiz, 'X-1', { ...antes, ok_prod: { frase: 'ok', fecha: '2026-11-30' }, transcripts: ['t1'] });
    git(r.raiz, 'commit', '--allow-empty', '-m', 'avance');
    await abrir(['X-1', '--tipo', 'rq', '--tarea', 'Hacer algo'], ctx(r.raiz));
    const despues = leerEstado(r.raiz, 'X-1');
    assert.equal(despues.base, antes.base);
    assert.deepEqual(despues.ok_prod, { frase: 'ok', fecha: '2026-11-30' });
    assert.deepEqual(despues.transcripts, ['t1']);
    assert.equal(rqActivo(r.raiz), 'X-1');
  } finally { r.limpiar(); }
});

test('I3: abrir y cerrar usan documentacion.rutas del proyecto', async () => {
  const proyecto = { id: 'demo', documentacion: { rutas: { backlog: 'plan/tablero.md', changelog: 'registro/' } } };
  const r = repoTemporal({ proyecto });
  try {
    await abrir(['X-1', '--tipo', 'rq', '--tarea', 'Hacer algo'], ctx(r.raiz));
    assert.match(leer(r.raiz, 'plan/tablero.md'), /\| X-1 \| Hacer algo \|.*\| En curso \|/);
    assert.equal(existsSync(join(r.raiz, 'docs', 'backlog.md')), false);
    await cerrar(['--resumen', 'Quedó hecho'], ctx(r.raiz));
    const mes = new Date().toISOString().slice(0, 7);
    assert.match(leer(r.raiz, 'plan/tablero.md'), /\| X-1 \|.*\| Hecho \d\d\/\d\d\/\d{4} \|/);
    assert.match(leer(r.raiz, `registro/${mes}.md`), /X-1/);
    assert.equal(existsSync(join(r.raiz, 'docs', 'log', 'changelog')), false);
    assert.deepEqual(git(r.raiz, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['docs/log/rq.jsonl', 'docs/rq/X-1/estado.yml', 'plan/tablero.md', `registro/${mes}.md`]);
    assert.equal(git(r.raiz, 'log', '-1', '--format=%s'), 'docs(X-1): cierre [skip ci]');
  } finally { r.limpiar(); }
});

test('I3: con documentacion.repo en otro repo, el cierre commitea ahí sólo el backlog y el changelog', async () => {
  const docs = repoTemporal({ proyecto: { id: 'docs' } });
  const r = repoTemporal({ proyecto: { id: 'demo', documentacion: { repo: docs.raiz } } });
  try {
    await abrir(['X-1', '--tipo', 'rq', '--tarea', 'Hacer algo'], ctx(r.raiz));
    assert.match(leer(docs.raiz, 'docs/backlog.md'), /\| X-1 \| Hacer algo \|.*\| En curso \|/);
    assert.equal(existsSync(join(r.raiz, 'docs', 'backlog.md')), false);
    await cerrar(['--resumen', 'Quedó hecho'], ctx(r.raiz));
    const mes = new Date().toISOString().slice(0, 7);
    assert.match(leer(docs.raiz, 'docs/backlog.md'), /\| X-1 \|.*\| Hecho /);
    assert.match(leer(docs.raiz, `docs/log/changelog/${mes}.md`), /X-1/);
    assert.deepEqual(git(docs.raiz, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['docs/backlog.md', `docs/log/changelog/${mes}.md`]);
    assert.equal(git(docs.raiz, 'log', '-1', '--format=%s'), 'docs(X-1): cierre [skip ci]');
    assert.deepEqual(git(r.raiz, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['docs/log/rq.jsonl', 'docs/rq/X-1/estado.yml']);
    assert.equal(git(r.raiz, 'log', '-1', '--format=%s'), 'docs(X-1): cierre [skip ci]');
    // el repo de docs queda limpio
    assert.equal(git(docs.raiz, 'status', '--porcelain'), '');
  } finally { r.limpiar(); docs.limpiar(); }
});
