// M-070: POST /api/productos registra la causa real de un error 500 sin datos sensibles.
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
const permisos = require('../server/permisos_cajero');

const BACKENDS = {
  servidor: path.join(ROOT, 'server'),
  paquete: path.join(ROOT, 'paquete_cliente_db', 'server'),
};
const PRODUCTO = {
  codigo_barras: '7809876543210',
  descripcion: "Galleta d'Oro secreta",
  formato_venta: 'unidad',
  costo: 4321.5,
  ganancia: 37.25,
  precio_venta: 5931,
  utiliza_inventario: 1,
  cantidad_actual: 6417,
  cantidad_minima: 0,
  cantidad_maxima: 0,
  departamento: 'Abarrotes ocultos',
  exento_iva: 0,
};
const ERROR_500 = { message: 'Error interno del servidor' };
const ERROR_409 = { code: 'PRODUCT_CODE_EXISTS', message: 'El codigo de barras ya esta registrado' };

const config = {
  env: 'test', apiHost: '127.0.0.1', apiPort: 0,
  db: { host: 'x', user: 'x', password: '', database: 'prueba', port: 3306, connectionLimit: 1 },
  corsOrigin: '*', jwtSecret: crypto.randomBytes(32).toString('hex'), jwtExpiresIn: '24h', refreshTokenExpiresIn: '16h',
  smtp: { host: '', port: 587, secure: false, user: '', pass: '', from: '' },
  backup: { runnerEnabled: false, host: '', port: 3306, user: '', password: '', databaseName: 'x', mysqlBinDir: '' },
  dte: { certSecret: 'prueba' }, googleClientId: null,
};

// Error con la forma de mysql2: trae `sql` con los valores ya puestos.
function errorMysql(code, errno, sqlState, message) {
  const sql = `INSERT INTO productos (codigo_barras, descripcion) VALUES ('${PRODUCTO.codigo_barras}', '${PRODUCTO.descripcion}')`;
  return Object.assign(new Error(message), { code, errno, sqlState, sqlMessage: message, sql });
}

function baseFalsa() {
  const state = { fallas: {}, existe: false, transaccion: [] };
  const admin = { id: 2, user: 'jefa', nombre: 'jefa', es_administrador: 1, activo: 1 };
  async function query(sql) {
    const text = sql.replace(/\s+/g, ' ').trim();
    for (const [inicio, error] of Object.entries(state.fallas)) if (text.startsWith(inicio)) throw error;
    if (/FROM usuarios/.test(text)) return [[{ ...admin }]];
    if (/^SELECT id_producto FROM productos/.test(text)) return [state.existe ? [{ id_producto: 1 }] : []];
    if (/^SELECT id_formato FROM formato_venta/.test(text)) return [[{ id_formato: 1 }]];
    if (/^SELECT id_departamento FROM departamento/.test(text)) return [[{ id_departamento: 1 }]];
    if (/^(INSERT|UPDATE|DELETE|SET)/i.test(text)) return [{ affectedRows: 1, insertId: 501 }];
    return [[]];
  }
  let first = true;
  const paso = (nombre) => async () => { state.transaccion.push(nombre); };
  return {
    state,
    query,
    getConnection() {
      if (first) { first = false; return new Promise(() => {}); } // el arranque queda en espera
      return Promise.resolve({
        query, beginTransaction: paso('begin'), commit: paso('commit'), rollback: paso('rollback'), release() {},
      });
    },
  };
}

