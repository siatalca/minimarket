// -------------configuraciones que se cargar al momento de cargar 
// -------------los elementos de la vista
function hasLocalBusinessInfo() {
  const requiredKeys = ['nombre_local', 'telefono_local', 'mail_local', 'tipo_local'];
  return requiredKeys.every((key) => String(localStorage.getItem(key) || '').trim() !== '');
}

function hasLocalCajaAssigned() {
  return /^\d+$/.test(String(localStorage.getItem('n_caja') || '').trim());
}

function normalizeServerBoxesList(cajas) {
  if (Array.isArray(cajas)) return cajas;
  return [];
}

let inactiveAssignedCaja = null;

function getInactiveCajaMessage(caja) {
  return `La caja numero Nro ${caja} ha sido desactivada, contactar al administrador para dar de alta la caja.`;
}

function setLoginFormEnabled(enabled) {
  const usernameInput = document.getElementById('username');
  const passwordInput = document.getElementById('password');
  const submitButton = document.querySelector('#login-form button[type="submit"]');
  if (usernameInput) usernameInput.disabled = !enabled;
  if (passwordInput) passwordInput.disabled = !enabled;
  if (submitButton) submitButton.disabled = !enabled;
}

async function validateAssignedCajaIsActive() {
  const numeroCaja = String(localStorage.getItem('n_caja') || '').trim();
  inactiveAssignedCaja = null;
  if (!/^\d+$/.test(numeroCaja)) {
    setLoginFormEnabled(true);
    return true;
  }

  try {
    const cajas = normalizeServerBoxesList(await getCajas());
    const box = cajas.find((item) => String(item?.n_caja || '').trim() === numeroCaja);
    if (!box) {
      setLoginFormEnabled(true);
      return true;
    }

    const isActive = Number(box?.estado || 0) === 1;
    if (isActive) {
      setLoginFormEnabled(true);
      return true;
    }

    inactiveAssignedCaja = numeroCaja;
    setLoginFormEnabled(false);
    return false;
  } catch (_) {
    setLoginFormEnabled(true);
    return true;
  }
}

function buildRawDeviceFingerprint() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  const nav = window.navigator || {};
  const scr = window.screen || {};
  const parts = [
    'minimarket-device-v1',
    nav.userAgent || '',
    nav.platform || '',
    nav.vendor || '',
    nav.language || '',
    Array.isArray(nav.languages) ? nav.languages.join(',') : '',
    String(nav.hardwareConcurrency || ''),
    String(nav.deviceMemory || ''),
    String(nav.maxTouchPoints || ''),
    `${scr.width || ''}x${scr.height || ''}`,
    String(scr.colorDepth || ''),
    String(window.devicePixelRatio || ''),
    tz,
  ];
  return parts.join('|');
}

