// M-066: permisos de cajero en el servidor, pase de autorizacion temporal y lineas de venta.
// Carga el server.js real de cada backend con base y configuracion falsas (sin MariaDB).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const modules = path.join(ROOT, 'server', 'node_modules');
const jwt = require(path.join(modules, 'jsonwebtoken'));
const bcrypt = require(path.join(modules, 'bcryptjs'));
const permisos = require('../server/permisos_cajero');
const { unirLineas, subtotalGranelValido, aplicarCombos } = require('../server/venta_lineas');

const BACKENDS = {
  servidor: path.join(ROOT, 'server'),
  paquete: path.join(ROOT, 'paquete_cliente_db', 'server'),
};
const CLAVE = crypto.randomBytes(9).toString('hex');
const HASH = bcrypt.hashSync(CLAVE, 4);

const leer = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const RUTA_RE = /^[ \t]*(?:app|router)\.(post|put|patch|delete|all)\(\s*(['"`])([^'"`]+)\2/;

function rutasDeEscritura(dir) {
  return ['server.js', 'tienda_routes.js', 'tienda_admin.js']
    .filter((file) => fs.existsSync(path.join(dir, file)))
    .flatMap((file) => leer(dir, file).split(/\r?\n/).map((line) => line.match(RUTA_RE)).filter(Boolean))
    .map((m) => ({ method: m[1].toUpperCase(), path: m[3].replace(/(.)\/$/, '$1') }))
    .filter((r) => !r.path.startsWith('/api/tienda/'));
}

function rutasPublicas(dir) {
  const source = leer(dir, 'server.js');
  const block = source.slice(source.indexOf('const publicRoutes = ['));
  return [...block.slice(0, block.indexOf('];')).matchAll(/method: '(\w+)', path: '([^']+)'/g)].map((m) => `${m[1]} ${m[2]}`);
}

test('los modulos compartidos son identicos en los dos backends', () => {
  for (const file of ['permisos_cajero.js', 'venta_lineas.js']) {
    assert.equal(leer(BACKENDS.servidor, file), leer(BACKENDS.paquete, file), file);
  }
});

for (const [nombre, dir] of Object.entries(BACKENDS)) {
  test(`${nombre}: toda ruta que escribe tiene su permiso definido`, () => {
    const rutas = rutasDeEscritura(dir);
    assert.ok(rutas.length > 70, `hay ${rutas.length}`);
    const publicas = new Set(rutasPublicas(dir));
    const faltan = rutas.filter((r) => !publicas.has(`${r.method} ${r.path}`)
      && !permisos.RUTAS_ESCRITURA.some((x) => x.method === r.method && x.path === r.path));
    assert.deepEqual(faltan, []);
  });

  test(`${nombre}: las rutas EN_RUTA y las de base de datos validan el rol`, () => {
    const source = leer(dir, 'server.js').replace(/\r\n/g, '\n');
    const lecturas = ['export', 'verify', 'maintenance-file', 'maintenance-preview']
      .map((name) => ({ method: 'GET', path: `/api/database/${name}` }));
    for (const route of [...permisos.RUTAS_ESCRITURA.filter((r) => r.rule === permisos.EN_RUTA), ...lecturas]) {
      const start = source.indexOf(`app.${route.method.toLowerCase()}('${route.path}'`);
      if (start < 0) {
        assert.equal(nombre, 'paquete', `falta ${route.path}`);
        continue;
      }
      const head = source.slice(start, start + 700);
      const guard = head.search(/requireAdministrator\(req, res\)|requireAdminSia\(req, res\)|isAdminSiaUser\(/);
      const query = head.search(/db\.query|connection\.query|spawn\(|buildDatabaseSqlDump/);
      assert.ok(guard > 0 && (query < 0 || guard < query), `${nombre} ${route.method} ${route.path}`);
    }
  });
}

test('subtotal de granel: por monto si, inventado no', () => {
  const s = (cantidad, precio, subtotal, esGranel = true) => subtotalGranelValido({ esGranel, cantidad, precio, subtotal });
  assert.equal(s(0.227, 2200, 500), 500); // $500 de pan a $2.200/kg
  assert.equal(s(0.5, 2200, 1100), 1100);
  assert.equal(s(3, 900, 1), null);
  assert.equal(s(0.227, 2200, 400), null);
  assert.equal(s(3, 900, 2700, false), null); // no es granel en la base
  assert.equal(s(1, 1000, 0), null);
  assert.equal(s(1, 1000, null), null);
  // Todo monto entero que arma la pantalla (cantidad = monto / precio a 3 decimales) se respeta.
  for (const precio of [990, 2200, 12990, 45990]) {
    for (let monto = 50; monto < 5000; monto += 37) {
      assert.equal(s(Number((monto / precio).toFixed(3)), precio, monto), monto, `${monto} a ${precio}`);
    }
  }
});

test('unir lineas: una por producto; repetir lineas no multiplica el margen', () => {
  const linea = (id, qty, lineSubtotal = null) => ({ id, qty, lineSubtotal, isCommon: !id });
  assert.deepEqual(unirLineas([linea(1, 1), linea(1, 1, 0), linea(2, 0.2, 100), linea(2, 0.3, 150)]),
    [{ id: 1, qty: 2, lineSubtotal: null, isCommon: false }, { id: 2, qty: 0.5, lineSubtotal: 250, isCommon: false }]);
  assert.equal(unirLineas([linea(null, 1, 5), linea(null, 1, 5)]).length, 2);
  const [gramos] = unirLineas(Array.from({ length: 100 }, () => linea(3, 0.001, 9)));
  assert.equal(gramos.qty, 0.1);
  assert.equal(subtotalGranelValido({ esGranel: true, cantidad: gramos.qty, precio: 20000, subtotal: gramos.lineSubtotal }), null);
  assert.equal(unirLineas([linea(4, 1, 1000), linea(4, 1)])[0].lineSubtotal, null);
});

// --- server.js real por HTTP ----------------------------------------------------------------
const TODOS = Object.values(permisos.PERMISOS_POR_SECCION).flat().concat([
  'ventas_producto_comun', 'ventas_historial', 'ventas_entrada_efectivo', 'ventas_salida_efectivo',
  'ventas_cobrar_ticket', 'ventas_cancelar_ticket',
]);

function usuario(id, user, { admin = 0, activo = 1, si = [] } = {}) {
  const row = { id, user, nombre: user, contrasena: HASH, es_administrador: admin, activo };
  for (const field of TODOS) row[field] = si.includes(field) ? 1 : 0;
  return row;
}

function baseFalsa() {
  const state = { users: new Map(), log: [], promos: [], claves: new Map(), sinTablaClaves: false };
  const productos = {
    7: { id_producto: 7, descripcion: 'Bebida', precio_venta: '900.00', utiliza_inventario: 1, cantidad_actual: 50, formato_venta: 'unidad' },
    8: { id_producto: 8, descripcion: 'Pan', precio_venta: '2200.00', utiliza_inventario: 1, cantidad_actual: 50, formato_venta: 'kilo' },
    9: { id_producto: 9, descripcion: 'Queso', precio_venta: '8000.00', utiliza_inventario: 0, cantidad_actual: 0, formato_venta: 'granel' },
    10: { id_producto: 10, descripcion: 'Bolsa', precio_venta: '100.00', utiliza_inventario: 0, cantidad_actual: 0, formato_venta: 'unidad' },
  };
  async function query(sql, params = []) {
    const text = sql.replace(/\s+/g, ' ').trim();
    state.log.push({ text, params });
    if (/FROM usuarios u LEFT JOIN cajero_permisos p .* WHERE u\.id = \?/.test(text) || /FROM usuarios WHERE id = \?/.test(text)) {
      const row = state.users.get(Number(params[0]));
      return [row ? [{ ...row }] : []];
    }
    if (/WHERE LOWER\(u\.user\) = LOWER\(\?\)/.test(text)) return [[...state.users.values()].filter((u) => u.user === params[0])];
    if (/^SELECT id_corte, estado, hora_apertura FROM corte_caja/.test(text)) return [[{ id_corte: 1, estado: 'abierto', hora_apertura: new Date() }]];
    if (/FROM productos p LEFT JOIN formato_venta/.test(text) && Array.isArray(params[0])) return [params[0].map((id) => productos[id]).filter(Boolean)];
    if (/^SELECT ppi\.product_id, pp\.id AS promotion_id/.test(text)) {
      return [state.promos.flatMap((p) => p.productos.filter((id) => params[0].includes(id)).map((id) => ({
        product_id: id, promotion_id: p.id, promotion_name: p.nombre, promo_type: p.promo_type, min_qty: p.min_qty,
        discount_percent: p.discount_percent, combo_price: p.combo_price,
        ...(/COUNT\(\*\).* AS product_count/.test(text) ? { product_count: p.productos.length } : {}),
      })))];
    }
    if (/venta_claves/.test(text) && !/^CREATE/.test(text)) {
      if (state.sinTablaClaves) throw Object.assign(new Error('no existe'), { code: 'ER_NO_SUCH_TABLE' });
      if (/^INSERT/.test(text)) {
        if (state.claves.has(params[0])) throw Object.assign(new Error('repetida'), { code: 'ER_DUP_ENTRY' });
        state.claves.set(params[0], { huella: params[1], folio_ticket: '1', numero_ticket: 1, usuario_id: 4, caja_id: 1, metodo_pago: 'efectivo', total: '900.00' });
        return [{ affectedRows: 1 }];
      }
      if (/^UPDATE/.test(text)) { state.claves.get(params[1]).id_venta = params[0]; return [{ affectedRows: 1 }]; }
      const fila = state.claves.get(params[0]);
      // clavesOcultas: el otro envio aun no confirma cuando se consulta por primera vez.
      if (state.clavesOcultas > 0) { state.clavesOcultas -= 1; return [[]]; }
      return [fila ? [{ ...fila }] : []];
    }
    if (/^(INSERT|UPDATE|DELETE|TRUNCATE|SET)/i.test(text)) return [{ affectedRows: 1, insertId: 501 }];
    return [[]];
  }
  let first = true;
  return {
    state,
    query,
    getConnection() {
      if (first) { first = false; return new Promise(() => {}); } // el arranque queda en espera
      return Promise.resolve({ query, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {} });
    },
  };
}

const config = {
  env: 'test', apiHost: '127.0.0.1', apiPort: 0,
  db: { host: 'x', user: 'x', password: '', database: 'prueba', port: 3306, connectionLimit: 1 },
  corsOrigin: '*', jwtSecret: crypto.randomBytes(32).toString('hex'), jwtExpiresIn: '24h', refreshTokenExpiresIn: '16h',
  smtp: { host: '', port: 587, secure: false, user: '', pass: '', from: '' },
  backup: { runnerEnabled: false, host: '', port: 3306, user: '', password: '', databaseName: 'x', mysqlBinDir: '' },
  dte: { certSecret: 'prueba' }, googleClientId: null,
};

function cargarApp(dir, db, spawns) {
  const express = require(path.join(modules, 'express'));
  let app = null;
  const wrapper = Object.assign((...args) => { app = express(...args); return app; }, express);
  const file = path.join(dir, 'server.js');
  const original = Module._load;
  Module._load = function load(request, parent, ...rest) {
    if (parent?.filename && path.dirname(parent.filename) === dir) {
      if (request === './db') return db;
      if (request === './config') return { config, isProd: false };
      if (request === 'express') return wrapper;
      if (parent.filename === file && request === 'child_process') {
        const never = () => { spawns.push(1); return { unref() {}, on() {} }; };
        return { ...original.call(this, request, parent, ...rest), spawn: never, execFile: never, exec: never };
      }
      // El paquete no trae node_modules ni dte_module.js: usa los del servidor.
      if (!request.startsWith('.') && !Module.isBuiltin(request)) return original.call(this, path.join(modules, request), parent, ...rest);
      if (request === './dte_module' && !fs.existsSync(path.join(dir, 'dte_module.js'))) {
        return original.call(this, path.join(BACKENDS.servidor, 'dte_module.js'), parent, ...rest);
      }
    }
    return original.call(this, request, parent, ...rest);
  };
  try { require(file); } finally { Module._load = original; }
  return app;
}

for (const [nombre, dir] of Object.entries(BACKENDS)) {
  test(`${nombre}: permisos, autorizacion temporal y ventas por HTTP`, async (t) => {
    const db = baseFalsa();
    const spawns = [];
    const app = cargarApp(dir, db, spawns);
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const url = `http://127.0.0.1:${server.address().port}`;
    const silencio = console.error;
    console.error = () => {};
    t.after(() => { console.error = silencio; server.close(); });

    db.state.users = new Map([
      [1, usuario(1, 'admin_sia', { admin: 1 })],
      [2, usuario(2, 'jefa', { admin: 1 })],
      [3, usuario(3, 'cero')],
      [4, usuario(4, 'vende', { si: ['ventas_cobrar_ticket', 'ventas_salida_efectivo'] })],
      [5, usuario(5, 'bodega', { si: ['inventario_agregar_mercancia', 'productos_crear'] })],
      [6, usuario(6, 'inactiva', { activo: 0, admin: 1 })],
    ]);
    const token = (sub, extra = {}) => jwt.sign({ sub, name: 'x', ...extra }, config.jwtSecret, { expiresIn: 600 });
    async function call(method, p, { as, body, pase } = {}) {
      db.state.log = [];
      const headers = { 'Content-Type': 'application/json' };
      if (as) headers.Authorization = `Bearer ${typeof as === 'string' ? as : token(as)}`;
      if (pase) headers[permisos.CABECERA_AUTORIZACION] = pase;
      const res = await fetch(url + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json().catch(() => null) };
    }
    const escribio = () => db.state.log.some((q) => /^(INSERT|UPDATE|DELETE|TRUNCATE)/i.test(q.text));

    await t.test('cajero sin permisos: 403 en cada ruta que pide permiso, sin escribir', async () => {
      const publicas = new Set(rutasPublicas(dir));
      for (const r of rutasDeEscritura(dir)) {
        const rule = permisos.reglaPara(r.method, r.path.replace(/:\w+/g, '1'), {});
        if (publicas.has(`${r.method} ${r.path}`) || !Array.isArray(rule)) continue;
        const res = await call(r.method, r.path.replace(/:\w+/g, '1'), { as: 3, body: {} });
        assert.deepEqual([res.status, res.body?.code], [403, 'SIN_PERMISO'], `${r.method} ${r.path}`);
        assert.equal(escribio(), false, r.path);
      }
    });

    await t.test('ruta sin clasificar se rechaza; las lecturas y el turno propio siguen', async () => {
      assert.equal((await call('POST', '/api/no-existe', { as: 2, body: {} })).status, 403);
      assert.equal((await call('GET', '/api/productos', { as: 3 })).status, 200);
      assert.equal((await call('PUT', '/api/updateUser', { as: 3, body: { id: 3, estado_usuario: 0 } })).status, 200);
      assert.notEqual((await call('POST', '/api/turno/iniciar', { as: 3, body: {} })).status, 403);
    });

    await t.test('usuario desactivado no escribe aunque sea administrador', async () => {
      const res = await call('PUT', '/api/tax-settings', { as: 6, body: {} });
      assert.deepEqual([res.status, res.body.code], [401, 'USER_DISABLED']);
    });

    await t.test('el permiso depende del cuerpo: inventario y movimientos de caja', async () => {
      const inventario = (body) => call('PUT', '/api/productos/1/inventory', { as: 5, body });
      assert.equal((await inventario({ cantidad_delta: -1 })).status, 403);
      assert.equal((await inventario({ cantidad_delta: '-0,5' })).status, 403);
      assert.equal((await inventario({ cantidad_delta: 5, movement_type: 'Ajuste' })).status, 403);
      assert.notEqual((await inventario({ cantidad_delta: 5 })).status, 403);
      const caja = (tipo) => call('POST', '/api/cash-movements', { as: 4, body: { tipo, monto: 10, numero_caja: 1 } });
      assert.equal((await caja('entrada')).status, 403);
      assert.equal((await caja('abono')).status, 403);
      assert.notEqual((await caja(' SALIDA ')).status, 403);
    });

    await t.test('base de datos y reinicio: solo administrador; vaciar, solo admin_sia', async () => {
      const rutas = [['GET', 'database/export'], ['GET', 'database/verify'], ['GET', 'database/maintenance-file'],
        ['GET', 'database/maintenance-preview'], ['POST', 'database/send-diagnostics'], ['POST', 'database/reset'], ['POST', 'system/restart-backend']];
      db.state.users.set(3, usuario(3, 'cero', { si: ['configuracion_acceso'] }));
      for (const as of [3, 6]) {
        for (const [method, p] of rutas) {
          const body = method === 'POST' ? { confirm: true, restart: true } : undefined;
          assert.equal((await call(method, `/api/${p}`, { as, body })).status, 403, `${p} usuario ${as}`);
          assert.equal(escribio(), false);
        }
      }
      assert.equal((await call('POST', '/api/database/reset', { as: 2, body: { confirm: true } })).status, 403);
      assert.equal(spawns.length, 0);
      assert.equal((await call('POST', '/api/database/reset', { as: 1, body: {} })).status, 400);
      db.state.users.set(3, usuario(3, 'cero'));
    });

    await t.test('autorizacion temporal: suma solo lo de quien autorizo, en esa seccion y a ese cajero', async () => {
      const pedir = (username, section_id, as = 3) => call('POST', '/api/auth/verify-admin', { as, body: { username, password: CLAVE, section_id } });
      const crear = (pase, as = 3) => call('POST', '/api/productos', { as, body: {}, pase });
      const admin = (await pedir('jefa', 'product')).body.section_token;
      assert.ok(admin);
      assert.notEqual((await crear(admin)).status, 403);
      assert.equal((await call('PUT', '/api/tax-settings', { as: 3, body: {}, pase: admin })).body.code, 'SIN_PERMISO', 'otra seccion');
      assert.equal((await crear(admin, 4)).body.code, 'AUTORIZACION_VENCIDA', 'otro cajero');
      assert.equal((await call('GET', '/api/productos', { as: admin })).status, 401, 'no sirve como sesion');
      assert.equal((await crear(token(2))).status, 403, 'una sesion no sirve como pase');
      assert.equal((await crear('basura')).body.code, 'AUTORIZACION_VENCIDA');

      const bodega = (await pedir('bodega', 'product')).body.section_token;
      assert.notEqual((await crear(bodega)).status, 403);
      assert.equal((await call('DELETE', '/api/productos/1', { as: 3, pase: bodega })).status, 403, 'bodega no elimina');

      const conf = (await pedir('jefa', 'configuration')).body.section_token;
      assert.notEqual((await call('PUT', '/api/tax-settings', { as: 3, body: {}, pase: conf })).status, 403);
      assert.equal((await call('GET', '/api/database/export', { as: 3, pase: conf })).status, 403);
      assert.equal((await call('POST', '/api/cajeros', { as: 3, body: {}, pase: conf })).status, 403);

      db.state.users.get(2).activo = 0;
      assert.equal((await crear(admin)).body.code, 'AUTORIZACION_VENCIDA', 'quien autorizo fue desactivado');
      db.state.users.get(2).activo = 1;
      const vencido = jwt.sign({ typ: 'autorizacion_seccion', por: 2, seccion: 'product' }, `${config.jwtSecret}:autorizacion_seccion`, { subject: '3', expiresIn: -5 });
      assert.equal((await crear(vencido)).body.code, 'AUTORIZACION_VENCIDA');
      const sinSesion = await call('POST', '/api/auth/verify-admin', { body: { username: 'jefa', password: CLAVE, section_id: 'product' } });
      assert.equal(sinSesion.body.section_token, null, 'sin sesion no hay pase');
    });

    await t.test('ventas: el mismo cobro enviado varias veces se registra una sola vez (M-071)', async () => {
      const K = '11111111-2222-4333-8444-555555555555';
      const cobrar = async (clave_venta, quantity = 1) => {
        const res = await call('POST', '/api/sales', {
          as: 4, body: { numero_ticket: 1, cajero: 4, numero_caja: 1, metodo_pago: 'efectivo', monto_efectivo: 9999, clave_venta, producto: [{ id_producto: 7, quantity }] },
        });
        const cuenta = (re) => db.state.log.filter((q) => re.test(q.text)).length;
        return { ...res, ventas: cuenta(/^INSERT INTO ventas /), stock: cuenta(/^UPDATE productos SET cantidad_actual/) };
      };
      const primera = await cobrar(K);
      assert.deepEqual([primera.status, primera.ventas, primera.stock, primera.body.repetida], [200, 1, 1, undefined]);
      const otra = await cobrar(K);
      assert.deepEqual([otra.status, otra.ventas, otra.stock, otra.body.repetida, otra.body.mismos_productos, otra.body.venta_id, otra.body.total], [200, 0, 0, true, true, 501, 900]);
      const cambiada = await cobrar(K, 2);
      assert.deepEqual([cambiada.status, cambiada.ventas, cambiada.body.repetida, cambiada.body.mismos_productos], [200, 0, true, false]);
      // Dos envios a la vez: el segundo no la ve al consultar, pero choca al reservar la clave.
      db.state.clavesOcultas = 1;
      const simultanea = await cobrar(K);
      assert.deepEqual([simultanea.status, simultanea.ventas, simultanea.stock, simultanea.body.repetida], [200, 0, 0, true]);
      // Anulada o de otra caja: no vale como cobro ni se registra con esa clave.
      for (const cambio of [{ folio_ticket: 'ANULADA-1' }, { folio_ticket: '1', caja_id: 2 }]) {
        Object.assign(db.state.claves.get(K), cambio);
        const res = await cobrar(K);
        assert.deepEqual([res.status, res.body.code, res.ventas], [409, 'CLAVE_USADA', 0]);
      }
      // Clave nueva, sin clave (pantalla vieja) o sin la tabla: se vende.
      assert.equal((await cobrar('99999999-2222-4333-8444-555555555555')).ventas, 1);
      assert.equal((await cobrar(undefined)).ventas, 1);
      db.state.sinTablaClaves = true;
      const sinTabla = await cobrar(K);
      assert.deepEqual([sinTabla.status, sinTabla.ventas], [200, 1]);
      db.state.sinTablaClaves = false;
    });

    await t.test('ventas: el total lo pone el servidor', async () => {
      const vender = async (producto, as = 4) => {
        const res = await call('POST', '/api/sales', {
          as, body: { numero_ticket: 1, cajero: as, numero_caja: 1, metodo_pago: 'efectivo', monto_efectivo: 99999, producto },
        });
        const insert = db.state.log.find((q) => /^INSERT INTO ventas /.test(q.text));
        return { status: res.status, body: res.body, total: insert ? insert.params[8] : null };
      };
      const trampa = await vender([{ id_producto: 7, quantity: 3, precio_venta: 1, formato_venta: 'granel', line_subtotal: 1 }]);
      assert.deepEqual([trampa.status, trampa.total], [200, 2700]);
      assert.equal((await vender([{ id_producto: 8, quantity: 3, formato_venta: 'granel', line_subtotal: 1 }])).total, 6600);
      assert.equal((await vender([{ id_producto: 8, quantity: 0.227, formato_venta: 'granel', line_subtotal: 500 }])).total, 500);
      assert.equal((await vender([{ id_producto: 7, quantity: 1 }, { id_producto: 7, quantity: 1 }])).total, 1800);
      // Precio del granel cambiado con la venta armada: avisa y no registra nada.
      for (const linea of [{ quantity: 1, line_subtotal: 2000 }, { quantity: 1, line_subtotal: 0 }, { quantity: 0.001, line_subtotal: 2 }]) {
        const cambio = await vender([{ id_producto: 8, precio_venta: 2000, formato_venta: 'granel', ...linea }]);
        assert.deepEqual([cambio.status, cambio.body.code, cambio.total], [409, 'PRECIO_CAMBIADO', null]);
        assert.deepEqual(cambio.body.productos, [{ id_producto: 8, descripcion: 'Pan', precio_venta: 2200 }]);
        assert.equal(escribio(), false);
      }
      assert.equal((await vender([{ id_producto: 8, precio_venta: '2200.00', quantity: 1, line_subtotal: 2200 }])).total, 2200);
      assert.equal((await vender([{ id_producto: 7, precio_venta: 800, quantity: 1 }])).total, 900, 'la unidad sigue igual');
      const comun = [{ quantity: 2, precio_venta: 300, descripcion: 'Bolsa', line_subtotal: 1 }];
      assert.equal((await vender(comun)).body.code, 'SIN_PERMISO');
      assert.equal((await vender(comun, 2)).total, 600);
    });

    await t.test('promociones y combos: el servidor registra el total que muestra la pantalla', async () => {
      const PRECIOS = { 7: 900, 8: 2200, 9: 8000, 10: 100 };
      const comparar = async (promos, carrito) => {
        db.state.promos = promos;
        const cart = carrito.map(([id, quantity, line_subtotal = 0]) => ({
          id_producto: id, quantity, line_subtotal, precio_venta: PRECIOS[id], formato_venta: id === 8 || id === 9 ? 'granel' : 'unidad',
        }));
        const pantalla = totalDePantalla(promos, cart);
        const res = await call('POST', '/api/sales', {
          as: 4, body: { numero_ticket: 1, cajero: 4, numero_caja: 1, metodo_pago: 'efectivo', monto_efectivo: 999999, producto: cart },
        });
        const detalle = JSON.stringify({ promos, carrito });
        assert.equal(res.status, 200, detalle);
        const total = db.state.log.find((q) => /^INSERT INTO ventas /.test(q.text)).params[8];
        const lineas = db.state.log.filter((q) => /^INSERT INTO detalle_venta /.test(q.text)).map((q) => q.params[4]);
        assert.equal(total, pantalla.totalSubtotal, detalle);
        assert.deepEqual(lineas, pantalla.lines.map((l) => l.subtotal), detalle);
        assert.equal(lineas.reduce((a, b) => a + b, 0), total, detalle);
        return total;
      };
      const combo = (id, combo_price, productos) => ({ id, nombre: `Combo ${id}`, promo_type: 'combo', min_qty: 1, discount_percent: 0, combo_price, productos });
      const cantidad = (id, min_qty, discount_percent, productos) => ({ id, nombre: `Lleva ${id}`, promo_type: 'single', min_qty, discount_percent, combo_price: null, productos });

      const quesoBebida = [combo(1, 7500, [9, 7])];
      assert.equal(await comparar(quesoBebida, [[9, 1, 8000], [7, 1]]), 7500, 'granel agregado por monto');
      assert.equal(await comparar(quesoBebida, [[9, 1], [7, 1]]), 7500, 'granel ajustado con +/-');
      assert.equal(await comparar(quesoBebida, [[9, 1.5, 12000], [7, 2]]), 12400, 'kilo y medio: un solo combo');
      assert.equal(await comparar(quesoBebida, [[9, 0.9, 7200], [7, 1]]), 8100, 'menos de un kilo: sin combo');
      assert.equal(await comparar([combo(1, 5000, [9, 10])], [[9, 1, 8000], [10, 1]]), 5000, 'producto barato no queda bajo cero');
      assert.equal(await comparar([combo(1, 9000, [9, 7, 10])], [[9, 1, 8000], [7, 1]]), 8900, 'combo incompleto no aplica');
      assert.equal(await comparar([cantidad(1, 2, 50, [9])], [[9, 2.5]]), 20000, 'promocion por cantidad no aplica a granel');
      assert.equal(await comparar([combo(2, 7000, [9, 7]), combo(1, 7500, [9, 7])], [[9, 1, 8000], [7, 1]]), 7500, 'mismo orden de combos');

      let semilla = 20261227;
      const azar = (n) => { semilla = (semilla * 1103515245 + 12345) % 2147483648; return Math.floor((semilla / 2147483648) * n); };
      let conDescuento = 0;
      for (let i = 0; i < 300; i += 1) {
        const promos = [];
        for (let id = 1; id <= 1 + azar(3); id += 1) {
          const ids = [7, 8, 9, 10].filter(() => azar(3) > 0);
          if (azar(4) === 0) promos.push(cantidad(id, 2 + azar(2), 10 + azar(40), ids.length ? ids : [7]));
          else if (ids.length > 1) promos.push(combo(id, 100 + azar(9000), ids));
        }
        const carrito = [7, 8, 9, 10].filter(() => azar(4) > 0).map((id) => {
          if (id === 7 || id === 10) return [id, 1 + azar(5)];
          if (azar(2)) return [id, (1 + azar(3500)) / 1000];
          const monto = 100 + azar(25000);
          return [id, Number((monto / PRECIOS[id]).toFixed(3)), monto];
        });
        if (!carrito.length) continue;
        const total = await comparar(promos, carrito);
        if (total < carrito.reduce((a, [id, q, m]) => a + (m || Math.round(q * PRECIOS[id])), 0)) conDescuento += 1;
      }
      assert.ok(conDescuento > 50, `carritos con descuento: ${conDescuento}`);
      db.state.promos = [];
    });
  });
}

// --- Granel en la pantalla (js/scripts.js) ---
function funcionesDePantalla(nombres, globales) {
  const source = fs.readFileSync(path.join(ROOT, 'js', 'scripts.js'), 'utf8').replace(/\r\n/g, '\n');
  const code = nombres.map((n) => source.match(new RegExp(`^(async )?function ${n}\\([\\s\\S]*?^}`, 'm'))[0]).join('\n');
  return new Function(...Object.keys(globales), `${code}\nreturn { ${nombres.join(', ')} };`)(...Object.values(globales));
}

function totalDePantalla(promos, cart) {
  const source = fs.readFileSync(path.join(ROOT, 'js', 'scripts.js'), 'utf8').replace(/\r\n/g, '\n');
  const code = ['roundClpAmount', 'roundPromotionalUnitToNearestTen', 'normalizePromotionProductIds', 'normalizeText', 'normalizeSaleFormatValue',
    'resolveProductSaleFormat', 'isBulkSaleProduct', 'parseSinglePromotionPattern', 'formatPromotionNumberInputValue',
    'buildSalesSinglePromotionRuleMap', 'buildSalesComboPromotionRules', 'resolveCartItemSinglePromotionRule',
    'calculateSinglePromotionLinePricing', 'getCartPricingSnapshot',
  ].map((n) => source.match(new RegExp(`^function ${n}\\([\\s\\S]*?^}`, 'm'))[0]).join('\n');
  return new Function('promos', 'cart', `let salesPromotionRulesByProduct, salesComboPromotionRules;
    ${code}
    salesPromotionRulesByProduct = buildSalesSinglePromotionRuleMap(promos);
    salesComboPromotionRules = buildSalesComboPromotionRules(promos);
    return getCartPricingSnapshot(cart);`)(promos, cart);
}

test('combos que comparten productos: ninguno consume el valor de las unidades del otro', () => {
  const linea = (id, qty, precio) => ({ id, qty, subtotal: qty * precio, effectiveUnitPrice: precio, comboDiscount: 0 });
  const lineas = [linea(1, 4, 100), linea(2, 4, 400), linea(3, 2, 700), linea(4, 3, 6500)];
  const descuento = aplicarCombos(lineas, [
    { promotionId: 1, promotionName: 'ABD', comboPrice: 4600, productCount: 3, productIds: [1, 2, 4] },
    { promotionId: 2, promotionName: 'AB', comboPrice: 400, productCount: 2, productIds: [1, 2] },
  ]);
  assert.equal(lineas.reduce((a, l) => a + l.subtotal, 0) - descuento, 15600);
  const promos = [
    { id: 1, nombre: 'ABD', promo_type: 'combo', combo_price: 4600, productos: [1, 2, 4] },
    { id: 2, nombre: 'AB', promo_type: 'combo', combo_price: 400, productos: [1, 2] },
  ];
  const cart = lineas.map((l) => ({ id_producto: l.id, quantity: l.qty, precio_venta: l.effectiveUnitPrice, formato_venta: 'unidad' }));
  assert.equal(totalDePantalla(promos, cart).totalSubtotal, 15600);
});

test('granel en pantalla: sumar montos calza con el servidor y usa el precio nuevo', () => {
  const { sumarGranel } = funcionesDePantalla(['sumarGranel'], {});
  const vacio = { cantidadActual: 0, subtotalActual: 0, precioActual: 0 };
  let linea = { ...vacio };
  for (let i = 0; i < 3; i += 1) {
    const r = sumarGranel({ ...linea, cantidad: 0.022, monto: 1030, precio: 45990 });
    linea = { cantidadActual: r.cantidad, subtotalActual: r.subtotal, precioActual: 45990 };
  }
  assert.deepEqual([linea.cantidadActual, linea.subtotalActual], [0.067, 3090]);
  assert.equal(subtotalGranelValido({ esGranel: true, cantidad: 0.067, precio: 45990, subtotal: 3090 }), 3090);
  const nuevo = sumarGranel({ cantidadActual: 1, subtotalActual: 7990, precioActual: 7990, cantidad: 0.5, monto: 4495, precio: 8990 });
  assert.deepEqual(nuevo, { cantidad: 1.5, subtotal: 13485, precioCambio: true });
});

function cajaFalsa({ cart, producto, monto }) {
  const avisos = [];
  const campos = { 'bulk-product-grams': { value: '' }, 'bulk-product-total': { value: String(monto || '') } };
  const nada = () => {};
  const fns = funcionesDePantalla(['roundClpAmount', 'formatSalesTicketMoney', 'sumarGranel', 'showSaleNotCharged', 'showSaleNotice', 'actualizarPreciosGranel', 'confirmBulkProductToCart'], {
    cart, window: {}, bulkProductPopupContext: { product: producto }, bulkProductLastEditedField: 'total', selectedCartIndex: -1,
    document: { getElementById: (id) => campos[id] },
    parseWeightInputToGrams: Number, parseMoneyInputValue: Number, formatKgQuantity: String,
    getCartItemSubtotalAmount: () => 7550, // con descuento de combo: no debe usarse para la cantidad
    getCartTotalAmount: () => cart.reduce((a, i) => a + i.line_subtotal, 0),
    alert: (m) => avisos.push(m), updateCartUI: nada, closeBulkProductPopup: nada, clearPaymentWarning: nada, resetPaymentInputs: nada,
    cerrarPopUp: nada,
  });
  return { avisos, ...fns };
}

test('granel en pantalla: el stock se revisa con la cantidad final', async () => {
  const cart = [];
  const producto = { id_producto: 8, descripcion: 'Queso', precio_venta: 45990, utiliza_inventario: 1, cantidad_actual: 0.066 };
  const caja = cajaFalsa({ cart, producto, monto: 1030 });
  for (let i = 0; i < 3; i += 1) await caja.confirmBulkProductToCart();
  assert.equal(caja.avisos.length, 1);
  assert.match(caja.avisos[0], /Stock disponible: 0\.066/);
  assert.deepEqual([cart.length, cart[0].quantity <= 0.066, cart[0].line_subtotal], [1, true, 2060]);
});

test('granel en pantalla: el aviso de precio actualiza el ticket y lo dice', async () => {
  const cart = [{ id_producto: 8, descripcion: 'Jamon', precio_venta: '7990.00', quantity: 1, line_subtotal: 7990 }];
  const caja = cajaFalsa({ cart, producto: { ...cart[0], precio_venta: 8990 }, monto: 899 });
  await caja.actualizarPreciosGranel([{ id_producto: 8, descripcion: 'Jamon', precio_venta: 8990 }]);
  assert.deepEqual([cart[0].precio_venta, cart[0].line_subtotal], [8990, 8990]);
  assert.match(caja.avisos[0], /de \$7990 a \$8990 el kilo[\s\S]*Nuevo total: \$8990/);

  cart[0].precio_venta = 7990; cart[0].line_subtotal = 7990;
  await caja.confirmBulkProductToCart();
  assert.match(caja.avisos[1], /cambió de \$7990 a \$8990/);
  assert.deepEqual([cart[0].precio_venta, cart[0].quantity, cart[0].line_subtotal], [8990, 1.1, 9889]);

  await caja.actualizarPreciosGranel([{ id_producto: 8, descripcion: 'Jamon', precio_venta: 0 }]);
  assert.match(caja.avisos[2], /Jamon: quedó sin precio\. Quítalo del ticket/);
  assert.deepEqual([cart[0].precio_venta, cart[0].line_subtotal], [8990, 9889]);
});

test('granel en pantalla: agregar tras ajustar con +/- en un combo conserva la cantidad pesada', async () => {
  const cart = [{ id_producto: 8, descripcion: 'Queso', precio_venta: 8000, quantity: 1, line_subtotal: 0 }];
  const caja = cajaFalsa({ cart, producto: { ...cart[0] }, monto: 800 });
  await caja.confirmBulkProductToCart();
  assert.deepEqual([cart[0].quantity, cart[0].line_subtotal], [1.1, 8800]);
});

// --- Pantalla -------------------------------------------------------------------------------
test('pantalla: el pase va solo a la API, tambien desde una ventana embebida, y se borra al vencer', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'js', 'autorizacion_seccion.js'), 'utf8');
  const enviados = [];
  let respuesta = { status: 200, body: {} };
  const ventana = (parent) => {
    const win = {
      location: { href: 'http://tienda.test/home.php' },
      Headers,
      MinimarketApi: { resolveApiBase: () => 'http://tienda.test/' },
      fetch: async (_url, init) => {
        enviados.push(new Headers(init?.headers).get('X-Autorizacion-Seccion'));
        return new Response(JSON.stringify(respuesta.body), { status: respuesta.status });
      },
    };
    win.parent = parent || win;
    new Function('window', 'module', source)(win, undefined);
    return win;
  };
  const home = ventana();
  const popup = ventana(home);
  await popup.fetch('http://tienda.test/api/tax-settings');
  let vencido = 0;
  home.MinimarketAutorizacion.guardar('pase1', () => { vencido += 1; });
  await popup.fetch('http://tienda.test/api/tax-settings', { method: 'PUT', headers: { Authorization: 'Bearer x' } });
  await home.fetch('http://otro.test/api/tax-settings');
  await home.fetch('http://tienda.test/js/x.js');
  assert.deepEqual(enviados, [null, 'pase1', null, null]);
  respuesta = { status: 403, body: { code: 'AUTORIZACION_VENCIDA' } };
  await popup.fetch('http://tienda.test/api/tax-settings');
  assert.deepEqual([vencido, home.MinimarketAutorizacion.leer()], [1, '']);
});

test('pantalla: cada ventana de Configuracion que un cajero autorizado puede abrir envia el pase', () => {
  const { POPUP_REQUIRED_ROLE } = require('../js/config_admin_guard');
  const compartidos = ['functions', 'scripts', 'network_retry'];
  let revisadas = 0;
  for (const file of fs.readdirSync(path.join(ROOT, 'popup')).filter((f) => f.endsWith('.php'))) {
    if (POPUP_REQUIRED_ROLE[file.replace('.php', '')]) continue;
    const html = fs.readFileSync(path.join(ROOT, 'popup', file), 'utf8');
    const own = [...html.matchAll(/js\/(\w+)\.js/g)].map((m) => m[1]).filter((n) => !compartidos.includes(n));
    const code = html + own.map((n) => fs.readFileSync(path.join(ROOT, 'js', `${n}.js`), 'utf8')).join('\n');
    if (!/method:[^\n]*['"](POST|PUT|DELETE)/.test(code)) continue;
    revisadas += 1;
    assert.match(html, /api_base\.js[^\n]*\n\s*<script src="\.\.\/js\/autorizacion_seccion\.js/, file);
  }
  assert.ok(revisadas >= 12, `se revisaron ${revisadas}`);
});
