import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { repoTemporal } from './helpers.mjs';
import { cargarProyecto } from '../plugin/scripts/lib/proyecto.mjs';
import { leerCola, estadoEnCola } from '../plugin/scripts/lib/cola.mjs';
import { guardarEstado } from '../plugin/scripts/lib/rq.mjs';
import cola from '../plugin/scripts/lib/cli/cola.mjs';

const BACKLOG = (estado = 'Pendiente') => `# Backlog\n\n| Código | Tarea | Prioridad | Estado | Impacto | Link |\n|---|---|---|---|---|---|\n| X-1 | Algo | | ${estado} | | |\n`;
const ctx = (raiz, salida = []) => ({ raiz, proyecto: cargarProyecto(raiz), io: { log: (t) => salida.push(t) } });
const sha = (t) => createHash('sha256').update(t).digest('hex');
const escribirSpec = (raiz, cod, txt) => {
  mkdirSync(join(raiz, 'docs', 'rq', cod), { recursive: true });
  writeFileSync(join(raiz, 'docs', 'rq', cod, 'spec.md'), txt);
};

test('encolar con spec guarda el hash; cambiar el spec → cambio-el-spec', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': BACKLOG(), 'docs/rq/X-1/spec.md': '# X-1\nuno\n' } });
  try {
    await cola(['agregar', 'X-1'], ctx(r.raiz));
    const c = leerCola(r.raiz);
    assert.equal(c.rq.length, 1);
    assert.equal(c.rq[0].codigo, 'X-1');
    assert.equal(c.rq[0].hash_spec, sha('# X-1\nuno\n'));
    assert.equal(estadoEnCola(r.raiz, c.rq[0]), 'listo');
    escribirSpec(r.raiz, 'X-1', '# X-1\ndos\n');
    assert.equal(estadoEnCola(r.raiz, c.rq[0]), 'cambio-el-spec');
  } finally { r.limpiar(); }
});

test('el hash ignora CRLF', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': BACKLOG() } });
  try {
    escribirSpec(r.raiz, 'X-1', 'a\r\nb\r\n');
    await cola(['agregar', 'X-1'], ctx(r.raiz));
    assert.equal(leerCola(r.raiz).rq[0].hash_spec, sha('a\nb\n'));
    escribirSpec(r.raiz, 'X-1', 'a\nb\n');
    assert.equal(estadoEnCola(r.raiz, leerCola(r.raiz).rq[0]), 'listo');
  } finally { r.limpiar(); }
});

test('sin spec → hash null y listo; los fijos salen por defecto', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': BACKLOG() } });
  try {
    await cola(['agregar', 'X-1'], ctx(r.raiz));
    const c = leerCola(r.raiz);
    assert.equal(c.rq[0].hash_spec, null);
    assert.equal(estadoEnCola(r.raiz, c.rq[0]), 'listo');
    assert.deepEqual(c.fijos, { suite_completa: 'diaria', seguridad_completa: 'semanal', auditoria: 'diaria' });
  } finally { r.limpiar(); }
});

test('los fijos salen de proyecto.noche.fijos si existe', async () => {
  const fijos = { suite_completa: 'semanal', seguridad_completa: 'semanal', auditoria: 'semanal' };
  const r = repoTemporal({ proyecto: { id: 'd', noche: { fijos } }, archivos: { 'docs/backlog.md': BACKLOG() } });
  try {
    await cola(['agregar', 'X-1'], ctx(r.raiz));
    assert.deepEqual(leerCola(r.raiz).fijos, fijos);
  } finally { r.limpiar(); }
});

test('código sin fila en el backlog, o inválido → error', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': BACKLOG() } });
  try {
    await assert.rejects(cola(['agregar', 'Z-9'], ctx(r.raiz)), /abrilo antes con lite abrir/);
    await assert.rejects(cola(['agregar', '../x'], ctx(r.raiz)), /inválido/);
  } finally { r.limpiar(); }
});

test('agregar dos veces no duplica; sacar lo quita; sacar uno no encolado lanza', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': BACKLOG() } });
  try {
    const sal = [];
    await cola(['agregar', 'X-1'], ctx(r.raiz, sal));
    await cola(['agregar', 'X-1'], ctx(r.raiz, sal));
    assert.equal(leerCola(r.raiz).rq.length, 1);
    assert.match(sal.at(-1), /ya estaba en la cola/);
    await cola(['sacar', 'X-1'], ctx(r.raiz));
    assert.equal(leerCola(r.raiz).rq.length, 0);
    await assert.rejects(cola(['sacar', 'X-1'], ctx(r.raiz)), /no está en la cola/);
  } finally { r.limpiar(); }
});

test('RQ cerrado (fila Hecho o estado.cerrado) → cerrado', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': BACKLOG() } });
  try {
    await cola(['agregar', 'X-1'], ctx(r.raiz));
    const item = leerCola(r.raiz).rq[0];
    writeFileSync(join(r.raiz, 'docs', 'backlog.md'), BACKLOG('Hecho 01/12/2026'));
    assert.equal(estadoEnCola(r.raiz, item), 'cerrado');
    writeFileSync(join(r.raiz, 'docs', 'backlog.md'), BACKLOG());
    assert.equal(estadoEnCola(r.raiz, item), 'listo');
    guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', cerrado: '2026-12-01' });
    assert.equal(estadoEnCola(r.raiz, item), 'cerrado');
  } finally { r.limpiar(); }
});

test('listar imprime una línea por RQ más los fijos', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': BACKLOG() } });
  try {
    await cola(['agregar', 'X-1'], ctx(r.raiz));
    const sal = [];
    await cola(['listar'], ctx(r.raiz, sal));
    const lineas = sal.join('\n').split('\n');
    assert.match(lineas[0], /^X-1 · listo · agregado \d{2}\/\d{2}\/\d{4}$/);
    assert.match(lineas[1], /suite_completa/);
    assert.equal(readFileSync(join(r.raiz, 'docs/noche/cola.yml'), 'utf8').includes('X-1'), true);
  } finally { r.limpiar(); }
});
