// M-058: entrar sin caja para cajeros y administradores (solo productos e inventario). Pruebas de pantalla.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const api = require('../js/acceso_sia');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    snapshot() { return Object.fromEntries(values.entries()); },
  };
}

const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const loginSinCaja = {
  token: 'a', refresh_token: 'r', token_expires_in: 7200, refresh_expires_in: 28800, id: 7, username: 'Cajero',
  user_login: 'cajero1', es_administrador: 0, sucursal_id: 1, permisos: { productos_crear: 1 },
  reservation_token: null, review_mode: null, acceso_sia: true, numero_caja: null, modo_acceso: 'sin_caja',
};

const run = (status, body) => api.requestLogin({
  fetchImpl: async () => jsonResponse(status, body), apiUrl: '/', username: 'cajero1', password: 'clave',
});

test('login 200 del contrato: acepta sin_caja y sia; rechaza modo ausente o desconocido', async () => {
  assert.equal((await run(200, loginSinCaja)).ok, true);
  assert.equal((await run(200, { ...loginSinCaja, modo_acceso: 'sia' })).ok, true);
  for (const modo of [undefined, null, '', 'normal', 'SIN_CAJA']) {
    const result = await run(200, { ...loginSinCaja, modo_acceso: modo });
    assert.equal(result.ok, false, String(modo));
    assert.match(result.message, /Respuesta inesperada/);
  }
});

test('mensajes de error del login sin caja', async () => {
  assert.match((await run(403, { code: 'SIN_CAJA_SIN_PERMISOS' })).message, /no tiene permisos de productos ni de inventario/);
  assert.match((await run(403, { code: 'USER_DISABLED' })).message, /desactivado/);
  assert.equal((await run(401, { code: 'CREDENCIALES' })).message, 'Usuario o contraseña incorrecta.');
});

test('errores durante la sesión: textos claros y nada para códigos ajenos', () => {
  assert.match(api.describeSessionError(403, { code: 'ACCESO_SIN_CAJA_RESTRINGIDO' }), /no está disponible al entrar sin caja/);
  assert.match(api.describeSessionError(403, { code: 'SIN_CAJA_SIN_PERMISO' }), /No tienes permiso/);
  assert.match(api.describeSessionError(400, { code: 'MOTIVO_REQUERIDO' }), /motivo/);
  assert.match(api.describeSessionError(401, { code: 'USER_DISABLED' }), /desactivado/);
  assert.match(api.describeSessionError(403, { code: 'ACCESO_SIA_SIN_CAJA' }), /requiere una caja/);
  assert.equal(api.describeSessionError(403, { code: 'OTRO' }), null);
  assert.equal(api.describeSessionError(500, null), null);
});

test('la marca guarda el modo; sin modo válido queda el restringido; al salir se borra y vuelve la caja', () => {
  const local = memoryStorage({ n_caja: '2' });
  api.markSession(local, 'sin_caja');
  assert.equal(api.getSessionMode(local), 'sin_caja');
  assert.equal(api.isSinCajaRestricted(local), true);
  api.clearSession(local);
  assert.deepEqual(local.snapshot(), { n_caja: '2' });

  const sia = memoryStorage();
  api.markSession(sia, 'sia');
  assert.equal(api.isSinCajaRestricted(sia), false);

  const raro = memoryStorage();
  api.markSession(raro, 'cualquiera');
  assert.equal(api.getSessionMode(raro), 'sin_caja');
});

test('sesión SIA anterior sin modo: amplia solo para admin_sia', () => {
  assert.equal(api.getSessionMode(memoryStorage({ acceso_sia: '1', user: 'admin_sia' })), 'sia');
  assert.equal(api.getSessionMode(memoryStorage({ acceso_sia: '1', user: 'cajero1' })), 'sin_caja');
  assert.equal(api.getSessionMode(memoryStorage({ user: 'cajero1' })), null);
});

