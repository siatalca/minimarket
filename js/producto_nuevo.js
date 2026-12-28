// Ingreso de un producto nuevo (M-070): que ninguno se pierda sin que la cajera lo note.
// - Lógica pura: datos que faltan, código que cambia al normalizarlo, qué significa cada respuesta y sus textos.
// - Aviso flotante «Producto guardado» / «NO se guardó», visible con cualquier scroll y en cualquier sección.
// El flujo (addProduct) vive en js/scripts.js. Este archivo se carga antes, solo en layout/footer.php.
(function registerProductoNuevo(root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.MinimarketProductoNuevo = api;
    }
})(typeof window !== 'undefined' ? window : globalThis, function createProductoNuevo() {
    const LIMITE_GUARDAR_MS = 20000;
    const LIMITE_COMPROBAR_MS = 10000;
    // Consulta del Enter en el código: cubre los reintentos sin red (3,5 s) y después se sigue ingresando.
    const LIMITE_ENTER_MS = 5000;
    // Mismos límites que valida el servidor en POST /api/productos.
    const LARGO_MAXIMO = { codigo: 80, descripcion: 255 };
    const AVISO_OK_MS = 7000;
    // Un éxito que llega cuando ya se escribe el siguiente no se quita con la primera tecla.
    const AVISO_TARDIO_MINIMO_MS = 4000;
    // Un lector escribe el código y manda Enter en milésimas; una persona tarda más.
    const ENTER_DE_LECTOR_MS = 300;

    const CAMPOS_OBLIGATORIOS = [
        { dato: 'codigo_barras', id: 'product-code', nombre: 'código' },
        { dato: 'descripcion', id: 'product-name', nombre: 'descripción' },
        { dato: 'costo', id: 'product-costo', nombre: 'costo' },
        { dato: 'ganancia', id: 'product-ganancia', nombre: 'ganancia' },
        { dato: 'precio_venta', id: 'product-price', nombre: 'precio de venta' },
        { dato: 'departamento', id: 'product-department-add', nombre: 'departamento' },
    ];

    function texto(value) {
        return String(value ?? '').trim();
    }

    function camposFaltantes(payload) {
        return CAMPOS_OBLIGATORIOS.filter(({ dato }) => {
            const value = payload ? payload[dato] : null;
            return value === null || value === undefined || value === '';
        });
    }

    // true si al normalizar se perdió algo más que espacios de los extremos o el prefijo configurado del lector.
    function codigoCambia(escrito, final, prefijo = '') {
        const original = texto(escrito);
        const resultado = texto(final);
        if (!original || original === resultado) return false;
        const fijo = texto(prefijo);
        if (fijo && original.toUpperCase().startsWith(fijo.toUpperCase())) {
            return texto(original.slice(fijo.length)) !== resultado;
        }
        return true;
    }

    // El producto encontrado es el mismo que se envió (el servidor recorta espacios y puede redondear el precio).
    function coincide(producto, payload) {
        if (!producto || !payload) return false;
        const precio = Number(producto.precio_venta);
        return texto(producto.codigo_barras) === texto(payload.codigo_barras)
            && texto(producto.descripcion).toLowerCase() === texto(payload.descripcion).toLowerCase()
            && producto.precio_venta !== null
            && Number.isFinite(precio)
            && Math.abs(precio - Number(payload.precio_venta)) < 1;
    }

    // Qué se sabe después del POST. `respuesta` es null si hubo corte de red o se acabó el tiempo.
    // 'guardado' | 'rechazado' (seguro que no quedó) | 'error' (500: comprobar) | 'dudoso' (no se sabe).
    function clasificarRespuesta(respuesta) {
        if (!respuesta) return 'dudoso';
        if (respuesta.ok) return typeof respuesta.data?.message === 'string' ? 'guardado' : 'dudoso';
        if (respuesta.status === 500) return 'error';
        return respuesta.status > 500 ? 'dudoso' : 'rechazado';
    }

    function motivoRechazo(status, data) {
        const code = texto(data?.code);
        const mensaje = texto(data?.message || data?.error);
        if (status === 401) {
            return code === 'USER_DISABLED'
                ? 'Tu usuario está desactivado. Habla con un administrador.'
                : 'Tu sesión venció. Anota los datos, vuelve a entrar al sistema e ingrésalo otra vez.';
        }
        if (status === 403 && code === 'AUTORIZACION_VENCIDA') {
            return 'La autorización del administrador venció. Entra de nuevo a Productos (F2) para pedirla y vuelve a guardar.';
        }
        if (status === 403 && code === 'SIN_PERMISO') {
            return 'Tu usuario no tiene permiso para crear productos. Entra de nuevo a Productos (F2) para que un administrador lo autorice.';
        }
        if (status === 403) return 'Tu usuario no tiene permiso para crear productos. Pídelo a un administrador.';
        if (status === 409) return 'Ese código ya está registrado con otro producto.';
        if (status >= 500) return 'El sistema tuvo un error. Espera un momento y vuelve a guardar.';
        return mensaje || `El sistema no aceptó el producto (error ${status}). Avisa a un administrador.`;
    }

    // Motivo corto para cuando no se puede afirmar nada, porque un envío anterior pudo quedar guardado.
    function motivoDudoso(resultado) {
        const status = Number(resultado?.status || 0);
        const code = texto(resultado?.data?.code);
        if (resultado?.tipo === 'sin_conexion') return 'No hay conexión con el sistema.';
        if (status === 401) return 'Tu sesión venció: vuelve a entrar al sistema.';
        if (code === 'AUTORIZACION_VENCIDA') return 'La autorización del administrador venció: entra de nuevo a Productos (F2).';
        if (status === 403) return 'Tu usuario no tiene permiso para crear productos.';
        if (status === 409) return 'El código ya está registrado, pero no se pudo comprobar con qué producto.';
        return status ? 'El sistema tuvo un error.' : 'Falló la conexión con el sistema.';
    }

    // Texto del aviso según el resultado. `cambio`: lo que está escrito ya no es lo que se envió.
    function describirResultado(resultado, payload, { cambio = false, vacio = false } = {}) {
        const nombre = texto(payload?.descripcion);
        const codigo = texto(payload?.codigo_barras);
        const base = { nombre, codigo };
        const tipo = resultado?.tipo;
        if (tipo === 'guardado') {
            const detalles = [];
            if (resultado.comprobado) detalles.push('No llegó la respuesta, pero se comprobó que quedó guardado.');
            if (cambio && !vacio) detalles.push('Lo que está escrito ahora todavía no se guarda.');
            return { ...base, tipo: 'ok', titulo: 'Producto guardado', detalle: detalles.join(' ') };
        }
        if (tipo === 'desconocido') {
            return {
                ...base,
                tipo: 'error',
                titulo: 'No se sabe si quedó guardado',
                detalle: [
                    motivoDudoso(resultado.motivo),
                    resultado.corregido ? 'Lo que corregiste no se guardó, pero el envío anterior pudo quedar guardado.' : '',
                    'Busca el código en Catálogo o en Modificar antes de ingresarlo otra vez.',
                ].filter(Boolean).join(' '),
            };
        }
        if (tipo === 'guardado_antes') {
            return {
                ...base,
                nombre: texto(resultado.producto?.descripcion) || nombre,
                tipo: 'error',
                titulo: 'Ya había quedado guardado',
                detalle: 'Quedó con los datos del envío anterior. Lo que corregiste después no se guardó: cámbialo en Modificar.',
            };
        }
        let detalle;
        if (tipo === 'repetido') {
            const existente = texto(resultado.producto?.descripcion);
            detalle = `El código ya está registrado${existente ? ` como «${existente}»` : ' con otro producto'}.`;
        } else if (tipo === 'sin_conexion') {
            detalle = 'No hay conexión con el sistema. Revisa el wifi y vuelve a guardar.';
        } else {
            detalle = motivoRechazo(Number(resultado?.status || 0), resultado?.data);
        }
        if (cambio) detalle += ' Tendrás que ingresarlo de nuevo.';
        return { ...base, tipo: 'error', titulo: 'NO se guardó', detalle };
    }

    // Pide y lee la respuesta con un límite que cubre también el cuerpo y la renovación de la sesión.
    // Lanza si hay corte o se acaba el tiempo. `data` es null si la respuesta no es JSON.
    function pedirConLimite(fetchImpl, url, init, limiteMs) {
        const control = typeof AbortController === 'function' ? new AbortController() : null;
        let timer = null;
        const pedido = (async () => {
            const response = await fetchImpl(url, {
                mmSinAviso: true,
                ...init,
                ...(control ? { signal: control.signal } : {}),
            });
            const data = await response.json().catch(() => null);
            return { ok: Boolean(response.ok), status: Number(response.status), data };
        })();
        const limite = new Promise((_, reject) => {
            timer = setTimeout(() => {
                reject(new Error('Tiempo de espera agotado'));
                if (control) control.abort();
            }, limiteMs);
        });
        return Promise.race([pedido, limite]).finally(() => clearTimeout(timer));
    }

    // ---------- Aviso flotante ----------

    let avisoTimer = null;
    let avisoTipo = '';
    let avisoProtegidoHasta = 0;

    function quitarAviso(doc) {
        if (avisoTimer) clearTimeout(avisoTimer);
        avisoTimer = null;
        avisoTipo = '';
        const caja = doc.getElementById('product-add-notice');
        if (caja) caja.remove();
    }

    // La cajera empezó con el siguiente producto: el éxito anterior desaparece; un error se queda.
    function alEscribir(doc) {
        if (avisoTipo === 'ok' && Date.now() >= avisoProtegidoHasta) quitarAviso(doc);
    }

    function mostrarAviso(doc, aviso, { tardio = false } = {}) {
        quitarAviso(doc);
        if (!doc.body) return;
        const ok = aviso.tipo === 'ok';
        const caja = doc.createElement('div');
        caja.id = 'product-add-notice';
        caja.className = `product-add-notice ${ok ? 'is-ok' : 'is-error'}`;
        caja.setAttribute('role', ok ? 'status' : 'alert');

        const cuerpo = doc.createElement('div');
        cuerpo.className = 'product-add-notice-body';
        const producto = [aviso.nombre, aviso.codigo ? `código ${aviso.codigo}` : ''].filter(Boolean).join(' · ');
        [['strong', aviso.titulo], ['span', producto], ['span', aviso.detalle]].forEach(([tag, contenido]) => {
            if (!contenido) return;
            const linea = doc.createElement(tag);
            linea.textContent = contenido;
            cuerpo.appendChild(linea);
        });

        const cerrar = doc.createElement('button');
        cerrar.type = 'button';
        cerrar.className = 'product-add-notice-close';
        cerrar.setAttribute('aria-label', 'Cerrar aviso');
        cerrar.textContent = '×';
        cerrar.addEventListener('click', () => quitarAviso(doc));

        // Primero se agrega vacío y después el contenido, para que el lector de pantalla lo anuncie.
        doc.body.appendChild(caja);
        caja.appendChild(cuerpo);
        caja.appendChild(cerrar);

        avisoTipo = ok ? 'ok' : 'error';
        avisoProtegidoHasta = tardio ? Date.now() + AVISO_TARDIO_MINIMO_MS : 0;
        if (ok) avisoTimer = setTimeout(() => quitarAviso(doc), AVISO_OK_MS);
    }

    // Evita que el Enter del lector (o una tecla mantenida) apriete un botón que tiene el foco.
    function crearFiltroEnterLector(ahora = () => Date.now()) {
        let ultimaTecla = -Infinity;
        return function esEnterDeLector(event) {
            if (event.key !== 'Enter') {
                if (String(event.key || '').length === 1) ultimaTecla = ahora();
                return false;
            }
            return Boolean(event.repeat) || ahora() - ultimaTecla < ENTER_DE_LECTOR_MS;
        };
    }

    return {
        LIMITE_GUARDAR_MS,
        LIMITE_COMPROBAR_MS,
        LIMITE_ENTER_MS,
        LARGO_MAXIMO,
        CAMPOS_OBLIGATORIOS,
        camposFaltantes,
        codigoCambia,
        coincide,
        clasificarRespuesta,
        motivoRechazo,
        describirResultado,
        pedirConLimite,
        mostrarAviso,
        quitarAviso,
        alEscribir,
        crearFiltroEnterLector,
    };
});
