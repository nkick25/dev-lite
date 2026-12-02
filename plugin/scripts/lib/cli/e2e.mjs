// lite e2e [<spec>…] [--rq <código>]  |  lite e2e --completa [--a-mano] [--salida <carpeta donde escribir ultima-completa.yml>]
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import yaml from '../../vendor/js-yaml.mjs';
import { parsearArgs } from './args.mjs';
import { git, guardarEstado, leerEstado, rqActivo, pendientesFueraDelRq } from '../rq.mjs';
import { intentarLock, soltarLock, lockTomado, lockE2e } from '../lock.mjs';
import { RUTA_COMPLETA, SALIDA_ENTORNO, clasificarRojos, comandoConSpecs, correrComando, entornoE2e, leerCompleta, specsDelDiff } from '../e2e.mjs';

const mostrar = (io, salida) => { const t = String(salida).trimEnd(); if (t) io?.log?.(t); };

/** Corrida completa: e2e sin specs, unit_completa y sql si están declarados. Escribe docs/noche/ultima-completa.yml. */
function completa({ raiz, proyecto, io, salida = raiz }) {
  const t = proyecto?.tests ?? {};
  if (!t.e2e) throw new Error('El proyecto no declara tests.e2e en .dev-fullflow/proyecto.yml.');
  const previa = leerCompleta(salida);
  const tocado = (archivo) => {
    if (!previa?.commit) return true;
    const r = spawnSync('git', ['diff', '--name-only', previa.commit, 'HEAD', '--', archivo], { cwd: raiz, encoding: 'utf8' });
    return r.status !== 0 || r.stdout.trim() !== '';
  };
  const suites = [['e2e', t.e2e && comandoConSpecs(t.e2e, []), entornoE2e(proyecto)], ['unit_completa', t.unit_completa], ['sql', t.sql]].filter((s) => s[1]);
  const rojos = [];
  for (const [suite, comando, env] of suites) {
    const r = correrComando(raiz, comando, env);
    mostrar(io, r.salida);
    if (r.status !== 0) rojos.push(...clasificarRojos({ suite, status: r.status, salida: r.salida, previos: previa?.rojos ?? [], tocado }));
  }
  const registro = { fecha: new Date().toISOString(), commit: git(raiz, 'rev-parse', 'HEAD'), ok: rojos.length === 0, rojos };
  const ruta = join(salida, RUTA_COMPLETA);
  mkdirSync(dirname(ruta), { recursive: true });
  writeFileSync(ruta, yaml.dump(registro));
  io?.log?.(registro.ok ? `Corrida completa en verde (registrada en ${ruta}).` : `Corrida completa con ${rojos.length} rojo(s): ${rojos.map((x) => `${x.suite}/${x.clase}`).join(', ')}.`);
  if (!registro.ok) throw new Error(`La corrida completa dio rojo (ver ${ruta}).`);
}

/** `--salida <carpeta>`: tiene que ser un proyecto dev-lite (con .dev-fullflow/proyecto.yml); sin la opción, la raíz. */
function carpetaSalida(valor, raiz) {
  if (valor === undefined) return raiz;
  if (typeof valor !== 'string' || !valor) throw new Error('--salida necesita la carpeta donde escribir ultima-completa.yml.');
  const carpeta = resolve(valor);
  if (!existsSync(join(carpeta, '.dev-fullflow', 'proyecto.yml'))) throw new Error(`--salida ${carpeta} no es una carpeta del proyecto: no tiene .dev-fullflow/proyecto.yml.`);
  return carpeta;
}

export default async function e2e(args, { raiz, proyecto, io }) {
  const { opciones, pos } = parsearArgs(args);
  const esCompleta = opciones.completa !== undefined;
  const aMano = opciones['a-mano'] !== undefined;
  if (typeof opciones.completa === 'string') pos.unshift(opciones.completa); // `--completa x`: x no era su valor
  if (!proyecto?.tests?.e2e) throw new Error('El proyecto no declara tests.e2e en .dev-fullflow/proyecto.yml.');

  if (esCompleta && process.env.DEV_LITE_NOCHE !== '1' && !aMano) {
    throw new Error('La suite completa corre de noche (corrida nocturna); para correrla ahora pasá --a-mano.');
  }

  const archivoLock = lockE2e(proyecto.id);
  if (!intentarLock(archivoLock, 'lite e2e', { vence: 6 * 3600e3 })) {
    const d = lockTomado(archivoLock, { vence: 6 * 3600e3 });
    throw new Error(`E2E en curso (pid ${d?.pid ?? '?'}): esperá que termine y volvé a correr lite e2e.`);
  }
  try {
    if (esCompleta) return completa({ raiz, proyecto, io, salida: carpetaSalida(opciones.salida, raiz) });

    const codigo = (opciones.rq === true ? '' : opciones.rq) || rqActivo(raiz);
    if (!codigo) throw new Error('No hay RQ activo: pasá --rq <código>');
    const estado = leerEstado(raiz, codigo);
    const specs = pos.length ? pos : specsDelDiff(raiz, estado);
    if (specs.length === 0) throw new Error('No hay specs para correr: pasá el spec de la pantalla tocada (lite e2e e2e/<pantalla>.spec.ts). La suite entera corre de noche.');
    const comando = comandoConSpecs(proyecto.tests.e2e, specs); // valida los specs antes de correr nada
    // El commit y el árbol limpio se capturan ANTES de correr: el E2E (o algo que haga mientras corre) no puede cambiar a qué código se atribuye.
    const commit = git(raiz, 'rev-parse', 'HEAD');
    const limpio = pendientesFueraDelRq(raiz, codigo).length === 0;
    const r = correrComando(raiz, comando, entornoE2e(proyecto));
    mostrar(io, r.salida);
    if (r.status === SALIDA_ENTORNO) throw new Error('entorno no listo: el comando E2E avisó que el entorno no está levantado. No se registra el resultado; levantalo y volvé a correr.');
    estado.e2e = { commit, ok: r.status === 0, limpio, specs };
    // Un rojo del RQ (no del entorno) suma a la medición.
    if (r.status !== 0) estado.e2e_rojos = (Number.isFinite(estado.e2e_rojos) ? estado.e2e_rojos : 0) + 1;
    guardarEstado(raiz, codigo, estado);
    if (r.status !== 0) throw new Error(`E2E en rojo (salida ${r.status}) sobre ${specs.join(', ')}.`);
    io?.log?.(`E2E en verde para ${codigo} sobre ${specs.join(', ')}.`);
  } finally {
    soltarLock(archivoLock);
  }
}
