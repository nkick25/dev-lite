// lite init: copia la plantilla de .dev-fullflow/ al repo. Si ya existe, sólo agrega lineamientos.yml si falta.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const plantilla = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'plantilla', '.dev-fullflow');

export default async function init(_args, { raiz: cwd, io }) {
  // Siempre en la raíz del repo, aunque se corra desde una subcarpeta (así no queda un .dev-fullflow/ anidado).
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' });
  if (r.status !== 0 || !r.stdout.trim()) throw new Error('lite init tiene que correr dentro de un repo git: hacé git init (o entrá a la carpeta del repo) y probá de nuevo.');
  const raiz = r.stdout.trim();
  const destino = join(raiz, '.dev-fullflow');
  if (!existsSync(destino)) {
    cpSync(plantilla, destino, { recursive: true });
    io?.log?.('Creé .dev-fullflow/ (proyecto.yml, reglas.md, lineamientos.yml). Completá proyecto.yml con los datos del proyecto. Con `lite docs crear` armás la base documental (backlog, changelog, reglas de negocio, arquitectura, UI/UX).');
    return;
  }
  const lin = join(destino, 'lineamientos.yml');
  if (existsSync(lin)) {
    io?.log?.('.dev-fullflow/ ya existe y tiene lineamientos.yml: no cambié nada.');
    return;
  }
  mkdirSync(destino, { recursive: true });
  cpSync(join(plantilla, 'lineamientos.yml'), lin);
  io?.log?.('.dev-fullflow/ ya existía: sólo agregué lineamientos.yml.');
}
