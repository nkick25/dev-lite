import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoTemporal, git } from './helpers.mjs';
import { guardarEstado, fijarActivo } from '../plugin/scripts/lib/rq.mjs';
import { evaluarProd } from '../plugin/scripts/lib/prod.mjs';
import { operaciones } from '../plugin/scripts/lib/git-ops.mjs';
import { esSqlSoloLectura } from '../plugin/scripts/lib/sql.mjs';
import { leerEstado } from '../plugin/scripts/lib/rq.mjs';
import yaml from '../plugin/scripts/vendor/js-yaml.mjs';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'scripts', 'hooks', 'pre-tool.mjs');
const MCP = 'mcp__f4e1c0aa-1111-2222-3333-444455556666__';
const sinGh = { baseDePr: () => null };

// Repo con rama rq/X-1 publicada (con upstream) y un RQ activo X-1.
function repoConRq({ proyecto, ok = false, extra = {}, archivos } = {}) {
  const r = repoTemporal({ proyecto: proyecto ?? { id: 'demo' }, archivos });
  git(r.raiz, 'switch', '-c', 'rq/X-1');
  git(r.raiz, 'push', '-u', 'origin', 'rq/X-1');
  const base = git(r.raiz, 'rev-parse', 'HEAD');
  guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', tipo: 'rq', base, transcripts: [], ...(ok ? { ok_prod: { frase: 'ok', fecha: '2026-11-30', commit: base } } : {}), ...extra });
  fijarActivo(r.raiz, 'X-1');
  return r;
}

const bash = (raiz, command, toolName = 'Bash') => ({ toolName, toolInput: { command }, cwd: raiz });
const eval_ = (e, deps = {}) => evaluarProd(e, { ...sinGh, ...deps });
// Registra un E2E vigente (sobre el HEAD) y una corrida completa nocturna válida (de hace 1 h, sobre la base del RQ).
function registrarVigentes(raiz, { e2e = true, completa = true } = {}) {
  const estado = leerEstado(raiz, 'X-1');
  if (completa) {
    // la corrida nocturna se commitea (el E2E exige árbol limpio), antes de registrar el E2E
    mkdirSync(join(raiz, 'docs', 'noche'), { recursive: true });
    writeFileSync(join(raiz, 'docs', 'noche', 'ultima-completa.yml'), yaml.dump({ fecha: new Date(Date.now() - 3600e3).toISOString(), commit: estado.base, ok: true, rojos: [] }));
    git(raiz, 'add', 'docs/noche');
    git(raiz, 'commit', '-q', '-m', 'noche');
  }
  // el OK de PROD se da después del último commit: se re-ancla al HEAD actual
  if (estado.ok_prod) estado.ok_prod = { ...estado.ok_prod, commit: git(raiz, 'rev-parse', 'HEAD') };
  guardarEstado(raiz, 'X-1', estado);
  if (e2e) guardarEstado(raiz, 'X-1', { ...estado, e2e: { commit: git(raiz, 'rev-parse', 'HEAD'), ok: true, limpio: true, specs: ['e2e/a.spec.ts'] } });
}
// E2E y completa inyectados como vigentes, para los tests que miran otra cosa (circuito, seguridad).
const VIGENTES = { e2eVigente: () => ({ ok: true }), completaVigente: () => ({ ok: true }) };
const SIN_OK = /PROD sin OK: pedile al usuario el OK de PROD y registralo con lite ok-prod "<su frase>"\./;

