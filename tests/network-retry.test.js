const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  isNetworkError,
  isRetryableMethod,
  requestMethod,
  isExcludedUrl,
  fetchWithRetry,
  createNoticeThrottle,
  installFetchRetry,
  READ_OFFLINE_MESSAGE,
  WRITE_OFFLINE_MESSAGE,
} = require('../js/network_retry.js');

function typeError(message) {
  return new TypeError(message);
}

function abortError() {
  const error = new Error('The user aborted a request.');
  error.name = 'AbortError';
  return error;
}

function okResponse(status = 200) {
  return { ok: status >= 200 && status < 300, status };
}

function scriptedFetch(steps) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url, options });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (step instanceof Error) throw step;
    return step;
  };
  return { impl, calls };
}

function recordingSleep() {
  const waits = [];
  return { waits, sleep: async (ms) => { waits.push(ms); } };
}

test('clasifica como red los mensajes de Chrome, Safari, Firefox y React Native', () => {
  assert.equal(isNetworkError(typeError('Failed to fetch')), true);
  assert.equal(isNetworkError(typeError('Load failed')), true);
  assert.equal(isNetworkError(typeError('NetworkError when attempting to fetch resource.')), true);
  assert.equal(isNetworkError(typeError('Network request failed')), true);
  assert.equal(isNetworkError(typeError('FAILED TO FETCH')), true);
});

test('clasifica como red un aborto y cualquier error con el navegador sin conexion', () => {
  assert.equal(isNetworkError(abortError()), true);
  assert.equal(isNetworkError(new Error('Fetch is aborted')), true);
  assert.equal(isNetworkError(new Error('cualquier cosa'), { online: false }), true);
  assert.equal(isNetworkError(new SyntaxError('Unexpected token < in JSON'), { online: false }), true);
});

test('no clasifica como red errores de JS, JSON invalido ni errores genericos', () => {
  assert.equal(isNetworkError(new SyntaxError('Unexpected token < in JSON at position 0')), false);
  assert.equal(isNetworkError(new Error('Error 500 del servidor')), false);
  assert.equal(isNetworkError(new Error('Failed to fetch')), false, 'solo TypeError cuenta como fallo de fetch');
  assert.equal(isNetworkError(typeError("Cannot read properties of undefined (reading 'id')")), false);
  assert.equal(isNetworkError(typeError('Failed to fetch'), { online: true }), true);
  assert.equal(isNetworkError(null), false);
  assert.equal(isNetworkError(undefined, { online: true }), false);
});

test('solo GET y HEAD son metodos de lectura; sin metodo es GET', () => {
  assert.equal(isRetryableMethod(undefined), true);
  assert.equal(isRetryableMethod(''), true);
  assert.equal(isRetryableMethod('get'), true);
  assert.equal(isRetryableMethod('HEAD'), true);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post', 'OPTIONS']) {
    assert.equal(isRetryableMethod(method), false, method);
  }
});

test('el metodo sale de las opciones o del Request', () => {
  assert.equal(requestMethod('http://x/api/productos', undefined), 'GET');
  assert.equal(requestMethod({ url: 'http://x/api/ventas', method: 'POST' }, undefined), 'POST');
  assert.equal(requestMethod({ url: 'http://x/api/ventas', method: 'GET' }, { method: 'delete' }), 'DELETE');
});

test('GET con 2 fallos de red y luego exito hace 3 llamadas con espera creciente', async () => {
  const { impl, calls } = scriptedFetch([typeError('Failed to fetch'), typeError('Load failed'), okResponse()]);
  const { waits, sleep } = recordingSleep();
  const response = await fetchWithRetry(impl, 'http://x/api/productos/search?q=pan', {}, { sleep });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [500, 1000]);
});

test('GET que siempre falla por red hace 4 llamadas y lanza el error', async () => {
  const failure = typeError('Failed to fetch');
  const { impl, calls } = scriptedFetch([failure]);
  const { waits, sleep } = recordingSleep();
  await assert.rejects(fetchWithRetry(impl, 'http://x/api/productos/code/123', undefined, { sleep }), failure);
  assert.equal(calls.length, 4);
  assert.deepEqual(waits, [500, 1000, 2000]);
});

test('Request GET sin opciones tambien se reintenta', async () => {
  const request = { url: 'http://x/api/productos/code/789', method: 'GET' };
  const { impl, calls } = scriptedFetch([typeError('Load failed'), okResponse()]);
  const { sleep } = recordingSleep();
  await fetchWithRetry(impl, request, undefined, { sleep });
  assert.equal(calls.length, 2);
});

for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
  test(`${method} con fallo de red hace exactamente 1 llamada`, async () => {
    const failure = typeError('Failed to fetch');
    const { impl, calls } = scriptedFetch([failure, okResponse()]);
    const { waits, sleep } = recordingSleep();
    await assert.rejects(fetchWithRetry(impl, 'http://x/api/ventas', { method }, { sleep }), failure);
    assert.equal(calls.length, 1);
    assert.deepEqual(waits, []);
  });

  test(`Request ${method} con fallo de red hace exactamente 1 llamada`, async () => {
    const failure = typeError('Load failed');
    const { impl, calls } = scriptedFetch([failure, okResponse()]);
    const { sleep } = recordingSleep();
    await assert.rejects(fetchWithRetry(impl, { url: 'http://x/api/ventas', method }, undefined, { sleep }), failure);
    assert.equal(calls.length, 1);
  });
}

