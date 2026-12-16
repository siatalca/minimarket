const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  NETWORK_ERROR_CATEGORY,
  SUMMARY_MARKER_FILE,
  isClientNetworkReport,
  buildNetworkLogEntry,
  summarizeNetworkEntries,
  buildDailySummaryEmail,
  previousCalendarDate,
  logFileName,
  createClientNetworkErrorLog,
} = require('../server/client_network_errors.js');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mm-cortes-red-'));
}

function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function clock(iso) {
  let t = new Date(iso);
  return { now: () => t, set: (next) => { t = new Date(next); } };
}

// --- Clasificacion -----------------------------------------------------------

test('kind network es corte de red', () => {
  assert.equal(isClientNetworkReport({ source: 'frontend.fetch', message: 'cualquier cosa', kind: 'network' }), true);
});

test('mensajes de red desde frontend.* sin kind (JS viejo en cache)', () => {
  for (const message of [
    'TypeError: Failed to fetch',
    'Load failed',
    'NetworkError when attempting to fetch resource.',
    'Network request failed',
    'AbortError: The user aborted a request.',
  ]) {
    assert.equal(isClientNetworkReport({ source: 'frontend.unhandledrejection', message }), true, message);
  }
});

test('mensaje de red en la primera linea del stack tambien cuenta', () => {
  assert.equal(isClientNetworkReport({
    source: 'frontend.unhandledrejection',
    message: 'Sin mensaje',
    stack: 'TypeError: Failed to fetch\n    at searchProductsForInput (scripts.js:665)',
  }), true);
});

test('online false es corte de red', () => {
  assert.equal(isClientNetworkReport({ source: 'frontend.error', message: 'Cannot read properties of undefined', online: false }), true);
});

test('backend.* nunca es corte de red del cliente', () => {
  assert.equal(isClientNetworkReport({ source: 'backend.express', message: 'TypeError: failed to fetch' }), false);
  assert.equal(isClientNetworkReport({ source: 'backend.unhandledRejection', message: 'x', kind: 'network', online: false }), false);
});

test('error JS normal no es de red', () => {
  assert.equal(isClientNetworkReport({
    source: 'frontend.error',
    message: "TypeError: Cannot read properties of null (reading 'value')",
    stack: 'TypeError: Cannot read properties of null\n    at render (scripts.js:10)',
    online: true,
  }), false);
  assert.equal(isClientNetworkReport({ source: 'frontend.error', message: 'Unexpected token < in JSON', kind: 'error' }), false);
  assert.equal(isClientNetworkReport({ source: 'frontend.fetch', message: 'HTTP 500 Internal Server Error' }), false);
});

test('origen desconocido sin kind no se clasifica por mensaje', () => {
  assert.equal(isClientNetworkReport({ source: 'otro', message: 'Failed to fetch' }), false);
});

// --- Linea de registro ---------------------------------------------------------

test('la linea de registro no guarda stack, IP ni parametros de la URL', () => {
  const entry = buildNetworkLogEntry({
    message: 'TypeError: Failed to fetch',
    stack: 'secreto en stack',
    ip: '10.0.0.1',
    url: 'https://minimarket.siacore.cl/api/products/search?q=leche&token=abc',
    method: 'get',
    user_agent: 'Mozilla/5.0 (Linux; Android 14)',
    caja: '2',
    user: 'thiare',
    online: true,
  }, new Date('2026-12-16T21:36:30Z'));
  assert.equal(entry.categoria, NETWORK_ERROR_CATEGORY);
  assert.equal(entry.fecha, '2026-12-16');
  assert.equal(entry.hora, '18');
  assert.equal(entry.ruta, '/api/products/search');
  assert.equal(entry.metodo, 'GET');
  assert.equal(entry.usuario, 'thiare');
  assert.equal(entry.online, true);
  const serialized = JSON.stringify(entry);
  assert.ok(!serialized.includes('secreto'));
  assert.ok(!serialized.includes('10.0.0.1'));
  assert.ok(!serialized.includes('token=abc'));
});

// --- Resumen -------------------------------------------------------------------

test('resumen cuenta por usuario y por hora', () => {
  const entries = [
    { usuario: 'thiare', hora: '18' },
    { usuario: 'thiare', hora: '18' },
    { usuario: 'valentina', hora: '09' },
    { usuario: 'thiare', hora: '20' },
    { usuario: '', hora: '09' },
  ];
  const summary = summarizeNetworkEntries(entries);
  assert.equal(summary.total, 5);
  assert.deepEqual(summary.byUser, [
    { user: 'thiare', count: 3 },
    { user: '(sin usuario)', count: 1 },
    { user: 'valentina', count: 1 },
  ]);
  assert.deepEqual(summary.byHour, [
    { hour: '09', count: 2 },
    { hour: '18', count: 2 },
    { hour: '20', count: 1 },
  ]);
  const email = buildDailySummaryEmail('2026-12-15', summary);
  assert.match(email.subject, /2026-12-15/);
  assert.match(email.text, /- thiare: 3/);
  assert.match(email.text, /- 18:00-18:59: 2/);
});

