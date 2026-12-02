// Orquestación de la noche: qué trabajos hacer (plan) y qué pasó (informe). Corre sin supervisión, así que el plan es
// conservador: ante la duda, se saltea con un motivo.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { estadoEnCola, leerCola } from './cola.mjs';
import { cargarProyecto } from './proyecto.mjs';

const MAX_RQ_POR_DEFECTO = 3;
const DIA_MS = 24 * 60 * 60 * 1000;
const TARDE_MS = 20 * 60 * 60 * 1000;
const PREPARAR_MAX_MS = 20 * 60 * 1000;
const MOTIVO_PC = 'queda para una noche en la PC';

const MOTIVOS = {
  'cambio-el-spec': 'cambió desde que lo encolaste',
  cerrado: 'ya está cerrado',
  invalido: 'entrada inválida en la cola',
};

// Cada trabajo fijo, con lo que necesita (`'proyecto'` = lo que declare o derive `necesidadesDeNoche`) y su nombre en el informe (la línea "- <etiqueta>: hecha" es la marca que se parsea).
const FIJOS = {
  suite_completa: { necesita: 'proyecto', etiqueta: 'Suite completa', seccion: 'Resumen' },
  seguridad_completa: { necesita: [], etiqueta: 'Seguridad completa', seccion: 'Resumen' },
  auditoria: { necesita: [], etiqueta: 'Auditoría de Lovable', seccion: 'Auditoría de Lovable' },
};

const dosDigitos = (n) => String(n).padStart(2, '0');
/** Fecha local AAAA-MM-DD. */
export const fechaLocal = (d) => `${d.getFullYear()}-${dosDigitos(d.getMonth() + 1)}-${dosDigitos(d.getDate())}`;

/** Corre `cmd args` en `cwd` sin shell y con tope de tiempo; { ok, out }. Cualquier falla (no existe, cuelga) → ok false. */
function correr(cmd, args, cwd) {
  try {
    const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000, shell: false, windowsHide: true });
    return { ok: !r.error && r.status === 0, out: r.stdout ?? '' };
  } catch {
    return { ok: false, out: '' };
  }
}

/** Sondas reales, siempre en la raíz del proyecto (el `supabase status` depende de su carpeta). */
function sondaReal(cmd, raiz) {
  if (cmd === 'docker') return correr('docker', ['info'], raiz).ok;
  if (correr('supabase', ['status'], raiz).ok) return true;
  const local = join(raiz, 'node_modules', '.bin', 'supabase');
  if (process.platform !== 'win32' && existsSync(local) && correr(local, ['status'], raiz).ok) return true;
  // Sin el binario a mano (o un .cmd, que necesita shell): el stack local está levantado si corre su contenedor de base.
  const r = correr('docker', ['ps', '--format', '{{.Names}}'], raiz);
  return r.ok && /^supabase_db_/m.test(r.out);
}

/** Lo que esta máquina puede hacer. `sonda` y `raiz` se inyectan en los tests. */
export function capacidades(env = process.env, { raiz = process.cwd(), sonda = (cmd) => sondaReal(cmd, raiz) } = {}) {
  const docker = Boolean(sonda('docker'));
  const supabase_local = Boolean(sonda('supabase'));
  return { docker, supabase_local, e2e: docker && supabase_local, nube: Boolean(env.CLAUDE_CODE_REMOTE) };
}

const rutaNoche = (raiz) => join(raiz, 'docs', 'noche');
const REPORTE = /^(\d{4})-(\d{2})-(\d{2})\.md$/;

/** Cuerpo de la sección `## <titulo>` de un informe (hasta la próxima `## `); '' si no está. */
function seccion(texto, titulo) {
  const lineas = texto.split(/\r?\n/);
  const desde = lineas.findIndex((l) => l.trim() === `## ${titulo}`);
  if (desde < 0) return '';
  const resto = lineas.slice(desde + 1);
  const hasta = resto.findIndex((l) => l.startsWith('## '));
  return (hasta < 0 ? resto : resto.slice(0, hasta)).join('\n');
}

