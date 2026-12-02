// Entrada del hook PostToolUse. Registra las llamadas a subagentes, los transcripts del RQ activo y las migraciones
// aplicadas a PROD. Falla abierta: un error de registro nunca bloquea ni ensucia una herramienta; fuera de un proyecto
// dev-lite no escribe nada.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

let texto = '';
try {
  process.stdin.setEncoding('utf8');
  for await (const trozo of process.stdin) texto += trozo;
} catch {
  // stdin ilegible: se sigue con lo leído
}

const numero = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

// ¿La respuesta de la herramienta indica un error? Se mira el JSON del texto si lo hay; sin JSON, ante la duda cuenta como error.
function conError(respuesta) {
  const falla = (o) => Boolean(o.is_error || o.isError || o.error) || o.success === false;
  if (respuesta && typeof respuesta === 'object' && !Array.isArray(respuesta) && falla(respuesta)) return true;
  const trozos = [];
  const recoger = (v) => {
    if (typeof v === 'string') trozos.push(v);
    else if (Array.isArray(v)) v.forEach(recoger);
    else if (v && typeof v === 'object') {
      if (typeof v.text === 'string') trozos.push(v.text);
      if (v.content !== undefined) recoger(v.content);
    }
  };
  recoger(respuesta);
  let parseado = false;
  for (const t of trozos) {
    try {
      const o = JSON.parse(t);
      if (o && typeof o === 'object') {
        parseado = true;
        if (falla(o)) return true;
      }
    } catch {
      // no es JSON
    }
  }
  if (parseado) return false;
  let t = '';
  try {
    t = typeof respuesta === 'string' ? respuesta : JSON.stringify(respuesta ?? '');
  } catch {
    return true;
  }
  return /\berror\b/i.test(t);
}

try {
  const e = JSON.parse(texto);
  if (e === null || typeof e !== 'object') throw new Error('entrada inválida');
  const tool = typeof e.tool_name === 'string' ? e.tool_name.toLowerCase() : '';
  const cwd = typeof e.cwd === 'string' && e.cwd ? e.cwd : process.cwd();
  const entrada = e.tool_input && typeof e.tool_input === 'object' ? e.tool_input : {};

  const { buscarRaiz, cargarProyecto } = await import('../lib/proyecto.mjs');
  const raiz = buscarRaiz(cwd);
  if (raiz) {
    const { rqActivo, leerEstado, guardarEstado } = await import('../lib/rq.mjs');
    const proyecto = cargarProyecto(raiz);
    const rq = rqActivo(raiz);

    if (tool === 'agent' || tool === 'task') {
      const { rolDe, modeloRegistrado } = await import('../lib/modelos.mjs');
      const r = e.tool_response && typeof e.tool_response === 'object' ? e.tool_response : {};
      const linea = {
        fecha: new Date().toISOString(),
        rq,
        subagent_type: typeof entrada.subagent_type === 'string' ? entrada.subagent_type : null,
        rol: rolDe(entrada.subagent_type),
        modelo: modeloRegistrado(entrada, proyecto),
        duracion_ms: numero(e.duration_ms) ?? numero(r.totalDurationMs) ?? numero(r.duration_ms) ?? numero(r.durationMs),
      };
      mkdirSync(join(raiz, 'docs', 'log'), { recursive: true });
      appendFileSync(join(raiz, 'docs', 'log', 'agentes.jsonl'), `${JSON.stringify(linea)}\n`);
    }

    if (rq) {
      const estado = leerEstado(raiz, rq);
      let cambio = false;
      if (typeof e.transcript_path === 'string' && e.transcript_path && !estado.transcripts.includes(e.transcript_path)) {
        estado.transcripts.push(e.transcript_path);
        cambio = true;
      }
      if (tool.endsWith('__apply_migration') && typeof entrada.name === 'string' && entrada.name && !conError(e.tool_response)) {
        const refs = (Array.isArray(proyecto?.entornos?.prod?.supabase_refs) ? proyecto.entornos.prod.supabase_refs : []).map((x) => String(x).trim().toLowerCase());
        const id = typeof entrada.project_id === 'string' ? entrada.project_id.trim().toLowerCase() : null;
        const esProd = refs.length === 0 || (id !== null && refs.includes(id));
        const hechas = Array.isArray(estado.migraciones_prod) ? estado.migraciones_prod : [];
        if (esProd && !hechas.includes(entrada.name)) {
          estado.migraciones_prod = [...hechas, entrada.name];
          cambio = true;
        }
      }
      if (cambio) guardarEstado(raiz, rq, estado);
    }
  }
} catch (err) {
  const motivo = String(err?.message ?? err).replace(/\s+/g, ' ').trim().slice(0, 200);
  process.stdout.write(JSON.stringify({ systemMessage: `Aviso: dev-lite no pudo registrar la llamada (${motivo})` }));
}
