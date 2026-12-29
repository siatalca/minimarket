// M-071: un cobro se registra una sola vez aunque se corte la red (servidor: tambien en permisos-cajero.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const leer = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');
const clave = require('../server/venta_clave');
const source = leer('js', 'scripts.js');
const funcion = (n) => source.match(new RegExp(`^(async )?function ${n}\\([\\s\\S]*?^}`, 'm'))[0];
const NOMBRES = ['buildCartStorageKey', 'buildSaleKeyStorageKey', 'createSaleKey', 'readSaleKey', 'writeSaleKey', 'takeSaleKey',
  'clearSaleKey', 'markSaleKeyEmptied', 'confirmSameSale', 'describeRegisteredSale', 'buildPendingTicketsStorageKey', 'readPendingTicketsState',
  'writePendingTicketsState', 'normalizeCartStateItems', 'normalizePendingCustomerCartId', 'leaveCurrentTicketAsPending', 'resumePendingTicketById',
  'showSaleNotCharged', 'showSaleNotice', 'finishPreviousSale', 'finalizeSale'];

test('el modulo es identico en los dos servidores', () => {
  assert.equal(leer('server', 'venta_clave.js'), leer('paquete_cliente_db', 'server', 'venta_clave.js'));
});

test('clave y huella', () => {
  assert.equal(clave.normalizarClaveVenta('ABCDEF12-0000-4000-8000-000000000000'), 'abcdef12-0000-4000-8000-000000000000');
  for (const mala of [undefined, null, 5, '', 'corta', "1' OR '1'='1' -- xxxxxxxx", 'a'.repeat(65)]) assert.equal(clave.normalizarClaveVenta(mala), null);
  const a = { id: 7, qty: 1 }, b = { id: 9, qty: 0.5 }, c = { id: null, isCommon: true, desc: 'Pan', qty: 1, unitPrice: 100 };
  const h = clave.huellaProductos;
  assert.equal(h([a, b, c]), h([c, b, a]));
  for (const otra of [[a, b], [a, { ...b, qty: 0.6 }, c], [a, b, { ...c, unitPrice: 200 }], [a, b, { ...c, desc: 'Te' }]]) assert.notEqual(h([a, b, c]), h(otra));
});

test('un error de la base que no es de clave repetida no se esconde', async () => {
  const falla = (code) => ({ query: async () => { throw Object.assign(new Error('x'), { code }); } });
  await assert.rejects(clave.reservarClaveVenta(falla('ER_LOCK_WAIT_TIMEOUT'), 'k', 'h'));
  await assert.rejects(clave.buscarVentaPorClave(falla('PROTOCOL_CONNECTION_LOST'), 'k'));
});

