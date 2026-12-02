// Operaciones que publican, sacadas de un comando de shell (Bash o PowerShell): `git push` y el merge de un PR.
//
// Es un análisis léxico propio, no un shell: separa sentencias, desarma comillas, `git -C dir`, `cd dir`,
// envoltorios (`bash -c`, `pwsh -Command`, `eval`, `env`, `sudo`…) y sustituciones `$(...)`. Falla cerrada:
// lo que no se puede resolver (`--all`, `--mirror`, variables, refspecs raros, base de un PR ilegible) queda
// marcado `amplio` y la compuerta lo trata como PROD. Además hay una red de seguridad por texto: si una
// sentencia que el parser no reconoce menciona `git … push` o `gh … merge`, se agrega la operación igual.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { buscarRaiz } from './proyecto.mjs';

const MAX_PROFUNDIDAD = 6;

// Subcomandos de git que mueven HEAD o refs locales: un push en la misma línea ya no publica lo que la compuerta vio.
const MUEVEN = new Set(['pull', 'merge', 'rebase', 'reset', 'checkout', 'switch', 'cherry-pick', 'revert', 'am', 'commit', 'update-ref', 'worktree', 'bisect', 'restore', 'read-tree', 'symbolic-ref', 'replace', 'filter-branch']);
function mueveRefs(sub, ws, i) {
  const args = ws.slice(i + 1).map((x) => x.v);
  if (MUEVEN.has(sub)) return true;
  if (sub === 'stash') return args.some((a) => a === 'pop' || a === 'apply');
  if (sub === 'branch') return args.some((a) => /^(-f|--force|-m|-M|--move|-c|-C|--copy)$/.test(a) || /^-[a-zA-Z]*[fmMcC]/.test(a) && !a.startsWith('--'));
  if (sub === 'tag') return args.some((a) => a === '-f' || a === '--force');
  if (sub === 'fetch') return args.slice(1).some((a) => !a.startsWith('-') && a.includes(':'));
  return false;
}

