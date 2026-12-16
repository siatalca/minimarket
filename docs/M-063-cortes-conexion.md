# Misión M-063: que los cortes de conexión del teléfono no molesten

- Pedido original: "y que podemos hacer para evitar esos errores?" → "si, haz los 3 pasos"
- Tipo: cambio en sitio existente
- Carpeta: C:\SIA\htdocs\minimarket
- Nivel de riesgo máximo: 2 (local). Desplegar es nivel 4: según el horario del propietario y con su aprobación de día.
- Equipo: desarrollador-frontend (+ desarrollador-backend para el punto 3) → revisor-calidad

## Situación actual
- Llegan correos «[ERROR] ... Failed to fetch» / «Load failed» de cajeras que trabajan desde el teléfono (sin caja), por
  ejemplo, el incidente MM-20261216183630-HFHBSW (usuaria thiare, Android) y el MM-20261209203206-TCJ17L (valentina, iPhone).
  Los dos son cortes de red del teléfono mientras busca o escanea en Inventario. El servidor estaba bien.
- El reporte sale de `js/scripts.js` (`reportClientErrorToServer`, el listener de `unhandledrejection`, ~líneas 11-60) y
  el correo lo arma `server/server.js` (categorías ~1227).
- La cadena del error: `camera_barcode_scanner.js` onDetected → `submitCodeToInput` → `inventorySearchSuggest` →
  `searchProductsForInput` → fetch en `scripts.js:665`.

## Objetivo
Que un corte breve de conexión no se note: el sistema reintenta solo, avisa claro si no puede y no manda un correo de
error por cada corte del teléfono.

## Criterios de aceptación
1. **Reintento:** las peticiones de **lectura** (GET: búsqueda de productos, sugerencias y consultas) que fallen por
   red (`TypeError: Failed to fetch` / `Load failed` / NetworkError) se reintentan solas 2 o 3 veces, con espera corta
   creciente (por ejemplo 0,5 s, 1 s y 2 s). **Nunca** se reintentan automáticamente las escrituras (ventas, ajustes, cobros),
   porque podrían duplicarse.
2. **Aviso:** si tras los reintentos sigue fallando, se ve un aviso no bloqueante, como «Sin conexión. Revisa el wifi y vuelve
   a escanear», en vez de quedar sin respuesta. Las escrituras que fallen por red muestran «No se pudo guardar por falta de
   conexión, inténtalo de nuevo», sin reintentar solas.
3. **Correos:** los errores de red del navegador (fetch fallido, sin conexión, `navigator.onLine === false`, aborto por
   salir de la página) no generan correo inmediato. Se registran igual, con su categoría propia, y se mandan agrupados en
   un solo correo resumen diario, con cantidad por usuario y por hora. Si el resumen complica, basta con no enviarlos y
   dejarlos en el registro: el encargado decide y lo informa. Los errores reales (JS, 500 del backend, etc.) siguen
   llegando al instante, como hoy.
4. Funciona igual en Ventas, Productos, Inventario y Compras, con lector USB y con cámara.
5. Las pruebas existentes (`tests/`) siguen pasando, con pruebas nuevas para la clasificación de errores de red y para
   que una escritura no se reintente.

## Factibilidad
| # | Punto | Clase | Motivo |
|---|---|---|---|
| 1 | Reintento automático en lecturas | factible | solo frontend |
| 2 | Aviso claro sin conexión | factible | solo frontend |
| 3 | Errores de red sin correo inmediato (resumen o solo registro) | factible | frontend (marca) + backend (categoría y resumen); sin cambio de esquema de base, salvo que el encargado lo justifique y pida aprobación |

## Tareas
| Tarea | Rol | Qué queda hecho | Zona / archivos | Depende de |
|---|---|---|---|---|
| T1 | desarrollador-frontend | Envoltura de fetch con reintento solo para GET + aviso sin conexión; marca `network` en el reporte | `js/scripts.js` y los JS que hacen fetch | — |
| T2 | desarrollador-backend | Categoría «corte de red del cliente» sin correo inmediato; resumen diario o solo registro | `server/server.js` (reporte de errores) | contrato de T1 (campo de la marca) |
| T3 | revisor-calidad | Revisión T1-T2, foco en que no se reintente ninguna escritura | — | T1, T2 |

## Fuera de alcance
- Modo offline o guardar ventas sin conexión.
- Cambiar la red del local.

## Reglas
- Trabajar solo en `C:\SIA\htdocs\minimarket`. Resolver solo lo pedido; las ideas nuevas van a `C:\SIA\gerencia\avisos\pendientes.md`.
- Comandos de servidor: uno por mensaje.
- Probar primero en local. Desplegar según la regla de horario: de 07:00 a 23:00 se pregunta al usuario, de 23:00 a 07:00
  solo trabajo terminado y aprobado por el Árbitro. Si hay un cambio en la base de producción, se pide aprobación
  explícita a cualquier hora.
- Al terminar: informar qué se hizo, cómo se verificó y qué quedó pendiente.
