// M-070: que un producto nuevo no se pierda sin que la cajera lo note.
// Lógica pura de js/producto_nuevo.js y el flujo real de js/scripts.js con DOM y fetch falsos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const UI_PATH = path.join(ROOT, 'js', 'producto_nuevo.js');
const ui = require(UI_PATH);
const net = require('../js/network_retry.js');

// --- Lógica pura ---------------------------------------------------------------------------------

test('codigoCambia: avisa si se pierden caracteres; no por espacios de los extremos ni por el prefijo', () => {
  assert.equal(ui.codigoCambia('ABC123', '123'), true);
  assert.equal(ui.codigoCambia('780-123', '780123'), true);
  assert.equal(ui.codigoCambia('780 123', '780123'), true);
  assert.equal(ui.codigoCambia(' 780123 ', '780123'), false);
  assert.equal(ui.codigoCambia('ABC', 'ABC'), false);
  assert.equal(ui.codigoCambia('LEC780123', '780123', 'LEC'), false);
  assert.equal(ui.codigoCambia('lec780123', '780123', 'LEC'), false);
  assert.equal(ui.codigoCambia('LEC780-123', '780123', 'LEC'), true);
  assert.equal(ui.codigoCambia('', ''), false);
});

test('camposFaltantes: un 0 vale, un vacío no', () => {
  const completo = { codigo_barras: '1', descripcion: 'x', costo: 0, ganancia: 0, precio_venta: 0, departamento: 'd' };
  assert.deepEqual(ui.camposFaltantes(completo), []);
  assert.deepEqual(ui.camposFaltantes({ ...completo, descripcion: '', costo: null }).map((c) => c.id), ['product-name', 'product-costo']);
});

test('coincide: compara código, descripción y precio', () => {
  const payload = { codigo_barras: '1', descripcion: 'Pan', precio_venta: 100 };
  assert.equal(ui.coincide({ codigo_barras: '1', descripcion: 'Pan', precio_venta: '100.00' }, payload), true);
  assert.equal(ui.coincide({ codigo_barras: '01', descripcion: 'Pan', precio_venta: 100 }, payload), false);
  assert.equal(ui.coincide({ codigo_barras: '1', descripcion: 'Leche', precio_venta: 100 }, payload), false);
  assert.equal(ui.coincide({ codigo_barras: '1', descripcion: 'Pan', precio_venta: 101 }, payload), false);
  assert.equal(ui.coincide({ codigo_barras: '1', descripcion: 'Pan', precio_venta: null }, { ...payload, precio_venta: 0 }), false);
});

test('clasificarRespuesta: solo es guardado con la respuesta del contrato', () => {
  assert.equal(ui.clasificarRespuesta(null), 'dudoso');
  assert.equal(ui.clasificarRespuesta({ ok: true, status: 201, data: { message: 'ok' } }), 'guardado');
  assert.equal(ui.clasificarRespuesta({ ok: true, status: 200, data: null }), 'dudoso');
  assert.equal(ui.clasificarRespuesta({ ok: false, status: 400, data: {} }), 'rechazado');
  assert.equal(ui.clasificarRespuesta({ ok: false, status: 500, data: {} }), 'error');
  assert.equal(ui.clasificarRespuesta({ ok: false, status: 502, data: null }), 'dudoso');
});

test('pedirConLimite: corta aunque el pedido nunca responda, y la señal queda abortada', async () => {
  let signal;
  await assert.rejects(ui.pedirConLimite((_url, init) => { signal = init.signal; return new Promise(() => {}); }, '/x', {}, 5), /agotado/);
  assert.equal(signal.aborted, true);
});

test('crearFiltroEnterLector: descarta el Enter pegado a otras teclas y el repetido', () => {
  let now = 1000;
  const esLector = ui.crearFiltroEnterLector(() => now);
  assert.equal(esLector({ key: 'Enter' }), false);
  assert.equal(esLector({ key: 'Enter', repeat: true }), true);
  esLector({ key: '7' });
  now += 5;
  assert.equal(esLector({ key: 'Enter' }), true);
  now += 1000;
  assert.equal(esLector({ key: 'Enter' }), false);
});

