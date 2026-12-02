// Cola nocturna: docs/noche/cola.yml del repo. Cada RQ encolado guarda el hash de su spec.md para que la noche
// no tome uno cuyo spec cambió después de encolarlo.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import yaml from '../vendor/js-yaml.mjs';
import { leerBacklog } from './backlog.mjs';
import { leerEstado } from './rq.mjs';

export const FIJOS_POR_DEFECTO = { suite_completa: 'diaria', seguridad_completa: 'semanal', auditoria: 'diaria' };
const CODIGO_VALIDO = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export const rutaCola = (raiz) => join(raiz, 'docs', 'noche', 'cola.yml');
const rutaSpec = (raiz, codigo) => join(raiz, 'docs', 'rq', codigo, 'spec.md');

export function validarCodigo(codigo) {
  if (!codigo || !CODIGO_VALIDO.test(codigo)) throw new Error(`Código inválido: "${codigo ?? ''}". Usá letras, números, - y _.`);
}

/** sha256 hex del spec.md (sin BOM, CRLF→LF para que autocrlf no lo cambie), o null si no hay spec. */
export function hashSpec(raiz, codigo) {
  validarCodigo(codigo);
  const ruta = rutaSpec(raiz, codigo);
  if (!existsSync(ruta)) return null;
  const texto = readFileSync(ruta, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  return createHash('sha256').update(texto).digest('hex');
}

// Un ítem escrito a mano es válido sólo con código válido, hash_spec presente (64 hex o null) y fecha parseable.
function itemValido(i) {
  if (!i || typeof i !== 'object' || Array.isArray(i)) return false;
  if (typeof i.codigo !== 'string' || !CODIGO_VALIDO.test(i.codigo)) return false;
  if (!('hash_spec' in i) || !(i.hash_spec === null || (typeof i.hash_spec === 'string' && /^[0-9a-f]{64}$/.test(i.hash_spec)))) return false;
  return (typeof i.agregado === 'string' || i.agregado instanceof Date) && !Number.isNaN(new Date(i.agregado).getTime());
}

/** Lee la cola ({ rq, fijos }); sin archivo, cola vacía con los fijos por defecto. Lo mal formado queda como ítem `invalido`. */
export function leerCola(raiz, proyecto) {
  const ruta = rutaCola(raiz);
  let datos = {};
  if (existsSync(ruta)) {
    try {
      datos = yaml.load(readFileSync(ruta, 'utf8')) ?? {};
    } catch (e) {
      throw new Error(`docs/noche/cola.yml está mal formado: ${e.message}`);
    }
    if (typeof datos !== 'object' || Array.isArray(datos)) throw new Error('docs/noche/cola.yml está mal formado: se esperaba un mapa con rq y fijos');
  }
  const rq = (Array.isArray(datos.rq) ? datos.rq : []).map((i) => (itemValido(i)
    ? i
    : { invalido: true, codigo: typeof i?.codigo === 'string' ? i.codigo : JSON.stringify(i), raw: i }));
  const objeto = (f) => f && typeof f === 'object' && !Array.isArray(f);
  const fijos = objeto(datos.fijos) ? datos.fijos : objeto(proyecto?.noche?.fijos) ? proyecto.noche.fijos : FIJOS_POR_DEFECTO;
  return { rq, fijos };
}

export function guardarCola(raiz, cola) {
  const ruta = rutaCola(raiz);
  mkdirSync(dirname(ruta), { recursive: true });
  // Los ítems inválidos vuelven tal cual estaban: guardar no los legitima.
  const salida = { ...cola, rq: cola.rq.map((i) => (i.invalido ? i.raw : i)) };
  writeFileSync(ruta, yaml.dump(JSON.parse(JSON.stringify(salida))));
}

/** 'invalido' si el ítem está mal formado; 'cerrado' si la fila está Hecho o el estado tiene `cerrado`; 'cambio-el-spec' si el spec no es el aprobado; si no 'listo'. */
export function estadoEnCola(raiz, item) {
  if (item.invalido) return 'invalido';
  const fila = leerBacklog(raiz).find((f) => f['Código'] === item.codigo);
  let cerrado = /^hecho/i.test(String(fila?.Estado ?? '').trim());
  if (!cerrado) {
    try { cerrado = Boolean(leerEstado(raiz, item.codigo).cerrado); } catch { /* sin estado: no está cerrado */ }
  }
  if (cerrado) return 'cerrado';
  // Sin hash (encolado sin spec) y con spec ahora: ese spec nunca fue aprobado.
  if (hashSpec(raiz, item.codigo) !== item.hash_spec) return 'cambio-el-spec';
  return 'listo';
}
