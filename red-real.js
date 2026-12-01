/* red-real.js — ¿hay internet DE VERDAD?
   Con el paquete de datos agotado (o con la señal pegada) el celular sigue mostrando «4G» y el navegador dice
   navigator.onLine === true, así que la app esperaba a un servidor que nunca contesta. Este archivo:
   1) prueba la conexión con una petición mínima (manifest.json, ~0.5 KB) y un tope de 4 s;
   2) permite forzar el «Modo sin conexión» a mano (se guarda en el celular);
   3) hace que navigator.onLine refleje ese resultado, así TODA la app (cotizador, notas, sync…) lo respeta;
   4) avisa con los eventos «online»/«offline» cuando cambia el estado real.
   Debe cargarse antes que el resto de los scripts. */
(function(){
  'use strict';
  var CLAVE_MANUAL = 'gc_modo_offline_manual';
  var TOPE_MS = 4000, CADA_ONLINE_MS = 30000, CADA_OFFLINE_MS = 10000;
  var desc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
  function nativo(){ try { return desc && desc.get ? !!desc.get.call(navigator) : true; } catch(e){ return true; } }
  var manual = false;
  try { manual = localStorage.getItem(CLAVE_MANUAL) === '1'; } catch(e){}
  var sondeo = null;            // null = aún sin probar; true/false = resultado de la última prueba
  var ultimoEfectivo = null;
  var sondeando = false, temporizador = null;

  function efectivo(){
    if(manual) return false;
    if(!nativo()) return false;
    return sondeo === null ? true : sondeo;
  }
  try {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: efectivo });
  } catch(e){ /* si el navegador no deja redefinirlo, la app sigue con el valor nativo */ }

  function avisarSiCambio(){
    var ef = efectivo();
    if(ultimoEfectivo === null){ ultimoEfectivo = ef; return; }
    if(ef === ultimoEfectivo) return;
    ultimoEfectivo = ef;
    var ev = new Event(ef ? 'online' : 'offline'); ev.__gcRed = true;
    window.dispatchEvent(ev);
  }

  function urlSondeo(){
    var u = new URL('manifest.json', location.href);
    u.searchParams.set('__ping', String(Date.now()));   // el service worker deja pasar esta URL directo a la red
    return u.toString();
  }

  function probar(){
    if(sondeando) return Promise.resolve(efectivo());
    if(!nativo()){ sondeo = false; avisarSiCambio(); return Promise.resolve(false); }
    sondeando = true;
    var ctl = new AbortController(), t = setTimeout(function(){ ctl.abort(); }, TOPE_MS);
    return fetch(urlSondeo(), { cache: 'no-store', signal: ctl.signal })
      .then(function(r){ return r.ok ? r.text() : null; })
      .then(function(txt){ sondeo = !!(txt && txt.trim().charAt(0) === '{'); })   // un portal cautivo devuelve HTML: no cuenta
      .catch(function(){ sondeo = false; })
      .then(function(){ clearTimeout(t); sondeando = false; avisarSiCambio(); programar(); return efectivo(); });
  }
  function programar(){
    clearTimeout(temporizador);
    temporizador = setTimeout(function(){ if(!document.hidden) probar(); else programar(); }, (sondeo === false || manual) ? CADA_OFFLINE_MS : CADA_ONLINE_MS);
  }

  window.addEventListener('online', function(e){ if(!e.__gcRed) probar(); });
  window.addEventListener('offline', function(e){ if(!e.__gcRed){ sondeo = false; avisarSiCambio(); } });
  document.addEventListener('visibilitychange', function(){ if(!document.hidden) probar(); });

  window.GCRed = {
    probar: probar,
    manual: function(){ return manual; },
    /** Activa o desactiva el modo sin conexión forzado. Con false vuelve a probar la red real. */
    ponerManual: function(v){
      manual = !!v;
      try { if(manual) localStorage.setItem(CLAVE_MANUAL, '1'); else localStorage.removeItem(CLAVE_MANUAL); } catch(e){}
      avisarSiCambio();
      if(!manual) probar(); else programar();
    },
    /** Úsalo tras un fetch que falló por red: marca «sin red» ya, sin esperar a la siguiente prueba. */
    reportarFallo: function(){ if(sondeo !== false){ sondeo = false; avisarSiCambio(); programar(); } },
    estado: function(){ return { efectivo: efectivo(), nativo: nativo(), sondeo: sondeo, manual: manual }; }
  };
  ultimoEfectivo = efectivo();
  probar();
})();
