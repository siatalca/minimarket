# M-063 — Contrato del reporte de errores de red (fijado por el encargado)

## Cuerpo de `POST /api/error-report` (campos nuevos, opcionales)

| Campo | Tipo | Valor |
|---|---|---|
| `kind` | string | `'network'` cuando el error es un corte de red del navegador; ausente o `'error'` en cualquier otro caso. |
| `online` | boolean | `navigator.onLine` al momento del error. |

El resto del cuerpo no cambia (`source`, `message`, `stack`, `url`, `method`, `user_agent`, `caja`, `user`).

## Qué es «error de red del navegador» (misma regla en front y back)

- `TypeError` cuyo mensaje contiene (sin distinguir mayúsculas) `failed to fetch`, `load failed`, `networkerror`
  (Firefox: «NetworkError when attempting to fetch resource»), `network request failed`, o
- `AbortError` / mensaje con `aborted` producido al salir de la página, o
- `navigator.onLine === false` al momento del error.

Un 500 del backend, un error de JS o una respuesta con JSON inválido **no** son de red.

## Backend

- `kind === 'network'` → no hay correo inmediato.
- Compatibilidad con navegadores con el JS viejo en caché: si `source` empieza por `frontend.` y el mensaje cumple la
  regla de arriba, también se trata como red aunque no venga `kind`.
- Los errores de red no consumen el enfriamiento (`ERROR_EMAIL_COOLDOWN_MS`) de los errores reales.
- Origen `backend.*` nunca se trata como red del cliente.
