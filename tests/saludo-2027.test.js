const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { debeMostrar, accionTecla, sobraTrasCerrar, clave, iniciar } = require('../js/saludo_2027.js');

function memoria(datos = {}) {
  const mapa = new Map(Object.entries(datos));
  return {
    getItem: (k) => (mapa.has(k) ? mapa.get(k) : null),
    setItem: (k, v) => mapa.set(k, String(v)),
    removeItem: (k) => mapa.delete(k),
  };
}
const EN_FECHA = new Date(2027, 0, 5, 9).getTime();

test('se muestra una vez por usuario, aunque compartan equipo', () => {
  const storage = memoria({ id_user: '7' });
  assert.equal(debeMostrar(storage, EN_FECHA), true);
  storage.setItem(clave('7'), '1');
  assert.equal(debeMostrar(storage, EN_FECHA), false);
  storage.setItem('id_user', '8');
  assert.equal(debeMostrar(storage, EN_FECHA), true);
});

test('solo entre el 1 y el 31 de enero de 2027, y con sesion', () => {
  const storage = memoria({ id_user: '7' });
  assert.equal(debeMostrar(storage, new Date(2026, 11, 31, 23, 59).getTime()), false);
  assert.equal(debeMostrar(storage, new Date(2027, 0, 1).getTime()), true);
  assert.equal(debeMostrar(storage, new Date(2027, 0, 31, 23, 59).getTime()), true);
  assert.equal(debeMostrar(storage, new Date(2027, 1, 1).getTime()), false);
  assert.equal(debeMostrar(memoria(), EN_FECHA), false);
});

test('Enter y Escape cierran; el lector, la repeticion y el Enter del login no', () => {
  const estado = { abierto: 1000, ultimaLetra: 0 };
  assert.equal(accionTecla({ key: 'Enter', ahora: 5000 }, estado), 'cerrar');
  assert.equal(accionTecla({ key: 'Escape', ahora: 5000 }, estado), 'cerrar');
  assert.equal(accionTecla({ key: 'Enter', ahora: 1200 }, estado), 'ignorar');
  assert.equal(accionTecla({ key: 'Enter', repeat: true, ahora: 5000 }, estado), 'ignorar');
  assert.equal(accionTecla({ key: 'Enter', ahora: 5000 }, { abierto: 1000, ultimaLetra: 4990 }), 'ignorar');
  assert.equal(accionTecla({ key: 'F12', ahora: 5000 }, estado), 'ignorar');
  assert.equal(accionTecla({ key: 'F5', ahora: 5000 }, estado), 'navegador');
});

test('tras cerrar, un doble Enter o un Enter apretado no llega a la apertura de turno', () => {
  assert.equal(sobraTrasCerrar({ key: 'Enter', ahora: 5200 }, 5000), true);
  assert.equal(sobraTrasCerrar({ key: 'Enter', repeat: true, ahora: 9000 }, 5000), true);
  assert.equal(sobraTrasCerrar({ key: 'Enter', ahora: 5500 }, 5000), false);
  assert.equal(sobraTrasCerrar({ key: '7', ahora: 5100 }, 5000), false);
});

test('si el equipo no deja guardar, no llega a mostrarse', () => {
  const storage = memoria({ id_user: '7' });
  storage.setItem = () => { throw new Error('lleno'); };
  const document = { createElement: () => assert.fail('no debe dibujar nada') };
  const ahora = Date.now;
  Date.now = () => EN_FECHA;
  try {
    assert.throws(() => iniciar({ document, localStorage: storage }), /lleno/);
  } finally {
    Date.now = ahora;
  }
});

test('home carga el saludo antes que los atajos de venta', () => {
  const footer = fs.readFileSync(path.join(__dirname, '..', 'layout', 'footer.php'), 'utf8');
  assert.ok(footer.indexOf('saludo_2027.js') >= 0);
  assert.ok(footer.indexOf('saludo_2027.js') < footer.indexOf('js/scripts.js'));
});
