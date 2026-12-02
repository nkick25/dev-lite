// Modelos por rol: qué modelo corresponde a cada subagente y si una llamada a Agent/Task es válida.
// Sólo se permiten `opus` y `sonnet`. Los agentes del plugin se llaman `dev-lite:<rol>`.

export const ROLES = { disenador: 'opus', revisor: 'opus', seguridad: 'opus', constructor: 'sonnet', tester: 'sonnet', explorador: 'sonnet' };

export const TERCEROS = {
  'pr-review-toolkit:code-reviewer': 'opus',
  'pr-review-toolkit:pr-test-analyzer': 'opus',
  'pr-review-toolkit:silent-failure-hunter': 'opus',
  'feature-dev:code-architect': 'opus',
  'feature-dev:code-reviewer': 'opus',
  Plan: 'opus',
  Explore: 'sonnet',
  'feature-dev:code-explorer': 'sonnet',
};

const PERMITIDOS = ['opus', 'sonnet'];
const PREFIJO = 'dev-lite:';
const MENSAJE_GENERICO = 'Subagente genérico sin modelo: usá un agente de rol (dev-lite:constructor, dev-lite:revisor…) o pasá model opus|sonnet.';

const texto = (v) => (typeof v === 'string' ? v.trim() : '');

const RESERVADOS = ['', 'general-purpose', 'claude', 'fork'];

/** ¿El subagent_type apunta al plugin? `dev-lite:*` en cualquier capitalización (haya o no rol conocido). */
export function esDelPlugin(subagentType) {
  const t = texto(subagentType);
  const i = t.lastIndexOf(':');
  return i >= 0 && t.slice(0, i).trim().toLowerCase() === 'dev-lite';
}

/** Rol de un `subagent_type`: `dev-lite:<rol>` o el nombre pelado de un rol, sin distinguir mayúsculas; null si no es un rol. */
export function rolDe(subagentType) {
  const t = texto(subagentType);
  const i = t.lastIndexOf(':');
  const nombre = (i >= 0 ? t.slice(i + 1) : t).trim().toLowerCase();
  if (i >= 0 && !esDelPlugin(t)) return null;
  return Object.hasOwn(ROLES, nombre) ? nombre : null;
}

// Override de proyecto.modelos para un tercero; se ignoran las claves vacías, genéricas, fork y dev-lite:*.
function override(t, proyecto) {
  const mapa = proyecto?.modelos && typeof proyecto.modelos === 'object' ? proyecto.modelos : {};
  for (const [clave, valor] of Object.entries(mapa)) {
    const k = clave.trim();
    if (RESERVADOS.includes(k.toLowerCase()) || esDelPlugin(k) || k !== t) continue;
    if (PERMITIDOS.includes(texto(valor).toLowerCase())) return texto(valor).toLowerCase();
  }
  return null;
}

/** Modelo esperado para un `subagent_type` (rol, tercero o override de proyecto.modelos), o null si no hay. */
export function modeloEsperado(subagentType, proyecto) {
  const t = texto(subagentType);
  const rol = rolDe(t);
  if (rol) return ROLES[rol];
  return override(t, proyecto) ?? (Object.hasOwn(TERCEROS, t) ? TERCEROS[t] : null);
}

/** Modelo que se registra de una llamada: el pasado, el del rol o `heredado`. */
export function modeloRegistrado({ subagent_type, model }, proyecto) {
  const m = texto(model).toLowerCase();
  if (m) return m;
  const esperado = modeloEsperado(subagent_type, proyecto);
  return rolDe(subagent_type) ? esperado : 'heredado';
}

/** { deny } si la llamada a un subagente no cumple la política de modelos; null si pasa. */
export function evaluarAgente(entrada, proyecto) {
  const tipo = texto(entrada?.subagent_type);
  const model = texto(entrada?.model).toLowerCase();
  if (tipo === 'fork') return null; // hereda la sesión principal
  if (esDelPlugin(tipo) && !rolDe(tipo)) return { deny: `El agente ${tipo} no existe en dev-lite: los roles son ${Object.keys(ROLES).join(', ')}.` };
  const esperado = modeloEsperado(tipo, proyecto);

  if (esperado) {
    if (!model) return null; // el rol fija su modelo en el frontmatter; un tercero sin model queda como heredado
    if (model === esperado) return null;
    return { deny: `El subagente ${tipo} corre con ${esperado}: no lo llames con model ${model}.` };
  }
  // genérico o desconocido: el modelo tiene que venir explícito y ser opus o sonnet
  if (!model || !PERMITIDOS.includes(model)) return { deny: MENSAJE_GENERICO };
  return null;
}
