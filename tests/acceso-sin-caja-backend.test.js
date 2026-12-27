// M-058 B1: acceso sin caja para cajeros y administradores (solo productos e inventario).
// 1) Reglas puras de server/acceso_sin_caja.js.
// 2) Recorrido de TODAS las rutas registradas en server.js, tienda_routes.js y tienda_admin.js:
//    cada una esta en la lista blanca o responde 403 a un token 'sin_caja'.
// 3) server.js real cargado con una base y una configuracion falsas (sin MariaDB): login,
//    refresco, control de token y rutas de productos e inventario por HTTP.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');

const serverDir = path.join(__dirname, '..', 'server');
const jwt = require(path.join(serverDir, 'node_modules', 'jsonwebtoken'));
const bcrypt = require(path.join(serverDir, 'node_modules', 'bcryptjs'));

const sinCaja = require('../server/acceso_sin_caja');
const { applyInventoryDelta, isInventoryAdjustment } = require('../server/inventory_core');
const { isTiendaPath } = require('../server/tienda_routes');

const ROUTE_FILES = ['server.js', 'tienda_routes.js', 'tienda_admin.js'];
const sources = Object.fromEntries(ROUTE_FILES.map((file) => [file, fs.readFileSync(path.join(serverDir, file), 'utf8')]));

