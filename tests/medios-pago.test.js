'use strict';

// Dolares, cheque y vale se retiraron como medios de pago: no se ofrecen, no se configuran y el servidor los rechaza.
// Las ventas antiguas con esos medios se siguen leyendo y totalizando.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const server = read('server/server.js');

function route(signature) {
  const start = server.indexOf(signature);
  assert.ok(start >= 0, `falta ${signature}`);
  const end = server.indexOf('\napp.', start + 1);
  return server.slice(start, end);
}

test('la caja y la edicion de ventas solo ofrecen efectivo, tarjeta, mixto y transferencia', () => {
  const html = read('content/ventas.php');
  const tabs = [...html.matchAll(/class="tab[^"]*" data-tab="(\w+)"/g)].map((m) => m[1]);
  const contents = [...html.matchAll(/<div id="(\w+)" class="tab-metodo-pago-content/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ['efectivo', 'tarjeta', 'mixto', 'transferencia']);
  assert.deepEqual(contents, tabs);
  const select = html.match(/<select id="sales-history-payment-method"[\s\S]*?<\/select>/)[0];
  assert.deepEqual([...select.matchAll(/value="(\w+)"/g)].map((m) => m[1]), tabs);
});

test('la configuracion no muestra ni envia los medios retirados', () => {
  assert.doesNotMatch(read('popup/forma-pago.php'), /usd|d[oó]lar|cheque|vales/i);
  assert.doesNotMatch(read('js/payment_settings.js'), /usd|check_enabled|voucher/);
  assert.doesNotMatch(read('js/popup.js'), /dolares|cheque|vale:/);
});

test('el servidor solo acepta los medios vigentes al vender y al editar', () => {
  assert.match(server, /ACTIVE_SALE_PAYMENT_METHODS = new Set\(\['efectivo', 'tarjeta', 'mixto', 'transferencia'\]\)/);
  assert.match(route("app.post('/api/sales',"), /!ACTIVE_SALE_PAYMENT_METHODS\.has\(paymentMethod\)/);
  assert.match(route("app.put('/api/sales/:saleId/payment'"), /!ACTIVE_SALE_PAYMENT_METHODS\.has\(methodRaw\)/);
  assert.match(route("app.post('/api/cash-movements'"), /RETIRED_PAYMENT_METHODS\.has\(metodoRaw\)/);
});

test('guardar la configuracion deja apagados los medios retirados', () => {
  const body = route("app.put('/api/payment-settings'");
  assert.match(body, /usd_enabled = 0/);
  assert.match(body, /check_enabled = 0, voucher_enabled = 0/);
  const placeholders = body.match(/UPDATE personalization_settings[\s\S]*?`/)[0].split('?').length - 1;
  const values = body.match(/`,\s*\[([\s\S]*?)\]/)[1].split(',').filter((v) => v.trim()).length;
  assert.equal(placeholders, values);
});

test('las ventas antiguas con esos medios se siguen leyendo', () => {
  assert.match(server, /CARD_LIKE_PAYMENT_METHODS = \['tarjeta', 'dolares', 'transferencia', 'cheque', 'vale'\]/);
});
