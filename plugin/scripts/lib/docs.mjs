// Base documental del proyecto: dónde viven las piezas, cuáles faltan y cómo crearlas desde la plantilla.
// Se fomenta, no se exige: nada de esto bloquea. Agnóstico: todo sale de proyecto.yml y se escribe sólo bajo `base`.
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PIEZAS = ['backlog', 'changelog', 'negocio', 'arq', 'ui_ux'];

const DEFAULTS = {
  backlog: 'docs/backlog.md',
  changelog: 'docs/log/changelog/',
  negocio: 'docs/negocio/reglas.md',
  arq: 'docs/arq/',
  ui_ux: 'docs/estandares/ui-ux.md',
};
const ES_CARPETA = new Set(['changelog', 'arq']);
// Archivo de la plantilla que se copia al crear cada pieza (en carpetas, dentro de la carpeta).
const PLANTILLA = { backlog: 'backlog.md', negocio: 'negocio/reglas.md', arq: 'arq/README.md', ui_ux: 'estandares/ui-ux.md' };
const DESDE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plantilla', 'docs');

function validarRuta(pieza, ruta, base) {
  const partes = ruta.split(/[\\/]+/);
  if (isAbsolute(ruta) || /^[\\/]/.test(ruta) || /^[a-zA-Z]:/.test(ruta) || partes.includes('..')) {
    throw new Error(`documentacion.rutas.${pieza} tiene que ser una ruta relativa dentro de ${base} (sin ".." ni ruta absoluta): "${ruta}"`);
  }
  const rel = relative(base, resolve(base, ruta));
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`documentacion.rutas.${pieza} se sale de ${base}: "${ruta}"`);
  }
}

/** Carpeta base y rutas (relativas a `base`, con `/`) de cada pieza. Errores en castellano. */
export function rutasDocs(raiz, proyecto) {
  const doc = proyecto?.documentacion && typeof proyecto.documentacion === 'object' ? proyecto.documentacion : {};
  let base = raiz;
  if (typeof doc.repo === 'string' && doc.repo.trim()) {
    base = resolve(raiz, doc.repo.trim());
    if (!existsSync(base) || !statSync(base).isDirectory()) {
      throw new Error(`documentacion.repo no existe o no es una carpeta: ${base}`);
    }
  }
  const dadas = doc.rutas && typeof doc.rutas === 'object' ? doc.rutas : {};
  const rutas = {};
  for (const pieza of PIEZAS) {
    const v = typeof dadas[pieza] === 'string' && dadas[pieza].trim() ? dadas[pieza].trim() : DEFAULTS[pieza];
    validarRuta(pieza, v, base);
    rutas[pieza] = v.replace(/\\/g, '/');
  }
  return { base, rutas };
}

// Una pieza de carpeta (changelog, arq) existe si la carpeta existe.
const esCarpeta = (dir) => {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

// ¿Tiene la carpeta algún archivo además de .gitkeep? (para no pisar un arq con ADR propios con el README)
function carpetaConContenido(dir) {
  try {
    return readdirSync(dir).some((n) => n !== '.gitkeep');
  } catch {
    return false;
  }
}

/** Estado de cada pieza: `existe` y la ruta configurada. */
export function estadoDocs(raiz, proyecto) {
  const { base, rutas } = rutasDocs(raiz, proyecto);
  return PIEZAS.map((pieza) => {
    const abs = join(base, rutas[pieza]);
    const existe = ES_CARPETA.has(pieza) ? esCarpeta(abs) : existsSync(abs) && statSync(abs).isFile();
    return { pieza, ruta: rutas[pieza], existe };
  });
}

function existeEnlace(ruta) {
  try {
    lstatSync(ruta);
    return true;
  } catch {
    return false;
  }
}

// El ancestro más profundo que existe (enlaces incluidos), ya resuelto, tiene que quedar dentro de `base`.
function verificarDentro(base, destino) {
  const real = realpathSync(base);
  let dir = dirname(destino);
  while (!existeEnlace(dir) && dirname(dir) !== dir) dir = dirname(dir);
  let resuelto;
  try {
    resuelto = realpathSync(dir);
  } catch {
    throw new Error(`No escribo ${destino}: una carpeta del camino es un enlace roto.`);
  }
  const rel = relative(real, resuelto);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`No escribo ${destino}: el camino sale de ${base} por un enlace (junction o symlink).`);
  }
}

/** Crea las piezas que faltan (o las pedidas) desde la plantilla. Nunca pisa; devuelve las rutas creadas, relativas a `base`. */
export function crearDocs(raiz, proyecto, piezas) {
  const { base, rutas } = rutasDocs(raiz, proyecto);
  const pedidas = piezas && piezas.length ? piezas : estadoDocs(raiz, proyecto).filter((e) => !e.existe).map((e) => e.pieza);
  for (const p of pedidas) if (!PIEZAS.includes(p)) throw new Error(`Pieza desconocida: ${p}. Las piezas son ${PIEZAS.join(', ')}.`);
  const creadas = [];
  for (const pieza of new Set(pedidas)) {
    const ruta = rutas[pieza];
    const destino = ES_CARPETA.has(pieza) ? join(base, ruta, pieza === 'arq' ? 'README.md' : '.gitkeep') : join(base, ruta);
    if (existeEnlace(destino)) continue; // incluye un enlace roto: nunca se escribe a través de él
    verificarDentro(base, destino);
    // Una carpeta de ADR que ya tiene contenido propio no necesita el README de la plantilla.
    if (pieza === 'arq' && carpetaConContenido(join(base, ruta))) continue;
    mkdirSync(dirname(destino), { recursive: true });
    verificarDentro(base, destino);
    if (PLANTILLA[pieza]) copyFileSync(join(DESDE, PLANTILLA[pieza]), destino, constants.COPYFILE_EXCL);
    else writeFileSync(destino, '', { flag: 'wx' });
    creadas.push(relative(base, destino).replace(/\\/g, '/'));
  }
  return creadas;
}

/** Link https:// al sistema de diseño: `diseno.sistema` del proyecto o DEV_LITE_DISENO_URL; otro valor, null. */
export function sistemaDiseno(proyecto, env = process.env) {
  const delProyecto = typeof proyecto?.diseno?.sistema === 'string' ? proyecto.diseno.sistema.trim() : '';
  const delEntorno = typeof env?.DEV_LITE_DISENO_URL === 'string' ? env.DEV_LITE_DISENO_URL.trim() : '';
  const v = delProyecto || delEntorno;
  if (!v || /[\u0000-\u001f\u007f\s]/.test(v)) return null;
  try {
    return new URL(v).protocol === 'https:' ? v : null;
  } catch {
    return null;
  }
}
