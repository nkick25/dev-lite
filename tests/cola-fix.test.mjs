import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { repoTemporal } from './helpers.mjs';
import { cargarProyecto } from '../plugin/scripts/lib/proyecto.mjs';
import { leerCola, estadoEnCola } from '../plugin/scripts/lib/cola.mjs';
import cola from '../plugin/scripts/lib/cli/cola.mjs';

const BACKLOG = '# Backlog\n\n| Código | Tarea | Prioridad | Estado | Impacto | Link |\n|---|---|---|---|---|---|\n| X-1 | Algo | | Pendiente | | |\n| X-2 | Otro | | Pendiente | | |\n';
const ctx = (raiz, salida = []) => ({ raiz, proyecto: cargarProyecto(raiz), io: { log: (t) => salida.push(t) } });
const sha = (t) => createHash('sha256').update(t).digest('hex');
const escribirSpec = (raiz, cod, txt) => {
  mkdirSync(join(raiz, 'docs', 'rq', cod), { recursive: true });
  writeFileSync(join(raiz, 'docs', 'rq', cod, 'spec.md'), txt);
};
const escribirCola = (raiz, txt) => {
  mkdirSync(join(raiz, 'docs', 'noche'), { recursive: true });
  writeFileSync(join(raiz, 'docs', 'noche', 'cola.yml'), txt);
};

test('I1: encolado sin spec y con spec después → cambio-el-spec', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': BACKLOG } });
  try {
    await cola(['agregar', 'X-1'], ctx(r.raiz));
    escribirSpec(r.raiz, 'X-1', '# nuevo\n');
    assert.equal(estadoEnCola(r.raiz, leerCola(r.raiz).rq[0]), 'cambio-el-spec');
  } finally { r.limpiar(); }
});

test('I2: ítems mal formados quedan invalido, nunca listo, y listar los muestra', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': BACKLOG } });
  try {
    escribirCola(r.raiz, [
      'rq:',
      '  - {codigo: X-1}',
      '  - 1',
      '  - null',
      '  - {codigo: ../x, hash_spec: null, agregado: "2026-12-01T00:00:00Z"}',
      '  - {codigo: X-2, hash_spec: abc, agregado: "2026-12-01T00:00:00Z"}',
      '  - {codigo: X-3, hash_spec: null, agregado: "nada"}',
      'fijos: 5',
      '',
    ].join('\n'));
    const c = leerCola(r.raiz);
    assert.equal(c.rq.length, 6);
    for (const i of c.rq) assert.equal(estadoEnCola(r.raiz, i), 'invalido');
    assert.deepEqual(c.fijos, { suite_completa: 'diaria', seguridad_completa: 'semanal', auditoria: 'diaria' });
    const sal = [];
    await cola(['listar'], ctx(r.raiz, sal));
    assert.match(sal[0], /^X-1 · invalido$/m);
    assert.match(sal[0], /^1 · invalido$/m);
    assert.match(sal[0], /^null · invalido$/m);
    await cola(['sacar', 'X-1'], ctx(r.raiz));
    assert.equal(leerCola(r.raiz).rq.length, 5);
    await assert.rejects(cola(['agregar', 'X-2'], ctx(r.raiz)), /mal formado/);
  } finally { r.limpiar(); }
});

test('I2: YAML roto → error claro', () => {
  const r = repoTemporal();
  try {
    escribirCola(r.raiz, 'rq: [\n  {a');
    assert.throws(() => leerCola(r.raiz), /docs\/noche\/cola\.yml está mal formado: /);
  } finally { r.limpiar(); }
});

test('M2: el BOM no cambia el hash', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': BACKLOG } });
  try {
    escribirSpec(r.raiz, 'X-1', '﻿hola\n');
    await cola(['agregar', 'X-1'], ctx(r.raiz));
    assert.equal(leerCola(r.raiz).rq[0].hash_spec, sha('hola\n'));
  } finally { r.limpiar(); }
});

test('M4: acción inválida falla antes de leer el archivo', async () => {
  const r = repoTemporal();
  try {
    escribirCola(r.raiz, 'rq: [\n  {a');
    await assert.rejects(cola(['borrar'], ctx(r.raiz)), /Uso: lite cola/);
  } finally { r.limpiar(); }
});