test('red: mmSinAviso calla solo el aviso de ese pedido y no lo reintenta', async () => {
  const fallar = async (init) => {
    let llamadas = 0;
    let avisos = 0;
    const nodo = () => ({ classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {} });
    const win = {
      fetch: async () => { llamadas += 1; throw new TypeError('Failed to fetch'); },
      navigator: { onLine: true },
      setTimeout: () => 0,
      clearTimeout() {},
      document: { body: nodo(), head: nodo(), getElementById: () => null, createElement: () => { avisos += 1; return nodo(); } },
    };
    net.installFetchRetry(win);
    await assert.rejects(win.fetch('/api/productos', init));
    return [llamadas, avisos > 0];
  };
  assert.deepEqual(await fallar({ method: 'POST', mmSinAviso: true }), [1, false]);
  assert.deepEqual(await fallar({ method: 'POST' }), [1, true]);
});

test('producto_nuevo.js se carga antes que scripts.js, y ya no queda el aviso viejo', () => {
  const footer = read('layout/footer.php');
  assert.ok(footer.indexOf('js/producto_nuevo.js') > -1);
  assert.ok(footer.indexOf('js/producto_nuevo.js') < footer.indexOf('js/scripts.js'));
  const version = read('js/scripts.js').match(/FRONTEND_BUILD_VERSION = '(\w+)'/)[1];
  for (const file of ['layout/footer.php', 'index.php', 'popup/licencia.php']) {
    assert.ok(read(file).includes(`js/scripts.js?v=${version}`), file);
  }
  assert.doesNotMatch(read('js/scripts.js') + read('content/productos.php'), /product-add-feedback/);
});

// --- Flujo real de scripts.js ----------------------------------------------------------------------

const FUNCIONES = ['normalizeText', 'toDecimalOrNull', 'toPositiveIntOrNull', 'normalizeBarcodeByScannerSettings',
  'calculateSalePriceFromCost', 'updateSalePriceByMargin', 'isProductAddPricingEdited', 'applyDefaultProfitToProductForms',
  'loadDepartmentOptions', 'clearProductAddForm', 'cancelProductOperation', 'hideAllSections',
  'resolveProductAddCode', 'settleProductAddCode', 'focusProductAddField', 'hideProductCodeChange', 'showProductCodeChange',
  'acceptProductCodeChange', 'correctProductCodeChange', 'setupProductAddForm', 'handleExistingProductCodeOnAdd',
  'showExistingProductDialog', 'clearProductAddInvalidMarks', 'markProductAddProblems', 'setProductAddSaving',
  'isProductAddVisible', 'lookupProductByCode', 'sendNewProduct', 'readProductAddPayload', 'addProduct', 'finishProductAdd',
  'setupAddProductCodeGuard'];

const tick = async (n = 12) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const html = (status) => ({ ok: status >= 200 && status < 300, status, json: async () => { throw new SyntaxError('no JSON'); } });
const corte = () => { throw new TypeError('Failed to fetch'); };

