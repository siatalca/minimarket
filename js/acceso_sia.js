// Ingreso sin caja ni turno, desde cualquier equipo: admin_sia con su Acceso SIA amplio (M-052) y, desde M-058,
// cajeros y administradores activos solo para productos e inventario según sus permisos.
// Lógica pura (sin DOM) más dos ayudas pequeñas de pantalla; se carga en index.php y en home.php.
(function registerAccesoSia(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MinimarketAccesoSia = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function createAccesoSiaApi() {
  const FLAG_KEY = 'acceso_sia';
  // Si el equipo ya era una caja, su número se guarda aparte mientras dura el Acceso SIA
  // y se devuelve al salir, para que el equipo no pierda su caja.
  const PREVIOUS_CAJA_KEY = 'acceso_sia_n_caja_previa';
  const SIN_CAJA_CODE = 'ACCESO_SIA_SIN_CAJA';
  const NO_AUTORIZADO_CODE = 'ACCESO_SIA_NO_AUTORIZADO';
  const SIN_CAJA_MESSAGE = 'Esta acción requiere una caja.';
  const BADGE_TEXT = 'Acceso SIA · sin caja';
  const EXPIRED_MESSAGE = 'Tu Acceso SIA terminó (dura como máximo 8 horas). Vuelve a iniciar sesión.';
  // M-058: el mismo ingreso sin caja sirve a cajeros y administradores, pero solo para productos e inventario.
  // 'sia' = admin_sia con su acceso amplio (M-052); 'sin_caja' = acceso restringido.
  const MODE_KEY = 'acceso_sia_modo';
  const MODO_SIA = 'sia';
  const MODO_SIN_CAJA = 'sin_caja';
  const SIN_CAJA_BADGE_TEXT = 'Sin caja · productos e inventario';
  const SIN_CAJA_EXPIRED_MESSAGE = 'Tu acceso sin caja terminó (dura como máximo 8 horas). Vuelve a iniciar sesión.';
  const USER_DISABLED_MESSAGE = 'Tu usuario está desactivado. La sesión se cerró; habla con un administrador.';
  const PRODUCT_PERMISSION_KEYS = [
    'productos_crear', 'productos_modificar', 'productos_eliminar', 'productos_reporte_ventas',
    'productos_crear_promociones', 'productos_modificar_varios',
  ];
  const INVENTORY_PERMISSION_KEYS = [
    'inventario_agregar_mercancia', 'inventario_reportes_existencia', 'inventario_movimientos', 'inventario_ajustar',
  ];

  function isAccesoSiaSession(local) {
    return String(local?.getItem(FLAG_KEY) || '') === '1';
  }

  // Modo de la sesión sin caja. Una sesión SIA anterior a M-058 no guardó el modo: se respeta solo para
  // admin_sia; cualquier otro usuario queda en el modo restringido.
  function getSessionMode(local) {
    if (!isAccesoSiaSession(local)) return null;
    const stored = String(local.getItem(MODE_KEY) || '').trim();
    if (stored === MODO_SIA || stored === MODO_SIN_CAJA) return stored;
    const login = String(local.getItem('user') || '').trim().toLowerCase();
    return login === 'admin_sia' ? MODO_SIA : MODO_SIN_CAJA;
  }

  function isSinCajaRestricted(local) {
    return getSessionMode(local) === MODO_SIN_CAJA;
  }

  function hasPermission(permisos, key) {
    return Number(permisos?.[key] || 0) === 1;
  }

  // Qué ve una sesión sin caja según los permisos del usuario (mismas reglas que el servidor:
  // administrador = todo lo listado; cajero = permiso exacto; lectura = cualquier permiso de productos o inventario).
  function buildSinCajaView(permisos, esAdministrador) {
    const admin = Number(esAdministrador || 0) === 1;
    const can = (key) => admin || hasPermission(permisos, key);
    const read = admin || [...PRODUCT_PERMISSION_KEYS, ...INVENTORY_PERMISSION_KEYS].some((key) => hasPermission(permisos, key));
    const product = {
      add: can('productos_crear'),
      modify: can('productos_modificar'),
      dep: can('productos_crear'),
      catalog: read,
    };
    const inventory = {
      add: can('inventario_agregar_mercancia'),
      adjust: can('inventario_ajustar'),
      movements: can('inventario_movimientos'),
    };
    return {
      product,
      inventory,
      sections: {
        product: Object.values(product).some(Boolean),
        inventory: Object.values(inventory).some(Boolean),
      },
    };
  }

  function readSinCajaView(local) {
    let permisos = {};
    try {
      const parsed = JSON.parse(local?.getItem('user_permissions') || '{}');
      if (parsed && typeof parsed === 'object') permisos = parsed;
    } catch (_) {
      permisos = {};
    }
    return buildSinCajaView(permisos, local?.getItem('user_is_admin'));
  }

  // area: 'section' | 'product' | 'inventory'. En sesiones normales o de admin_sia todo sigue igual (true).
  function isAllowedInSession(local, area, key) {
    if (!isSinCajaRestricted(local)) return true;
    const view = readSinCajaView(local);
    const group = area === 'section' ? view.sections : view[area];
    return Boolean(group && group[key]);
  }

  function buildLoginBody(username, password) {
    return {
      username: String(username || '').trim(),
      password: String(password || ''),
      acceso_sia: true,
    };
  }

  // La respuesta 200 debe tener la forma del contrato; si no, se trata como error y no se guarda nada.
  function isValidLoginResponse(data) {
    if (!data || typeof data !== 'object') return false;
    if (data.acceso_sia !== true) return false;
    if (data.numero_caja !== null) return false;
    if (typeof data.token !== 'string' || !data.token.trim()) return false;
    if (typeof data.refresh_token !== 'string' || !data.refresh_token.trim()) return false;
    if (data.modo_acceso !== MODO_SIA && data.modo_acceso !== MODO_SIN_CAJA) return false;
    const id = Number(data.id);
    return Number.isInteger(id) && id > 0;
  }

  function describeLoginError(status, data) {
    const serverMessage = String(data?.message || data?.error || '').trim();
    if (status === 401) return 'Usuario o contraseña incorrecta.';
    if (status === 403 && data?.code === 'SIN_CAJA_SIN_PERMISOS') {
      return 'Tu usuario no tiene permisos de productos ni de inventario. Pide a un administrador que te los asigne.';
    }
    if (status === 403 && data?.code === 'USER_DISABLED') {
      return 'Tu usuario está desactivado. Habla con un administrador.';
    }
    if (status === 403 && data?.code === NO_AUTORIZADO_CODE) {
      return 'Acceso no autorizado. Este usuario no puede entrar sin caja.';
    }
    if (status === 403) return serverMessage || 'Acceso no autorizado.';
    if (status === 429) return serverMessage || 'Demasiados intentos. Espera un momento e intenta de nuevo.';
    if (status >= 500) return 'El servidor no pudo procesar el ingreso. Intenta de nuevo en un momento.';
    return serverMessage || `No se pudo entrar sin caja (error ${status}).`;
  }

  // Errores del servidor durante una sesión sin caja. Devuelve el texto a mostrar o null si no es de este acceso.
  function describeSessionError(status, data) {
    const code = String(data?.code || '');
    const st = Number(status);
    if (st === 403 && code === SIN_CAJA_CODE) return `${SIN_CAJA_MESSAGE} El Acceso SIA no tiene caja.`;
    if (st === 403 && code === 'ACCESO_SIN_CAJA_RESTRINGIDO') {
      return 'Esta acción no está disponible al entrar sin caja. Solo se permiten productos e inventario.';
    }
    if (st === 403 && code === 'SIN_CAJA_SIN_PERMISO') {
      return 'No tienes permiso para esta acción. Pide a un administrador que te lo asigne.';
    }
    if (st === 400 && code === 'MOTIVO_REQUERIDO') {
      return 'Escribe el motivo del ajuste: es obligatorio al entrar sin caja.';
    }
    if ((st === 401 || st === 403) && code === 'USER_DISABLED') return USER_DISABLED_MESSAGE;
    return null;
  }

  async function requestLogin({ fetchImpl, apiUrl, username, password }) {
    const body = buildLoginBody(username, password);
    if (!body.username || !body.password) {
      return { ok: false, message: 'Debes ingresar usuario y contraseña.' };
    }
    let response;
    try {
      response = await fetchImpl(`${apiUrl}api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (_) {
      return { ok: false, message: 'No se pudo conectar con el servidor de login.' };
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, message: describeLoginError(response.status, data) };
    }
    if (!isValidLoginResponse(data)) {
      return { ok: false, message: 'Respuesta inesperada del servidor. No se inició la sesión sin caja.' };
    }
    return { ok: true, data };
  }

  function markSession(local, modo) {
    const caja = String(local.getItem('n_caja') || '').trim();
    if (/^\d+$/.test(caja) && !local.getItem(PREVIOUS_CAJA_KEY)) {
      local.setItem(PREVIOUS_CAJA_KEY, caja);
    }
    local.removeItem('n_caja');
    local.setItem(FLAG_KEY, '1');
    // Sin modo válido se asume el restringido (nunca el amplio).
    local.setItem(MODE_KEY, modo === MODO_SIA ? MODO_SIA : MODO_SIN_CAJA);
  }

  function restorePreviousCaja(local) {
    const previous = String(local?.getItem(PREVIOUS_CAJA_KEY) || '').trim();
    if (!previous) return;
    if (/^\d+$/.test(previous) && !String(local.getItem('n_caja') || '').trim()) {
      local.setItem('n_caja', previous);
    }
    local.removeItem(PREVIOUS_CAJA_KEY);
  }

  function clearSession(local) {
    if (!local) return;
    local.removeItem(FLAG_KEY);
    local.removeItem(MODE_KEY);
    restorePreviousCaja(local);
  }

  function isSinCajaError(status, data) {
    return Number(status) === 403 && data?.code === SIN_CAJA_CODE;
  }

  // --- Pantalla (home) ---
  // restricted: sesión 'sin_caja' (cajeros y administradores); sin él, el Acceso SIA amplio de siempre.
  function applyHomeMode(doc, restricted = false) {
    if (!doc?.body) return;
    doc.body.classList.add('acceso-sia-mode');
    if (restricted) doc.body.classList.add('sin-caja-restringido');
    if (doc.getElementById('acceso-sia-badge')) return;
    const host = doc.querySelector('.header-brand') || doc.querySelector('.header');
    if (!host) return;
    const badge = doc.createElement('span');
    badge.id = 'acceso-sia-badge';
    badge.className = 'acceso-sia-badge';
    badge.title = restricted
      ? 'Sesión sin caja ni turno: solo productos e inventario, según tus permisos.'
      : 'Sesión de soporte SIA: sin caja ni turno. Ventas y movimientos de caja no están disponibles.';
    badge.textContent = restricted ? SIN_CAJA_BADGE_TEXT : BADGE_TEXT;
    host.appendChild(badge);
  }

  // Oculta (atributo data-sin-caja-oculto, ver styleshome.css) los botones que la sesión sin caja no permite.
  // Cada botón declara data-sin-caja-area y data-sin-caja-key; lo que no figura en la vista queda oculto.
  function applySinCajaView(doc, view) {
    if (!doc?.querySelectorAll || !view) return;
    doc.querySelectorAll('[data-sin-caja-area]').forEach((element) => {
      const area = element.getAttribute('data-sin-caja-area');
      const key = element.getAttribute('data-sin-caja-key');
      const group = area === 'section' ? view.sections : view[area];
      const allowed = Boolean(group && Object.prototype.hasOwnProperty.call(group, key) && group[key]);
      if (allowed) element.removeAttribute('data-sin-caja-oculto');
      else element.setAttribute('data-sin-caja-oculto', '1');
    });
  }

  let noticeTimer = null;
  function showNotice(doc, message) {
    if (!doc?.body) return;
    let notice = doc.getElementById('acceso-sia-notice');
    if (!notice) {
      notice = doc.createElement('p');
      notice.id = 'acceso-sia-notice';
      notice.className = 'acceso-sia-notice';
      notice.setAttribute('role', 'status');
      doc.body.appendChild(notice);
    }
    notice.textContent = String(message || '').trim();
    notice.classList.remove('hidden');
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => notice.classList.add('hidden'), 6000);
  }

  function showSinCajaNotice(doc, message) {
    showNotice(doc, `${String(message || '').trim() || SIN_CAJA_MESSAGE} El Acceso SIA no tiene caja.`);
  }

  return {
    FLAG_KEY,
    PREVIOUS_CAJA_KEY,
    SIN_CAJA_CODE,
    NO_AUTORIZADO_CODE,
    SIN_CAJA_MESSAGE,
    BADGE_TEXT,
    EXPIRED_MESSAGE,
    MODE_KEY,
    MODO_SIA,
    MODO_SIN_CAJA,
    SIN_CAJA_BADGE_TEXT,
    SIN_CAJA_EXPIRED_MESSAGE,
    USER_DISABLED_MESSAGE,
    isAccesoSiaSession,
    getSessionMode,
    isSinCajaRestricted,
    buildSinCajaView,
    readSinCajaView,
    isAllowedInSession,
    buildLoginBody,
    isValidLoginResponse,
    describeLoginError,
    describeSessionError,
    requestLogin,
    markSession,
    restorePreviousCaja,
    clearSession,
    isSinCajaError,
    applyHomeMode,
    applySinCajaView,
    showNotice,
    showSinCajaNotice,
  };
});
