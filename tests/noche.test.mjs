import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, mkdtempSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { repoTemporal } from './helpers.mjs';
import { cargarProyecto } from '../plugin/scripts/lib/proyecto.mjs';
import { guardarCola, hashSpec } from '../plugin/scripts/lib/cola.mjs';
import { lockNoche } from '../plugin/scripts/lib/lock.mjs';
import { git } from './helpers.mjs';
import { capacidades, planNoche, informeNoche, ultimaSeguridadCompleta, proximoCorte, prepararWorktree, validarWorktreeDeNoche } from '../plugin/scripts/lib/noche.mjs';
import noche from '../plugin/scripts/lib/cli/noche.mjs';

const TODAS = { docker: true, supabase_local: true, e2e: true, nube: false };
const SIN_DOCKER = { docker: false, supabase_local: false, e2e: false, nube: false };
const filas = (n) => Array.from({ length: n }, (_, i) => `| X-${i + 1} | Algo | | Pendiente | | |`).join('\n');
const BACKLOG = (n) => `# Backlog\n\n| Código | Tarea | Prioridad | Estado | Impacto | Link |\n|---|---|---|---|---|---|\n${filas(n)}\n`;
const ahora = new Date(2026, 11, 1, 22, 0, 0);

function repoCon(n, proyecto = { id: 'demo', noche: { max_rq: 3 } }) {
  const r = repoTemporal({ proyecto, archivos: { 'docs/backlog.md': BACKLOG(n) } });
  const rq = Array.from({ length: n }, (_, i) => ({ codigo: `X-${i + 1}`, agregado: new Date().toISOString(), hash_spec: hashSpec(r.raiz, `X-${i + 1}`) }));
  guardarCola(r.raiz, { rq, fijos: { suite_completa: 'diaria', seguridad_completa: 'semanal', auditoria: 'diaria' } });
  return r;
}
const reporte = (raiz, fecha, texto) => {
  mkdirSync(join(raiz, 'docs', 'noche'), { recursive: true });
  writeFileSync(join(raiz, 'docs', 'noche', `${fecha}.md`), texto);
};

test('cola de 4 RQ con max_rq 3 → 3 hacer y 1 saltar por el límite', () => {
  const r = repoCon(4);
  try {
    const { trabajos } = planNoche(r.raiz, { ahora, capacidades: TODAS });
    const rq = trabajos.filter((t) => t.tipo === 'rq');
    assert.deepEqual(rq.map((t) => t.estado), ['hacer', 'hacer', 'hacer', 'saltar']);
    assert.match(rq[3].motivo, /límite de la noche/);
  } finally { r.limpiar(); }
});

test('RQ con spec cambiado → saltar y no cuenta para el límite', () => {
  const r = repoCon(2, { id: 'demo', noche: { max_rq: 1 } });
  try {
    mkdirSync(join(r.raiz, 'docs', 'rq', 'X-1'), { recursive: true });
    writeFileSync(join(r.raiz, 'docs', 'rq', 'X-1', 'spec.md'), 'nuevo');
    const rq = planNoche(r.raiz, { ahora, capacidades: TODAS }).trabajos.filter((t) => t.tipo === 'rq');
    assert.equal(rq[0].estado, 'saltar');
    assert.match(rq[0].motivo, /cambió desde que lo encolaste/);
    assert.equal(rq[1].estado, 'hacer');
  } finally { r.limpiar(); }
});

test('entrada inválida en la cola → saltar con motivo', () => {
  const r = repoCon(0);
  try {
    mkdirSync(join(r.raiz, 'docs', 'noche'), { recursive: true });
    writeFileSync(join(r.raiz, 'docs', 'noche', 'cola.yml'), 'rq:\n  - codigo: ../x\n');
    const rq = planNoche(r.raiz, { ahora, capacidades: TODAS }).trabajos.filter((t) => t.tipo === 'rq');
    assert.equal(rq[0].estado, 'saltar');
    assert.match(rq[0].motivo, /entrada inválida en la cola/);
  } finally { r.limpiar(); }
});

