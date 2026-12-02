// lite noche plan [--simular] | preparar <worktree> | informe --datos <json|ruta> [--simular] | lock tomar|soltar
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { informeNoche, planNoche, capacidades, prepararWorktree, validarWorktreeDeNoche } from '../noche.mjs';
import { randomUUID } from 'node:crypto';
import { intentarLock, lockNoche, lockTomado, soltarLock, VENCE_LOCK_NOCHE_MS } from '../lock.mjs';
import { parsearArgs } from './args.mjs';

const USO = 'Uso: lite noche plan [--simular] | preparar <worktree> | informe --datos <json|ruta> [--simular] | lock tomar | lock soltar --token <t> [--forzar]';

/** Suelta el lock sólo con el token con que se tomó; --forzar sirve únicamente para un lock vencido. */
function soltar(archivo, opciones, io) {
  let datos;
  try {
    datos = JSON.parse(readFileSync(archivo, 'utf8'));
  } catch (e) {
    if (e?.code === 'ENOENT') { io?.log?.('No hay lock de la noche tomado.'); return; }
    datos = null; // ilegible: sólo se saca con --forzar y vencido
  }
  if (datos?.token && opciones.token === datos.token) {
    soltarLock(archivo, { forzar: true });
    io?.log?.('Lock de la noche suelto.');
  } else if (opciones.forzar && !lockTomado(archivo, { vence: VENCE_LOCK_NOCHE_MS })) {
    soltarLock(archivo, { forzar: true });
    io?.log?.('Lock vencido de la noche limpiado.');
  } else if (opciones.forzar) {
    throw new Error('El lock de la noche sigue vigente: --forzar sólo sirve con un lock vencido. Soltalo con el --token que dio lock tomar.');
  } else {
    throw new Error('Ese token no es del lock de la noche (o falta --token): no lo suelto, es de otra corrida.');
  }
}

/** `--datos` es un JSON en línea o la ruta de un archivo JSON. */
function leerDatos(valor) {
  if (typeof valor !== 'string' || !valor) throw new Error('Falta --datos <json|ruta> con los datos del informe.');
  let texto = valor;
  if (!valor.trimStart().startsWith('{')) {
    if (!existsSync(valor)) throw new Error(`--datos no es un JSON ni un archivo que exista: ${valor}`);
    texto = readFileSync(valor, 'utf8').replace(/^﻿/, '');
  }
  try {
    return JSON.parse(texto);
  } catch (e) {
    throw new Error(`--datos no es un JSON válido: ${e.message}`);
  }
}

export default async function noche(args, { raiz, proyecto, io }) {
  const [sub, accion, ...resto] = args;
  const { opciones } = parsearArgs(sub === 'lock' ? resto : args.slice(1));
  if (sub === 'plan') {
    const plan = planNoche(raiz, { capacidades: capacidades(process.env, { raiz }), proyecto });
    io?.log?.(JSON.stringify(opciones.simular ? { simulacion: true, ...plan } : plan, null, 2));
  } else if (sub === 'preparar') {
    if (!accion) throw new Error('Uso: lite noche preparar <carpeta del worktree>');
    const carpeta = resolve(accion);
    validarWorktreeDeNoche(raiz, carpeta);
    const r = prepararWorktree(raiz, carpeta, proyecto);
    io?.log?.([r.saltado ? 'Worktree ya preparado (nada cambió): no corro de nuevo noche.preparar.' : `Worktree preparado: ${r.copiados.length} archivo(s) copiado(s).`, ...r.omitidos].join('\n'));
  } else if (sub === 'informe') {
    const { texto, ruta } = informeNoche(raiz, leerDatos(opciones.datos), { escribir: !opciones.simular });
    io?.log?.(opciones.simular ? texto : `Informe escrito en ${ruta}`);
  } else if (sub === 'lock' && ['tomar', 'soltar'].includes(accion)) {
    const archivo = lockNoche(proyecto?.id);
    if (accion === 'tomar') {
      // Persistente: lo toma este proceso corto y lo suelta otro, así que sólo lo vence el reloj. El token es la llave para soltarlo.
      const token = randomUUID();
      if (!intentarLock(archivo, 'noche', { vence: VENCE_LOCK_NOCHE_MS, datos: { persistente: true, token } })) {
        const quien = lockTomado(archivo, { vence: VENCE_LOCK_NOCHE_MS });
        throw new Error(`Ya hay una noche corriendo${quien?.fecha ? ` (desde ${quien.fecha})` : ''}: no arranco otra, y no sueltes un lock que no tomaste.`);
      }
      io?.log?.(`Lock de la noche tomado. Token: ${token}`);
    } else {
      soltar(archivo, opciones, io);
    }
  } else {
    throw new Error(USO);
  }
}