test('sin OK de PROD: pushes y merges a main se deniegan, incluso disfrazados', async () => {
  const r = repoConRq();
  try {
    const casos = [
      'git push origin main',
      'git push origin HEAD:main',
      'git push --all',
      'git push --mirror',
      'git push origin +main',
      'git push origin HEAD:refs/heads/main',
      `git -C "${r.raiz}" push origin main`,
      `git -C ${r.raiz} push`.replace('push', 'push origin main'),
      'git -c alias.p=push p origin main',
      'git "push" origin main',
      "g''it push origin main",
      'git push origin rq/X-1 main',
      'git push origin :main',
      'git push --tags',
      'git add . && git commit -m x && git push origin main',
      'cd . && git push origin main',
      'echo hola; git push origin main',
      'bash -c "git push origin main"',
      "sh -c 'git push origin HEAD:main'",
      'pwsh -Command "git push origin main"',
      'eval "git push origin main"',
      'x=$(git push origin main)',
      'git push origin main 2>&1',
      'git --git-dir=.git push origin main',
      'git push origin $RAMA',
      '$g push origin main',
      'xargs git push origin rq/X-1',
      'cmd /c git push origin main',
      'powershell -NoProfile -EncodedCommand ZwBpAHQA',
      "bash -c \"bash -c 'git push origin main'\"",
      "node -e \"require('child_process').execSync('git push origin main')\"",
      'gh pr merge 3 --squash',
      'gh pr merge --auto',
      'gh -R o/r pr merge 3',
      'gh api -X PUT repos/o/r/pulls/3/merge',
      'gh api repos/o/r/pulls/3/merge --method PUT',
      'gh api --method=PUT repos/o/r/pulls/3/merge',
    ];
    for (const c of casos) {
      for (const tool of ['Bash', 'PowerShell']) {
        const res = await eval_(bash(r.raiz, c, tool));
        assert.ok(res?.deny, `${tool}: debería denegar: ${c}`);
        assert.match(res.deny, SIN_OK, c);
      }
    }
  } finally { r.limpiar(); }
});

test('sin OK de PROD: lo que no va a una rama de PROD pasa', async () => {
  const r = repoConRq();
  try {
    const pasan = [
      'git push origin rq/X-1',
      'git push -u origin rq/X-1',
      'git push origin HEAD',
      'git push origin HEAD:rq/X-1',
      'git push',
      'git push origin',
      'git status',
      'git commit -m "arreglo del push a main"',
      'git log --oneline -3',
      'npm test',
      'echo git push origin main',
      'ls -la',
    ];
    for (const c of pasan) {
      assert.equal(await eval_(bash(r.raiz, c)), null, c);
    }
  } finally { r.limpiar(); }
});

test('git push sin refspec: rama actual y su upstream', async () => {
  const r = repoConRq();
  try {
    assert.equal(await eval_(bash(r.raiz, 'git push')), null);
    git(r.raiz, 'config', 'branch.rq/X-1.merge', 'refs/heads/main');
    assert.match((await eval_(bash(r.raiz, 'git push'))).deny, SIN_OK);
    git(r.raiz, 'config', 'branch.rq/X-1.merge', 'refs/heads/rq/X-1');
    git(r.raiz, 'config', 'push.default', 'matching');
    assert.match((await eval_(bash(r.raiz, 'git push'))).deny, SIN_OK);
    git(r.raiz, 'config', '--unset', 'push.default');
    // parado en main, `git push` publica main
    git(r.raiz, 'switch', 'main');
    assert.match((await eval_(bash(r.raiz, 'git push'))).deny, SIN_OK);
  } finally { r.limpiar(); }
});

test('operaciones: destinos y raíz', () => {
  const r = repoConRq();
  try {
    let ops = operaciones('git push origin HEAD:main', r.raiz);
    assert.deepEqual(ops.map((o) => [o.op, o.raiz, o.destinos]), [['push', r.raiz, ['main']]]);
    ops = operaciones(`git -C "${r.raiz}" push origin rq/X-1`, join(r.raiz, '..'));
    assert.deepEqual(ops.map((o) => [o.op, o.raiz, o.destinos]), [['push', r.raiz, ['rq/X-1']]]);
    ops = operaciones('git push --all', r.raiz);
    assert.equal(ops[0].op, 'push');
    assert.deepEqual(ops[0].destinos, []);
    assert.equal(ops[0].amplio, true);
    ops = operaciones('gh pr merge 3', r.raiz);
    assert.equal(ops[0].op, 'merge-pr');
    assert.equal(ops[0].pr, '3');
    ops = operaciones('gh api -X PUT repos/o/r/pulls/7/merge', r.raiz);
    assert.deepEqual([ops[0].op, ops[0].pr, ops[0].repoGh], ['merge-pr', '7', 'o/r']);
    assert.deepEqual(operaciones('git status', r.raiz), []);
  } finally { r.limpiar(); }
});