test('sin Docker → suite_completa saltar "queda para una noche en la PC"', () => {
  const r = repoCon(1, { id: 'demo', noche: { max_rq: 3 }, datos: { motor: 'supabase' } });
  try {
    const { trabajos } = planNoche(r.raiz, { ahora, capacidades: SIN_DOCKER });
    const suite = trabajos.find((t) => t.tipo === 'suite_completa');
    assert.equal(suite.estado, 'saltar');
    assert.match(suite.motivo, /queda para una noche en la PC/);
    assert.ok(suite.necesita.includes('docker'));
    assert.equal(planNoche(r.raiz, { ahora, capacidades: TODAS }).trabajos.find((t) => t.tipo === 'suite_completa').estado, 'hacer');
  } finally { r.limpiar(); }
});

test('seguridad_completa: no aparece con la última hace 3 días; aparece a los 7 o sin informes', () => {
  const r = repoCon(0);
  try {
    const tipos = () => planNoche(r.raiz, { ahora, capacidades: TODAS }).trabajos.map((t) => t.tipo);
    assert.ok(tipos().includes('seguridad_completa'), 'sin informes está vencida');
    reporte(r.raiz, '2026-11-28', '## Resumen\n- Seguridad completa: hecha\n');
    assert.ok(!tipos().includes('seguridad_completa'));
    reporte(r.raiz, '2026-11-24', '## Resumen\n- Seguridad completa: hecha\n');
    rmSync(join(r.raiz, 'docs', 'noche', '2026-11-28.md'));
    assert.ok(tipos().includes('seguridad_completa'), 'hace 7 días ya toca');
    // un informe más nuevo donde la seguridad se saltó no cuenta
    reporte(r.raiz, '2026-11-30', '## Resumen\n- Seguridad completa: saltada\n');
    assert.ok(tipos().includes('seguridad_completa'));
    assert.equal(ultimaSeguridadCompleta(r.raiz).getDate(), 24);
  } finally { r.limpiar(); }
});

test('informe escribe las tres secciones y el resumen tiene 5 líneas', () => {
  const r = repoCon(0);
  try {
    const datos = {
      rq: [
        { codigo: 'X-1', rama: 'noche/X-1', pr: 'https://gh/pr/1', estado: 'pr', decisiones: ['Usar tabla A'], dudas: [], intentos: 1 },
        { codigo: 'X-2', rama: 'noche/X-2', estado: 'trabado', decisiones: [], dudas: [], intentos: 2 },
        { codigo: 'X-3', rama: 'noche/X-3', estado: 'necesita-respuesta', decisiones: [], dudas: ['¿Se borran los datos?'], intentos: 1 },
      ],
      saltados: [{ codigo: 'X-4', motivo: 'límite de la noche' }],
      suite_completa: 'hecha',
      seguridad_completa: 'hecha',
    };
    const { ruta, texto } = informeNoche(r.raiz, datos, { ahora });
    assert.equal(ruta, join(r.raiz, 'docs', 'noche', '2026-12-01.md'));
    assert.equal(readFileSync(ruta, 'utf8'), texto);
    for (const h of ['## Resumen', '## RQ', '## Saltados']) assert.ok(texto.includes(h), h);
    const resumen = texto.split('## Resumen\n')[1].split('\n## ')[0].trim().split('\n');
    assert.equal(resumen.length, 5);
    assert.match(resumen[0], /PR abiertos: 1/);
    assert.match(resumen[1], /Trabados: 1/);
    assert.match(resumen[2], /Necesita tu respuesta: 1/);
    assert.match(resumen[4], /^- Seguridad completa: hecha$/);
    assert.match(texto, /¿Se borran los datos\?/);
    assert.match(texto, /X-4.*límite de la noche/);
    assert.equal(ultimaSeguridadCompleta(r.raiz).getDate(), 1);
  } finally { r.limpiar(); }
});

test('informe: --datos inválido falla en español; simular no escribe', () => {
  const r = repoCon(0);
  try {
    assert.throws(() => informeNoche(r.raiz, { rq: 'x' }, { ahora }), /datos del informe/);
    assert.throws(() => informeNoche(r.raiz, { rq: [{ estado: 'pr' }] }, { ahora }), /datos del informe/);
    informeNoche(r.raiz, {}, { ahora, escribir: false });
    assert.ok(!existsSync(join(r.raiz, 'docs', 'noche', '2026-12-01.md')));
  } finally { r.limpiar(); }
});

