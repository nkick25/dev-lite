// Entrada del hook PreToolUse. Sin imports estáticos a propósito: lee stdin, calcula la criticidad con el texto
// solo y recién después carga los módulos. Si algo falla (incluida la carga de módulos), aplica la política de
// falla: deny si la operación es crítica (push, merge, MCP de PROD, subagente, entrada ilegible), aviso si no.

const RE_PUSH = /\bgit\b[\s\S]*\bpush\b/;
const RE_MERGE = /\bgh\b[\s\S]*merge/;
const RE_API = /api\.github\.com[\s\S]*\/(pulls\/[^/\s]+\/merge|git\/refs|merges|contents)\b|mergepullrequest|enablepullrequestautomerge/;
const MCP_CRITICAS = [
  'apply_migration', 'execute_sql', 'deploy_project', 'deploy_edge_function', 'merge_branch', 'reset_branch',
  'restore_project', 'pause_project', 'query_database', 'respond_to_approval',
];
const TERMINALES = [['start_process', 'command'], ['run_in_terminal', 'command'], ['execute_command', 'command'], ['interact_with_process', 'input']];

// Sin comillas, barras invertidas ni acentos graves y en minúsculas: "g"it push, g''it push y Git push cuentan.
const limpiar = (t) => String(t ?? '').replace(/['"\\`]/g, '').toLowerCase();
const publica = (t) => {
  const n = limpiar(t);
  return RE_PUSH.test(n) || RE_MERGE.test(n) || RE_API.test(n);
};

async function criticidad(texto) {
  let entrada = null;
  try {
    entrada = JSON.parse(texto);
  } catch {
    return true; // no es JSON: no se sabe qué es, se bloquea si falla
  }
  if (entrada === null || typeof entrada !== 'object') return true;
  const tool = typeof entrada.tool_name === 'string' ? entrada.tool_name.toLowerCase() : '';
  if (tool === 'agent' || tool === 'task') return true;
  const terminal = TERMINALES.find(([s]) => tool.endsWith(`__${s}`));
  if (tool === 'bash' || tool === 'powershell' || terminal) {
    const comando = terminal ? entrada.tool_input?.[terminal[1]] : entrada.tool_input?.command;
    if (typeof comando !== 'string' || publica(comando)) return true;
    try {
      const { operaciones } = await import('../lib/git-ops.mjs');
      const cwd = typeof entrada.cwd === 'string' && entrada.cwd ? entrada.cwd : process.cwd();
      return operaciones(comando, cwd).length > 0;
    } catch {
      return true;
    }
  }
  if (tool.startsWith('mcp__')) return MCP_CRITICAS.some((s) => tool.endsWith(s));
  return false;
}

const resumir = (e) => String(e?.message ?? e).replace(/\s+/g, ' ').trim().slice(0, 300);

let texto = '';
try {
  process.stdin.setEncoding('utf8');
  for await (const trozo of process.stdin) texto += trozo;
} catch {
  // stdin ilegible: se sigue con lo leído
}

let critica = true;
try {
  critica = await criticidad(texto);
} catch {
  critica = true;
}

try {
  const modulo = process.env.DEV_LITE_FALLAR_IMPORT === '1' ? '../lib/no-existe.mjs' : '../lib/prod.mjs';
  const [{ evaluarProd }, { responder, denegar }] = await Promise.all([import(modulo), import('../lib/salida.mjs')]);
  const handler = async (e) => {
    if (e === null || typeof e !== 'object') throw new Error('la entrada no es un objeto');
    const tool = typeof e.tool_name === 'string' ? e.tool_name.toLowerCase() : '';
    if (tool === 'agent' || tool === 'task') {
      // Política de modelos: falla cerrada (si algo de acá lanza, responder() deniega por ser crítica).
      if (e.tool_input === null || typeof e.tool_input !== 'object') throw new Error('tool_input del subagente no es un objeto');
      const [{ evaluarAgente }, { buscarRaiz, cargarProyecto }] = await Promise.all([import('../lib/modelos.mjs'), import('../lib/proyecto.mjs')]);
      const raizAgente = buscarRaiz(typeof e.cwd === 'string' && e.cwd ? e.cwd : process.cwd());
      // Fuera de un proyecto dev-lite (sin .dev-fullflow/proyecto.yml hacia arriba) la política de modelos no corre.
      if (!raizAgente) return null;
      const d = evaluarAgente(e.tool_input, cargarProyecto(raizAgente));
      return d ? denegar(d.deny) : null;
    }
    const r = await evaluarProd({
      toolName: e.tool_name,
      toolInput: e.tool_input,
      cwd: typeof e.cwd === 'string' && e.cwd ? e.cwd : process.cwd(),
      transcriptPath: e.transcript_path,
    });
    return r ? denegar(r.deny) : null;
  };
  await responder(handler, texto, critica);
} catch (e) {
  const salida = critica
    ? {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: `Compuerta de PROD no pudo evaluarse (${resumir(e)}). Se bloquea por seguridad.`,
        },
      }
    : { systemMessage: `Aviso: compuerta no evaluada (${resumir(e)})` };
  process.stdout.write(JSON.stringify(salida));
}
