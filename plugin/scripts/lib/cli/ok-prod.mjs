// lite ok-prod "<frase>" [--rq <código>] [--transcript <ruta>]: guarda el OK de PROD con la frase literal del usuario.
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, isAbsolute, resolve } from 'node:path';
import { parsearArgs } from './args.mjs';
import { fraseValida, paraComparar, textosDelUsuario } from '../frase.mjs';
import { git, guardarEstado, leerEstado, rqActivo } from '../rq.mjs';

const real = (p) => {
  try { return realpathSync(p); } catch { return resolve(p); }
};

// El transcript tiene que ser el del harness: <CLAUDE_CONFIG_DIR o ~/.claude>/projects/. Los tests lo saltean con DEV_LITE_TEST=1.
function verificarRutaTranscript(ruta) {
  if (process.env.DEV_LITE_TEST === '1') return;
  const base = real(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'));
  const destino = real(ruta);
  const rel = process.platform === 'win32' ? relative(base.toLowerCase(), destino.toLowerCase()) : relative(base, destino);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`El transcript tiene que estar dentro de ${base}: no acepto una ruta de afuera como prueba del OK.`);
  }
}

// De los transcripts anotados en el estado, el que se escribió más recientemente (el de la conversación en curso).
function transcriptMasReciente(rutas) {
  let mejor = null;
  let mtime = -Infinity;
  for (const ruta of rutas) {
    try {
      const t = statSync(ruta).mtimeMs;
      if (t > mtime) { mejor = ruta; mtime = t; }
    } catch {
      // un transcript que ya no existe no sirve
    }
  }
  return mejor;
}

export default async function okProd(args, { raiz, io }) {
  const { opciones, pos } = parsearArgs(args);
  const frase = (pos[0] ?? '').trim();
  if (!frase) throw new Error('Falta la frase: lite ok-prod "<la frase que dijo el usuario>" [--rq <código>]');
  const codigo = (opciones.rq === true ? '' : opciones.rq) || rqActivo(raiz);
  if (!codigo) throw new Error('No hay RQ activo: pasá --rq <código>');
  const estado = leerEstado(raiz, codigo);

  // Ruta del transcript: --transcript, la variable de entorno o, de los que anotó el post-tool, el de modificación más reciente.
  const ruta = (opciones.transcript === true ? '' : opciones.transcript) || process.env.CLAUDE_TRANSCRIPT_PATH || transcriptMasReciente(estado.transcripts ?? []);
  if (!ruta) throw new Error('No puedo verificar la frase sin el transcript de la conversación: pasá --transcript <ruta> o definí CLAUDE_TRANSCRIPT_PATH.');
  verificarRutaTranscript(ruta);

  // El OK vale sólo si el usuario lo dio después del último commit del RQ.
  const ultimoCommit = new Date(git(raiz, 'log', '-1', '--format=%cI', 'HEAD'));
  if (!fraseValida(frase, await textosDelUsuario(ruta, { desde: ultimoCommit }))) {
    if (fraseValida(frase, await textosDelUsuario(ruta))) {
      throw new Error('Esa frase es anterior al último commit del RQ: el OK de PROD hay que darlo después del último commit.');
    }
    throw new Error('Esa frase no figura como mensaje (u oración) entera del usuario en la conversación: pedile que la escriba él, tal cual.');
  }

  // La misma frase no sirve para dos RQ (misma comparación que fraseValida).
  const dirRqs = join(raiz, 'docs', 'rq');
  if (existsSync(dirRqs)) {
    for (const otro of readdirSync(dirRqs)) {
      if (otro === codigo || !existsSync(join(dirRqs, otro, 'estado.yml'))) continue;
      const usada = leerEstado(raiz, otro).ok_prod?.frase;
      if (usada && paraComparar(usada) === paraComparar(frase)) throw new Error(`Esa frase ya se usó como OK de PROD para otro RQ (${otro}): hace falta una frase nueva.`);
    }
  }

  estado.ok_prod = { frase, fecha: new Date().toISOString(), commit: git(raiz, 'rev-parse', 'HEAD') };
  guardarEstado(raiz, codigo, estado);
  io?.log?.(`OK de PROD registrado para ${codigo}`);
}
