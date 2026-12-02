// Entrada del hook SessionStart: inyecta el contexto corto de dev-lite. Falla abierta: ante un error no bloquea
// (a lo sumo un aviso corto); fuera de un proyecto dev-lite no escribe nada.
import { contexto, resumirError } from '../lib/salida.mjs';
import { buscarRaiz } from '../lib/proyecto.mjs';
import { modeloDeEntrada, textoArranque } from '../lib/contexto.mjs';

let texto = '';
try {
  process.stdin.setEncoding('utf8');
  for await (const trozo of process.stdin) texto += trozo;
} catch {
  // stdin ilegible: se sigue con lo leído
}

try {
  let entrada = {};
  try {
    entrada = JSON.parse(texto) ?? {};
  } catch {
    // sin entrada válida: se usa el cwd del proceso
  }
  const raiz = buscarRaiz(typeof entrada.cwd === 'string' && entrada.cwd ? entrada.cwd : process.cwd());
  if (raiz) {
    const salida = contexto('SessionStart', textoArranque(raiz, { modeloSesion: modeloDeEntrada(entrada) }));
    process.stdout.write(JSON.stringify(salida));
  }
} catch (e) {
  process.stdout.write(JSON.stringify({ systemMessage: `Aviso: contexto de dev-lite no disponible (${resumirError(e)})` }));
}
