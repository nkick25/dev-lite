import { test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { repoTemporal, git } from './helpers.mjs';
import { guardarEstado, leerEstado, fijarActivo } from '../plugin/scripts/lib/rq.mjs';
import { tocaSensible, pasadaVigente } from '../plugin/scripts/lib/seguridad.mjs';
import registrar from '../plugin/scripts/lib/cli/seguridad.mjs';

const PROYECTO = { id: 'demo', sensible: { rutas: ['supabase/migrations/**', 'src/auth/**'] } };

// Repo con rama rq/X-1 activa y su estado.
function repoRq() {
  const r = repoTemporal({ proyecto: PROYECTO });
  git(r.raiz, 'switch', '-c', 'rq/X-1');
  const base = git(r.raiz, 'rev-parse', 'HEAD');
  const estado = { codigo: 'X-1', tipo: 'rq', base, transcripts: [] };
  guardarEstado(r.raiz, 'X-1', estado);
  fijarActivo(r.raiz, 'X-1');
  return { r, estado };
}
const tocar = (raiz, rel, msg = 'cambio') => {
  mkdirSync(raiz + '/' + rel.split('/').slice(0, -1).join('/'), { recursive: true });
  writeFileSync(raiz + '/' + rel, msg + Math.random());
  git(raiz, 'add', '-A');
  git(raiz, 'commit', '-m', msg);
};

const informe = (raiz, txt = 'informe') => { mkdirSync(raiz + '/docs/rq/X-1', { recursive: true }); writeFileSync(raiz + '/docs/rq/X-1/seguridad.md', txt); };
const IO = { log() {} };
const REG = (raiz, n = '0') => registrar(['registrar', '--criticos', n, '--informe', 'docs/rq/X-1/seguridad.md'], { raiz, proyecto: PROYECTO, io: IO });

test('diff en supabase/migrations: requerida y sin registrar → ok false', () => {
  const { r, estado } = repoRq();
  try {
    tocar(r.raiz, 'supabase/migrations/x.sql');
    assert.equal(tocaSensible(r.raiz, PROYECTO, estado), true);
    const p = pasadaVigente(r.raiz, PROYECTO, estado);
    assert.equal(p.requerida, true);
    assert.equal(p.ok, false);
  } finally { r.limpiar(); }
});

test('registrar en HEAD con 0 críticos → ok; un commit nuevo la vence; 1 crítico no sirve', async () => {
  const { r } = repoRq();
  try {
    tocar(r.raiz, 'supabase/migrations/x.sql');
    const io = { log() {} };
    informe(r.raiz);
    await registrar(['registrar', '--criticos', '0', '--informe', 'docs/rq/X-1/seguridad.md'], { raiz: r.raiz, proyecto: PROYECTO, io });
    let estado = leerEstado(r.raiz, 'X-1');
    assert.equal(estado.seguridad.commit, git(r.raiz, 'rev-parse', 'HEAD'));
    assert.equal(estado.seguridad.informe, 'docs/rq/X-1/seguridad.md');
    assert.deepEqual(pasadaVigente(r.raiz, PROYECTO, estado), { requerida: true, ok: true });

    tocar(r.raiz, 'src/otro.ts');
    const vencida = pasadaVigente(r.raiz, PROYECTO, estado);
    assert.equal(vencida.ok, false);
    assert.match(vencida.motivo, /venció/);

    await registrar(['registrar', '--criticos', '1', '--informe', 'docs/rq/X-1/seguridad.md'], { raiz: r.raiz, proyecto: PROYECTO, io });
    estado = leerEstado(r.raiz, 'X-1');
    const con1 = pasadaVigente(r.raiz, PROYECTO, estado);
    assert.equal(con1.ok, false);
    assert.match(con1.motivo, /crítico/);
  } finally { r.limpiar(); }
});

test('diff sólo en src/pages: no requerida', () => {
  const { r, estado } = repoRq();
  try {
    tocar(r.raiz, 'src/pages/x.tsx');
    assert.equal(tocaSensible(r.raiz, PROYECTO, estado), false);
    assert.deepEqual(pasadaVigente(r.raiz, PROYECTO, estado), { requerida: false, ok: true });
  } finally { r.limpiar(); }
});

test('registrar valida --criticos', async () => {
  const { r } = repoRq();
  try {
    informe(r.raiz);
    await assert.rejects(registrar(['registrar', '--criticos', 'x', '--informe', 'a.md'], { raiz: r.raiz, proyecto: PROYECTO, io: {} }), /criticos/);
    await assert.rejects(registrar(['registrar', '--criticos', '0'], { raiz: r.raiz, proyecto: PROYECTO, io: {} }), /informe/);
  } finally { r.limpiar(); }
});

test('C1: archivo sensible sin commitear (nuevo o modificado) después de registrar → no ok', async () => {
  const { r } = repoRq();
  try {
    tocar(r.raiz, 'supabase/migrations/x.sql');
    informe(r.raiz);
    await REG(r.raiz);
    writeFileSync(r.raiz + '/supabase/migrations/evil.sql', 'drop table x');
    let p = pasadaVigente(r.raiz, PROYECTO, leerEstado(r.raiz, 'X-1'));
    assert.equal(p.ok, false);
    assert.match(p.motivo, /cambios sin commitear en rutas sensibles/);
    git(r.raiz, 'add', '-A');
    git(r.raiz, 'reset', '-q');
    writeFileSync(r.raiz + '/supabase/migrations/x.sql', 'cambiado');
    p = pasadaVigente(r.raiz, PROYECTO, leerEstado(r.raiz, 'X-1'));
    assert.equal(p.ok, false);
  } finally { r.limpiar(); }
});

test('I1: ruta con ñ se detecta como sensible', () => {
  const { r, estado } = repoRq();
  try {
    tocar(r.raiz, 'supabase/migrations/año.sql');
    assert.equal(tocaSensible(r.raiz, PROYECTO, estado), true);
  } finally { r.limpiar(); }
});

test('I2: mover un archivo fuera de una ruta sensible se detecta', () => {
  const r = repoTemporal({ proyecto: PROYECTO, archivos: { 'supabase/migrations/a.sql': 'select 1;'.repeat(5) } });
  try {
    git(r.raiz, 'switch', '-c', 'rq/X-1');
    const base = git(r.raiz, 'rev-parse', 'HEAD');
    mkdirSync(r.raiz + '/old', { recursive: true });
    git(r.raiz, 'mv', 'supabase/migrations/a.sql', 'old/a.sql');
    git(r.raiz, 'commit', '-m', 'mover');
    assert.equal(tocaSensible(r.raiz, PROYECTO, { base }), true);
  } finally { r.limpiar(); }
});

test('I3: --criticos estricto y el estado con criticos no entero no pasa', async () => {
  const { r } = repoRq();
  try {
    informe(r.raiz);
    for (const v of ['', ' ', '0x0', '1e0', '-1', '1.5']) {
      await assert.rejects(registrar(['registrar', '--criticos', v, '--informe', 'docs/rq/X-1/seguridad.md'], { raiz: r.raiz, proyecto: PROYECTO, io: IO }), /criticos/);
    }
    tocar(r.raiz, 'supabase/migrations/x.sql');
    const head = git(r.raiz, 'rev-parse', 'HEAD');
    for (const c of [null, '', false, '0', undefined]) {
      const p = pasadaVigente(r.raiz, PROYECTO, { ...leerEstado(r.raiz, 'X-1'), seguridad: { commit: head, criticos: c } });
      assert.equal(p.ok, false, String(c));
    }
  } finally { r.limpiar(); }
});

test('I4: commitear sólo docs/rq/<código>/ no vence la pasada; otro archivo sí', async () => {
  const { r } = repoRq();
  try {
    tocar(r.raiz, 'supabase/migrations/x.sql');
    informe(r.raiz);
    await REG(r.raiz);
    git(r.raiz, 'add', '-A');
    git(r.raiz, 'commit', '-m', 'informe y estado');
    assert.equal(pasadaVigente(r.raiz, PROYECTO, leerEstado(r.raiz, 'X-1')).ok, true);
    tocar(r.raiz, 'src/otro.ts');
    const p = pasadaVigente(r.raiz, PROYECTO, leerEstado(r.raiz, 'X-1'));
    assert.equal(p.ok, false);
    assert.match(p.motivo, /venció/);
  } finally { r.limpiar(); }
});

test('I5: --informe tiene que ser docs/rq/<código>/seguridad.md, existir y no estar vacío', async () => {
  const { r } = repoRq();
  try {
    await assert.rejects(REG(r.raiz), /no existe|vacío/i);
    informe(r.raiz, '');
    await assert.rejects(REG(r.raiz), /vacío/);
    informe(r.raiz);
    await assert.rejects(registrar(['registrar', '--criticos', '0', '--informe', 'otro.md'], { raiz: r.raiz, proyecto: PROYECTO, io: IO }), /tiene que ser/);
    await REG(r.raiz);
  } finally { r.limpiar(); }
});

test('globs de sensible con barra invertida se normalizan', () => {
  const { r, estado } = repoRq();
  try {
    tocar(r.raiz, 'supabase/migrations/x.sql');
    assert.equal(tocaSensible(r.raiz, { sensible: { rutas: ['supabase' + String.fromCharCode(92) + 'migrations' + String.fromCharCode(92) + '**'] } }, estado), true);
  } finally { r.limpiar(); }
});

test('docs/noche/** sin commitear no cuenta como cambio sensible sin commitear', async () => {
  const p = { id: 'demo', sensible: { rutas: ['supabase/migrations/**', 'docs/noche/**'] } };
  const { r } = repoRq();
  try {
    tocar(r.raiz, 'supabase/migrations/x.sql');
    informe(r.raiz);
    await registrar(['registrar', '--criticos', '0', '--informe', 'docs/rq/X-1/seguridad.md'], { raiz: r.raiz, proyecto: p, io: { log() {} } });
    mkdirSync(r.raiz + '/docs/noche', { recursive: true });
    writeFileSync(r.raiz + '/docs/noche/x.md', 'informe');
    assert.deepEqual(pasadaVigente(r.raiz, p, leerEstado(r.raiz, 'X-1')), { requerida: true, ok: true });
  } finally { r.limpiar(); }
});
