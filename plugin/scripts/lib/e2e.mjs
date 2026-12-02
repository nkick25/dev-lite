// E2E del RQ y corrida completa nocturna: vigencia de lo registrado y clasificación de los rojos.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import yaml from '../vendor/js-yaml.mjs';
import { git, rutasDelRq, soloDocsDelRq, pendientesFueraDelRq } from './rq.mjs';
import { cargarProyecto } from './proyecto.mjs';

export const RUTA_COMPLETA = join('docs', 'noche', 'ultima-completa.yml');
export const VENCE_COMPLETA_MS = 36 * 60 * 60 * 1000;
/** Código de salida con el que el comando E2E avisa "el entorno no está listo" (no es un rojo del código). */
export const SALIDA_ENTORNO = 78;

const esSpec = (r) => /(^|\/)e2e\//.test(r) || /\.spec\.[^/]+$/.test(r);

/** Specs E2E del diff del RQ (commiteado y pendiente): lo de `e2e/**` o `*.spec.*`. */
export const specsDelDiff = (raiz, estado) => rutasDelRq(raiz, estado).filter(esSpec);

const SPEC_VALIDO = /^[A-Za-z0-9_./@+][A-Za-z0-9 _./@+-]*$/;
const SHA = /^[0-9a-f]{40}$/;

/** Rechaza specs con caracteres que el shell interpretaría (el comando corre con shell). */
export function validarSpecs(specs) {
  for (const s of specs) {
    if (typeof s !== 'string' || !SPEC_VALIDO.test(s)) {
      throw new Error('Spec inválido "' + s + '": sólo se aceptan letras, números, espacio y _ . / @ + - (sin $ `` % " \' ! & | < > ^ ; ni guion inicial).');
    }
  }
}

const comillas = (s) => '"' + s + '"';

/** Reemplaza `{specs}` por los specs entre comillas separados por espacio (sin specs: nada). */
export function comandoConSpecs(comando, specs) {
  validarSpecs(specs);
  return String(comando).replace(/\{specs\}/g, specs.map(comillas).join(' ')).replace(/\s+$/, '');
}

