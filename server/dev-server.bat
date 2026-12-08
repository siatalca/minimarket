@echo off
title Servidor Sistema Ventas - Modo Desarrollo (nodemon)
if exist "C:\SIA\htdocs\sia-boveda\bin\boveda.js" (
  echo Iniciando servidor en modo desarrollo con autoreload y la boveda sia-boveda ^(DTE_CERT_SECRET^)...
  npm run dev:boveda
) else (
  echo Iniciando servidor en modo desarrollo con autoreload...
  npm run dev
)
pause
