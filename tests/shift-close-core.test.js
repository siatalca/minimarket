const test = require('node:test');
const assert = require('node:assert/strict');

const { closeShiftCore } = require('../server/shift_close_core');

function fakeDb({ cajaId, shiftId, ownerId, salesTotal, transactions, cash, card, movements, transfer = 0, cutMode = 'sin_ajuste' }) {
  const updates = [];
  return {
    updates,
    async query(sql, params) {
      if (sql.includes('FROM corte_caja') && sql.includes("estado = 'abierto'")) {
        assert.equal(params[0], cajaId);
        assert.equal(params[1], ownerId);
        return [[{ id_corte: shiftId, estado: 'abierto', monto_inicial: 100, hora_apertura: '2026-10-07 08:00:00' }]];
      }
      if (sql.includes('COUNT(*) AS transacciones')) return [[{ transacciones: transactions, total: salesTotal }]];
      if (sql.startsWith('SELECT') && sql.includes('total_efectivo')) {
        assert.match(sql, /'transferencia' THEN .+ AS total_transferencia/);
        return [[{ total_efectivo: cash, total_tarjeta: card, total_transferencia: transfer }]];
      }
      if (sql.startsWith('SELECT') && sql.includes('total_mixto')) return [[{ total_mixto: 0 }]];
      if (sql.includes('FROM cash_movements')) return [movements];
      if (sql.includes('FROM personalization_settings')) return [[{ cut_mode: cutMode }]];
      if (sql.startsWith('UPDATE corte_caja') || sql.startsWith('UPDATE user_auth_sessions')) {
        updates.push({ sql, params });
        return [{ affectedRows: 1 }];
      }
      throw new Error(`SQL inesperado: ${sql}`);
    },
  };
}

for (const fixture of [
  { cajaId: 2, shiftId: 202, ownerId: 22, salesTotal: 100, transactions: 2, cash: 60, card: 40,
    movements: [{ tipo: 'entrada', metodo: 'efectivo', total: 20 }, { tipo: 'salida', metodo: 'efectivo', total: 10 }] },
  { cajaId: 8, shiftId: 808, ownerId: 28, salesTotal: 0, transactions: 0, cash: 0, card: 0,
    movements: [{ tipo: 'entrada', metodo: 'efectivo', total: 20 }, { tipo: 'salida', metodo: 'efectivo', total: 10 }] },
]) {
  test(`cierre compartido calcula caja ${fixture.cajaId} con ventas=${fixture.transactions}`, async () => {
    const database = fakeDb(fixture);
    const result = await closeShiftCore({
      database,
      cajaId: fixture.cajaId,
      cajeroId: fixture.ownerId,
      expectedShiftId: fixture.shiftId,
      montoDeclaradoInput: 0,
      montoDeclaradoTarjetaInput: 0,
      observaciones: null,
      auditNote: 'Cierre administrativo por admin_sia',
      sql: {
        cashAmount: () => '0', cardAmount: () => '0', mixedCondition: () => '1=0',
      },
    });
    assert.equal(result.id_corte, fixture.shiftId);
    assert.equal(result.total_ventas, fixture.salesTotal);
    assert.equal(result.transacciones, fixture.transactions);
    assert.equal(result.efectivo_esperado, 100 + fixture.cash + 20 - 10);
    assert.equal(database.updates.length, 2);
  });
}

for (const cutMode of ['ajuste_auto', 'sin_ajuste']) {
  test(`las ventas por transferencia no generan diferencia de tarjeta (${cutMode})`, async () => {
    const database = fakeDb({ cajaId: 1, shiftId: 9, ownerId: 3, salesTotal: 100, transactions: 3, cash: 50, card: 50, transfer: 20,
      movements: [], cutMode });
    const result = await closeShiftCore({
      database, cajaId: 1, cajeroId: 3, montoDeclaradoInput: 150, montoDeclaradoTarjetaInput: 30,
      sql: { cashAmount: () => '0', cardAmount: () => '0', mixedCondition: () => '1=0' },
    });
    assert.equal(result.diferencia_efectivo, 0);
    assert.equal(result.diferencia_tarjeta, 0);
    assert.equal(result.monto_declarado_tarjeta, 30);
    assert.equal(result.total_tarjeta, 50, 'el total guardado conserva su significado');
    assert.equal(database.updates[0].params[3], 0);
    assert.match(result.receipt_text, /^Tarjeta: 30$/m);
    assert.match(result.receipt_text, /^Transferencia: 20$/m);
  });
}
