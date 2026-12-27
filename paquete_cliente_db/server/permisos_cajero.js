// Permisos de cajero en el servidor (M-066): cada accion que escribe pide el permiso que ya
// mostraba la pantalla. Reglas puras; server.js las usa en el control de token.
// - Deny by default: una ruta que escribe y no esta en RUTAS_ESCRITURA responde 403.
//   tests/permisos-cajero.test.js exige que toda ruta de escritura registrada este en la lista.
// - Usuario y permisos se leen de la base en cada pedido; administradores y admin_sia pasan.
// - Autorizacion temporal: verify-admin entrega un pase corto que suma, solo para ese cajero y
//   esa seccion, los permisos que tiene quien autorizo. No sirve como token de acceso ni abre las
//   rutas de administrador (usuarios, cajas, base de datos).
// Este archivo es identico en server/ y en paquete_cliente_db/server/.

const { isUserActive } = require('./user_status');

const CABECERA_AUTORIZACION = 'X-Autorizacion-Seccion';
const PASE_DURACION_SEGUNDOS = 60 * 60;
const PASE_TIPO = 'autorizacion_seccion';

const SIN_PERMISO = Object.freeze({
  code: 'SIN_PERMISO',
  message: 'No tienes permiso para esta acción.',
  error: 'No tienes permiso para esta acción.',
});
const AUTORIZACION_VENCIDA = Object.freeze({
  code: 'AUTORIZACION_VENCIDA',
  message: 'La autorización de administrador venció. Vuelve a entrar a la sección para pedirla de nuevo.',
  error: 'La autorización de administrador venció. Vuelve a entrar a la sección para pedirla de nuevo.',
});
const USUARIO_DESACTIVADO = Object.freeze({
  code: 'USER_DISABLED',
  message: 'Usuario desactivado. Contacta al administrador.',
  error: 'Usuario desactivado. Contacta al administrador.',
});

// Permisos que abre cada seccion con la autorizacion de otro usuario (igual que js/functions.js).
const PERMISOS_POR_SECCION = Object.freeze({
  configuration: ['configuracion_acceso'],
  reports: ['reportes_ver'],
  cut: ['corte_turno', 'corte_dia', 'corte_todos_turnos'],
  product: ['productos_crear', 'productos_modificar', 'productos_eliminar', 'productos_reporte_ventas', 'productos_crear_promociones', 'productos_modificar_varios'],
  inventory: ['inventario_agregar_mercancia', 'inventario_reportes_existencia', 'inventario_movimientos', 'inventario_ajustar'],
  shopping: ['compras_crear_orden', 'compras_recibir_orden'],
});