// --- Rutas registradas -------------------------------------------------------------------
const ROUTE_LITERAL_RE = /^[ \t]*(?:app|router)\.(get|post|put|patch|delete|all)\(\s*(['"`])([^'"`]+)\2/;
const ROUTE_ANY_RE = /^[ \t]*(?:app|router)\.(get|post|put|patch|delete|all)\(/;

function registeredRoutes() {
  const routes = [];
  const dynamic = [];
  for (const file of ROUTE_FILES) {
    sources[file].split('\n').forEach((line, i) => {
      if (/^\s*\/\//.test(line) || !ROUTE_ANY_RE.test(line)) return;
      const match = line.match(ROUTE_LITERAL_RE);
      if (!match) {
        dynamic.push(`${file}:${i + 1}`);
        return;
      }
      routes.push({ file, line: i + 1, method: match[1].toUpperCase(), path: match[3] });
    });
  }
  return { routes, dynamic };
}

function concretePath(routePath) {
  return routePath.replace(/:[^/]+/g, 'x1');
}

function isAllowlisted(route) {
  return sinCaja.SIN_CAJA_ALLOWED_ROUTES.some((r) => r.method === route.method && r.path === route.path);
}

const ADMIN_ROW = { id: 9, user: 'jefe', es_administrador: 1, activo: 1 };

// --- 1) Reglas puras ---------------------------------------------------------------------
test('lista blanca exacta del contrato M-058', () => {
  assert.deepEqual(
    sinCaja.SIN_CAJA_ALLOWED_ROUTES.map((r) => `${r.method} ${r.path} ${r.permission}`),
    [
      'POST /api/login sesion',
      'POST /api/auth/refresh sesion',
      'POST /api/auth/logout sesion',
      'GET /api/getInfo sesion',
      'GET /api/getCajas sesion',
      'POST /api/error-report sesion',
      'GET /api/productos lectura',
      'GET /api/productos/code/:code lectura',
      'GET /api/productos/search lectura',
      'GET /api/productos/name/:name lectura',
      'GET /api/productos/catalog lectura',
      'GET /api/departamentos lectura',
      'GET /api/service-suppliers lectura',
      'GET /api/scanner-settings lectura',
      'POST /api/productos productos_crear',
      'POST /api/departamentos productos_crear',
      'PUT /api/productos/:code productos_modificar',
      'PUT /api/productos/:code/inventory inventario',
      'GET /api/inventory/movements inventario_movimientos',
    ]
  );
  assert.equal(sinCaja.SIN_CAJA_SCOPE, 'sin_caja');
  assert.equal(sinCaja.SIN_CAJA_SESSION_MODE, 'sin_caja');
});

test('comparacion exacta: mayusculas, una / final, :param no vacio, metodos no listados', () => {
  const allowed = [
    ['GET', '/api/productos'],
    ['GET', '/api/productos/'],
    ['GET', '/api/productos/code/7801234'],
    ['GET', '/api/productos/code/7801234/'],
    ['PUT', '/api/productos/7801234'],
    ['PUT', '/api/productos/7801234/inventory'],
    ['GET', '/api/inventory/movements'],
  ];
  for (const [method, p] of allowed) assert.ok(sinCaja.findSinCajaRoute(method, p), `${method} ${p}`);
  const denied = [
    ['GET', '/API/productos'],
    ['GET', '/api/Productos'],
    ['GET', '/api/productos//'],
    ['GET', '/api/productos/code/'],
    ['GET', '/api/productos/code//'],
    ['PUT', '/api/productos/'],
    ['PUT', '/api/productos//inventory'],
    ['HEAD', '/api/productos'],
    ['PATCH', '/api/productos/1'],
    ['DELETE', '/api/productos/1'],
    ['get', '/api/productos'],
    ['OPTIONS', '/api/productos'],
    ['GET', '/api/productos/export.csv'],
    ['GET', '/api/productos/1'],
    ['POST', '/api/productos/import'],
  ];
  for (const [method, p] of denied) {
    assert.equal(sinCaja.findSinCajaRoute(method, p), null, `${method} ${p}`);
    const decision = sinCaja.decideSinCajaAccess({ method, path: p, body: {}, user: ADMIN_ROW });
    assert.equal(decision.status, 403, `${method} ${p}`);
    assert.equal(decision.body.code, 'ACCESO_SIN_CAJA_RESTRINGIDO');
  }
});

test('permisos por ruta: administrador todo lo listado, cajero el permiso exacto', () => {
  const cajera = { id: 2, user: 'cajera', es_administrador: 0, activo: 1, productos_modificar: 1, inventario_agregar_mercancia: 1 };
  const decide = (method, p, user, body = {}) => sinCaja.decideSinCajaAccess({ method, path: p, body, user });
  // Lecturas: cualquier permiso de productos o inventario.
  for (const p of ['/api/productos', '/api/productos/search', '/api/productos/catalog', '/api/departamentos',
    '/api/service-suppliers', '/api/scanner-settings', '/api/productos/code/1', '/api/productos/name/arroz']) {
    assert.equal(decide('GET', p, cajera).allowed, true, p);
    assert.equal(decide('GET', p, { ...cajera, productos_modificar: 0, inventario_agregar_mercancia: 0, inventario_reportes_existencia: 1 }).allowed, true, p);
    assert.equal(decide('GET', p, { id: 3, es_administrador: 0, activo: 1, ventas_historial: 1 }).body.code, 'SIN_CAJA_SIN_PERMISO', p);
  }
  assert.equal(decide('POST', '/api/productos', cajera).body.code, 'SIN_CAJA_SIN_PERMISO');
  assert.equal(decide('POST', '/api/productos', { ...cajera, productos_crear: 1 }).allowed, true);
  assert.equal(decide('POST', '/api/departamentos', cajera).body.code, 'SIN_CAJA_SIN_PERMISO');
  assert.equal(decide('POST', '/api/departamentos', { ...cajera, productos_crear: 1 }).allowed, true);
  assert.equal(decide('PUT', '/api/productos/1', cajera).allowed, true);
  assert.equal(decide('PUT', '/api/productos/1', { ...cajera, productos_modificar: 0 }).body.code, 'SIN_CAJA_SIN_PERMISO');
  assert.equal(decide('GET', '/api/inventory/movements', cajera).body.code, 'SIN_CAJA_SIN_PERMISO');
  assert.equal(decide('GET', '/api/inventory/movements', { ...cajera, inventario_movimientos: 1 }).allowed, true);
  // Inventario: ajuste (tipo 'ajuste' o cantidad que resta) pide inventario_ajustar.
  const inv = '/api/productos/1/inventory';
  assert.equal(decide('PUT', inv, cajera, { cantidad_delta: 5, movement_type: 'modificacion' }).allowed, true);
  assert.equal(decide('PUT', inv, cajera, { cantidad_delta: '5' }).allowed, true);
  assert.equal(decide('PUT', inv, cajera, { cantidad_delta: 5, movement_type: 'ajuste' }).body.code, 'SIN_CAJA_SIN_PERMISO');
  assert.equal(decide('PUT', inv, cajera, { cantidad_delta: 5, movement_type: 'AJUSTE ' }).body.code, 'SIN_CAJA_SIN_PERMISO');
  assert.equal(decide('PUT', inv, cajera, { cantidad_delta: -1, movement_type: 'modificacion' }).body.code, 'SIN_CAJA_SIN_PERMISO');
  assert.equal(decide('PUT', inv, cajera, { cantidad_delta: '-0,5' }).body.code, 'SIN_CAJA_SIN_PERMISO');
  const ajustadora = { id: 4, es_administrador: 0, activo: 1, inventario_ajustar: 1 };
  assert.equal(decide('PUT', inv, ajustadora, { cantidad_delta: -1, movement_type: 'ajuste' }).allowed, true);
  assert.equal(decide('PUT', inv, ajustadora, { cantidad_delta: 3, movement_type: 'modificacion' }).body.code, 'SIN_CAJA_SIN_PERMISO');
  // Administrador activo: todo lo listado, sin mirar permisos.
  for (const route of sinCaja.SIN_CAJA_ALLOWED_ROUTES) {
    assert.equal(decide(route.method, concretePath(route.path), ADMIN_ROW, { cantidad_delta: -1 }).allowed, true, route.path);
  }
  assert.equal(sinCaja.inventoryPermissionFor({ cantidad_delta: 2 }), 'inventario_agregar_mercancia');
  assert.equal(sinCaja.inventoryPermissionFor({ cantidad_delta: -2 }), 'inventario_ajustar');
  assert.equal(sinCaja.inventoryPermissionFor({ cantidad_delta: 0, movement_type: 'ajuste' }), 'inventario_ajustar');
});

test('usuario desactivado o inexistente: 401 USER_DISABLED en rutas con permiso; las de sesion no leen la base', () => {
  for (const user of [null, { ...ADMIN_ROW, activo: 0 }, { ...ADMIN_ROW, activo: '0' }]) {
    const decision = sinCaja.decideSinCajaAccess({ method: 'GET', path: '/api/productos', body: {}, user });
    assert.equal(decision.status, 401);
    assert.equal(decision.body.code, 'USER_DISABLED');
  }
  const logout = sinCaja.decideSinCajaAccess({ method: 'POST', path: '/api/auth/logout', body: {}, user: null });
  assert.equal(logout.allowed, true);
});

test('hasSinCajaAccess: administrador activo o algun permiso de productos/inventario', () => {
  assert.equal(sinCaja.hasSinCajaAccess({ es_administrador: 1, activo: 1 }), true);
  assert.equal(sinCaja.hasSinCajaAccess({ es_administrador: 0, activo: 1, inventario_movimientos: 1 }), true);
  assert.equal(sinCaja.hasSinCajaAccess({ es_administrador: 0, activo: 1, ventas_historial: 1, corte_turno: 1 }), false);
  assert.equal(sinCaja.hasSinCajaAccess({ es_administrador: 0, activo: 1, productos_crear: null }), false);
  assert.equal(sinCaja.hasSinCajaAccess({ es_administrador: 1, activo: 0 }), false);
  assert.equal(sinCaja.hasSinCajaAccess(null), false);
  for (const field of sinCaja.SIN_CAJA_PERMISSION_FIELDS) assert.match(field, /^(productos|inventario)_/);
});

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

test('enforceSinCaja: solo actua con scope sin_caja y lee la base solo si la ruta pide permiso', async () => {
  let loads = 0;
  const loadUser = async () => { loads += 1; return ADMIN_ROW; };
  for (const user of [undefined, { sub: 1 }, { sub: 1, scope: 'sia' }]) {
    const res = fakeRes();
    assert.equal(await sinCaja.enforceSinCaja({ method: 'POST', path: '/api/sales', user }, res, { loadUser }), false);
    assert.equal(res.body, null);
  }
  assert.equal(loads, 0);
  let res = fakeRes();
  assert.equal(await sinCaja.enforceSinCaja({ method: 'POST', path: '/api/sales', user: { sub: 1, scope: 'sin_caja' } }, res, { loadUser }), true);
  assert.deepEqual([res.statusCode, res.body.code, loads], [403, 'ACCESO_SIN_CAJA_RESTRINGIDO', 0]);
  res = fakeRes();
  assert.equal(await sinCaja.enforceSinCaja({ method: 'POST', path: '/api/auth/refresh', user: { sub: 1, scope: 'sin_caja' } }, res, { loadUser }), false);
  assert.equal(loads, 0);
  res = fakeRes();
  assert.equal(await sinCaja.enforceSinCaja({ method: 'GET', path: '/api/productos', user: { sub: 1, scope: 'sin_caja' } }, res, { loadUser }), false);
  assert.equal(loads, 1);
  res = fakeRes();
  const failing = async () => { throw new Error('sin base'); };
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.equal(await sinCaja.enforceSinCaja({ method: 'GET', path: '/api/productos', user: { sub: 1, scope: 'sin_caja' } }, res, { loadUser: failing }), true);
  } finally {
    console.error = originalError;
  }
  assert.equal(res.statusCode, 500);
});

test('motivo obligatorio solo en ajustes sin caja', () => {
  const missing = (args) => sinCaja.isMissingAdjustmentReason(args);
  assert.equal(missing({ sinCaja: true, movementType: 'ajuste', delta: -1, note: null }), true);
  assert.equal(missing({ sinCaja: true, movementType: 'ajuste', delta: 2, note: '   ' }), true);
  assert.equal(missing({ sinCaja: true, movementType: null, delta: -1, note: '' }), true);
  assert.equal(missing({ sinCaja: true, movementType: 'ajuste', delta: -1, note: 'merma' }), false);
  assert.equal(missing({ sinCaja: true, movementType: 'modificacion', delta: 5, note: null }), false);
  assert.equal(missing({ sinCaja: false, movementType: 'ajuste', delta: -1, note: null }), false);
  assert.equal(isInventoryAdjustment('modificacion', -2), true);
  assert.equal(isInventoryAdjustment(null, 3), false);
  assert.equal(sinCaja.isSessionWithoutCaja({ scope: 'sin_caja' }), true);
  assert.equal(sinCaja.isSessionWithoutCaja({ scope: 'sia' }), true);
  assert.equal(sinCaja.isSessionWithoutCaja({ sub: 1 }), false);
  assert.equal(sinCaja.isSessionWithoutCaja(undefined), false);
});

test('inventory_core: sinCaja marca el movimiento (y por defecto queda en 0)', async () => {
  const movements = [];
  const connection = {
    async query(sql, params = []) {
      if (/SELECT id_producto, codigo_barras, descripcion, cantidad_actual/.test(sql)) {
        return [[{ id_producto: 7, codigo_barras: '780', descripcion: 'Arroz', cantidad_actual: 10 }]];
      }
      if (/^UPDATE productos/.test(sql.trim())) return [{ affectedRows: 1 }];
      if (/INSERT INTO inventory_movements/.test(sql)) {
        assert.match(sql, /usuario_id, sin_caja\s*\) VALUES \(NOW\(\), \?, \?, \?, \?, \?, \?, \?, \?, \?, \?, \?\)/);
        movements.push(params);
        return [{ insertId: 1 }];
      }
      throw new Error(`Consulta no esperada: ${sql}`);
    },
  };
  await applyInventoryDelta({ connection, code: '780', delta: 2, userId: 3, sinCaja: true });
  await applyInventoryDelta({ connection, code: '780', delta: 2, cajaId: 4, userId: 3 });
  assert.deepEqual(movements.map((p) => [p[8], p[9], p[10]]), [[null, 3, 1], [4, 3, 0]]);
});

test('product_change_log: una fila por cambio con detalle antes/despues', async () => {
  const calls = [];
  const executor = { query: async (sql, params) => { calls.push({ sql, params }); return [{ insertId: 1 }]; } };
  await sinCaja.recordProductChange(executor, {
    action: 'modificar', productId: 7, code: '780', description: 'Arroz',
    before: { codigo_barras: '780', precio_venta: 1000, contrasena: 'x' },
    after: { codigo_barras: '780', precio_venta: 1200 },
    userId: 5,
  });
  assert.match(calls[0].sql, /INSERT INTO product_change_log/);
  const [accion, productoId, codigo, descripcion, detalle, usuarioId, marca] = calls[0].params;
  assert.deepEqual([accion, productoId, codigo, descripcion, usuarioId, marca], ['modificar', 7, '780', 'Arroz', 5, 1]);
  assert.deepEqual(JSON.parse(detalle), {
    antes: { codigo_barras: '780', precio_venta: 1000 },
    despues: { codigo_barras: '780', precio_venta: 1200 },
  });
  await assert.rejects(sinCaja.recordProductChange(executor, { action: 'borrar', code: '1', description: 'x' }));
});

// --- 2) Todas las rutas registradas --------------------------------------------------------
test('cada ruta de la lista blanca existe con ese metodo y ruta exactos', () => {
  const { routes } = registeredRoutes();
  for (const allowed of sinCaja.SIN_CAJA_ALLOWED_ROUTES) {
    assert.ok(routes.some((r) => r.method === allowed.method && r.path === allowed.path), `falta ${allowed.method} ${allowed.path}`);
  }
});

test('toda ruta registrada esta en la lista blanca o responde 403 a scope sin_caja (regla pura)', () => {
  const { routes, dynamic } = registeredRoutes();
  assert.deepEqual(dynamic, [], 'registro de ruta sin texto literal: la prueba no puede revisarlo');
  assert.ok(routes.length > 150, `se esperaban todas las rutas, hay ${routes.length}`);
  for (const file of ROUTE_FILES) assert.ok(routes.some((r) => r.file === file), `sin rutas en ${file}`);
  const problems = [];
  for (const route of routes) {
    if (!route.path.startsWith('/api/')) problems.push(`${route.method} ${route.path} no empieza con /api/`);
    const p = concretePath(route.path);
    const decision = sinCaja.decideSinCajaAccess({ method: route.method, path: p, body: { cantidad_delta: -1 }, user: ADMIN_ROW });
    if (isAllowlisted(route)) {
      if (!decision.allowed) problems.push(`${route.method} ${route.path} esta en la lista pero se rechaza`);
    } else if (decision.status !== 403 || decision.body.code !== 'ACCESO_SIN_CAJA_RESTRINGIDO') {
      problems.push(`${route.method} ${route.path} (${route.file}:${route.line}) no responde 403`);
    }
    if (route.method === 'GET') {
      const head = sinCaja.decideSinCajaAccess({ method: 'HEAD', path: p, body: {}, user: ADMIN_ROW });
      if (head.status !== 403) problems.push(`HEAD ${route.path} no responde 403`);
    }
  }
  assert.deepEqual(problems, []);
});

// --- 3) server.js real con base y configuracion falsas --------------------------------------
const PERMISSION_FIELDS_ALL = [
  'ventas_producto_comun', 'ventas_historial', 'corte_turno',
  ...sinCaja.SIN_CAJA_PERMISSION_FIELDS,
];
const PASSWORD = 'clave-de-prueba';
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);

function userRow(id, user, { admin = 0, activo = 1, perms = {} } = {}) {
  const row = { id, user, nombre: user, contrasena: PASSWORD_HASH, es_administrador: admin, activo };
  for (const field of PERMISSION_FIELDS_ALL) row[field] = 0;
  row.ventas_historial = 1;
  row.corte_turno = 1;
  return Object.assign(row, perms);
}

function createFakeDb() {
  const state = {
    users: new Map(),
    sessions: [],
    log: [],
    nextSessionId: 1,
    movementRows: [],
  };
  const reset = () => {
    state.users = new Map([
      [1, userRow(1, 'admin_sia', { admin: 1 })],
      [2, userRow(2, 'cajera', { perms: { productos_modificar: 1, inventario_agregar_mercancia: 1 } })],
      [3, userRow(3, 'jefe', { admin: 1 })],
      [4, userRow(4, 'vendedora')],
      [5, userRow(5, 'inactiva', { activo: 0, perms: { productos_crear: 1 } })],
    ]);
    state.sessions = [];
    state.log = [];
    state.movementRows = [];
    state.salesRows = [];
  };
  reset();

  const findUserByName = (name) => [...state.users.values()].find((u) => u.user.toLowerCase() === String(name).toLowerCase());
  const findSession = (hash) => state.sessions.find((s) => s.token_hash === hash && !s.revoked);

  async function query(sql, params = []) {
    state.log.push({ sql, params });
    const text = sql.replace(/\s+/g, ' ').trim();
    if (/FROM usuarios u LEFT JOIN cajero_permisos p ON p\.usuario_id = u\.id WHERE LOWER\(u\.user\)/.test(text)) {
      const user = findUserByName(params[0]);
      return [user ? [{ ...user }] : []];
    }
    if (/FROM usuarios u LEFT JOIN cajero_permisos p ON p\.usuario_id = u\.id WHERE u\.id = \?/.test(text)) {
      const user = state.users.get(Number(params[0]));
      if (!user) return [[]];
      const { contrasena, ...rest } = user;
      return [[rest]];
    }
    if (/^SELECT id, user, nombre, es_administrador, activo FROM usuarios WHERE id = \?/.test(text)) {
      const user = state.users.get(Number(params[0]));
      return [user ? [{ ...user }] : []];
    }
    if (/^INSERT INTO user_auth_sessions/.test(text)) {
      const withModo = /device_hash, modo,/.test(text);
      const session = {
        id: state.nextSessionId++,
        user_id: params[0],
        token_hash: params[1],
        modo: withModo ? params[2] : null,
        caja_id: withModo ? null : params[2],
        elapsed: 0,
        revoked: false,
        sql: text,
      };
      state.sessions.push(session);
      return [{ insertId: session.id, affectedRows: 1 }];
    }
    if (/FROM user_auth_sessions WHERE token_hash = \?/.test(text)) {
      const s = findSession(params[0]);
      return [s ? [{ id: s.id, user_id: s.user_id, caja_id: s.caja_id, sucursal_id: 1, turno_id: null, modo: s.modo, segundos_desde_login: s.elapsed }] : []];
    }
    if (/^UPDATE user_auth_sessions SET revoked_at = NOW\(\) WHERE id = \?/.test(text)) {
      const s = state.sessions.find((x) => x.id === params[0]);
      if (s) s.revoked = true;
      return [{ affectedRows: s ? 1 : 0 }];
    }
    if (/^UPDATE user_auth_sessions SET token_hash = \?/.test(text)) {
      const s = state.sessions.find((x) => x.id === params[params.length - 1]);
      if (s) {
        s.token_hash = params[0];
        if (/expires_at/.test(text)) s.extended = true;
      }
      return [{ affectedRows: s ? 1 : 0 }];
    }
    if (/^UPDATE user_auth_sessions SET revoked_at = NOW\(\) WHERE token_hash = \?/.test(text)) {
      const s = findSession(params[0]);
      if (s) s.revoked = true;
      return [{ affectedRows: s ? 1 : 0 }];
    }
    if (/SELECT id_producto, codigo_barras, descripcion, cantidad_actual\b.* FROM productos .*FOR UPDATE/.test(text)) {
      return [[{ id_producto: 70, codigo_barras: params[0], descripcion: 'Arroz 1kg', cantidad_actual: 10,
        cantidad_minima: '2.000', cantidad_maxima: '0.000', utiliza_inventario: 1, costo: '700.00', precio_venta: '1000.00', ganancia: '300.00' }]];
    }
    if (/^SELECT id_producto, codigo_barras, descripcion, id_formato/.test(text)) {
      return [[{ id_producto: 70, codigo_barras: params[0], descripcion: 'Arroz 1kg', id_formato: 1, precio_venta: 1000, costo: 700,
        ganancia: 300, utiliza_inventario: 1, id_departamento: 2, supplier_id: null, exento_iva: 0 }]];
    }
    if (/^SELECT id_formato FROM formato_venta WHERE LOWER\(descripcion\) = \?/.test(text)) return [[{ id_formato: 1 }]];
    if (/^SELECT id_departamento FROM departamento WHERE nombre = \?/.test(text)) return [[{ id_departamento: 2 }]];
    if (/FROM inventory_movements m/.test(text)) return [state.movementRows];
    if (/FROM detalle_venta d INNER JOIN ventas v/.test(text)) return [state.salesRows];
    if (/^(INSERT|UPDATE|DELETE|REPLACE)/i.test(text)) return [{ affectedRows: 1, insertId: 501 }];
    return [[]];
  }

  let first = true;
  return {
    state,
    reset,
    query,
    getConnection() {
      // La primera conexion es la del arranque (bootstrapDatabase): queda pendiente para que el
      // servidor no cree tablas ni escuche un puerto; las rutas ya quedaron registradas.
      if (first) {
        first = false;
        return new Promise(() => {});
      }
      return Promise.resolve({
        query,
        beginTransaction: async () => { state.log.push({ sql: 'BEGIN' }); },
        commit: async () => { state.log.push({ sql: 'COMMIT' }); },
        rollback: async () => { state.log.push({ sql: 'ROLLBACK' }); },
        release: () => {},
      });
    },
  };
}

const fakeConfig = {
  env: 'test',
  apiHost: '127.0.0.1',
  apiPort: 0,
  db: { host: 'localhost', user: 'x', password: '', database: 'minimarket_prueba', port: 3306, connectionLimit: 1 },
  corsOrigin: '*',
  jwtSecret: crypto.randomBytes(32).toString('hex'),
  jwtExpiresIn: '24h',
  refreshTokenExpiresIn: '16h',
  smtp: { host: '', port: 587, secure: false, user: '', pass: '', from: '' },
  backup: { runnerEnabled: false, host: '', port: 3306, user: '', password: '', databaseName: 'x', mysqlBinDir: '' },
  dte: { certSecret: 'prueba' },
  googleClientId: null,
};

function loadServerApp(fakeDb) {
  const realExpress = require(path.join(serverDir, 'node_modules', 'express'));
  let captured = null;
  const expressWrapper = function expressWrapper(...args) {
    captured = realExpress(...args);
    return captured;
  };
  Object.assign(expressWrapper, realExpress);
  const serverFile = path.join(serverDir, 'server.js');
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, ...rest) {
    const fromServer = parent && parent.filename && path.dirname(parent.filename) === serverDir;
    if (fromServer && request === './db') return fakeDb;
    if (fromServer && request === './config') return { config: fakeConfig, isProd: false };
    if (fromServer && parent.filename === serverFile && request === 'express') return expressWrapper;
    return originalLoad.call(this, request, parent, ...rest);
  };
  try {
    require(serverFile);
  } finally {
    Module._load = originalLoad;
  }
  assert.ok(captured, 'no se capturo la app de Express');
  return captured;
}

let fakeDb;
let baseUrl;
let httpServer;

test.before(async () => {
  fakeDb = createFakeDb();
  const app = loadServerApp(fakeDb);
  await new Promise((resolve) => { httpServer = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
});

test.after(() => {
  if (httpServer) httpServer.close();
});

async function call(method, p, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${baseUrl}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = method === 'HEAD' ? '' : await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) { json = text; }
  return { status: response.status, body: json };
}

function login(username, password = PASSWORD) {
  return call('POST', '/api/login', { body: { username, password, acceso_sia: true } });
}

function sinCajaToken(userId) {
  return jwt.sign({ sub: userId, name: 'x', scope: 'sin_caja' }, fakeConfig.jwtSecret, { expiresIn: 600 });
}

const CONTRACT_KEYS = ['token', 'refresh_token', 'token_expires_in', 'refresh_expires_in', 'id', 'username', 'user_login',
  'es_administrador', 'sucursal_id', 'permisos', 'reservation_token', 'review_mode', 'acceso_sia', 'numero_caja', 'modo_acceso'];

test('login sin caja de cajera: contrato, token sin_caja de 2 h y sesion de 8 h con modo sin_caja', async () => {
  fakeDb.reset();
  const res = await login('cajera');
  assert.equal(res.status, 200);
  for (const key of CONTRACT_KEYS) assert.ok(Object.prototype.hasOwnProperty.call(res.body, key), `falta ${key}`);
  assert.equal(res.body.modo_acceso, 'sin_caja');
  assert.equal(res.body.acceso_sia, true);
  assert.equal(res.body.numero_caja, null);
  assert.equal(res.body.reservation_token, null);
  assert.equal(res.body.review_mode, null);
  assert.equal(res.body.sucursal_id, 1);
  assert.equal(res.body.refresh_expires_in, 28800);
  assert.equal(res.body.token_expires_in, 7200);
  assert.equal(res.body.permisos.productos_modificar, 1);
  const payload = jwt.verify(res.body.token, fakeConfig.jwtSecret);
  assert.equal(payload.scope, 'sin_caja');
  assert.equal(payload.sub, 2);
  assert.equal(payload.exp - payload.iat, 7200);
  assert.equal(fakeDb.state.sessions.length, 1);
  assert.equal(fakeDb.state.sessions[0].modo, 'sin_caja');
  assert.match(fakeDb.state.sessions[0].sql, /VALUES \(\?, \?, NULL, 1, NULL, NULL, \?, NOW\(\) \+ INTERVAL \? SECOND, NOW\(\)\)/);
  assert.ok(!fakeDb.state.log.some((q) => /corte_caja|FROM cajas|device_caja_bindings|conectados/.test(q.sql)), 'no usa caja ni turno');
});

test('login: admin_sia sigue con scope sia; administrador sin permisos entra sin caja; errores del contrato', async () => {
  fakeDb.reset();
  const sia = await login('admin_sia');
  assert.equal(sia.status, 200);
  assert.equal(sia.body.modo_acceso, 'sia');
  assert.equal(jwt.verify(sia.body.token, fakeConfig.jwtSecret).scope, 'sia');
  assert.equal(fakeDb.state.sessions[0].modo, 'acceso_sia');

  const jefe = await login('jefe');
  assert.equal(jefe.status, 200);
  assert.equal(jefe.body.modo_acceso, 'sin_caja');

  const vendedora = await login('vendedora');
  assert.deepEqual([vendedora.status, vendedora.body.code], [403, 'SIN_CAJA_SIN_PERMISOS']);
  const inactiva = await login('inactiva');
  assert.deepEqual([inactiva.status, inactiva.body.code], [403, 'USER_DISABLED']);
  const wrong = await login('cajera', 'otra-clave');
  assert.equal(wrong.status, 401);
  assert.equal(fakeDb.state.sessions.length, 2, 'solo admin_sia y jefe abren sesion');
});

test('refresh sin_caja: reemite token sin_caja, nunca uno normal, y no alarga la sesion', async () => {
  fakeDb.reset();
  const first = await login('cajera');
  const session = fakeDb.state.sessions[0];
  session.elapsed = 3600;
  const res = await call('POST', '/api/auth/refresh', { body: { refresh_token: first.body.refresh_token } });
  assert.equal(res.status, 200);
  const payload = jwt.verify(res.body.token, fakeConfig.jwtSecret);
  assert.equal(payload.scope, 'sin_caja', 'el refresco de una sesion sin caja nunca emite un token normal');
  assert.equal(res.body.modo_acceso, 'sin_caja');
  assert.equal(res.body.refresh_expires_in, 28800 - 3600);
  assert.equal(res.body.token_expires_in, 7200);
  assert.notEqual(res.body.refresh_token, first.body.refresh_token);
  assert.equal(session.extended, undefined, 'no cambia expires_at');
  assert.ok(!fakeDb.state.log.some((q) => /UPDATE user_auth_sessions SET token_hash = \?, expires_at/.test(q.sql.replace(/\s+/g, ' '))));
  // Cerca del fin el token dura lo que queda de la sesion.
  session.elapsed = 28800 - 900;
  const late = await call('POST', '/api/auth/refresh', { body: { refresh_token: res.body.refresh_token } });
  assert.equal(late.body.token_expires_in, 900);
  assert.equal(jwt.verify(late.body.token, fakeConfig.jwtSecret).scope, 'sin_caja');
  // A las 8 h: 401 ACCESO_SIA_VENCIDO y sesion revocada.
  session.elapsed = 28800;
  const expired = await call('POST', '/api/auth/refresh', { body: { refresh_token: late.body.refresh_token } });
  assert.deepEqual([expired.status, expired.body.code, session.revoked], [401, 'ACCESO_SIA_VENCIDO', true]);
});

test('refresh sin_caja: usuario desactivado 401 USER_DISABLED; sin permisos 403; modo desconocido 401', async () => {
  fakeDb.reset();
  const a = await login('cajera');
  fakeDb.state.users.get(2).activo = 0;
  const disabled = await call('POST', '/api/auth/refresh', { body: { refresh_token: a.body.refresh_token } });
  assert.deepEqual([disabled.status, disabled.body.code, disabled.body.token], [401, 'USER_DISABLED', undefined]);
  assert.equal(fakeDb.state.sessions[0].revoked, true);

  fakeDb.reset();
  const b = await login('cajera');
  Object.assign(fakeDb.state.users.get(2), { productos_modificar: 0, inventario_agregar_mercancia: 0 });
  const noPerms = await call('POST', '/api/auth/refresh', { body: { refresh_token: b.body.refresh_token } });
  assert.deepEqual([noPerms.status, noPerms.body.code, noPerms.body.token], [403, 'SIN_CAJA_SIN_PERMISOS', undefined]);
  assert.equal(fakeDb.state.sessions[0].revoked, true);

  fakeDb.reset();
  const c = await login('cajera');
  fakeDb.state.sessions[0].modo = 'otro_modo';
  const unknown = await call('POST', '/api/auth/refresh', { body: { refresh_token: c.body.refresh_token } });
  assert.deepEqual([unknown.status, unknown.body.code, unknown.body.token], [401, 'REFRESH_INVALID', undefined]);
});

test('HTTP: toda ruta registrada fuera de la lista responde 403 ACCESO_SIN_CAJA_RESTRINGIDO a un token sin_caja', async () => {
  fakeDb.reset();
  const token = sinCajaToken(3); // administrador activo: si algo pasara, no seria por falta de permiso
  const { routes } = registeredRoutes();
  const problems = [];
  for (const route of routes) {
    if (isAllowlisted(route)) continue;
    const p = concretePath(route.path);
    const res = await call(route.method, p, { token, body: route.method === 'GET' || route.method === 'DELETE' ? undefined : {} });
    if (res.status !== 403 || res.body?.code !== 'ACCESO_SIN_CAJA_RESTRINGIDO') {
      problems.push(`${route.method} ${route.path} -> ${res.status} ${JSON.stringify(res.body)}`);
    }
    if (route.method === 'GET') {
      const head = await call('HEAD', p, { token });
      if (head.status !== 403) problems.push(`HEAD ${route.path} -> ${head.status}`);
    }
  }
  assert.deepEqual(problems, []);
  assert.ok(routes.some((r) => isTiendaPath(r.path)), 'incluye rutas /api/tienda/*');
  // Ninguna de esas rutas leyo usuarios ni escribio nada.
  assert.deepEqual(fakeDb.state.log.filter((q) => /^\s*(INSERT|UPDATE|DELETE)/i.test(q.sql)), []);
});

test('HTTP: mayusculas, / doble, :param vacio y HEAD en rutas de la lista: 403', async () => {
  fakeDb.reset();
  const token = sinCajaToken(3);
  for (const [method, p] of [['GET', '/API/productos'], ['GET', '/api/Productos'], ['GET', '/api/productos/code//'],
    ['HEAD', '/api/productos'], ['PATCH', '/api/productos/1']]) {
    const res = await call(method, p, { token });
    assert.equal(res.status, 403, `${method} ${p}`);
  }
  assert.equal((await call('GET', '/api/productos/', { token })).status, 200);
});

test('HTTP: permisos leidos de la base en cada pedido y usuario desactivado con sesion abierta', async () => {
  fakeDb.reset();
  const token = sinCajaToken(2); // cajera: productos_modificar + inventario_agregar_mercancia
  assert.equal((await call('GET', '/api/productos', { token })).status, 200);
  const crear = await call('POST', '/api/productos', { token, body: {} });
  assert.deepEqual([crear.status, crear.body.code], [403, 'SIN_CAJA_SIN_PERMISO']);
  const movs = await call('GET', '/api/inventory/movements', { token });
  assert.deepEqual([movs.status, movs.body.code], [403, 'SIN_CAJA_SIN_PERMISO']);
  const ajuste = await call('PUT', '/api/productos/780/inventory', { token, body: { cantidad_delta: -1, movement_type: 'ajuste', especificacion: 'merma' } });
  assert.deepEqual([ajuste.status, ajuste.body.code], [403, 'SIN_CAJA_SIN_PERMISO']);
  // El permiso se quita en la base: el mismo token deja de servir sin volver a entrar.
  fakeDb.state.users.get(2).productos_modificar = 0;
  fakeDb.state.users.get(2).inventario_agregar_mercancia = 0;
  const after = await call('GET', '/api/productos', { token });
  assert.deepEqual([after.status, after.body.code], [403, 'SIN_CAJA_SIN_PERMISO']);
  // Desactivado con la sesion abierta: 401 USER_DISABLED; salir sigue funcionando.
  fakeDb.state.users.get(2).activo = 0;
  const off = await call('GET', '/api/productos', { token });
  assert.deepEqual([off.status, off.body.code], [401, 'USER_DISABLED']);
  assert.equal((await call('POST', '/api/auth/logout', { token, body: {} })).status, 200);
});

test('HTTP: agregar mercaderia sin caja: caja_id NULL aunque venga en el cuerpo y sin_caja = 1', async () => {
  fakeDb.reset();
  const token = sinCajaToken(2);
  const res = await call('PUT', '/api/productos/780/inventory', { token, body: { cantidad_delta: 5, movement_type: 'modificacion', caja_id: 3 } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const insert = fakeDb.state.log.find((q) => /INSERT INTO inventory_movements/.test(q.sql));
  assert.ok(insert, 'registra el movimiento');
  assert.deepEqual([insert.params[8], insert.params[9], insert.params[10]], [null, 2, 1]);
  assert.ok(!fakeDb.state.log.some((q) => /FROM user_auth_sessions/.test(q.sql)), 'no busca la caja de otra sesion');
});

test('HTTP: ajuste sin caja exige motivo (400 MOTIVO_REQUERIDO); con motivo queda marcado', async () => {
  fakeDb.reset();
  const token = sinCajaToken(3);
  const sinMotivo = await call('PUT', '/api/productos/780/inventory', { token, body: { cantidad_delta: -2, movement_type: 'ajuste', especificacion: '  ' } });
  assert.deepEqual([sinMotivo.status, sinMotivo.body.code], [400, 'MOTIVO_REQUERIDO']);
  assert.ok(!fakeDb.state.log.some((q) => /INSERT INTO inventory_movements|UPDATE productos/.test(q.sql)));
  const conMotivo = await call('PUT', '/api/productos/780/inventory', { token, body: { cantidad_delta: -2, movement_type: 'ajuste', especificacion: 'merma' } });
  assert.equal(conMotivo.status, 200);
  const insert = fakeDb.state.log.find((q) => /INSERT INTO inventory_movements/.test(q.sql));
  assert.deepEqual([insert.params[3], insert.params[7], insert.params[8], insert.params[10]], ['ajuste', 'merma', null, 1]);
  // Agregar mercaderia sin caja: el motivo sigue opcional.
  assert.equal((await call('PUT', '/api/productos/780/inventory', { token, body: { cantidad_delta: 3, movement_type: 'modificacion' } })).status, 200);
  // Acceso SIA (admin_sia) sin cambios en el motivo, pero su movimiento tambien queda sin caja.
  fakeDb.reset();
  const siaToken = jwt.sign({ sub: 1, name: 'admin_sia', scope: 'sia' }, fakeConfig.jwtSecret, { expiresIn: 600 });
  const sia = await call('PUT', '/api/productos/780/inventory', { token: siaToken, body: { cantidad_delta: -1, movement_type: 'ajuste', caja_id: 3 } });
  assert.equal(sia.status, 200);
  const siaInsert = fakeDb.state.log.find((q) => /INSERT INTO inventory_movements/.test(q.sql));
  assert.deepEqual([siaInsert.params[8], siaInsert.params[10]], [null, 1]);
});

test('HTTP: token normal (con caja) sin cambios: caja de la sesion, sin_caja = 0 y motivo opcional', async () => {
  fakeDb.reset();
  const token = jwt.sign({ sub: 2, name: 'cajera' }, fakeConfig.jwtSecret, { expiresIn: 600 });
  const adjust = () => call('PUT', '/api/productos/780/inventory', { token, body: { cantidad_delta: -1, movement_type: 'ajuste', caja_id: 3 } });
  // Desde M-066 tambien con caja se exige el permiso de ajustar.
  assert.equal((await adjust()).status, 403);
  fakeDb.state.users.get(2).inventario_ajustar = 1;
  const res = await adjust();
  assert.equal(res.status, 200);
  const insert = fakeDb.state.log.find((q) => /INSERT INTO inventory_movements/.test(q.sql));
  assert.deepEqual([insert.params[8], insert.params[10]], [3, 0]);
  assert.ok(!fakeDb.state.log.some((q) => /INSERT INTO product_change_log/.test(q.sql)));
});

test('HTTP: crear y modificar producto sin caja escribe product_change_log en la misma transaccion', async () => {
  fakeDb.reset();
  const token = sinCajaToken(3);
  const product = {
    codigo_barras: '7801', descripcion: 'Fideos', formato_venta: 'unidad', costo: 500, ganancia: 200, precio_venta: 700,
    utiliza_inventario: true, cantidad_actual: 4, cantidad_minima: 0, cantidad_maxima: 0, departamento: 'Abarrotes', exento_iva: false,
  };
  const created = await call('POST', '/api/productos', { token, body: product });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  let sqls = fakeDb.state.log.map((q) => q.sql.trim().split(/\s+/).slice(0, 3).join(' '));
  let begin = sqls.indexOf('BEGIN');
  assert.ok(begin >= 0, 'usa transaccion');
  assert.deepEqual(sqls.slice(begin), ['BEGIN', 'INSERT INTO productos', 'INSERT INTO product_change_log', 'COMMIT']);
  const logCreate = fakeDb.state.log.find((q) => /INSERT INTO product_change_log/.test(q.sql));
  assert.deepEqual(logCreate.params.slice(0, 4), ['crear', 501, '7801', 'Fideos']);
  assert.deepEqual([logCreate.params[5], logCreate.params[6]], [3, 1]);
  assert.equal(JSON.parse(logCreate.params[4]).antes, null);
  assert.equal(JSON.parse(logCreate.params[4]).despues.cantidad_actual, 4);

  fakeDb.reset();
  const modified = await call('PUT', '/api/productos/7801', { token, body: { ...product, precio_venta: 900 } });
  assert.equal(modified.status, 200, JSON.stringify(modified.body));
  sqls = fakeDb.state.log.map((q) => q.sql.trim().split(/\s+/).slice(0, 2).join(' '));
  begin = sqls.indexOf('BEGIN');
  assert.deepEqual(sqls.slice(begin), ['BEGIN', 'SELECT id_producto,', 'UPDATE productos', 'INSERT INTO', 'COMMIT']);
  const logModify = fakeDb.state.log.find((q) => /INSERT INTO product_change_log/.test(q.sql));
  const detail = JSON.parse(logModify.params[4]);
  assert.equal(logModify.params[0], 'modificar');
  assert.deepEqual([detail.antes.precio_venta, detail.despues.precio_venta], [1000, 900]);

  // Con token normal no se escribe el historial ni se abre transaccion.
  fakeDb.reset();
  const normal = jwt.sign({ sub: 3, name: 'jefe' }, fakeConfig.jwtSecret, { expiresIn: 600 });
  assert.equal((await call('PUT', '/api/productos/7801', { token: normal, body: product })).status, 200);
  assert.ok(!fakeDb.state.log.some((q) => q.sql === 'BEGIN' || /product_change_log/.test(q.sql)));
});

test('productFieldChanges: solo los campos que cambian (DECIMAL en texto = numero)', () => {
  const before = { precio_venta: '1000.00', costo: '700.00', cantidad_minima: '2.000', utiliza_inventario: 1 };
  assert.equal(sinCaja.productFieldChanges(before, {}), null);
  assert.equal(sinCaja.productFieldChanges(before, { precio_venta: 1000, costo: 700, cantidad_minima: 2, utiliza_inventario: 1 }), null);
  assert.deepEqual(sinCaja.productFieldChanges(before, { precio_venta: 1200, costo: 700, utiliza_inventario: 0 }), {
    antes: { precio_venta: '1000.00', utiliza_inventario: 1 },
    despues: { precio_venta: 1200, utiliza_inventario: 0 },
  });
  assert.equal(sinCaja.productFieldChanges(before, { contrasena: 'x' }), null);
});

function logRows(prefix) {
  return fakeDb.state.log.filter((q) => new RegExp(`^\\s*${prefix}`).test(q.sql));
}

test('HTTP: inventario sin caja con delta 0 y precio nuevo deja fila en product_change_log', async () => {
  fakeDb.reset();
  const token = sinCajaToken(3);
  const res = await call('PUT', '/api/productos/780/inventory', { token, body: { cantidad_delta: 0, precio_venta: 1200, costo: 700, ganancia: 300 } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(logRows('INSERT INTO inventory_movements').length, 0);
  const rows = logRows('INSERT INTO product_change_log');
  assert.equal(rows.length, 1);
  const [accion, productoId, codigo, , detalle, usuarioId, marca] = rows[0].params;
  assert.deepEqual([accion, productoId, codigo, usuarioId, marca], ['modificar', 70, '780', 3, 1]);
  assert.deepEqual(JSON.parse(detalle), { antes: { precio_venta: '1000.00' }, despues: { precio_venta: 1200 } });
  const sqls = fakeDb.state.log.map((q) => q.sql.trim().split(/\s+/).slice(0, 3).join(' '));
  const begin = sqls.indexOf('BEGIN');
  assert.ok(begin >= 0 && sqls.indexOf('INSERT INTO product_change_log') > begin
    && sqls.indexOf('INSERT INTO product_change_log') < sqls.indexOf('COMMIT'), 'dentro de la transaccion');
  // Mismos valores que ya tiene: no hay historial.
  fakeDb.reset();
  assert.equal((await call('PUT', '/api/productos/780/inventory', { token, body: { cantidad_delta: 0, precio_venta: '1000', ganancia: 300 } })).status, 200);
  assert.equal(logRows('INSERT INTO product_change_log').length, 0);
});

test('HTTP: inventario sin caja con delta > 0 y precio nuevo: movimiento y fila de historial', async () => {
  fakeDb.reset();
  const token = sinCajaToken(2); // cajera con inventario_agregar_mercancia
  const res = await call('PUT', '/api/productos/780/inventory', { token, body: { cantidad_delta: 4, movement_type: 'modificacion', precio_venta: 1100, cantidad_minima: 3, ganancia: 300 } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(logRows('INSERT INTO inventory_movements').length, 1);
  const rows = logRows('INSERT INTO product_change_log');
  assert.equal(rows.length, 1);
  assert.deepEqual(JSON.parse(rows[0].params[4]), {
    antes: { cantidad_minima: '2.000', precio_venta: '1000.00' },
    despues: { cantidad_minima: 3, precio_venta: 1100 },
  });
  assert.equal(rows[0].params[5], 2);
});

test('HTTP: inventario con caja (token normal) y precio nuevo: sin historial de producto', async () => {
  fakeDb.reset();
  const token = jwt.sign({ sub: 2, name: 'cajera' }, fakeConfig.jwtSecret, { expiresIn: 600 });
  const res = await call('PUT', '/api/productos/780/inventory', { token, body: { cantidad_delta: 0, precio_venta: 1500, caja_id: 3 } });
  assert.equal(res.status, 200);
  assert.equal(logRows('INSERT INTO product_change_log').length, 0);
});

test('HTTP: crear departamento sin caja lo registra en product_change_log en la misma transaccion', async () => {
  fakeDb.reset();
  const res = await call('POST', '/api/departamentos', { token: sinCajaToken(3), body: { nombre: 'Lacteos' } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const sqls = fakeDb.state.log.map((q) => q.sql.trim().split(/\s+/).slice(0, 3).join(' '));
  const begin = sqls.indexOf('BEGIN');
  assert.deepEqual(sqls.slice(begin), ['BEGIN', 'INSERT INTO departamento', 'INSERT INTO product_change_log', 'COMMIT']);
  const row = logRows('INSERT INTO product_change_log')[0];
  assert.deepEqual(row.params.slice(0, 4), ['crear_departamento', null, '', 'Lacteos']);
  assert.deepEqual([row.params[5], row.params[6]], [3, 1]);
  assert.deepEqual(JSON.parse(row.params[4]), { antes: null, despues: { id_departamento: 501, nombre: 'Lacteos' } });
  // Con caja: igual que antes, sin transaccion ni historial.
  fakeDb.reset();
  const normal = jwt.sign({ sub: 3, name: 'jefe' }, fakeConfig.jwtSecret, { expiresIn: 600 });
  assert.equal((await call('POST', '/api/departamentos', { token: normal, body: { nombre: 'Lacteos' } })).status, 201);
  assert.ok(!fakeDb.state.log.some((q) => q.sql === 'BEGIN' || /product_change_log/.test(q.sql)));
});

test('HTTP: GET movimientos devuelve sin_caja (0/1)', async () => {
  fakeDb.reset();
  fakeDb.state.movementRows = [
    { registro_id: 'inv-2', fecha: '2026-12-05 10:00:00', producto_id: 70, codigo_barras: '780', producto_descripcion: 'Arroz',
      tipo_movimiento: 'ajuste', cantidad_anterior: 10, cambio_cantidad: -1, cantidad_nueva: 9, especificacion: 'merma',
      caja_id: null, usuario_id: 3, sin_caja: 1, usuario_nombre: 'jefe', cantidad_vendida: null, total_vendido: null },
    { registro_id: 'inv-1', fecha: '2026-12-05 09:00:00', producto_id: 70, codigo_barras: '780', producto_descripcion: 'Arroz',
      tipo_movimiento: 'modificacion', cantidad_anterior: 5, cambio_cantidad: 5, cantidad_nueva: 10, especificacion: '',
      caja_id: 2, usuario_id: 2, sin_caja: 0, usuario_nombre: 'cajera', cantidad_vendida: null, total_vendido: null },
  ];
  const res = await call('GET', '/api/inventory/movements?movement_type=ajuste', { token: sinCajaToken(3) });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.map((r) => [r.id_movimiento, r.sin_caja, r.caja_id]), [['inv-2', 1, null], ['inv-1', 0, 2]]);
  const sql = fakeDb.state.log.find((q) => /FROM inventory_movements m/.test(q.sql)).sql;
  assert.match(sql, /COALESCE\(m\.sin_caja, 0\) AS sin_caja/);
});

function loadMovementFixtures() {
  fakeDb.state.movementRows = [
    { registro_id: 'inv-1', fecha: '2026-12-05 09:00:00', producto_id: 70, codigo_barras: '780', producto_descripcion: 'Arroz',
      tipo_movimiento: 'modificacion', cantidad_anterior: 5, cambio_cantidad: 5, cantidad_nueva: 10, especificacion: '',
      caja_id: 2, usuario_id: 2, sin_caja: 0, usuario_nombre: 'cajera', cantidad_vendida: null, total_vendido: null },
  ];
  fakeDb.state.salesRows = [
    { registro_id: 'sale-9', fecha: '2026-12-05 11:00:00', producto_id: 70, codigo_barras: '780', producto_descripcion: 'Arroz',
      tipo_movimiento: 'venta', cantidad_anterior: null, cambio_cantidad: -1, cantidad_nueva: null, especificacion: 'Ticket 1',
      caja_id: 1, usuario_id: 2, usuario_nombre: 'cajera', cantidad_vendida: 1, total_vendido: 1000 },
  ];
}

const salesQueries = () => fakeDb.state.log.filter((q) => /FROM detalle_venta d/.test(q.sql));

test('HTTP: movimientos en el acceso sin caja ocultan las ventas', async () => {
  fakeDb.reset();
  loadMovementFixtures();
  const token = sinCajaToken(3);
  for (const type of ['venta', 'top_sold']) {
    const res = await call('GET', `/api/inventory/movements?movement_type=${type}`, { token });
    assert.deepEqual([res.status, res.body.code, res.body.message],
      [403, 'SIN_CAJA_SIN_PERMISO', 'Las ventas no están disponibles en el acceso sin caja.'], type);
  }
  for (const query of ['?movement_type=all', '']) {
    const all = await call('GET', `/api/inventory/movements${query}`, { token });
    assert.equal(all.status, 200);
    assert.deepEqual(all.body.map((r) => r.id_movimiento), ['inv-1'], `all${query}`);
  }
  assert.deepEqual(salesQueries(), [], 'no consulta ventas');
});

test('HTTP: movimientos con caja y con Acceso SIA siguen mostrando ventas', async () => {
  const tokens = {
    caja: jwt.sign({ sub: 3, name: 'jefe' }, fakeConfig.jwtSecret, { expiresIn: 600 }),
    sia: jwt.sign({ sub: 1, name: 'admin_sia', scope: 'sia' }, fakeConfig.jwtSecret, { expiresIn: 600 }),
  };
  for (const [name, token] of Object.entries(tokens)) {
    fakeDb.reset();
    loadMovementFixtures();
    const all = await call('GET', '/api/inventory/movements?movement_type=all', { token });
    assert.deepEqual([all.status, all.body.map((r) => r.id_movimiento)], [200, ['sale-9', 'inv-1']], name);
    const venta = await call('GET', '/api/inventory/movements?movement_type=venta', { token });
    assert.deepEqual([venta.status, venta.body.map((r) => r.id_movimiento)], [200, ['sale-9']], name);
    const top = await call('GET', '/api/inventory/movements?movement_type=top_sold', { token });
    assert.equal(top.status, 200, name);
    assert.equal(top.body.length, 1, name);
  }
});

test('HTTP: admin_sia (scope sia) sin cambios: rutas amplias pasan y las de caja siguen en 403 ACCESO_SIA_SIN_CAJA', async () => {
  fakeDb.reset();
  const token = jwt.sign({ sub: 1, name: 'admin_sia', scope: 'sia' }, fakeConfig.jwtSecret, { expiresIn: 600 });
  const sale = await call('POST', '/api/sales', { token, body: {} });
  assert.deepEqual([sale.status, sale.body.code], [403, 'ACCESO_SIA_SIN_CAJA']);
  const report = await call('GET', '/api/productos/export.csv', { token });
  assert.notEqual(report.body?.code, 'ACCESO_SIN_CAJA_RESTRINGIDO');
  assert.notEqual(report.status, 403);
});

test('HTTP: token de cliente en /api/tienda/* no se confunde con el del personal', async () => {
  fakeDb.reset();
  const customerToken = crypto.randomBytes(32).toString('base64url').slice(0, 43);
  const res = await call('GET', '/api/tienda/cuenta', { token: customerToken });
  assert.notEqual(res.body?.code, 'ACCESO_SIN_CAJA_RESTRINGIDO');
  const staff = await call('GET', '/api/tienda/cuenta', { token: sinCajaToken(3) });
  assert.deepEqual([staff.status, staff.body.code], [403, 'ACCESO_SIN_CAJA_RESTRINGIDO']);
});

// --- Revision del codigo de server.js -----------------------------------------------------
test('server.js: el control sin caja va tras jwt.verify en las ramas publica y protegida, antes del de Acceso SIA', () => {
  const source = sources['server.js'];
  const start = source.indexOf("app.use(async (req, res, next) => {\n  // En minusculas");
  const block = source.slice(start, source.indexOf('\n});', start));
  const calls = [...block.matchAll(/if \(await enforceSinCaja\(req, res, \{ loadUser: loadSinCajaUser \}\)\) return undefined;/g)];
  assert.equal(calls.length, 2);
  const publicVerify = block.indexOf('req.user = jwt.verify(optionalToken');
  const protectedVerify = block.indexOf('req.user = jwt.verify(token');
  const siaChecks = [...block.matchAll(/if \(rejectAccesoSiaWithoutCaja\(req, res\)\) return undefined;/g)].map((m) => m.index);
  assert.ok(calls[0].index > publicVerify && calls[0].index < siaChecks[0]);
  assert.ok(calls[1].index > protectedVerify && calls[1].index < siaChecks[1]);
  assert.match(block, /staffPayload\.scope === SIN_CAJA_SCOPE/);
});