/** Fecha (local, medianoche) del último informe cuya línea marcadora del trabajo dice "hecha" dentro de su sección; null si no hay. */
function ultimaHecha(raiz, tipo) {
  const dir = rutaNoche(raiz);
  if (!existsSync(dir)) return null;
  const { etiqueta, seccion: donde } = FIJOS[tipo];
  const marca = new RegExp(`^- ${etiqueta}: hecha\\s*$`, 'mi');
  let ultima = null;
  for (const nombre of readdirSync(dir)) {
    const m = REPORTE.exec(nombre);
    if (!m) continue;
    const fecha = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Number.isNaN(fecha.getTime()) || (ultima && fecha <= ultima)) continue;
    if (marca.test(seccion(readFileSync(join(dir, nombre), 'utf8'), donde))) ultima = fecha;
  }
  return ultima;
}

export const ultimaSeguridadCompleta = (raiz) => ultimaHecha(raiz, 'seguridad_completa');

const diaUtc = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());

/** ¿Le toca hoy al trabajo fijo? 'diaria' siempre; 'semanal' si la última hecha está a ≥ 7 días de calendario del día en que arrancó la noche (o nunca); otro valor → no. */
function leToca(raiz, tipo, frecuencia, ahora) {
  if (frecuencia === 'diaria') return true;
  if (frecuencia !== 'semanal') return false;
  const ultima = ultimaHecha(raiz, tipo);
  return !ultima || Math.round((diaUtc(ahora) - diaUtc(ultima)) / DIA_MS) >= 7;
}

/** Próximo `HH:MM` (hora local) estrictamente después de `ahora`, como Date. Formato inválido → 07:00. */
export function proximoCorte(ahora, corte = '07:00') {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(corte));
  const [h, min] = m && Number(m[1]) < 24 && Number(m[2]) < 60 ? [Number(m[1]), Number(m[2])] : [7, 0];
  const c = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate(), h, min, 0, 0);
  if (c.getTime() <= ahora.getTime()) c.setDate(c.getDate() + 1);
  return c;
}

const CAPACIDADES = { docker: 'Docker no responde', supabase_local: 'Supabase local no está levantado' };

/**
 * Capacidades que la noche exige del proyecto: `noche.necesita` (lista de docker, supabase_local); sin declararla, se
 * derivan: docker y supabase_local si el proyecto declara `tests.sql` o `datos.motor: supabase`, si no ninguna.
 */
export function necesidadesDeNoche(proyecto) {
  const dada = proyecto?.noche?.necesita;
  if (Array.isArray(dada)) return [...new Set(dada.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))];
  const supabase = Boolean(proyecto?.tests?.sql) || String(proyecto?.datos?.motor ?? '').trim().toLowerCase() === 'supabase';
  return supabase ? ['docker', 'supabase_local'] : [];
}

/** Por qué falta una capacidad (para el motivo del plan). */
function motivoCapacidad(faltan) {
  const por = faltan.map((c) => CAPACIDADES[c] ?? `no sé comprobar "${c}"`);
  return por.length ? `${por.join(' y ')}: ${MOTIVO_PC}` : MOTIVO_PC;
}

/**
 * Plan de la noche. RQ en el orden de la cola; sólo los `listo` se toman, hasta `noche.max_rq`. Todo lo demás se
 * saltea con motivo. Un trabajo cuyas necesidades no están en `capacidades` también. `corte` es el instante absoluto
 * (ISO) a partir del cual no se empieza nada; `inicio` es cuándo arrancó la noche (fecha del informe).
 */
export function planNoche(raiz, { ahora = new Date(), capacidades: caps = capacidades(process.env, { raiz }), proyecto = cargarProyecto(raiz) } = {}) {
  const cola = leerCola(raiz, proyecto);
  const tope = Number.isInteger(proyecto?.noche?.max_rq) && proyecto.noche.max_rq >= 0 ? proyecto.noche.max_rq : MAX_RQ_POR_DEFECTO;
  const necesitaProyecto = necesidadesDeNoche(proyecto);
  const necesitaRq = necesitaProyecto;
  const faltan = (necesita) => necesita.filter((n) => !caps?.[n]);
  const trabajos = [];
  let tomados = 0;
  for (const item of cola.rq) {
    const estado = estadoEnCola(raiz, item);
    const t = { tipo: 'rq', codigo: item.codigo, necesita: necesitaRq, estado: 'hacer' };
    if (estado !== 'listo') Object.assign(t, { estado: 'saltar', motivo: MOTIVOS[estado] ?? 'no está listo' });
    else if (faltan(necesitaRq).length) Object.assign(t, { estado: 'saltar', motivo: motivoCapacidad(faltan(necesitaRq)) });
    else if (tomados >= tope) Object.assign(t, { estado: 'saltar', motivo: 'límite de la noche' });
    else tomados++;
    trabajos.push(t);
  }
  for (const [tipo, def] of Object.entries(FIJOS)) {
    if (!leToca(raiz, tipo, cola.fijos?.[tipo], ahora)) continue;
    const necesita = def.necesita === 'proyecto' ? necesitaProyecto : def.necesita;
    const t = { tipo, necesita, estado: 'hacer' };
    if (faltan(necesita).length) Object.assign(t, { estado: 'saltar', motivo: motivoCapacidad(faltan(necesita)) });
    trabajos.push(t);
  }
  const corte = proximoCorte(ahora, proyecto?.noche?.corte);
  // Lanzada recién pasado el corte (el próximo está a más de 20 h): no se hace nada, ni los fijos.
  if (corte.getTime() - ahora.getTime() > TARDE_MS) {
    for (const t of trabajos) if (t.estado === 'hacer') Object.assign(t, { estado: 'saltar', motivo: 'la noche arrancó después del corte' });
  }
  return { inicio: ahora.toISOString(), corte: corte.toISOString(), trabajos };
}

