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

// Combos de productos distintos (precio final del pack). Mismo calculo que getCartPricingSnapshot en js/scripts.js.
// Un combo usa una unidad de cada producto; en granel, un kilo entero: 1,5 kg entran en un solo combo.
// El descuento de un producto no pasa del valor de las unidades que usa el combo: lo que no cabe en uno se descuenta de los otros, y el total de la venta es
// siempre la suma de sus lineas. Modifica las lineas y devuelve el descuento total.
function aplicarCombos(lineas, combos) {
  const byProduct = new Map(lineas.filter((line) => !line.isCommon).map((line) => [Number(line.id), line]));
  const units = new Map([...byProduct].map(([id, line]) => [id, Math.max(0, Math.floor(Number(line.qty || 0)))]));
  let totalDiscount = 0;

  for (const combo of [...combos].sort((a, b) => a.promotionId - b.promotionId)) {
    const ids = [...combo.productIds].map(Number).sort((a, b) => a - b);
    // productIds trae solo los que estan en la venta; el combo exige todos los suyos.
    if (ids.length < 2 || ids.length !== Number(combo.productCount) || ids.some((id) => !byProduct.has(id))) continue;
    const comboPrice = Math.round(Number(combo.comboPrice || 0));
    const bundles = Math.min(...ids.map((id) => units.get(id)));
    const discountPerBundle = ids.reduce((sum, id) => sum + byProduct.get(id).effectiveUnitPrice, 0) - comboPrice;
    if (comboPrice <= 0 || bundles < 1 || !(discountPerBundle > 0)) continue;

    let pending = Math.round(discountPerBundle * bundles);
    const share = Math.floor(pending / ids.length);
    let remainder = pending - (share * ids.length);
    const used = new Map();
    const discount = (line, amount) => {
      const available = Math.min((bundles * line.effectiveUnitPrice) - (used.get(line) || 0), line.subtotal - line.comboDiscount);
      const applied = Math.max(0, Math.min(amount, available));
      used.set(line, (used.get(line) || 0) + applied);
      line.comboDiscount += applied;
      pending -= applied;
      totalDiscount += applied;
    };
    ids.forEach((id) => {
      discount(byProduct.get(id), share + (remainder > 0 ? 1 : 0));
      remainder -= 1;
    });
    ids.forEach((id) => discount(byProduct.get(id), pending));

    const label = `COMBO ${combo.promotionName}`;
    ids.forEach((id) => {
      const line = byProduct.get(id);
      units.set(id, units.get(id) - bundles);
      if (!line.promoLabel) line.promoLabel = label;
      else if (!line.promoLabel.includes(label)) line.promoLabel = `${line.promoLabel} + ${label}`;
    });
  }
  return totalDiscount;
}

module.exports = { unirLineas, subtotalGranelValido, granelConPrecioCambiado, aplicarCombos };
