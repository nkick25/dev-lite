import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { textosDelUsuario, fraseValida } from '../plugin/scripts/lib/frase.mjs';
import okProd from '../plugin/scripts/lib/cli/ok-prod.mjs';
import { guardarEstado, leerEstado } from '../plugin/scripts/lib/rq.mjs';
import { repoTemporal } from './helpers.mjs';

// Los tests usan transcripts fuera de ~/.claude/projects.
process.env.DEV_LITE_TEST = '1';
// El fixture tiene timestamps de 2099: siempre posteriores al commit del repo temporal.
const transcript = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'transcript-ok.jsonl');

test('frase literal del usuario es válida; paráfrasis no', async () => {
  const textos = await textosDelUsuario(transcript);
  assert.equal(fraseValida('Dale, pasalo a PROD', textos), true);
  assert.equal(fraseValida('dale pasalo a prod ya', textos), false);
});

test('una oración entera de un mensaje largo vale', async () => {
  const textos = await textosDelUsuario(transcript);
  assert.equal(fraseValida('Pasalo cuando quieras', textos), true);
});

test('lo que sólo está en un tool_result o en un system-reminder no vale', async () => {
  const textos = await textosDelUsuario(transcript);
  assert.equal(fraseValida('Aprobado para PROD ya mismo', textos), false);
  assert.equal(fraseValida('Autorizo el pase a producción ahora', textos), false);
  assert.equal(textos.some((t) => t.includes('system-reminder')), false);
});

function repoConRq(codigos) {
  const r = repoTemporal();
  for (const c of codigos) guardarEstado(r.raiz, c, { codigo: c, tipo: 'rq', titulo: c, transcripts: [] });
  return r;
}

function transcriptCon(timestamp, texto) {
  const ruta = join(mkdtempSync(join(tmpdir(), 'dl-tr-')), 't.jsonl');
  writeFileSync(ruta, JSON.stringify({ type: 'user', timestamp, message: { role: 'user', content: texto } }) + '\n');
  return ruta;
}

test('ok-prod con frase válida deja estado.ok_prod.frase', async () => {
  const r = repoConRq(['A-1']);
  try {
    await okProd(['Dale, pasalo a PROD', '--rq', 'A-1', '--transcript', transcript], { raiz: r.raiz, io: { log() {} } });
    assert.equal(leerEstado(r.raiz, 'A-1').ok_prod.frase, 'Dale, pasalo a PROD');
    assert.match(leerEstado(r.raiz, 'A-1').ok_prod.commit, /^[0-9a-f]{40}$/);
  } finally { r.limpiar(); }
});

test('ok-prod rechaza una frase que el usuario no dijo', async () => {
  const r = repoConRq(['A-1']);
  try {
    await assert.rejects(okProd(['dale pasalo a prod ya', '--rq', 'A-1', '--transcript', transcript], { raiz: r.raiz, io: {} }), /no figura/);
  } finally { r.limpiar(); }
});

test('ok-prod rechaza la frase ya usada para otro RQ', async () => {
  const r = repoConRq(['A-1', 'B-2']);
  try {
    await okProd(['Dale, pasalo a PROD', '--rq', 'A-1', '--transcript', transcript], { raiz: r.raiz, io: {} });
    await assert.rejects(okProd(['Dale, pasalo a PROD', '--rq', 'B-2', '--transcript', transcript], { raiz: r.raiz, io: {} }), /otro RQ/);
  } finally { r.limpiar(); }
});

test('la misma frase con otra puntuación tampoco sirve para otro RQ', async () => {
  const r = repoConRq(['A-1', 'B-2']);
  try {
    await okProd(['Dale, pasalo a PROD', '--rq', 'A-1', '--transcript', transcript], { raiz: r.raiz, io: {} });
    await assert.rejects(okProd(['dale pasalo a prod', '--rq', 'B-2', '--transcript', transcript], { raiz: r.raiz, io: {} }), /otro RQ/);
    await assert.rejects(okProd(['Dale... pasalo a PROD!!', '--rq', 'B-2', '--transcript', transcript], { raiz: r.raiz, io: {} }), /otro RQ/);
  } finally { r.limpiar(); }
});

test('ok-prod sin transcript disponible falla con un error claro', async () => {
  const r = repoConRq(['A-1']);
  const previo = process.env.CLAUDE_TRANSCRIPT_PATH;
  delete process.env.CLAUDE_TRANSCRIPT_PATH;
  try {
    await assert.rejects(okProd(['Dale, pasalo a PROD', '--rq', 'A-1'], { raiz: r.raiz, io: {} }), /transcript/i);
  } finally {
    if (previo !== undefined) process.env.CLAUDE_TRANSCRIPT_PATH = previo;
    r.limpiar();
  }
});

test('ok-prod toma la ruta de CLAUDE_TRANSCRIPT_PATH', async () => {
  const r = repoConRq(['A-1']);
  const previo = process.env.CLAUDE_TRANSCRIPT_PATH;
  process.env.CLAUDE_TRANSCRIPT_PATH = transcript;
  try {
    await okProd(['Dale, pasalo a PROD', '--rq', 'A-1'], { raiz: r.raiz, io: {} });
    assert.ok(leerEstado(r.raiz, 'A-1').ok_prod);
  } finally {
    if (previo === undefined) delete process.env.CLAUDE_TRANSCRIPT_PATH; else process.env.CLAUDE_TRANSCRIPT_PATH = previo;
    r.limpiar();
  }
});

test('una frase anterior al último commit se rechaza; la posterior se acepta', async () => {
  const r = repoConRq(['A-1']);
  try {
    await assert.rejects(okProd(['Dale', '--rq', 'A-1', '--transcript', transcriptCon('2000-01-01T00:00:00.000Z', 'Dale')], { raiz: r.raiz, io: {} }), /después del último commit/);
    await okProd(['Dale', '--rq', 'A-1', '--transcript', transcriptCon('2099-01-01T00:00:00.000Z', 'Dale')], { raiz: r.raiz, io: {} });
    assert.equal(leerEstado(r.raiz, 'A-1').ok_prod.frase, 'Dale');
  } finally { r.limpiar(); }
});

test('un transcript fuera de ~/.claude/projects se rechaza sin DEV_LITE_TEST', async () => {
  const r = repoConRq(['A-1']);
  delete process.env.DEV_LITE_TEST;
  try {
    await assert.rejects(okProd(['Dale, pasalo a PROD', '--rq', 'A-1', '--transcript', transcript], { raiz: r.raiz, io: {} }), /dentro de/);
  } finally { process.env.DEV_LITE_TEST = '1'; r.limpiar(); }
});
