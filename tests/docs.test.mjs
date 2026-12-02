import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import yaml from '../plugin/scripts/vendor/js-yaml.mjs';
import { repoTemporal } from './helpers.mjs';
import { PIEZAS, crearDocs, estadoDocs, rutasDocs, sistemaDiseno } from '../plugin/scripts/lib/docs.mjs';
import { COLUMNAS } from '../plugin/scripts/lib/backlog.mjs';
import { textoArranque, MAX_CARACTERES } from '../plugin/scripts/lib/contexto.mjs';
import cliDocs from '../plugin/scripts/lib/cli/docs.mjs';
import cliLin from '../plugin/scripts/lib/cli/lineamientos.mjs';
import { cargarLineamientos } from '../plugin/scripts/lib/proyecto.mjs';

const aqui = dirname(fileURLToPath(import.meta.url));
const lite = join(aqui, '..', 'plugin', 'scripts', 'lite.mjs');
const carpeta = (p = 'dev-lite-docs-') => realpathSync(mkdtempSync(join(tmpdir(), p)));
const capturar = () => {
  const lineas = [];
  return { lineas, io: { log: (t) => lineas.push(t) } };
};

test('sin documentacion usa los defaults', () => {
  const { base, rutas } = rutasDocs('/x/repo', {});
  assert.ok(base.endsWith('repo'));
  assert.deepEqual(rutas, {
    backlog: 'docs/backlog.md',
    changelog: 'docs/log/changelog/',
    negocio: 'docs/negocio/reglas.md',
    arq: 'docs/arq/',
    ui_ux: 'docs/estandares/ui-ux.md',
  });
  assert.deepEqual(PIEZAS, ['backlog', 'changelog', 'negocio', 'arq', 'ui_ux']);
});

test('documentacion.repo a otra carpeta: las rutas quedan bajo esa carpeta; inexistente es error', () => {
  const otra = carpeta();
  const r = repoTemporal();
  try {
    const { base } = rutasDocs(r.raiz, { documentacion: { repo: otra } });
    assert.equal(base, otra);
    crearDocs(r.raiz, { documentacion: { repo: otra } });
    assert.ok(existsSync(join(otra, 'docs', 'backlog.md')));
    assert.ok(!existsSync(join(r.raiz, 'docs', 'backlog.md')));
    assert.throws(() => rutasDocs(r.raiz, { documentacion: { repo: join(otra, 'no-existe') } }), /documentacion\.repo no existe/);
  } finally {
    rmSync(otra, { recursive: true, force: true });
    r.limpiar();
  }
});

test('crearDocs crea las 5 piezas, no pisa y una segunda vez no crea nada', () => {
  const r = repoTemporal();
  try {
    const p = {};
    assert.equal(estadoDocs(r.raiz, p).filter((e) => e.existe).length, 0);
    const creadas = crearDocs(r.raiz, p);
    assert.equal(creadas.length, 5);
    for (const f of ['docs/backlog.md', 'docs/negocio/reglas.md', 'docs/arq/README.md', 'docs/estandares/ui-ux.md', 'docs/log/changelog/.gitkeep']) {
      assert.ok(existsSync(join(r.raiz, f)), f);
    }
    writeFileSync(join(r.raiz, 'docs/negocio/reglas.md'), 'editado');
    assert.deepEqual(crearDocs(r.raiz, p), []);
    assert.equal(readFileSync(join(r.raiz, 'docs/negocio/reglas.md'), 'utf8'), 'editado');
    // Una pieza de carpeta existe si la carpeta existe: tras crear, todo ✓ y el arranque no pide docs.
    assert.ok(estadoDocs(r.raiz, p).every((e) => e.existe));
    assert.ok(!textoArranque(r.raiz).includes('Docs:'));
  } finally { r.limpiar(); }
});

test('la plantilla del backlog tiene las columnas que lee backlog.mjs', () => {
  const t = readFileSync(join(aqui, '..', 'plugin', 'plantilla', 'docs', 'backlog.md'), 'utf8');
  assert.ok(t.includes(`| ${COLUMNAS.join(' | ')} |`));
});