test('merge de un PR cuya base no es de PROD pasa; si la base no se resuelve, se deniega', async () => {
  const r = repoConRq();
  try {
    assert.equal(await eval_(bash(r.raiz, 'gh pr merge 3'), { baseDePr: () => 'rq/otro' }), null);
    assert.match((await eval_(bash(r.raiz, 'gh pr merge 3'), { baseDePr: () => 'main' })).deny, SIN_OK);
    assert.match((await eval_(bash(r.raiz, 'gh pr merge 3'), { baseDePr: () => null })).deny, SIN_OK);
    assert.match((await eval_(bash(r.raiz, 'gh api graphql -f query="mutation { mergePullRequest(input:{pullRequestId:1}) { clientMutationId } }"'))).deny, SIN_OK);
  } finally { r.limpiar(); }
});

test('repos[].ramas_prod y push_prod', async () => {
  const nombre = 'repo'; // el helper crea la carpeta "repo"
  let r = repoConRq({ proyecto: { id: 'demo', repos: [{ nombre, ramas_prod: ['main', 'release'] }] } });
  try {
    assert.match((await eval_(bash(r.raiz, 'git push origin HEAD:release'))).deny, SIN_OK);
    assert.match((await eval_(bash(r.raiz, 'git push origin main'))).deny, SIN_OK);
    assert.equal(await eval_(bash(r.raiz, 'git push origin rq/X-1')), null);
  } finally { r.limpiar(); }
  r = repoConRq({ proyecto: { id: 'demo', repos: [{ nombre, ramas_prod: ['release'] }] } });
  try {
    assert.equal(await eval_(bash(r.raiz, 'git push origin main')), null);
    assert.match((await eval_(bash(r.raiz, 'git push origin HEAD:release'))).deny, SIN_OK);
  } finally { r.limpiar(); }
  r = repoConRq({ proyecto: { id: 'demo', repos: [{ nombre, push_prod: false }] } });
  try {
    assert.equal(await eval_(bash(r.raiz, 'git push origin main')), null);
    assert.equal(await eval_(bash(r.raiz, 'git push --all')), null);
  } finally { r.limpiar(); }
});

test('sin RQ activo se deniega con el mismo mensaje', async () => {
  const r = repoTemporal();
  try {
    assert.match((await eval_(bash(r.raiz, 'git push origin main'))).deny, SIN_OK);
  } finally { r.limpiar(); }
});

test('fuera de un proyecto dev-lite no hay nada que evaluar', async () => {
  const r = repoTemporal();
  try {
    assert.equal(await eval_(bash(join(r.raiz, '..'), 'git push origin main')), null);
  } finally { r.limpiar(); }
});

test('MCP de Supabase: lectura pasa, escritura exige OK', async () => {
  const r = repoConRq();
  try {
    const mcp = (tool, input) => eval_({ toolName: `${MCP}${tool}`, toolInput: input, cwd: r.raiz });
    assert.equal(await mcp('execute_sql', { project_id: 'p', query: 'select 1' }), null);
    assert.equal(await mcp('list_tables', { project_id: 'p' }), null);
    for (const q of [
      'with x as (insert into t values (1) returning *) select * from x',
      'select 1; delete from t',
      'select * from t for update',
      'update t set a = 1',
    ]) {
      assert.match((await mcp('execute_sql', { project_id: 'p', query: q })).deny, SIN_OK, q);
    }
    assert.match((await mcp('apply_migration', { project_id: 'p', name: 'm', query: 'create table t()' })).deny, SIN_OK);
    assert.match((await mcp('deploy_edge_function', { project_id: 'p', name: 'f', files: [] })).deny, SIN_OK);
    // campo señuelo
    assert.match((await mcp('execute_sql', { project_id: 'p', query: 'select 1', sql: 'drop table t' })).deny, SIN_OK);
  } finally { r.limpiar(); }
});

