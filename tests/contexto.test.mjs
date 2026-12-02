import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { repoTemporal, git } from './helpers.mjs';
import { cargarProyecto } from '../plugin/scripts/lib/proyecto.mjs';
import { guardarEstado, fijarActivo } from '../plugin/scripts/lib/rq.mjs';
import { guardarCola, hashSpec } from '../plugin/scripts/lib/cola.mjs';
import { avisoAuditoria, commitsAuditables } from '../plugin/scripts/lib/auditoria.mjs';
import { textoArranque, modeloDeEntrada, recortar } from '../plugin/scripts/lib/contexto.mjs';
import { lockNoche, intentarLock, soltarLock } from '../plugin/scripts/lib/lock.mjs';
import auditar from '../plugin/scripts/lib/cli/auditar.mjs';

const ID = `demo-${process.pid}`; // con el pid, para que dos `npm test` en paralelo no compartan lock

const aqui = dirname(fileURLToPath(import.meta.url));
const HOOK = join(aqui, '..', 'plugin', 'scripts', 'hooks', 'session-start.mjs');
const BACKLOG = '# Backlog\n\n| Código | Tarea | Prioridad | Estado | Impacto | Link |\n|---|---|---|---|---|---|\n| X-1 | Algo | | En curso | | |\n| X-2 | Otro | | Pendiente | | |\n| X-3 | Más | | Pendiente | | |\n';
const escribir = (raiz, rel, txt) => {
  mkdirSync(dirname(join(raiz, rel)), { recursive: true });
  writeFileSync(join(raiz, rel), txt);
};
const commitLovable = (raiz, n, archivos) => {
  for (const [rel, txt] of Object.entries(archivos)) escribir(raiz, rel, txt);
  git(raiz, 'add', '-A');
  git(raiz, '-c', 'user.name=Lovable', '-c', 'user.email=l@l.l', 'commit', '-m', `lovable ${n}`);
};

function repoCompleto() {
  const r = repoTemporal({
    proyecto: { id: ID, agentes_externos: { autores: ['Lovable'] } },
    archivos: { 'docs/backlog.md': BACKLOG, 'docs/rq/X-1/spec.md': '# X-1\n', 'docs/rq/X-2/spec.md': '# X-2\n', 'docs/rq/X-3/spec.md': '# X-3\n' },
  });
  guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', tipo: 'rq', titulo: 'Algo', abierto: new Date().toISOString(), base: git(r.raiz, 'rev-parse', 'HEAD'), transcripts: [] });
  fijarActivo(r.raiz, 'X-1');
  const item = (codigo) => ({ codigo, hash_spec: hashSpec(r.raiz, codigo), agregado: new Date().toISOString() });
  guardarCola(r.raiz, { rq: [item('X-2'), item('X-3')], fijos: {} });
  escribir(r.raiz, 'docs/noche/2026-11-30.md', '# Noche\n\n## Resumen\nX-2 listo\nX-3 listo\n\n## Detalle\nlargo\n');
  escribir(r.raiz, 'docs/noche/2026-11-29.md', '# Noche\n\n## Resumen\nvieja\n');
  commitLovable(r.raiz, 1, { 'src/a.ts': 'a' });
  commitLovable(r.raiz, 2, { 'src/b.ts': 'b' });
  commitLovable(r.raiz, 3, { 'supabase/migrations/1_x.sql': 'select 1;' });
  return r;
}

test('texto de arranque: ≤ 1500, cola, Lovable, RQ, última noche', () => {
  const r = repoCompleto();
  try {
    const t = textoArranque(r.raiz, {});
    assert.ok(t.length <= 1500);
    assert.match(t, /^dev-lite · demo/);
    assert.match(t, /2 en cola/);
    assert.match(t, /Lovable/);
    assert.match(t, /3 commit/);
    assert.match(t, /RQ X-1: falta OK de PROD/);
    assert.match(t, /X-2 listo X-3 listo/);
    assert.doesNotMatch(t, /vieja|largo/);
    assert.doesNotMatch(t, /usá Opus/);
  } finally { r.limpiar(); }
});

test('modelo de la sesión: sonnet avisa, opus y desconocido no', () => {
  const r = repoTemporal();
  try {
    assert.match(textoArranque(r.raiz, { modeloSesion: 'claude-sonnet-5-5' }), /usá Opus/);
    assert.doesNotMatch(textoArranque(r.raiz, { modeloSesion: 'Claude-OPUS-4' }), /usá Opus/);
    assert.doesNotMatch(textoArranque(r.raiz, {}), /usá Opus/);
    assert.equal(modeloDeEntrada({ model: { id: 'x-opus' } }, {}), 'x-opus');
    assert.equal(modeloDeEntrada({ model: 'a' }, { ANTHROPIC_MODEL: 'b' }), 'a');
    assert.equal(modeloDeEntrada({}, { ANTHROPIC_MODEL: 'b' }), 'b');
    assert.equal(modeloDeEntrada({}, {}), null);
  } finally { r.limpiar(); }
});

test('estado ilegible del RQ activo: "estado no disponible", sin romper', () => {
  const r = repoTemporal({ archivos: { 'docs/rq/ACTIVO': 'Z-9\n' } });
  try {
    assert.match(textoArranque(r.raiz, {}), /RQ Z-9: estado no disponible/);
  } finally { r.limpiar(); }
});

