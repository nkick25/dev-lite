// Chequeo léxico de SQL de sólo lectura (portado de dev-fullflow). Falla cerrada: lo que no se reconoce como lectura, escribe.
//
// Límites conocidos de `esSqlSoloLectura` (chequeo léxico, no un parser):
// - funciones invocadas indirectamente por vistas, triggers o reglas, operadores definidos por el
//   usuario y llamadas con notación de atributo (`(t).f`) no se detectan;
// - la lista blanca de funciones se aplica por nombre: una función propia con el mismo nombre que una
//   de la lista (en otro schema del search_path) pasaría.

// Postgres trata todo carácter >= U+0080 como parte de un identificador.
const IDENT = /[A-Za-z0-9_$\u0080-￿]/;
const MARCA_IDENT = '\u0001';

const VERBOS_LECTURA = /^[\s(]*(select|with|explain|show|table|values)\b/i;
const PALABRAS_PROHIBIDAS = new RegExp(
  '\\b(' +
    [
      'insert', 'update', 'delete', 'merge', 'alter', 'create', 'drop', 'truncate', 'grant', 'revoke',
      'copy', 'call', 'do', 'vacuum', 'refresh', 'comment', 'security', 'execute', 'perform', 'lock',
      'reindex', 'cluster', 'import', 'into', 'set', 'reset', 'listen', 'notify', 'prepare', 'discard',
      'analyze', 'analyse', 'share', 'nowait', 'begin', 'commit', 'rollback', 'start', 'savepoint',
    ].join('|') +
    ')\\b',
  'i',
);

// Palabras clave que pueden ir seguidas de '(' sin ser una llamada a función.
const CLAVES_ANTES_DE_PAREN = [
  'exists', 'any', 'all', 'some', 'over', 'filter', 'from', 'join', 'using', 'values', 'row', 'array',
  'cast', 'within', 'and', 'or', 'not', 'on', 'when', 'then', 'else', 'case', 'select', 'where',
  'lateral', 'distinct', 'as', 'in', 'by', 'is',
];
const TIPOS = [
  'numeric', 'decimal', 'varchar', 'char', 'character', 'text', 'int', 'integer', 'bigint', 'smallint',
  'float', 'real', 'double', 'precision', 'interval', 'timestamp', 'timestamptz', 'date', 'time',
  'boolean', 'bool', 'uuid', 'json', 'jsonb',
];
const FUNCIONES_LECTURA = [
  'count', 'sum', 'avg', 'min', 'max', 'now', 'current_date', 'current_timestamp', 'coalesce', 'nullif',
  'greatest', 'least', 'lower', 'upper', 'initcap', 'length', 'char_length', 'octet_length', 'trim',
  'btrim', 'ltrim', 'rtrim', 'substr', 'substring', 'position', 'replace', 'split_part', 'concat',
  'concat_ws', 'format', 'left', 'right', 'lpad', 'rpad', 'reverse', 'repeat', 'md5', 'to_char',
  'to_date', 'to_timestamp', 'to_number', 'date_trunc', 'date_part', 'extract', 'age', 'make_date',
  'make_interval', 'justify_interval', 'abs', 'round', 'ceil', 'ceiling', 'floor', 'trunc', 'mod',
  'power', 'sqrt', 'random', 'array_agg', 'string_agg', 'array_length', 'array_position', 'unnest',
  'cardinality', 'bool_and', 'bool_or', 'every', 'row_number', 'rank', 'dense_rank', 'lag', 'lead',
  'first_value', 'last_value', 'ntile', 'percentile_cont', 'percentile_disc', 'jsonb_build_object',
  'jsonb_agg', 'jsonb_object_agg', 'jsonb_array_length', 'jsonb_array_elements',
  'jsonb_array_elements_text', 'jsonb_each', 'jsonb_each_text', 'jsonb_extract_path',
  'jsonb_extract_path_text', 'jsonb_typeof', 'jsonb_pretty', 'jsonb_strip_nulls', 'to_jsonb',
  'json_build_object', 'json_agg', 'to_json', 'row_to_json', 'generate_series', 'pg_get_functiondef',
  'pg_get_function_arguments', 'pg_get_function_result', 'pg_get_viewdef', 'pg_get_constraintdef',
  'pg_get_indexdef', 'pg_get_triggerdef', 'pg_get_userbyid', 'pg_typeof', 'pg_size_pretty',
  'pg_total_relation_size', 'pg_relation_size', 'pg_table_size', 'pg_indexes_size', 'pg_database_size',
  'has_table_privilege', 'has_schema_privilege', 'has_function_privilege', 'obj_description',
  'col_description', 'format_type', 'current_setting', 'current_user', 'session_user', 'version',
];
const PERMITIDOS_ANTES_DE_PAREN = new Set([...CLAVES_ANTES_DE_PAREN, ...TIPOS, ...FUNCIONES_LECTURA]);

const esIdent = (c) => c !== undefined && IDENT.test(c);

/**
 * Lexer fiel a Postgres en lo que importa para separar código de literales: comentarios `--` y
 * `/* *\/` anidados, strings '...' (con '' y, si llevan prefijo E, escapes con \), dollar quotes
 * ($$ y $tag$, sólo si el '$' no sigue a un carácter de identificador) e identificadores "...".
 * Los strings se reemplazan por ` _ ` y los identificadores entre comillas por una marca.
 * Devuelve null (falla cerrada) ante algo sin cerrar o un literal U&.
 */
function limpiarSql(sql) {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    const sig = sql[i + 1];
    if (ch === '-' && sig === '-') {
      const fin = sql.indexOf('\n', i + 2);
      i = fin === -1 ? n : fin + 1;
      out += ' ';
    } else if (ch === '/' && sig === '*') {
      let prof = 1;
      let j = i + 2;
      while (prof > 0) {
        if (j >= n) return null;
        if (sql[j] === '/' && sql[j + 1] === '*') {
          prof++;
          j += 2;
        } else if (sql[j] === '*' && sql[j + 1] === '/') {
          prof--;
          j += 2;
        } else j++;
      }
      i = j;
      out += ' ';
    } else if (ch === "'" || ch === '"') {
      // U&'...' / U&"...": escapes Unicode; no los interpretamos.
      if (sql[i - 1] === '&' && /[uU]/.test(sql[i - 2] ?? '')) return null;
      if (ch === '"') {
        let j = i + 1;
        for (;;) {
          if (j >= n) return null;
          if (sql[j] === '"') {
            if (sql[j + 1] === '"') j += 2;
            else break;
          } else j++;
        }
        i = j + 1;
        out += ` ${MARCA_IDENT} `;
        continue;
      }
      const escape = /[eE]/.test(sql[i - 1] ?? '') && !esIdent(sql[i - 2]);
      let j = i + 1;
      for (;;) {
        if (j >= n) return null;
        if (escape && sql[j] === '\\') j += 2;
        else if (sql[j] === "'") {
          if (sql[j + 1] === "'") j += 2;
          else break;
        } else j++;
      }
      i = j + 1;
      out += ' _ ';
    } else if (ch === '$' && !esIdent(sql[i - 1])) {
      const m = /^\$([A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/.exec(sql.slice(i));
      if (!m) {
        out += ch;
        i++;
        continue;
      }
      const tag = m[0];
      const fin = sql.indexOf(tag, i + tag.length);
      if (fin === -1) return null;
      i = fin + tag.length;
      out += ' _ ';
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/** true si todo identificador seguido de '(' es una palabra clave, un tipo o una función de lectura. */
function llamadasPermitidas(limpio) {
  if (new RegExp(`${MARCA_IDENT}\\s*\\(`).test(limpio)) return false;
  const re = /(?<![A-Za-z0-9_$\u0080-￿])([A-Za-z_\u0080-￿][A-Za-z0-9_$\u0080-￿]*)\s*\(/g;
  let m;
  while ((m = re.exec(limpio)) !== null) {
    // Llamada calificada (schema.funcion o "schema".funcion): siempre fuera.
    if (/\.\s*$/.test(limpio.slice(0, m.index))) return false;
    if (!PERMITIDOS_ANTES_DE_PAREN.has(m[1].toLowerCase())) return false;
  }
  return true;
}

export function esSqlSoloLectura(sql) {
  try {
    if (typeof sql !== 'string' || sql.trim() === '') return false;
    const limpio = limpiarSql(sql);
    if (limpio === null) return false;
    const sentencias = limpio.split(';').filter((s) => s.trim() !== '');
    if (sentencias.length === 0) return false;
    if (!sentencias.every((s) => VERBOS_LECTURA.test(s))) return false;
    if (PALABRAS_PROHIBIDAS.test(limpio)) return false;
    return llamadasPermitidas(limpio);
  } catch {
    return false;
  }
}

/**
 * Lectura pura para una herramienta que lleva SQL: todo valor string de la entrada (salvo project_id
 * y name) tiene que ser SQL de sólo lectura, y tiene que haber al menos uno. Así un campo señuelo
 * (`query` inocente + `sql` de escritura) no pasa. Un valor no escalar (objeto, array) cuenta como
 * escritura (falla cerrada).
 */
export function entradaSoloLectura(input) {
  let hay = false;
  for (const [k, v] of Object.entries(input)) {
    if (k === 'project_id' || k === 'name') continue;
    if (typeof v === 'string') {
      if (!esSqlSoloLectura(v)) return false;
      hay = true;
    } else if (v !== null && typeof v === 'object') return false;
  }
  return hay;
}