// Caja con un servidor de mentira que respeta la clave. red: 'ok' | 'antes' | 'despues' (corte antes o despues de guardar) | '502'
function caja({ sinStorage = false, sinRandomUUID = false } = {}) {
  const datos = new Map([['n_caja', '1'], ['id_user', '4'], ['turno_id_actual', '8']]);
  const e = { red: 'ok', envios: [], ventas: [], porClave: new Map(), avisos: [], alertas: [], impresos: [], ultimo: null, datos, rechazo: null, preguntas: [], mismaVenta: true };
  const elementos = { nticket: { textContent: '1' }, 'finalize-sale-btn': { disabled: false }, 'finalize-no-receipt-btn': { disabled: false } };
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    e.envios.push({ ...body, sinAviso: init.mmSinAvisoRed });
    if (e.red === 'antes') throw new TypeError('Failed to fetch');
    if (e.red === '502') return { ok: false, json: async () => { throw new SyntaxError('html'); } };
    if (e.rechazo) return { ok: false, json: async () => e.rechazo };
    const huella = JSON.stringify(body.producto.map((p) => [p.id_producto, p.quantity]));
    let data;
    const previa = e.porClave.get(body.clave_venta);
    if (previa) data = { ...previa.data, repetida: true, mismos_productos: previa.huella === huella, total: previa.total, metodo_pago: previa.metodo };
    else {
      const n = e.ventas.push(body);
      data = { venta_id: 100 + n, numero_ticket: n, folio_ticket: String(n), next_ticket: n + 1 };
      e.porClave.set(body.clave_venta, { data, huella, total: body.producto.length * 1000, metodo: body.metodo_pago });
    }
    if (e.red === 'despues') throw new TypeError('Failed to fetch');
    return { ok: true, json: async () => data };
  };
  const g = {
    e, fetch, API_URL: '/', withAuthHeaders: (h) => h, document: { getElementById: (id) => elementos[id] || null }, console: { error() {} },
    window: { appAlert: async (m) => { e.avisos.push(m); }, appConfirm: async (m) => { e.preguntas.push(m); return e.mismaVenta; }, crypto: { getRandomValues: (a) => require('crypto').randomFillSync(a), ...(sinRandomUUID ? {} : { randomUUID: () => require('crypto').randomUUID() }) } },
    alert: (m) => e.alertas.push(m),
    localStorage: {
      getItem: (k) => datos.get(k) ?? null,
      setItem: (k, v) => { if (sinStorage) throw new Error('lleno'); datos.set(k, v); }, removeItem: (k) => datos.delete(k),
    },
    hasUserPermission: () => true, confirmTotalBeforeCharge: async () => true, getSelectedPaymentMethod: () => e.metodo || 'efectivo',
    buildPaymentAllocation: () => ({}), validatePaymentCoverage: () => ({ ok: true }), getStoredTicketCounter: () => 1, calculateSaleChangeAmount: () => 0,
    formatSalesTicketMoney: (n) => `$${n}`, persistLastSalesTicketInfo: (i) => { e.ultimo = i; }, printSaleTicket: async (id) => { e.impresos.push(id); },
  };
  for (const n of ['clearPaymentWarning', 'resetPaymentInputs', 'renderPendingTicketsInlineStrip', 'renderPendingTicketsPopupList', 'closePendingTicketsPopup', 'focusBarcodeInputForNextScan',
    'setPendingTicketCounterSync', 'setLastSalesTicketInfoCard', 'setStoredTicketCounter',
    'setLocalShiftHasSales', 'clearPendingTicketCounterSync', 'actualizarPreciosGranel', 'cerrarPopUp']) g[n] = () => {};
  let ids = 0;
  Object.assign(g, {
    createPendingTicketId: () => `pt_${ids += 1}`, getDisplayedTicketNumber: () => Number(elementos.nticket.textContent),
    setDisplayedTicketNumber: (n) => { elementos.nticket.textContent = String(n); }, getNextAvailableSalesTicketNumber: () => Number(elementos.nticket.textContent) + 1,
  });
  const cargar = () => new Function(...Object.keys(g), `
    let cart = [{ id_producto: 7, quantity: 1 }], saleKeyFallback = null, isFinalizingSale = false, shiftStarted = true, saleWithoutReceiptAllowed = true, selectedCartIndex = -1;
    function updateCartUI() { if (!cart.length) markSaleKeyEmptied(); }
    const getCartTotalAmount = () => cart.length * 1000;
    ${NOMBRES.map(funcion).join('\n')}
    return { cobrar: finalizeSale, carrito: () => cart, poner: (c) => { cart = c; updateCartUI(); }, pendiente: leaveCurrentTicketAsPending,
      pendientes: readPendingTicketsState, retomar: resumePendingTicketById };`)(...Object.values(g));
  return { e, elementos, recargar: cargar, ...cargar() };
}

