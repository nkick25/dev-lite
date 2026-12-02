// Backlog del proyecto: tabla de docs/backlog.md del repo, una fila por RQ. Agnóstico: no hay copia central.

import fs from 'node:fs';
import path from 'node:path';
import { rutasDocs } from './docs.mjs';
import { cargarProyecto } from './proyecto.mjs';

export const COLUMNAS = ['Código', 'Tarea', 'Prioridad', 'Estado', 'Impacto', 'Link'];
const ENCABEZADO = `| ${COLUMNAS.join(' | ')} |`;
const SEPARADOR = `|${COLUMNAS.map(() => '---').join('|')}|`;

/**
 * Rango de un estado: 3 cerrado (Hecho, Descartado, Cerrado, sin "falta"), 2 en curso (o en revisión, en QA, desplegado) o hecho parcial ("Hecho … Falta:
 * …"), 1 el resto (Pendiente, Propuesta…), 0 vacío.
 */
export function rangoEstado(estado) {
  const e = String(estado ?? '').trim().toLowerCase();
  if (!e) return 0;
  if (/^(?:hecho|descartado|cerrado)/.test(e)) return /falta/.test(e) ? 2 : 3;
  if (/en curso|en revisi[oó]n|en qa|en pruebas|desplegad/.test(e)) return 2;
  return 1;
}

// Un | sin escapar en un valor que escribe la CLI pasa a / (no rompe la tabla); un \| ya escapado en el archivo se respeta.
const celda = (v) => String(v ?? '').replace(/(?<!\\)\|/g, '/').replace(/\s+/g, ' ').trim();
// Separador de tabla: sólo |, -, : y espacios (una fila cuyo código empieza con - no lo es).
const esSeparador = (l) => /^\|[\s|:-]*-[\s|:-]*$/.test(String(l ?? '').trim());
const esFila = (l) => /^\|/.test(l.trim()) && !esSeparador(l);

/** Celdas de una línea de tabla; un `\|` escapado es parte de la celda. */
function partir(linea) {
  return linea.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
}

/**
 * Índices de las filas de datos del backlog a partir de su encabezado `iEnc`. La tabla sigue hasta el final del archivo
 * o hasta que empieza OTRA tabla (una fila seguida de una línea separadora): líneas en blanco o texto entre grupos de
 * filas no la cortan (PLG-BKL2), y una tabla posterior con su propio encabezado (notas, glosario) no es backlog.
 */
function indicesDeFilas(lineas, iEnc) {
  const out = [];
  for (let i = iEnc + 1; i < lineas.length; i++) {
    if (!esFila(lineas[i])) continue;
    if (esSeparador(lineas[i + 1])) break;
    out.push(i);
  }
  return out;
}

/** Filas de un texto de backlog como objetos { Código, Tarea, ... } (sin el encabezado). */
export function parsearBacklog(texto) {
  const lineas = String(texto ?? '').split(/\r?\n/);
  const ini = lineas.findIndex(esFila);
  if (ini === -1) return [];
  const cols = partir(lineas[ini]);
  return indicesDeFilas(lineas, ini).map((k) => Object.fromEntries(partir(lineas[k]).map((v, i) => [cols[i] ?? COLUMNAS[i] ?? `c${i}`, v])));
}

