// Lineas de una venta (M-066): el servidor no cree el formato ni el subtotal que envia la caja.
// Este archivo es identico en server/ y en paquete_cliente_db/server/.

// Una linea por producto: las promociones por cantidad cuentan todas las unidades y el margen de
// redondeo del granel se aplica una sola vez. El subtotal solo se conserva si todas lo traen.
function unirLineas(items) {
  const merged = [];
  const byProduct = new Map();
  for (const item of items) {
    const existing = item.isCommon ? null : byProduct.get(item.id);
    if (existing) {
      const bothPriced = existing.lineSubtotal > 0 && item.lineSubtotal > 0;
      existing.qty = Number((existing.qty + item.qty).toFixed(6));
      existing.lineSubtotal = bothPriced ? existing.lineSubtotal + item.lineSubtotal : null;
      continue;
    }
    const line = { ...item };
    merged.push(line);
    if (!item.isCommon) byProduct.set(item.id, line);
  }
  return merged;
}

// El granel se puede vender por monto ($500 de pan): la cantidad llega redondeada a 1 gramo, asi que
// el monto puede diferir de cantidad x precio en medio gramo mas el redondeo a peso. Fuera de ese
// margen, o si el producto no es granel, devuelve null y se cobra cantidad x precio.
function subtotalGranelValido({ esGranel, cantidad, precio, subtotal }) {
  if (!esGranel || !(subtotal > 0) || !(cantidad > 0) || !(precio > 0)) return null;
  const margin = (precio * 0.0005) + 1;
  return Math.abs(subtotal - (cantidad * precio)) <= margin ? subtotal : null;
}

// Productos a granel cuyo precio (en pesos) ya no es el que muestra la caja: se avisa antes de cobrar,
// porque la venta se registraria con un total distinto al de la pantalla.
function granelConPrecioCambiado(items, productos, esGranel) {
  return items
    .map((item) => ({ item, record: item.isCommon ? null : productos.get(item.id) }))
    .filter(({ item, record }) => record && esGranel(record) && item.unitPrice > 0
      && Math.round(item.unitPrice) !== Math.round(Number(record.precio_venta || 0)))
    .map(({ record }) => ({
      id_producto: record.id_producto,
      descripcion: record.descripcion || '',
      precio_venta: Number(record.precio_venta || 0),
    }));
}

module.exports = { unirLineas, subtotalGranelValido, granelConPrecioCambiado };