test('respuesta 500 o 404 en GET no se reintenta', async () => {
  for (const status of [500, 404]) {
    const { impl, calls } = scriptedFetch([okResponse(status), okResponse()]);
    const { sleep } = recordingSleep();
    const response = await fetchWithRetry(impl, 'http://x/api/productos', {}, { sleep });
    assert.equal(response.status, status);
    assert.equal(calls.length, 1);
  }
});

test('GET con error que no es de red o con aborto no se reintenta', async () => {
  for (const failure of [new SyntaxError('JSON'), abortError()]) {
    const { impl, calls } = scriptedFetch([failure, okResponse()]);
    const { sleep } = recordingSleep();
    await assert.rejects(fetchWithRetry(impl, 'http://x/api/productos', {}, { sleep }), failure);
    assert.equal(calls.length, 1);
  }
});

test('el aviso se muestra como maximo uno cada pocos segundos', () => {
  let now = 1000;
  const shouldShow = createNoticeThrottle(() => now, 5000);
  assert.equal(shouldShow(), true);
  now += 1000;
  assert.equal(shouldShow(), false);
  now += 4000;
  assert.equal(shouldShow(), true);
});

test('api/error-report queda fuera de la envoltura', () => {
  assert.equal(isExcludedUrl('https://minimarket.siacore.cl/api/error-report'), true);
  assert.equal(isExcludedUrl('https://minimarket.siacore.cl/api/productos/search?q=a'), false);
});

function fakeWindow(steps, { onLine = true } = {}) {
  const elements = new Map();
  const makeElement = () => {
    const el = {
      id: '',
      textContent: '',
      attributes: {},
      classList: { items: new Set(), add(c) { this.items.add(c); }, remove(c) { this.items.delete(c); } },
      setAttribute(name, value) { this.attributes[name] = value; },
      appendChild(child) { if (child.id) elements.set(child.id, child); return child; },
    };
    return el;
  };
  const body = makeElement();
  const head = makeElement();
  const { impl, calls } = scriptedFetch(steps);
  const win = {
    fetch: impl,
    navigator: { onLine },
    setTimeout: () => 0,
    clearTimeout: () => {},
    document: {
      body,
      head,
      createElement: () => makeElement(),
      getElementById: (id) => elements.get(id) || null,
    },
  };
  return { win, calls, elements };
}

test('la envoltura no reintenta ni avisa en api/error-report', async () => {
  const { win, calls, elements } = fakeWindow([typeError('Failed to fetch')]);
  installFetchRetry(win);
  await assert.rejects(win.fetch('http://x/api/error-report', { method: 'POST' }));
  assert.equal(calls.length, 1);
  assert.equal(elements.has('mm-net-toast'), false);
});

test('la envoltura avisa al guardar sin conexion sin reintentar', async () => {
  const { win, calls, elements } = fakeWindow([typeError('Failed to fetch')]);
  installFetchRetry(win);
  await assert.rejects(win.fetch({ url: 'http://x/api/ventas', method: 'POST' }));
  assert.equal(calls.length, 1);
  assert.equal(elements.get('mm-net-toast').textContent, WRITE_OFFLINE_MESSAGE);
});

test('la envoltura reintenta lecturas y avisa si siguen fallando', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { win, calls, elements } = fakeWindow([typeError('Load failed')]);
  installFetchRetry(win);
  const pending = assert.rejects(win.fetch('http://x/api/productos/search?q=pan'));
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(2000);
  }
  await pending;
  assert.equal(calls.length, 4);
  assert.equal(elements.get('mm-net-toast').textContent, READ_OFFLINE_MESSAGE);
});

test('network_retry.js se carga antes que scripts.js en las paginas que lo usan', () => {
  const root = path.join(__dirname, '..');
  for (const file of ['layout/footer.php', 'index.php', 'popup/licencia.php']) {
    const html = fs.readFileSync(path.join(root, file), 'utf8');
    const netAt = html.indexOf('js/network_retry.js');
    const scriptsAt = html.indexOf('js/scripts.js');
    assert.ok(netAt > -1, `${file} carga network_retry.js`);
    assert.ok(netAt < scriptsAt, `${file} carga network_retry.js antes que scripts.js`);
  }
});

test('el reporte de errores marca kind network y online', () => {
  const scripts = fs.readFileSync(path.join(__dirname, '..', 'js', 'scripts.js'), 'utf8');
  const head = scripts.slice(0, scripts.indexOf('function setupFrontendErrorReporting'));
  assert.match(head, /report\.kind = 'network'/);
  assert.match(head, /online: navigator\.onLine/);
});

test('un error de JS que solo menciona «aborted» no es de red', () => {
  assert.equal(isNetworkError(new Error('Upload aborted by validation')), false);
});
