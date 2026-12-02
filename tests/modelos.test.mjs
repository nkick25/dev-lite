import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoTemporal, git } from './helpers.mjs';
import { evaluarAgente, ROLES, TERCEROS } from '../plugin/scripts/lib/modelos.mjs';
import { guardarEstado, leerEstado, fijarActivo } from '../plugin/scripts/lib/rq.mjs';

const HOOKS = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'scripts', 'hooks');
const corre = (hook, entrada, env = {}) => {
  const input = typeof entrada === 'string' ? entrada : JSON.stringify(entrada);
  const p = spawnSync(process.execPath, [join(HOOKS, hook)], { input, encoding: 'utf8', env: { ...process.env, ...env } });
  return { status: p.status, salida: p.stdout.trim() ? JSON.parse(p.stdout) : null };
};
const decision = (s) => s?.hookSpecificOutput?.permissionDecision;

test('constantes del contrato', () => {
  assert.deepEqual(ROLES, { disenador: 'opus', revisor: 'opus', seguridad: 'opus', constructor: 'sonnet', tester: 'sonnet', explorador: 'sonnet' });
  assert.equal(TERCEROS.Plan, 'opus');
  assert.equal(TERCEROS.Explore, 'sonnet');
});

test('evaluarAgente: agentes de rol', () => {
  assert.ok(evaluarAgente({ subagent_type: 'dev-lite:constructor', model: 'opus' }, {}).deny);
  assert.equal(evaluarAgente({ subagent_type: 'dev-lite:constructor' }, {}), null);
  assert.equal(evaluarAgente({ subagent_type: 'dev-lite:constructor', model: 'sonnet' }, {}), null);
  assert.ok(evaluarAgente({ subagent_type: 'dev-lite:revisor', model: 'sonnet' }, {}).deny);
});

test('evaluarAgente: genéricos y desconocidos', () => {
  const MSG = 'Subagente genérico sin modelo: usá un agente de rol (dev-lite:constructor, dev-lite:revisor…) o pasá model opus|sonnet.';
  assert.equal(evaluarAgente({ subagent_type: 'general-purpose' }, {}).deny, MSG);
  assert.equal(evaluarAgente({}, {}).deny, MSG);
  assert.equal(evaluarAgente({ subagent_type: 'claude' }, {}).deny, MSG);
  assert.equal(evaluarAgente({ subagent_type: 'otro:raro' }, {}).deny, MSG);
  assert.ok(evaluarAgente({ subagent_type: 'general-purpose', model: 'haiku' }, {}).deny);
  assert.equal(evaluarAgente({ subagent_type: 'general-purpose', model: 'sonnet' }, {}), null);
  assert.equal(evaluarAgente({ model: 'opus' }, {}), null);
});

test('evaluarAgente: terceros, override y fork', () => {
  assert.ok(evaluarAgente({ subagent_type: 'Explore', model: 'opus' }, {}).deny);
  assert.equal(evaluarAgente({ subagent_type: 'Explore', model: 'sonnet' }, {}), null);
  assert.equal(evaluarAgente({ subagent_type: 'Explore' }, {}), null);
  assert.equal(evaluarAgente({ subagent_type: 'Explore', model: 'opus' }, { modelos: { Explore: 'opus' } }), null);
  assert.ok(evaluarAgente({ subagent_type: 'Plan', model: 'sonnet' }, {}).deny);
  assert.equal(evaluarAgente({ subagent_type: 'fork' }, {}), null);
  assert.equal(evaluarAgente({ subagent_type: 'fork', model: 'haiku' }, {}), null);
});

