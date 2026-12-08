'use strict';

// Preload para pruebas: reemplaza dotenv por uno que no lee nada, asi server/config.js no carga el server/.env real.
const Module = require('module');

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'dotenv') return { config: () => ({ parsed: {} }) };
  return originalLoad.call(this, request, parent, isMain);
};
