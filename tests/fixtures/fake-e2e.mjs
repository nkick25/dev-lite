// Comando E2E de mentira para los tests: sale con FAKE_E2E (0, 1 o 78) y repite sus argumentos.
// FAKE_E2E_SALIDA, si está, se imprime tal cual (para simular la salida de Playwright).
console.log(`args: ${JSON.stringify(process.argv.slice(2))}`);
if (process.env.FAKE_E2E_SALIDA) console.log(process.env.FAKE_E2E_SALIDA);
process.exit(Number(process.env.FAKE_E2E ?? 0));
