# Arranque local con la bóveda sia-boveda (M-060)

En el PC de desarrollo, el backend recibe `DTE_CERT_SECRET` desde la bóveda `sia-boveda` (Administrador de credenciales
de Windows) y no desde `server/.env`. La llave llega como variable de entorno solo al proceso del backend; nadie ve su
valor. Uso general de la bóveda: `C:\SIA\htdocs\sia-boveda\LEEME.md`.

## Cómo arrancar

| Forma | Qué hace |
|---|---|
| `iniciar_servicios_ocultos.bat` (raíz) | Si existe `C:\SIA\htdocs\sia-boveda\bin\boveda.js`, lanza el backend oculto a través de la bóveda. El encabezado muestra `Boveda: si` o `Boveda: no`. El print bridge se lanza igual que siempre (no usa la bóveda). |
| `server\start-server.bat` | Usa `npm run start:boveda` si existe la bóveda; si no, `npm start`. |
| `server\dev-server.bat` | Usa `npm run dev:boveda` (nodemon) si existe la bóveda; si no, `npm run dev`. |
| `npm run start:boveda` (en `server`) | `node C:\SIA\htdocs\sia-boveda\bin\boveda.js run --llaves DTE_CERT_SECRET -- node server.js` |
| `npm run dev:boveda` (en `server`) | Lo mismo con `--shell -- nodemon server.js` (nodemon es un `.cmd`). |
| Comando directo | `node C:\SIA\htdocs\sia-boveda\bin\boveda.js run --llaves DTE_CERT_SECRET -- node server.js`, desde `server`. |

`npm start` y `npm run dev` siguen existiendo sin bóveda.

## Variables de `iniciar_servicios_ocultos.bat`

- `MM_BOVEDA_JS`: ruta de `boveda.js` si no está en `C:\SIA\htdocs\sia-boveda\bin\boveda.js`.
- `MM_SIN_BOVEDA=1`: arranca como antes, sin bóveda, aunque exista.

En un PC sin la bóveda (por ejemplo una caja de cliente) el `.bat` funciona exactamente como antes.

## Si algo falla

- **La llave no está en la bóveda**: `boveda.js` termina con **código 3** («llave inexistente») y el backend no
  arranca. Con `iniciar_servicios_ocultos.bat` se ve como «el backend no quedo escuchando» y el detalle queda en
  `server\logs\backend-hidden-err.log`. Solución: el usuario da de alta la llave en su propia terminal
  (`node C:\SIA\htdocs\sia-boveda\bin\boveda.js alta DTE_CERT_SECRET`), o se arranca con `MM_SIN_BOVEDA=1`.
- **Mientras `DTE_CERT_SECRET` siga en `server/.env`**, ese valor gana (dotenv con `override: true`).
- **Si `DTE_CERT_SECRET` no llega por ningún lado**, `server/config.js` avisa con una línea en la consola y sigue
  usando la clave derivada de `JWT_SECRET`, como siempre. Ojo: con otra clave no se pueden descifrar los
  certificados DTE guardados con la anterior.

## Producción

La producción en S1 (`minimarket.siacore.cl`) no cambia: este arranque es solo para el PC local.