test('una ruta con .. o absoluta es error y no escribe fuera de base', () => {
  const r = repoTemporal();
  try {
    assert.throws(() => rutasDocs(r.raiz, { documentacion: { rutas: { negocio: '../fuera/reglas.md' } } }), /sin "\.\."/);
    assert.throws(() => crearDocs(r.raiz, { documentacion: { rutas: { arq: 'docs/../../x/' } } }), /ruta relativa/);
    assert.throws(() => rutasDocs(r.raiz, { documentacion: { rutas: { backlog: join(r.raiz, 'b.md') } } }), /ruta relativa/);
    const ok = rutasDocs(r.raiz, { documentacion: { rutas: { negocio: 'otro/negocio.md' } } });
    assert.equal(ok.rutas.negocio, 'otro/negocio.md');
  } finally { r.limpiar(); }
});

test('sistemaDiseno: proyecto, variable de entorno y http es null', () => {
  assert.equal(sistemaDiseno({ diseno: { sistema: 'https://claude.ai/x' } }, {}), 'https://claude.ai/x');
  assert.equal(sistemaDiseno({}, { DEV_LITE_DISENO_URL: 'https://claude.ai/y' }), 'https://claude.ai/y');
  assert.equal(sistemaDiseno({ diseno: { sistema: 'http://claude.ai/x' } }, {}), null);
  assert.equal(sistemaDiseno({}, { DEV_LITE_DISENO_URL: 'ftp://a' }), null);
  assert.equal(sistemaDiseno({}, {}), null);
  assert.equal(sistemaDiseno({ diseno: { sistema: '' } }, {}), null);
});

test('lite docs lista ✓/✗ y el sistema de diseño; docs crear crea lo que falta', async () => {
  const r = repoTemporal({ archivos: { 'docs/backlog.md': '# b\n' } });
  try {
    const c = capturar();
    await cliDocs([], { raiz: r.raiz, proyecto: {}, io: c.io });
    assert.equal(c.lineas[0], '✓ backlog · docs/backlog.md');
    assert.ok(c.lineas.includes('✗ negocio · docs/negocio/reglas.md'));
    assert.ok(c.lineas.at(-1).startsWith('Sistema de diseño: '));
    const d = capturar();
    await cliDocs(['crear', 'negocio'], { raiz: r.raiz, proyecto: {}, io: d.io });
    assert.deepEqual(d.lineas, ['Creé docs/negocio/reglas.md']);
    await assert.rejects(() => cliDocs(['crear', 'nada'], { raiz: r.raiz, proyecto: {}, io: d.io }), /Pieza desconocida/);
  } finally { r.limpiar(); }
});

test('lite docs por la CLI de verdad', () => {
  const r = repoTemporal();
  try {
    const out = spawnSync(process.execPath, [lite, 'docs'], { cwd: r.raiz, encoding: 'utf8', env: { ...process.env, DEV_LITE_DISENO_URL: '' } });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /✗ backlog · docs\/backlog\.md/);
    assert.match(out.stdout, /Sistema de diseño: sin enlazar/);
  } finally { r.limpiar(); }
});

test('contexto: con piezas faltantes y sin link muestra las dos líneas y sigue en 1500', () => {
  const r = repoTemporal({ proyecto: { id: 'docs-demo' }, archivos: { 'docs/backlog.md': '# b\n', 'docs/negocio/reglas.md': '# n\n', 'docs/estandares/ui-ux.md': '# u\n' } });
  const antes = process.env.DEV_LITE_DISENO_URL;
  delete process.env.DEV_LITE_DISENO_URL;
  try {
    const t = textoArranque(r.raiz);
    assert.match(t, /Docs: faltan changelog, arq \(lite docs crear\)/);
    assert.match(t, /Sistema de diseño: sin enlazar \(diseno\.sistema o DEV_LITE_DISENO_URL\)/);
    assert.ok(t.length <= MAX_CARACTERES);
    process.env.DEV_LITE_DISENO_URL = 'https://claude.ai/d';
    assert.ok(!textoArranque(r.raiz).includes('Sistema de diseño'));
  } finally {
    if (antes === undefined) delete process.env.DEV_LITE_DISENO_URL; else process.env.DEV_LITE_DISENO_URL = antes;
    r.limpiar();
  }
});