function pantalla(t, { scanner = {}, confirmar = async () => false } = {}) {
  const ids = new Map();
  const doc = { activeElement: null };
  class Nodo {
    constructor(tag = 'div', id = '') {
      this.tagName = tag.toUpperCase();
      this.type = tag === 'input' ? 'text' : '';
      this.attrs = {};
      this.children = [];
      this.listeners = {};
      this.clases = new Set();
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.propio = '';
      this.validity = { badInput: false };
      this.classList = {
        add: (c) => this.clases.add(c),
        remove: (c) => this.clases.delete(c),
        contains: (c) => this.clases.has(c),
      };
      if (id) this.id = id;
    }
    set id(v) { this._id = v; ids.set(v, this); }
    get id() { return this._id || ''; }
    get textContent() { return this.propio + this.children.map((c) => c.textContent).join('|'); }
    set textContent(v) { this.propio = String(v); this.children = []; }
    setAttribute(k, v) { this.attrs[k] = v; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    removeAttribute(k) { delete this.attrs[k]; }
    appendChild(n) { this.children.push(n); return n; }
    remove() { if (ids.get(this.id) === this) ids.delete(this.id); }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    emit(type, extra = {}) {
      const event = { type, target: this, key: '', repeat: false, preventDefault() {}, stopPropagation() {}, ...extra };
      const zona = ids.get('add');
      return Promise.all([...(this.listeners[type] || []), ...(zona && zona !== this ? zona.listeners[type] || [] : [])].map((fn) => fn(event)));
    }
    click() { if (!this.disabled) { if (this.onclick) this.onclick(); this.emit('click'); } }
    focus() { doc.activeElement = this; }
    select() { this.seleccionado = true; }
    scrollIntoView() { this.alaVista = true; }
    closest() { return null; }
    contains(n) { return n === this; }
    querySelectorAll() { return []; }
  }
  Object.assign(doc, {
    body: new Nodo('body'),
    createElement: (tag) => new Nodo(tag),
    getElementById: (id) => ids.get(id) || null,
    querySelector: () => ids.get('radio-unidad'),
  });
  ['add', 'product-code-change', 'product-code-change-text'].forEach((id) => new Nodo('div', id));
  ['product-code', 'product-name', 'radio-unidad', 'product-costo', 'product-ganancia', 'product-price', 'product-use-inventory',
    'product-quantity', 'product-quantity-min', 'product-quantity-max', 'product-tax-exempt'].forEach((id) => new Nodo('input', id));
  ['product-department-add', 'product-supplier'].forEach((id) => new Nodo('select', id));
  ['product-add-save-btn', 'product-code-change-accept', 'product-code-change-correct'].forEach((id) => new Nodo('button', id));
  ids.get('product-code-change').classList.add('hidden');
  ids.get('radio-unidad').value = 'unidad';
  ids.get('radio-unidad').checked = true;

  // El módulo guarda el estado del aviso: una copia limpia por prueba.
  delete require.cache[UI_PATH];
  const modulo = require(UI_PATH);
  t.after(() => modulo.quitarAviso(doc));

  const red = { posts: [], consultas: [], inits: [], post: async () => json(201, { message: 'ok' }), consulta: async () => json(200, { found: false }) };
  const dialogos = [];
  const llamadas = { catalogo: 0 };
  const window = {
    MinimarketProductoNuevo: modulo,
    appConfirm: (mensaje) => { dialogos.push(mensaje); return confirmar(); },
  };
  const globales = {
    window,
    document: doc,
    API_URL: '/',
    console: { ...console, error() {} },
    withAuthHeaders: (h = {}) => h,
    fetch: async (url, init = {}) => {
      if (init.method === 'POST') { red.posts.push(JSON.parse(init.body)); return red.post(url, init); }
      if (url.includes('api/departamentos')) return red.departamentos();
      red.inits.push(init);
      red.consultas.push(decodeURIComponent(url.split('/').pop()));
      return red.consulta(url, init);
    },
    scannerRuntimeSettings: { scanner_prefix_to_strip: '', scanner_prefix_trim: true, scanner_only_numeric: true, ...scanner },
    getConfiguredDefaultProfitPercent: () => 30,
    syncAddInventoryFieldsState() {},
    clearProductModifyForm() {},
    invalidatePromotionProductsCache() {},
    loadCatalogTable: async () => { llamadas.catalogo += 1; throw new Error('catálogo caído'); },
    redirectToInventoryForExistingProduct: async () => {},
    redirectToModifyForExistingProduct: async () => {},
    escapeHtml: String,
    selectedProductForModify: null,
  };
  const source = read('js/scripts.js');
  const funcion = (n) => [...source.matchAll(new RegExp(`^(?:async )?function ${n}\\([\\s\\S]*?^}`, 'gm'))].pop()[0];
  const code = [
    source.match(/^const productAddState = \{[\s\S]*?^\};/m)[0],
    source.match(/^const PRODUCT_ADD_NUMBER_FIELDS = \[[\s\S]*?^\];/m)[0],
    "let productAddDefaultProfit = '';",
    ...FUNCIONES.map(funcion),
  ].join('\n');
  const api = new Function(...Object.keys(globales), `${code}\nreturn { productAddState, ${FUNCIONES.join(', ')} };`)(...Object.values(globales));
  api.setupProductAddForm();
  api.setupAddProductCodeGuard();

  const $ = (id) => ids.get(id);
  const p = {
    api, ui: modulo, red, dialogos, llamadas, doc, $,
    escribir(id, value) { $(id).value = value; return $(id).emit('input'); },
    llenar(codigo = '9071001', nombre = 'Pan', costo = '100') {
      p.escribir('product-code', codigo);
      p.escribir('product-name', nombre);
      p.escribir('product-costo', costo);
      p.escribir('product-ganancia', '30');
      p.escribir('product-price', '130');
      $('product-department-add').value = 'Abarrotes';
    },
    aviso: () => $('product-add-notice')?.textContent || '',
    enter: (id, extra = {}) => $(id).emit('keydown', { key: 'Enter', ...extra }),
  };
  $('product-add-save-btn').onclick = () => { p.ultimo = api.addProduct(); };
  return p;
}

function pendiente() {
  let responder;
  const promesa = new Promise((resolve) => { responder = resolve; });
  return { promesa, responder };
}

test('éxito: aviso con nombre y código, formulario limpio, foco en el código; al escribir desaparece', async (t) => {
  const p = pantalla(t);
  p.llenar();
  await p.api.addProduct();
  assert.match(p.aviso(), /Producto guardado\|Pan · código 9071001/);
  assert.equal(p.$('product-add-notice').getAttribute('role'), 'status');
  assert.equal(p.$('product-name').value, '');
  await new Promise((r) => setTimeout(r, 2));
  assert.equal(p.doc.activeElement.id, 'product-code');
  assert.equal(p.$('product-add-save-btn').disabled, false);
  assert.equal(p.llamadas.catalogo, 1, 'el catálogo caído no convierte el éxito en error');
  p.escribir('product-code', '9');
  assert.equal(p.aviso(), '');
});

test('doble envío: clic, Enter y tecla repetida mandan un solo POST; el botón se bloquea desde la consulta previa', async (t) => {
  const p = pantalla(t);
  const consulta = pendiente();
  p.red.consulta = () => consulta.promesa;
  p.llenar();
  const boton = p.$('product-add-save-btn');
  await p.enter('product-add-save-btn', { repeat: true });
  assert.equal(p.red.consultas.length, 0, 'la tecla mantenida no guarda');
  boton.click();
  assert.deepEqual([boton.disabled, boton.textContent], [true, 'Guardando…']);
  p.api.addProduct();
  p.api.addProduct();
  await p.enter('product-code');
  consulta.responder(json(200, { found: false }));
  await p.ultimo;
  assert.equal(p.red.posts.length, 1);
  assert.equal(p.red.consultas.length, 1);
  assert.deepEqual(p.dialogos, []);
  assert.deepEqual([boton.disabled, boton.textContent], [false, 'Guardar']);
});

test('respuesta tardía: no borra el producto siguiente y el aviso no se va con la primera tecla', async (t) => {
  const p = pantalla(t);
  const envio = pendiente();
  p.red.post = () => envio.promesa;
  p.llenar();
  const guardando = p.api.addProduct();
  await tick();
  p.llenar('9071002', 'Leche');
  envio.responder(json(201, { message: 'ok' }));
  await guardando;
  assert.deepEqual([p.$('product-code').value, p.$('product-name').value], ['9071002', 'Leche']);
  assert.match(p.aviso(), /Producto guardado\|Pan · código 9071001\|.*todavía no se guarda/);
  p.escribir('product-name', 'Leche 1L');
  assert.match(p.aviso(), /Pan/);
});

test('respuesta tardía con error: el aviso nombra al que no se guardó; Limpiar mientras guarda no confunde', async (t) => {
  const p = pantalla(t);
  const envio = pendiente();
  p.red.post = () => envio.promesa;
  p.llenar();
  const guardando = p.api.addProduct();
  await tick();
  p.llenar('9071002', 'Leche');
  envio.responder(json(400, { message: 'Departamento no valido' }));
  await guardando;
  assert.match(p.aviso(), /NO se guardó\|Pan · código 9071001\|Departamento no valido/);
  assert.equal(p.$('product-name').value, 'Leche');

  p.red.post = async () => json(201, { message: 'ok' });
  const otro = p.api.addProduct();
  p.api.clearProductAddForm();
  await otro;
  assert.match(p.aviso(), /Producto guardado\|Leche/);
  assert.doesNotMatch(p.aviso(), /todavía no se guarda/);
});

test('corte durante el envío: no se reintenta y se comprueba si quedó', async (t) => {
  const casos = [
    [{ codigo_barras: '9071001', descripcion: 'Pan', precio_venta: 130 }, /Producto guardado\|Pan.*se comprobó/, ''],
    [{ codigo_barras: '9071001', descripcion: 'Otro', precio_venta: 130 }, /NO se guardó\|Pan.*ya está registrado como «Otro»/, 'Pan'],
    [null, /^No se sabe si quedó guardado\|Pan.*Catálogo/, 'Pan'],
  ];
  for (const [producto, esperado, nombreFinal] of casos) {
    const p = pantalla(t);
    p.llenar();
    p.red.post = async () => {
      p.red.consulta = async () => json(200, producto ? { found: true, product: producto } : { found: false });
      return corte();
    };
    await p.api.addProduct();
    assert.equal(p.red.posts.length, 1);
    assert.match(p.aviso(), esperado);
    assert.equal(p.$('product-name').value, nombreFinal);
    assert.equal(p.$('product-add-save-btn').disabled, false);
  }
});

test('no se sabe si quedó: al guardar de nuevo, si ya estaba, lo dice sin mandar otro POST', async (t) => {
  const p = pantalla(t);
  p.llenar();
  p.red.post = async () => { p.red.consulta = async () => corte(); return corte(); };
  await p.api.addProduct();
  assert.match(p.aviso(), /No se sabe/);
  p.red.consulta = async () => json(200, { found: true, product: { codigo_barras: '9071001', descripcion: 'Pan', precio_venta: 130 } });
  await p.api.addProduct();
  assert.match(p.aviso(), /Producto guardado\|Pan/);
  assert.equal(p.red.posts.length, 1);
  assert.deepEqual(p.dialogos, []);
});

const PAN = { codigo_barras: '9071001', descripcion: 'Pan', precio_venta: 130 };
async function envioDudoso(t, opciones) {
  const p = pantalla(t, opciones);
  p.llenar();
  p.red.post = async () => { p.red.consulta = async () => corte(); return corte(); };
  await p.api.addProduct();
  assert.match(p.aviso(), /^No se sabe si quedó guardado/);
  return p;
}

test('tres intentos: dudoso, sin respuesta sobre el código, encontrado = guardado con 1 POST', async (t) => {
  const casos = [
    [async () => corte(), /No hay conexión/],
    [async () => json(401, { code: 'TOKEN_INVALID' }), /sesión venció/],
    [async () => json(403, { code: 'AUTORIZACION_VENCIDA' }), /autorización del administrador venció/],
  ];
  for (const [consulta, motivo] of casos) {
    const p = await envioDudoso(t);
    p.red.consulta = consulta;
    await p.api.addProduct();
    assert.match(p.aviso(), /^No se sabe si quedó guardado\|Pan/);
    assert.match(p.aviso(), motivo);
    assert.doesNotMatch(p.aviso(), /NO se guardó/);
    p.escribir('product-name', '');
    await p.api.addProduct();
    assert.match(p.aviso(), /^Esto no se envió.*Falta: descripción.*pudo quedar guardado/);
    p.escribir('product-name', 'Pan');
    p.red.consulta = async () => json(200, { found: true, product: PAN });
    await p.api.addProduct();
    assert.match(p.aviso(), /^Producto guardado\|Pan/);
    assert.equal(p.red.posts.length, 1);
    assert.deepEqual(p.dialogos, []);
  }
});

test('dudoso y luego rechazo del envío con la consulta caída: sigue sin saberse', async (t) => {
  for (const [respuesta, motivo] of [
    [json(403, { code: 'SIN_PERMISO' }), /no tiene permiso/],
    [json(500, {}), /tuvo un error/],
    [html(502), /tuvo un error/],
    [json(409, { code: 'PRODUCT_CODE_EXISTS' }), /ya está registrado, pero no se pudo comprobar/],
  ]) {
    const p = await envioDudoso(t);
    p.red.consulta = async () => json(500, {});
    p.red.post = async () => respuesta;
    await p.api.addProduct();
    assert.match(p.aviso(), /^No se sabe si quedó guardado/);
    assert.match(p.aviso(), motivo);
    p.red.consulta = async () => json(200, { found: true, product: PAN });
    await p.api.addProduct();
    assert.match(p.aviso(), /^Producto guardado/);
  }
});

test('dudoso y se corrige el precio: el aviso no miente sobre el envío anterior', async (t) => {
  const p = await envioDudoso(t);
  p.escribir('product-price', '150');
  await p.api.addProduct();
  assert.match(p.aviso(), /^No se sabe si quedó guardado.*Lo que corregiste no se guardó, pero el envío anterior pudo quedar/);
  p.red.consulta = async () => json(500, {});
  p.red.post = async () => corte();
  await p.api.addProduct();
  p.red.consulta = async () => json(200, { found: true, product: PAN });
  p.escribir('product-price', '160');
  await p.api.addProduct();
  assert.match(p.aviso(), /^Ya había quedado guardado\|Pan.*envío anterior.*cámbialo en Modificar/);
  assert.equal(p.dialogos.length, 1);
  assert.equal(p.$('product-price').value, '160');

  const otro = await envioDudoso(t);
  otro.red.consulta = async () => json(200, { found: true, product: { ...PAN, descripcion: 'Leche' } });
  await otro.api.addProduct();
  assert.match(otro.aviso(), /^NO se guardó.*«Leche»/);
});

test('prefijo sin pasar por Enter: Guardar pregunta y no envía otro código en silencio', async (t) => {
  const p = pantalla(t, { scanner: { scanner_prefix_to_strip: '9' } });
  p.llenar('99071005');
  await p.enter('product-code');
  assert.equal(p.$('product-code').value, '9071005');
  p.escribir('product-code', '9071006');
  await p.api.addProduct();
  assert.equal(p.red.posts.length, 0);
  assert.equal(p.$('product-code').value, '9071006');
  assert.match(p.$('product-code-change-text').textContent, /Escribiste 9071006\. Quedará como 071006/);
});

test('ir a Modificar quita el aviso de código repetido; cancelar lo deja', async (t) => {
  for (const acepta of [true, false]) {
    const p = pantalla(t, { confirmar: async () => acepta });
    p.llenar();
    p.red.consulta = async () => json(200, { found: true, product: { ...PAN, descripcion: 'Otro' } });
    await p.api.addProduct();
    assert.equal(p.dialogos.length, 1);
    if (acepta) assert.equal(p.aviso(), '');
    else assert.match(p.aviso(), /^NO se guardó/);
  }
});

test('Enter con la red colgada: se corta, avanza al nombre y el Enter siguiente vuelve a consultar', async (t) => {
  const p = pantalla(t);
  p.ui.LIMITE_ENTER_MS = 10;
  p.red.consulta = () => new Promise(() => {});
  p.escribir('product-code', '9071007');
  p.$('product-code').focus();
  await p.enter('product-code');
  assert.equal(p.doc.activeElement.id, 'product-name');
  p.$('product-code').focus();
  await p.enter('product-code');
  assert.equal(p.red.consultas.length, 2);
  assert.equal(p.red.inits.at(-1).mmSinAviso, false, 'mantiene los avisos comunes de red');
});

test('código o descripción demasiado largos: motivo claro, campo en rojo y nada cortado ni enviado', async (t) => {
  const p = pantalla(t);
  const largo = '9'.repeat(81);
  p.llenar(largo, 'x'.repeat(256));
  await p.api.addProduct();
  assert.match(p.aviso(), /El código tiene 81 caracteres y el máximo es 80\. La descripción tiene 256 caracteres y el máximo es 255\./);
  assert.equal(p.doc.activeElement.id, 'product-code');
  assert.equal(p.$('product-name').getAttribute('aria-invalid'), 'true');
  assert.equal(p.$('product-code').value, largo);
  assert.deepEqual([p.red.consultas.length, p.red.posts.length], [0, 0]);
  p.llenar('9'.repeat(80), 'x'.repeat(255));
  await p.api.addProduct();
  assert.equal(p.red.posts.length, 1);
});

test('sin conexión antes de enviar: NO se guardó y no se manda el POST', async (t) => {
  const p = pantalla(t);
  p.llenar();
  p.red.consulta = async () => corte();
  await p.api.addProduct();
  assert.equal(p.red.posts.length, 0);
  assert.match(p.aviso(), /NO se guardó\|Pan.*No hay conexión/);
  assert.equal(p.$('product-add-notice').getAttribute('role'), 'alert');
});

test('respuestas de error: motivo entendible y los datos se conservan', async (t) => {
  const casos = [
    [json(401, { code: 'TOKEN_INVALID', message: 'Token invalido' }), /NO se guardó\|.*sesión venció/],
    [json(403, { code: 'SIN_PERMISO', message: 'x' }), /NO se guardó\|.*no tiene permiso para crear productos/],
    [json(403, { code: 'SIN_CAJA_SIN_PERMISO', message: 'x' }), /NO se guardó\|.*Pídelo a un administrador/],
    [json(403, { code: 'AUTORIZACION_VENCIDA', message: 'x' }), /NO se guardó\|.*autorización del administrador venció/],
    [json(400, { message: 'No se permiten valores negativos' }), /NO se guardó\|.*No se permiten valores negativos/],
    [json(500, { message: 'Error interno del servidor' }), /NO se guardó\|.*El sistema tuvo un error/],
    [html(500), /NO se guardó\|.*El sistema tuvo un error/],
    [html(502), /^No se sabe si quedó guardado/],
    [html(200), /^No se sabe si quedó guardado/],
  ];
  for (const [respuesta, esperado] of casos) {
    const p = pantalla(t);
    p.llenar();
    p.red.post = async () => respuesta;
    await p.api.addProduct();
    assert.match(p.aviso(), esperado);
    assert.doesNotMatch(p.aviso(), /Token/);
    assert.deepEqual([p.$('product-code').value, p.$('product-name').value, p.$('product-price').value], ['9071001', 'Pan', '130']);
    assert.equal(p.api.productAddState.saving, false);
    p.escribir('product-name', 'Pan x');
    assert.notEqual(p.aviso(), '', 'el error se queda hasta cerrarlo, volver a guardar o Limpiar');
    p.api.clearProductAddForm();
    assert.equal(p.aviso(), '');
  }
});

test('código repetido: aviso más diálogo, y el diálogo abierto no deja tomado el candado', async (t) => {
  const p = pantalla(t, { confirmar: () => new Promise(() => {}) });
  p.llenar();
  p.red.post = async () => {
    p.red.consulta = async () => json(200, { found: true, product: { codigo_barras: '9071001', descripcion: 'Otro', precio_venta: 1 } });
    return json(409, { code: 'PRODUCT_CODE_EXISTS' });
  };
  p.api.addProduct();
  await tick();
  assert.match(p.aviso(), /NO se guardó\|Pan.*ya está registrado como «Otro»/);
  assert.equal(p.dialogos.length, 1);
  assert.deepEqual([p.api.productAddState.saving, p.$('product-add-save-btn').disabled], [false, false]);
  assert.equal(p.$('product-name').value, 'Pan');
});

test('409 por el envío que repitió el navegador: si es el mismo producto, quedó guardado', async (t) => {
  const p = pantalla(t);
  p.llenar();
  p.red.post = async () => {
    p.red.consulta = async () => json(200, { found: true, product: { codigo_barras: '9071001', descripcion: 'Pan', precio_venta: 130 } });
    return json(409, { code: 'PRODUCT_CODE_EXISTS' });
  };
  await p.api.addProduct();
  assert.match(p.aviso(), /Producto guardado\|Pan.*se comprobó/);
  assert.deepEqual(p.dialogos, []);
});

test('dato faltante: marcado, a la vista y con el foco en el primero; no se consulta ni se envía', async (t) => {
  const p = pantalla(t);
  p.llenar();
  p.escribir('product-name', '');
  p.escribir('product-costo', '');
  p.escribir('product-ganancia', '');
  await p.api.addProduct();
  assert.match(p.aviso(), /NO se guardó\|.*Falta: descripción, costo\./);
  assert.equal(p.doc.activeElement.id, 'product-name');
  assert.equal(p.$('product-name').alaVista, true);
  assert.equal(p.$('product-name').getAttribute('aria-invalid'), 'true');
  assert.equal(p.$('product-ganancia').getAttribute('aria-invalid'), null, 'ganancia vacía vale 0');
  assert.deepEqual([p.red.consultas.length, p.red.posts.length], [0, 0]);
  p.escribir('product-name', 'Pan');
  assert.equal(p.$('product-name').getAttribute('aria-invalid'), null);
  assert.equal(p.$('product-costo').getAttribute('aria-invalid'), 'true');
  p.$('product-costo').value = '100';
  p.$('product-ganancia').validity.badInput = true;
  await p.api.addProduct();
  assert.match(p.aviso(), /No es un número válido: ganancia/);
  assert.equal(p.red.posts.length, 0);
});

test('código que cambia al guardar: pregunta, no reescribe ni envía hasta aceptar', async (t) => {
  const p = pantalla(t);
  p.llenar('ABC9071003');
  await p.api.addProduct();
  assert.equal(p.red.posts.length, 0);
  assert.equal(p.$('product-code').value, 'ABC9071003');
  assert.equal(p.$('product-code-change-text').textContent, 'Escribiste ABC9071003. Quedará como 9071003 y con ese código se vende.');
  assert.equal(p.doc.activeElement.id, 'product-code');
  await p.enter('product-code');
  assert.equal(p.$('product-code').value, 'ABC9071003', 'el Enter del lector no acepta');
  await p.api.addProduct();
  await p.api.acceptProductCodeChange();
  assert.deepEqual(p.red.posts.map((b) => b.codigo_barras), ['9071003']);
  assert.match(p.aviso(), /Producto guardado\|Pan · código 9071003/);
  p.llenar('ABC9071003');
  await p.api.addProduct();
  assert.equal(p.red.posts.length, 1, 'la aceptación vale una vez: se vuelve a preguntar');
});

test('código que cambia con Enter: corregir devuelve el foco con lo escrito; usarlo sigue al nombre', async (t) => {
  const p = pantalla(t);
  p.escribir('product-code', '9071-004');
  await p.enter('product-code');
  assert.equal(p.$('product-code-change').classList.contains('hidden'), false);
  p.api.correctProductCodeChange();
  assert.deepEqual([p.doc.activeElement.id, p.$('product-code').value], ['product-code', '9071-004']);
  assert.equal(p.$('product-code-change').classList.contains('hidden'), true);
  await p.enter('product-code');
  await p.api.acceptProductCodeChange();
  assert.deepEqual([p.doc.activeElement.id, p.$('product-code').value], ['product-name', '9071004']);
});

test('prefijo del lector: no pregunta, deja el código final a la vista y no lo quita dos veces', async (t) => {
  const p = pantalla(t, { scanner: { scanner_prefix_to_strip: '9' } });
  p.llenar('99071005');
  await p.enter('product-code');
  assert.equal(p.$('product-code').value, '9071005');
  await p.api.addProduct();
  assert.equal(p.red.posts[0].codigo_barras, '9071005');
});

test('Enter con red lenta: una respuesta vieja no avisa «ya registrado» ni mueve el foco', async (t) => {
  const p = pantalla(t);
  const lenta = pendiente();
  p.red.consulta = () => lenta.promesa;
  p.llenar();
  p.$('product-code').focus();
  const enter = p.enter('product-code');
  p.red.consulta = async () => json(200, { found: false });
  await p.api.addProduct();
  lenta.responder(json(200, { found: true, product: { codigo_barras: '9071001', descripcion: 'Pan', precio_venta: 130 } }));
  await enter;
  assert.deepEqual(p.dialogos, []);

  const p2 = pantalla(t);
  const otra = pendiente();
  p2.red.consulta = () => otra.promesa;
  p2.escribir('product-code', '9071006');
  p2.$('product-code').focus();
  const enter2 = p2.enter('product-code');
  p2.$('product-costo').focus();
  otra.responder(json(200, { found: false }));
  await enter2;
  assert.equal(p2.doc.activeElement.id, 'product-costo');
});

test('volver a «Nuevo» después de reautorizar conserva ganancia, precio y departamento', async (t) => {
  const p = pantalla(t);
  p.api.applyDefaultProfitToProductForms();
  assert.equal(p.$('product-ganancia').value, '30');
  p.llenar();
  p.escribir('product-ganancia', '50');
  p.escribir('product-price', '150');
  p.api.applyDefaultProfitToProductForms();
  assert.deepEqual([p.$('product-ganancia').value, p.$('product-price').value], ['50', '150']);
  p.$('product-department-add').value = 'Bebidas';
  p.red.departamentos = async () => json(403, { code: 'AUTORIZACION_VENCIDA' });
  await p.api.loadDepartmentOptions('product-department-add');
  assert.equal(p.$('product-department-add').value, 'Bebidas');
  p.red.departamentos = async () => json(200, [{ nombre: 'Abarrotes' }, { nombre: 'Bebidas' }]);
  await p.api.loadDepartmentOptions('product-department-add');
  assert.match(p.$('product-department-add').innerHTML, /value="Bebidas" selected/);
});

test('el nombre del producto se muestra como texto, nunca como HTML', () => {
  assert.doesNotMatch(read('js/producto_nuevo.js'), /innerHTML|insertAdjacentHTML/);
});