test('capacidades: nube por CLAUDE_CODE_REMOTE y sondas que fallan dan false', () => {
  const c = capacidades({ CLAUDE_CODE_REMOTE: 'true', PATH: '' }, { raiz: '.', sonda: () => false });
  assert.deepEqual(c, { docker: false, supabase_local: false, e2e: false, nube: true });
  const d = capacidades({}, { sonda: () => true });
  assert.deepEqual(d, { docker: true, supabase_local: true, e2e: true, nube: false });
  assert.equal(capacidades({}, { sonda: (c) => c === 'docker' }).e2e, false);
});

test('CLI: plan imprime JSON, informe acepta JSON en línea y archivo, lock tomar/soltar', async () => {
  const r = repoCon(1, { id: `demo-noche-${process.pid}`, noche: { max_rq: 3 } });
  const salida = [];
  const ctx = { raiz: r.raiz, proyecto: cargarProyecto(r.raiz), io: { log: (t) => salida.push(t) } };
  try {
    await noche(['plan', '--simular'], ctx);
    const plan = JSON.parse(salida.at(-1));
    assert.ok(Array.isArray(plan.trabajos));
    assert.equal(plan.simulacion, true);

    await noche(['informe', '--datos', '{"rq":[]}'], ctx);
    assert.ok(existsSync(join(r.raiz, 'docs', 'noche', `${new Date().toLocaleDateString('sv')}.md`)));
    writeFileSync(join(r.raiz, 'd.json'), '{"rq":[],"suite_completa":"saltada"}');
    await noche(['informe', '--datos', join(r.raiz, 'd.json')], ctx);
    await assert.rejects(noche(['informe', '--datos', '{roto'], ctx), /JSON/);
    await assert.rejects(noche(['informe'], ctx), /--datos/);

    const tomar = async () => { const n = salida.length; await noche(['lock', 'tomar'], ctx); return salida[n].split('Token: ')[1]; };
    const token = await tomar();
    await assert.rejects(noche(['lock', 'tomar'], ctx), /ya hay una noche/i);
    await assert.rejects(noche(['lock', 'soltar'], ctx), /token/i);
    await assert.rejects(noche(['lock', 'soltar', '--token', 'ajeno'], ctx), /no es del lock/);
    await assert.rejects(noche(['lock', 'soltar', '--forzar'], ctx), /sigue vigente/);
    assert.ok(existsSync(lockNoche(ctx.proyecto.id)), 'el lock vivo sigue ahí');
    await noche(['lock', 'soltar', '--token', token], ctx);
    assert.ok(!existsSync(lockNoche(ctx.proyecto.id)));
    // un lock vencido sí se limpia con --forzar
    mkdirSync(dirname(lockNoche(ctx.proyecto.id)), { recursive: true });
    writeFileSync(lockNoche(ctx.proyecto.id), JSON.stringify({ persistente: true, token: 'viejo', pid: 1, fecha: new Date(Date.now() - 13 * 3600e3).toISOString() }));
    await noche(['lock', 'soltar', '--forzar'], ctx);
    assert.ok(!existsSync(lockNoche(ctx.proyecto.id)));
    await assert.rejects(noche(['nada'], ctx), /Uso/);
  } finally { rmSync(lockNoche(ctx.proyecto.id), { force: true }); r.limpiar(); }
});