const ESTADOS_RQ = ['pr', 'trabado', 'necesita-respuesta'];
const ESTADOS_FIJO = ['hecha', 'roja-codigo', 'roja-entorno', 'saltada'];
const errorDatos = (m) => new Error(`Los datos del informe no sirven: ${m}`);
/** Texto libre en una sola línea: un salto de línea no puede fabricar una marca ni una sección. */
const una = (v) => String(v ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
const lista = (v) => (Array.isArray(v) ? v.map(una) : []);

function validarDatos(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw errorDatos('se esperaba un objeto con rq, saltados, suite_completa y seguridad_completa.');
  if (d.rq !== undefined && !Array.isArray(d.rq)) throw errorDatos('"rq" tiene que ser una lista.');
  for (const r of d.rq ?? []) {
    if (!r || typeof r !== 'object' || typeof r.codigo !== 'string' || !r.codigo) throw errorDatos('cada RQ necesita "codigo".');
    if (!ESTADOS_RQ.includes(r.estado)) throw errorDatos(`el RQ ${r.codigo} tiene que tener estado ${ESTADOS_RQ.join(' | ')}.`);
  }
  if (d.saltados !== undefined && !Array.isArray(d.saltados)) throw errorDatos('"saltados" tiene que ser una lista.');
  for (const s of d.saltados ?? []) {
    if (!s || typeof s !== 'object' || !(s.codigo || s.tipo) || typeof s.motivo !== 'string') throw errorDatos('cada saltado necesita "codigo" o "tipo" y "motivo".');
  }
  for (const k of ['suite_completa', 'seguridad_completa', 'auditoria']) {
    if (d[k] !== undefined && !ESTADOS_FIJO.includes(d[k])) throw errorDatos(`"${k}" tiene que ser ${ESTADOS_FIJO.join(' | ')}.`);
  }
  if (d.inicio !== undefined && Number.isNaN(new Date(d.inicio).getTime())) throw errorDatos('"inicio" tiene que ser una fecha ISO.');
}

/** Arma el informe en Markdown. El resumen son exactamente 5 líneas; las de suite y seguridad llevan la marca que el plan lee. */
export function textoInforme(datos, fecha) {
  validarDatos(datos);
  const rq = datos.rq ?? [];
  const con = (e) => rq.filter((r) => r.estado === e);
  const cod = (rs) => (rs.length ? ` (${rs.map((r) => una(r.codigo)).join(', ')})` : '');
  const fijo = (k) => datos[k] ?? 'saltada';
  const out = [`# Noche del ${fecha}`, '', '## Resumen',
    `- PR abiertos: ${con('pr').length}${cod(con('pr'))}`,
    `- Trabados: ${con('trabado').length}${cod(con('trabado'))}`,
    `- Necesita tu respuesta: ${con('necesita-respuesta').length}${cod(con('necesita-respuesta'))}`,
    `- ${FIJOS.suite_completa.etiqueta}: ${fijo('suite_completa')}`,
    `- ${FIJOS.seguridad_completa.etiqueta}: ${fijo('seguridad_completa')}`,
    '', '## RQ', ''];
  if (!rq.length) out.push('Ningún RQ esta noche.', '');
  for (const r of rq) {
    out.push(`### ${una(r.codigo)}`, `- Estado: ${r.estado}`, `- Rama: ${una(r.rama) || '—'}`, `- PR: ${una(r.pr) || '—'}`, `- Intentos: ${una(r.intentos ?? 1)}`);
    const dec = lista(r.decisiones);
    const dudas = lista(r.dudas);
    out.push('- Decisiones asumidas:', ...(dec.length ? dec.map((x) => `  - ${x}`) : ['  - ninguna']));
    out.push('- Dudas:', ...(dudas.length ? dudas.map((x) => `  - ${x}`) : ['  - ninguna']));
    if (r.diagnostico) out.push(`- Diagnóstico: ${una(r.diagnostico)}`);
    out.push('');
  }
  out.push('## Saltados', '');
  const saltados = datos.saltados ?? [];
  if (!saltados.length) out.push('Nada saltado.');
  for (const s of saltados) out.push(`- ${una(s.codigo ?? s.tipo)}: ${una(s.motivo)}`);
  out.push('', `## ${FIJOS.auditoria.seccion}`, '', `- ${FIJOS.auditoria.etiqueta}: ${fijo('auditoria')}`);
  return `${out.join('\n')}\n`;
}

/** Escribe docs/noche/AAAA-MM-DD.md, con la fecha local en que arrancó la noche (`datos.inicio`, o ahora). Con `escribir: false` sólo devuelve el texto. */
export function informeNoche(raiz, datos, { ahora = new Date(), escribir = true } = {}) {
  const dia = datos?.inicio !== undefined && !Number.isNaN(new Date(datos.inicio).getTime()) ? new Date(datos.inicio) : ahora;
  const texto = textoInforme(datos, fechaLocal(dia));
  const ruta = join(rutaNoche(raiz), `${fechaLocal(dia)}.md`);
  if (escribir) {
    mkdirSync(rutaNoche(raiz), { recursive: true });
    writeFileSync(ruta, texto);
  }
  return { ruta, texto };
}

/** Ruta relativa que queda adentro del repo (sin absolutas ni `..`); si no, lanza. */
function rutaDentro(base, rel) {
  if (typeof rel !== 'string' || !rel.trim() || isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) {
    throw new Error(`noche.copiar: "${rel}" no sirve: tiene que ser una ruta relativa dentro del repo, sin "..".`);
  }
  const abs = resolve(base, rel);
  const r = relative(base, abs);
  if (!r || r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r)) throw new Error(`noche.copiar: "${rel}" queda fuera del repo.`);
  return abs;
}

const LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'];
const sinBarras = (p) => p.split('\\').join('/');
/** Ruta canónica comparable (symlinks resueltos; sin mayúsculas en Windows). */
const canonica = (p) => {
  let r;
  try { r = realpathSync(p); } catch { r = resolve(p); }
  r = sinBarras(r).replace(/\/+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
};

/** Worktrees del repo según `git worktree list --porcelain`: [{ ruta, rama, principal }]. */
function worktreesDe(raiz) {
  const r = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: raiz, encoding: 'utf8' });
  if (r.error || r.status !== 0) throw new Error('No pude listar los worktrees del repo (git worktree list).');
  return r.stdout.split(/\r?\n\r?\n/).map((b) => b.trim()).filter(Boolean).map((b, i) => {
    const lineas = b.split(/\r?\n/);
    const ruta = lineas.find((l) => l.startsWith('worktree '))?.slice(9) ?? '';
    const rama = lineas.find((l) => l.startsWith('branch '))?.slice(7) ?? null;
    return { ruta, rama, principal: i === 0 };
  });
}

/**
 * Sólo se prepara un worktree de la noche: tiene que figurar en `git worktree list` del repo de lanzamiento, no ser
 * el principal y estar en una rama `noche/*` o suelto (detached). Si no, lanza y no se copia ni se corre nada.
 */
export function validarWorktreeDeNoche(raizLanzamiento, worktree) {
  const buscado = canonica(worktree);
  const w = worktreesDe(raizLanzamiento).find((x) => canonica(x.ruta) === buscado);
  if (!w) throw new Error(`${worktree} no es un worktree de este repo (no figura en git worktree list): no lo preparo.`);
  if (w.principal) throw new Error(`${worktree} es la carpeta principal del repo, no un worktree de la noche: no lo preparo.`);
  if (w.rama !== null && !w.rama.startsWith('refs/heads/noche/')) throw new Error(`${worktree} está en la rama ${w.rama}, no en noche/*: no lo preparo.`);
}

