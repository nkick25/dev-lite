// Tanda final: agentes.jsonl no ensucia el árbol (C1), la compuerta mira lo que se publica (C2) y MCP de PROD (M1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoTemporal, git } from './helpers.mjs';
import { guardarEstado, leerEstado, fijarActivo, pendientesFueraDelRq, soloDocsDelRq } from '../plugin/scripts/lib/rq.mjs';
import { e2eVigente } from '../plugin/scripts/lib/e2e.mjs';
import { pasadaVigente } from '../plugin/scripts/lib/seguridad.mjs';
import { evaluarProd } from '../plugin/scripts/lib/prod.mjs';

const HOOKS = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'scripts', 'hooks');
const MCP = 'mcp__f4e1c0aa-1111-2222-3333-444455556666__';
const SIN_OK = /PROD sin OK/;
const NO_APROBADO = /lo que se publica no es lo que se aprobó/;
const VIGENTES = { e2eVigente: () => ({ ok: true }), completaVigente: () => ({ ok: true }), pasadaVigente: () => ({ requerida: false, ok: true }) };

const escribir = (raiz, rel, txt) => { mkdirSync(dirname(join(raiz, rel)), { recursive: true }); writeFileSync(join(raiz, rel), txt); };
const commitear = (raiz, rel, txt, msg = 'cambio') => { escribir(raiz, rel, txt); git(raiz, 'add', '-A'); git(raiz, 'commit', '-q', '-m', msg); };

// Repo con RQ activo X-1 en rama rq/X-1 (sobre main) y OK de PROD anclado al HEAD.
function repoConOk(proyecto = { id: 'demo' }) {
  const r = repoTemporal({ proyecto });
  git(r.raiz, 'switch', '-c', 'rq/X-1');
  git(r.raiz, 'push', '-u', 'origin', 'rq/X-1');
  const base = git(r.raiz, 'rev-parse', 'HEAD');
  guardarEstado(r.raiz, 'X-1', { codigo: 'X-1', tipo: 'rq', base, transcripts: [], ok_prod: { frase: 'ok', fecha: '2026-11-30', commit: base } });
  fijarActivo(r.raiz, 'X-1');
  // el estado se versiona en la rama del RQ: las otras ramas salen de acá y no lo arrastran
  git(r.raiz, 'add', '-A');
  git(r.raiz, 'commit', '-q', '-m', 'estado del RQ');
  return r;
}
const reanclar = (raiz) => {
  const e = leerEstado(raiz, 'X-1');
  guardarEstado(raiz, 'X-1', { ...e, ok_prod: { ...e.ok_prod, commit: git(raiz, 'rev-parse', 'HEAD') } });
};
const bash = (raiz, command) => ({ toolName: 'Bash', toolInput: { command }, cwd: raiz });
const ev = (e, deps = {}) => evaluarProd(e, { baseDePr: () => 'main', headDePr: () => null, ...VIGENTES, ...deps });

const correrPost = (entrada) => spawnSync(process.execPath, [join(HOOKS, 'post-tool.mjs')], { input: JSON.stringify(entrada), encoding: 'utf8' });

// ---------------------------------------------------------------------------
// C1
// ---------------------------------------------------------------------------

test('C1: el post-tool de Agent escribe agentes.jsonl y e2e, seguridad y OK siguen vigentes', () => {
  const proyecto = { id: 'demo', sensible: { rutas: ['supabase/migrations/**'] } };
  const r = repoTemporal({ proyecto });
  try {
    git(r.raiz, 'switch', '-c', 'rq/X-1');
    commitear(r.raiz, 'supabase/migrations/1_a.sql', 'create table t();');
    const base = git(r.raiz, 'rev-parse', 'HEAD~1');
    const head = git(r.raiz, 'rev-parse', 'HEAD');
    guardarEstado(r.raiz, 'X-1', {
      codigo: 'X-1', tipo: 'rq', base, transcripts: [],
      e2e: { commit: head, ok: true, limpio: true, specs: ['e2e/a.spec.ts'] },
      seguridad: { commit: head, criticos: 0, informe: 'docs/rq/X-1/seguridad.md' },
    });
    fijarActivo(r.raiz, 'X-1');
    git(r.raiz, 'add', '-A');
    git(r.raiz, 'commit', '-q', '-m', 'estado');
    const ok = () => leerEstado(r.raiz, 'X-1');
    // estado.yml vive en docs/rq/X-1/: el commit de arriba sólo toca docs/rq/X-1 (+ ACTIVO)
    const post = correrPost({ tool_name: 'Agent', cwd: r.raiz, tool_input: { subagent_type: 'dev-lite:constructor' }, tool_response: {} });
    assert.equal(post.status, 0);
    assert.match(readFileSync(join(r.raiz, 'docs', 'log', 'agentes.jsonl'), 'utf8'), /constructor/);
    assert.deepEqual(pendientesFueraDelRq(r.raiz, 'X-1'), []);
    assert.equal(e2eVigente(r.raiz, ok()).ok, true);
    assert.equal(pasadaVigente(r.raiz, proyecto, ok()).ok, true);
    // y un commit que sólo toca ese archivo no vence nada
    git(r.raiz, 'add', 'docs/log/agentes.jsonl');
    git(r.raiz, 'commit', '-q', '-m', 'log de agentes');
    assert.equal(soloDocsDelRq(r.raiz, head, 'X-1'), true);
    assert.equal(e2eVigente(r.raiz, ok()).ok, true);
    assert.equal(pasadaVigente(r.raiz, proyecto, ok()).ok, true);
    // otro archivo de docs/log sí cuenta
    commitear(r.raiz, 'docs/log/otro.jsonl', 'x');
    assert.equal(e2eVigente(r.raiz, ok()).ok, false);
  } finally { r.limpiar(); }
});

