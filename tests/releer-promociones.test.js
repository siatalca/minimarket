// M-069: la caja relee las promociones sola y revisa el total antes de cobrar (funciones reales de js/scripts.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'scripts.js'), 'utf8').replace(/\r\n/g, '\n');
const funcion = (n) => source.match(new RegExp(`^(async )?function ${n}\\([\\s\\S]*?^}`, 'm'))[0];
const NOMBRES = ['roundClpAmount', 'roundPromotionalUnitToNearestTen', 'normalizePromotionProductIds', 'normalizeText', 'normalizeSaleFormatValue',
  'resolveProductSaleFormat', 'isBulkSaleProduct', 'parseSinglePromotionPattern', 'formatPromotionNumberInputValue', 'formatSalesTicketMoney',
  'buildSalesSinglePromotionRuleMap', 'buildSalesComboPromotionRules', 'resolveCartItemSinglePromotionRule', 'calculateSinglePromotionLinePricing',
  'getCartPricingSnapshot', 'getCartTotalAmount', 'loadSalesPromotionRules', 'refreshSalesPromotions', 'confirmTotalBeforeCharge',
  'showSaleNotCharged', 'showSaleNotice', 'finalizeSale', 'cerrarPopUp', 'validatePaymentCoverage'];
const popupSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'popup.js'), 'utf8').replace(/\r\n/g, '\n');
const refrescarBotones = popupSource.match(/^    function refreshFinalizeButtonState\(\) \{[\s\S]*?^    \}/m)[0];
const COMBO = { id: 1, nombre: 'Combo', promo_type: 'combo', combo_price: 7500, is_active: 1, productos: [{ product_id: 9 }, { product_id: 7 }] };

function caja({ sinCaja = false } = {}) {
  const estado = { promos: [], falla: false, demora: null, avisos: [], ventas: [], lecturas: 0, popupAbierto: false, cierres: 0, repintados: 0, metodo: 'tarjeta', rota: false };
  const boton = { disabled: false };
  const elementos = {
    'finalize-sale-btn': boton, 'finalize-no-receipt-btn': { disabled: false }, nticket: { textContent: '1' },
    miPopUp: { classList: { contains: () => !estado.popupAbierto, add: () => { estado.popupAbierto = false; estado.cierres += 1; } } },
    efectivoMixto: { value: '' }, tarjetaMixto: { value: '' },
  };
  const fetchFalso = async (url, init) => {
    if (url.endsWith('api/promociones')) {
      estado.lecturas += 1;
      const leidas = estado.promos;
      if (estado.demora) await estado.demora;
      if (estado.falla) throw new TypeError('Failed to fetch');
      return { ok: true, json: async () => { if (estado.rota) throw new SyntaxError('cortada'); return leidas; } };
    }
    estado.ventas.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({ venta_id: 1, numero_ticket: 1, next_ticket: 2 }) };
  };
  const globales = {
    estado, fetch: fetchFalso, API_URL: '/', withAuthHeaders: (h) => h || {}, document: { getElementById: (id) => elementos[id] || null },
    window: { appAlert: async (m) => { estado.avisos.push(m); } }, alert: (m) => estado.avisos.push(m), console: { error() {}, log() {} },
    takeSaleKey: () => ({ key: 'k', alreadySent: false }), clearSaleKey() {}, localStorage: { getItem: () => '1' }, isSinCajaRestrictedSession: () => sinCaja, hasUserPermission: () => true,
    ensureShiftStartedOnLoad: async () => {}, getSelectedPaymentMethod: () => estado.metodo, parseMoneyInputValue: Number, finalizeButtons: [boton], getStoredTicketCounter: () => 1,
    buildPaymentAllocation: (total) => ({ monto_efectivo: 0, monto_tarjeta: total }),
    calculateSaleChangeAmount: () => 0,
  };
  for (const n of ['clearPaymentWarning', 'resetPaymentInputs', 'showPaymentWarning', 'persistLastSalesTicketInfo', 'setLastSalesTicketInfoCard',
    'setStoredTicketCounter', 'setLocalShiftHasSales', 'clearPendingTicketCounterSync', 'printSaleTicket', 'actualizarPreciosGranel', 'focusBarcodeInputForNextScan']) globales[n] = () => {};
  const fns = new Function(...Object.keys(globales), `
    let cart = [{ id_producto: 9, quantity: 1, line_subtotal: 8000, precio_venta: 8000, formato_venta: 'granel' },
      { id_producto: 7, quantity: 1, precio_venta: 900, formato_venta: 'unidad' }];
    let salesPromotionRulesByProduct = new Map(), salesComboPromotionRules = [], salesPromotionRulesLoadPromise = null, salesPromotionRulesLastSyncAt = 0;
    let isFinalizingSale = false, shiftStarted = true, saleWithoutReceiptAllowed = true, displayedCartTotal = 0;
    let salesPromotionRulesReadCount = 0, salesPromotionRulesAppliedRead = 0, cancelChargeCheck = null;
    const SALES_PROMOTION_RULES_TTL_MS = 60000, SALES_PROMOTION_CHECK_TIMEOUT_MS = 50;
    function updateCartUI() { displayedCartTotal = getCartTotalAmount(); estado.repintados += 1; }
    ${NOMBRES.map(funcion).join('\n')}
    ${refrescarBotones}
    updateCartUI();
    return { refreshSalesPromotions, finalizeSale, cerrarPopUp, refreshFinalizeButtonState,
      agregar: () => { cart.push({ id_producto: 5, quantity: 1, precio_venta: 100, formato_venta: 'unidad' }); updateCartUI(); }, mostrado: () => displayedCartTotal, cobrando: () => isFinalizingSale };`)(...Object.values(globales));
  return { estado, boton, elementos, ...fns };
}