test('esSqlSoloLectura', () => {
  assert.equal(esSqlSoloLectura('select 1'), true);
  assert.equal(esSqlSoloLectura('select 1; delete from t'), false);
  assert.equal(esSqlSoloLectura(''), false);
});

// La corrida nocturna se commitea en la rama del RQ: se publica HEAD (publicar `main` a secas ya no es lo aprobado).
test('con OK de PROD, sin seguridad requerida y con E2E y completa vigentes, el push a main pasa', async () => {
  const r = repoConRq({ ok: true });
  try {
    registrarVigentes(r.raiz);
    assert.equal(await eval_(bash(r.raiz, 'git push origin HEAD:main')), null);
    assert.equal(await eval_(bash(r.raiz, 'gh pr merge 3', 'PowerShell'), { baseDePr: () => 'main', headDePr: () => git(r.raiz, 'rev-parse', 'HEAD') }), null);
    assert.equal(await eval_({ toolName: `${MCP}apply_migration`, toolInput: { project_id: 'p', name: 'm', query: 'select 1' }, cwd: r.raiz }), null);
  } finally { r.limpiar(); }
});

test('con OK: seguridad, E2E y completa denegan nombrando qué correr, en orden', async () => {
  const r = repoConRq({ ok: true });
  try {
    const push = bash(r.raiz, 'git push origin main');
    const todoMal = {
      pasadaVigente: () => ({ requerida: true, ok: false }),
      e2eVigente: () => ({ ok: false }),
      completaVigente: () => ({ ok: false }),
    };
    assert.match((await eval_(push, todoMal)).deny, /pasada de seguridad/);
    const sinSeg = { ...todoMal, pasadaVigente: () => ({ requerida: true, ok: true }) };
    assert.match((await eval_(push, sinSeg)).deny, /lite e2e/);
    const sinE2e = { ...sinSeg, e2eVigente: () => ({ ok: true }) };
    assert.match((await eval_(push, sinE2e)).deny, /corrida completa nocturna/);
    assert.equal(await eval_(push, { ...sinE2e, completaVigente: () => ({ ok: true }) }), null);
    // una pasada no requerida no bloquea aunque diga ok:false
    assert.equal(await eval_(push, { pasadaVigente: () => ({ requerida: false, ok: false }), e2eVigente: () => ({ ok: true }), completaVigente: () => ({ ok: true }) }), null);
    // las dependencias reciben la raíz y el estado
    let visto;
    await eval_(push, { pasadaVigente: (a) => { visto = a; return { requerida: false, ok: true }; } });
    assert.equal(visto.raiz, r.raiz);
    assert.equal(visto.estado.codigo, 'X-1');
  } finally { r.limpiar(); }
});

