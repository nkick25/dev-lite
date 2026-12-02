// lite estado: muestra el RQ activo y lo que ya tiene registrado.
import { leerEstado, rqActivo, rutasDelRq } from '../rq.mjs';

export default async function estado(_args, { raiz, io }) {
  const codigo = rqActivo(raiz);
  if (!codigo) {
    io?.log?.('No hay RQ activo. Abrí uno con: lite abrir <código> --tipo rq|bug --tarea "<t>"');
    return;
  }
  const e = leerEstado(raiz, codigo);
  const rutas = rutasDelRq(raiz, e);
  const seguridad = e.seguridad ? `${e.seguridad.criticos} críticos` : 'sin correr';
  const e2e = e.e2e ? (e.e2e.ok ? 'ok' : 'falló') : 'sin correr';
  io?.log?.(
    [
      `${e.codigo} (${String(e.tipo).toUpperCase()}): ${e.titulo}`,
      `Abierto: ${e.abierto} · base ${String(e.base).slice(0, 8)}`,
      `OK de PROD: ${e.ok_prod ? 'sí' : 'no'} · Seguridad: ${seguridad} · E2E: ${e2e}`,
      `Archivos tocados: ${rutas.length}`,
    ].join('\n'),
  );
}
