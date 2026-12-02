// Parser mínimo de argumentos: `--clave valor` y posicionales.
// `opts.listas`: claves que admiten varios valores hasta el próximo flag (devuelven un array).
export function parsearArgs(args, opts = {}) {
  const listas = opts.listas ?? [];
  const opciones = {};
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const clave = args[i].slice(2);
      if (listas.includes(clave)) {
        const vals = [];
        while (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) vals.push(args[++i]);
        opciones[clave] = vals;
      } else {
        opciones[clave] = args[i + 1] !== undefined && !args[i + 1].startsWith('--') ? args[++i] : true;
      }
    } else pos.push(args[i]);
  }
  return { opciones, pos };
}
