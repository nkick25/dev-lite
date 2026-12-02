import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from '../plugin/scripts/vendor/js-yaml.mjs';
import { repoTemporal, git } from './helpers.mjs';
import { guardarEstado, leerEstado, fijarActivo } from '../plugin/scripts/lib/rq.mjs';
import { intentarLock, soltarLock, lockE2e, lockNoche } from '../plugin/scripts/lib/lock.mjs';
import { e2eVigente, completaVigente, clasificarRojos, comandoConSpecs, leerCompleta } from '../plugin/scripts/lib/e2e.mjs';
import e2e from '../plugin/scripts/lib/cli/e2e.mjs';
import { cargarProyecto } from '../plugin/scripts/lib/proyecto.mjs';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-e2e.mjs').replace(/\\/g, '/');
const ID_E2E = `demo-e2e-${process.pid}`; // con el pid, para que dos `npm test` en paralelo no compartan lock
const CMD = `node "${FAKE}" {specs}`;

// Repo con RQ activo X-1 en rama rq/X-1; `archivos` se commitean sobre la base.
function repoConRq({ archivos = {}, tests = { e2e: CMD }, id = ID_E2E } = {}) {
  const r = repoTemporal({ proyecto: { id, tests } });
  git(r.raiz, 'switch', '-c', 'rq/X-1');
  const base = git(r.raiz, 'rev-parse', 'HEAD');
  guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', tipo: 'rq', base, transcripts: [] });
  fijarActivo(r.raiz, 'X-1');
  if (Object.keys(archivos).length) {
    for (const [rel, txt] of Object.entries(archivos)) {
      mkdirSync(dirname(join(r.raiz, rel)), { recursive: true });
      writeFileSync(join(r.raiz, rel), txt);
    }
    git(r.raiz, 'add', '-A');
    git(r.raiz, 'commit', '-m', 'cambio');
  }
  return { ...r, base };
}

