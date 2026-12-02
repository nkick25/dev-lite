// Frase literal del usuario para el OK de PROD: se lee del transcript de la conversación.
import fs from 'node:fs';
import readline from 'node:readline';

// Envoltorios que inyecta el sistema dentro de mensajes "user"; una etiqueta sin cerrar se come hasta el final.
const RE_ENVOLTORIOS =
  /<(system-reminder|bash-stdout|bash-stderr|local-command-stdout|ci-monitor-event|side-sessions-event|task-notification|agent-message|launch-selected-element)(?:\s[^>]*)?>[\s\S]*?(?:<\/\1>|$)/gi;
const RE_AVISO_SISTEMA = /^\[Request interrupted by user/;

export function normalizar(texto) {
  return String(texto).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Normalizado y con toda puntuación/símbolo reducido a un espacio.
export const paraComparar = (texto) => normalizar(texto).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const mismaFrase = (a, b) => {
  const x = paraComparar(a ?? '');
  return x !== '' && x === paraComparar(b ?? '');
};

// Marcador de lista al principio de una oración ("1- ", "2) ", "3. ", "- ", "* ").
const sinMarcador = (o) => String(o).replace(/^\s*(?:\d+\s*[-.)]|[-*•])\s+/, '');

/**
 * Cuántas veces dijo el usuario la frase: un mensaje que es la frase entera cuenta una vez; si no, cuenta cada
 * oración entera que lo es. Oraciones separadas por . ! ? ; salto de línea o " + "; la coma no separa.
 */
export function vecesQueLoDijo(frase, textos) {
  if (paraComparar(frase ?? '') === '') return 0;
  return textos.reduce(
    (n, t) => n + (mismaFrase(t, frase) ? 1 : String(t).split(/[!?¡¿;\n]+|\.(?!\d)|\s\+\s/).map(sinMarcador).filter((o) => mismaFrase(o, frase)).length),
    0,
  );
}

/** La frase tiene que ser un mensaje entero o una oración entera del usuario. */
export const fraseValida = (frase, textos) => vecesQueLoDijo(frase, textos) > 0;

// Texto tipeado por el humano, o null si la entrada no es suya.
function textoHumano(entry, desde, hasta) {
  // Con `desde`, sólo valen mensajes con timestamp posterior; con `hasta`, hasta ese instante inclusive (sin timestamp no se puede verificar: no valen).
  if (desde && !(Date.parse(entry?.timestamp ?? '') > desde.getTime())) return null;
  if (hasta && !(Date.parse(entry?.timestamp ?? '') <= hasta.getTime())) return null;
  if (!entry || entry.type !== 'user' || entry.isMeta) return null;
  if (entry.isCompactSummary === true || entry.isSidechain === true) return null;
  if (entry.origin !== undefined && entry.origin?.kind !== 'human') return null;
  const content = entry.message?.content;
  let texto;
  if (typeof content === 'string') texto = content;
  else if (Array.isArray(content)) {
    if (content.some((b) => b?.type === 'tool_result')) return null;
    texto = content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
  } else return null;
  texto = texto.replace(RE_ENVOLTORIOS, '').trim();
  return texto === '' || RE_AVISO_SISTEMA.test(texto) ? null : texto;
}

/** Mensajes propios del usuario en el transcript JSONL (sin tool_result ni bloques de sistema). */
export async function textosDelUsuario(ruta, { desde, hasta } = {}) {
  let stream;
  try {
    fs.statSync(ruta);
    stream = fs.createReadStream(ruta);
  } catch {
    throw new Error(`No pude leer el transcript de la conversación (${ruta}).`);
  }
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  const textos = [];
  try {
    for await (const linea of rl) {
      if (!linea.trim()) continue;
      let entry;
      try { entry = JSON.parse(linea); } catch { continue; }
      const t = textoHumano(entry, desde, hasta);
      if (t !== null) textos.push(t);
    }
  } catch {
    throw new Error(`No pude leer el transcript de la conversación (${ruta}).`);
  } finally {
    rl.close();
    stream.destroy();
  }
  return textos;
}
