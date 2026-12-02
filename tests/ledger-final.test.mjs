// Tanda final, del ledger: códigos de RQ válidos (L2), la corrida completa más nueva (L3, M2), migraciones por glob (M2)
// y el transcript del OK de PROD (M4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, mkdtempSync, utimesSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import yaml from '../plugin/scripts/vendor/js-yaml.mjs';
import { repoTemporal, git } from './helpers.mjs';
import { guardarEstado, leerEstado, fijarActivo, dirRq } from '../plugin/scripts/lib/rq.mjs';
import { cargarProyecto } from '../plugin/scripts/lib/proyecto.mjs';
import { completaVigente, leerCompleta, ramasDeCompleta } from '../plugin/scripts/lib/e2e.mjs';
import { evaluarProd } from '../plugin/scripts/lib/prod.mjs';
import abrir from '../plugin/scripts/lib/cli/abrir.mjs';
import okProd from '../plugin/scripts/lib/cli/ok-prod.mjs';
import seguridad from '../plugin/scripts/lib/cli/seguridad.mjs';
import e2e from '../plugin/scripts/lib/cli/e2e.mjs';
import medir from '../plugin/scripts/lib/cli/medir.mjs';

const IO = { log() {} };
const ctx = (raiz) => ({ raiz, proyecto: cargarProyecto(raiz), io: IO });
const escribir = (raiz, rel, txt) => { mkdirSync(dirname(join(raiz, rel)), { recursive: true }); writeFileSync(join(raiz, rel), txt); };

// ---------------------------------------------------------------------------
// L2
// ---------------------------------------------------------------------------

test('L2: un código de RQ con ruta ("../x", barras, vacío) se rechaza en abrir, --rq y el estado', async () => {
  const r = repoTemporal({ proyecto: { id: 'demo', tests: { e2e: 'x {specs}' } } });
  try {
    for (const malo of ['../x', 'a/b', '..', '-x', 'a b', 'a\\b']) {
      await assert.rejects(abrir([malo, '--tipo', 'rq', '--tarea', 't'], ctx(r.raiz)), /Código de RQ inválido/, malo);
      await assert.rejects(okProd(['frase', '--rq', malo], ctx(r.raiz)), /Código de RQ inválido/, malo);
      await assert.rejects(seguridad(['registrar', '--criticos', '0', '--informe', 'x', '--rq', malo], ctx(r.raiz)), /Código de RQ inválido/, malo);
      await assert.rejects(e2e(['e2e/a.spec.ts', '--rq', malo], ctx(r.raiz)), /Código de RQ inválido/, malo);
      await assert.rejects(medir([malo], ctx(r.raiz)), /Código de RQ inválido/, malo);
      assert.throws(() => dirRq(r.raiz, malo), /Código de RQ inválido/, malo);
      assert.throws(() => guardarEstado(r.raiz, malo, {}), /Código de RQ inválido/, malo);
      assert.throws(() => leerEstado(r.raiz, malo), /Código de RQ inválido/, malo);
    }
    assert.equal(existsSync(join(r.raiz, 'docs', 'rq')), false);
    assert.equal(existsSync(join(r.raiz, '..', 'x')), false);
    // los códigos normales siguen valiendo
    await abrir(['PLG-12_b', '--tipo', 'rq', '--tarea', 't'], ctx(r.raiz));
    assert.equal(leerEstado(r.raiz, 'PLG-12_b').codigo, 'PLG-12_b');
  } finally { r.limpiar(); }
});

// ---------------------------------------------------------------------------
// L3 y M2: la corrida completa
// ---------------------------------------------------------------------------

const AHORA = new Date('2026-11-30T12:00:00Z');
const hace = (h) => new Date(AHORA - h * 3600e3).toISOString();