test('corte despues de guardar: volver a cobrar no registra otra venta, imprime y avisa', async () => {
  const c = caja();
  c.e.red = 'despues';
  await c.cobrar(true);
  assert.equal(c.carrito().length, 1);
  assert.match(c.e.avisos[0], /no se sabe si la venta quedó registrada/);
  assert.equal(c.elementos['finalize-sale-btn'].disabled, false);
  c.e.red = 'ok'; c.e.metodo = 'tarjeta';
  await c.cobrar(true);
  assert.equal(c.e.ventas.length, 1);
  assert.equal(c.carrito().length, 0);
  assert.match(c.e.avisos[1], /ya había quedado registrada \(ticket 1, \$1000 en efectivo/);
  assert.deepEqual([c.e.ultimo.metodo_pago, c.e.ultimo.total], ['efectivo', 1000]);
  assert.deepEqual(c.e.impresos, [101]);
  assert.equal(c.elementos.nticket.textContent, '2');
  assert.ok(c.e.envios.every((v) => v.sinAviso === true));
});

test('corte antes de guardar o respuesta que no es del sistema: el reintento registra una venta', async () => {
  for (const red of ['antes', '502']) {
    const c = caja();
    c.e.red = red;
    await c.cobrar(false); await c.cobrar(false);
    c.e.red = 'ok';
    await c.cobrar(false);
    assert.equal(c.e.ventas.length, 1);
    assert.equal(new Set(c.e.envios.map((v) => v.clave_venta)).size, 1);
    assert.equal(c.e.avisos.length, 2, 'sin aviso de repetida');
    assert.equal(c.carrito().length, 0);
  }
});

test('recargar la pagina tras el corte conserva la clave; sin localStorage vale en memoria', async () => {
  const c = caja();
  c.e.red = 'despues';
  await c.cobrar(false);
  c.e.red = 'ok';
  await c.recargar().cobrar(false);
  assert.equal(c.e.ventas.length, 1);
  const m = caja({ sinStorage: true, sinRandomUUID: true });
  m.e.red = 'despues';
  await m.cobrar(false);
  m.e.red = 'ok';
  await m.cobrar(false);
  assert.equal(m.e.ventas.length, 1);
  assert.equal(clave.normalizarClaveVenta(m.e.envios[0].clave_venta), m.e.envios[0].clave_venta);
});

test('el ticket cambio despues del corte: avisa de la venta anterior y no cobra ni borra el ticket', async () => {
  const c = caja();
  c.e.red = 'despues';
  await c.cobrar(false);
  c.e.red = 'ok';
  c.poner([{ id_producto: 7, quantity: 1 }, { id_producto: 9, quantity: 1 }]);
  await c.cobrar(true);
  assert.match(c.e.avisos[1], /La venta anterior sí quedó registrada \(ticket 1, \$1000/);
  assert.deepEqual([c.e.ventas.length, c.carrito().length, c.e.impresos.length], [1, 2, 0]);
  assert.equal(c.elementos['finalize-sale-btn'].disabled, false);
  await c.cobrar(false); // decide cobrar lo que queda
  assert.deepEqual([c.e.ventas.length, c.carrito().length], [2, 0]);
});

test('ventas seguidas y turnos distintos usan claves distintas; un rechazo la conserva', async () => {
  const c = caja();
  c.e.rechazo = { error: 'Stock insuficiente' };
  await c.cobrar(false);
  c.e.rechazo = null;
  await c.cobrar(false);
  c.poner([{ id_producto: 7, quantity: 1 }]); // mismo producto, otro cliente
  await c.cobrar(false);
  assert.equal(c.e.ventas.length, 2);
  assert.equal(c.e.avisos.length, 0);
  c.poner([{ id_producto: 7, quantity: 1 }]);
  c.e.red = 'antes';
  await c.cobrar(false);
  c.e.datos.set('turno_id_actual', '9');
  await c.cobrar(false);
  const claves = c.e.envios.map((v) => v.clave_venta);
  assert.equal(claves[0], claves[1]);
  assert.equal(new Set(claves).size, 4);
});

test('clave ya usada en una venta anulada: avisa y el siguiente cobro va con clave nueva', async () => {
  const c = caja();
  c.e.rechazo = { error: 'La venta anterior fue anulada', code: 'CLAVE_USADA' };
  await c.cobrar(false);
  c.e.rechazo = null;
  await c.cobrar(false);
  assert.notEqual(c.e.envios[0].clave_venta, c.e.envios[1].clave_venta);
  assert.equal(c.e.ventas.length, 1);
});

const linea = (id) => [{ id_producto: id, quantity: 1, precio_venta: 1000 }];
const productos = (c) => c.e.ventas.map((v) => v.producto[0].id_producto);

test('updateCartUI y clearCartState marcan la clave cuando el ticket queda vacio', () => {
  assert.match(funcion('clearCartState'), /markSaleKeyEmptied\(\);/);
  assert.match(funcion('updateCartUI'), /if \(!cart\.length\) markSaleKeyEmptied\(\);/);
});

test('ticket vaciado tras el corte y otro cliente lleva lo mismo: pregunta y no pierde su venta', async () => {
  const c = caja();
  c.poner(linea(7));
  c.e.red = 'despues';
  await c.cobrar(false);
  c.e.red = 'ok'; c.e.mismaVenta = false;
  c.poner([]); c.poner(linea(7));
  await c.cobrar(false);
  assert.match(c.e.preguntas[0], /misma venta o es de otro cliente/);
  assert.deepEqual([c.e.ventas.length, c.carrito().length], [1, 1]);
  assert.match(c.e.avisos[1], /otro cliente y todavía no se cobró/);
  await c.cobrar(false);
  assert.deepEqual([c.e.ventas.length, c.carrito().length, c.e.preguntas.length], [2, 0, 1]);

  const m = caja();
  m.poner(linea(7));
  m.e.red = 'despues';
  await m.cobrar(false);
  m.e.red = 'ok';
  m.poner([]); m.poner(linea(7));
  await m.cobrar(false); // la cajera confirma que es la misma
  assert.deepEqual([m.e.ventas.length, m.carrito().length], [1, 0]);
});

test('ticket sin confirmar dejado pendiente (F5): el otro cliente se cobra normal y al retomarlo no se duplica', async () => {
  for (const otro of [9, 7]) {
    const c = caja();
    c.poner(linea(7));
    c.e.red = 'despues';
    await c.cobrar(false);
    c.e.red = 'ok';
    await c.pendiente();
    c.poner(linea(otro));
    await c.cobrar(false);
    assert.deepEqual(productos(c), [7, otro]);
    await c.retomar(c.pendientes()[0].id);
    await c.cobrar(false);
    assert.deepEqual([productos(c), c.carrito().length, c.e.preguntas.length], [[7, otro], 0, 0]);
    assert.match(c.e.avisos.at(-1), /ya había quedado registrada/);
  }
});

test('retomar un pendiente guarda el ticket actual con su propia clave', async () => {
  const c = caja();
  c.poner(linea(5));
  await c.pendiente();
  c.poner(linea(7));
  c.e.red = 'despues';
  await c.cobrar(false);
  c.e.red = 'ok';
  await c.retomar(c.pendientes()[0].id); // el 7, sin confirmar, pasa a pendiente
  await c.cobrar(false);
  assert.deepEqual(productos(c), [7, 5]);
  await c.retomar(c.pendientes()[0].id);
  await c.cobrar(false);
  assert.deepEqual(productos(c), [7, 5]);
});
