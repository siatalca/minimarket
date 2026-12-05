// Acceso sin caja (M-058): cajeros y administradores activos entran sin caja, desde cualquier
// equipo, solo a productos e inventario y con sus propios permisos. admin_sia sigue con su
// Acceso SIA amplio (acceso_sia.js). Reglas puras (sin base de datos ni Express) que usan
// /api/login, /api/auth/refresh, el control de token de server.js y las rutas de productos:
// - El token lleva scope 'sin_caja' y la sesion de refresco queda con modo 'sin_caja'; duran
//   lo mismo que el Acceso SIA (8 h desde el login, token de 2 h como maximo).
// - Deny by default: con scope 'sin_caja' solo pasan las rutas de SIN_CAJA_ALLOWED_ROUTES; el
//   resto responde 403 ACCESO_SIN_CAJA_RESTRINGIDO. En las rutas de la lista se leen usuario y
//   permisos de la base en cada pedido.
// - Lo que se cambia sin caja queda marcado: inventory_movements.sin_caja = 1 (sin caja_id) y
//   una fila en product_change_log al crear o modificar un producto.

const { isUserActive } = require('./user_status');
const { ACCESO_SIA_SCOPE } = require('./acceso_sia');
const { normalizeInventoryMovementType, parseStrictQuantity, isInventoryAdjustment } = require('./inventory_core');

const SIN_CAJA_SCOPE = 'sin_caja';
const SIN_CAJA_SESSION_MODE = 'sin_caja';

const ACCESO_SIN_CAJA_RESTRINGIDO = Object.freeze({
  code: 'ACCESO_SIN_CAJA_RESTRINGIDO',
  message: 'Sin caja solo puedes usar Productos e Inventario.',
});
const SIN_CAJA_SIN_PERMISO = Object.freeze({
  code: 'SIN_CAJA_SIN_PERMISO',
  message: 'No tienes permiso para esta acción.',
});
const SIN_CAJA_SIN_PERMISOS = Object.freeze({
  code: 'SIN_CAJA_SIN_PERMISOS',
  message: 'Tu usuario no tiene permisos de productos ni de inventario para entrar sin caja.',
});
const USER_DISABLED = Object.freeze({
  code: 'USER_DISABLED',
  message: 'Usuario desactivado. Contacta al administrador.',
});
const MOTIVO_REQUERIDO = Object.freeze({
  code: 'MOTIVO_REQUERIDO',
  message: 'Indica el motivo del ajuste.',
});

// Permisos de cajero de las secciones Productos e Inventario. Tener uno basta para entrar sin
// caja y para las lecturas de la lista.
const SIN_CAJA_PERMISSION_FIELDS = Object.freeze([
  'productos_crear',
  'productos_modificar',
  'productos_eliminar',
  'productos_reporte_ventas',
  'productos_crear_promociones',
  'productos_modificar_varios',
  'inventario_agregar_mercancia',
  'inventario_reportes_existencia',
  'inventario_movimientos',
  'inventario_ajustar',
]);

// Tipos de permiso de la lista:
// - 'sesion': login, refresco, salida y datos publicos del local; no lee la base.
// - 'lectura': cualquiera de SIN_CAJA_PERMISSION_FIELDS.
// - 'inventario': inventario_ajustar si es ajuste (tipo 'ajuste' o cantidad que resta); si no,
//   inventario_agregar_mercancia.
// - otro texto: ese permiso exacto de cajero_permisos.
// tests/acceso-sin-caja-backend.test.js comprueba que cada ruta exista con ese metodo y ruta
// exactos y que toda otra ruta registrada responda 403 con scope 'sin_caja'.
const SIN_CAJA_ALLOWED_ROUTES = Object.freeze([
  { method: 'POST', path: '/api/login', permission: 'sesion' },
  { method: 'POST', path: '/api/auth/refresh', permission: 'sesion' },
  { method: 'POST', path: '/api/auth/logout', permission: 'sesion' },
  { method: 'GET', path: '/api/getInfo', permission: 'sesion' },
  { method: 'GET', path: '/api/getCajas', permission: 'sesion' },
  { method: 'POST', path: '/api/error-report', permission: 'sesion' },
  { method: 'GET', path: '/api/productos', permission: 'lectura' },
  { method: 'GET', path: '/api/productos/code/:code', permission: 'lectura' },
  { method: 'GET', path: '/api/productos/search', permission: 'lectura' },
  { method: 'GET', path: '/api/productos/name/:name', permission: 'lectura' },
  { method: 'GET', path: '/api/productos/catalog', permission: 'lectura' },
  { method: 'GET', path: '/api/departamentos', permission: 'lectura' },
  { method: 'GET', path: '/api/service-suppliers', permission: 'lectura' },
  { method: 'GET', path: '/api/scanner-settings', permission: 'lectura' },
  { method: 'POST', path: '/api/productos', permission: 'productos_crear' },
  { method: 'POST', path: '/api/departamentos', permission: 'productos_crear' },
  { method: 'PUT', path: '/api/productos/:code', permission: 'productos_modificar' },
  { method: 'PUT', path: '/api/productos/:code/inventory', permission: 'inventario' },
  { method: 'GET', path: '/api/inventory/movements', permission: 'inventario_movimientos' },
].map((route) => Object.freeze(route)));

