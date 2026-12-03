/* diagnostico.js — «Diagnóstico sin conexión»
   Revisa en el propio celular si la app está lista para trabajar sin internet y dice QUÉ falta (en lugar de «no funcionó»).
   Se abre desde ☰ → Diagnóstico sin conexión. Todo se calcula en el aparato; no envía nada. */
(function () {
'use strict';

const CRITICOS = ['./', './index.html', './cotizador.js', './nota-venta.js', './visitas.js', './red-real.js', './manifest.json'];   // sw.js no va aquí: el navegador guarda el service worker por su cuenta, no en la caché de archivos
const LIBRERIAS = [
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js', 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js', 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore-compat.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js'
];
const OK = '✅', AV = '⚠️', MAL = '❌';
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nombreCorto = u => String(u).replace(/^https?:\/\//, '').split('/').slice(-1)[0] || String(u);
const mb = b => (b / 1048576).toFixed(b > 1e8 ? 0 : 1) + ' MB';
const g = f => { try { return f(); } catch (e) { return undefined; } };

async function revisar() {
  const r = [];   // { nivel, titulo, detalle }
  const add = (nivel, titulo, detalle) => r.push({ nivel: nivel, titulo: titulo, detalle: detalle || '' });

  add(OK, 'Versión de la app cargada', g(() => APP_BUILD) || 'desconocida');

  // 1) Red
  const manual = g(() => localStorage.getItem('gc_modo_offline_manual') === '1');
  add(navigator.onLine ? OK : AV, 'Conexión', (navigator.onLine ? 'La app cree que HAY internet' : 'La app está SIN internet') + (manual ? ' (modo sin conexión activado a mano)' : ''));

  // 2) Service worker
  let reg = null;
  try { reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null; } catch (e) {}
  if (!('serviceWorker' in navigator)) add(MAL, 'Service worker', 'Este navegador no lo permite: sin él la app NO abre sin internet.');
  else if (!reg) add(MAL, 'Service worker', 'No está registrado. Abre la app con internet y recárgala una vez.');
  else add(navigator.serviceWorker.controller ? OK : AV, 'Service worker', (reg.active ? 'Activo' : 'Instalándose') + (navigator.serviceWorker.controller ? ' y controlando esta pantalla' : ' pero esta pantalla aún no está controlada: recarga la app una vez con internet'));

  // 3) Archivos de la app guardados
  try {
    const claves = await caches.keys(), shells = claves.filter(k => k.indexOf('rutas-gc-shell') === 0);
    if (!shells.length) add(MAL, 'Archivos de la app guardados', 'No hay copia guardada. Abre la app con buena señal y espera a que cargue completa.');
    else {
      const faltan = [];
      for (const u of CRITICOS) { if (!(await caches.match(new URL(u, location.href).href, { ignoreSearch: true }))) faltan.push(nombreCorto(u === './' ? 'index.html' : u)); }
      add(faltan.length ? MAL : OK, 'Archivos de la app guardados', faltan.length ? 'Faltan: ' + [...new Set(faltan)].join(', ') + '. Sin ellos la app puede no abrir.' : 'Completos (' + shells.join(', ') + ')');
      const faltanL = []; for (const u of LIBRERIAS) { if (!(await caches.match(u))) faltanL.push(nombreCorto(u)); }
      add(faltanL.length ? MAL : OK, 'Librerías (mapa, Firebase, PDF)', faltanL.length ? 'Faltan: ' + faltanL.join(', ') + '. Sin ellas el mapa o el arranque fallan sin internet.' : 'Todas guardadas');
    }
    const tiles = claves.indexOf('rutas-gc-tiles-v1') >= 0 ? (await (await caches.open('rutas-gc-tiles-v1')).keys()).length : 0;
    add(tiles > 200 ? OK : tiles > 0 ? AV : MAL, 'Mosaicos del mapa guardados', tiles + ' en este aparato' + (tiles > 200 ? '' : '. Con Wi‑Fi abre ☰ → Mapas descargados → «Guardar mapa para trabajar sin internet» para ver el mapa sin internet.'));
  } catch (e) { add(AV, 'Caché del navegador', 'No se pudo revisar: ' + (e && e.message)); }

  // 4) Espacio
  try {
    const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null, pers = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
    if (est) add((est.quota - est.usage) < 50 * 1048576 ? AV : OK, 'Espacio del aparato para la app', 'Usa ' + mb(est.usage) + ' de ' + mb(est.quota) + (pers === false ? ' · el navegador PUEDE borrar estos datos si falta espacio' : pers ? ' · protegido contra borrado' : ''));
  } catch (e) {}

  // 5) Datos locales
  const pr = g(() => prospectos) || [];
  add(pr.length ? OK : MAL, 'Ubicaciones (prospectos) en este aparato', pr.length + ' (' + pr.filter(p => p.origen === 'DENUE').length + ' del DENUE)');
  const ses = g(() => JSON.parse(localStorage.getItem(SESION_MAPS_KEY) || 'null'));
  if (!ses) add(MAL, 'Sesión guardada', 'No hay sesión guardada: sin internet no podrás entrar. Inicia sesión una vez con internet.');
  else add(ses.accesoOffline ? OK : AV, 'Sesión guardada', 'Cuenta ' + (ses.correo || '?') + (ses.accesoOffline ? ' · acceso sin conexión permitido' : ' · SIN permiso de acceso sin conexión'));

  const claves = [['PRECIOS_RUTA_KEY', 'Precios de venta'], ['EXISTENCIAS_ORIGEN_KEY', 'Existencias por origen'], ['PRECIOS_VENTA_KEY2', 'Lista de precios (cotizador)'], ['PROMOS_KEY', 'Promociones'], ['DESC_BAJAJ_KEY', 'Descuento Bajaj'], ['INV_GC_CACHE_KEY', 'Inventario']];
  let almacen = null; try { almacen = almacenGC; } catch (e) {}
  if (almacen) {
    for (const par of claves) {
      const k = g(() => eval(par[0])); if (!k) continue;
      let c = null; try { c = await almacen.get(k); } catch (e) {}
      const t = c && (c.t || c.ts), n = c ? (Array.isArray(c) ? c.length : c.datos ? Object.keys(c.datos).length : c.inv ? Object.keys(c.inv).length : 0) : 0;
      add(c ? OK : AV, par[1] + ' guardado(a)', c ? (n ? n + ' registros' : 'sí') + (t ? ' · bajado el ' + new Date(t).toLocaleString('es-MX') : '') : 'No hay copia: sin internet no se podrá cotizar con esto. Ábrela una vez con internet.');
    }
  }

  // 6) Visitas
  const v = g(() => window.Visitas && Visitas.resumen());
  if (v) add(v.errorAlmacen ? MAL : OK, 'Visitas y plan semanal', v.visitas + ' visitas, ' + v.planes + ' planes' + (v.errorAlmacen ? ' · el almacén local falló: las visitas no se guardarán' : '') + (v.pendientesEnvio ? ' · ' + v.pendientesEnvio + ' por enviar' : '') + (v.errSync ? ' · sync: ' + v.errSync : '') + (v.ultSync ? ' · último envío ' + new Date(v.ultSync).toLocaleString('es-MX') : ''));

  // 7) Firebase
  add(g(() => firebaseVentaRutaListo) ? OK : AV, 'Firebase (notas de venta y sync)', g(() => firebaseVentaRutaListo) ? 'Autenticado' : 'Sin autenticar (normal sin internet; con internet revisa la consola)');
  return r;
}

let ov = null;
async function abrir() {
  if (ov) ov.remove();
  ov = document.createElement('div');
  ov.style.cssText = 'position:fixed;inset:0;z-index:3200;background:rgba(0,0,0,.6);display:flex;align-items:flex-end;justify-content:center';
  ov.innerHTML = '<div style="background:var(--surface);color:var(--text);width:100%;max-width:560px;max-height:92vh;border-radius:18px 18px 0 0;display:flex;flex-direction:column;overflow:hidden"><div style="display:flex;align-items:center;padding:14px 16px;border-bottom:1px solid var(--line);font-weight:700;font-size:16px">Diagnóstico sin conexión<button data-x style="margin-left:auto;background:none;border:0;color:var(--text);font-size:22px;min-width:44px;min-height:44px" aria-label="Cerrar">✕</button></div><div id="dgB" style="padding:12px 16px;overflow:auto;flex:1;font-size:14px">Revisando…</div><div style="padding:12px 16px;border-top:1px solid var(--line);display:flex;gap:8px"><button class="btn" data-re style="flex:1;min-height:44px">Volver a revisar</button><button class="btn primary" data-cp style="flex:2;min-height:44px">Copiar reporte</button></div></div>';
  document.body.appendChild(ov);
  let datos = [];
  const pintar = async () => {
    const box = ov && ov.querySelector('#dgB'); if (box) box.textContent = 'Revisando…';
    datos = await revisar(); if (!ov) return;
    const malos = datos.filter(d => d.nivel === MAL).length, av = datos.filter(d => d.nivel === AV).length;
    ov.querySelector('#dgB').innerHTML = `<div style="font-weight:700;margin-bottom:10px">${malos ? MAL + ' ' + malos + ' problema' + (malos === 1 ? '' : 's') + ' para trabajar sin internet' : av ? AV + ' Casi listo: ' + av + ' aviso' + (av === 1 ? '' : 's') : OK + ' Listo para trabajar sin internet'}</div>` +
      datos.map(d => `<div style="padding:8px 0;border-top:1px solid var(--line)"><div style="font-weight:700">${d.nivel} ${esc(d.titulo)}</div><div style="font-size:12px;color:var(--text-dim)">${esc(d.detalle)}</div></div>`).join('');
  };
  ov.onclick = async e => {
    const t = e.target.closest('button');
    if (!t) { if (e.target === ov) { ov.remove(); ov = null; } return; }
    if (t.hasAttribute('data-x')) { ov.remove(); ov = null; return; }
    if (t.hasAttribute('data-re')) return pintar();
    if (t.hasAttribute('data-cp')) {
      const txt = 'Diagnóstico sin conexión · ' + new Date().toLocaleString('es-MX') + '\n' + datos.map(d => d.nivel + ' ' + d.titulo + ': ' + d.detalle).join('\n');
      try { await navigator.clipboard.writeText(txt); t.textContent = 'Copiado ✓'; } catch (err) { window.prompt('Copia este reporte:', txt); }
    }
  };
  pintar();
}

document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('#btnDiagnostico'); if (b) { e.preventDefault(); abrir(); } });
window.DiagnosticoOffline = { abrir: abrir, revisar: revisar };
})();