test('circuito_prod: las migraciones del RQ tienen que estar aplicadas antes del push', async () => {
  const proyecto = { id: 'demo', circuito_prod: [{ paso: 'sql:prod' }, { paso: 'push' }] };
  const r = repoConRq({ proyecto, ok: true });
  try {
    git(r.raiz, 'switch', '-c', 'rq/X-2');
    const base = git(r.raiz, 'rev-parse', 'HEAD');
    guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', tipo: 'rq', base, transcripts: [], ok_prod: { frase: 'ok', fecha: '2026-11-30', commit: base } });
    // sin migraciones en el diff: pasa
    assert.equal(await eval_(bash(r.raiz, 'git push origin main'), VIGENTES), null);
    // migración nueva del RQ sin aplicar: deny que nombra apply_migration
    const { writeFileSync, mkdirSync } = await import('node:fs');
    mkdirSync(join(r.raiz, 'supabase', 'migrations'), { recursive: true });
    writeFileSync(join(r.raiz, 'supabase', 'migrations', '20261130185155_agrega_tabla.sql'), 'create table t();');
    const d = await eval_(bash(r.raiz, 'git push origin main'));
    assert.match(d.deny, /apply_migration/);
    assert.match(d.deny, /agrega_tabla/);
    // registrada: pasa
    guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', tipo: 'rq', base, transcripts: [], ok_prod: { frase: 'ok', fecha: '2026-11-30', commit: base }, migraciones_prod: ['agrega_tabla'] });
    assert.equal(await eval_(bash(r.raiz, 'git push origin main'), VIGENTES), null);
    // el circuito va antes que seguridad
    guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', tipo: 'rq', base, transcripts: [], ok_prod: { frase: 'ok', fecha: '2026-11-30', commit: base } });
    const res = await eval_(bash(r.raiz, 'git push origin main'), { pasadaVigente: () => ({ requerida: true, ok: false }) });
    assert.match(res.deny, /apply_migration/);
    // y el apply_migration mismo no queda atrapado por el circuito
    assert.equal(await eval_({ toolName: `${MCP}apply_migration`, toolInput: { name: 'agrega_tabla', query: 'x' }, cwd: r.raiz }, VIGENTES), null);
  } finally { r.limpiar(); }
});

// --- Entrada del hook (proceso real): falla cerrada ---

const correrHook = (stdin) => {
  const p = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', env: { ...process.env, DEV_LITE_TEST: '1' } });
  return { status: p.status, salida: p.stdout.trim() ? JSON.parse(p.stdout) : null };
};
const decision = (s) => s?.hookSpecificOutput?.permissionDecision;

test('hook: entrada que no es JSON en Bash o con push se deniega (falla cerrada)', () => {
  for (const texto of ['{no json', '{"tool_name":"Bash","tool_input":{"command":"git push origin ma', '']) {
    const { status, salida } = correrHook(texto);
    assert.equal(status, 0);
    assert.equal(decision(salida), 'deny', texto);
  }
});

test('hook: con repo real deniega el push a main y deja pasar lo demás', () => {
  const r = repoConRq();
  try {
    const entrada = (tool, ti) => JSON.stringify({ tool_name: tool, tool_input: ti, cwd: r.raiz, transcript_path: '' });
    let { salida } = correrHook(entrada('Bash', { command: 'git push origin main' }));
    assert.equal(decision(salida), 'deny');
    assert.match(salida.hookSpecificOutput.permissionDecisionReason, SIN_OK);
    ({ salida } = correrHook(entrada('PowerShell', { command: 'git push origin rq/X-1' })));
    assert.equal(salida, null);
    ({ salida } = correrHook(entrada('Bash', { command: 'ls' })));
    assert.equal(salida, null);
    ({ salida } = correrHook(entrada(`${MCP}apply_migration`, { project_id: 'p', name: 'm', query: 'x' })));
    assert.equal(decision(salida), 'deny');
    ({ salida } = correrHook(entrada(`${MCP}execute_sql`, { project_id: 'p', query: 'select 1' })));
    assert.equal(salida, null);
    ({ salida } = correrHook(entrada('Read', { file_path: 'x' })));
    assert.equal(salida, null);
  } finally { r.limpiar(); }
});

test('hook: si no se pueden cargar los módulos, lo crítico se deniega y lo demás avisa', () => {
  const corre = (entrada) => {
    const p = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(entrada), encoding: 'utf8', env: { ...process.env, DEV_LITE_FALLAR_IMPORT: '1' } });
    return JSON.parse(p.stdout);
  };
  const r = repoConRq();
  try {
    assert.equal(decision(corre({ tool_name: 'Bash', tool_input: { command: 'git push origin main' }, cwd: r.raiz })), 'deny');
    assert.equal(decision(corre({ tool_name: `${MCP}apply_migration`, tool_input: {}, cwd: r.raiz })), 'deny');
    const ls = corre({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: r.raiz });
    assert.equal(decision(ls), undefined);
    assert.match(ls.systemMessage, /compuerta no evaluada/);
  } finally { r.limpiar(); }
});

