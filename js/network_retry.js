// Reintento de lecturas ante cortes de red (M-063).
// - Solo se reintentan GET/HEAD que fallan por red (excepción de fetch). Nunca una escritura ni una respuesta HTTP.
// - En el navegador envuelve window.fetch (salvo api/error-report) y muestra un aviso breve si no hay conexión.
// - La regla de «error de red» es la del contrato docs/M-063-contrato.md (la misma que aplica el backend).
(function registerMinimarketNet(root, factory) {
    const api = factory(root);
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.MinimarketNet = api;
        if (root.document && typeof root.fetch === 'function') {
            api.installFetchRetry(root);
        }
    }
})(typeof window !== 'undefined' ? window : globalThis, function createMinimarketNet(root) {
    const DEFAULT_DELAYS = [500, 1000, 2000];
    const RETRYABLE_METHODS = new Set(['GET', 'HEAD']);
    const NETWORK_MESSAGE_PATTERNS = ['failed to fetch', 'load failed', 'networkerror', 'network request failed'];
    const READ_OFFLINE_MESSAGE = 'Sin conexión. Revisa el wifi y vuelve a escanear.';
    const WRITE_OFFLINE_MESSAGE = 'No se pudo guardar por falta de conexión, inténtalo de nuevo.';
    const NOTICE_COOLDOWN_MS = 5000;
    const EXCLUDED_URL_PARTS = ['api/error-report'];

    function errorName(error) {
        return String(error && error.name ? error.name : '');
    }

    function errorMessage(error) {
        if (error && typeof error === 'object') return String(error.message || '');
        return String(error || '');
    }

    function isAbortError(error) {
        return errorName(error) === 'AbortError' || /the user aborted a request|fetch is aborted/i.test(errorMessage(error));
    }

    // Regla del contrato: TypeError con mensaje de red, AbortError/«aborted», o navegador sin conexión.
    function isNetworkError(error, options = {}) {
        if (options.online === false) return true;
        if (isAbortError(error)) return true;
        if (errorName(error) !== 'TypeError') return false;
        const message = errorMessage(error).toLowerCase();
        return NETWORK_MESSAGE_PATTERNS.some((pattern) => message.includes(pattern));
    }

    function normalizeMethod(method) {
        const value = String(method || '').trim().toUpperCase();
        return value || 'GET';
    }

    function isRetryableMethod(method) {
        return RETRYABLE_METHODS.has(normalizeMethod(method));
    }

    function requestMethod(input, options) {
        if (options && options.method) return normalizeMethod(options.method);
        if (input && typeof input === 'object' && input.method) return normalizeMethod(input.method);
        return 'GET';
    }

    function requestUrl(input) {
        if (typeof input === 'string') return input;
        if (input && typeof input === 'object') {
            if (typeof input.url === 'string') return input.url;
            if (typeof input.href === 'string') return input.href;
        }
        return String(input || '');
    }

    function isExcludedUrl(url) {
        const value = String(url || '');
        return EXCLUDED_URL_PARTS.some((part) => value.includes(part));
    }

    function defaultSleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function readOnline(config) {
        if (typeof config.isOnline === 'function') {
            try { return config.isOnline(); } catch (_) { return undefined; }
        }
        return undefined;
    }

    // Llama a fetchImpl(url, options). Solo reintenta lecturas que fallan por red (excepción, no respuesta HTTP).
    // Un aborto intencional (señal abortada o AbortError) no se reintenta.
    async function fetchWithRetry(fetchImpl, url, options, config = {}) {
        const delays = Array.isArray(config.delays) ? config.delays : DEFAULT_DELAYS;
        const sleep = typeof config.sleep === 'function' ? config.sleep : defaultSleep;
        const method = requestMethod(url, options);
        const retryable = isRetryableMethod(method);

        if (!retryable) {
            return fetchImpl(url, options);
        }

        let attempt = 0;
        for (;;) {
            try {
                return await fetchImpl(url, options);
            } catch (error) {
                const aborted = isAbortError(error) || Boolean(options && options.signal && options.signal.aborted);
                const network = !aborted && isNetworkError(error, { online: readOnline(config) });
                if (!network || attempt >= delays.length) throw error;
                await sleep(delays[attempt]);
                attempt += 1;
            }
        }
    }

    function createNoticeThrottle(now = () => Date.now(), cooldownMs = NOTICE_COOLDOWN_MS) {
        let lastAt = -Infinity;
        return function shouldShow() {
            const current = now();
            if (current - lastAt < cooldownMs) return false;
            lastAt = current;
            return true;
        };
    }

    function showNetworkNotice(win, message) {
        const doc = win && win.document;
        if (!doc || !doc.body) return;
        if (!doc.getElementById('mm-net-toast-style')) {
            const style = doc.createElement('style');
            style.id = 'mm-net-toast-style';
            style.textContent = `
              #mm-net-toast { position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); z-index: 2147483001;
                max-width: min(460px, calc(100vw - 32px)); padding: 12px 16px; border-radius: 10px;
                background: #7c2d12; color: #fff; font-size: 14px; font-weight: 600; line-height: 1.4;
                box-shadow: 0 10px 30px rgba(2,6,23,.3); opacity: 0; transition: opacity .2s ease; pointer-events: none; }
              #mm-net-toast.show { opacity: 1; }
            `;
            (doc.head || doc.body).appendChild(style);
        }
        let toast = doc.getElementById('mm-net-toast');
        if (!toast) {
            toast = doc.createElement('div');
            toast.id = 'mm-net-toast';
            toast.setAttribute('role', 'status');
            toast.setAttribute('aria-live', 'polite');
            doc.body.appendChild(toast);
        }
        toast.textContent = message;
        toast.classList.add('show');
        if (toast.__mmHideTimer) win.clearTimeout(toast.__mmHideTimer);
        toast.__mmHideTimer = win.setTimeout(() => toast.classList.remove('show'), 4500);
    }

    // Envuelve win.fetch una sola vez. El reporte de errores (api/error-report) pasa directo, sin reintento ni aviso.
    function installFetchRetry(win) {
        if (!win || typeof win.fetch !== 'function' || win.__minimarketFetchRetryInstalled) return;
        win.__minimarketFetchRetryInstalled = true;
        const originalFetch = win.fetch.bind(win);
        const shouldNotify = createNoticeThrottle();
        const isOnline = () => (win.navigator ? win.navigator.onLine : undefined);

        win.fetch = function minimarketFetch(input, options) {
            if (isExcludedUrl(requestUrl(input))) {
                return originalFetch(input, options);
            }
            const method = requestMethod(input, options);
            return fetchWithRetry(originalFetch, input, options, { isOnline }).catch((error) => {
                const aborted = isAbortError(error) || Boolean(options && options.signal && options.signal.aborted);
                // mmSinAviso: quien llama muestra su propio aviso (p. ej. cuando no se sabe si quedó guardado).
                // mmSinAvisoRed: igual, pero scripts.js mantiene los avisos de sesión vencida (cobro, M-071).
                const sinAviso = Boolean(options && (options.mmSinAviso || options.mmSinAvisoRed));
                if (!aborted && !sinAviso && isNetworkError(error, { online: isOnline() }) && shouldNotify()) {
                    try {
                        showNetworkNotice(win, isRetryableMethod(method) ? READ_OFFLINE_MESSAGE : WRITE_OFFLINE_MESSAGE);
                    } catch (_) {}
                }
                throw error;
            });
        };
    }

    return {
        DEFAULT_DELAYS,
        READ_OFFLINE_MESSAGE,
        WRITE_OFFLINE_MESSAGE,
        isNetworkError,
        isAbortError,
        isRetryableMethod,
        requestMethod,
        isExcludedUrl,
        fetchWithRetry,
        createNoticeThrottle,
        installFetchRetry,
    };
});