function fallbackHash(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

async function sha256Hex(text) {
  if (window.crypto?.subtle && typeof TextEncoder !== 'undefined') {
    const data = new TextEncoder().encode(text);
    const digest = await window.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return fallbackHash(text);
}

async function getDeviceFingerprint() {
  const raw = buildRawDeviceFingerprint();
  const hash = await sha256Hex(raw);
  if (hash) {
    localStorage.setItem('device_fp', hash);
  }
  return hash;
}

async function resolveCajaFromDeviceBinding(fingerprint) {
  if (!fingerprint) return false;
  try {
    const response = await fetch(API_URL + `api/device-caja/resolve?fingerprint=${encodeURIComponent(fingerprint)}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.found || !/^\d+$/.test(String(data.numero_caja || ''))) {
      return false;
    }
    localStorage.setItem('n_caja', String(data.numero_caja));
    if (String(data.nombre_caja || '').trim()) {
      localStorage.setItem('nombre_caja', String(data.nombre_caja).trim());
    } else if (!String(localStorage.getItem('nombre_caja') || '').trim()) {
      localStorage.setItem('nombre_caja', `Caja ${data.numero_caja}`);
    }
    return true;
  } catch (_) {
    return false;
  }
}

// Aviso no bloqueante en la pantalla de login cuando falla el registro del equipo o de la caja.
function showDeviceSyncWarning(message) {
  const error = document.getElementById('login-error');
  if (!error) return;
  error.textContent = `${message}. Avisa al administrador.`;
  error.classList.remove('hidden');
}

async function bindCajaToDeviceFingerprint(fingerprint, numeroCaja, nombreCaja) {
  if (!fingerprint || !/^\d+$/.test(String(numeroCaja || ''))) return;
  // Con sesion iniciada se envia el token (la caja reservada de admin_sia lo exige).
  const token = String(sessionStorage.getItem('token') || localStorage.getItem('token') || '').trim();
  try {
    const response = await fetch(API_URL + 'api/device-caja/bind', {
      method: 'POST',
      headers: token ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } : { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fingerprint,
        numero_caja: Number(numeroCaja),
        nombre_caja: String(nombreCaja || `Caja ${numeroCaja}`),
      }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      showDeviceSyncWarning(`No se pudo asociar este equipo a la caja ${numeroCaja}: ${data.message || data.error || `error ${response.status}`}`);
    }
  } catch (_) {}
}

async function syncLocalBootstrapToServer() {
  const syncStatus = {
    infoReachable: false,
    cajasReachable: false,
  };
  const authHeaders = typeof withAuthHeaders === 'function' ? withAuthHeaders() : {};
  const fingerprint = await getDeviceFingerprint();
  const hadLocalCaja = /^\d+$/.test(String(localStorage.getItem('n_caja') || '').trim());
  if (!hadLocalCaja) {
    await resolveCajaFromDeviceBinding(fingerprint);
  }

  const numeroCaja = String(localStorage.getItem('n_caja') || '').trim();
  const nombreCaja = String(localStorage.getItem('nombre_caja') || '').trim();

  try {
    const infoResponse = await fetch(API_URL + 'api/getInfo', { headers: authHeaders });
    const serverInfo = await infoResponse.json().catch(() => []);
    syncStatus.infoReachable = infoResponse.ok;
    if (infoResponse.ok) {
      const serverHasInfo = Array.isArray(serverInfo) && serverInfo.length > 0;
      if (!serverHasInfo && hasLocalBusinessInfo()) {
        await addInfo();
      }
    }
  } catch (_) {}

  if (!/^\d+$/.test(numeroCaja)) {
    return syncStatus;
  }

  try {
    const cajasResponse = await fetch(API_URL + 'api/getCajas', { headers: authHeaders });
    const cajasPayload = await cajasResponse.json().catch(() => []);
    syncStatus.cajasReachable = cajasResponse.ok;
    if (cajasResponse.ok) {
      const cajas = normalizeServerBoxesList(cajasPayload);
      const cajaExistsOnServer = cajas.some((item) => String(item?.n_caja || '').trim() === numeroCaja);
      if (!cajaExistsOnServer) {
        if (!nombreCaja) {
          localStorage.setItem('nombre_caja', `Caja ${numeroCaja}`);
        }
        const added = await addCajaConnected();
        if (!added?.ok) showDeviceSyncWarning(`No se pudo registrar la caja ${numeroCaja} en el servidor: ${added?.message || 'error desconocido'}`);
      }
    }
  } catch (_) {}

  if (syncStatus.cajasReachable) {
    await bindCajaToDeviceFingerprint(
      fingerprint,
      numeroCaja,
      String(localStorage.getItem('nombre_caja') || '').trim() || `Caja ${numeroCaja}`
    );
  }
  return syncStatus;
}

function applyLoginBranding() {
  const logoEl = document.getElementById('login-company-logo');
  const nameEl = document.getElementById('login-company-name');
  const subtitleEl = document.getElementById('login-company-subtitle');
  if (!logoEl) return;

  // Branding del creador: fijo para la pantalla de login.
  logoEl.src = './img/cajero-automatico.png';
  logoEl.onerror = () => {
    if (!logoEl.src.includes('cajero-automatico.png')) {
      logoEl.src = './img/cajero-automatico.png';
    }
  };

  if (nameEl) {
    nameEl.textContent = 'SIA';
  }
  if (subtitleEl) {
    subtitleEl.textContent = 'Soluciones Informáticas Avanzadas · Creador del sistema';
  }
}

function getLocalSessionReservation() {
  return window.MinimarketSessionReservation?.readReservation(localStorage) || null;
}

function applySessionReservationToLogin() {
  const reservation = getLocalSessionReservation();
  const ownerElement = document.getElementById('session-reservation-owner');
  const usernameInput = document.getElementById('username');
  if (!reservation) {
    if (ownerElement) ownerElement.classList.add('hidden');
    return null;
  }
  if (ownerElement) {
    window.MinimarketSessionReservation.renderReservationOwner(ownerElement, reservation);
    ownerElement.classList.remove('hidden');
  }
  if (usernameInput) usernameInput.value = reservation.ownerLogin;
  return reservation;
}

let restrictedCloseSession = null;
let restrictedCloseController = null;

function showRestrictedReservationView(serverData = null) {
  const serverOwner = serverData?.reserved_owner || serverData;
  const localReservation = getLocalSessionReservation();
  const displayReservation = localReservation || {
    ownerId: Number(serverOwner?.id || 0),
    ownerLogin: String(serverOwner?.login || '').trim(),
    ownerName: String(serverOwner?.name || '').trim(),
    caja: String(serverOwner?.caja || '').trim(),
  };
  const form = document.getElementById('login-form');
  const panel = document.getElementById('reserved-session-restricted');
  const owner = document.getElementById('reserved-session-restricted-owner');
  const password = document.getElementById('password');
  const error = document.getElementById('login-error');
  restrictedCloseSession = serverData?.close_capability ? serverData : null;
  if (form) form.classList.add('hidden');
  if (error) error.classList.add('hidden');
  if (password) password.value = '';
  if (owner) window.MinimarketSessionReservation.renderReservationOwner(owner, displayReservation);
  const summary = document.getElementById('reserved-session-shift-summary');
  const closeButton = document.getElementById('close-restricted-shift');
  if (summary) summary.textContent = restrictedCloseSession && serverData?.shift
    ? `Caja ${serverData.shift.caja_id}, turno ${serverData.shift.id}. El cierre se atribuirá al cajero original.`
    : 'No hay un turno de este usuario que se pueda cerrar desde aquí. Solo puedes liberar la reserva local de este equipo.';
  if (closeButton) closeButton.classList.toggle('hidden', !restrictedCloseSession);
  ['restricted-declared-cash', 'restricted-declared-card'].forEach((id) => {
    const input = document.getElementById(id);
    if (input) input.disabled = !restrictedCloseSession;
  });
  if (panel) panel.classList.remove('hidden');
}

function restoreReservedLoginView() {
  const form = document.getElementById('login-form');
  const panel = document.getElementById('reserved-session-restricted');
  const password = document.getElementById('password');
  restrictedCloseSession = null;
  restrictedCloseController = null;
  const closeButton = document.getElementById('close-restricted-shift');
  const retryButton = document.getElementById('retry-restricted-print');
  const receipt = document.getElementById('restricted-close-receipt');
  const closeError = document.getElementById('restricted-close-error');
  if (closeButton) closeButton.disabled = false;
  if (retryButton) retryButton.classList.add('hidden');
  if (receipt) receipt.classList.add('hidden');
  if (closeError) closeError.classList.add('hidden');
  if (panel) panel.classList.add('hidden');
  if (form) form.classList.remove('hidden');
  applySessionReservationToLogin();
  refreshShiftLockMessage();
  if (password) {
    password.value = '';
    password.focus();
  }
}

function bindRestrictedReservationActions() {
  const releaseButton = document.getElementById('release-local-session');
  const cancelButton = document.getElementById('cancel-local-session-release');
  if (releaseButton) {
    releaseButton.addEventListener('click', () => {
      window.MinimarketSessionReservation.clearLocalAuthAndReservation(localStorage, sessionStorage);
      const username = document.getElementById('username');
      const password = document.getElementById('password');
      const owner = document.getElementById('session-reservation-owner');
      const message = document.getElementById('msj_activo');
      if (username) username.value = '';
      if (password) password.value = '';
      if (owner) owner.classList.add('hidden');
      if (message) message.classList.add('hidden');
      restoreReservedLoginView();
    });
  }
  if (cancelButton) cancelButton.addEventListener('click', restoreReservedLoginView);
  const closeButton = document.getElementById('close-restricted-shift');
  const retryButton = document.getElementById('retry-restricted-print');
  const errorElement = document.getElementById('restricted-close-error');
  const receiptElement = document.getElementById('restricted-close-receipt');
  const renderReceipt = (receipt, error) => {
    if (receiptElement) {
      receiptElement.textContent = String(receipt?.receipt_text || 'Cierre completado.');
      receiptElement.classList.remove('hidden');
    }
    if (errorElement) {
      errorElement.textContent = error ? `La caja quedó cerrada, pero no se pudo imprimir: ${error.message}` : '';
      errorElement.classList.toggle('hidden', !error);
    }
    if (retryButton) retryButton.classList.toggle('hidden', !error);
  };
  if (closeButton) closeButton.addEventListener('click', async () => {
    if (!restrictedCloseSession || restrictedCloseController) return;
    const reservation = getLocalSessionReservation();
    const cash = Number(document.getElementById('restricted-declared-cash')?.value || 0);
    const card = Number(document.getElementById('restricted-declared-card')?.value || 0);
    if (cash < 0 || card < 0) return;
    const confirmation = `Cerrar caja ${restrictedCloseSession.shift.caja_id}, turno ${restrictedCloseSession.shift.id}, `
      + `del cajero reservado. Efectivo declarado: ${cash.toFixed(0)}. Tarjeta declarada: ${card.toFixed(0)}.`;
    const confirmed = typeof window.appConfirm === 'function'
      ? await window.appConfirm(confirmation, 'warning', { title: 'Confirmar cierre de caja', okText: 'Cerrar caja', cancelText: 'Cancelar' })
      : window.confirm(confirmation);
    if (!confirmed) return;
    closeButton.disabled = true;
    restrictedCloseController = window.MinimarketRestrictedShiftClose.createRestrictedCloseController({
      closeShift: async () => {
        const response = await fetch(API_URL + 'api/restricted-session/close-shift', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            close_capability: restrictedCloseSession.close_capability,
            reservation_token: reservation?.reservationToken,
            device_hash: localStorage.getItem('device_fp'), admin_id: restrictedCloseSession.admin_id,
            numero_caja: restrictedCloseSession.shift.caja_id, turno_id: restrictedCloseSession.shift.id,
            owner_id: restrictedCloseSession.shift.owner_id, monto_declarado: cash, monto_declarado_tarjeta: card,
          }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'No se pudo cerrar la caja');
        return data;
      },
      printReceipt: async (receipt) => printTicketLocalFirst({
        payloadData: { ticket_text: receipt.receipt_text, print_engine: 'auto', font_size: 7, paper_width_mm: 58 },
        localSuccessMessage: 'Cierre enviado a impresión', fallbackEndpoint: 'api/print/cut-session-ticket',
        fallbackPayload: { cut_id: receipt.id_corte }, fallbackErrorMessage: 'No se pudo imprimir el cierre',
      }),
      clearLocalState: () => {
        window.MinimarketSessionReservation.clearCompletedShiftLocalState(localStorage, sessionStorage);
        const username = document.getElementById('username');
        const password = document.getElementById('password');
        if (username) username.value = '';
        if (password) password.value = '';
      },
      renderReceipt,
    });
    try {
      const result = await restrictedCloseController.close({ cash, card });
      renderReceipt(result.receipt, result.printed ? null : result.error);
    } catch (error) {
      if (errorElement) { errorElement.textContent = error.message; errorElement.classList.remove('hidden'); }
      restrictedCloseController = null;
      closeButton.disabled = false;
    }
  });
  if (retryButton) retryButton.addEventListener('click', async () => {
    if (!restrictedCloseController) return;
    const result = await restrictedCloseController.retryPrint();
    renderReceipt(result.receipt, result.printed ? null : result.error);
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  applyLoginBranding();
  bindRestrictedReservationActions();
  // Si el equipo era una caja antes de un Acceso SIA, recupera su número antes de decidir qué pantalla mostrar.
  // Con un Acceso SIA todavia vigente no se devuelve la caja: la sesion SIA no debe quedar con caja.
  if (!window.MinimarketAccesoSia?.isAccesoSiaSession?.(localStorage)) {
    window.MinimarketAccesoSia?.restorePreviousCaja(localStorage);
  }
  const username = localStorage.getItem('user');
  const estadoLogin = localStorage.getItem('estado_login');
  const hadLocalBusiness = hasLocalBusinessInfo();
  const hadLocalCaja = hasLocalCajaAssigned();
  const needsServerBootstrap = !hadLocalBusiness || !hadLocalCaja;
  let bootstrapStatus = {
    infoReachable: false,
    cajasReachable: false,
  };

  if (username) {
      const inputName = document.getElementById('username');
      inputName.value = username;
    }
  applySessionReservationToLogin();
  if (estadoLogin === '1') {
      document.getElementById('msj_activo').classList.remove('hidden');
    }

  if (needsServerBootstrap) {
    bootstrapStatus = await syncLocalBootstrapToServer();
  }
  const numero_caja = String(localStorage.getItem('n_caja') || '').trim();
  const cajaActiva = bootstrapStatus.cajasReachable ? await validateAssignedCajaIsActive() : true;

  // Prioridad: si esta caja ya fue asignada en almacenamiento local,
  // ir directo al login sin pedir "Agregar Caja Nueva" otra vez.
  if (/^\d+$/.test(numero_caja)) {
    document.getElementById('config-form').classList.add('hidden');
    document.getElementById('welcome-msj').classList.add('hidden');
    document.getElementById('load').classList.add('hidden');
    document.getElementById('login').classList.remove('hidden');
    if (!cajaActiva) {
      const msg = document.getElementById('msj_activo');
      if (msg) {
        msg.textContent = getInactiveCajaMessage(numero_caja);
        msg.classList.remove('hidden');
      }
      return;
    }
    await refreshShiftLockMessage();
    return;
  }

  const localBusinessReady = hasLocalBusinessInfo();
  let serverInfo = [];
  if (bootstrapStatus.infoReachable) {
    try {
      serverInfo = await getInfo();
    } catch (_) {
      serverInfo = [];
    }
  }
  const serverBusinessReady = Array.isArray(serverInfo) && serverInfo.length > 0 && Boolean(serverInfo[0]?.nombre);

  // Si el negocio existe en servidor, sincronizar cache local y NO volver a pedir datos del negocio.
  if (serverBusinessReady && serverInfo[0]) {
    const row = serverInfo[0];
    if (String(row.nombre || '').trim()) localStorage.setItem('nombre_local', String(row.nombre).trim());
    if (String(row.telefono || '').trim()) localStorage.setItem('telefono_local', String(row.telefono).trim());
    if (String(row.mail || '').trim()) localStorage.setItem('mail_local', String(row.mail).trim());
    if (String(row.tipo_local || '').trim()) localStorage.setItem('tipo_local', String(row.tipo_local).trim());
  }

  const businessReady = serverBusinessReady || localBusinessReady;

  if (!businessReady) {
    document.getElementById('welcome-msj').classList.remove('hidden');
    document.getElementById('load').classList.add('hidden');
    return;
  }

  // Negocio listo: en equipo nuevo pedir SOLO caja (no datos del negocio).
  document.getElementById('load').classList.add('hidden');
  document.getElementById('welcome-msj').classList.add('hidden');
  document.getElementById('config-form').classList.add('hidden');
  document.getElementById('add-caja').classList.remove('hidden');

  // Si por alguna razon reaparece una caja local entre refrescos, entrar directo.
  if (hasLocalCajaAssigned()) {
    document.getElementById('welcome-msj').classList.add('hidden');
    document.getElementById('add-caja').classList.add('hidden');
    document.getElementById('login').classList.remove('hidden');
    const active = await validateAssignedCajaIsActive();
    if (!active) {
      const msg = document.getElementById('msj_activo');
      const caja = String(localStorage.getItem('n_caja') || '').trim();
      if (msg) {
        msg.textContent = getInactiveCajaMessage(caja);
        msg.classList.remove('hidden');
      }
      return;
    }
    await refreshShiftLockMessage();
  }

});

async function refreshShiftLockMessage() {
  const msg = document.getElementById('msj_activo');
  if (!msg) return;
  if (inactiveAssignedCaja) {
    msg.textContent = getInactiveCajaMessage(inactiveAssignedCaja);
    msg.classList.remove('hidden');
    setLoginFormEnabled(false);
    return;
  }
  const reservation = getLocalSessionReservation();
  if (reservation) {
    msg.textContent = 'Ingresa la contraseña para continuar.';
    msg.classList.remove('hidden');
    setLoginFormEnabled(true);
    return;
  }
  const caja = String(localStorage.getItem('n_caja') || '').trim();
  const token = String(sessionStorage.getItem('token') || localStorage.getItem('token') || '').trim();
  if (!caja) {
    msg.classList.add('hidden');
    setLoginFormEnabled(true);
    return;
  }
  if (!token) {
    const ownerCaja = String(localStorage.getItem('turno_owner_caja') || '').trim();
    const ownerUser = String(localStorage.getItem('turno_owner_user') || '').trim();
    if (ownerCaja === caja && ownerUser) {
      msg.textContent = `Caja ${caja} tiene un turno abierto. Solo el cajero del turno abierto puede operar hasta cerrar caja; un administrador puede entrar en modo revisión.`;
      msg.classList.remove('hidden');
    } else if (localStorage.getItem('estado_login') === '1') {
      msg.textContent = 'Hay una sesión activa. Ingresa la contraseña para continuar o cerrar el turno anterior.';
      msg.classList.remove('hidden');
    } else {
      msg.classList.add('hidden');
    }
    return;
  }
  try {
    const response = await fetch(API_URL + `api/turno/abierto-caja?caja=${encodeURIComponent(caja)}`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.abierto) {
      if (localStorage.getItem('estado_login') === '1') {
        msg.textContent = 'Hay una sesión activa. Ingresa la contraseña para continuar o cerrar el turno anterior.';
        msg.classList.remove('hidden');
      } else {
        msg.classList.add('hidden');
      }
      return;
    }
    msg.textContent = `Caja ${caja} tiene turno abierto por ${data.cajero_nombre || 'otro cajero'}. Solo ese usuario puede operar hasta cerrar caja; un administrador puede entrar en modo revisión.`;
    msg.classList.remove('hidden');
  } catch (_) {
    if (localStorage.getItem('estado_login') === '1') {
      msg.textContent = 'Hay una sesión activa. Ingresa la contraseña para continuar o cerrar el turno anterior.';
      msg.classList.remove('hidden');
    }
  }
}

// -------------boton de vista de bienvenida configurar sistema
document.getElementById('config-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    document.getElementById('welcome-msj').classList.add('hidden');
    document.getElementById('data-negocio').classList.remove('hidden');
    
});

// -------------boton de vista de bienvenida agregar caja nueva
document.getElementById('add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    document.getElementById('welcome-msj').classList.add('hidden');
    document.getElementById('add-caja').classList.remove('hidden'); 
   
    
});

// -------------boton de vista de configuracion  Datos negocio
document.getElementById('data-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const nombre = document.getElementById('nombre-local').value;
    const telefono = document.getElementById('fono-local').value;
    const mail = document.getElementById('mail-local').value;
    const local = document.getElementById('tipo-local').value;

    localStorage.setItem('nombre_local', nombre);
    localStorage.setItem('telefono_local', telefono);
    localStorage.setItem('mail_local', mail);
    localStorage.setItem('tipo_local', local);

    /*console.log(`nombre: ${nombre}`);
    console.log(`telefono: ${telefono}`);
    console.log(`mail: ${mail}`);
    console.log(`local: ${local}`);
    */
    document.getElementById('data-negocio').classList.add('hidden');
    document.getElementById('config-negocio').classList.remove('hidden');   
    
});

// -------------boton de vista de configuracion  opciones negocio
document.getElementById('option-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    let inventario = document.getElementById('inventario');
    let credito = document.getElementById('credito');
    let producto_comun = document.getElementById('producto_comun');
    let margen_ganancia = document.getElementById('margen_ganancia');
    let redondeo = document.getElementById('redondeo');
    let mensaje = document.getElementById('mensaje');

    
    if(!inventario.checked){
      inventario = false;
    }else{
      inventario = true;
    }
    if(!credito.checked){
      credito = false;
    }else{
      credito = true;
    }
    if(!producto_comun.checked){
      producto_comun = false;
    }else{
      producto_comun = true;
    }
    if(!margen_ganancia.checked){
      margen_ganancia = false;
    }else{
      margen_ganancia = true;
    }
    if(!redondeo.checked){
      redondeo = false;
    }else{
      redondeo = true;
    }
    if(!mensaje.checked){
      mensaje = false;
    }else{
      mensaje = true;
    }
    
    
    const monto_ganancia = document.getElementById('id-margen-ganancia').value;
    const monto_redondeo = document.getElementById('id-formato-cantidad-cerrada').value;
    const data_mensaje = document.getElementById('id-mensaje-contingencia').value;
    const time_mensaje = document.getElementById('id-tiempo-mensaje-contingencia').value;

    localStorage.setItem('inventario', inventario);
    localStorage.setItem('credito', credito);
    localStorage.setItem('producto_comun', producto_comun);
    localStorage.setItem('margen_ganancia', margen_ganancia);
    localStorage.setItem('monto_ganancia', monto_ganancia);
    localStorage.setItem('redondeo', redondeo);
    localStorage.setItem('monto_redondeo', monto_redondeo);
    localStorage.setItem('mensaje', mensaje);
    localStorage.setItem('data_mensaje', data_mensaje);
    localStorage.setItem('time_mensaje', time_mensaje);
    /* info = {
      inventario,
      credito ,
      producto_comun ,
      margen_ganancia,
      redondeo,
      mensaje,
      monto_ganancia,
      monto_redondeo,
      data_mensaje ,
      time_mensaje 
    }
    console.log("Estos son los datos de la vista de configuraciones habilitadas");
    console.log(info);*/
    addInfo();
    /*console.log(`inventario: ${inventario}`);
    console.log(`credito: ${credito}`);
    console.log(`producto_comun: ${producto_comun}`);
    console.log(`margen_ganancia: ${margen_ganancia}`);
    console.log(`monto_ganancia: ${monto_ganancia}`);
    console.log(`redondeo: ${redondeo}`);
    console.log(`monto_redondeo: ${monto_redondeo}`);
    console.log(`mensaje: ${mensaje}`);
    console.log(`data_mensaje: ${data_mensaje}`);
    console.log(`time_mensaje: ${time_mensaje}`);*/
    
    document.getElementById('config-negocio').classList.add('hidden');
    document.getElementById('add-caja').classList.remove('hidden');   
});

// -------------boton de vista de configuracion  agregar caja nueva
document.getElementById('caja-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    let validar_numero = false;
    let validar_caja = false;
    const n_caja = document.getElementById('n_caja').value;
    const nombre_caja = document.getElementById('nombre_caja').value;
    const cajas = await getCajas();
    const cajasList = Array.isArray(cajas) ? cajas : [];

    /*console.log("respusta del backend");
    console.log(cajas);*/

    if (cajasList.length > 0) {
      cajasList.forEach(element => {
        /*console.log(`el numero de caja existente es: `);
        console.log(element.n_caja);
        console.log(`el numero de caja que desea ingresar es: `);
        console.log(n_caja);*/
        if (nombre_caja == element.nombre_caja) {
            
            validar_caja = true;
            //console.log("Validar:true");
        }
        if (n_caja == element.n_caja) {
            
            validar_numero = true;
            //console.log("Validar:true");
        }
      });
    }

    if (validar_numero) {
      alert("la caja seleccionada ya esta en uso, seleccione otro numero")
      return
    }
    if (validar_caja) {
      alert("el nombre seleccionado ya esta en uso, seleccione otro nombre")
      return
    }

    localStorage.setItem('n_caja', n_caja);
    localStorage.setItem('nombre_caja', nombre_caja);
    const added = await addCajaConnected();
    if (!added?.ok) {
      // Si el servidor rechazo la caja, no se avanza al login con una caja que no existe.
      localStorage.removeItem('n_caja');
      localStorage.removeItem('nombre_caja');
      alert(added?.message || 'No se pudo registrar la caja en el servidor.');
      return;
    }
    /*console.log(`el numero de caja: ${n_caja}`);
    console.log(`el nombre: ${nombre_caja}`);
    */
    document.getElementById('add-caja').classList.add('hidden');
    document.getElementById('login').classList.remove('hidden');   
    await refreshShiftLockMessage();
    
});

// -------------boton de vista de login para acceder al sistema
document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (inactiveAssignedCaja) {
      const msg = document.getElementById('msj_activo');
      if (msg) {
        msg.textContent = getInactiveCajaMessage(inactiveAssignedCaja);
        msg.classList.remove('hidden');
      }
      return;
    }
    await login();

});

// -------------Acceso SIA: ingreso de soporte sin caja (no elige caja, no reserva ni registra el equipo)
let accesoSiaReturnView = null;

function openAccesoSiaView() {
  const panel = document.getElementById('acceso-sia');
  if (!panel) return;
  accesoSiaReturnView = ['login', 'add-caja', 'welcome-msj'].find((id) => {
    const el = document.getElementById(id);
    return el && !el.classList.contains('hidden');
  }) || null;
  ['login', 'add-caja', 'welcome-msj'].forEach((id) => document.getElementById(id)?.classList.add('hidden'));
  document.getElementById('acceso-sia-error')?.classList.add('hidden');
  panel.classList.remove('hidden');
  document.getElementById('acceso-sia-username')?.focus();
}

function closeAccesoSiaView() {
  const password = document.getElementById('acceso-sia-password');
  if (password) password.value = '';
  document.getElementById('acceso-sia')?.classList.add('hidden');
  document.getElementById(accesoSiaReturnView || 'login')?.classList.remove('hidden');
}

async function submitAccesoSiaLogin() {
  const api = window.MinimarketAccesoSia;
  const usernameInput = document.getElementById('acceso-sia-username');
  const passwordInput = document.getElementById('acceso-sia-password');
  const submit = document.getElementById('acceso-sia-submit');
  const error = document.getElementById('acceso-sia-error');
  const showError = (message) => {
    if (!error) return;
    error.textContent = message;
    error.classList.remove('hidden');
  };
  if (error) error.classList.add('hidden');
  if (submit) submit.disabled = true;
  try {
    const result = await api.requestLogin({
      fetchImpl: window.fetch.bind(window),
      apiUrl: API_URL,
      username: usernameInput?.value,
      password: passwordInput?.value,
    });
    if (!result.ok) {
      showError(result.message);
      return;
    }
    const data = result.data;
    const username = String(usernameInput.value || '').trim();
    // Limpia la sesión anterior (no la reserva de la caja ni su turno) y marca la sesión sin caja con su modo
    // ('sia' para admin_sia, 'sin_caja' para cajeros y administradores).
    window.MinimarketSessionReservation?.clearLocalAuth(localStorage, sessionStorage);
    api.markSession(localStorage, data.modo_acceso);
    setSessionTokens(data.token, data.refresh_token);
    localStorage.setItem('user', username);
    localStorage.setItem('id_user', String(data.id));
    localStorage.setItem('username', String(data.username || username));
    localStorage.setItem('estado_login', '1');
    localStorage.setItem('user_is_admin', String(Number(data.es_administrador || 0)));
    localStorage.setItem('user_permissions', JSON.stringify(data.permisos || {}));
    persistLocalUserSessionSnapshot(username, data);
    if (passwordInput) passwordInput.value = '';
    // El acceso sin caja restringido no puede marcar el estado del usuario (ruta fuera de su lista).
    if (!api.isSinCajaRestricted(localStorage)) {
      try {
        await updateUser();
      } catch (_) {}
    }
    window.location.href = 'home.php';
  } finally {
    if (submit) submit.disabled = false;
  }
}

document.querySelectorAll('[data-acceso-sia-open]').forEach((button) => {
  button.addEventListener('click', openAccesoSiaView);
});
document.getElementById('acceso-sia-back')?.addEventListener('click', closeAccesoSiaView);
document.getElementById('acceso-sia-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  await submitAccesoSiaLogin();
});