/** Corre un comando de shell del proyecto en su raíz. Devuelve { status, salida }. */
export function correrComando(raiz, comando, env = {}) {
  const r = spawnSync(comando, { shell: true, cwd: raiz, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...env } });
  return { status: r.status ?? 1, salida: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}` };
}

/** Variables del comando E2E si el proyecto declara `tests.e2e_url`. */
export const entornoE2e = (proyecto) => (proyecto?.tests?.e2e_url ? { E2E_URL: String(proyecto.tests.e2e_url), BASE_URL: String(proyecto.tests.e2e_url) } : {});

/** El E2E del RQ está vigente si dio ok sobre el HEAD actual. */
export function e2eVigente(raiz, estado) {
  const e = estado?.e2e;
  if (!e) return { ok: false, motivo: 'no hay E2E registrado' };
  if (e.ok !== true) return { ok: false, motivo: 'el último E2E dio rojo' };
  if (typeof e.commit !== 'string' || !SHA.test(e.commit)) return { ok: false, motivo: 'el commit del E2E registrado no es un SHA completo' };
  if (e.limpio !== true) return { ok: false, motivo: 'el E2E se corrió con cambios sin commitear' };
  if (e.commit !== git(raiz, 'rev-parse', 'HEAD') && !soloDocsDelRq(raiz, e.commit, estado.codigo)) return { ok: false, motivo: 'el E2E es de otro commit' };
  if (pendientesFueraDelRq(raiz, estado.codigo).length > 0) return { ok: false, motivo: 'hay cambios sin commitear después del E2E' };
  return { ok: true };
}

const leerYaml = (texto) => { try { return yaml.load(texto) ?? null; } catch { return null; } };

const RAMA_SEGURA = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;

/** Ramas donde se busca la corrida completa: main y las ramas de PROD del proyecto (ramas_prod global y de cada repo). */
export function ramasDeCompleta(proyecto) {
  const lista = (x) => (Array.isArray(x) ? x : []);
  const declaradas = [...lista(proyecto?.ramas_prod), ...lista(proyecto?.repos).flatMap((r) => (r && typeof r === 'object' ? lista(r.ramas_prod) : []))];
  return [...new Set(['main', ...declaradas.filter((r) => typeof r === 'string' && RAMA_SEGURA.test(r) && !r.includes('..'))])];
}

const proyectoDe = (raiz) => {
  try { return cargarProyecto(raiz); } catch { return {}; }
};

/**
 * La corrida completa más reciente (por fecha) entre el árbol de trabajo y las ramas de PROD (main y las de ramas_prod),
 * locales y de origin (lo que falte se salta). Un registro con la fecha ilegible cuenta como el más reciente: así pesa
 * como rojo (completaVigente lo rechaza) en vez de perder contra un ok viejo.
 */
export function leerCompleta(raiz, proyecto = proyectoDe(raiz)) {
  const ruta = join(raiz, RUTA_COMPLETA);
  const fuentes = [existsSync(ruta) ? leerYaml(readFileSync(ruta, 'utf8')) : null];
  for (const rama of ramasDeCompleta(proyecto)) {
    for (const ref of [rama, `origin/${rama}`]) {
      const r = spawnSync('git', ['show', ref + ':docs/noche/ultima-completa.yml'], { cwd: raiz, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      fuentes.push(r.status === 0 ? leerYaml(r.stdout) : null);
    }
  }
  const t = (c) => { const n = Date.parse(c?.fecha); return Number.isFinite(n) ? n : Infinity; };
  const nueva = (a, b) => (t(b) > t(a)) - (t(b) < t(a)); // sin restar: Infinity - Infinity es NaN
  return fuentes.filter((c) => c && typeof c === 'object').sort(nueva)[0] ?? null;
}

/** Corrida completa válida para PROD: ok, de menos de 36 h y su commit ancestro de la base del RQ. */
export function completaVigente(raiz, estado, ahora = new Date(), proyecto) {
  const c = leerCompleta(raiz, proyecto);
  if (!c) return { ok: false, motivo: 'no hay corrida completa registrada' };
  if (c.ok !== true) return { ok: false, motivo: 'la última corrida completa dio rojo' };
  const t = Date.parse(c.fecha);
  if (!Number.isFinite(t)) return { ok: false, motivo: 'la fecha de la corrida completa es ilegible' };
  if (t > ahora.getTime() + 5 * 60 * 1000) return { ok: false, motivo: 'la fecha de la corrida completa es futura' };
  if (ahora.getTime() - t >= VENCE_COMPLETA_MS) return { ok: false, motivo: 'la corrida completa tiene más de 36 h' };
  if (typeof c.commit !== 'string' || !SHA.test(c.commit) || !estado?.base) return { ok: false, motivo: 'falta el commit de la corrida o la base del RQ' };
  const r = spawnSync('git', ['merge-base', '--is-ancestor', c.commit, estado.base], { cwd: raiz, encoding: 'utf8' });
  if (r.status !== 0) return { ok: false, motivo: 'la corrida completa no es de un commit ancestro de la base del RQ' };
  return { ok: true };
}

/** Tests que fallaron según la salida de Playwright (`[chromium] › archivo:l:c › título`). [{ archivo, nombre }] */
export function rojosDePlaywright(salida) {
  const vistos = new Map();
  for (const linea of String(salida).split(/\r?\n/)) {
    const m = linea.match(/\[[^\]]+\]\s*›\s*([^›]+?):\d+:\d+\s*›\s*(.+?)\s*(?:─+|\(\d[\d.]*m?s\))?\s*$/);
    if (!m) continue;
    // sólo las líneas de fallo: `✘`, `1) [chromium]…` (las `✓`/`-` no cuentan)
    if (!/^\s*(?:✘|×|x\s|\d+\))/.test(linea) && !/^\s*\d+\s+\[/.test(linea)) continue;
    const archivo = m[1].trim().replace(/\\/g, '/');
    vistos.set(`${archivo} › ${m[2].trim()}`, archivo);
  }
  return [...vistos].map(([nombre, archivo]) => ({ archivo, nombre }));
}

/**
 * Clasifica los rojos de una suite. Heurística simple: salida 78 → todo `entorno`; si no, un test que también falló
 * en la corrida previa (mismo nombre) y cuyo spec no se tocó desde esa corrida es `entorno` (flaky o del ambiente);
 * lo demás es `codigo`. Sin nombres que parsear: un solo rojo `(sin detalle)` de clase `codigo`.
 * `previos` = rojos de la corrida anterior; `tocado(archivo)` dice si el spec cambió desde esa corrida.
 */
export function clasificarRojos({ suite, status, salida, previos = [], tocado = () => true }) {
  if (status === SALIDA_ENTORNO) return [{ suite, test: '(entorno no listo)', clase: 'entorno' }];
  const nombres = rojosDePlaywright(salida);
  if (nombres.length === 0) return [{ suite, test: '(sin detalle)', clase: 'codigo' }];
  const antes = new Set(previos.filter((p) => p.suite === suite).map((p) => p.test));
  return nombres.map(({ archivo, nombre }) => ({ suite, test: nombre, clase: antes.has(nombre) && !tocado(archivo) ? 'entorno' : 'codigo' }));
}