test('vista sin caja de un cajero con permisos parciales', () => {
  const view = api.buildSinCajaView({ productos_crear: 1, inventario_ajustar: 1, ventas_cobrar_ticket: 1 }, 0);
  assert.deepEqual(view.product, { add: true, modify: false, dep: true, catalog: true });
  assert.deepEqual(view.inventory, { add: false, adjust: true, movements: false });
  assert.deepEqual(view.sections, { product: true, inventory: true });
});

test('cajero solo con un permiso de inventario: ve el catálogo (lectura) y su opción de inventario', () => {
  const view = api.buildSinCajaView({ inventario_movimientos: 1 }, 0);
  assert.deepEqual(view.product, { add: false, modify: false, dep: false, catalog: true });
  assert.deepEqual(view.inventory, { add: false, adjust: false, movements: true });
});

test('administrador ve todo lo permitido sin caja aunque sus permisos vengan vacíos', () => {
  const view = api.buildSinCajaView({}, 1);
  assert.deepEqual(view.product, { add: true, modify: true, dep: true, catalog: true });
  assert.deepEqual(view.inventory, { add: true, adjust: true, movements: true });
});

test('sin permisos de productos ni inventario no hay secciones', () => {
  const view = api.buildSinCajaView({ ventas_cobrar_ticket: 1, reportes_ver: 1 }, 0);
  assert.deepEqual(view.sections, { product: false, inventory: false });
});

test('isAllowedInSession: restringe solo la sesión sin_caja; admin_sia y sesiones normales siguen igual', () => {
  const sinCaja = memoryStorage({
    acceso_sia: '1', acceso_sia_modo: 'sin_caja', user_is_admin: '0',
    user_permissions: JSON.stringify({ productos_modificar: 1 }),
  });
  assert.equal(api.isAllowedInSession(sinCaja, 'section', 'product'), true);
  assert.equal(api.isAllowedInSession(sinCaja, 'section', 'inventory'), false);
  assert.equal(api.isAllowedInSession(sinCaja, 'section', 'reports'), false);
  assert.equal(api.isAllowedInSession(sinCaja, 'product', 'modify'), true);
  assert.equal(api.isAllowedInSession(sinCaja, 'product', 'remove'), false);
  assert.equal(api.isAllowedInSession(sinCaja, 'product', 'promo'), false);
  assert.equal(api.isAllowedInSession(sinCaja, 'product', 'import'), false);

  const sia = memoryStorage({ acceso_sia: '1', acceso_sia_modo: 'sia', user_permissions: '{}' });
  assert.equal(api.isAllowedInSession(sia, 'section', 'reports'), true);
  assert.equal(api.isAllowedInSession(memoryStorage(), 'product', 'remove'), true);

  const roto = memoryStorage({ acceso_sia: '1', acceso_sia_modo: 'sin_caja', user_permissions: '{no json' });
  assert.equal(api.isAllowedInSession(roto, 'section', 'product'), false);
});

test('applySinCajaView oculta lo no permitido y lo desconocido', () => {
  const make = (area, key) => {
    const attrs = { 'data-sin-caja-area': area, 'data-sin-caja-key': key };
    return {
      attrs,
      getAttribute: (name) => (name in attrs ? attrs[name] : null),
      setAttribute: (name, value) => { attrs[name] = value; },
      removeAttribute: (name) => { delete attrs[name]; },
    };
  };
  const elements = [make('section', 'product'), make('product', 'remove'), make('product', 'add'), make('otra', 'x'),
    make('product', 'toString')];
  elements[2].attrs['data-sin-caja-oculto'] = '1';
  const doc = { querySelectorAll: () => elements };
  api.applySinCajaView(doc, api.buildSinCajaView({ productos_crear: 1 }, 0));
  const hidden = elements.map((el) => el.attrs['data-sin-caja-oculto'] === '1');
  assert.deepEqual(hidden, [false, true, false, true, true]);
});

