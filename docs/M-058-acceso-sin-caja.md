# Misión M-058: acceso sin caja para cajeros y administradores (solo productos e inventario)

- Pedido del usuario: "con el link nuevo que me diste para ingresar como admin_sia se me ocurrio la idea de dejar
  tambien a los usuarios registrados en el sistema, es decir cajeros y administradores tambien , con la finalidad de
  revisar, agregar, ajustar, crear y modificar inventario/producto". Agregado: "y se debe habilitar el escaneo de
  codigo en todos esos casos cuando sea nesesario".
- Decisiones del usuario: (1) cajeros y administradores activos entran sin caja, desde cualquier equipo, solo a
  productos e inventario, con los permisos que ya tiene cada usuario; nada de reportes, configuración, usuarios,
  ventas, turnos, caja, anular ni cargar carritos; admin_sia mantiene su Acceso SIA amplio (M-052). (2) Cada cambio
  hecho así queda registrado con usuario, fecha y marca «sin caja». (3) Cámara disponible en todas las pantallas de
  productos e inventario donde se ingresa o busca un código.
- Rama `agent/m-058-acceso-sin-caja` desde origin/main a665198. Toca autenticación: revisor-calidad obligatorio.

## Hallazgos (arquitecto)
- Hoy el servidor NO revisa permisos de cajero en productos ni inventario (solo la pantalla los oculta). En sin caja
  el servidor debe revisar el permiso de cada ruta.
- `app.set('case sensitive routing', true)` ya está (server.js:58): la nota de mayúsculas está resuelta.
- PUT inventory toma `caja_id` del cuerpo o de la sesión: en sin caja se fuerza `null`.
- Ya existe `inventory_movements` (Inventario > Movimientos, con Caja y Usuario). No hay historial de productos.
- El motivo del ajuste hoy es opcional («Especificación (opcional)», content/inventario.php:85).

## Diseño
### Sesión y control en el servidor
- Mismo `POST /api/login` con `acceso_sia: true`. admin_sia: scope `sia`, modo `acceso_sia` (sin cambios). Otro
  usuario activo: scope `sin_caja`, sesión de refresco `modo='sin_caja'`. Mismo máximo de 8 h, token de 2 h,
  `accesoSiaRemainingSeconds`. Usuario no administrador sin ningún permiso de productos/inventario: 403
  `SIN_CAJA_SIN_PERMISOS`.
- Refresh `sin_caja`: revisa activo y permisos, reemite token `sin_caja` sin alargar `expires_at`; nunca emite un
  token normal (prueba obligatoria). Desactivado: revoca y 401.
- Nuevo `server/acceso_sin_caja.js` (puro): `SIN_CAJA_ALLOWED_ROUTES`, `decideSinCajaAccess`, `enforceSinCaja`.
  Chequeo en el `app.use` global (server.js ~4692) tras `jwt.verify`, en ramas pública y protegida, antes de
  `rejectAccesoSiaWithoutCaja`. Deny by default: ruta fuera de la lista → 403 `ACCESO_SIN_CAJA_RESTRINGIDO`; en la
  lista, lee `usuarios` + `cajero_permisos` en cada pedido: inactivo 401 `USER_DISABLED`, sin permiso 403
  `SIN_CAJA_SIN_PERMISO`. Comparación exacta con mayúsculas, `/` final opcional, `:param` no vacío; HEAD y métodos no
  listados → 403.
- Permisos: `es_administrador=1` puede todo lo listado; cajero necesita el permiso exacto; lecturas piden cualquier
  permiso de productos o inventario.

| Ruta | Permiso |
|---|---|
| GET `/api/productos`, `/api/productos/code/:code`, `/api/productos/search`, `/api/productos/name/:name`, `/api/productos/catalog` | lectura |
| GET `/api/departamentos`, `/api/service-suppliers`, `/api/scanner-settings` | lectura |
| POST `/api/productos` | `productos_crear` |
| PUT `/api/productos/:code` | `productos_modificar` |
| PUT `/api/productos/:code/inventory` | `inventario_ajustar` si `movement_type='ajuste'` o delta < 0; si no `inventario_agregar_mercancia` |
| GET `/api/inventory/movements` | `inventario_movimientos` |
| POST `/api/login`, `/api/auth/refresh`, `/api/auth/logout`, GET `/api/getInfo`, `/api/getCajas`, POST `/api/error-report` | públicas o de sesión |
| (según P3) POST `/api/departamentos` | `productos_crear` |

Todo lo demás (ventas, turno, corte, cash-movements, carrito-cliente/cargar, reportes, export, settings PUT, usuarios,
`/api/admin/*`, database, verify-admin, device-caja/bind, addInfo/addCaja, eliminar, promociones, importar/exportar
según P3) → 403.

### Registro «sin caja»
- `inventory_movements` + columna `sin_caja TINYINT(1) NULL` (migración INFORMATION_SCHEMA + ADD COLUMN). En sesiones
  sin caja (scope `sin_caja` o `sia`): `caja_id NULL`, `sin_caja=1`. GET movements devuelve `sin_caja`; la columna
  Caja muestra «Sin caja».
