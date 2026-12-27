// Autorización temporal de administrador (M-066). Cuando un administrador autoriza una sección, el
// servidor entrega un pase corto; este archivo lo agrega a los pedidos a la API para que el servidor
// lo reconozca. El pase vive solo en memoria de la página principal: las ventanas de Configuración
// (iframes) lo leen de ella, y se pierde al cambiar de sección, recargar o salir.
// Se carga después de api_base.js y antes que scripts.js.
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) {
        root.MinimarketAutorizacion = api;
        api.instalar();
    }
})(typeof window !== 'undefined' ? window : null, function (root) {
    'use strict';

    const CABECERA = 'X-Autorizacion-Seccion';
    let pase = '';
    let alVencer = null;
    let instalado = false;

    // La página que guarda el pase: la principal, aunque se llame desde una ventana embebida.
    function principal() {
        try {
            const parent = root && root.parent !== root ? root.parent.MinimarketAutorizacion : null;
            return parent || api;
        } catch (_) {
            return api;
        }
    }

    function esPedidoApi(url) {
        try {
            const base = new URL(root.MinimarketApi.resolveApiBase());
            const target = new URL(url, root.location.href);
            return target.origin === base.origin && target.pathname.startsWith(`${base.pathname}api/`);
        } catch (_) {
            return false;
        }
    }

    function instalar() {
        if (instalado || !root || typeof root.fetch !== 'function') return;
        instalado = true;
        const originalFetch = root.fetch.bind(root);
        root.fetch = async (input, init) => {
            const token = principal().leer();
            const url = typeof input === 'string' ? input : (input?.url || String(input || ''));
            if (!token || !esPedidoApi(url)) return originalFetch(input, init);
            const headers = new root.Headers(init?.headers || (typeof input === 'object' ? input?.headers : undefined) || {});
            headers.set(CABECERA, token);
            const response = await originalFetch(input, { ...(init || {}), headers });
            if (response.status === 403) {
                const data = await response.clone().json().catch(() => ({}));
                if (data?.code === 'AUTORIZACION_VENCIDA') principal().vencer();
            }
            return response;
        };
    }

    const api = {
        CABECERA,
        leer: () => pase,
        guardar(token, onExpire) {
            pase = String(token || '');
            alVencer = typeof onExpire === 'function' ? onExpire : null;
        },
        borrar() {
            pase = '';
            alVencer = null;
        },
        vencer() {
            const callback = alVencer;
            api.borrar();
            if (callback) callback();
        },
        instalar,
    };
    return api;
});