// Sin comillas, barras invertidas ni acentos graves (escape de PowerShell) y en minúsculas.
export const limpiar = (t) => String(t ?? '').replace(/['"\\`]/g, '').toLowerCase();
const RE_PUSH = /\bgit\b[\s\S]*\bpush\b/;
const RE_MERGE = /\bgh\b[\s\S]*merge/;

// API de GitHub llamada a mano (curl, Invoke-RestMethod…): merge de PR, refs, contenidos y GraphQL de merge.
const RE_API = /api\.github\.com[\s\S]*\/(pulls\/[^/\s]+\/merge|git\/refs|merges|contents)\b|mergepullrequest|enablepullrequestautomerge/;
export const publicaPorTexto = (t) => { const n = limpiar(t); return RE_PUSH.test(n) || RE_MERGE.test(n) || RE_API.test(n); };

const GIT_BUILTIN = new Set(('add am annotate apply archive bisect blame branch bundle cat-file checkout cherry cherry-pick clean clone commit config count-objects describe diff difftool fetch filter-branch for-each-ref format-patch fsck gc grep help init log ls-files ls-remote ls-tree maintenance merge merge-base mergetool mv notes pull push range-diff rebase reflog remote repack replace request-pull reset restore revert rev-list rev-parse rm shortlog show show-ref sparse-checkout stash status submodule switch symbolic-ref tag update-index update-ref var version whatchanged worktree write-tree hash-object read-tree commit-tree check-ignore').split(' '));
const GH_BUILTIN = new Set('alias api attestation auth browse cache codespace completion config copilot extension gist gpg-key help issue label licenses org pr project release repo ruleset run search secret ssh-key status variable workflow version'.split(' '));

const SEGURAS = new Set(['echo', 'printf', 'cat', 'grep', 'rg', 'ls', 'head', 'tail', 'wc', 'type', 'write-output', 'write-host', 'select-string', 'findstr', 'dir', 'pwd']);
const ENVOLTORIOS = new Set(['env', 'sudo', 'command', 'nohup', 'time', 'exec', 'nice', 'builtin', 'call']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'cmd']);
const EVALS = new Set(['eval', 'iex', 'invoke-expression']);
const CD = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl']);

const nombreBase = (w) => basename(String(w).replace(/\\/g, '/')).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');

// ---------------------------------------------------------------------------
// Tokenizador: sentencias de palabras. Una palabra lleva `v` (sin comillas) y `dyn` (tiene $ o `).
// ---------------------------------------------------------------------------

function tokenizar(texto) {
  const segmentos = [];
  let palabras = [];
  let ini = 0;
  let v = '';
  let hay = false;
  let dyn = false;
  const cerrarPalabra = () => {
    if (hay) palabras.push({ v, dyn });
    v = '';
    hay = false;
    dyn = false;
  };
  const cerrarSegmento = (fin) => {
    cerrarPalabra();
    if (palabras.length) segmentos.push({ palabras: quitarRedirecciones(palabras), texto: texto.slice(ini, fin) });
    palabras = [];
    ini = fin + 1;
  };
  const n = texto.length;
  let i = 0;
  while (i < n) {
    const c = texto[i];
    if (c === "'") {
      const fin = texto.indexOf("'", i + 1);
      const f = fin === -1 ? n : fin;
      v += texto.slice(i + 1, f);
      hay = true;
      i = f + 1;
    } else if (c === '"') {
      hay = true;
      i++;
      while (i < n && texto[i] !== '"') {
        if (texto[i] === '\\' && (texto[i + 1] === '"' || texto[i + 1] === '\\')) {
          v += texto[i + 1];
          i += 2;
          continue;
        }
        if (texto[i] === '$' || texto[i] === '`') dyn = true;
        v += texto[i];
        i++;
      }
      i++;
    } else if (c === '\\') {
      if (texto[i + 1] === '\n') i += 2;
      else if (texto[i + 1] === '"' || texto[i + 1] === "'") {
        v += texto[i + 1];
        hay = true;
        i += 2;
      } else {
        v += c; // se deja literal: en Windows es separador de ruta
        hay = true;
        i++;
      }
    } else if (/\s/.test(c) && c !== '\n' && c !== '\r') {
      cerrarPalabra();
      i++;
    } else if (c === '#' && !hay) {
      const fin = texto.indexOf('\n', i);
      i = fin === -1 ? n : fin;
    } else if (';&|\n\r(){}'.includes(c)) {
      cerrarSegmento(i);
      i++;
    } else {
      if (c === '$' || c === '`') dyn = true;
      v += c;
      hay = true;
      i++;
    }
  }
  cerrarSegmento(n);
  return segmentos;
}

// Descarta redirecciones (`> out`, `2>&1`, `< in`) para que no se confundan con argumentos.
function quitarRedirecciones(palabras) {
  const out = [];
  for (let i = 0; i < palabras.length; i++) {
    const t = palabras[i].v;
    if (/^\d*>>?$/.test(t) || /^\d*<$/.test(t)) {
      i++;
      continue;
    }
    if (/^\d*[<>]/.test(t)) continue;
    out.push(palabras[i]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Análisis
// ---------------------------------------------------------------------------

const resolverDir = (dir, valor, dyn) => {
  if (dyn || !valor || valor.startsWith('~') || valor === '-') return dir;
  return resolve(dir, valor);
};

// `owner/repo` y número de PR desde una URL o referencia.
function refPr(t) {
  const m = /github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/i.exec(t);
  return m ? { repoGh: m[1], pr: m[2] } : null;
}

function analizarPush(ws, i, dir, via) {
  const op = { op: 'push', dir, refspecs: [], remote: null, amplio: via?.xargs === true };
  let conRepo = false;
  let soloPos = false;
  const pos = [];
  for (; i < ws.length; i++) {
    const t = ws[i].v;
    if (!soloPos && t === '--') {
      soloPos = true;
      continue;
    }
    if (!soloPos && t.startsWith('-')) {
      if (/^--(all|mirror|tags|branches)$/.test(t)) op.amplio = true;
      else if (/^--repo=/.test(t)) conRepo = true;
      else if (t === '--repo') {
        conRepo = true;
        i++;
      } else if (/^(-o|--push-option|--receive-pack|--exec)$/.test(t)) i++;
      continue;
    }
    if (ws[i].dyn) op.amplio = true;
    pos.push(t);
  }
  if (conRepo) op.refspecs = pos;
  else {
    op.remote = pos[0] ?? null;
    op.refspecs = pos.slice(1);
  }
  return op;
}

function analizarGh(ws, i, texto, dir, via) {
  // Opciones globales antes del subcomando: -R/--repo <x>
  let repoGh = null;
  for (; i < ws.length; i++) {
    const t = ws[i].v;
    if (t === '-R' || t === '--repo') {
      repoGh = ws[i + 1]?.v ?? null;
      i++;
    } else if (/^--repo=/.test(t)) repoGh = t.slice(7);
    else if (t.startsWith('-')) continue;
    else break;
  }
  const sub = ws[i]?.v.toLowerCase();
  const sub2 = ws[i + 1]?.v.toLowerCase();
  // Cambian la rama o los commits locales: un push posterior en la misma línea ya no publica lo que se vio.
  if ((sub === 'pr' && (sub2 === 'checkout' || sub2 === 'co')) || (sub === 'repo' && sub2 === 'sync')) return { reconocido: true, mueve: true };
  if (sub === 'pr' && sub2 === 'merge') {
    let pr = null;
    let auto = false;
    let matchHead = null;
    for (let j = i + 2; j < ws.length; j++) {
      const t = ws[j].v;
      if (t === '--auto' || /^--auto=/.test(t)) auto = true;
      if (t === '--match-head-commit') matchHead = ws[j + 1]?.v ?? null;
      else if (/^--match-head-commit=/.test(t)) matchHead = t.slice(20);
      if (t === '-R' || t === '--repo') {
        repoGh = ws[j + 1]?.v ?? repoGh;
        j++;
      } else if (/^--repo=/.test(t)) repoGh = t.slice(7);
      else if (/^(-t|--subject|-b|--body|-F|--body-file|-A|--author-email|--match-head-commit)$/.test(t)) j++;
      else if (t.startsWith('-')) continue;
      else if (pr === null) pr = t;
    }
    const url = pr ? refPr(pr) : null;
    if (url) return { reconocido: true, op: { op: 'merge-pr', dir, pr: url.pr, repoGh: url.repoGh, amplio: via?.xargs === true, auto, matchHead } };
    return { reconocido: true, op: { op: 'merge-pr', dir, pr, repoGh, amplio: via?.xargs === true, auto, matchHead } };
  }
  if (sub === 'api') {
    const limpio = limpiar(texto);
    let metodo = null;
    let endpoint = null;
    for (let j = i + 1; j < ws.length; j++) {
      const t = ws[j].v;
      if (/^(-X|--method)$/i.test(t)) {
        metodo = ws[j + 1]?.v.toUpperCase() ?? null;
        j++;
      } else if (/^--method=/i.test(t)) metodo = t.slice(9).toUpperCase();
      else if (/^(-f|-F|-H|--field|--raw-field|--header|--jq|-q|--template|-t|--input|--hostname|--cache|-p|--preview)$/.test(t)) j++;
      else if (t.startsWith('-')) continue;
      else if (endpoint === null) endpoint = t;
    }
    const m = endpoint && /(?:^|\/)repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/merge\b/i.exec(endpoint);
    if (m) return { reconocido: true, op: { op: 'merge-pr', dir, pr: m[2], repoGh: m[1], amplio: via?.xargs === true } };
    const escribe = metodo !== null && metodo !== 'GET';
    if (/merge/.test(limpio) || (escribe && /\/(git\/refs|contents|merges)\b/i.test(endpoint ?? ''))) {
      return { reconocido: true, op: { op: 'merge-pr', dir, pr: null, repoGh, amplio: true } };
    }
    return { reconocido: true };
  }
  if (sub === 'alias' && /merge|push|!/.test(limpiar(texto))) return { reconocido: true, op: { op: 'merge-pr', dir, pr: null, repoGh, amplio: true } };
  // Subcomando que no es de gh (un alias, p. ej. `gh mm 3`): no se sabe qué hace, se trata como merge.
  if (sub !== undefined && !ws[i].dyn && !GH_BUILTIN.has(sub)) return { reconocido: true, op: { op: 'merge-pr', dir, pr: null, repoGh, amplio: true } };
  return { reconocido: sub !== undefined && !ws[i].dyn };
}

function analizar(texto, est, ops, prof = 0) {
  if (prof > MAX_PROFUNDIDAD) {
    ops.push({ op: 'push', dir: est.dir, amplio: true, refspecs: [] });
    return;
  }
  for (const seg of tokenizar(texto)) {
    const antes = ops.length;
    const movidoAntes = est.mov.v;
    let ws = seg.palabras;
    let via = null;
    // Asignaciones de entorno y envoltorios simples delante del comando.
    for (;;) {
      if (ws.length === 0) break;
      const w = ws[0].v;
      if (!ws[0].dyn && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
        ws = ws.slice(1);
        continue;
      }
      const b = nombreBase(w);
      if (ENVOLTORIOS.has(b) && !ws[0].dyn) {
        ws = ws.slice(1);
        while (ws.length && (ws[0].v.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[0].v))) ws = ws.slice(1);
        continue;
      }
      if (b === 'xargs' && !ws[0].dyn) {
        via = { xargs: true };
        ws = ws.slice(1);
        while (ws.length && ws[0].v.startsWith('-')) ws = ws.slice(1);
        continue;
      }
      break;
    }
    // Palabras con sustitución dentro de comillas dobles: se analizan aparte.
    for (const p of seg.palabras) if (p.dyn && /\$\(|`/.test(p.v)) analizar(p.v, { ...est }, ops, prof + 1);

    let reconocido = false;
    if (ws.length > 0 && !ws[0].dyn) {
      const b = nombreBase(ws[0].v);
      const dir = est.dir;
      if (CD.has(b)) {
        const arg = ws.slice(1).find((x) => !x.v.startsWith('-'));
        if (arg) est.dir = resolverDir(est.dir, arg.v, arg.dyn);
        reconocido = true;
      } else if (SHELLS.has(b)) {
        const idx = ws.findIndex((x, k) => {
          if (k === 0) return false;
          const t = x.v.toLowerCase();
          if (b === 'cmd') return t === '/c' || t === '/k';
          if (b === 'pwsh' || b === 'powershell') return t.length >= 2 && '-command'.startsWith(t);
          return /^-[a-z]*c[a-z]*$/.test(t) && !t.startsWith('--');
        });
        const codificado = (b === 'pwsh' || b === 'powershell') && ws.some((x, k) => k > 0 && x.v.length >= 2 && '-encodedcommand'.startsWith(x.v.toLowerCase()));
        if (codificado) ops.push({ op: 'push', dir, amplio: true, refspecs: [] }, { op: 'merge-pr', dir, amplio: true });
        else if (idx !== -1) {
          const script = b === 'bash' || b === 'sh' || b === 'zsh' || b === 'dash' || b === 'ksh' || b === 'fish' ? ws[idx + 1]?.v : ws.slice(idx + 1).map((x) => x.v).join(' ');
          if (script) analizar(script, { ...est }, ops, prof + 1);
          reconocido = true;
        }
      } else if (EVALS.has(b)) {
        analizar(ws.slice(1).map((x) => x.v).join(' '), { ...est }, ops, prof + 1);
        reconocido = true;
      } else if (b === 'git') {
        let i = 1;
        let dirOp = dir;
        let alias = false;
        while (i < ws.length) {
          const t = ws[i].v;
          if (t === '-C') {
            dirOp = resolverDir(dirOp, ws[i + 1]?.v, ws[i + 1]?.dyn);
            i += 2;
          } else if (/^-C./.test(t)) {
            dirOp = resolverDir(dirOp, t.slice(2), ws[i].dyn);
            i++;
          } else if (t === '-c') {
            if (/^alias\./i.test(ws[i + 1]?.v ?? '')) alias = true;
            i += 2;
          } else if (/^--(work-tree|git-dir)=/.test(t)) {
            const [clave, valor] = [t.slice(2, t.indexOf('=')), t.slice(t.indexOf('=') + 1)];
            dirOp = clave === 'work-tree' ? resolverDir(dirOp, valor, ws[i].dyn) : resolverDir(dirOp, valor.replace(/[\\/]\.git$/, ''), ws[i].dyn);
            i++;
          } else if (/^--(work-tree|git-dir)$/.test(t)) {
            const valor = ws[i + 1]?.v ?? '';
            dirOp = t === '--work-tree' ? resolverDir(dirOp, valor, ws[i + 1]?.dyn) : resolverDir(dirOp, valor.replace(/[\\/]\.git$/, ''), ws[i + 1]?.dyn);
            i += 2;
          } else if (/^--(namespace|exec-path|super-prefix|config-env)$/.test(t)) i += 2;
          else if (t.startsWith('-')) i++;
          else break;
        }
        let sub = ws[i]?.v.toLowerCase();
        // Alias definido en la config: si lleva push o es de shell (!), no se sabe qué hace: PROD.
        for (let k = 0; k < 3 && sub && !ws[i].dyn && !GIT_BUILTIN.has(sub); k++) {
          const valor = gitTexto(dirOp, ['config', '--get', `alias.${sub}`]);
          if (valor === null || valor === '') break;
          if (valor.startsWith('!') || /push/i.test(valor)) {
            alias = true;
            break;
          }
          sub = valor.split(/\s+/)[0].toLowerCase();
        }
        if (sub === 'config' && /alias\./i.test(limpiar(seg.texto)) && /push|merge|!/.test(limpiar(seg.texto))) alias = true;
        if (alias) ops.push({ op: 'push', dir: dirOp, amplio: true, refspecs: [] });
        if (sub === 'push') ops.push(analizarPush(ws, i + 1, dirOp, via));
        else if ((sub === 'subtree' || sub === 'send-pack') && /\bpush\b|send-pack/.test(limpiar(seg.texto))) ops.push({ op: 'push', dir: dirOp, amplio: true, refspecs: [] });
        reconocido = sub !== undefined && !ws[i].dyn && sub !== 'subtree' && sub !== 'send-pack' && !alias;
        if (sub && mueveRefs(sub, ws, i)) est.mov.v = true;
      } else if (b === 'gh') {
        const r = analizarGh(ws, 1, seg.texto, dir, via);
        if (r.op) ops.push(r.op);
        if (r.mueve) est.mov.v = true;
        reconocido = r.reconocido;
      } else if (SEGURAS.has(b)) reconocido = true;
    }

    if (!(ws.length > 0 && SEGURAS.has(nombreBase(ws[0].v))) && RE_API.test(limpiar(seg.texto)) && !ops.slice(antes).some((o) => o.op === 'merge-pr')) {
      ops.push({ op: 'merge-pr', dir: est.dir, pr: null, repoGh: null, amplio: true, red: true });
    }
    // Red de seguridad por texto: lo que el parser no reconoció pero nombra push o merge.
    if (!reconocido) {
      const limpio = limpiar(seg.texto);
      const nuevas = ops.slice(antes);
      // Comando que sale de una variable ($g push …): no se sabe qué es, alcanza con que nombre push o merge.
      const opaco = ws.length > 0 && ws[0].dyn;
      if ((RE_PUSH.test(limpio) || (opaco && /push/.test(limpio))) && !nuevas.some((o) => o.op === 'push')) ops.push({ op: 'push', dir: est.dir, amplio: true, refspecs: [], red: true });
      if ((RE_MERGE.test(limpio) || (opaco && /merge/.test(limpio))) && !nuevas.some((o) => o.op === 'merge-pr')) ops.push({ op: 'merge-pr', dir: est.dir, pr: null, repoGh: null, amplio: true, red: true });
    }
    for (const o of ops.slice(antes)) o.movido ??= movidoAntes;
  }
}

// ---------------------------------------------------------------------------
// Destinos
// ---------------------------------------------------------------------------

function gitTexto(dir, args) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

const sinRefsHeads = (r) => r.replace(/^refs\/heads\//, '');

/** Ramas que actualiza el push, o null si no se pueden resolver (entonces se trata como PROD). */
export function destinosDePush(op) {
  if (op.amplio) return null;
  const dir = op.dir;
  const actual = gitTexto(dir, ['symbolic-ref', '-q', '--short', 'HEAD']);
  const refspecs = op.refspecs.filter((r) => r !== '');
  if (refspecs.length === 0) {
    if (gitTexto(dir, ['config', '--get', 'push.default']) === 'matching') return null;
    if (op.remote && gitTexto(dir, ['config', '--get-all', `remote.${op.remote}.push`])) return null;
    if (!actual) return null;
    const upstream = gitTexto(dir, ['config', '--get', `branch.${actual}.merge`]);
    return [...new Set([actual, ...(upstream ? [sinRefsHeads(upstream)] : [])])];
  }
  const out = [];
  for (const r of refspecs) {
    const sinMas = r.replace(/^\+/, '');
    const k = sinMas.indexOf(':');
    const origen = k === -1 ? sinMas : sinMas.slice(0, k);
    const dst = k === -1 ? sinMas : sinMas.slice(k + 1);
    let rama = sinRefsHeads(dst === '' ? origen : dst);
    if (rama === 'HEAD' || rama === '@') rama = actual;
    if (!rama || rama.startsWith('refs/') || /[*?[\s]/.test(rama)) return null; // tags, comodines, otras refs: PROD
    out.push(rama);
  }
  return out;
}

// ¿La carpeta de la operación queda fuera del proyecto (realpath)? Entonces HEAD no es el del RQ.
function fueraDe(dir, raiz) {
  const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const norm = (p) => (process.platform === 'win32' ? real(p).toLowerCase() : real(p));
  const r = relative(norm(raiz), norm(dir));
  if (r === '..' || r.startsWith('..' + sep) || isAbsolute(r)) return true;
  // Además tiene que ser el mismo repo git que el del proyecto (un repo anidado tiene su propio HEAD).
  const top = (d) => gitTexto(d, ['rev-parse', '--show-toplevel']);
  const a = top(dir);
  const b = top(raiz);
  return !a || !b || norm(a) !== norm(b);
}

/**
 * Operaciones que publican en `comando`: [{ op: 'push'|'merge-pr', raiz, destinos, amplio?, pr?, repoGh?, dir }].
 * `raiz` = raíz del proyecto dev-lite de la carpeta donde corre; las operaciones fuera de un proyecto se omiten.
 * `destinos` = ramas que actualiza un push; `amplio: true` = no se pudo resolver (PROD por falla cerrada).
 * Para `merge-pr` los destinos se resuelven aparte (la rama base del PR).
 */
export function operaciones(comando, cwd) {
  const ops = [];
  analizar(String(comando ?? ''), { dir: resolve(cwd || '.'), mov: { v: false } }, ops);
  const out = [];
  for (const o of ops) {
    // Sin proyecto propio (carpeta ajena, remoto por URL, -R): le toca el del cwd del hook; si tampoco hay, no es asunto del plugin.
    const raiz = buscarRaiz(o.dir) ?? buscarRaiz(cwd || '.');
    if (!raiz) continue;
    if (o.op === 'push') {
      const destinos = destinosDePush(o);
      out.push({ op: 'push', raiz, dir: o.dir, destinos: destinos ?? [], amplio: destinos === null, red: o.red === true, refspecs: o.refspecs ?? [], movido: o.movido === true, fuera: fueraDe(o.dir, raiz) });
    } else {
      out.push({ op: 'merge-pr', raiz, dir: o.dir, destinos: [], amplio: o.amplio === true, pr: o.pr ?? null, repoGh: o.repoGh ?? null, red: o.red === true, movido: o.movido === true, fuera: fueraDe(o.dir, raiz), auto: o.auto === true, matchHead: o.matchHead ?? null });
    }
  }
  return out;
}

// Un campo de `gh pr view` (null si no se puede leer: PROD por falla cerrada).
function campoDePr(op, campo) {
  if (op.amplio) return null;
  const args = ['pr', 'view'];
  if (op.pr) args.push(op.pr);
  if (op.repoGh) args.push('--repo', op.repoGh);
  args.push('--json', campo, '-q', `.${campo}`);
  const r = spawnSync('gh', args, { cwd: op.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 });
  const valor = r.status === 0 ? r.stdout.trim() : '';
  return valor || null;
}

/** Rama base de un PR vía `gh` (null si no se puede leer: PROD por falla cerrada). */
export const baseDePrConGh = (op) => campoDePr(op, 'baseRefName');

/** Commit de la cabeza de un PR vía `gh` (`headRefOid`; null si no se puede leer). */
export const headDePrConGh = (op) => campoDePr(op, 'headRefOid');
