// Medición por RQ para la prueba comparativa: tiempo, tokens, agentes e intervenciones.
import fs from 'node:fs';
import readline from 'node:readline';
import { join, resolve } from 'node:path';
import { leerEstado } from './rq.mjs';
import { textosDelUsuario } from './frase.mjs';

// Suma el uso de un transcript dentro de la ventana [desde, hasta] (ms); un mensaje sin timestamp no se puede ubicar y no
// cuenta. Cada mensaje del asistente cuenta una vez (los chunks repiten message.id: vale el último).
async function usoDelTranscript(ruta, desde, hasta) {
  const porId = new Map();
  let sinId = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(ruta), crlfDelay: Infinity });
  try {
    for await (const linea of rl) {
      if (!linea.trim()) continue;
      let e;
      try { e = JSON.parse(linea); } catch { continue; }
      const u = e?.type === 'assistant' ? e.message?.usage : null;
      if (!u) continue;
      const t = Date.parse(e.timestamp ?? '');
      if (!(t >= desde && t <= hasta)) continue;
      porId.set(e.message.id ?? `sin-id-${sinId++}`, u);
    }
  } finally {
    rl.close();
  }
  let entrada = 0;
  let salida = 0;
  for (const u of porId.values()) {
    entrada += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    salida += u.output_tokens ?? 0;
  }
  return { entrada, salida };
}

function agentesDelRq(raiz, codigo) {
  const cuenta = { opus: 0, sonnet: 0 };
  let txt;
  try { txt = fs.readFileSync(join(raiz, 'docs', 'log', 'agentes.jsonl'), 'utf8'); } catch { return cuenta; }
  for (const l of txt.split('\n')) {
    if (!l.trim()) continue;
    let o;
    try { o = JSON.parse(l); } catch { continue; }
    if (o.rq === codigo && o.modelo in cuenta) cuenta[o.modelo]++;
  }
  return cuenta;
}

/**
 * Métricas de un RQ, sólo de lo que pasó entre `abierto` y `cerrado` (o ahora). `avisar(texto)` recibe los transcripts que no existen (se saltean).
 * Un transcript repetido en el estado se cuenta una vez.
 * rojos_e2e = `estado.e2e_rojos` si existe (número), si no 0.
 * tokens_entrada = input + cache_creation + cache_read; tokens_salida = output.
 */
export async function medirRq(raiz, codigo, { avisar = (t) => console.error(t), ahora = new Date() } = {}) {
  const estado = leerEstado(raiz, codigo);
  const fin = estado.cerrado ? Date.parse(estado.cerrado) : ahora.getTime();
  const inicio = Date.parse(estado.abierto);
  const minutos = Math.round(((fin - inicio) / 60000) * 10) / 10;
  let tokens_entrada = 0;
  let tokens_salida = 0;
  let intervenciones = 0;
  for (const ruta of new Set((estado.transcripts ?? []).map((r) => resolve(r)))) {
    if (!fs.existsSync(ruta)) {
      avisar(`Aviso: no existe el transcript ${ruta}; lo salteo.`);
      continue;
    }
    const uso = await usoDelTranscript(ruta, inicio, fin);
    tokens_entrada += uso.entrada;
    tokens_salida += uso.salida;
    intervenciones += (await textosDelUsuario(ruta, { desde: new Date(inicio - 1), hasta: new Date(fin) })).length;
  }
  return {
    minutos,
    tokens_entrada,
    tokens_salida,
    agentes: agentesDelRq(raiz, codigo),
    rojos_e2e: Number.isFinite(estado.e2e_rojos) ? estado.e2e_rojos : 0,
    intervenciones,
  };
}