// Repo con la rama `rama` que tiene (commiteada) una corrida; HEAD queda en rq/X-1 sobre la base, sin corrida propia.
function repoConCorridaEnRama(rama, corrida, proyecto = { id: 'demo' }) {
  const r = repoTemporal({ proyecto });
  const base = git(r.raiz, 'rev-parse', 'HEAD');
  if (rama !== 'main') git(r.raiz, 'switch', '-q', '-c', rama);
  escribir(r.raiz, 'docs/noche/ultima-completa.yml', yaml.dump({ commit: base, rojos: [], ...corrida }));
  git(r.raiz, 'add', '-A'); git(r.raiz, 'commit', '-q', '-m', 'noche');
  if (rama === 'main') git(r.raiz, 'push', '-q', 'origin', 'main');
  git(r.raiz, 'switch', '-q', '-c', 'rq/X-1', base);
  guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', tipo: 'rq', base, transcripts: [] });
  return { r, base };
}

test('L3: una corrida local con la fecha ilegible cuenta como roja y no pierde contra un ok de main', () => {
  const { r } = repoConCorridaEnRama('main', { fecha: hace(2), ok: true });
  try {
    const estado = leerEstado(r.raiz, 'X-1');
    assert.equal(completaVigente(r.raiz, estado, AHORA).ok, true);
    escribir(r.raiz, 'docs/noche/ultima-completa.yml', yaml.dump({ fecha: 'no es una fecha', commit: estado.base, ok: true, rojos: [] }));
    const res = completaVigente(r.raiz, estado, AHORA);
    assert.equal(res.ok, false);
    assert.match(res.motivo, /ilegible/);
    assert.equal(leerCompleta(r.raiz).fecha, 'no es una fecha');
  } finally { r.limpiar(); }
});

test('L3: un rojo local más nuevo gana a un ok de main', () => {
  const { r } = repoConCorridaEnRama('main', { fecha: hace(10), ok: true });
  try {
    const estado = leerEstado(r.raiz, 'X-1');
    assert.equal(completaVigente(r.raiz, estado, AHORA).ok, true);
    escribir(r.raiz, 'docs/noche/ultima-completa.yml', yaml.dump({ fecha: hace(1), commit: estado.base, ok: false, rojos: [{ suite: 'e2e', test: 'x', clase: 'codigo' }] }));
    const res = completaVigente(r.raiz, estado, AHORA);
    assert.equal(res.ok, false);
    assert.match(res.motivo, /rojo/);
  } finally { r.limpiar(); }
});

test('M2: la corrida se busca también en las ramas de ramas_prod', () => {
  assert.deepEqual(ramasDeCompleta({}), ['main']);
  assert.deepEqual(ramasDeCompleta({ ramas_prod: ['release'], repos: [{ nombre: 'a', ramas_prod: ['prod', 'release'] }, { nombre: 'b' }] }), ['main', 'release', 'prod']);
  assert.deepEqual(ramasDeCompleta({ ramas_prod: ['--upload-pack=x', 'a b', '../x', 7] }), ['main']);
  // sin declarar ramas_prod, una corrida que sólo está en `release` no se ve
  let { r } = repoConCorridaEnRama('release', { fecha: hace(2), ok: true });
  try { assert.equal(completaVigente(r.raiz, leerEstado(r.raiz, 'X-1'), AHORA).ok, false); } finally { r.limpiar(); }
  // declarada, sí
  ({ r } = repoConCorridaEnRama('release', { fecha: hace(2), ok: true }, { id: 'demo', repos: [{ nombre: 'repo', ramas_prod: ['main', 'release'] }] }));
  try { assert.equal(completaVigente(r.raiz, leerEstado(r.raiz, 'X-1'), AHORA).ok, true); } finally { r.limpiar(); }
  ({ r } = repoConCorridaEnRama('release', { fecha: hace(2), ok: true }, { id: 'demo', ramas_prod: ['release'] }));
  try { assert.equal(completaVigente(r.raiz, leerEstado(r.raiz, 'X-1'), AHORA).ok, true); } finally { r.limpiar(); }
});

// ---------------------------------------------------------------------------
// M2: el circuito usa datos.migraciones
// ---------------------------------------------------------------------------

const VIGENTES = { e2eVigente: () => ({ ok: true }), completaVigente: () => ({ ok: true }), pasadaVigente: () => ({ requerida: false, ok: true }) };