test('dia anterior cruza meses y anos', () => {
  assert.equal(previousCalendarDate('2026-03-01'), '2026-02-28');
  assert.equal(previousCalendarDate('2027-01-01'), '2026-12-31');
});

// --- Registro, resumen diario y rotacion -------------------------------------------

test('envia el resumen del dia anterior una sola vez, tambien tras reiniciar', async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const c = clock('2026-12-15T21:00:00Z'); // 18:00 en Chile
  const sent = [];
  const send = async (subject, text) => { sent.push({ subject, text }); return true; };

  const log1 = createClientNetworkErrorLog({ logDir: dir, send, now: c.now });
  await log1.record({ user: 'thiare', message: 'Failed to fetch', url: '/api/x', method: 'GET' });
  c.set('2026-12-15T23:10:00Z'); // 20:10 en Chile
  await log1.record({ user: 'thiare', message: 'Load failed' });
  await log1.record({ user: 'valentina', message: 'Load failed' });

  c.set('2026-12-16T10:00:00Z'); // 07:00: aun no
  assert.equal(await log1.checkDailySummary(), 'early');
  assert.equal(sent.length, 0);

  c.set('2026-12-16T12:00:00Z'); // 09:00
  assert.equal(await log1.checkDailySummary(), 'sent');
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /2026-12-15: 3 corte/);
  assert.match(sent[0].text, /- thiare: 2/);
  assert.match(sent[0].text, /- 20:00-20:59: 2/);

  assert.equal(await log1.checkDailySummary(), 'already');
  // Proceso nuevo (reinicio): lee la marca del archivo y no reenvia.
  const log2 = createClientNetworkErrorLog({ logDir: dir, send, now: c.now });
  assert.equal(await log2.checkDailySummary(), 'already');
  assert.equal(sent.length, 1);
  assert.ok(fs.existsSync(path.join(dir, SUMMARY_MARKER_FILE)));
});

test('sin cortes el dia anterior no manda correo', async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const c = clock('2026-12-16T12:00:00Z');
  let calls = 0;
  const log = createClientNetworkErrorLog({ logDir: dir, send: async () => { calls += 1; return true; }, now: c.now });
  assert.equal(await log.checkDailySummary(), 'empty');
  assert.equal(calls, 0);
});

test('si el correo no sale, se reintenta en la siguiente revision', async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const c = clock('2026-12-15T21:00:00Z');
  let ok = false;
  let calls = 0;
  const log = createClientNetworkErrorLog({ logDir: dir, send: async () => { calls += 1; return ok; }, now: c.now });
  await log.record({ user: 'thiare', message: 'Failed to fetch' });
  c.set('2026-12-16T12:00:00Z');
  assert.equal(await log.checkDailySummary(), 'not-sent');
  ok = true;
  assert.equal(await log.checkDailySummary(), 'sent');
  assert.equal(await log.checkDailySummary(), 'already');
  assert.equal(calls, 2);
});

test('rotacion borra solo archivos cortes-red de mas de 14 dias', async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const keep = [
    logFileName('2026-12-16'),
    logFileName('2026-12-02'),
    'backend-hidden-out.log',
    'cortes-red-2020-01-01.txt',
    SUMMARY_MARKER_FILE,
  ];
  const old = [logFileName('2026-12-01'), logFileName('2025-01-01')];
  for (const name of [...keep, ...old]) fs.writeFileSync(path.join(dir, name), 'x');
  const c = clock('2026-12-16T12:00:00Z');
  const log = createClientNetworkErrorLog({ logDir: dir, send: async () => true, now: c.now });
  const removed = await log.rotate();
  assert.deepEqual(removed.sort(), old.sort());
  assert.deepEqual(fs.readdirSync(dir).sort(), keep.sort());
});

test('el registro escribe una linea JSON por evento en el archivo del dia', async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const c = clock('2026-12-16T21:36:30Z');
  const log = createClientNetworkErrorLog({ logDir: dir, send: async () => true, now: c.now });
  await Promise.all([
    log.record({ user: 'a', message: 'Failed to fetch' }),
    log.record({ user: 'b', message: 'Load failed' }),
  ]);
  const lines = fs.readFileSync(path.join(dir, logFileName('2026-12-16')), 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map((line) => JSON.parse(line).usuario).sort(), ['a', 'b']);
});

test('un error real que solo menciona «aborted» no es corte de red', () => {
  assert.equal(isClientNetworkReport({ source: 'frontend.window.error', message: 'Upload aborted by validation' }), false);
  assert.equal(isClientNetworkReport({ source: 'frontend.unhandledrejection', message: 'The user aborted a request.' }), true);
});

test('el registro diario tiene tope de tamano (endpoint publico)', async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const c = clock('2026-12-16T21:36:30Z');
  const log = createClientNetworkErrorLog({ logDir: dir, send: async () => true, now: c.now, maxFileBytes: 1 });
  await log.record({ user: 'a', message: 'Failed to fetch' });
  await log.record({ user: 'b', message: 'Failed to fetch' });
  await log.record({ user: 'c', message: 'Failed to fetch' });
  const lines = fs.readFileSync(path.join(dir, logFileName('2026-12-16')), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
});
