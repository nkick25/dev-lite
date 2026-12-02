import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoTemporal } from './helpers.mjs';
import { buscarRaiz, cargarProyecto, cargarLineamientos } from '../plugin/scripts/lib/proyecto.mjs';

const proyecto = { id: 'demo', sensible: { rutas: ['supabase/**'] }, tests: { e2e: 'npm run e2e' } };

test('buscarRaiz sube hasta .dev-fullflow/proyecto.yml', () => {
  const r = repoTemporal({ proyecto, archivos: { 'src/a/x.txt': 'x' } });
  try {
    assert.equal(buscarRaiz(join(r.raiz, 'src', 'a')), r.raiz);
  } finally { r.limpiar(); }
});

test('buscarRaiz devuelve null fuera de un proyecto', () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dev-lite-vacio-')));
  assert.equal(buscarRaiz(d), null);
});

test('cargarProyecto lee id, sensible.rutas y tests.e2e', () => {
  const r = repoTemporal({ proyecto });
  try {
    const p = cargarProyecto(r.raiz);
    assert.equal(p.id, 'demo');
    assert.deepEqual(p.sensible.rutas, ['supabase/**']);
    assert.equal(p.tests.e2e, 'npm run e2e');
  } finally { r.limpiar(); }
});

test('cargarProyecto sin yml lanza error claro', () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dev-lite-vacio-')));
  assert.throws(() => cargarProyecto(d), { message: `No hay .dev-fullflow/proyecto.yml en ${d}` });
});

test('cargarLineamientos devuelve {} si no existe y lee el yml si existe', () => {
  const r = repoTemporal({ proyecto, archivos: { '.dev-fullflow/lineamientos.yml': 'reglas:\n  - a\n' } });
  const s = repoTemporal({ proyecto });
  try {
    assert.deepEqual(cargarLineamientos(r.raiz), { reglas: ['a'] });
    assert.deepEqual(cargarLineamientos(s.raiz), {});
  } finally { r.limpiar(); s.limpiar(); }
});

test('agnóstico: ignora ~/.claude/dev-fullflow.json', () => {
  const r = repoTemporal({ proyecto });
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dev-lite-home-')));
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', 'dev-fullflow.json'), JSON.stringify({ proyectos: { x: { tests: { e2e: 'MAL' } } } }));
  const prev = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home; process.env.USERPROFILE = home;
  try {
    assert.equal(cargarProyecto(r.raiz).tests.e2e, 'npm run e2e');
  } finally {
    process.env.HOME = prev.HOME; process.env.USERPROFILE = prev.USERPROFILE; r.limpiar();
  }
});
