// Ayudas de test: repos git temporales con .dev-fullflow/proyecto.yml y un remoto bare con rama main.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import yaml from '../plugin/scripts/vendor/js-yaml.mjs';

export const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/**
 * Crea un repo temporal bajo os.tmpdir() con `.dev-fullflow/proyecto.yml`, un remoto bare con rama `main`
 * y el commit inicial pusheado. `archivos` = { 'ruta/rel': 'contenido' }; `commits` = [{ mensaje, archivos }].
 * Devuelve { raiz, remoto, limpiar }.
 */
export function repoTemporal({ proyecto = { id: 'demo' }, archivos = {}, commits = [] } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dev-lite-test-')));
  const raiz = join(base, 'repo');
  const remoto = join(base, 'remoto.git');
  mkdirSync(raiz);
  git(base, 'init', '--bare', '-b', 'main', remoto);
  git(raiz, 'init', '-b', 'main');
  git(raiz, 'config', 'user.email', 't@t.t');
  git(raiz, 'config', 'user.name', 'Test');
  git(raiz, 'config', 'commit.gpgsign', 'false');
  git(raiz, 'remote', 'add', 'origin', remoto);
  const escribir = (a) => {
    for (const [rel, txt] of Object.entries(a)) {
      const p = join(raiz, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, txt);
    }
  };
  escribir({ '.dev-fullflow/proyecto.yml': yaml.dump(proyecto), ...archivos });
  git(raiz, 'add', '-A');
  git(raiz, 'commit', '-m', 'inicial');
  git(raiz, 'push', '-u', 'origin', 'main');
  for (const c of commits) {
    escribir(c.archivos ?? {});
    git(raiz, 'add', '-A');
    git(raiz, 'commit', '-m', c.mensaje ?? 'commit');
  }
  return { raiz, remoto, limpiar: () => rmSync(base, { recursive: true, force: true }) };
}