test('alias de git y de gh, cwd ajeno y API directa: sin OK se deniegan', async () => {
  const r = repoConRq();
  const fuera = mkdtempSync(join(tmpdir(), 'fuera-'));
  try {
    git(r.raiz, 'config', 'alias.p', 'push');
    git(r.raiz, 'config', 'alias.sh1', '!git push origin main');
    git(r.raiz, 'config', 'alias.st2', 'status');
    git(r.raiz, 'config', 'alias.p2', 'p');
    for (const c of ['git p origin main', 'git sh1', 'git p2 origin main', 'gh mm 3', 'gh alias set mm "pr merge"',
      "git config alias.zz '!git push origin main'", 'git config alias.zz push',
      `cd "${fuera}" && gh pr merge 3 -R o/r --squash`, 'gh pr merge 3 -R o/r', `git -C "${fuera}" push "${r.remoto}" HEAD:main`,
      'curl -X PUT -H "Authorization: token $T" https://api.github.com/repos/o/r/pulls/3/merge',
      'curl -X PATCH https://api.github.com/repos/o/r/git/refs/heads/main -d x',
      'curl https://api.github.com/graphql -d "{\\"query\\":\\"mutation { mergePullRequest(input:{}) { x } }\\"}"']) {
      assert.match((await eval_(bash(r.raiz, c))).deny, SIN_OK, c);
    }
    const ps = await eval_(bash(r.raiz, 'Invoke-RestMethod -Method Put -Uri https://api.github.com/repos/o/r/pulls/3/merge', 'PowerShell'));
    assert.match(ps.deny, SIN_OK);
    // desde un cwd ajeno que no es proyecto, con la operación ajena también: nada que evaluar
    assert.equal(await eval_(bash(fuera, 'gh pr merge 3 -R o/r')), null);
    assert.match((await eval_(bash(fuera, `git -C "${r.raiz}" push origin main`))).deny, SIN_OK);
    // lo que sigue pasando
    assert.equal(await eval_(bash(r.raiz, 'git st2')), null);
    assert.equal(await eval_(bash(r.raiz, 'git config alias.co checkout')), null);
    assert.equal(await eval_(bash(r.raiz, 'gh pr view 3 --json mergeable')), null);
    assert.equal(await eval_(bash(r.raiz, 'curl https://api.github.com/repos/o/r/pulls')), null);
  } finally { r.limpiar(); }
});

test('MCP: merge_branch, reset_branch y restore_project; project_id contra supabase_refs', async () => {
  const r = repoConRq({ proyecto: { id: 'demo', entornos: { prod: { supabase_refs: ['abcprod'] } } } });
  const fuera = mkdtempSync(join(tmpdir(), 'fuera-'));
  try {
    const mcp = (tool, input, cwd = r.raiz) => eval_({ toolName: `${MCP}${tool}`, toolInput: input, cwd });
    for (const t of ['merge_branch', 'reset_branch']) assert.match((await mcp(t, { branch_id: 'b' })).deny, SIN_OK, t);
    assert.match((await mcp('restore_project', { project_id: 'abcprod' })).deny, SIN_OK);
    assert.match((await mcp('apply_migration', { project_id: 'abcprod', name: 'x', query: 'create table t()' })).deny, SIN_OK);
    assert.match((await mcp('apply_migration', { name: 'x', query: 'create table t()' })).deny, SIN_OK);
    assert.equal(await mcp('apply_migration', { project_id: 'otro', name: 'x', query: 'create table t()' }), null);
    assert.equal(await mcp('execute_sql', { project_id: 'abcprod', query: 'select 1' }), null);
    assert.equal(await mcp('apply_migration', { project_id: 'abcprod', name: 'x', query: 'x' }, fuera), null);
  } finally { r.limpiar(); }
});