test('evaluarAgente: variantes de nombre de rol y roles inexistentes', () => {
  for (const [subagent_type, model] of [['dev-lite:Constructor', 'opus'], ['constructor', 'opus'], ['revisor', 'sonnet'], [' DEV-LITE:revisor ', 'sonnet'], ['dev-lite:desconocido', 'opus'], ['dev-lite:desconocido', undefined]]) {
    assert.ok(evaluarAgente({ subagent_type, model }, {}).deny, `${subagent_type} ${model}`);
  }
  assert.equal(evaluarAgente({ subagent_type: 'Dev-Lite:Constructor' }, {}), null);
  assert.equal(evaluarAgente({ subagent_type: 'constructor', model: 'Sonnet' }, {}), null);
  assert.equal(evaluarAgente({ subagent_type: 'dev-lite:revisor', model: ' Opus ' }, {}), null);
  assert.equal(evaluarAgente({ subagent_type: 'general-purpose', model: 'Sonnet' }, {}), null);
});

test('evaluarAgente: los overrides no alcanzan a genéricos ni a roles', () => {
  for (const clave of ['general-purpose', '', 'claude', 'fork', 'dev-lite:constructor', 'General-Purpose']) {
    const p = { modelos: { [clave]: 'opus' } };
    assert.ok(evaluarAgente({ subagent_type: 'general-purpose' }, p).deny, clave);
    assert.ok(evaluarAgente({}, p).deny, clave);
  }
  assert.ok(evaluarAgente({ subagent_type: 'dev-lite:constructor', model: 'opus' }, { modelos: { 'dev-lite:constructor': 'opus' } }).deny);
});

test('hook pre-tool: Agent', () => {
  const r = repoTemporal();
  try {
    const base = { tool_name: 'Agent', cwd: r.raiz };
    assert.equal(decision(corre('pre-tool.mjs', { ...base, tool_input: { description: 'x', prompt: 'y' } }).salida), 'deny');
    assert.equal(decision(corre('pre-tool.mjs', { ...base, tool_input: { subagent_type: 'dev-lite:constructor', model: 'opus' } }).salida), 'deny');
    assert.equal(corre('pre-tool.mjs', { ...base, tool_input: { subagent_type: 'dev-lite:constructor' } }).salida, null);
    assert.equal(corre('pre-tool.mjs', { tool_name: 'Task', cwd: r.raiz, tool_input: { subagent_type: 'general-purpose', model: 'sonnet' } }).salida, null);
    // entrada no JSON o ilegible: falla cerrada
    assert.equal(decision(corre('pre-tool.mjs', '{"tool_name":"Agent","tool_in').salida), 'deny');
    assert.equal(decision(corre('pre-tool.mjs', { ...base, tool_input: null }).salida), 'deny');
    // falla la carga de módulos: deny
    assert.equal(decision(corre('pre-tool.mjs', { ...base, tool_input: { subagent_type: 'dev-lite:constructor' } }, { DEV_LITE_FALLAR_IMPORT: '1' }).salida), 'deny');
  } finally { r.limpiar(); }
});

test('I1: fuera de un proyecto dev-lite la política de modelos no corre; dentro, sí', () => {
  const fuera = mkdtempSync(join(tmpdir(), 'dev-lite-fuera-'));
  const generico = { description: 'x', prompt: 'y' };
  assert.equal(corre('pre-tool.mjs', { tool_name: 'Agent', cwd: fuera, tool_input: generico }).salida, null);
  assert.equal(corre('pre-tool.mjs', { tool_name: 'Task', cwd: fuera, tool_input: { subagent_type: 'general-purpose' } }).salida, null);
  // una entrada que no es un objeto sigue fallando cerrada, también afuera
  assert.equal(decision(corre('pre-tool.mjs', { tool_name: 'Agent', cwd: fuera, tool_input: null }).salida), 'deny');
  const r = repoTemporal();
  try {
    assert.equal(decision(corre('pre-tool.mjs', { tool_name: 'Agent', cwd: r.raiz, tool_input: generico }).salida), 'deny');
  } finally { r.limpiar(); }
});