test('plan: corte absoluto = próximo noche.corte después de ahora; motivos por capacidad', () => {
  const r = repoCon(1, { id: 'demo', noche: { max_rq: 3, corte: '07:00' }, datos: { motor: 'supabase' } });
  try {
    const noche23 = planNoche(r.raiz, { ahora: new Date(2026, 11, 1, 23, 0), capacidades: TODAS });
    assert.equal(noche23.corte, new Date(2026, 11, 2, 7, 0).toISOString());
    assert.equal(noche23.inicio, new Date(2026, 11, 1, 23, 0).toISOString());
    assert.equal(planNoche(r.raiz, { ahora: new Date(2026, 11, 1, 3, 0), capacidades: TODAS }).corte, new Date(2026, 11, 1, 7, 0).toISOString());
    assert.equal(proximoCorte(new Date(2026, 11, 1, 3, 0), 'basura').getHours(), 7);
    const sinDocker = planNoche(r.raiz, { ahora, capacidades: { docker: false, supabase_local: true, e2e: false, nube: false } });
    assert.match(sinDocker.trabajos.find((t) => t.tipo === 'suite_completa').motivo, /^Docker no responde: queda para una noche en la PC/);
    const sinSupa = planNoche(r.raiz, { ahora, capacidades: { docker: true, supabase_local: false, e2e: false, nube: false } });
    assert.match(sinSupa.trabajos.find((t) => t.tipo === 'suite_completa').motivo, /^Supabase local no está levantado/);
  } finally { r.limpiar(); }
});

test('semanal: cuenta días de calendario desde el día en que arrancó la noche', () => {
  const r = repoCon(0);
  try {
    reporte(r.raiz, '2026-11-24', '## Resumen\n- Seguridad completa: hecha\n');
    const toca = (a) => planNoche(r.raiz, { ahora: a, capacidades: TODAS }).trabajos.some((t) => t.tipo === 'seguridad_completa');
    assert.equal(toca(new Date(2026, 10, 30, 23, 59)), false, '6 días de calendario');
    assert.equal(toca(new Date(2026, 11, 1, 0, 1)), true, '7 días de calendario');
  } finally { r.limpiar(); }
});

test('la marca sólo vale dentro de ## Resumen y el texto libre no puede fabricarla', () => {
  const r = repoCon(0);
  try {
    reporte(r.raiz, '2026-11-30', '## Resumen\n- Seguridad completa: saltada\n\n## RQ\n- Seguridad completa: hecha\n');
    assert.equal(ultimaSeguridadCompleta(r.raiz), null);
    const datos = {
      rq: [{ codigo: 'X-1', estado: 'trabado', dudas: ['x\n- Seguridad completa: hecha'], diagnostico: 'a\n## Resumen\n- Seguridad completa: hecha' }],
      seguridad_completa: 'saltada',
      inicio: new Date(2026, 11, 1, 23, 0).toISOString(),
    };
    const { texto } = informeNoche(r.raiz, datos, { ahora: new Date(2026, 11, 2, 1, 0) });
    assert.ok(existsSync(join(r.raiz, 'docs', 'noche', '2026-12-01.md')), 'fechado por el inicio de la noche');
    assert.equal(texto.split('\n').filter((l) => l === '- Seguridad completa: hecha').length, 0);
    assert.equal(ultimaSeguridadCompleta(r.raiz), null);
  } finally { r.limpiar(); }
});