// Texto del archivo (o uno nuevo con el encabezado) en líneas, con la tabla ubicada: { lineas, cols, filas: Map<código, índice> }.
function abrirTabla(archivo) {
  let texto;
  try {
    texto = fs.readFileSync(archivo, 'utf8');
  } catch {
    texto = `# Backlog\n\n${ENCABEZADO}\n${SEPARADOR}\n`;
  }
  const lineas = texto.replace(/\r\n/g, '\n').split('\n');
  const iEnc = lineas.findIndex(esFila);
  if (iEnc === -1) {
    while (lineas.length && lineas[lineas.length - 1] === '') lineas.pop();
    lineas.push('', ENCABEZADO, SEPARADOR);
    return abrirTabla.desde(lineas, lineas.length - 2);
  }
  return abrirTabla.desde(lineas, iEnc);
}
abrirTabla.desde = (lineas, iEnc) => {
  const cols = partir(lineas[iEnc]);
  const filas = new Map();
  // Las filas nuevas van al final del primer grupo contiguo; los códigos se buscan en todos los grupos de la tabla.
  let ultima = iEnc;
  // Mismo límite que indicesDeFilas: una fila seguida de un separador es el encabezado de otra tabla.
  while (ultima + 1 < lineas.length && /^\|/.test(lineas[ultima + 1].trim()) && !(esFila(lineas[ultima + 1]) && esSeparador(lineas[ultima + 2]))) ultima++;
  for (const i of indicesDeFilas(lineas, iEnc)) {
    const c = partir(lineas[i])[0];
    if (c && !filas.has(c)) filas.set(c, i);
  }
  return { lineas, cols, filas, ultima };
};


function guardar(archivo, lineas, original) {
  const texto = `${lineas.join('\n').replace(/\n*$/, '')}\n`;
  if (texto === original) return;
  fs.mkdirSync(path.dirname(archivo), { recursive: true });
  fs.writeFileSync(archivo, texto);
}

const leer = (archivo) => {
  try {
    return fs.readFileSync(archivo, 'utf8');
  } catch {
    return null;
  }
};

/**
 * Agrega o actualiza la fila de `codigo` en `archivo`: pisa sólo los campos que trae `campos` (una Tarea vacía no borra
 * la vigente) y deja el resto de la fila y del archivo igual. Devuelve 'agregada' | 'actualizada'.
 */
export function upsertEnArchivo(archivo, codigo, campos) {
  const original = leer(archivo);
  const t = abrirTabla(archivo);
  const i = t.filas.get(codigo);
  const previa = i === undefined ? {} : Object.fromEntries(partir(t.lineas[i]).map((v, k) => [t.cols[k] ?? `c${k}`, v]));
  const fila = { ...previa, Código: codigo };
  for (const [k, v] of Object.entries(campos ?? {})) if (v !== undefined && v !== null && String(v).trim() !== '') fila[k] = v;
  const extra = i === undefined ? [] : partir(t.lineas[i]).slice(t.cols.length);
  const linea = `| ${[...t.cols.map((c) => celda(fila[c])), ...extra].join(' | ')} |`;
  if (i !== undefined) t.lineas[i] = linea;
  else t.lineas.splice(t.ultima + 1, 0, linea);
  guardar(archivo, t.lineas, original);
  return i === undefined ? 'agregada' : 'actualizada';
}

/** Columnas del encabezado de la tabla del archivo (COLUMNAS si no existe o no tiene tabla). */
export function columnasDe(archivo) {
  return abrirTabla(archivo).cols;
}

// proyecto.yml del repo (vacío si no hay: los defaults de docs.mjs).
const proyectoDe = (raiz) => {
  try {
    return cargarProyecto(raiz);
  } catch {
    return {};
  }
};

/** Ruta del backlog: `documentacion.rutas.backlog` dentro de `documentacion.repo` (por defecto docs/backlog.md en el repo). */
export function rutaBacklog(raiz, proyecto = proyectoDe(raiz)) {
  const { base, rutas } = rutasDocs(raiz, proyecto);
  return path.join(base, rutas.backlog);
}

/** Filas del backlog del proyecto ([] si el archivo no existe). Una configuración de documentación inválida lanza. */
export function leerBacklog(raiz, proyecto) {
  const ruta = rutaBacklog(raiz, proyecto);
  try {
    return parsearBacklog(fs.readFileSync(ruta, 'utf8'));
  } catch {
    return [];
  }
}

/** Agrega o actualiza la fila de `codigo` en el backlog del proyecto; pisa sólo los campos que trae `campos`. */
export function upsertFila(raiz, codigo, campos, proyecto) {
  return upsertEnArchivo(rutaBacklog(raiz, proyecto), codigo, campos);
}