test('el home marca el modo restringido con su propio aviso', () => {
  const classes = new Set();
  const children = [];
  const doc = {
    body: { classList: { add: (c) => classes.add(c) } },
    getElementById: () => null,
    querySelector: () => ({ appendChild: (c) => children.push(c) }),
    createElement: () => ({ setAttribute() {}, classList: { add() {} } }),
  };
  api.applyHomeMode(doc, true);
  assert.ok(classes.has('acceso-sia-mode') && classes.has('sin-caja-restringido'));
  assert.equal(children[0].textContent, 'Sin caja · productos e inventario');
});

test('pantalla: botones con su área, cámara en los seis campos y CSS que oculta lo restringido', () => {
  const productos = read('content/productos.php');
  const inventario = read('content/inventario.php');
  const header = read('layout/header.php');
  for (const key of ['add', 'modify', 'remove', 'dep', 'promo', 'import', 'catalog']) {
    assert.match(productos, new RegExp(`data-sin-caja-area="product" data-sin-caja-key="${key}" onclick="showSectioninventario\\('${key}'\\)"`), key);
  }
  for (const [id, key] of [['inventory-nuevo-btn', 'add'], ['inventory-ajustar-btn', 'adjust'], ['inventory-movimientos-btn', 'movements']]) {
    assert.match(inventario, new RegExp(`id="${id}" data-sin-caja-area="inventory" data-sin-caja-key="${key}"`), id);
  }
  assert.match(header, /id="nav-product-btn"[^>]*data-sin-caja-area="section" data-sin-caja-key="product"/);
  assert.match(header, /id="nav-inventory-btn"[^>]*data-sin-caja-area="section" data-sin-caja-key="inventory"/);
  const html = productos + inventario;
  for (const target of ['product-code', 'product-modify-search', 'product-edit-code', 'catalog-search-input',
    'inventory-code-input', 'inventory-adjust-code-input']) {
    assert.match(html, new RegExp(`id="${target}"`), target);
    assert.match(html, new RegExp(`data-camera-scan-target="${target}"`), target);
  }
  const css = read('css/styleshome.css');
  for (const sel of ['#nav-shopping-btn', '#nav-configuration-btn', '#nav-cut-btn', '#nav-reports-btn', '[data-sin-caja-oculto]']) {
    assert.ok(css.includes(`body.sin-caja-restringido ${sel}`), sel);
  }
});

test('el ajuste sin caja no envía caja_id y la tabla de movimientos muestra «Sin caja»', () => {
  const scripts = read('js/scripts.js');
  assert.equal((scripts.match(/\.\.\.\(isSinCajaRestrictedSession\(\) \? \{\} : \{ caja_id: cajaId \}\)/g) || []).length, 2);
  assert.doesNotMatch(scripts, /^\s*caja_id: cajaId,/m);
  assert.match(scripts, /Number\(row\.sin_caja \|\| 0\) === 1 \? 'Sin caja'/);
});

test('el arranque sin caja no inicia el cobro de Ventas (popup.js sale al cargar)', () => {
  const footer = read('layout/footer.php');
  assert.match(footer, /^<script src="\.\/js\/popup\.js\?v=\d+[a-z]?"><\/script>/m);
  assert.doesNotMatch(footer, /document\.write/);
  const header = read('layout/header.php');
  assert.match(header, /acceso_sia\.js/, 'acceso_sia.js se carga en el head, antes que popup.js');
  const popup = read('js/popup.js');
  assert.match(popup, /^document\.addEventListener\("DOMContentLoaded", \(\) => \{\s*\/\/[^\n]*\n\s*if \(window\.MinimarketAccesoSia\?\.isSinCajaRestricted\?\.\(localStorage\)\) return;/);
});

test('Movimientos sin caja oculta y no pide ventas ni más vendidos', () => {
  const scripts = read('js/scripts.js');
  assert.match(scripts, /const SIN_CAJA_HIDDEN_MOVEMENT_TYPES = \['venta', 'top_sold'\];/);
  assert.match(scripts, /if \(isSinCajaRestrictedSession\(\) && SIN_CAJA_HIDDEN_MOVEMENT_TYPES\.includes\(movementType\)\) \{/);
});