// ---------------------------------------------------------------------------
// C2
// ---------------------------------------------------------------------------

test('C2 push: sólo se publica HEAD (o algo que difiere en docs/rq/<código>)', async () => {
  const r = repoConOk();
  try {
    // otra rama con código que no es el del RQ
    git(r.raiz, 'switch', '-c', 'rq/OTRO');
    commitear(r.raiz, 'src/otro.js', 'malo');
    // una rama sólo con docs del RQ
    git(r.raiz, 'switch', 'rq/X-1');
    git(r.raiz, 'switch', '-c', 'rq/DOCS');
    commitear(r.raiz, 'docs/rq/X-1/nota.md', 'nota');
    git(r.raiz, 'switch', 'rq/X-1');
    reanclar(r.raiz);

    assert.equal(await ev(bash(r.raiz, 'git push origin HEAD:main')), null);
    assert.equal(await ev(bash(r.raiz, 'git push origin rq/X-1:main')), null);
    assert.equal(await ev(bash(r.raiz, 'git push origin main')), null); // main == HEAD
    assert.equal(await ev(bash(r.raiz, 'git push origin rq/DOCS:main')), null);
    for (const c of [
      'git push origin rq/OTRO:main',
      'git push origin +rq/OTRO:refs/heads/main',
      'git push origin rq/X-1 rq/OTRO:main',
      'git push --all',
      'git push --mirror',
      'git push origin noexiste:main',
      'git push origin :main',
      'git push origin $RAMA:main',
    ]) {
      const d = await ev(bash(r.raiz, c));
      assert.match(d?.deny ?? '', NO_APROBADO, c);
    }
    // sin OK, el mensaje sigue siendo el del OK
    const e = leerEstado(r.raiz, 'X-1');
    guardarEstado(r.raiz, 'X-1', { ...e, ok_prod: undefined });
    assert.match((await ev(bash(r.raiz, 'git push origin rq/OTRO:main'))).deny, SIN_OK);
  } finally { r.limpiar(); }
});

test('C2 merge-pr: la cabeza del PR tiene que ser el commit aprobado o diferir sólo en docs/rq/<código>', async () => {
  const r = repoConOk();
  try {
    const aprobado = git(r.raiz, 'rev-parse', 'HEAD');
    git(r.raiz, 'switch', '-c', 'rq/OTRO');
    commitear(r.raiz, 'src/otro.js', 'malo');
    const malo = git(r.raiz, 'rev-parse', 'HEAD');
    git(r.raiz, 'switch', 'rq/X-1');
    git(r.raiz, 'switch', '-c', 'rq/DOCS');
    commitear(r.raiz, 'docs/rq/X-1/nota.md', 'nota');
    const docs = git(r.raiz, 'rev-parse', 'HEAD');
    git(r.raiz, 'switch', 'rq/X-1');
    const merge = bash(r.raiz, 'gh pr merge 99 --squash');
    const con = (head) => ({ baseDePr: () => 'main', headDePr: () => head });
    assert.equal(await ev(merge, con(aprobado)), null);
    assert.equal(await ev(merge, con(docs)), null);
    assert.match((await ev(merge, con(malo))).deny, NO_APROBADO);
    assert.match((await ev(merge, con(null))).deny, NO_APROBADO);
    assert.match((await ev(merge, con('0'.repeat(40)))).deny, NO_APROBADO); // commit que no existe acá
    assert.match((await ev(bash(r.raiz, 'gh api graphql -f query="mutation { mergePullRequest(input:{pullRequestId:1}) { clientMutationId } }"'), con(aprobado))).deny, NO_APROBADO); // amplio: sin PR resoluble
  } finally { r.limpiar(); }
});