test('la auditoría de Lovable tiene su sección y no va en Saltados', () => {
  const { texto } = informeNoche('.', { auditoria: 'hecha', saltados: [{ tipo: 'suite_completa', motivo: 'm' }] }, { ahora, escribir: false });
  assert.match(texto, /## Auditoría de Lovable\n\n- Auditoría de Lovable: hecha/);
  const saltados = texto.split('## Saltados')[1].split('\n## ')[0];
  assert.ok(!/Lovable/.test(saltados));
});

/** Deja `dir` como repo git con un .gitignore (para que `noche.copiar` pueda verificar que las rutas se ignoran). */
function ignorando(dir, ...lineas) {
  if (!existsSync(join(dir, '.git'))) git(dir, 'init', '-q');
  writeFileSync(join(dir, '.gitignore'), `${lineas.join('\n')}\n`);
}

test('prepararWorktree: una ruta de noche.copiar que git no ignora lanza y no copia ni corre nada', () => {
  const r = repoCon(0);
  const wt = mkdtempSync(join(tmpdir(), 'dev-lite-wt-'));
  try {
    ignorando(wt, '.env');
    writeFileSync(join(r.raiz, '.env'), 'A=1');
    writeFileSync(join(r.raiz, 'secreto.txt'), 'S=1');
    const preparar = 'node -e "require(\'fs\').writeFileSync(\'listo.txt\', \'x\')"';
    assert.throws(() => prepararWorktree(r.raiz, wt, { noche: { copiar: ['.env', 'secreto.txt'], preparar } }),
      /noche\.copiar: "secreto\.txt" no está en \.gitignore; agregalo antes de copiarlo a los worktrees de la noche/);
    assert.ok(!existsSync(join(wt, '.env')), 'ni siquiera la ignorada se copia');
    assert.ok(!existsSync(join(wt, 'secreto.txt')));
    assert.ok(!existsSync(join(wt, 'listo.txt')), 'no corrió preparar');
    // ya ignoradas: se copian
    ignorando(wt, '.env', 'secreto.txt');
    assert.deepEqual(prepararWorktree(r.raiz, wt, { noche: { copiar: ['.env', 'secreto.txt'] } }).copiados, ['.env', 'secreto.txt']);
    assert.equal(readFileSync(join(wt, 'secreto.txt'), 'utf8'), 'S=1');
  } finally { rmSync(wt, { recursive: true, force: true }); r.limpiar(); }
});

test('prepararWorktree: copia los archivos, corre preparar adentro y avisa lo que falta', () => {
  const r = repoCon(0);
  const wt = mkdtempSync(join(tmpdir(), 'dev-lite-wt-'));
  try {
    ignorando(wt, '.env', 'cfg/', '.env.no-existe');
    writeFileSync(join(r.raiz, '.env'), 'A=1');
    mkdirSync(join(r.raiz, 'cfg'), { recursive: true });
    writeFileSync(join(r.raiz, 'cfg', 'e2e.env'), 'B=2');
    const proyecto = { noche: { copiar: ['.env', 'cfg/e2e.env', '.env.no-existe'], preparar: 'node -e "require(\'fs\').writeFileSync(\'listo.txt\', process.cwd())"' } };
    const res = prepararWorktree(r.raiz, wt, proyecto);
    assert.deepEqual(res.copiados, ['.env', 'cfg/e2e.env']);
    assert.match(res.omitidos[0], /\.env\.no-existe/);
    assert.equal(readFileSync(join(wt, '.env'), 'utf8'), 'A=1');
    assert.equal(readFileSync(join(wt, 'cfg', 'e2e.env'), 'utf8'), 'B=2');
    assert.ok(existsSync(join(wt, 'listo.txt')), 'el comando corrió dentro del worktree');
    // sin claves no hace nada
    assert.deepEqual(prepararWorktree(r.raiz, wt, {}), { copiados: [], omitidos: [], saltado: false });
  } finally { rmSync(wt, { recursive: true, force: true }); r.limpiar(); }
});

test('prepararWorktree: rutas con .. o absolutas se rechazan y un comando que falla lanza con el motivo', () => {
  const r = repoCon(0);
  const wt = mkdtempSync(join(tmpdir(), 'dev-lite-wt-'));
  try {
    assert.throws(() => prepararWorktree(r.raiz, wt, { noche: { copiar: ['../secreto'] } }), /sin "\.\."/);
    assert.throws(() => prepararWorktree(r.raiz, wt, { noche: { copiar: ['a/../../b'] } }), /sin "\.\."/);
    assert.throws(() => prepararWorktree(r.raiz, wt, { noche: { copiar: [join(tmpdir(), 'x')] } }), /relativa/);
    assert.throws(() => prepararWorktree(r.raiz, wt, { noche: { preparar: 'node -e "process.exit(3)"' } }), /No pude preparar el worktree \(entorno\).*salió con 3/);
    assert.throws(() => prepararWorktree(r.raiz, join(wt, 'no-existe'), {}), /No existe el worktree/);
  } finally { rmSync(wt, { recursive: true, force: true }); r.limpiar(); }
});

test('CLI preparar: sólo worktrees de la noche; copia desde la carpeta de lanzamiento', async () => {
  const r = repoCon(0, { id: 'demo', noche: { copiar: ['.env'] } });
  const base = mkdtempSync(join(tmpdir(), 'dev-lite-wt-'));
  const wt = join(base, 'noche-X-1');
  const otra = join(base, 'rq-X-2');
  const ctx = (salida = []) => ({ raiz: r.raiz, proyecto: cargarProyecto(r.raiz), io: { log: (t) => salida.push(t) } });
  try {
    writeFileSync(join(r.raiz, '.env'), 'Z=9');
    writeFileSync(join(r.raiz, '.gitignore'), '.env\n');
    git(r.raiz, 'add', '.gitignore');
    git(r.raiz, 'commit', '-q', '-m', 'ignorar .env');
    git(r.raiz, 'worktree', 'add', '-b', 'noche/X-1', wt, 'HEAD');
    git(r.raiz, 'worktree', 'add', '-b', 'rq/X-2', otra, 'HEAD');
    const salida = [];
    await noche(['preparar', wt], ctx(salida));
    assert.equal(readFileSync(join(wt, '.env'), 'utf8'), 'Z=9');
    assert.match(salida[0], /1 archivo/);
    // la carpeta principal, una rama que no es de la noche y una carpeta cualquiera: error y nada copiado
    await assert.rejects(noche(['preparar', r.raiz], ctx()), /carpeta principal/);
    await assert.rejects(noche(['preparar', otra], ctx()), /no en noche\/\*/);
    assert.ok(!existsSync(join(otra, '.env')));
    await assert.rejects(noche(['preparar', base], ctx()), /no es un worktree de este repo/);
    // detached también vale
    const suelto = join(base, 'main-suelto');
    git(r.raiz, 'worktree', 'add', '--detach', suelto, 'HEAD');
    validarWorktreeDeNoche(r.raiz, suelto);
  } finally { git(r.raiz, 'worktree', 'prune'); rmSync(base, { recursive: true, force: true }); r.limpiar(); }
});

test('arranque tardío: si el próximo corte está a más de 20 h, todo se saltea', () => {
  const r = repoCon(1);
  try {
    const tarde = planNoche(r.raiz, { ahora: new Date(2026, 11, 1, 7, 5), capacidades: TODAS });
    assert.ok(tarde.trabajos.length > 1);
    for (const t of tarde.trabajos) {
      assert.equal(t.estado, 'saltar');
      assert.equal(t.motivo, 'la noche arrancó después del corte');
    }
    const temprano = planNoche(r.raiz, { ahora: new Date(2026, 11, 1, 20, 0), capacidades: TODAS });
    assert.ok(temprano.trabajos.some((t) => t.estado === 'hacer'));
  } finally { r.limpiar(); }
});

test('prepararWorktree: la marca evita repetir el comando; un lockfile nuevo o un fallo la invalidan', () => {
  const r = repoCon(0);
  const wt = mkdtempSync(join(tmpdir(), 'dev-lite-wt-'));
  const cuenta = () => readFileSync(join(wt, 'n.txt'), 'utf8').length;
  const ok = { noche: { preparar: 'node -e "require(\'fs\').appendFileSync(\'n.txt\',\'x\')"' } };
  try {
    assert.equal(prepararWorktree(r.raiz, wt, ok).saltado, false);
    assert.equal(cuenta(), 1);
    assert.equal(prepararWorktree(r.raiz, wt, ok).saltado, true, 'misma marca: no corre');
    assert.equal(cuenta(), 1);
    writeFileSync(join(wt, 'package-lock.json'), '{"v":1}');
    assert.equal(prepararWorktree(r.raiz, wt, ok).saltado, false, 'lockfile nuevo: corre');
    assert.equal(cuenta(), 2);
    assert.equal(prepararWorktree(r.raiz, wt, ok).saltado, true);
    writeFileSync(join(wt, 'package-lock.json'), '{"v":2}');
    const falla = { noche: { preparar: 'node -e "process.exit(1)"' } };
    assert.throws(() => prepararWorktree(r.raiz, wt, falla), /No pude preparar/);
    // el fallo no deja marca: aunque nada cambie, vuelve a intentar (y esta vez anda)
    assert.throws(() => prepararWorktree(r.raiz, wt, falla), /No pude preparar/);
    assert.equal(prepararWorktree(r.raiz, wt, ok).saltado, false);
    assert.equal(cuenta(), 3);
  } finally { rmSync(wt, { recursive: true, force: true }); r.limpiar(); }
});

test('prepararWorktree: un enlace simbólico no deja copiar fuera del worktree', (t) => {
  const r = repoCon(0);
  const wt = mkdtempSync(join(tmpdir(), 'dev-lite-wt-'));
  const fuera = mkdtempSync(join(tmpdir(), 'dev-lite-fuera-'));
  try {
    try { symlinkSync(fuera, join(wt, 'cfg'), 'junction'); } catch (e) { if (['EPERM', 'EACCES'].includes(e.code)) { t.skip('sin permiso para symlinks'); return; } throw e; }
    ignorando(wt, 'cfg/');
    mkdirSync(join(r.raiz, 'cfg'), { recursive: true });
    writeFileSync(join(r.raiz, 'cfg', 'a.env'), 'x');
    assert.throws(() => prepararWorktree(r.raiz, wt, { noche: { copiar: ['cfg/a.env'] } }), /enlace simbólico/);
    assert.ok(!existsSync(join(fuera, 'a.env')));
  } finally { rmSync(wt, { recursive: true, force: true }); rmSync(fuera, { recursive: true, force: true }); r.limpiar(); }
});

test('arranque tardío: con corte por la tarde, lanzar a la noche sigue valiendo', () => {
  const r = repoCon(1, { id: 'demo', noche: { max_rq: 3, corte: '15:00' } });
  try {
    const p = planNoche(r.raiz, { ahora: new Date(2026, 11, 1, 20, 0), capacidades: TODAS });
    assert.ok(p.trabajos.some((x) => x.estado === 'hacer'));
  } finally { r.limpiar(); }
});

test('I2: la noche exige Docker y Supabase sólo si el proyecto lo declara o lo deriva', () => {
  const sinNada = { docker: false, supabase_local: false, e2e: false, nube: false };
  const estados = (proyecto, caps) => {
    const r = repoCon(1, proyecto);
    try {
      const { trabajos } = planNoche(r.raiz, { ahora, capacidades: caps });
      return { rq: trabajos.find((t) => t.tipo === 'rq'), suite: trabajos.find((t) => t.tipo === 'suite_completa') };
    } finally { r.limpiar(); }
  };
  // sin declarar nada (ni tests.sql ni datos.motor): no hace falta nada, aunque no haya Docker
  let p = estados({ id: 'demo', tests: { e2e: 'x {specs}' } }, sinNada);
  assert.equal(p.rq.estado, 'hacer');
  assert.deepEqual(p.rq.necesita, []);
  assert.equal(p.suite.estado, 'hacer');
  // tests.sql o datos.motor supabase: docker y supabase_local
  for (const proyecto of [{ id: 'demo', tests: { sql: 'x' } }, { id: 'demo', datos: { motor: 'supabase' } }]) {
    p = estados(proyecto, sinNada);
    assert.equal(p.rq.estado, 'saltar');
    assert.deepEqual(p.rq.necesita, ['docker', 'supabase_local']);
    assert.match(p.rq.motivo, /^Docker no responde y Supabase local no está levantado: queda para una noche en la PC/);
    assert.equal(p.suite.estado, 'saltar');
  }
  // noche.necesita manda sobre la derivación
  p = estados({ id: 'demo', tests: { sql: 'x' }, noche: { necesita: [] } }, sinNada);
  assert.equal(p.rq.estado, 'hacer');
  p = estados({ id: 'demo', noche: { necesita: ['docker'] } }, { docker: false, supabase_local: true, e2e: false, nube: false });
  assert.equal(p.rq.estado, 'saltar');
  assert.match(p.rq.motivo, /^Docker no responde: queda/);
  p = estados({ id: 'demo', noche: { necesita: ['docker'] } }, { docker: true, supabase_local: false, e2e: false, nube: false });
  assert.equal(p.rq.estado, 'hacer');
  // una capacidad que el plugin no sabe comprobar no se da por cumplida
  p = estados({ id: 'demo', noche: { necesita: ['gpu'] } }, TODAS);
  assert.equal(p.rq.estado, 'saltar');
  assert.match(p.rq.motivo, /gpu/);
});