test('combo creado con Ventas abierta: la pantalla se actualiza sola', async () => {
  const c = caja();
  assert.equal(c.mostrado(), 8900);
  c.estado.promos = [COMBO];
  await c.refreshSalesPromotions();
  assert.equal(c.mostrado(), 7500);
  const antes = c.estado.repintados;
  await c.refreshSalesPromotions();
  assert.equal(c.estado.repintados, antes, 'sin cambios no repinta');
  c.estado.promos = [];
  await c.refreshSalesPromotions();
  assert.equal(c.mostrado(), 8900, 'combo borrado');
});

test('al cobrar con un total viejo: avisa, no cobra, y el segundo intento cobra lo que se ve', async () => {
  const c = caja();
  c.estado.promos = [COMBO];
  c.estado.popupAbierto = true;
  await c.finalizeSale(false);
  assert.equal(c.estado.ventas.length, 0);
  assert.match(c.estado.avisos[0], /no se cobró[\s\S]*\$8900[\s\S]*\$7500/);
  assert.deepEqual([c.mostrado(), c.cobrando(), c.boton.disabled, c.estado.cierres], [7500, false, false, 1]);
  await c.finalizeSale(false);
  assert.equal(c.estado.ventas.length, 1);
  assert.equal(c.estado.ventas[0].monto_tarjeta, 7500);
  assert.equal(c.estado.avisos.length, 1);
});

test('la relectura con el cobro abierto no cambia lo que se ve, y el cobro igual avisa', async () => {
  const c = caja();
  c.estado.popupAbierto = true;
  c.estado.promos = [COMBO];
  await c.refreshSalesPromotions();
  assert.equal(c.mostrado(), 8900);
  await c.finalizeSale(false);
  assert.deepEqual([c.estado.ventas.length, c.estado.avisos.length], [0, 1]);
});

test('pago mixto: si el total cambia con el cobro abierto, el boton sigue activo y el cobro avisa', async () => {
  for (const [antes, despues, tarjeta, efectivo] of [[[COMBO], [], 7000, 500], [[], [COMBO], 8900, 0]]) {
    const c = caja();
    c.estado.promos = antes;
    await c.refreshSalesPromotions();
    c.estado.metodo = 'mixto';
    c.estado.popupAbierto = true;
    c.elementos.tarjetaMixto.value = tarjeta;
    c.elementos.efectivoMixto.value = efectivo;
    c.estado.promos = despues;
    await c.refreshSalesPromotions();
    c.refreshFinalizeButtonState();
    assert.equal(c.boton.disabled, false);
    await c.finalizeSale(false);
    assert.deepEqual([c.estado.ventas.length, c.estado.avisos.length], [0, 1]);
  }
});

test('al cerrar el cobro se pone al dia el total releido', async () => {
  const c = caja();
  c.estado.popupAbierto = true;
  c.estado.promos = [COMBO];
  await c.refreshSalesPromotions();
  assert.equal(c.mostrado(), 8900);
  c.cerrarPopUp('miPopUp');
  assert.equal(c.mostrado(), 7500);
});

test('cancelar mientras se revisa el total: no cobra, tampoco si se vuelve a abrir o cambia el ticket', async () => {
  const c = caja();
  c.estado.popupAbierto = true;
  c.estado.demora = new Promise(() => {});
  const cobro = c.finalizeSale(false);
  c.cerrarPopUp('miPopUp');
  c.agregar();
  c.estado.popupAbierto = true;
  await cobro;
  assert.deepEqual([c.estado.ventas.length, c.estado.avisos.length, c.cobrando(), c.boton.disabled], [0, 0, false, false]);
  await c.finalizeSale(false);
  assert.equal(c.estado.ventas[0].monto_tarjeta, 9000, 'el siguiente cobro funciona');
});

test('si el ticket cambia mientras se revisa el total, avisa y no cobra', async () => {
  const c = caja();
  c.estado.popupAbierto = true;
  const cobro = c.finalizeSale(false);
  c.agregar();
  await cobro;
  assert.deepEqual([c.estado.ventas.length, c.estado.avisos.length], [0, 1]);
});

test('una lectura vieja que llega tarde y una respuesta cortada no cambian las promociones', async () => {
  const c = caja();
  let soltar;
  c.estado.demora = new Promise((r) => { soltar = r; });
  const vieja = c.refreshSalesPromotions();
  c.estado.demora = null;
  c.estado.promos = [COMBO];
  await c.refreshSalesPromotions();
  soltar();
  await vieja;
  assert.equal(c.mostrado(), 7500);
  c.estado.rota = true;
  await c.refreshSalesPromotions();
  assert.equal(c.mostrado(), 7500);
});

test('sin cambios cobra a la primera; doble llamada, una sola venta', async () => {
  const c = caja();
  await Promise.all([c.finalizeSale(false), c.finalizeSale(false)]);
  assert.deepEqual([c.estado.ventas.length, c.estado.avisos.length], [1, 0]);
});

test('si la lectura falla o tarda, se conserva lo ultimo leido y la caja no se detiene', async () => {
  const c = caja();
  c.estado.promos = [COMBO];
  await c.refreshSalesPromotions();
  c.estado.falla = true;
  await c.refreshSalesPromotions();
  assert.equal(c.mostrado(), 7500);
  c.estado.demora = new Promise(() => {});
  await c.finalizeSale(false);
  assert.equal(c.estado.ventas[0].monto_tarjeta, 7500);
});

test('el acceso sin caja no pide promociones', async () => {
  const c = caja({ sinCaja: true });
  await c.refreshSalesPromotions();
  assert.equal(c.estado.lecturas, 0);
});
