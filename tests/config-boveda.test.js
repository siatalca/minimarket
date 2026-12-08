'use strict';

// M-060: server/config.js avisa (sin valores) cuando DTE_CERT_SECRET no llega en el entorno, y no avisa cuando
// llega (por ejemplo desde la boveda sia-boveda). Se ejecuta en un proceso hijo con un preload que reemplaza dotenv,
// para no leer el server/.env real; JWT_SECRET se fija para no tocar server/.jwt_secret.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

const CONFIG_PATH = path.join(__dirname, '..', 'server', 'config.js');
const PRELOAD = path.join(__dirname, 'helpers', 'sin-dotenv.js');
const AVISO = 'DTE_CERT_SECRET no esta en el entorno';

function runConfig(extraEnv) {
  const env = { ...process.env, NODE_ENV: 'development', JWT_SECRET: 'jwt-de-prueba-para-config-m060-0123456789' };
  delete env.DTE_CERT_SECRET;
  Object.assign(env, extraEnv);
  const script = `const { config } = require(${JSON.stringify(CONFIG_PATH)});`
    + 'process.stdout.write(JSON.stringify({ derivada: config.dte.certSecret === process.env.JWT_SECRET + "_dte_cert_secret",'
    + ' igual: config.dte.certSecret === process.env.DTE_CERT_SECRET }));';
  const result = spawnSync(process.execPath, ['-r', PRELOAD, '-e', script], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return { stderr: result.stderr, out: JSON.parse(result.stdout) };
}

test('sin DTE_CERT_SECRET: avisa una vez y sigue usando la clave derivada de JWT_SECRET', () => {
  const { stderr, out } = runConfig({});
  const lineas = stderr.split(/\r?\n/).filter((l) => l.includes(AVISO));
  assert.equal(lineas.length, 1);
  assert.match(lineas[0], /npm run start:boveda/);
  assert.match(lineas[0], /iniciar_servicios_ocultos\.bat/);
  assert.ok(!stderr.includes('jwt-de-prueba-para-config-m060'), 'el aviso no debe mostrar valores');
  assert.equal(out.derivada, true);
});

test('con DTE_CERT_SECRET en el entorno: no avisa y usa ese valor', () => {
  const { stderr, out } = runConfig({ DTE_CERT_SECRET: 'clave-dte-de-prueba-m060' });
  assert.ok(!stderr.includes(AVISO));
  assert.equal(out.igual, true);
});