/** Que el destino (o su padre existente más cercano) no salga del worktree por un symlink. */
function verificarDestino(worktree, hasta, rel) {
  const base = realpathSync(worktree);
  let p = hasta;
  while (!existsSync(p)) p = dirname(p);
  const r = relative(base, realpathSync(p));
  if (r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r)) throw new Error(`noche.copiar: "${rel}" saldría del worktree por un enlace simbólico.`);
}

/** Dónde se guarda la marca de "ya preparado": dentro del .git del worktree (no ensucia el árbol); si no hay git, en la carpeta. */
function archivoMarca(worktree) {
  const r = spawnSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: worktree, encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? join(r.stdout.trim(), 'dev-lite-preparado') : join(worktree, '.dev-lite-preparado');
}

/** Hash de lo que define si el entorno sigue sirviendo: el comando y los lockfiles presentes. */
function huellaPreparar(worktree, preparar) {
  const h = createHash('sha256').update(preparar);
  for (const f of LOCKFILES) {
    const ruta = join(worktree, f);
    if (existsSync(ruta)) h.update(`\0${f}\0`).update(readFileSync(ruta));
  }
  return h.digest('hex');
}

/**
 * Deja listo un worktree de la noche (nuevo o retomado): copia los archivos sin versionar de `noche.copiar` desde la
 * carpeta de lanzamiento y corre `noche.preparar` (p. ej. "npm ci") adentro, salvo que la marca de la última corrida
 * buena coincida con el comando y los lockfiles actuales. Sin esas claves no hace nada. Si algo falla lanza con el
 * motivo (sin marca): el trabajo se saltea como entorno.
 */
export function prepararWorktree(raizLanzamiento, worktree, proyecto) {
  const copiar = proyecto?.noche?.copiar;
  const preparar = proyecto?.noche?.preparar;
  if (copiar !== undefined && !Array.isArray(copiar)) throw new Error('noche.copiar tiene que ser una lista de rutas.');
  if (!existsSync(worktree)) throw new Error(`No existe el worktree ${worktree}.`);
  const pares = (copiar ?? []).map((rel) => [rel, rutaDentro(raizLanzamiento, rel), rutaDentro(worktree, rel)]);
  for (const [rel, desde, hasta] of pares) if (existsSync(desde)) verificarDestino(worktree, hasta, rel);
  // Lo copiado queda sin versionar: tiene que estar en el .gitignore del worktree, o ensuciaría el árbol y un `git add` lo subiría.
  for (const [rel] of pares) {
    const r = spawnSync('git', ['check-ignore', '-q', '--', rel], { cwd: worktree, stdio: 'ignore', shell: false, windowsHide: true });
    if (r.status === 1) throw new Error(`noche.copiar: "${rel}" no está en .gitignore; agregalo antes de copiarlo a los worktrees de la noche`);
    if (r.status !== 0) throw new Error(`noche.copiar: no pude comprobar con git si "${rel}" está en .gitignore; no copio nada.`);
  }
  const copiados = [];
  const omitidos = [];
  for (const [rel, desde, hasta] of pares) {
    if (!existsSync(desde)) { omitidos.push(`${rel}: no está en la carpeta de lanzamiento, se omite`); continue; }
    mkdirSync(dirname(hasta), { recursive: true });
    verificarDestino(worktree, hasta, rel);
    cpSync(desde, hasta, { recursive: true });
    copiados.push(rel);
  }
  let saltado = false;
  if (preparar !== undefined && preparar !== null) {
    if (typeof preparar !== 'string' || !preparar.trim()) throw new Error('noche.preparar tiene que ser un comando.');
    const marca = archivoMarca(worktree);
    const huella = huellaPreparar(worktree, preparar);
    if (existsSync(marca) && readFileSync(marca, 'utf8').trim() === huella) {
      saltado = true;
    } else {
      rmSync(marca, { force: true });
      const r = spawnSync(preparar, { shell: true, cwd: worktree, encoding: 'utf8', timeout: PREPARAR_MAX_MS, maxBuffer: 64 * 1024 * 1024 });
      if (r.error || r.status !== 0) {
        const cola = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split(/\r?\n/).slice(-5).join(' | ');
        const motivo = r.error ? r.error.message : `salió con ${r.status}`;
        throw new Error(`No pude preparar el worktree (entorno): "${preparar}" ${motivo}${cola ? `: ${cola}` : ''}`);
      }
      // La marca se escribe recién ahora, con los lockfiles que dejó el comando.
      writeFileSync(marca, huellaPreparar(worktree, preparar));
    }
  }
  return { copiados, omitidos, saltado };
}