function isSinCajaToken(payload) {
  return Boolean(payload) && payload.scope === SIN_CAJA_SCOPE;
}

// Comparacion exacta (con mayusculas); acepta una sola '/' final; ':param' no puede ir vacio.
function routeMatches(route, method, rawPath) {
  if (String(method || '') !== route.method) return false;
  let value = String(rawPath || '');
  if (value.length > 1 && value.endsWith('/')) value = value.slice(0, -1);
  const expected = route.path.split('/');
  const actual = value.split('/');
  if (expected.length !== actual.length) return false;
  return expected.every((segment, i) => (segment.startsWith(':') ? actual[i] !== '' : segment === actual[i]));
}

function findSinCajaRoute(method, rawPath) {
  return SIN_CAJA_ALLOWED_ROUTES.find((route) => routeMatches(route, method, rawPath)) || null;
}

function hasPermission(user, field) {
  return Number(user?.[field] || 0) === 1;
}

// Administrador activo o con al menos un permiso de productos o inventario.
function hasSinCajaAccess(user) {
  if (!isUserActive(user)) return false;
  if (Number(user.es_administrador || 0) === 1) return true;
  return SIN_CAJA_PERMISSION_FIELDS.some((field) => hasPermission(user, field));
}

// Permiso que pide PUT /api/productos/:code/inventory segun el cuerpo (misma regla que el ajuste).
function inventoryPermissionFor(body = {}) {
  const movementType = normalizeInventoryMovementType(body?.movement_type);
  const delta = parseStrictQuantity(body?.cantidad_delta);
  return isInventoryAdjustment(movementType, delta) ? 'inventario_ajustar' : 'inventario_agregar_mercancia';
}

// Decide un pedido con scope 'sin_caja'. `user` es la fila de usuarios + cajero_permisos leida
// en este pedido (null si no existe). Devuelve { allowed: true } o { status, body }.
function decideSinCajaAccess({ method, path, body, user }) {
  const route = findSinCajaRoute(method, path);
  if (!route) return { status: 403, body: { ...ACCESO_SIN_CAJA_RESTRINGIDO } };
  if (route.permission === 'sesion') return { allowed: true, route };
  if (!isUserActive(user)) return { status: 401, body: { ...USER_DISABLED } };
  if (Number(user.es_administrador || 0) === 1) return { allowed: true, route };
  let allowed;
  if (route.permission === 'lectura') {
    allowed = SIN_CAJA_PERMISSION_FIELDS.some((field) => hasPermission(user, field));
  } else if (route.permission === 'inventario') {
    allowed = hasPermission(user, inventoryPermissionFor(body));
  } else {
    allowed = hasPermission(user, route.permission);
  }
  return allowed ? { allowed: true, route } : { status: 403, body: { ...SIN_CAJA_SIN_PERMISO } };
}

// Control del middleware global: true si respondio (403/401/500). Solo actua con scope
// 'sin_caja'. `loadUser(userId)` lee usuarios + cajero_permisos y solo se llama si hace falta.
async function enforceSinCaja(req, res, { loadUser }) {
  if (!isSinCajaToken(req.user)) return false;
  const route = findSinCajaRoute(req.method, req.path);
  let user = null;
  if (route && route.permission !== 'sesion') {
    try {
      user = await loadUser(req.user.sub);
    } catch (err) {
      console.error('No se pudo validar el acceso sin caja:', err);
      res.status(500).json({ message: 'No se pudo validar el permiso' });
      return true;
    }
  }
  const decision = decideSinCajaAccess({ method: req.method, path: req.path, body: req.body, user });
  if (decision.allowed) return false;
  res.status(decision.status).json(decision.body);
  return true;
}

