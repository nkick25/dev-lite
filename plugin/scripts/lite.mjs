#!/usr/bin/env node
// CLI de dev-lite: lite <abrir|estado|cerrar|seguridad> [args]
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buscarRaiz, cargarProyecto } from './lib/proyecto.mjs';

const aqui = dirname(fileURLToPath(import.meta.url));
const sub = process.argv[2];
const archivo = sub && /^[a-z-]+$/.test(sub) && sub !== 'args' ? join(aqui, 'lib', 'cli', `${sub}.mjs`) : null;

if (!archivo || !existsSync(archivo)) {
  console.log('Uso: lite <abrir|estado|cerrar|ok-prod|seguridad|e2e|lineamientos|cola|auditar|noche|medir|docs|init> [args]\n  lite noche plan [--simular] | informe --datos <json|ruta> [--simular] | lock tomar | lock soltar --token <t>\n  lite auditar [--cerrar "<nota>"]\n  lite e2e [<spec>…] | lite e2e --completa [--a-mano] [--salida <carpeta>]\n  lite abrir <código> --tipo rq|bug --tarea "<t>" [--prioridad P] [--impacto I]\n  lite medir <código>… (tabla de minutos, tokens, agentes e intervenciones)\n  lite lineamientos --rol <r> [--archivos <a…>]\n  lite docs (qué piezas de la base documental hay) | lite docs crear [<pieza>…]\n  lite cola agregar|sacar <código> | lite cola listar\n  lite estado | lite init (crea .dev-fullflow/ con la plantilla)\n  lite ok-prod "<frase del usuario>" [--rq <código>]\n  lite seguridad registrar --criticos <n> --informe <ruta> [--rq <código>]\n  lite cerrar [<código>] --resumen "<r>"');
  process.exit(sub ? 1 : 0);
}
// init crea .dev-fullflow/: es el único que corre sin proyecto.yml, sobre la carpeta actual.
const raiz = sub === 'init' ? process.cwd() : buscarRaiz(process.cwd());
if (!raiz) {
  console.error('No encontré .dev-fullflow/proyecto.yml desde acá hacia arriba.');
  process.exit(1);
}
try {
  const { default: fn } = await import(pathToFileURL(archivo).href);
  await fn(process.argv.slice(3), { raiz, proyecto: sub === 'init' ? {} : cargarProyecto(raiz), io: { log: (t) => console.log(t) } });
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
