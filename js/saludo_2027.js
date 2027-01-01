// Saludo de Año Nuevo 2027 (M-072): una vez por usuario en cada equipo, hasta el 31 de enero de 2027.
// Es solo del navegador: no usa la API ni la base. Si algo falla, el sistema sigue como siempre.
// Para retirarlo: borrar este archivo, su prueba y su línea en layout/footer.php.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    try { api.iniciar(root); } catch (_) { api.quitar(root); }
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const ID = 'saludo-2027';
  const DESDE = new Date(2027, 0, 1).getTime();
  const HASTA = new Date(2027, 1, 1).getTime(); // primer instante en que ya no se muestra
  const ESPERA_MS = 600;       // el Enter del inicio de sesión no debe cerrar el saludo sin verlo
  const RAFAGA_LECTOR_MS = 80; // un Enter pegado a otra tecla viene del lector de códigos
  const PAUSA_CIERRE_MS = 500; // un doble Enter no debe aceptar la apertura de turno que queda detrás
  const TECLAS_CIERRE = ['Enter', 'Escape', ' '];
  const CONFETI_MS = 12000;

  const clave = (idUsuario) => `saludo_2027_visto_${idUsuario}`;

  function debeMostrar(storage, ahora) {
    const id = String(storage.getItem('id_user') || '').trim();
    if (!/^\d+$/.test(id)) return false;
    if (ahora < DESDE || ahora >= HASTA) return false;
    return storage.getItem(clave(id)) === null;
  }

  // Devuelve 'cerrar', 'ignorar' (se descarta) o 'navegador' (recargar, atajos del navegador).
  function accionTecla(ev, estado) {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || ['F5', 'F11'].includes(ev.key)) return 'navegador';
    if (!TECLAS_CIERRE.includes(ev.key) || ev.repeat) return 'ignorar';
    if (ev.ahora - estado.abierto < ESPERA_MS) return 'ignorar';
    if (ev.key !== 'Escape' && ev.ahora - estado.ultimaLetra < RAFAGA_LECTOR_MS) return 'ignorar';
    return 'cerrar';
  }

  // Ya cerrado: se descarta el segundo toque o la tecla que sigue apretada.
  function sobraTrasCerrar(ev, cerrado) {
    return TECLAS_CIERRE.includes(ev.key) && (Boolean(ev.repeat) || ev.ahora - cerrado < PAUSA_CIERRE_MS);
  }

  const ESTILO = `
#${ID}{position:fixed;inset:0;z-index:2147483647;display:flex;overflow:auto;padding:24px;box-sizing:border-box;
  background:radial-gradient(circle at 50% 38%,#1d4f9c 0%,#0f2f5f 42%,#081529 100%);color:#fff;text-align:center;
  font-family:"Segoe UI",system-ui,Arial,sans-serif}
#${ID} canvas{position:fixed;inset:0;width:100%;height:100%;pointer-events:none}
#${ID} .s27-caja{position:relative;margin:auto;max-width:760px}
#${ID} .s27-hola{margin:0 0 10px;font-size:clamp(18px,2.6vw,26px);color:#d8e7fa}
#${ID} h1{margin:0;font-size:clamp(34px,6.4vw,68px);line-height:1.08;font-weight:800;color:#fff}
#${ID} h1 span{display:block;font-size:clamp(96px,21vw,220px);line-height:1;letter-spacing:-.03em;color:#ffcf3f;
  text-shadow:0 6px 0 #b9770a,0 18px 40px rgba(0,0,0,.45)}
#${ID} .s27-texto{margin:22px 0 30px;font-size:clamp(17px,2.2vw,22px);color:#e8f0ff}
#${ID} button{min-width:min(300px,80vw);padding:18px 40px;border:0;border-radius:14px;background:#ffcf3f;color:#10233f;
  font:800 24px "Segoe UI",system-ui,Arial,sans-serif;cursor:pointer;box-shadow:0 6px 0 #b9770a}
#${ID} button:hover{background:#ffdc70}
#${ID} button:active{transform:translateY(4px);box-shadow:0 2px 0 #b9770a}
#${ID} button:focus-visible{outline:4px solid #fff;outline-offset:4px}
@media (prefers-reduced-motion:no-preference){
  #${ID} h1 span{animation:s27-entra .7s cubic-bezier(.2,1.5,.4,1) both}
  @keyframes s27-entra{from{transform:scale(.4);opacity:0}to{transform:none;opacity:1}}
}`;

  function confeti(win, canvas) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return () => {};
    const colores = ['#ffcf3f', '#ff5a5f', '#35d0a5', '#4db5ff', '#ff8ad8', '#ffffff'];
    const azar = (min, max) => min + Math.random() * (max - min);
    let ancho = 0;
    let alto = 0;
    let cuadro = 0;
    const medir = () => {
      ancho = canvas.width = win.innerWidth;
      alto = canvas.height = win.innerHeight;
    };
    medir();
    win.addEventListener('resize', medir);

    const pieza = (x, y, vx, vy) => ({
      x, y, vx, vy, lado: azar(8, 15), giro: azar(0, 6), vgiro: azar(-6, 6), color: colores[Math.floor(Math.random() * colores.length)],
    });
    const piezas = [];
    for (let i = 0; i < 45; i += 1) { // dos cañones desde las esquinas
      piezas.push(pieza(0, alto, azar(0.1, 0.75) * ancho, azar(-1.5, -0.7) * alto));
      piezas.push(pieza(ancho, alto, azar(-0.75, -0.1) * ancho, azar(-1.5, -0.7) * alto));
    }
    for (let i = 0; i < 60; i += 1) piezas.push(pieza(azar(0, ancho), azar(-alto, 0), azar(-30, 30), azar(60, 160)));

    const inicio = win.performance.now();
    let previo = inicio;
    const detener = () => {
      win.cancelAnimationFrame(cuadro);
      win.removeEventListener('resize', medir);
      ctx.clearRect(0, 0, ancho, alto);
    };
    const pintar = (ahora) => {
      const dt = Math.min(0.05, Math.max(0, (ahora - previo) / 1000));
      const sigue = ahora - inicio < CONFETI_MS;
      let visibles = 0;
      previo = ahora;
      ctx.clearRect(0, 0, ancho, alto);
      piezas.forEach((p) => {
        p.vy = Math.min(p.vy + alto * 0.9 * dt, 190); // cae con velocidad máxima, como papel
        p.vx *= 1 - 0.9 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.giro += p.vgiro * dt;
        if (p.y > alto + 20) {
          if (!sigue) return;
          Object.assign(p, pieza(azar(0, ancho), -20, azar(-30, 30), azar(60, 160)));
        }
        visibles += 1;
        const grosor = p.lado * 0.6 * Math.cos(p.giro * 2);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.giro);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.lado / 2, -grosor / 2, p.lado, grosor);
        ctx.restore();
      });
      if (visibles) cuadro = win.requestAnimationFrame(pintar);
      else detener();
    };
    cuadro = win.requestAnimationFrame(pintar);
    return detener;
  }

  function quitar(win) {
    try { win.document.getElementById(ID)?.remove(); } catch (_) {}
  }

  function iniciar(win) {
    const doc = win.document;
    const storage = win.localStorage;
    if (!debeMostrar(storage, Date.now())) return false;
    const claveUsuario = clave(String(storage.getItem('id_user')).trim());
    // Si el equipo no deja guardar, no se muestra: saldría en cada ingreso.
    storage.setItem(`${claveUsuario}_prueba`, '1');
    storage.removeItem(`${claveUsuario}_prueba`);

    const capa = doc.createElement('div');
    capa.id = ID;
    capa.setAttribute('role', 'dialog');
    capa.setAttribute('aria-modal', 'true');
    capa.setAttribute('aria-labelledby', `${ID}-titulo`);
    capa.innerHTML = `<style>${ESTILO}</style><canvas aria-hidden="true"></canvas>
      <div class="s27-caja"><p class="s27-hola"></p><h1 id="${ID}-titulo">¡Feliz Año Nuevo <span>2027!</span></h1>
      <p class="s27-texto"><strong>SIA</strong> saluda a todos los trabajadores del minimarket y les desea un año lleno de salud, alegría y buenas ventas.</p>
      <button type="button">Continuar</button></div>`;
    const nombre = String(storage.getItem('username') || '').trim();
    capa.querySelector('.s27-hola').textContent = nombre ? `Hola, ${nombre}` : '';
    const boton = capa.querySelector('button');

    const estado = { abierto: Date.now(), ultimaLetra: 0, cerrado: 0 };
    let detenerConfeti = () => {};
    let focoPrevio = doc.activeElement;
    let abierto = true;

    // El foco vuelve al botón para que nada se escriba detrás; con tope, por si la pantalla de ventas insiste.
    let devoluciones = 0;
    const alEnfocar = (ev) => {
      if (capa.contains(ev.target)) return;
      focoPrevio = ev.target;
      devoluciones += 1;
      if (devoluciones <= 20) boton.focus();
    };
    // Van en window y en captura para que la tecla no llegue a la venta ni a la apertura de turno que está detrás.
    const alSoltar = (ev) => {
      ev.stopImmediatePropagation();
      if (!abierto) win.removeEventListener('keyup', alSoltar, true);
    };
    const alPresionar = (ev) => {
      const ahora = Date.now();
      if (!abierto) {
        if (sobraTrasCerrar({ key: ev.key, repeat: ev.repeat, ahora }, estado.cerrado)) {
          ev.stopImmediatePropagation();
          ev.preventDefault();
        } else { // ya es trabajo normal, también un código del lector: su Enter final debe pasar
          win.removeEventListener('keydown', alPresionar, true);
        }
        return;
      }
      if (!doc.contains(capa)) { cerrar(); return; }
      const accion = accionTecla({
        key: ev.key, repeat: ev.repeat, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, altKey: ev.altKey, ahora,
      }, estado);
      if (String(ev.key || '').length === 1) estado.ultimaLetra = ahora;
      ev.stopImmediatePropagation();
      if (accion === 'navegador') return;
      ev.preventDefault();
      if (accion === 'cerrar') cerrar(true);
    };

    function cerrar(conTecla) {
      if (!abierto) return;
      abierto = false;
      estado.cerrado = Date.now(); // alPresionar se retira solo con la próxima tecla normal
      if (!conTecla) win.removeEventListener('keyup', alSoltar, true);
      doc.removeEventListener('focusin', alEnfocar, true);
      capa.remove();
      try { storage.setItem(claveUsuario, '1'); } catch (_) {}
      try { detenerConfeti(); } catch (_) {}
      try { if (focoPrevio && focoPrevio !== doc.body) focoPrevio.focus(); } catch (_) {}
    }

    boton.addEventListener('click', () => cerrar());
    doc.body.appendChild(capa);
    win.addEventListener('keydown', alPresionar, true);
    win.addEventListener('keyup', alSoltar, true);
    doc.addEventListener('focusin', alEnfocar, true);
    boton.focus();
    try {
      if (!win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        detenerConfeti = confeti(win, capa.querySelector('canvas'));
      }
    } catch (_) {}
    return true;
  }

  return { iniciar, quitar, debeMostrar, accionTecla, sobraTrasCerrar, clave };
});
