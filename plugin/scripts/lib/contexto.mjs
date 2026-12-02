// Texto de arranque de sesión: corto (≤ 1500 caracteres), una línea por dato.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cargarLineamientos, cargarProyecto } from './proyecto.mjs';
import { leerEstado, rqActivo } from './rq.mjs';
import { estadoEnCola, leerCola } from './cola.mjs';
import { pasadaVigente } from './seguridad.mjs';
import { completaVigente, e2eVigente } from './e2e.mjs';
import { lockNoche, lockTomado, VENCE_LOCK_NOCHE_MS } from './lock.mjs';
import { avisoAuditoria } from './auditoria.mjs';
import { estadoDocs, sistemaDiseno } from './docs.mjs';

export const MAX_CARACTERES = 1500;

// Cada línea es opcional: si su cálculo falla, se omite (o se muestra "no disponible") sin romper el arranque.
const intentar = (fn, alternativa = null) => {
  try {
    return fn();
  } catch {
    return alternativa;
  }
};

/** Qué le falta al RQ activo para PROD, en una línea. */
function lineaRq(raiz, proyecto, codigo) {
  return intentar(() => {
    const estado = leerEstado(raiz, codigo);
    const falta = [];
    if (!estado.ok_prod) falta.push('OK de PROD');
    if (!pasadaVigente(raiz, proyecto, estado).ok) falta.push('seguridad');
    if (!e2eVigente(raiz, estado).ok) falta.push('E2E');
    if (!completaVigente(raiz, estado).ok) falta.push('corrida completa');
    return `RQ ${codigo}: ${falta.length ? `falta ${falta.join(', ')}` : 'listo para PROD'}`;
  }, `RQ ${codigo}: estado no disponible`);
}

/** Primeras 5 líneas bajo `## Resumen` del informe más nuevo de docs/noche/AAAA-MM-DD.md. */
function resumenNoche(raiz) {
  return intentar(() => {
    const dir = join(raiz, 'docs', 'noche');
    if (!existsSync(dir)) return null;
    const informes = readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort();
    if (informes.length === 0) return null;
    const ultimo = informes[informes.length - 1];
    const lineas = readFileSync(join(dir, ultimo), 'utf8').replace(/^﻿/, '').split(/\r?\n/);
    const i = lineas.findIndex((l) => /^##\s+Resumen\s*$/i.test(l.trim()));
    if (i < 0) return null;
    const cuerpo = [];
    for (const l of lineas.slice(i + 1)) {
      if (/^#{1,6}\s/.test(l)) break;
      if (l.trim()) cuerpo.push(l.trim());
      if (cuerpo.length === 5) break;
    }
    return cuerpo.length ? `Última noche (${ultimo.slice(0, 10)}): ${cuerpo.join(' ')}` : null;
  });
}

/** Corta a `max` caracteres con "…"; no deja una mitad de par sustituto (emoji) al final. */
export function recortar(texto, max) {
  if (texto.length <= max) return texto;
  let fin = Math.max(0, max - 1);
  const c = texto.charCodeAt(fin - 1);
  if (c >= 0xd800 && c <= 0xdbff) fin -= 1;
  return `${texto.slice(0, fin)}…`;
}

/** Texto de arranque. `modeloSesion` es el modelo de la sesión principal (si se conoce). */
export function textoArranque(raiz, { modeloSesion } = {}) {
  const proyecto = cargarProyecto(raiz);
  const cabecera = recortar(`dev-lite · ${proyecto.id ?? 'sin id'}`, 80);

  const codigo = intentar(() => rqActivo(raiz));
  const rq = codigo ? recortar(lineaRq(raiz, proyecto, codigo), 200) : null;

  const cola = intentar(() => leerCola(raiz, proyecto).rq);
  let colaTxt = null;
  if (cola) {
    const cambiaron = cola.filter((i) => intentar(() => estadoEnCola(raiz, i)) === 'cambio-el-spec').length;
    colaTxt = `Cola nocturna: ${cola.length} en cola${cambiaron ? ` (${cambiaron} con el spec cambiado)` : ''}`;
  }

  const noche = resumenNoche(raiz);
  const areas = intentar(() => Object.keys(cargarLineamientos(raiz).areas ?? {}), []);
  const lin = areas.length ? recortar(`Lineamientos: ${areas.join(', ')}`, 200) : null;

  // Fomento de la base documental: no son avisos de seguridad, se pueden recortar.
  let docs = null;
  try {
    const faltan = estadoDocs(raiz, proyecto).filter((e) => !e.existe).map((e) => e.pieza);
    if (faltan.length) docs = `Docs: faltan ${faltan.join(', ')} (lite docs crear)`;
  } catch (e) {
    docs = `Docs: ${/^documentacion\.repo/.test(e.message) ? 'documentacion.repo' : 'documentacion.rutas'} inválido (lite docs)`;
  }
  const diseno = intentar(() => sistemaDiseno(proyecto)) ? null : 'Sistema de diseño: sin enlazar (diseno.sistema o DEV_LITE_DISENO_URL)';

  // Los avisos de seguridad van siempre enteros: lo que se recorta es lo variable.
  const avisos = [];
  if (typeof modeloSesion === 'string' && modeloSesion.trim() && !/opus/i.test(modeloSesion)) {
    avisos.push('La sesión principal es el control: usá Opus.');
  }
  const lovable = intentar(() => avisoAuditoria(raiz, proyecto));
  if (lovable) avisos.push(lovable);
  if (intentar(() => lockTomado(lockNoche(proyecto.id), { vence: VENCE_LOCK_NOCHE_MS }))) {
    avisos.push('Noche en curso: no corras E2E ni cambies de rama en esta carpeta.');
  }

  const armar = (resumen, fomento = true) => [cabecera, rq, colaTxt, resumen, lin, ...(fomento ? [docs, diseno] : []), ...avisos].filter(Boolean).join('\n');
  let resumen = noche ? recortar(noche, 400) : null;
  let texto = armar(resumen);
  if (texto.length > MAX_CARACTERES && resumen) {
    // Primero se achica el resumen de la noche.
    resumen = recortar(resumen, Math.max(0, resumen.length - (texto.length - MAX_CARACTERES)));
    texto = armar(resumen.length > 1 ? resumen : null);
  }
  // Después se sueltan las dos líneas de fomento antes de cortar nada del resto.
  if (texto.length > MAX_CARACTERES) texto = armar(resumen && resumen.length > 1 ? resumen : null, false);
  return texto.length > MAX_CARACTERES ? recortar(texto, MAX_CARACTERES) : texto;
}

/** Modelo de la sesión: `model` de la entrada del hook (string u objeto) o ANTHROPIC_MODEL; null si no se sabe. */
export function modeloDeEntrada(entrada, env = process.env) {
  const m = entrada?.model;
  const de = typeof m === 'string' ? m : m && typeof m === 'object' ? m.id ?? m.display_name : null;
  const valor = (typeof de === 'string' && de.trim()) || (typeof env.ANTHROPIC_MODEL === 'string' && env.ANTHROPIC_MODEL.trim()) || null;
  return valor || null;
}