// Sesion sin caja para los registros: scope 'sin_caja' o 'sia' (Acceso SIA, tambien sin caja).
function isSessionWithoutCaja(payload) {
  return Boolean(payload) && (payload.scope === SIN_CAJA_SCOPE || payload.scope === ACCESO_SIA_SCOPE);
}

// Motivo obligatorio en un ajuste hecho sin caja (Inventario > Ajustar). true si falta.
function isMissingAdjustmentReason({ sinCaja, movementType, delta, note }) {
  if (!sinCaja) return false;
  if (!isInventoryAdjustment(movementType, delta)) return false;
  return !String(note || '').trim();
}

// Campos de producto que se guardan en el historial de cambios.
const PRODUCT_LOG_FIELDS = Object.freeze([
  'codigo_barras', 'descripcion', 'id_formato', 'costo', 'ganancia', 'precio_venta', 'utiliza_inventario',
  'cantidad_actual', 'cantidad_minima', 'cantidad_maxima', 'id_departamento', 'supplier_id', 'exento_iva',
]);

function pickProductFields(row) {
  if (!row) return null;
  const picked = {};
  for (const field of PRODUCT_LOG_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(row, field)) {
      const value = row[field];
      picked[field] = value === undefined ? null : value;
    }
  }
  return picked;
}

// Detalle JSON del cambio: { antes, despues } con los campos de producto (antes = null al crear).
function buildProductChangeDetail(before, after) {
  return JSON.stringify({ antes: pickProductFields(before), despues: pickProductFields(after) });
}

function sameValue(a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  const na = Number(a);
  const nb = Number(b);
  if (String(a).trim() !== '' && String(b).trim() !== '' && Number.isFinite(na) && Number.isFinite(nb)) return na === nb;
  return String(a) === String(b);
}

// Campos que un ajuste de inventario cambia de verdad: { antes, despues } solo con esos campos,
// o null si no cambia ninguno (DECIMAL llega como texto: '1000.00' y 1000 son iguales).
function productFieldChanges(before, applied = {}) {
  const antes = {};
  const despues = {};
  for (const [field, value] of Object.entries(applied || {})) {
    if (!PRODUCT_LOG_FIELDS.includes(field)) continue;
    const previous = before ? before[field] : undefined;
    if (sameValue(previous, value)) continue;
    antes[field] = previous === undefined ? null : previous;
    despues[field] = value;
  }
  return Object.keys(despues).length ? { antes, despues } : null;
}

const PRODUCT_LOG_ACTIONS = Object.freeze(['crear', 'modificar', 'crear_departamento']);

// Una fila de product_change_log, en la misma conexion/transaccion que el cambio del producto.
// `detail` (opcional) reemplaza el detalle { antes, despues } de producto (p. ej. un departamento).
async function recordProductChange(executor, {
  action, productId = null, code, description, before = null, after, userId = null, sinCaja = true, detail = null,
}) {
  if (!PRODUCT_LOG_ACTIONS.includes(action)) throw new Error('Accion de producto invalida');
  await executor.query(
    `INSERT INTO product_change_log (
      fecha, accion, producto_id, codigo_barras, descripcion, detalle, usuario_id, sin_caja
    ) VALUES (NOW(), ?, ?, ?, ?, ?, ?, ?)`,
    [
      action, productId || null, String(code || '').slice(0, 80), String(description || '').slice(0, 255),
      detail ? JSON.stringify(detail) : buildProductChangeDetail(before, after), userId || null, sinCaja ? 1 : 0,
    ]
  );
}

module.exports = {
  SIN_CAJA_SCOPE,
  SIN_CAJA_SESSION_MODE,
  ACCESO_SIN_CAJA_RESTRINGIDO,
  SIN_CAJA_SIN_PERMISO,
  SIN_CAJA_SIN_PERMISOS,
  USER_DISABLED,
  MOTIVO_REQUERIDO,
  SIN_CAJA_PERMISSION_FIELDS,
  SIN_CAJA_ALLOWED_ROUTES,
  isSinCajaToken,
  findSinCajaRoute,
  hasSinCajaAccess,
  inventoryPermissionFor,
  decideSinCajaAccess,
  enforceSinCaja,
  isSessionWithoutCaja,
  isMissingAdjustmentReason,
  buildProductChangeDetail,
  productFieldChanges,
  recordProductChange,
};