function permisosDeSeccion(sectionId) {
  const key = String(sectionId || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(PERMISOS_POR_SECCION, key) ? PERMISOS_POR_SECCION[key] : [];
}

// Misma regla que inventoryPermissionFor (acceso_sin_caja.js): lo que resta stock o viene como
// 'ajuste' pide ajustar; el resto, agregar mercaderia.
function permisoInventario(body) {
  const raw = body?.cantidad_delta;
  const delta = Number(typeof raw === 'string' ? raw.trim().replace(',', '.') : raw);
  const type = String(body?.movement_type || '').trim().toLowerCase();
  return type === 'ajuste' || (Number.isFinite(delta) && delta < 0)
    ? ['inventario_ajustar']
    : ['inventario_agregar_mercancia'];
}

function permisoMovimientoCaja(body) {
  const type = typeof body?.tipo === 'string' ? body.tipo.trim().toLowerCase() : '';
  return type === 'salida' ? ['ventas_salida_efectivo'] : ['ventas_entrada_efectivo'];
}

// SESION: basta la sesion; la ruta solo toca lo propio o no cambia datos del negocio.
// EN_RUTA: la ruta valida administrador o admin_sia en su primera linea.
const SESION = 'sesion';
const EN_RUTA = 'en_ruta';
const CONFIG = ['configuracion_acceso'];

// [metodo, ruta, regla]. Regla: SESION, EN_RUTA, lista de permisos (basta uno) o funcion del cuerpo.
const RUTAS_ESCRITURA = Object.freeze([
  // Ventas. El producto comun se revisa ademas dentro de /api/sales (ventas_producto_comun).
  ['POST', '/api/sales', ['ventas_cobrar_ticket']],
  ['PUT', '/api/sales/:saleId/payment', ['ventas_historial']],
  ['POST', '/api/sales/:saleId/cancel', ['ventas_cancelar_ticket']],
  ['POST', '/api/cash-movements', permisoMovimientoCaja],
  ['POST', '/api/cash-exit-providers', ['ventas_salida_efectivo']],
  ['POST', '/api/ventas/carrito-cliente/cargar', SESION],
  ['PUT', '/api/ticket-counter', SESION],
  ['POST', '/api/print/sale-ticket', SESION],
  // Turno propio: "Cerrar turno y salir" esta disponible para todos; la ruta exige que sea el suyo.
  ['POST', '/api/turno/iniciar', SESION],
  ['POST', '/api/corte/cerrar', SESION],
  ['POST', '/api/print/cut-session-ticket', SESION],
  ['POST', '/api/print/cut-rebuilt-ticket', SESION],
  ['POST', '/api/corte/merge', EN_RUTA],
  ['POST', '/api/connect', SESION],
  ['POST', '/api/disconnect', SESION],
  ['POST', '/api/getconnect', EN_RUTA],
  ['PUT', '/api/updateUser', SESION],
  // Productos
  ['POST', '/api/productos', ['productos_crear']],
  ['PUT', '/api/productos/:code', ['productos_modificar']],
  ['DELETE', '/api/productos/:code', ['productos_eliminar']],
  ['POST', '/api/productos/catalog/deletion-notification', ['productos_eliminar']],
  ['POST', '/api/productos/import', ['productos_modificar_varios']],
  ['POST', '/api/departamentos', ['productos_crear', 'productos_modificar']],
  ['POST', '/api/promociones', ['productos_crear_promociones']],
  ['PUT', '/api/promociones/:id', ['productos_crear_promociones']],
  ['DELETE', '/api/promociones/:id', ['productos_crear_promociones']],
  // Inventario y compras
  ['PUT', '/api/productos/:code/inventory', permisoInventario],
  ['POST', '/api/purchase-order/create', ['compras_crear_orden']],
  ['POST', '/api/purchase-order/items', ['compras_crear_orden']],
  ['DELETE', '/api/purchase-order/items/:itemId', ['compras_crear_orden']],
  ['POST', '/api/purchase-order/assign-email', ['compras_crear_orden']],
  ['POST', '/api/purchase-list/email-preview', ['compras_crear_orden']],
  ['POST', '/api/purchase-order/receive', ['compras_recibir_orden']],
  ['POST', '/api/purchase-order/close', ['compras_crear_orden', 'compras_recibir_orden']],
  // Configuracion
  ['POST', '/api/sucursales', CONFIG],
  ['PUT', '/api/sucursales/:id', CONFIG],
  ['DELETE', '/api/sucursales/:id', CONFIG],
  ['PUT', '/api/ticket-settings', CONFIG],
  ['PUT', '/api/folio-settings', CONFIG],
  ['PUT', '/api/payment-settings', CONFIG],
  ['PUT', '/api/currency-settings', CONFIG],
  ['PUT', '/api/unit-settings', CONFIG],
  ['PUT', '/api/tax-settings', CONFIG],
  ['PUT', '/api/logo-settings', CONFIG],
  ['PUT', '/api/scanner-settings', CONFIG],
  ['PUT', '/api/cash-drawer-settings', CONFIG],
  ['POST', '/api/cash-drawer/open-test', CONFIG],
  ['PUT', '/api/cut-settings', CONFIG],
  ['PUT', '/api/purchase-settings', CONFIG],
  ['POST', '/api/service-suppliers', CONFIG],
  ['DELETE', '/api/service-suppliers', CONFIG],
  ['POST', '/api/service-buyers', CONFIG],
  ['DELETE', '/api/service-buyers', CONFIG],
  ['POST', '/api/service-product-links', CONFIG],
  ['DELETE', '/api/service-product-links', CONFIG],
  ['POST', '/api/print/cut-format-test', CONFIG],
  ['POST', '/api/print/sale-ticket-test', CONFIG],
  ['PUT', '/api/dte/config', CONFIG],
  ['POST', '/api/dte/drafts/from-sale', CONFIG],
  ['POST', '/api/dte/drafts/:id/prepare', CONFIG],
  ['POST', '/api/dte/drafts/:id/submit', CONFIG],
  ['POST', '/api/dte/drafts/:id/track', CONFIG],
  ['POST', '/api/dte/drafts/:id/retry', CONFIG],
  ['PUT', '/api/dte/certificate', CONFIG],
  ['DELETE', '/api/dte/certificate', CONFIG],
  ['POST', '/api/dte/certificate/verify-password', CONFIG],
  ['POST', '/api/dte/print-test-58mm', CONFIG],
  // Solo administrador o admin_sia
  ['POST', '/api/cajeros', EN_RUTA],
  ['PUT', '/api/cajeros/:id', EN_RUTA],
  ['DELETE', '/api/cajeros/:id', EN_RUTA],
  ['POST', '/api/cajas/upsert', EN_RUTA],
  ['DELETE', '/api/cajas/:numero', EN_RUTA],
  ['PUT', '/api/cajas-limit', EN_RUTA],
  ['PUT', '/api/sale-receipt-policy', EN_RUTA],
  ['PUT', '/api/business-owner-settings', EN_RUTA],
  ['PUT', '/api/service-email-settings', EN_RUTA],
  ['POST', '/api/service-email-settings/test', EN_RUTA],
  ['PUT', '/api/admin/automatic-backup-settings', EN_RUTA],
  ['POST', '/api/admin/automatic-backups/run', EN_RUTA],
  ['POST', '/api/database/send-diagnostics', EN_RUTA],
  ['POST', '/api/database/reset', EN_RUTA],
  ['POST', '/api/system/restart-backend', EN_RUTA],
].map(([method, path, rule]) => Object.freeze({ method, path, rule })));

const METODOS_LECTURA = new Set(['GET', 'HEAD', 'OPTIONS']);

// Comparacion exacta, con una sola '/' final permitida (como Express). Una ruta fija gana a una con ':param'.
function buscarRuta(method, rawPath) {
  let value = String(rawPath || '');
  if (value.length > 1 && value.endsWith('/')) value = value.slice(0, -1);
  const actual = value.split('/');
  const matches = RUTAS_ESCRITURA.filter((route) => {
    if (route.method !== method) return false;
    const expected = route.path.split('/');
    return expected.length === actual.length
      && expected.every((segment, i) => (segment.startsWith(':') ? actual[i] !== '' : segment === actual[i]));
  });
  return matches.find((route) => !route.path.includes(':')) || matches[0] || null;
}

function reglaPara(method, path, body) {
  if (METODOS_LECTURA.has(method)) return SESION;
  const route = buscarRuta(method, path);
  if (!route) return null;
  return typeof route.rule === 'function' ? route.rule(body || {}) : route.rule;
}

// loadUser(id): fila de usuarios + cajero_permisos (null si no existe). `defaults`: valor de un
// permiso sin fila en cajero_permisos, igual que en el login.
function createPermisosCajero({ jwt, secret, loadUser, isAdminSiaUsername, defaults }) {
  // Clave distinta a la del token de acceso: un pase nunca vale como sesion, ni al reves.
  const paseSecret = `${secret}:${PASE_TIPO}`;

  const esAdministrador = (user) => Number(user?.es_administrador || 0) === 1 || isAdminSiaUsername(user?.user);
  const tienePermiso = (user, field) => Number(user?.[field] ?? defaults[field] ?? 0) === 1;

  function emitirPase({ cajeroId, autorizadorId, sectionId }) {
    if (!cajeroId || !autorizadorId || !permisosDeSeccion(sectionId).length) return null;
    return jwt.sign(
      { typ: PASE_TIPO, por: Number(autorizadorId), seccion: String(sectionId).trim().toLowerCase() },
      paseSecret,
      { subject: String(cajeroId), expiresIn: PASE_DURACION_SEGUNDOS, algorithm: 'HS256' }
    );
  }

  // Permisos que suma el pase del pedido. Quien autorizo se vuelve a leer: si lo desactivan o pierde
  // el permiso, el pase deja de servir.
  async function permisosDelPase(req) {
    const raw = req.headers?.[CABECERA_AUTORIZACION.toLowerCase()];
    if (!raw) return { enviado: false, permisos: [] };
    let pase = null;
    try {
      pase = jwt.verify(String(raw), paseSecret, { algorithms: ['HS256'] });
    } catch (_) {
      return { enviado: true, vigente: false, permisos: [] };
    }
    if (pase.typ !== PASE_TIPO || String(pase.sub) !== String(req.user?.sub)) {
      return { enviado: true, vigente: false, permisos: [] };
    }
    const autorizador = await loadUser(pase.por);
    if (!isUserActive(autorizador)) return { enviado: true, vigente: false, permisos: [] };
    const fields = permisosDeSeccion(pase.seccion);
    return {
      enviado: true,
      vigente: true,
      permisos: esAdministrador(autorizador) ? [...fields] : fields.filter((field) => tienePermiso(autorizador, field)),
    };
  }

  // Control del middleware global: true si respondio. Deja req.tienePermiso(campo) para la ruta.
  async function rechazarSinPermiso(req, res) {
    const rule = reglaPara(req.method, req.path, req.body);
    if (rule === SESION || rule === EN_RUTA) return false;
    try {
      const user = await loadUser(req.user?.sub);
      if (!isUserActive(user)) {
        res.status(401).json({ ...USUARIO_DESACTIVADO });
        return true;
      }
      const admin = esAdministrador(user);
      if (rule === null) {
        // Ruta sin clasificar: ni siquiera un administrador; hay que agregarla a la lista.
        console.error(`Ruta de escritura sin permiso definido: ${req.method} ${req.path}`);
        res.status(403).json({ ...SIN_PERMISO });
        return true;
      }
      req.tienePermiso = (field) => admin || tienePermiso(user, field);
      if (rule.some((field) => req.tienePermiso(field))) return false;
      const pase = await permisosDelPase(req);
      if (rule.some((field) => pase.permisos.includes(field))) return false;
      res.status(403).json({ ...(pase.enviado && !pase.vigente ? AUTORIZACION_VENCIDA : SIN_PERMISO) });
      return true;
    } catch (error) {
      console.error('No se pudieron leer los permisos del usuario:', error);
      const failure = 'No se pudo validar el permiso';
      res.status(500).json({ message: failure, error: failure });
      return true;
    }
  }

  return { emitirPase, rechazarSinPermiso };
}

module.exports = {
  CABECERA_AUTORIZACION,
  PASE_DURACION_SEGUNDOS,
  PERMISOS_POR_SECCION,
  RUTAS_ESCRITURA,
  SESION,
  EN_RUTA,
  SIN_PERMISO,
  AUTORIZACION_VENCIDA,
  permisosDeSeccion,
  reglaPara,
  createPermisosCajero,
};