test('noche en curso si el lock lo tiene un proceso vivo', () => {
  const r = repoTemporal({ proyecto: { id: ID } });
  const lock = lockNoche(ID);
  try {
    assert.doesNotMatch(textoArranque(r.raiz, {}), /Noche en curso/);
    assert.ok(intentarLock(lock, 'noche'));
    assert.match(textoArranque(r.raiz, {}), /Noche en curso: no corras E2E ni cambies de rama/);
  } finally { soltarLock(lock); r.limpiar(); }
});

test('el hook: fuera de un proyecto no escribe; dentro inyecta contexto', () => {
  const r = repoCompleto();
  try {
    const dentro = spawnSync('node', [HOOK], { input: JSON.stringify({ cwd: r.raiz, model: 'claude-sonnet-5-5' }), encoding: 'utf8' });
    assert.equal(dentro.status, 0);
    const o = JSON.parse(dentro.stdout);
    assert.equal(o.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.match(o.hookSpecificOutput.additionalContext, /2 en cola/);
    assert.match(o.hookSpecificOutput.additionalContext, /usá Opus/);
    const fuera = spawnSync('node', [HOOK], { input: JSON.stringify({ cwd: process.env.TEMP ?? '/' }), encoding: 'utf8' });
    assert.equal(fuera.status, 0);
    assert.equal(fuera.stdout, '');
    const basura = spawnSync('node', [HOOK], { input: 'no es json', cwd: aqui, encoding: 'utf8' });
    assert.equal(basura.status, 0);
  } finally { r.limpiar(); }
});

test('lite auditar lista y --cerrar mueve la marca y anota en rq.jsonl', async () => {
  const r = repoCompleto();
  try {
    const salida = [];
    const ctx = { raiz: r.raiz, proyecto: cargarProyecto(r.raiz), io: { log: (t) => salida.push(t) } };
    await auditar([], ctx);
    assert.match(salida[0], /3 commit\(s\): 1 con migraciones/);
    assert.match(salida[0], /MIGRACIÓN/);
    await assert.rejects(() => auditar(['--cerrar'], ctx), /nota/);
    await auditar(['--cerrar', 'revisados'], ctx);
    const linea = JSON.parse(readFileSync(join(r.raiz, 'docs', 'log', 'rq.jsonl'), 'utf8').trim().split('\n').pop());
    assert.equal(linea.tipo, 'auditoria-lovable');
    assert.equal(linea.commits, 3);
    assert.equal(linea.nota, 'revisados');
    assert.doesNotMatch(textoArranque(r.raiz, {}), /Auditoría:/);
  } finally { r.limpiar(); }
});

test('I1: Resumen enorme + lock vivo + sonnet: ≤ 1500 y los dos avisos enteros', () => {
  const r = repoTemporal({ proyecto: { id: ID } });
  const lock = lockNoche(ID);
  try {
    const emoji = '😀'.repeat(400);
    escribir(r.raiz, 'docs/noche/2026-11-30.md', `## Resumen\n${emoji}\n${emoji}\n`);
    assert.ok(intentarLock(lock, 'noche'));
    const t = textoArranque(r.raiz, { modeloSesion: 'sonnet' });
    assert.ok(t.length <= 1500);
    assert.match(t, /Noche en curso: no corras E2E ni cambies de rama en esta carpeta./);
    assert.match(t, /La sesión principal es el control: usá Opus./);
    assert.doesNotMatch(t, new RegExp('[\uD800-\uDBFF](?![\uDC00-\uDFFF])'));
    assert.equal(recortar('😀😀', 2), '…');
  } finally { soltarLock(lock); r.limpiar(); }
});

test('I2: .dev-fullflow y .claude no son libres; docs, e2e y .lovable sí', () => {
  const r = repoTemporal({ proyecto: { id: ID, agentes_externos: { autores: ['Lovable'] } } });
  try {
    commitLovable(r.raiz, 1, { '.dev-fullflow/lineamientos.yml': 'areas: {}\n' });
    commitLovable(r.raiz, 2, { '.claude/agents/x.md': 'x' });
    commitLovable(r.raiz, 3, { 'docs/a.md': 'x', 'e2e/a.txt': 'x', '.lovable/p.json': '{}' });
    const { commits } = commitsAuditables(r.raiz, cargarProyecto(r.raiz));
    const por = Object.fromEntries(commits.map((c) => [c.asunto, c.sinTests]));
    assert.equal(por['lovable 1'], true);
    assert.equal(por['lovable 2'], true);
    assert.equal(por['lovable 3'], false);
  } finally { r.limpiar(); }
});

test('M4: nombre de los agentes según los autores', () => {
  assert.match(avisoNombre({ agentes_externos: { autores: ['Lovable'] } }), /de Lovable/);
  assert.match(avisoNombre({ agentes_externos: { autores: ['Otro'] } }), /de agentes externos/);
  assert.match(avisoNombre({ agentes_externos: { autores: ['Otro'], nombre: 'Bolt' } }), /de Bolt/);
});
function avisoNombre(extra) {
  const r = repoTemporal({ proyecto: { id: ID, ...extra } });
  try {
    const a = extra.agentes_externos.autores[0];
    escribir(r.raiz, 'src/x.ts', 'x');
    git(r.raiz, 'add', '-A');
    git(r.raiz, '-c', `user.name=${a}`, '-c', 'user.email=l@l.l', 'commit', '-m', 'x');
    return avisoAuditoria(r.raiz, cargarProyecto(r.raiz));
  } finally { r.limpiar(); }
}