test('con OK de PROD y pasada de seguridad requerida no vigente: git push origin main → deny "pasada de seguridad"', async () => {
  const r = repoConRq({ ok: true });
  try {
    const res = await eval_(bash(r.raiz, 'git push origin main'), { pasadaVigente: () => ({ requerida: true, ok: false, motivo: 'sin pasada' }) });
    assert.match(res.deny, /pasada de seguridad/);
  } finally { r.limpiar(); }
});

test('la pasada de seguridad real es la de por defecto: diff sensible sin registrar → deny', async () => {
  const r = repoConRq({ ok: true, proyecto: { id: 'demo', sensible: { rutas: ['supabase/**'] } } });
  try {
    git(r.raiz, 'switch', '-q', 'rq/X-1');
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(`${r.raiz}/supabase`, { recursive: true });
    writeFileSync(`${r.raiz}/supabase/a.sql`, 'select 1');
    const res = await eval_(bash(r.raiz, 'git push origin main'));
    assert.match(res.deny, /pasada de seguridad/);
  } finally { r.limpiar(); }
});

test('con OK y sin seguridad requerida: sin estado.e2e → deny que nombra lite e2e', async () => {
  const r = repoConRq({ ok: true });
  try {
    registrarVigentes(r.raiz, { e2e: false });
    const res = await eval_(bash(r.raiz, 'git push origin HEAD:main'));
    assert.match(res.deny, /lite e2e/);
  } finally { r.limpiar(); }
});

test('con OK y E2E vigente pero sin docs/noche/ultima-completa.yml → deny "corrida completa nocturna"', async () => {
  const r = repoConRq({ ok: true });
  try {
    registrarVigentes(r.raiz, { completa: false });
    const res = await eval_(bash(r.raiz, 'git push origin HEAD:main'));
    assert.match(res.deny, /corrida completa nocturna/);
    registrarVigentes(r.raiz);
    assert.equal(await eval_(bash(r.raiz, 'git push origin HEAD:main')), null);
  } finally { r.limpiar(); }
});

test('OK de PROD atado al commit: código nuevo después del OK → deny; sólo docs/rq/<código> → pasa; sin commit anotado → deny', async () => {
  const r = repoConRq({ ok: true });
  try {
    assert.equal(await eval_(bash(r.raiz, 'git push origin main'), VIGENTES), null);
    // sólo docs/rq/X-1 después del OK: pasa
    mkdirSync(join(r.raiz, 'docs', 'rq', 'X-1'), { recursive: true });
    writeFileSync(join(r.raiz, 'docs', 'rq', 'X-1', 'spec.md'), 'nota');
    git(r.raiz, 'add', 'docs/rq'); git(r.raiz, 'commit', '-q', '-m', 'docs');
    assert.equal(await eval_(bash(r.raiz, 'git push origin main'), VIGENTES), null);
    // código después del OK: deny
    writeFileSync(join(r.raiz, 'a.js'), 'x');
    git(r.raiz, 'add', 'a.js'); git(r.raiz, 'commit', '-q', '-m', 'codigo');
    const d = await eval_(bash(r.raiz, 'git push origin main'), VIGENTES);
    assert.match(d.deny, /anterior al último cambio de código: pedilo de nuevo/);
    // OK sin commit anotado: deny
    const e = leerEstado(r.raiz, 'X-1');
    guardarEstado(r.raiz, 'X-1', { ...e, ok_prod: { frase: 'ok', fecha: '2026-11-30' } });
    assert.match((await eval_(bash(r.raiz, 'git push origin main'), VIGENTES)).deny, /pedilo de nuevo/);
  } finally { r.limpiar(); }
});