test('contexto: sin faltantes no hay línea Docs; una config inválida no rompe el arranque', () => {
  const r = repoTemporal({ proyecto: { id: 'docs-ok' } });
  try {
    crearDocs(r.raiz, {});
    writeFileSync(join(r.raiz, 'docs/arq/0001-x.md'), '# x');
    writeFileSync(join(r.raiz, 'docs/log/changelog/2026-12.md'), '# x');
    assert.ok(!textoArranque(r.raiz).includes('Docs:'));
  } finally { r.limpiar(); }
  const m = repoTemporal({ proyecto: { id: 'docs-mal', documentacion: { rutas: { arq: '../x' } } } });
  try {
    assert.ok(textoArranque(m.raiz).includes("Docs: documentacion.rutas inválido (lite docs)"));
  } finally { m.limpiar(); }
});

test('contexto: el recorte nunca saca los avisos de seguridad', () => {
  const r = repoTemporal({ proyecto: { id: 'docs-largo', documentacion: { rutas: {} } } });
  try {
    const t = textoArranque(r.raiz, { modeloSesion: 'claude-sonnet-5-5' });
    assert.match(t, /usá Opus/);
    assert.ok(t.length <= MAX_CARACTERES);
  } finally { r.limpiar(); }
});

test('lite init arma lineamientos.yml con las rutas por defecto y la plantilla trae documentacion y diseno', () => {
  const d = carpeta('dev-lite-docsinit-');
  spawnSync('git', ['init', '-q'], { cwd: d });
  try {
    const out = spawnSync(process.execPath, [lite, 'init'], { cwd: d, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(d) } });
    assert.equal(out.status, 0, out.stderr);
    const lin = yaml.load(readFileSync(join(d, '.dev-fullflow', 'lineamientos.yml'), 'utf8'));
    assert.deepEqual(lin.areas.negocio.docs, ['docs/negocio/reglas.md', 'docs/arq/']);
    assert.deepEqual(lin.areas.ui.docs, ['docs/estandares/ui-ux.md']);
    assert.deepEqual(lin.areas.ux.docs, ['docs/estandares/ui-ux.md']);
    assert.deepEqual(lin.areas.backend.docs, ['docs/arq/']);
    const p = readFileSync(join(d, '.dev-fullflow', 'proyecto.yml'), 'utf8');
    for (const k of ['documentacion', 'repo', 'rutas', 'backlog', 'changelog', 'negocio', 'arq', 'ui_ux', 'diseno', 'sistema']) {
      assert.match(p, new RegExp(String.raw`^#\s*-?\s*${k}:`, 'm'), k);
    }
    assert.match(p, /DEV_LITE_DISENO_URL/);
    // Sigue siendo un yml sin datos activos.
    assert.equal((yaml.load(p) ?? {}).documentacion, undefined);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('lite lineamientos suma el link del sistema de diseño a ui y ux', async () => {
  const r = repoTemporal({ proyecto: { id: 'lin', diseno: { sistema: 'https://claude.ai/design/abc' } } });
  try {
    writeFileSync(join(r.raiz, '.dev-fullflow', 'lineamientos.yml'), yaml.dump({
      areas: {
        ui: { docs: ['docs/estandares/ui-ux.md'], rutas: ['src/pages/**'], roles: ['disenador'] },
        ux: { docs: ['docs/estandares/ui-ux.md'], rutas: ['src/pages/**'], roles: ['disenador'] },
        backend: { docs: ['docs/arq/'], rutas: [], roles: ['disenador'] },
      },
    }));
    const c = capturar();
    await cliLin(['--rol', 'disenador', '--archivos', 'src/pages/A.tsx'], { raiz: r.raiz, proyecto: { diseno: { sistema: 'https://claude.ai/design/abc' } }, io: c.io });
    assert.equal(c.lineas.length, 3);
    for (const l of c.lineas.filter((x) => /^(ui|ux):/.test(x))) assert.match(l, /https:\/\/claude\.ai\/design\/abc/);
    assert.ok(!c.lineas.find((x) => x.startsWith('backend:')).includes('claude.ai'));
    // Sin pasar proyecto, lo lee del repo.
    const d = capturar();
    await cliLin(['--rol', 'disenador'], { raiz: r.raiz, io: d.io });
    assert.equal(d.lineas.filter((l) => l.includes('https://claude.ai/design/abc')).length, 2);
    assert.ok(cargarLineamientos(r.raiz).areas.ui.docs.length === 1, 'el yml no se modifica');
  } finally { r.limpiar(); }
});

test('SKILL del ciclo menciona sistema de diseño, lite docs y la actualización al cerrar', () => {
  const t = readFileSync(join(aqui, '..', 'plugin', 'skills', 'ciclo', 'SKILL.md'), 'utf8');
  for (const s of ['diseno.sistema', 'DEV_LITE_DISENO_URL', 'lite docs']) assert.ok(t.includes(s), s);
  assert.ok(t.length <= 8000, `mide ${t.length}`);
});

test('lite.mjs lista docs en el uso', () => {
  const out = spawnSync(process.execPath, [lite], { encoding: 'utf8' });
  assert.match(out.stdout, /docs/);
});

test('contexto: documentacion.repo inválido se muestra en vez de callarse', () => {
  const r = repoTemporal({ proyecto: { id: 'docs-repo', documentacion: { repo: 'no/existe/nunca' } } });
  try {
    assert.ok(textoArranque(r.raiz).includes("Docs: documentacion.repo inválido (lite docs)"));
  } finally { r.limpiar(); }
});

test('sistemaDiseno rechaza caracteres de control y valores que no son URL https', () => {
  assert.equal(sistemaDiseno({ diseno: { sistema: 'https://x[2J' } }, {}), null);
  assert.equal(sistemaDiseno({ diseno: { sistema: 'https://x/a b' } }, {}), null);
  assert.equal(sistemaDiseno({ diseno: { sistema: 'https://' } }, {}), null);
  assert.equal(sistemaDiseno({ diseno: { sistema: 'https://claude.ai/a?b=1' } }, {}), 'https://claude.ai/a?b=1');
});

test('crearDocs no escribe a través de una junction/symlink que sale de base ni de un enlace roto', () => {
  const r = repoTemporal();
  const fuera = carpeta('dev-lite-fuera-');
  try {
    let ok = true;
    try {
      symlinkSync(fuera, join(r.raiz, 'docs'), 'junction');
    } catch (e) {
      if (e.code === 'EPERM' || e.code === 'EACCES') ok = false; else throw e;
    }
    if (ok) {
      assert.throws(() => crearDocs(r.raiz, {}), /sale de .* por un enlace/);
      assert.equal(existsSync(join(fuera, 'backlog.md')), false);
      assert.equal(existsSync(join(fuera, 'negocio')), false);
    }
    // Enlace roto en el destino: no se escribe a través de él.
    const b = repoTemporal({ proyecto: { documentacion: { rutas: { backlog: 'b.md' } } } });
    try {
      symlinkSync(join(fuera, 'nuevo.md'), join(b.raiz, 'b.md'), 'file');
      crearDocs(b.raiz, { documentacion: { rutas: { backlog: 'b.md' } } }, ['backlog']);
      assert.equal(existsSync(join(fuera, 'nuevo.md')), false);
    } catch (e) {
      if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
    } finally { b.limpiar(); }
  } finally {
    rmSync(fuera, { recursive: true, force: true });
    r.limpiar();
  }
});