const correr = async (r, args, env = {}) => {
  const logs = [];
  const antes = {};
  for (const [k, v] of Object.entries(env)) { antes[k] = process.env[k]; process.env[k] = v; }
  try {
    await e2e(args, { raiz: r.raiz, proyecto: cargarProyecto(r.raiz), io: { log: (t) => logs.push(t) } });
    return { logs };
  } finally {
    for (const [k, v] of Object.entries(antes)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
};

test('sin specs en el diff ni dados: error "pasá el spec", nunca la suite entera', async () => {
  const r = repoConRq();
  try {
    await assert.rejects(correr(r, []), /pasá el spec/);
    assert.equal(leerEstado(r.raiz, 'X-1').e2e, undefined);
  } finally { r.limpiar(); }
});

test('con e2e/a.spec.ts en el diff corre con el spec entre comillas y registra ok', async () => {
  const r = repoConRq({ archivos: { 'e2e/a.spec.ts': 'x', 'src/b.ts': 'y' } });
  try {
    const { logs } = await correr(r, [], { FAKE_E2E: '0' });
    assert.match(logs.join('\n'), /args: \["e2e\/a\.spec\.ts"\]/);
    assert.deepEqual(leerEstado(r.raiz, 'X-1').e2e, { commit: git(r.raiz, 'rev-parse', 'HEAD'), ok: true, limpio: true, specs: ['e2e/a.spec.ts'] });
    assert.equal(e2eVigente(r.raiz, leerEstado(r.raiz, 'X-1')).ok, true);
    // un commit nuevo lo deja vencido
    writeFileSync(join(r.raiz, 'z.txt'), 'z');
    git(r.raiz, 'add', '-A'); git(r.raiz, 'commit', '-m', 'otro');
    assert.equal(e2eVigente(r.raiz, leerEstado(r.raiz, 'X-1')).ok, false);
  } finally { r.limpiar(); }
});

test('specs dados por argumento; rojo registra ok:false y falla; 78 no registra', async () => {
  const r = repoConRq();
  try {
    await assert.rejects(correr(r, ['e2e/p.spec.ts', 'e2e/q.spec.ts'], { FAKE_E2E: '1' }), /E2E en rojo/);
    const e = leerEstado(r.raiz, 'X-1').e2e;
    assert.equal(e.ok, false);
    assert.deepEqual(e.specs, ['e2e/p.spec.ts', 'e2e/q.spec.ts']);
    assert.equal(e2eVigente(r.raiz, leerEstado(r.raiz, 'X-1')).ok, false);
    // 78: no registra (queda lo anterior)
    await assert.rejects(correr(r, ['e2e/p.spec.ts'], { FAKE_E2E: '78' }), /entorno no listo/);
    assert.equal(leerEstado(r.raiz, 'X-1').e2e.ok, false);
    guardarEstado(r.raiz, 'X-1', { ...leerEstado(r.raiz, 'X-1'), e2e: undefined });
    await assert.rejects(correr(r, ['e2e/p.spec.ts'], { FAKE_E2E: '78' }), /entorno no listo/);
    assert.equal(leerEstado(r.raiz, 'X-1').e2e, undefined);
  } finally { r.limpiar(); }
});

test('con el lock tomado por un proceso vivo: "E2E en curso"', async () => {
  const r = repoConRq();
  const lock = lockE2e(ID_E2E);
  try {
    assert.equal(intentarLock(lock, 'otro'), true);
    await assert.rejects(correr(r, ['e2e/a.spec.ts']), /E2E en curso/);
    soltarLock(lock);
    await correr(r, ['e2e/a.spec.ts'], { FAKE_E2E: '0' });
    // el lock se suelta al terminar
    assert.equal(intentarLock(lock, 'otro'), true);
  } finally { soltarLock(lock); r.limpiar(); }
});

test('lockE2e y lockNoche sanean el id y viven en dev-lite-locks', () => {
  assert.match(lockE2e('a/b c'), /dev-lite-locks.e2e-a_b_c\.lock$/);
  assert.match(lockNoche('x'), /dev-lite-locks.noche-x\.lock$/);
});

test('comandoConSpecs: {specs} entre comillas o vacío', () => {
  assert.equal(comandoConSpecs('pw {specs}', ['a b.ts', 'c.ts']), 'pw "a b.ts" "c.ts"');
  assert.equal(comandoConSpecs('pw {specs}', []), 'pw');
});

test('--completa: sin DEV_LITE_NOCHE ni --a-mano, error; con --a-mano escribe ultima-completa.yml', async () => {
  const r = repoConRq({ tests: { e2e: CMD, unit_completa: `node -e "process.exit(Number(process.env.FAKE_UNIT ?? 0))"` } });
  try {
    await assert.rejects(correr(r, ['--completa']), /de noche.*--a-mano/);
    await correr(r, ['--completa', '--a-mano'], { FAKE_E2E: '0' });
    const c = leerCompleta(r.raiz);
    assert.equal(c.ok, true);
    assert.deepEqual(c.rojos, []);
    assert.equal(c.commit, git(r.raiz, 'rev-parse', 'HEAD'));
    // con la variable de la noche también
    await correr(r, ['--completa'], { DEV_LITE_NOCHE: '1', FAKE_E2E: '0' });
    // rojo de unit sin detalle y 78 del e2e
    await assert.rejects(correr(r, ['--completa'], { DEV_LITE_NOCHE: '1', FAKE_E2E: '78', FAKE_UNIT: '1' }), /rojo/);
    assert.deepEqual(leerCompleta(r.raiz).rojos, [
      { suite: 'e2e', test: '(entorno no listo)', clase: 'entorno' },
      { suite: 'unit_completa', test: '(sin detalle)', clase: 'codigo' },
    ]);
  } finally { r.limpiar(); }
});

test('clasificarRojos: 78 entorno; repetido sin tocar entorno; el resto código; sin nombres, sin detalle', () => {
  const salida = [
    '  ✘  1 [chromium] › e2e/a.spec.ts:3:5 › abre la ficha (1.2s)',
    '  ✘  2 [chromium] › e2e/b.spec.ts:9:5 › guarda (2.0s)',
    '  ✓  3 [chromium] › e2e/c.spec.ts:1:5 › ok (0.5s)',
  ].join('\n');
  const previos = [{ suite: 'e2e', test: 'e2e/a.spec.ts › abre la ficha', clase: 'codigo' }];
  const tocado = (f) => f === 'e2e/b.spec.ts';
  assert.deepEqual(clasificarRojos({ suite: 'e2e', status: 1, salida, previos, tocado }), [
    { suite: 'e2e', test: 'e2e/a.spec.ts › abre la ficha', clase: 'entorno' },
    { suite: 'e2e', test: 'e2e/b.spec.ts › guarda', clase: 'codigo' },
  ]);
  // el spec se tocó desde la corrida previa: código
  assert.equal(clasificarRojos({ suite: 'e2e', status: 1, salida, previos, tocado: () => true })[0].clase, 'codigo');
  assert.deepEqual(clasificarRojos({ suite: 'e2e', status: 1, salida: 'boom' }), [{ suite: 'e2e', test: '(sin detalle)', clase: 'codigo' }]);
  assert.equal(clasificarRojos({ suite: 'e2e', status: 78, salida })[0].clase, 'entorno');
});

// --- completaVigente ---

function repoConCompleta({ horasAtras = 1, ok = true, ancestro = true } = {}) {
  const r = repoConRq();
  const commitMain = git(r.raiz, 'rev-parse', 'main');
  // un commit propio del RQ después de la base; si "no ancestro", la corrida es de ese commit
  writeFileSync(join(r.raiz, 'n.txt'), 'n');
  git(r.raiz, 'add', '-A'); git(r.raiz, 'commit', '-m', 'rq');
  const commit = ancestro ? commitMain : git(r.raiz, 'rev-parse', 'HEAD');
  mkdirSync(join(r.raiz, 'docs', 'noche'), { recursive: true });
  const ahora = new Date('2026-11-30T12:00:00Z');
  writeFileSync(join(r.raiz, 'docs', 'noche', 'ultima-completa.yml'), yaml.dump({ fecha: new Date(ahora.getTime() - horasAtras * 3600e3).toISOString(), commit, ok, rojos: [] }));
  return { r, ahora };
}

test('completaVigente: reciente, ok y ancestro → ok; 37 h, rojo, no ancestro o ausente → no', () => {
  let { r, ahora } = repoConCompleta();
  try {
    const estado = leerEstado(r.raiz, 'X-1');
    assert.equal(completaVigente(r.raiz, estado, ahora).ok, true);
    assert.equal(completaVigente(r.raiz, estado, new Date(ahora.getTime() + 36 * 3600e3)).ok, false);
  } finally { r.limpiar(); }
  ({ r, ahora } = repoConCompleta({ horasAtras: 37 }));
  try { assert.equal(completaVigente(r.raiz, leerEstado(r.raiz, 'X-1'), ahora).ok, false); } finally { r.limpiar(); }
  ({ r, ahora } = repoConCompleta({ ok: false }));
  try { assert.equal(completaVigente(r.raiz, leerEstado(r.raiz, 'X-1'), ahora).ok, false); } finally { r.limpiar(); }
  ({ r, ahora } = repoConCompleta({ ancestro: false }));
  try {
    const res = completaVigente(r.raiz, leerEstado(r.raiz, 'X-1'), ahora);
    assert.equal(res.ok, false);
    assert.match(res.motivo, /ancestro/);
  } finally { r.limpiar(); }
  const sin = repoConRq();
  try { assert.equal(completaVigente(sin.raiz, leerEstado(sin.raiz, 'X-1')).ok, false); } finally { sin.limpiar(); }
});

test('I1: specs con caracteres de shell se rechazan y el comando no corre', async () => {
  const r = repoConRq();
  try {
    for (const malo of ['e2e/$(echo PWNED_SH).spec.ts', 'e2e/`id`.spec.ts', 'e2e/%USERNAME%.spec.ts', 'a" & echo CMD_PWNED & echo ".ts', '-x.spec.ts', "e2e/a'b.ts", 'e2e/a;b.ts', 'e2e/a\nb.ts']) {
      await assert.rejects(correr(r, [malo], { FAKE_E2E: '0' }), /Spec inválido/, malo);
    }
    assert.equal(leerEstado(r.raiz, 'X-1').e2e, undefined);
    await correr(r, ['e2e/mi pantalla@2+x.spec.ts'], { FAKE_E2E: '0' });
  } finally { r.limpiar(); }
});

test('I2: commitear docs/rq/<código>/ no vence el E2E; otro cambio sí', async () => {
  const r = repoConRq();
  try {
    await correr(r, ['e2e/a.spec.ts'], { FAKE_E2E: '0' });
    writeFileSync(join(r.raiz, 'docs', 'rq', 'X-1', 'nota.md'), 'n');
    git(r.raiz, 'add', '-A'); git(r.raiz, 'commit', '-q', '-m', 'estado');
    assert.equal(e2eVigente(r.raiz, leerEstado(r.raiz, 'X-1')).ok, true);
    writeFileSync(join(r.raiz, 'src.ts'), 'x');
    git(r.raiz, 'add', '-A'); git(r.raiz, 'commit', '-q', '-m', 'codigo');
    assert.match(e2eVigente(r.raiz, leerEstado(r.raiz, 'X-1')).motivo, /otro commit/);
  } finally { r.limpiar(); }
});

test('I3: árbol sucio al correr o después → no vigente', async () => {
  const r = repoConRq();
  try {
    await correr(r, ['e2e/a.spec.ts'], { FAKE_E2E: '0' });
    assert.equal(e2eVigente(r.raiz, leerEstado(r.raiz, 'X-1')).ok, true);
    writeFileSync(join(r.raiz, 'app.ts'), 'sucio');
    assert.match(e2eVigente(r.raiz, leerEstado(r.raiz, 'X-1')).motivo, /sin commitear/);
    // correrlo sucio registra limpio:false y no vale aunque después se limpie
    await correr(r, ['e2e/a.spec.ts'], { FAKE_E2E: '0' });
    assert.equal(leerEstado(r.raiz, 'X-1').e2e.limpio, false);
    rmSync(join(r.raiz, 'app.ts'));
    assert.match(e2eVigente(r.raiz, leerEstado(r.raiz, 'X-1')).motivo, /sin commitear/);
    // lo pendiente dentro de docs/rq/<código>/ no cuenta
    await correr(r, ['e2e/a.spec.ts'], { FAKE_E2E: '0' });
    assert.equal(leerEstado(r.raiz, 'X-1').e2e.limpio, true);
  } finally { r.limpiar(); }
});

test('I4: fecha futura no vale; M1: commit tiene que ser SHA completo', () => {
  const { r, ahora } = repoConCompleta({ horasAtras: -24 * 365 });
  try {
    const res = completaVigente(r.raiz, leerEstado(r.raiz, 'X-1'), ahora);
    assert.equal(res.ok, false);
    assert.match(res.motivo, /futura/);
  } finally { r.limpiar(); }
  const c = repoConCompleta();
  try {
    const f = join(c.r.raiz, 'docs', 'noche', 'ultima-completa.yml');
    const y = yaml.load(readFileSync(f, 'utf8'));
    writeFileSync(f, yaml.dump({ ...y, commit: y.commit.slice(0, 7) }));
    assert.equal(completaVigente(c.r.raiz, leerEstado(c.r.raiz, 'X-1'), c.ahora).ok, false);
    const estado = leerEstado(c.r.raiz, 'X-1');
    assert.equal(e2eVigente(c.r.raiz, { ...estado, e2e: { commit: 'abc1234', ok: true, limpio: true } }).ok, false);
  } finally { c.r.limpiar(); }
});

test('I5: la corrida que sólo está en main se encuentra; gana la más reciente', () => {
  const r = repoTemporal({ proyecto: { id: 'x' } });
  try {
    const base = git(r.raiz, 'rev-parse', 'HEAD');
    mkdirSync(join(r.raiz, 'docs', 'noche'), { recursive: true });
    const ahora = new Date('2026-11-30T12:00:00Z');
    const f = join(r.raiz, 'docs', 'noche', 'ultima-completa.yml');
    writeFileSync(f, yaml.dump({ fecha: new Date(ahora - 2 * 3600e3).toISOString(), commit: base, ok: true, rojos: [] }));
    git(r.raiz, 'add', '-A'); git(r.raiz, 'commit', '-q', '-m', 'noche');
    git(r.raiz, 'switch', '-q', '-c', 'rq/X-1', base);
    guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', tipo: 'rq', base, transcripts: [] });
    assert.equal(existsSync(f), false); // la rama del RQ no la tiene
    assert.equal(completaVigente(r.raiz, leerEstado(r.raiz, 'X-1'), ahora).ok, true);
    // una copia local más vieja no pisa a la de main
    mkdirSync(join(r.raiz, 'docs', 'noche'), { recursive: true });
    writeFileSync(f, yaml.dump({ fecha: new Date(ahora - 30 * 3600e3).toISOString(), commit: base, ok: false, rojos: [] }));
    assert.equal(completaVigente(r.raiz, leerEstado(r.raiz, 'X-1'), ahora).ok, true);
  } finally { r.limpiar(); }
});

test('--completa --salida: escribe ultima-completa.yml en la otra carpeta y deja limpio el árbol del RQ', async () => {
  const r = repoConRq();
  const otra = repoTemporal({ proyecto: { id: 'otra' } });
  try {
    await correr(r, ['--completa', '--salida', otra.raiz], { DEV_LITE_NOCHE: '1', FAKE_E2E: '0' });
    assert.equal(existsSync(join(r.raiz, 'docs', 'noche', 'ultima-completa.yml')), false);
    assert.equal(leerCompleta(otra.raiz).commit, git(r.raiz, 'rev-parse', 'HEAD'));
  } finally { otra.limpiar(); r.limpiar(); }
});

test('docs/noche/** sin commitear no ensucia el árbol para e2eVigente', async () => {
  const r = repoConRq();
  try {
    await correr(r, ['e2e/a.spec.ts'], { FAKE_E2E: '0' });
    mkdirSync(join(r.raiz, 'docs', 'noche'), { recursive: true });
    writeFileSync(join(r.raiz, 'docs', 'noche', 'x.md'), 'informe');
    writeFileSync(join(r.raiz, 'docs', 'noche', 'ultima-completa.yml'), 'ok: true\n');
    assert.equal(e2eVigente(r.raiz, leerEstado(r.raiz, 'X-1')).ok, true);
  } finally { r.limpiar(); }
});

test('--completa --salida a una carpeta que no es del proyecto → error en español con la carpeta', async () => {
  const r = repoConRq();
  const vacia = mkdtempSync(join(tmpdir(), 'dev-lite-vacia-'));
  try {
    await assert.rejects(correr(r, ['--completa', '--salida', vacia], { DEV_LITE_NOCHE: '1', FAKE_E2E: '0' }), (e) => e.message.includes(vacia) && /proyecto\.yml/.test(e.message));
    await assert.rejects(correr(r, ['--completa', '--salida'], { DEV_LITE_NOCHE: '1', FAKE_E2E: '0' }), /--salida necesita/);
  } finally { rmSync(vacia, { recursive: true, force: true }); r.limpiar(); }
});

test('I5: cada E2E rojo del RQ suma a e2e_rojos; el verde y el 78 no', async () => {
  const r = repoConRq();
  try {
    await assert.rejects(correr(r, ['e2e/p.spec.ts'], { FAKE_E2E: '1' }), /E2E en rojo/);
    assert.equal(leerEstado(r.raiz, 'X-1').e2e_rojos, 1);
    await assert.rejects(correr(r, ['e2e/p.spec.ts'], { FAKE_E2E: '78' }), /entorno no listo/);
    assert.equal(leerEstado(r.raiz, 'X-1').e2e_rojos, 1);
    await assert.rejects(correr(r, ['e2e/p.spec.ts'], { FAKE_E2E: '1' }), /E2E en rojo/);
    assert.equal(leerEstado(r.raiz, 'X-1').e2e_rojos, 2);
    await correr(r, ['e2e/p.spec.ts'], { FAKE_E2E: '0' });
    assert.equal(leerEstado(r.raiz, 'X-1').e2e_rojos, 2);
  } finally { r.limpiar(); }
});

test('L1: el commit y el árbol limpio del E2E se capturan antes de correr', async () => {
  // El comando del E2E commitea un archivo mientras corre: el registro tiene que quedar con el HEAD de antes y con limpio = true.
  const script = join(mkdtempSync(join(tmpdir(), 'dl-e2e-')), 'toca.mjs').replaceAll('\\', '/');
  writeFileSync(script, "import { writeFileSync } from 'node:fs'; import { spawnSync } from 'node:child_process'; writeFileSync('durante.txt', 'x'); spawnSync('git', ['add', '-A']); spawnSync('git', ['commit', '-q', '-m', 'durante']);");
  const r = repoConRq({ tests: { e2e: `node "${script}" {specs}` } });
  try {
    const antes = git(r.raiz, 'rev-parse', 'HEAD');
    await correr(r, ['e2e/a.spec.ts']);
    assert.notEqual(git(r.raiz, 'rev-parse', 'HEAD'), antes);
    const e = leerEstado(r.raiz, 'X-1').e2e;
    assert.equal(e.commit, antes);
    assert.equal(e.limpio, true);
  } finally { r.limpiar(); }
});
