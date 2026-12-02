// lite cola agregar|sacar|listar: la cola de RQ para la noche.
import { leerBacklog } from '../backlog.mjs';
import { estadoEnCola, guardarCola, hashSpec, leerCola, validarCodigo } from '../cola.mjs';

const fecha = (iso) => {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
};

export default async function cola(args, { raiz, proyecto, io }) {
  const [accion, codigo] = args;
  if (!['agregar', 'sacar', 'listar'].includes(accion)) throw new Error('Uso: lite cola agregar <código> | sacar <código> | listar');
  const c = leerCola(raiz, proyecto);
  if (accion === 'agregar') {
    validarCodigo(codigo);
    if (!leerBacklog(raiz, proyecto).some((f) => f['Código'] === codigo)) throw new Error(`${codigo} no tiene fila en el backlog: abrilo antes con lite abrir.`);
    if (c.rq.some((i) => i.invalido && i.codigo === codigo)) throw new Error(`${codigo} está en la cola pero mal formado: sacalo con lite cola sacar y volvé a agregarlo.`);
    if (c.rq.some((i) => i.codigo === codigo)) { io?.log?.(`${codigo} ya estaba en la cola.`); return; }
    c.rq.push({ codigo, agregado: new Date().toISOString(), hash_spec: hashSpec(raiz, codigo) });
    guardarCola(raiz, c);
    io?.log?.(`${codigo} encolado para la noche.`);
  } else if (accion === 'sacar') {
    // Sin validar el código: nunca arma una ruta y así se pueden quitar ítems mal formados.
    if (!c.rq.some((i) => i.codigo === codigo)) throw new Error(`${codigo} no está en la cola.`);
    c.rq = c.rq.filter((i) => i.codigo !== codigo);
    guardarCola(raiz, c);
    io?.log?.(`${codigo} sacado de la cola.`);
  } else {
    const lineas = c.rq.map((i) => (i.invalido ? `${i.codigo} · invalido` : `${i.codigo} · ${estadoEnCola(raiz, i)} · agregado ${fecha(i.agregado)}`));
    lineas.push(`Fijos: ${Object.entries(c.fijos).map(([k, v]) => `${k}=${v}`).join(', ')}`);
    io?.log?.(lineas.join('\n'));
  }
}