- Tabla nueva `product_change_log` (CREATE IF NOT EXISTS): id, fecha, accion (crear/modificar), producto_id,
  codigo_barras, descripcion, detalle (JSON antes/después), usuario_id, sin_caja; índices (fecha), (usuario_id, fecha).
  Se escribe desde sesiones sin caja en la misma operación. Sin pantalla (sería otro pedido).

### Login y pantalla
- Mismo enlace de M-052 en index.php (texto según P1). `markSession` guarda caja previa + `acceso_sia_modo`.
  Body `sin-caja-restringido`: solo Productos e Inventario y sus subsecciones según permiso; sin elevación con admin.
  Llamadas de arranque que darían 403 se omiten en modo sin caja. El ajuste no envía `caja_id`. Salida como M-052:
  `clearSession` + `restorePreviousCaja`.

### Cámara
`js/camera_barcode_scanner.js` no depende de caja ni sesión; visible solo en móvil en todos los modos. Botones
(`data-camera-scan-target`):

| Campo | Pantalla | Acción al leer |
|---|---|---|
| `product-code` (existe) | Productos > Nuevo | Enter: revisión de código duplicado |
| `product-modify-search` | Productos > Modificar | Enter: `loadProductForModify()` |
| `product-edit-code` | Productos > Modificar (código nuevo) | solo llena el campo |
| `catalog-search-input` | Productos > Catálogo | input: `filterCatalogTable` |
| `inventory-code-input` (existe) | Inventario > Agregar | Enter: `loadInventoryProductByCode()` |
| `inventory-adjust-code-input` | Inventario > Ajustar | Enter: `loadInventoryAdjustProductByCode()` |

### Contrato
- Login 200 sin caja: `{token, refresh_token, token_expires_in, refresh_expires_in:28800, id, username, user_login,
  es_administrador, sucursal_id:1, permisos, reservation_token:null, review_mode:null, acceso_sia:true,
  numero_caja:null, modo_acceso:'sin_caja'}`; admin_sia igual con `modo_acceso:'sia'`.
- Errores: 403 `SIN_CAJA_SIN_PERMISOS`, 403 `USER_DISABLED`, 401 credenciales; refresh vencido 401
  `ACCESO_SIA_VENCIDO`; durante la sesión 403 `ACCESO_SIN_CAJA_RESTRINGIDO`, 403 `SIN_CAJA_SIN_PERMISO`, 401
  `USER_DISABLED`, y (P2) 400 `MOTIVO_REQUERIDO`.
- GET movements: cada fila con `sin_caja` (0/1).

## Decisiones de la ronda 1 (usuario, 2026-12-05)
- P1: un solo enlace en el login, «Entrar sin caja», para cajeros, administradores y admin_sia (admin_sia sigue con su
  acceso amplio).
- P2: motivo obligatorio solo en Inventario > Ajustar dentro del acceso sin caja (servidor 400 `MOTIVO_REQUERIDO`);
  «Agregar mercadería» sigue opcional.
- P3: Productos sin caja = ver, crear, modificar y Departamentos (POST `/api/departamentos` con `productos_crear`).
  Fuera: Eliminar, Promociones e Importar/Exportar (403).

## Tareas
| Tarea | Rol | Archivos | Criterios |
|---|---|---|---|
| B1 | desarrollador-backend | `server/acceso_sin_caja.js` (nuevo), `server/server.js`, `server/inventory_core.js`, `tests/acceso-sin-caja-backend.test.js` (nuevo) | lista blanca exacta; prueba que recorre todas las rutas registradas (server.js, tienda_routes.js, tienda_admin.js) y exige lista o 403; permisos por ruta; refresh sin_caja nunca emite token normal; 8 h y refresh que no alarga; desactivado no entra y recibe 401 con sesión abierta; admin_sia sin cambios (pruebas acceso-sia*); sin caja: inventory `caja_id NULL`, `sin_caja=1`, `product_change_log` en crear/modificar; motivo obligatorio en ajuste sin caja; migraciones idempotentes; todas las pruebas en verde |
| F1 | desarrollador-frontend | `js/acceso_sia.js`, `js/login.js`, `index.php`, `js/scripts.js`, `js/functions.js`, `js/logout.js`, `css/styleshome.css`, `css/panel.css`, `layout/header.php`, `layout/footer.php`, `content/productos.php`, `content/inventario.php`, tests de frontend propios | enlace «Entrar sin caja»; mensajes de errores del contrato; solo Productos (ver/crear/modificar/Departamentos/Catálogo) e Inventario según permiso; sin elevación; sin 403 al cargar; ajuste sin `caja_id` y motivo obligatorio sin caja; Movimientos muestra «Sin caja»; salida recupera la caja; botones de cámara de la tabla, probados con emulación móvil en modo sin caja y normal; lector USB igual |
| R1 | revisor-calidad | — | sin graves (autenticación) |