// ---------------------------------------------------------------------------
// M1
// ---------------------------------------------------------------------------

test('M1: pause_project, deploy_project, query_database y respond_to_approval son de PROD', async () => {
  const r = repoConOk();
  try {
    const e = leerEstado(r.raiz, 'X-1');
    guardarEstado(r.raiz, 'X-1', { ...e, ok_prod: undefined });
    const mcp = (tool, input) => ev({ toolName: `${MCP}${tool}`, toolInput: input, cwd: r.raiz });
    for (const t of ['pause_project', 'deploy_project', 'respond_to_approval']) assert.match((await mcp(t, { project_id: 'p' })).deny, SIN_OK, t);
    assert.match((await mcp('query_database', { query: 'delete from t' })).deny, SIN_OK);
    assert.equal(await mcp('query_database', { query: 'select 1' }), null);
  } finally { r.limpiar(); }
});

test('M1: las listas de herramientas MCP de PROD de prod.mjs y de pre-tool.mjs coinciden', () => {
  const sacar = (ruta, nombre) => {
    const txt = readFileSync(ruta, 'utf8');
    const m = new RegExp(`const ${nombre} = \\[([\\s\\S]*?)\\];`).exec(txt);
    return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
  };
  const raiz = join(HOOKS, '..');
  assert.deepEqual(sacar(join(raiz, 'lib', 'prod.mjs'), 'MCP_PROD'), sacar(join(raiz, 'hooks', 'pre-tool.mjs'), 'MCP_CRITICAS'));
});

// ---------------------------------------------------------------------------
// Ronda de re-revisión: push solo, en el repo del proyecto y sin auto-merge
// ---------------------------------------------------------------------------

const PUSH_SOLO = /Corré el push solo, en su propio comando, para que la compuerta compare lo que se publica\./;

test('R1: un git que mueve HEAD o ramas antes del push en la misma línea → deny; lo de sólo lectura pasa', async () => {
  const r = repoConOk();
  try {
    reanclar(r.raiz);
    const mal = [
      'git pull --rebase origin main && git push origin HEAD:main',
      'git checkout rq/OTRO && git push origin HEAD:main',
      'git switch rq/OTRO; git push origin HEAD:main',
      'git merge rq/OTRO && git push origin HEAD:main',
      'git cherry-pick abc && git push origin HEAD:main',
      'git reset --hard rq/OTRO && git push origin HEAD:main',
      'git rebase main && git push origin HEAD:main',
      'git revert HEAD && git push origin HEAD:main',
      'git commit -m x && git push origin HEAD:main',
      'git am p.patch && git push origin HEAD:main',
      'git stash pop && git push origin HEAD:main',
      'git branch -f rq/X-1 rq/OTRO && git push origin rq/X-1:main',
      'git branch -M otro && git push origin HEAD:main',
      'git update-ref refs/heads/rq/X-1 abc && git push origin rq/X-1:main',
      'git worktree add ../w && git push origin HEAD:main',
      'git tag -f v1 && git push origin HEAD:main',
      'git fetch origin rq/OTRO:rq/X-1 && git push origin HEAD:main',
      'bash -c "git pull && git push origin HEAD:main"',
    ];
    for (const c of mal) assert.match((await ev(bash(r.raiz, c)))?.deny ?? '', PUSH_SOLO, c);
    const bien = [
      'git status && git push origin HEAD:main',
      'git fetch && git push origin HEAD:main',
      'git fetch origin main && git push origin HEAD:main',
      'git log --oneline -3; git diff; git push origin HEAD:main',
      'git stash list && git push origin HEAD:main',
      'git push origin HEAD:main && git pull',
    ];
    for (const c of bien) assert.equal(await ev(bash(r.raiz, c)), null, c);
    // el merge de un PR también
    const head = git(r.raiz, 'rev-parse', 'HEAD');
    const d = await ev(bash(r.raiz, 'git pull && gh pr merge 5'), { headDePr: () => head });
    assert.match(d.deny, PUSH_SOLO);
  } finally { r.limpiar(); }
});

