// Clave del cobro (M-071): la caja envia la misma clave mientras no sepa si la venta quedo, y el servidor
// registra una sola venta por clave aunque el envio llegue repetido (corte de red, navegador que reintenta).
// Este archivo es identico en server/ y en paquete_cliente_db/server/.
const crypto = require('crypto');

const TABLA_VENTA_CLAVES_SQL = `
    CREATE TABLE IF NOT EXISTS venta_claves (
      clave VARCHAR(64) NOT NULL PRIMARY KEY,
      venta_id INT NULL,
      huella CHAR(64) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;

function normalizarClaveVenta(value) {
  const clave = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^[a-z0-9-]{16,64}$/.test(clave) ? clave : null;
}

// Resume que se vende (sin precios de catalogo ni medio de pago), para saber si el reintento trae lo mismo.
function huellaProductos(items) {
  const lineas = items.map((item) => JSON.stringify(item.isCommon
    ? ['comun', item.desc, Number(item.qty), Number(item.unitPrice)]
    : [Number(item.id), Number(item.qty)])).sort();
  return crypto.createHash('sha256').update(lineas.join('\n')).digest('hex');
}

// Sin la tabla se sigue vendiendo como antes (sin proteccion) y queda en el registro del servidor.
function faltaTabla(error) {
  if (error?.code !== 'ER_NO_SUCH_TABLE') return false;
  console.error('Falta la tabla venta_claves: las ventas repetidas no se detectan.');
  return true;
}

// Dentro de la transaccion de la venta. Un segundo envio simultaneo espera aqui a que termine el primero.
// Devuelve 'nueva', 'repetida' o 'sin_tabla'.
async function reservarClaveVenta(connection, clave, huella) {
  try {
    await connection.query('INSERT INTO venta_claves (clave, huella) VALUES (?, ?)', [clave, huella]);
    return 'nueva';
  } catch (error) {
    if (error?.code === 'ER_DUP_ENTRY') return 'repetida';
    if (faltaTabla(error)) return 'sin_tabla';
    throw error;
  }
}

async function guardarVentaDeClave(connection, clave, ventaId) {
  await connection.query('UPDATE venta_claves SET venta_id = ? WHERE clave = ?', [ventaId, clave]);
}

// Venta ya registrada con esa clave: null si la clave no se ha usado.
async function buscarVentaPorClave(executor, clave) {
  let rows;
  try {
    [rows] = await executor.query(
      `SELECT vc.huella, v.id_venta, v.fecha, v.numero_ticket, v.folio_ticket, v.usuario_id, v.caja_id, v.metodo_pago, v.total,
              tc.numero_actual
       FROM venta_claves vc
       LEFT JOIN ventas v ON v.id_venta = vc.venta_id
       LEFT JOIN ticket_counter_state tc ON tc.turno_id = v.turno_id
       WHERE vc.clave = ?
       LIMIT 1`,
      [clave]
    );
  } catch (error) {
    if (faltaTabla(error)) return null;
    throw error;
  }
  return rows[0] || null;
}

// Respuesta para un envio repetido. Una venta anulada (o de otra caja) no vale como cobro: la caja cobra con clave nueva.
function respuestaVentaRepetida(row, { huella, cajeroId, cajaId }) {
  const anulada = String(row?.folio_ticket || '').toUpperCase().startsWith('ANULADA-');
  if (!row?.id_venta || anulada || Number(row.usuario_id) !== cajeroId || Number(row.caja_id) !== cajaId) {
    return {
      status: 409,
      body: {
        error: anulada
          ? 'La venta anterior de este ticket fue anulada. Esta no se cobró: vuelve a cobrar.'
          : 'No se pudo confirmar el cobro anterior. Esta venta no se cobró: vuelve a cobrar.',
        code: 'CLAVE_USADA',
      },
    };
  }
  const ticket = Number(row.numero_ticket);
  return {
    status: 200,
    body: {
      success: true,
      repetida: true,
      mismos_productos: row.huella === huella,
      venta_id: Number(row.id_venta),
      numero_ticket: ticket,
      folio_ticket: row.folio_ticket || String(ticket),
      next_ticket: Math.max(ticket + 1, Number(row.numero_actual || 0)),
      total: Number(row.total),
      metodo_pago: row.metodo_pago,
      fecha: row.fecha,
    },
  };
}

module.exports = {
  TABLA_VENTA_CLAVES_SQL,
  normalizarClaveVenta,
  huellaProductos,
  reservarClaveVenta,
  guardarVentaDeClave,
  buscarVentaPorClave,
  respuestaVentaRepetida,
};
