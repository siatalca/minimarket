@echo off
title Servidor Sistema Ventas - Modo Producción
if exist "C:\SIA\htdocs\sia-boveda\bin\boveda.js" (
  echo Iniciando servidor en modo normal con la boveda sia-boveda ^(DTE_CERT_SECRET^)...
  npm run start:boveda
) else (
  echo Iniciando servidor en modo normal...
  npm start
)
pause