test('R2: publicar desde un repo que no es del proyecto se deniega', async () => {
  const r = repoConOk();
  const otro = repoTemporal({ proyecto: { id: 'otro' } });
  try {
    reanclar(r.raiz);
    // el repo ajeno tiene su propio proyecto: se evalúa con el suyo (sin OK)
    assert.match((await ev(bash(r.raiz, `git -C "${otro.raiz}" push origin HEAD:main`))).deny, /PROD sin OK/);
    // un repo sin proyecto dev-lite propio cae en el del cwd, pero HEAD no es el del RQ
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const suelto = mkdtempSync(join(tmpdir(), 'dl-suelto-'));
    git(suelto, 'init', '-q', '-b', 'main');
    const d = await ev(bash(r.raiz, `git -C "${suelto}" push origin HEAD:main`));
    assert.match(d.deny, NO_APROBADO);
    assert.equal(await ev(bash(r.raiz, 'git push origin HEAD:main')), null);
    assert.equal(await ev(bash(r.raiz, `git -C "${r.raiz}" push origin HEAD:main`)), null);
  } finally { otro.limpiar(); r.limpiar(); }
});

test('R3: gh pr merge --auto exige --match-head-commit con el commit aprobado', async () => {
  const r = repoConOk();
  try {
    reanclar(r.raiz);
    const aprobado = git(r.raiz, 'rev-parse', 'HEAD');
    const deps = { headDePr: () => aprobado };
    assert.equal(await ev(bash(r.raiz, 'gh pr merge 5 --squash'), deps), null);
    for (const c of ['gh pr merge 5 --auto', 'gh pr merge 5 --auto --squash', `gh pr merge 5 --auto --match-head-commit ${'a'.repeat(40)}`]) {
      assert.match((await ev(bash(r.raiz, c), deps))?.deny ?? '', /--auto[\s\S]*--match-head-commit/, c);
    }
    assert.equal(await ev(bash(r.raiz, `gh pr merge 5 --auto --match-head-commit ${aprobado}`), deps), null);
    assert.equal(await ev(bash(r.raiz, `gh pr merge 5 --auto --match-head-commit=${aprobado}`), deps), null);
    // el equivalente por API con auto-merge ya no se puede resolver: deny
    assert.match((await ev(bash(r.raiz, 'gh api graphql -f query="mutation { enablePullRequestAutoMerge(input:{pullRequestId:1}) { clientMutationId } }"'), deps)).deny, NO_APROBADO);
  } finally { r.limpiar(); }
});

// ---------------------------------------------------------------------------
// Segunda ronda de re-revisión
// ---------------------------------------------------------------------------

test('R4: gh pr merge --auto=<valor> cuenta como --auto', async () => {
  const r = repoConOk();
  try {
    reanclar(r.raiz);
    const aprobado = git(r.raiz, 'rev-parse', 'HEAD');
    const deps = { headDePr: () => aprobado };
    for (const c of ['gh pr merge 5 --auto=true', 'gh pr merge 5 --auto=1 --squash', 'gh pr merge --auto=false 5']) {
      assert.match((await ev(bash(r.raiz, c), deps))?.deny ?? '', /--auto[\s\S]*--match-head-commit/, c);
    }
    assert.equal(await ev(bash(r.raiz, `gh pr merge 5 --auto=true --match-head-commit ${aprobado}`), deps), null);
  } finally { r.limpiar(); }
});

test('R5: gh pr checkout, gh repo sync y git bisect mueven HEAD antes del push', async () => {
  const r = repoConOk();
  try {
    reanclar(r.raiz);
    for (const c of ['gh pr checkout 7 && git push origin HEAD:main', 'gh pr co 7; git push origin HEAD:main', 'gh repo sync && git push origin HEAD:main', 'git bisect start && git push origin HEAD:main', 'git bisect reset && git push origin HEAD:main', 'git bisect good && git push origin HEAD:main']) {
      assert.match((await ev(bash(r.raiz, c)))?.deny ?? '', PUSH_SOLO, c);
    }
    assert.equal(await ev(bash(r.raiz, 'gh pr view 7 && git push origin HEAD:main')), null);
  } finally { r.limpiar(); }
});

test('R6: un repo git anidado dentro del proyecto no es el repo del proyecto', async () => {
  const r = repoConOk();
  try {
    reanclar(r.raiz);
    const sub = join(r.raiz, 'sub');
    mkdirSync(sub);
    git(sub, 'init', '-q', '-b', 'main');
    git(sub, 'config', 'user.email', 't@t.t');
    git(sub, 'config', 'user.name', 'T');
    git(sub, 'commit', '-q', '--allow-empty', '-m', 'x');
    for (const c of [`git -C "${sub}" push origin HEAD:main`, `cd "${sub}" && git push origin HEAD:main`]) {
      assert.match((await ev(bash(r.raiz, c)))?.deny ?? '', NO_APROBADO, c);
    }
    // una subcarpeta común del mismo repo sí es el repo del proyecto
    mkdirSync(join(r.raiz, 'carpeta'));
    assert.equal(await ev(bash(r.raiz, 'cd carpeta && git push origin HEAD:main')), null);
  } finally { r.limpiar(); }
});
