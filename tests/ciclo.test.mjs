import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import yaml from '../plugin/scripts/vendor/js-yaml.mjs';

const aqui = dirname(fileURLToPath(import.meta.url));
const plugin = join(aqui, '..', 'plugin');
const lite = join(plugin, 'scripts', 'lite.mjs');
// GIT_CEILING_DIRECTORIES: que un git en una carpeta padre del temporal (p. ej. el home) no cuente como el repo de la prueba.
const correr = (cwd, ...args) => correrCon(cwd, dirname(cwd), ...args);
const correrCon = (cwd, techo, ...args) => spawnSync(process.execPath, [lite, ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: techo } });
const carpeta = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dev-lite-init-')));
  spawnSync('git', ['init', '-q'], { cwd: d });
  return d;
};

test('SKILL.md del ciclo: tamaño y contenido obligatorio', () => {
  const t = readFileSync(join(plugin, 'skills', 'ciclo', 'SKILL.md'), 'utf8');
  assert.ok(t.length <= 8000, `mide ${t.length}`);
  for (const s of ['Decisión asumida', 'Necesita tu respuesta', 'lite ok-prod', 'dev-lite:disenador', 'dev-lite:constructor', 'dev-lite:revisor', 'dev-lite:seguridad', 'dev-lite:tester', 'dev-lite:explorador', 'dev-lite:noche', 'lite cerrar', 'lite e2e']) {
    assert.ok(t.includes(s), `falta ${s}`);
  }
});

test('comando estado existe y corre lite estado', () => {
  const t = readFileSync(join(plugin, 'commands', 'estado.md'), 'utf8');
  assert.match(t, /lite\.mjs" estado|lite estado/);
});

test('lite init en un repo sin .dev-fullflow crea los tres archivos', () => {
  const d = carpeta();
  try {
    const r = correr(d, 'init');
    assert.equal(r.status, 0, r.stderr);
    for (const f of ['proyecto.yml', 'reglas.md', 'lineamientos.yml']) assert.ok(existsSync(join(d, '.dev-fullflow', f)), f);
    const p = yaml.load(readFileSync(join(d, '.dev-fullflow', 'proyecto.yml'), 'utf8')) ?? {};
    assert.equal(p.id, undefined, 'el esqueleto no trae datos de proyecto');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('lite init con proyecto.yml no lo pisa y agrega lineamientos.yml', () => {
  const d = carpeta();
  try {
    mkdirSync(join(d, '.dev-fullflow'));
    writeFileSync(join(d, '.dev-fullflow', 'proyecto.yml'), 'id: mio\n');
    const r = correr(d, 'init');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(d, '.dev-fullflow', 'proyecto.yml'), 'utf8'), 'id: mio\n');
    assert.ok(existsSync(join(d, '.dev-fullflow', 'lineamientos.yml')));
    assert.ok(!existsSync(join(d, '.dev-fullflow', 'reglas.md')));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('la plantilla de proyecto.yml menciona todas las claves que lee el plugin', () => {
  const t = readFileSync(join(plugin, 'plantilla', '.dev-fullflow', 'proyecto.yml'), 'utf8');
  for (const k of ['id', 'repos', 'push_prod', 'ramas_prod', 'supabase_refs', 'circuito_prod', 'sensible', 'rutas', 'unit', 'e2e', 'e2e_url', 'unit_completa', 'sql', 'modelos', 'max_rq', 'corte', 'fijos', 'preparar', 'copiar', 'agentes_externos', 'migraciones', 'necesita', 'motor']) {
    assert.match(t, new RegExp(String.raw`^#?\s*-?\s*${k}:`, 'm'), k);
  }
});

test('lite init desde una subcarpeta escribe en la raíz del repo y fuera de git se niega', () => {
  const d = carpeta();
  try {
    const sub = join(d, 'src', 'x');
    mkdirSync(sub, { recursive: true });
    const r = correrCon(sub, dirname(d), 'init');
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(d, '.dev-fullflow', 'proyecto.yml')));
    assert.ok(!existsSync(join(sub, '.dev-fullflow')));
  } finally { rmSync(d, { recursive: true, force: true }); }
  const fuera = realpathSync(mkdtempSync(join(tmpdir(), 'dev-lite-nogit-')));
  try {
    const r = correr(fuera, 'init');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /repo git/);
    assert.ok(!existsSync(join(fuera, '.dev-fullflow')));
  } finally { rmSync(fuera, { recursive: true, force: true }); }
});

test('I6: el README documenta las claves de proyecto.yml, la instalación y los límites; plugin.json trae autor y licencia', () => {
  const raizRepo = join(plugin, '..');
  const readme = readFileSync(join(raizRepo, 'README.md'), 'utf8');
  for (const k of ['id', 'repos[].nombre', 'push_prod', 'ramas_prod', 'supabase_refs', 'circuito_prod', 'sensible.rutas', 'tests.unit', 'tests.e2e', 'tests.e2e_url', 'tests.unit_completa', 'tests.sql', 'modelos', 'noche.max_rq', 'noche.corte', 'noche.fijos', 'noche.necesita', 'noche.preparar', 'noche.copiar', 'agentes_externos', 'datos.motor', 'datos.migraciones', 'documentacion.repo', 'documentacion.rutas', 'diseno.sistema']) {
    assert.ok(readme.includes('`' + k) || readme.includes(k), k);
  }
  for (const t of ['/plugin marketplace add nkick25/dev-lite', '/plugin install dev-lite@dev-lite', 'lite init', 'lite docs crear', 'lineamientos.yml', 'lite ok-prod', 'despues_de', 'ultima-completa.yml', 'estado.yml', '~/.claude/projects', 'gh $X', 'noche.copiar', 'UNLICENSED', 'todos los derechos reservados']) {
    assert.ok(readme.toLowerCase().includes(t.toLowerCase()), t);
  }
  const p = JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual(p.author, { name: 'Nico Lopez' });
  assert.equal(p.license, 'UNLICENSED');
  const m = JSON.parse(readFileSync(join(raizRepo, '.claude-plugin', 'marketplace.json'), 'utf8'));
  assert.ok(m.metadata.description.length > 10);
});