test('hook pre-tool: override de proyecto.modelos', () => {
  const r = repoTemporal({ proyecto: { id: 'demo', modelos: { Explore: 'opus' } } });
  try {
    const e = { tool_name: 'Agent', cwd: r.raiz, tool_input: { subagent_type: 'Explore', model: 'opus' } };
    assert.equal(corre('pre-tool.mjs', e).salida, null);
  } finally { r.limpiar(); }
});

const conRq = (proyecto) => {
  const r = repoTemporal({ proyecto: proyecto ?? { id: 'demo' } });
  guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', tipo: 'rq', base: git(r.raiz, 'rev-parse', 'HEAD'), transcripts: [] });
  fijarActivo(r.raiz, 'X-1');
  return r;
};
const jsonl = (raiz) => readFileSync(join(raiz, 'docs', 'log', 'agentes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('post-tool: registra la llamada a un agente y el transcript', () => {
  const r = conRq();
  try {
    const e = { tool_name: 'Agent', cwd: r.raiz, transcript_path: '/t/a.jsonl', tool_input: { subagent_type: 'dev-lite:constructor', prompt: 'x' }, tool_response: { totalDurationMs: 1234 } };
    const { status, salida } = corre('post-tool.mjs', e);
    assert.equal(status, 0);
    assert.equal(salida, null);
    corre('post-tool.mjs', e);
    const lineas = jsonl(r.raiz);
    assert.equal(lineas.length, 2);
    assert.equal(lineas[0].rol, 'constructor');
    assert.equal(lineas[0].modelo, 'sonnet');
    assert.equal(lineas[0].rq, 'X-1');
    assert.equal(lineas[0].subagent_type, 'dev-lite:constructor');
    assert.equal(lineas[0].duracion_ms, 1234);
    assert.ok(lineas[0].fecha);
    assert.deepEqual(leerEstado(r.raiz, 'X-1').transcripts, ['/t/a.jsonl']);
    // tercero sin model: heredado; sin duración: null
    corre('post-tool.mjs', { tool_name: 'Task', cwd: r.raiz, tool_input: { subagent_type: 'Explore' }, tool_response: {} });
    corre('post-tool.mjs', { tool_name: 'Agent', cwd: r.raiz, tool_input: { subagent_type: 'general-purpose', model: 'opus' } });
    const m = jsonl(r.raiz).slice(2);
    assert.equal(m[0].modelo, 'heredado');
    assert.equal(m[0].rol, null);
    assert.equal(m[0].duracion_ms, null);
    assert.equal(m[1].modelo, 'opus');
  } finally { r.limpiar(); }
});

test('post-tool: Bash suma el transcript y no escribe fuera de un proyecto dev-lite', () => {
  const r = conRq();
  try {
    corre('post-tool.mjs', { tool_name: 'Bash', cwd: r.raiz, transcript_path: '/t/b.jsonl', tool_input: { command: 'ls' } });
    assert.deepEqual(leerEstado(r.raiz, 'X-1').transcripts, ['/t/b.jsonl']);
    assert.equal(existsSync(join(r.raiz, 'docs', 'log', 'agentes.jsonl')), false);
  } finally { r.limpiar(); }
  const fuera = mkdtempSync(join(tmpdir(), 'dev-lite-fuera-'));
  const { status, salida } = corre('post-tool.mjs', { tool_name: 'Agent', cwd: fuera, tool_input: { subagent_type: 'dev-lite:tester' } });
  assert.equal(status, 0);
  assert.equal(salida, null);
  assert.equal(existsSync(join(fuera, 'docs')), false);
});

test('post-tool: falla abierta con entrada ilegible', () => {
  const { status } = corre('post-tool.mjs', '{no json');
  assert.equal(status, 0);
});

