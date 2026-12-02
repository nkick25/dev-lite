import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import yaml from '../plugin/scripts/vendor/js-yaml.mjs';
import { repoTemporal } from './helpers.mjs';
import { lineamientosPara } from '../plugin/scripts/lib/lineamientos.mjs';
import cli from '../plugin/scripts/lib/cli/lineamientos.mjs';

// Fixture de un lineamientos.yml típico (rutas genéricas).
const UI_RUTAS = ['src/components/**', 'src/pages/**'];
const LIN = {
  areas: {
    negocio: {
      docs: ['docs/negocio/reglas.md', 'docs/arq/', 'docs/contexto.md', '.dev-fullflow/adr/'],
      rutas: [],
      roles: ['disenador', 'revisor'],
    },
    ui: {
      docs: ['docs/estandares/ui-ux.md', 'docs/estandares/hoja-estilos/'],
      rutas: UI_RUTAS,
      roles: ['disenador', 'constructor', 'revisor'],
      verificar: ['npm run lint:ui'],
    },
    ux: { docs: ['docs/estandares/ui-ux.md'], rutas: UI_RUTAS, roles: ['disenador', 'revisor'] },
    backend: {
      docs: ['CLAUDE.md#Base de datos', '.dev-fullflow/reglas.md'],
      rutas: ['supabase/**', 'src/lib/data/**'],
      roles: ['disenador', 'constructor', 'revisor', 'seguridad'],
      verificar: ['npm run test:db', 'npx tsc --noEmit'],
    },
  },
};
const nombres = (r) => r.map((x) => x.area);

test('constructor sobre una pantalla: ui con su verificación, sin negocio', () => {
  const r = lineamientosPara(LIN, 'constructor', ['src/pages/A.tsx']);
  assert.deepEqual(nombres(r), ['ui']);
  assert.deepEqual(r[0].verificar, ['npm run lint:ui']);
});

test('constructor sobre una migración: backend', () => {
  assert.deepEqual(nombres(lineamientosPara(LIN, 'constructor', ['supabase/migrations/1.sql'])), ['backend']);
});

test('diseñador sobre una pantalla: negocio, ui y ux', () => {
  assert.deepEqual(nombres(lineamientosPara(LIN, 'disenador', ['src/pages/A.tsx'])), ['negocio', 'ui', 'ux']);
});

test('revisor sin archivos: las cuatro áreas', () => {
  assert.deepEqual(nombres(lineamientosPara(LIN, 'revisor', [])), ['negocio', 'ui', 'ux', 'backend']);
});

test('sin lineamientos o rol desconocido: vacío', () => {
  assert.deepEqual(lineamientosPara({}, 'revisor', []), []);
  assert.deepEqual(lineamientosPara(LIN, 'tester', []), []);
});

function repoCon(lin) {
  const r = repoTemporal();
  if (lin) writeFileSync(join(r.raiz, '.dev-fullflow', 'lineamientos.yml'), yaml.dump(lin));
  return r;
}
const salida = () => {
  const lineas = [];
  return { lineas, io: { log: (t) => lineas.push(t) } };
};

test('cli imprime una línea por área', async () => {
  const r = repoCon(LIN);
  try {
    const { lineas, io } = salida();
    await cli(['--rol', 'constructor', '--archivos', 'src/pages/A.tsx', 'src/components/B.tsx'], { raiz: r.raiz, proyecto: {}, io });
    assert.deepEqual(lineas, ['ui: docs/estandares/ui-ux.md, docs/estandares/hoja-estilos/ · verificar: npm run lint:ui']);
  } finally {
    r.limpiar();
  }
});

test('cli sin lineamientos.yml avisa', async () => {
  const r = repoCon(null);
  try {
    const { lineas, io } = salida();
    await cli(['--rol', 'revisor'], { raiz: r.raiz, proyecto: {}, io });
    assert.deepEqual(lineas, ['El proyecto no declara lineamientos']);
  } finally {
    r.limpiar();
  }
});