function repoConOk(proyecto) {
  const r = repoTemporal({ proyecto });
  git(r.raiz, 'switch', '-c', 'rq/X-1');
  const base = git(r.raiz, 'rev-parse', 'HEAD');
  guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', tipo: 'rq', base, transcripts: [], ok_prod: { frase: 'ok', fecha: '2026-11-30', commit: base } });
  fijarActivo(r.raiz, 'X-1');
  return r;
}

test('M2: circuito_prod mira datos.migraciones (glob), no sólo supabase/migrations', async () => {
  const r = repoConOk({ id: 'demo', circuito_prod: [{ paso: 'sql:prod' }, { paso: 'push' }], datos: { migraciones: ['db/cambios/**'] } });
  try {
    const push = { toolName: 'Bash', toolInput: { command: 'git push origin HEAD:main' }, cwd: r.raiz };
    // una migración en la carpeta por defecto no cuenta si el proyecto declara otra
    escribir(r.raiz, 'supabase/migrations/20261130000000_vieja.sql', 'select 1;');
    assert.equal(await evaluarProd(push, VIGENTES), null);
    // una en la carpeta declarada sí
    escribir(r.raiz, 'db/cambios/20261130000001_nueva.sql', 'select 1;');
    const d = await evaluarProd(push, VIGENTES);
    assert.match(d.deny, /apply_migration/);
    assert.match(d.deny, /nueva/);
    assert.doesNotMatch(d.deny, /vieja/);
  } finally { r.limpiar(); }
  // sin declarar datos.migraciones: `**/migrations/**`, en cualquier carpeta
  const s = repoConOk({ id: 'demo', circuito_prod: [{ paso: 'sql:prod' }] });
  try {
    escribir(s.raiz, 'backend/migrations/20261130000002_otra.sql', 'select 1;');
    const d = await evaluarProd({ toolName: 'Bash', toolInput: { command: 'git push origin HEAD:main' }, cwd: s.raiz }, VIGENTES);
    assert.match(d.deny, /otra/);
  } finally { s.limpiar(); }
});

// ---------------------------------------------------------------------------
// M4
// ---------------------------------------------------------------------------

test('M4: ok-prod sin --transcript usa el transcript del estado con mtime más reciente', async () => {
  process.env.DEV_LITE_TEST = '1';
  const carpeta = mkdtempSync(join(tmpdir(), 'dl-m4-'));
  const linea = (texto) => `${JSON.stringify({ type: 'user', timestamp: '2099-01-01T00:00:00.000Z', message: { role: 'user', content: texto } })}\n`;
  const viejo = join(carpeta, 'viejo.jsonl');
  const nuevo = join(carpeta, 'nuevo.jsonl');
  writeFileSync(viejo, linea('Dale, pasalo a PROD'));
  writeFileSync(nuevo, linea('Mandalo a producción ahora'));
  utimesSync(viejo, new Date('2026-01-01'), new Date('2026-01-01'));
  utimesSync(nuevo, new Date('2026-06-01'), new Date('2026-06-01'));
  const guardada = process.env.CLAUDE_TRANSCRIPT_PATH;
  delete process.env.CLAUDE_TRANSCRIPT_PATH;
  const r = repoTemporal();
  try {
    // el más reciente por mtime es `nuevo`, aunque `viejo` sea el último de la lista
    guardarEstado(r.raiz, 'A-1', { codigo: 'A-1', tipo: 'rq', transcripts: [nuevo, viejo, join(carpeta, 'no-existe.jsonl')] });
    await assert.rejects(okProd(['Dale, pasalo a PROD', '--rq', 'A-1'], ctx(r.raiz)), /no figura/);
    await okProd(['Mandalo a producción ahora', '--rq', 'A-1'], ctx(r.raiz));
    assert.equal(leerEstado(r.raiz, 'A-1').ok_prod.frase, 'Mandalo a producción ahora');
    // sin ninguno que exista: error que pide el transcript
    guardarEstado(r.raiz, 'B-1', { codigo: 'B-1', tipo: 'rq', transcripts: [join(carpeta, 'no-existe.jsonl')] });
    await assert.rejects(okProd(['x', '--rq', 'B-1'], ctx(r.raiz)), /sin el transcript/);
  } finally {
    if (guardada !== undefined) process.env.CLAUDE_TRANSCRIPT_PATH = guardada;
    r.limpiar();
  }
});