function cargarApp(dir, db) {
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

test('la funcion que arma el registro es identica en los dos backends', () => {
  const [a, b] = Object.values(BACKENDS).map((dir) => {
    const source = fs.readFileSync(path.join(dir, 'server.js'), 'utf8');
    const start = source.indexOf('function ocultarValoresDeError(');
    assert.ok(start > 0, dir);
    return source.slice(start, source.indexOf('// Ingresar producto', start));
  });
  assert.equal(a, b);
});

for (const [nombre, dir] of Object.entries(BACKENDS)) {
  test(`${nombre}: registro de errores de POST /api/productos`, async (t) => {
    const db = baseFalsa();
    const app = cargarApp(dir, db);
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const url = `http://127.0.0.1:${server.address().port}/api/productos`;
    const original = console.error;
    let registros = [];
    console.error = (...args) => { registros.push(args); };
    t.after(() => { console.error = original; server.close(); });

    async function crear({ fallas = {}, existe = false, body = PRODUCTO, claims = {} } = {}) {
      registros = [];
      Object.assign(db.state, { fallas, existe, transaccion: [] });
      const token = jwt.sign({ sub: 2, name: 'jefa', ...claims }, config.jwtSecret, { expiresIn: 600 });
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json(), token };
    }
    // Un solo registro, de una linea y sin objetos (console.error mostraria sus propiedades).
    function registro() {
      assert.equal(registros.length, 1);
      assert.ok(registros[0].every((arg) => typeof arg === 'string'));
      const linea = registros[0].join(' ');
      assert.doesNotMatch(linea, /[\r\n]/);
      assert.match(linea, /^Error en POST \/api\/productos: /);
      return linea;
    }
    function sinDatos(linea, token, extra = []) {
      const valores = [PRODUCTO.codigo_barras, 'Galleta', 'Oro', 'secreta', '4321', '37.25', '5931', '6417', 'ocultos',
        'INSERT INTO', 'VALUES', token, 'Bearer', ...extra];
      for (const valor of valores) assert.ok(!linea.includes(valor), `aparece ${valor}: ${linea}`);
    }

    await t.test('500: registra codigo, causa y ubicacion, sin valores', async () => {
      const casos = [
        ['ER_TRUNCATED_WRONG_VALUE_FOR_FIELD', 1366, '22007', "Incorrect decimal value: '4321.5' for column 'costo' at row 1",
          "Incorrect decimal value: [oculto] for column 'costo' at row 1"],
        ['ER_TRUNCATED_WRONG_VALUE_FOR_FIELD', 1366, '22007', `Incorrect string value: '${PRODUCTO.descripcion}' for column \`minimarket\`.\`productos\`.\`descripcion\` at row 1`,
          'Incorrect string value: [oculto] for column `minimarket`.`productos`.`descripcion` at row 1'],
        ['ER_DATA_TOO_LONG', 1406, '22001', "Data too long for column 'descripcion' at row 1", "Data too long for column 'descripcion' at row 1"],
        ['ER_BAD_FIELD_ERROR', 1054, '42S22', "Unknown column 'exento_iva' in 'field list'", "Unknown column 'exento_iva' in 'field list'"],
        ['ER_NO_SUCH_TABLE', 1146, '42S02', "Table 'minimarket.productos' doesn't exist", "Table 'minimarket.productos' doesn't exist"],
        ['ER_NO_DEFAULT_FOR_FIELD', 1364, 'HY000', "Field 'id_marca' doesn't have a default value", "Field 'id_marca' doesn't have a default value"],
        ['ER_PARSE_ERROR', 1064, '42000', `You have an error in your SQL syntax near '${PRODUCTO.descripcion}',\n'${PRODUCTO.codigo_barras}' at line 1`,
          'You have an error in your SQL syntax near [oculto] at line 1'],
      ];
      for (const [code, errno, sqlState, message, esperado] of casos) {
        const res = await crear({ fallas: { 'INSERT INTO productos': errorMysql(code, errno, sqlState, message) } });
        assert.deepEqual([res.status, res.body], [500, ERROR_500]);
        const linea = registro();
        assert.ok(linea.includes(`code=${code} errno=${errno} sqlState=${sqlState} `), linea);
        assert.ok(linea.includes(`mensaje=${esperado} stack=at `), linea);
        assert.match(linea, /producto-nuevo-backend\.test\.js:\d+:\d+/);
        sinDatos(linea, res.token);
      }
    });

    await t.test('500 de conexion: sin usuario ni host', async () => {
      const casos = [
        ['ER_ACCESS_DENIED_ERROR', "Access denied for user 'dueno'@'caja-host' (using password: YES)", 'Access denied for user [oculto] (using password: YES)'],
        ['ER_DBACCESS_DENIED_ERROR', "Access denied for user 'dueno'@'10.9.8.7' to database 'minimarket'", 'Access denied for user [oculto]'],
        ['ECONNREFUSED', 'connect ECONNREFUSED 10.9.8.7:3306', 'connect ECONNREFUSED [oculto]'],
        ['ECONNREFUSED', 'connect ECONNREFUSED fe80::9:3306', 'connect ECONNREFUSED [oculto]'],
        ['ENOTFOUND', 'getaddrinfo ENOTFOUND caja-host', 'getaddrinfo ENOTFOUND [oculto]'],
        ['ER_HOST_IS_BLOCKED', "Host '10.9.8.7' is blocked because of many connection errors", 'Host [oculto] is blocked because of many connection errors'],
      ];
      for (const [code, message, esperado] of casos) {
        const res = await crear({ fallas: { 'SELECT id_producto FROM productos': errorMysql(code, 1045, '28000', message) } });
        assert.deepEqual([res.status, res.body], [500, ERROR_500]);
        const linea = registro();
        assert.ok(linea.includes(`code=${code} `) && linea.includes(`mensaje=${esperado} stack=`), linea);
        sinDatos(linea, res.token, ['dueno', 'caja-host', '10.9.8.7', 'fe80']);
      }
    });

    await t.test('un mensaje de varias lineas no se cuela por el stack', async () => {
      const error = new Error(`fallo '${PRODUCTO.codigo_barras}\n    at Galleta (secreta.js:1:1)'`);
      const res = await crear({ fallas: { 'INSERT INTO productos': error } });
      assert.equal(res.status, 500);
      const linea = registro();
      assert.ok(linea.includes('code=N/D errno=N/D sqlState=N/D mensaje=fallo [oculto] stack=at '), linea);
      sinDatos(linea, res.token);
    });

    await t.test('un valor lanzado que no es Error responde 500 y queda registrado', async () => {
      const valores = [null, undefined, PRODUCTO.descripcion, 5931, Symbol('Galleta'), Object.create(null),
        { code: { a: 1 }, message: { b: 'secreta' }, stack: 7, sql: PRODUCTO.codigo_barras }];
      for (const valor of valores) {
        const res = await crear({ fallas: { 'INSERT INTO productos': valor } });
        assert.deepEqual([res.status, res.body], [500, ERROR_500]);
        sinDatos(registro(), res.token);
      }
    });

    await t.test('201, 400 y 409 responden igual y no registran', async () => {
      const ok = await crear();
      assert.deepEqual([ok.status, ok.body], [201, { message: 'Producto anadido exitosamente' }]);
      assert.equal(registros.length, 0);
      const malo = await crear({ body: { ...PRODUCTO, costo: -1 } });
      assert.deepEqual([malo.status, malo.body], [400, { message: 'No se permiten valores negativos' }]);
      assert.equal(registros.length, 0);
      const existe = await crear({ existe: true });
      assert.deepEqual([existe.status, existe.body], [409, ERROR_409]);
      assert.equal(registros.length, 0);
      const duplicado = errorMysql('ER_DUP_ENTRY', 1062, '23000', `Duplicate entry '${PRODUCTO.codigo_barras}' for key 'codigo_barras'`);
      const carrera = await crear({ fallas: { 'INSERT INTO productos': duplicado } });
      assert.deepEqual([carrera.status, carrera.body], [409, ERROR_409]);
      assert.equal(registros.length, 0);
    });

    // El paquete no tiene el acceso sin caja (M-058).
    await t.test('sin caja: el error dentro de la transaccion tambien se registra', { skip: nombre === 'paquete' }, async () => {
      const claims = { scope: 'sin_caja' };
      const ok = await crear({ claims });
      assert.equal(ok.status, 201);
      assert.deepEqual(db.state.transaccion, ['begin', 'commit']);
      const falla = errorMysql('ER_NO_SUCH_TABLE', 1146, '42S02', "Table 'minimarket.product_change_log' doesn't exist");
      const res = await crear({ claims, fallas: { 'INSERT INTO product_change_log': falla } });
      assert.deepEqual([res.status, res.body], [500, ERROR_500]);
      assert.deepEqual(db.state.transaccion, ['begin', 'rollback']);
      const linea = registro();
      assert.ok(linea.includes("code=ER_NO_SUCH_TABLE errno=1146 sqlState=42S02 mensaje=Table 'minimarket.product_change_log' doesn't exist"), linea);
      sinDatos(linea, res.token);
    });
  });
}