test('post-tool: apply_migration exitoso contra PROD se registra una sola vez', () => {
  const r = conRq({ id: 'demo', entornos: { prod: { supabase_refs: ['prodref'] } } });
  try {
    const mcp = 'mcp__abc__apply_migration';
    const ev = (nombre, project_id, tool_response) => ({ tool_name: mcp, cwd: r.raiz, tool_input: { project_id, name: nombre, query: 'select 1' }, tool_response });
    corre('post-tool.mjs', ev('m1', 'prodref', [{ type: 'text', text: '{"success":true}' }]));
    corre('post-tool.mjs', ev('m1', 'prodref', { success: true }));
    corre('post-tool.mjs', ev('m2', 'devref', { success: true }));
    corre('post-tool.mjs', ev('m3', 'prodref', { is_error: true, content: 'boom' }));
    corre('post-tool.mjs', ev('m4', 'prodref', [{ type: 'text', text: 'Error: syntax error' }]));
    corre('post-tool.mjs', ev('m5', 'prodref', [{ type: 'text', text: '{"success":false}' }]));
    corre('post-tool.mjs', ev('m6', 'prodref', [{ type: 'text', text: '{"error":{"message":"x"}}' }]));
    assert.deepEqual(leerEstado(r.raiz, 'X-1').migraciones_prod, ['m1']);
  } finally { r.limpiar(); }
  const s = conRq();
  try {
    corre('post-tool.mjs', { tool_name: 'mcp__abc__apply_migration', cwd: s.raiz, tool_input: { project_id: 'cualquiera', name: 'n1' }, tool_response: 'ok' });
    assert.deepEqual(leerEstado(s.raiz, 'X-1').migraciones_prod, ['n1']);
  } finally { s.limpiar(); }
});

test('hooks.json: matchers', () => {
  const h = JSON.parse(readFileSync(join(HOOKS, '..', '..', 'hooks', 'hooks.json'), 'utf8')).hooks;
  assert.equal(h.PreToolUse[0].matcher, 'Bash|PowerShell|Agent|Task|mcp__.*');
  assert.equal(h.PostToolUse[0].matcher, 'Agent|Task|Bash|PowerShell|mcp__.*__apply_migration');
  assert.match(h.PostToolUse[0].hooks[0].command, /post-tool\.mjs/);
});

test('agentes: frontmatter con model fijo', () => {
  const dir = join(HOOKS, '..', '..', 'agents');
  for (const [rol, modelo] of Object.entries(ROLES)) {
    const txt = readFileSync(join(dir, `${rol}.md`), 'utf8');
    assert.match(txt, new RegExp(`^---\\nname: ${rol}\\n`));
    assert.match(txt, new RegExp(`\\nmodel: ${modelo}\\n`));
  }
  for (const rol of ['disenador', 'revisor', 'constructor', 'tester', 'explorador']) {
    assert.match(readFileSync(join(dir, `${rol}.md`), 'utf8'), /lite\.mjs" lineamientos --rol .+ --archivos/);
  }
});

test('I4: herramientas de los agentes de diseño, revisión y seguridad', () => {
  const dir = join(HOOKS, '..', '..', 'agents');
  const herramientas = (rol) => JSON.parse(/\ntools: (\[.*\])\n/.exec(readFileSync(join(dir, `${rol}.md`), 'utf8'))[1]);
  for (const t of ['Write', 'Edit', 'Agent']) assert.ok(herramientas('disenador').includes(t), `disenador ${t}`);
  for (const t of ['Write', 'Edit', 'Agent']) assert.ok(herramientas('seguridad').includes(t), `seguridad ${t}`);
  assert.ok(herramientas('revisor').includes('Agent'));
  assert.ok(!herramientas('revisor').includes('Write') && !herramientas('revisor').includes('Edit'));
  for (const rol of ['disenador', 'revisor', 'seguridad']) assert.match(readFileSync(join(dir, `${rol}.md`), 'utf8'), /pasá siempre `model`/, rol);
  const seg = readFileSync(join(dir, 'seguridad.md'), 'utf8');
  assert.match(seg, /claude-security:claude-security`[^\n]*si no, decilo en el informe/);
  assert.match(seg, /get_advisors`[^\n]*si no, decilo en el informe/);
});
