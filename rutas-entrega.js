/* rutas-entrega.js — Rutas de ENTREGA con folios de cotización, iguales en todos tus dispositivos.
   · Se arma la ruta (en la PC o en el celular), se le asignan folios a cada parada y se guarda.
   · Vive en Firestore (colección `rutas_entrega`, una por cuenta): lo que haces en la PC aparece en el celular,
     y viceversa. Firestore ya guarda en el aparato lo último que vio, así que la ruta (con sus folios y
     productos) se abre SIN internet; lo que marques como «Entregado» sin señal se envía solo al volver.
   · Usa globales de Maps solo al ejecutarse: usuarioActual, tokenActual, LOGIN_API_URL, dbVentaRuta, prospectos,
     rutaCalculada, mostrarToast, renderRuta, telefonoDeProspecto, cargarRutaDeEntregas. */
(function () {
'use strict';

const COL = 'rutas_entrega';
const usr = () => { try { return String(usuarioActual || '').toLowerCase().trim(); } catch (e) { return ''; } };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toast = m => { try { mostrarToast(m); } catch (e) { try { alert(m); } catch (_) {} } };
const moneda = n => '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hoyIso = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fechaCorta = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? Number(m[3]) + ' ' + MES[Number(m[2]) - 1] : ''; };
const soloDig = s => String(s || '').replace(/\D/g, '');
const telDe = p => { try { return typeof telefonoDeProspecto === 'function' ? String(telefonoDeProspecto(p) || '') : String(p.telefono || ''); } catch (e) { return String(p.telefono || ''); } };
const limpiaK = s => 'k' + String(s == null ? '' : s).replace(/[^A-Za-z0-9_-]/g, '_');
const kEntrega = (pid, folio) => limpiaK(pid) + '__' + limpiaK(folio || 'parada');

/* ───────────── Estado local + espejo en el aparato ───────────── */
let rutas = [], unsub = null, usuarioSub = '', errorSync = '';
const LS = () => 'gc_rutas_entrega_v1:' + usr();
const LS_COT = () => 'gc_rutas_cot_cache_v1:' + usr();
function leerEspejo() { try { return JSON.parse(localStorage.getItem(LS()) || '[]') || []; } catch (e) { return []; } }
function guardarEspejo() { try { localStorage.setItem(LS(), JSON.stringify(rutas)); } catch (e) {} }
function leerCotCache() { try { return JSON.parse(localStorage.getItem(LS_COT()) || '[]') || []; } catch (e) { return []; } }
function recordarCot(lista) {
  try {
    const mapa = {}; leerCotCache().concat(lista).forEach(c => { if (c && c.folio) mapa[c.folio] = c; });
    localStorage.setItem(LS_COT(), JSON.stringify(Object.values(mapa).slice(-300)));
  } catch (e) {}
}

// Entregas: se fusiona por llave y gana la marca más reciente (así PC y celular no se pisan).
function fusionarEntregas(a, b) {
  const out = Object.assign({}, a || {});
  Object.keys(b || {}).forEach(k => { if (!out[k] || (b[k] && (b[k].ts || 0) >= (out[k].ts || 0))) out[k] = b[k]; });
  return out;
}
function ordenar() { rutas.sort((x, y) => (y.actualizada || 0) - (x.actualizada || 0)); }

function iniciarSync() {
  const u = usr(); if (!u || u === usuarioSub) return;
  if (unsub) { try { unsub(); } catch (e) {} unsub = null; }
  usuarioSub = u; errorSync = ''; rutas = leerEspejo(); ordenar();
  try {
    unsub = dbVentaRuta.collection(COL).where('owner', '==', u).onSnapshot(snap => {
      errorSync = '';
      if (snap.metadata && snap.metadata.fromCache && snap.empty && rutas.length) return;   // sin caché disponible: no borrar lo que ya se tiene
      const remotas = []; snap.forEach(d => remotas.push(d.data()));
      const previas = {}; rutas.forEach(r => { previas[r.id] = r; });
      rutas = remotas.map(r => { const p = previas[r.id]; return p ? Object.assign({}, r, { entregas: fusionarEntregas(p.entregas, r.entregas) }) : r; });
      ordenar(); guardarEspejo(); refrescarVistas();
    }, err => {
      errorSync = (err && err.code) || 'error'; refrescarVistas();
    });
  } catch (e) { errorSync = 'error'; }
  refrescarVistas();
}
setInterval(iniciarSync, 3000);
window.addEventListener('online', () => refrescarVistas());
window.addEventListener('offline', () => refrescarVistas());

function estadoSyncTexto() {
  if (errorSync === 'permission-denied') return '⚠️ No se pueden sincronizar: faltan permisos en Firestore para la colección rutas_entrega. Lo que guardes se queda en este celular.';
  if (errorSync) return '⚠️ No se pudo sincronizar ahora. Lo que guardes se queda en este celular y se envía después.';
  if (!navigator.onLine) return 'Sin conexión: la ruta ya está en este celular; lo que marques se envía solo al volver la señal.';
  return 'Sincronizada entre tus dispositivos.';
}

function falloEscritura(e) {
  if (e && e.code === 'permission-denied') { errorSync = 'permission-denied'; toast('No se pudo sincronizar: faltan permisos en Firestore (rutas_entrega). Se guardó en este celular.'); }
  else toast('Se guardó en este celular; se enviará cuando haya conexión.');
  refrescarVistas();
}

/* ───────────── Operaciones ───────────── */
function guardarRuta(r) {
  r.owner = usr(); r.actualizada = Date.now();
  const i = rutas.findIndex(x => x.id === r.id);
  if (i >= 0) rutas[i] = Object.assign({}, rutas[i], r, { entregas: fusionarEntregas(rutas[i].entregas, r.entregas) }); else rutas.push(r);
  ordenar(); guardarEspejo();
  const payload = Object.assign({}, r); delete payload.entregas;   // las entregas se escriben aparte y se fusionan
  let p;
  try { p = dbVentaRuta.collection(COL).doc(r.id).set(Object.assign({ entregas: {} }, payload), { merge: true }); } catch (e) { falloEscritura(e); return Promise.resolve(); }
  return Promise.resolve(p).catch(falloEscritura);
}
function eliminarRuta(id) {
  rutas = rutas.filter(r => r.id !== id); guardarEspejo();
  if (rutaCalculadaId() === id) { try { rutaCalculada.entregaId = null; } catch (e) {} }
  try { Promise.resolve(dbVentaRuta.collection(COL).doc(id).delete()).catch(falloEscritura); } catch (e) { falloEscritura(e); }
  refrescarVistas();
}
function marcar(rutaId, key, valor) {
  const r = rutas.find(x => x.id === rutaId); if (!r) return;
  const ts = Date.now(), marca = { v: !!valor, ts: ts, por: usr() };
  r.entregas = Object.assign({}, r.entregas, { [key]: marca }); r.actualizada = ts; guardarEspejo();
  try { Promise.resolve(dbVentaRuta.collection(COL).doc(rutaId).set({ entregas: { [key]: marca }, actualizada: ts }, { merge: true })).catch(falloEscritura); } catch (e) { falloEscritura(e); }
  const pr = progreso(r);
  if (valor && pr.hechas >= pr.total) toast('Ruta completa: ' + pr.total + ' de ' + pr.total + ' entregas');
  refrescarVistas();
}

/* ───────────── Avance ───────────── */
function elementos(r) {
  const out = [];
  (r.paradas || []).forEach(p => {
    const f = p.folios || [];
    if (!f.length) out.push({ key: kEntrega(p.pid, ''), pid: p.pid, folio: null });
    else f.forEach(x => out.push({ key: kEntrega(p.pid, x.folio), pid: p.pid, folio: x }));
  });
  return out;
}
const esEntregado = (r, k) => !!(r.entregas && r.entregas[k] && r.entregas[k].v);
function progreso(r) { const it = elementos(r); return { hechas: it.filter(i => esEntregado(r, i.key)).length, total: it.length }; }
const paradaCompleta = (r, p) => elementos({ paradas: [p], entregas: r.entregas }).every(i => esEntregado(r, i.key));
function rutaCalculadaId() { try { return rutaCalculada && rutaCalculada.entregaId || null; } catch (e) { return null; } }
function rutaActiva() { const id = rutaCalculadaId(); return id ? rutas.find(r => r.id === id) || null : null; }

function siguientePendiente() {
  const r = rutaActiva(); if (!r) return null;
  const sp = (r.paradas || []).find(p => !paradaCompleta(r, p)); if (!sp) return null;
  try { return rutaCalculada.paradas.find(x => String(x.id) === String(sp.pid)) || { id: sp.pid, lat: sp.lat, lng: sp.lng, nombre: sp.nombre }; } catch (e) { return null; }
}

/* ───────────── Estilos ───────────── */
function estilos() {
  if (document.getElementById('re-estilos')) return;
  const s = document.createElement('style'); s.id = 're-estilos';
  s.textContent = `
  .re-folios{margin-top:8px}
  .re-f{background:var(--surface-2);border-radius:10px;padding:8px 10px;margin-top:6px}
  .re-f.ok{opacity:.65}
  .re-fh{font-size:13px;display:flex;gap:6px;flex-wrap:wrap;align-items:baseline}
  .re-fh .t{margin-left:auto;font-weight:700}
  .re-f details{font-size:12px;color:var(--text-dim);margin:4px 0}
  .re-f details div{padding:1px 0}
  .re-ent{min-height:40px;width:100%;margin-top:4px;border:0;border-radius:9px;font-weight:700;font-size:13px;background:var(--accent);color:var(--accent-ink)}
  .re-f.ok .re-ent{background:transparent;color:var(--text-dim);border:1px solid var(--line)}
  .re-ov{position:fixed;inset:0;z-index:3000;background:rgba(0,0,0,.6);display:flex;align-items:flex-end;justify-content:center}
  .re-ov.alto{z-index:3100}
  .re-card{background:var(--surface);color:var(--text);width:100%;max-width:560px;max-height:92vh;border-radius:18px 18px 0 0;display:flex;flex-direction:column;overflow:hidden}
  @media(min-width:768px){.re-ov{align-items:center}.re-card{border-radius:18px}}
  .re-h{display:flex;align-items:center;gap:8px;padding:14px 16px;border-bottom:1px solid var(--line);font-weight:700;font-size:16px}
  .re-h button{margin-left:auto;background:none;border:0;color:var(--text);font-size:22px;min-width:44px;min-height:44px}
  .re-b{padding:12px 16px;overflow:auto;flex:1}
  .re-pie{padding:12px 16px;border-top:1px solid var(--line);display:flex;gap:8px}
  .re-pie .btn,.re-b .btn{flex:1}
  .re-in{width:100%;min-height:44px;border-radius:10px;border:1px solid var(--line);background:var(--surface-2);color:var(--text);padding:0 12px;font-size:16px;margin:4px 0 10px}
  .re-par{border:1px solid var(--line);border-radius:12px;padding:10px;margin-bottom:10px}
  .re-par .n{font-weight:700;font-size:14px}
  .re-chip{display:inline-flex;align-items:center;gap:6px;background:var(--surface-2);border-radius:999px;padding:6px 6px 6px 12px;margin:6px 6px 0 0;font-size:13px}
  .re-chip button{border:0;background:none;color:var(--text-dim);font-size:16px;min-width:28px;min-height:28px}
  .re-chip.sug{background:transparent;border:1px dashed var(--teal);padding:6px 12px;color:var(--text)}
  .re-res{border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:8px;font-size:13px}
  .re-res b{font-size:14px}
  .re-prog{height:6px;border-radius:3px;background:var(--surface-2);margin:8px 0}
  .re-prog i{display:block;height:100%;border-radius:3px;background:var(--accent)}
  .re-dim{font-size:12px;color:var(--text-dim)}`;
  document.head.appendChild(s);
}
function overlay(clase) { estilos(); const o = document.createElement('div'); o.className = 're-ov ' + (clase || ''); document.body.appendChild(o); return o; }

/* ───────────── Búsqueda de cotizaciones (servidor, con respaldo de las ya vistas) ───────────── */
const compacta = c => ({
  folio: String(c.folio || ''), cliente: String(c.cliente || ''), telefono: String(c.telefono || ''), total: Number(c.total) || 0, estado: String(c.estado || ''),
  items: (c.items || []).slice(0, 60).map(it => ({ c: Number(it.cantidad) || 1, d: String(it.descripcion || it.sku || '').slice(0, 90), s: String(it.sku || '') }))
});
async function buscarCot(texto) {
  const t = String(texto || '').trim(), tn = t.toLowerCase();
  const local = () => leerCotCache().filter(c => !tn || [c.folio, c.cliente, c.telefono].join(' ').toLowerCase().indexOf(tn) !== -1).slice(0, 30);
  if (!navigator.onLine) return { ok: true, offline: true, lista: local() };
  const ctl = new AbortController(), corte = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(LOGIN_API_URL, { method: 'POST', mode: 'cors', headers: { 'Content-Type': 'text/plain' }, signal: ctl.signal,
      body: JSON.stringify({ action: 'consultarCotizaciones', correo: usuarioActual, token: tokenActual, filtros: { pagina: 1, texto: t, estado: '' } }) });
    const rs = await r.json();
    if (!rs || !rs.success) return { ok: false, mensaje: (rs && rs.message) || 'No se pudieron consultar las cotizaciones.', lista: local() };
    const lista = (rs.cotizaciones || []).map(compacta); recordarCot(lista);
    return { ok: true, lista: lista };
  } catch (e) { return { ok: true, offline: true, lista: local() }; }
  finally { clearTimeout(corte); }
}

/* ───────────── Editor: folios por parada ───────────── */
let ed = null, ovEd = null;
function abrirEditor() {
  let paradas; try { paradas = rutaCalculada && rutaCalculada.paradas; } catch (e) {}
  if (!paradas || !paradas.length) { toast('Primero calcula una ruta'); return; }
  const ex = rutaActiva();
  ed = {
    id: ex ? ex.id : 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    nombre: ex ? ex.nombre : 'Entregas ' + fechaCorta(hoyIso()), fecha: ex ? ex.fecha : hoyIso(), creada: ex ? ex.creada : Date.now(), entregas: ex ? ex.entregas || {} : {},
    paradas: paradas.map(p => {
      const prev = ex && (ex.paradas || []).find(x => String(x.pid) === String(p.id));
      return { pid: p.id, nombre: p.nombre || '', lat: p.lat, lng: p.lng, municipio: p.municipio || '', estatus: p.estatus || '', telefono: telDe(p), folios: prev ? (prev.folios || []).slice() : [] };
    }),
    sug: {}
  };
  if (ovEd) ovEd.remove(); ovEd = overlay();
  pintarEditor(); sugerir();
}
function cerrarEditor() { if (ovEd) { ovEd.remove(); ovEd = null; } ed = null; }
function pintarEditor() {
  if (!ed || !ovEd) return;
  const par = ed.paradas.map((p, i) => {
    const chips = p.folios.map(f => `<span class="re-chip"><b>${esc(f.folio)}</b>${f.total ? ' · ' + moneda(f.total) : ''}<button data-re-quita="${i}|${esc(f.folio)}" aria-label="Quitar folio">✕</button></span>`).join('');
    const sug = (ed.sug[p.pid] || []).filter(c => !p.folios.some(f => f.folio === c.folio))
      .map(c => `<button class="re-chip sug" data-re-sug="${i}|${esc(c.folio)}">＋ ${esc(c.folio)}${c.total ? ' · ' + moneda(c.total) : ''} <span class="re-dim">sugerido por teléfono</span></button>`).join('');
    return `<div class="re-par"><div class="n">${i + 1}. ${esc(p.nombre)}</div><div class="re-dim">${esc(p.municipio)}${p.telefono ? ' · ' + esc(p.telefono) : ''}</div>
      <div>${chips}${sug}</div><button class="btn" data-re-add="${i}" style="margin-top:8px;width:100%">＋ Folio</button></div>`;
  }).join('');
  ovEd.innerHTML = `<div class="re-card"><div class="re-h">📦 Ruta de entregas<button data-re-cierra aria-label="Cerrar">✕</button></div>
    <div class="re-b"><label class="re-dim">Nombre</label><input class="re-in" id="reNombre" value="${esc(ed.nombre)}" maxlength="60">
    <label class="re-dim">Fecha</label><input class="re-in" id="reFecha" type="date" value="${esc(ed.fecha)}">
    <div class="re-dim" style="margin-bottom:10px">Asigna a cada parada los folios que vas a entregar. Al guardar, la ruta aparece en todos tus dispositivos con sus productos y funciona sin internet.</div>${par}</div>
    <div class="re-pie"><button class="btn" data-re-cierra>Cancelar</button><button class="btn primary" data-re-guarda style="flex:2">Guardar ruta de entregas</button></div></div>`;
  ovEd.onclick = e => {
    const t = e.target.closest('button'); if (!t) { if (e.target === ovEd) cerrarEditor(); return; }
    if (t.hasAttribute('data-re-cierra')) return cerrarEditor();
    if (t.hasAttribute('data-re-guarda')) return guardarDesdeEditor();
    if (t.dataset.reAdd != null) return abrirPicker(Number(t.dataset.reAdd));
    if (t.dataset.reQuita) { const [i, f] = t.dataset.reQuita.split('|'); const p = ed.paradas[Number(i)]; p.folios = p.folios.filter(x => x.folio !== f); return pintarEditor(); }
    if (t.dataset.reSug) { const [i, f] = t.dataset.reSug.split('|'); const p = ed.paradas[Number(i)]; const c = (ed.sug[p.pid] || []).find(x => x.folio === f); if (c && !p.folios.some(x => x.folio === f)) p.folios.push(c); return pintarEditor(); }
  };
}
async function sugerir() {   // coincidencia automática por teléfono (la confirmas con un toque)
  if (!navigator.onLine || !ed) return;
  const miEd = ed;
  for (const p of miEd.paradas.slice(0, 20)) {
    const d = soloDig(p.telefono).slice(-10); if (d.length < 7) continue;
    const r = await buscarCot(d); if (ed !== miEd) return;
    const lista = (r.lista || []).filter(c => soloDig(c.telefono).slice(-10) === d);
    if (lista.length) { miEd.sug[p.pid] = lista.slice(0, 4); pintarEditor(); }
  }
}
function guardarDesdeEditor() {
  if (!ed) return;
  ed.nombre = (document.getElementById('reNombre').value || '').trim() || 'Entregas ' + fechaCorta(ed.fecha);
  ed.fecha = document.getElementById('reFecha').value || hoyIso();
  const r = { id: ed.id, nombre: ed.nombre, fecha: ed.fecha, creada: ed.creada, entregas: ed.entregas, paradas: ed.paradas.map(p => ({ pid: p.pid, nombre: p.nombre, lat: p.lat, lng: p.lng, municipio: p.municipio, estatus: p.estatus, telefono: p.telefono, folios: p.folios })) };
  const n = r.paradas.reduce((a, p) => a + p.folios.length, 0);
  guardarRuta(r);
  try { rutaCalculada.entregaId = r.id; } catch (e) {}
  cerrarEditor();
  toast('Ruta de entregas guardada' + (n ? ' · ' + n + ' folio' + (n === 1 ? '' : 's') : '') + '. ' + (navigator.onLine ? 'Ya está en tus otros dispositivos.' : 'Se enviará al volver la señal.'));
  refrescarVistas();
}

/* Selector de folio */
let ovPick = null;
function abrirPicker(i) {
  if (!ed) return;
  const p = ed.paradas[i]; if (ovPick) ovPick.remove(); ovPick = overlay('alto');
  ovPick.innerHTML = `<div class="re-card"><div class="re-h">Folio para ${esc(p.nombre)}<button data-re-pcierra aria-label="Cerrar">✕</button></div>
    <div class="re-b"><input class="re-in" id="reBusca" placeholder="Folio, cliente o teléfono" value="${esc(soloDig(p.telefono).slice(-10))}" autocomplete="off">
    <div id="reRes" class="re-dim">Buscando…</div></div>
    <div class="re-pie"><button class="btn" id="reManual">Escribir folio a mano</button></div></div>`;
  let seq = 0, timer = null, ultima = [];
  const pintar = (r, texto) => {
    ultima = r.lista || [];
    const box = ovPick && ovPick.querySelector('#reRes'); if (!box) return;
    const aviso = (r.offline ? '<div class="re-dim" style="margin-bottom:8px">Sin conexión: solo se muestran cotizaciones que ya habías consultado en este celular.</div>' : '') + (r.mensaje ? `<div class="re-dim" style="margin-bottom:8px">${esc(r.mensaje)}</div>` : '');
    box.innerHTML = aviso + (ultima.length ? ultima.map((c, k) => `<div class="re-res" data-k="${k}"><b>${esc(c.folio)}</b> · ${esc(c.cliente)} <span style="float:right;font-weight:700">${moneda(c.total)}</span>
      <div class="re-dim">${esc(c.estado)}${c.telefono ? ' · ' + esc(c.telefono) : ''} · ${(c.items || []).length} producto${(c.items || []).length === 1 ? '' : 's'}</div><button class="btn primary" data-re-elige="${k}" style="margin-top:6px;width:100%">Agregar</button></div>`).join('') : '<div class="re-dim">Sin resultados' + (texto ? ' para «' + esc(texto) + '»' : '') + '.</div>');
  };
  const buscar = async () => {
    const texto = ovPick.querySelector('#reBusca').value, mi = ++seq;
    const r = await buscarCot(texto); if (mi !== seq || !ovPick) return; pintar(r, texto);
  };
  ovPick.querySelector('#reBusca').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(buscar, 450); });
  ovPick.onclick = e => {
    const t = e.target.closest('button');
    if (!t) { if (e.target === ovPick) { ovPick.remove(); ovPick = null; } return; }
    if (t.hasAttribute('data-re-pcierra')) { ovPick.remove(); ovPick = null; return; }
    if (t.dataset.reElige != null) {
      const c = ultima[Number(t.dataset.reElige)];
      if (c && !p.folios.some(x => x.folio === c.folio)) p.folios.push(c);
      ovPick.remove(); ovPick = null; pintarEditor(); return;
    }
    if (t.id === 'reManual') {
      const f = (prompt('Folio de la cotización (ej. M00086):') || '').trim().toUpperCase();
      if (f && !p.folios.some(x => x.folio === f)) p.folios.push({ folio: f, cliente: '', telefono: '', total: 0, estado: '', items: [], manual: true });
      ovPick.remove(); ovPick = null; pintarEditor();
    }
  };
  buscar();
}

/* ───────────── Mis rutas de entrega ───────────── */
let ovLista = null;
function abrirLista() { if (ovLista) ovLista.remove(); ovLista = overlay(); pintarLista(); }
function cerrarLista() { if (ovLista) { ovLista.remove(); ovLista = null; } }
function pintarLista() {
  if (!ovLista) return;
  const cards = rutas.map(r => {
    const pr = progreso(r), pct = pr.total ? Math.round(pr.hechas * 100 / pr.total) : 0;
    return `<div class="re-par"><div class="n">${esc(r.nombre)}</div><div class="re-dim">${esc(fechaCorta(r.fecha))} · ${(r.paradas || []).length} parada${(r.paradas || []).length === 1 ? '' : 's'} · ${pr.hechas} de ${pr.total} entregado${pr.total === 1 ? '' : 's'}</div>
      <div class="re-prog"><i style="width:${pct}%"></i></div>
      <div style="display:flex;gap:8px"><button class="btn primary" data-re-abre="${esc(r.id)}" style="flex:3">Abrir ruta</button><button class="btn" data-re-borra="${esc(r.id)}" aria-label="Eliminar ruta">🗑</button></div></div>`;
  }).join('');
  ovLista.innerHTML = `<div class="re-card"><div class="re-h">📦 Mis rutas de entrega<button data-re-lcierra aria-label="Cerrar">✕</button></div>
    <div class="re-b"><div class="re-dim" style="margin-bottom:10px">${esc(estadoSyncTexto())}</div>${cards || '<div class="re-dim">Aún no tienes rutas de entrega. Calcula una ruta, toca «Folios y guardar ruta de entregas» y aparecerá aquí en todos tus dispositivos.</div>'}</div></div>`;
  ovLista.onclick = e => {
    const t = e.target.closest('button');
    if (!t) { if (e.target === ovLista) cerrarLista(); return; }
    if (t.hasAttribute('data-re-lcierra')) return cerrarLista();
    if (t.dataset.reAbre) { cargar(t.dataset.reAbre); return; }
    if (t.dataset.reBorra) {
      const r = rutas.find(x => x.id === t.dataset.reBorra);
      if (r && confirm('¿Eliminar la ruta «' + r.nombre + '»? Se borra de todos tus dispositivos.')) eliminarRuta(r.id);
    }
  };
}
function cargar(id) {
  const r = rutas.find(x => x.id === id); if (!r) return;
  let lista = []; try { lista = prospectos || []; } catch (e) {}
  const paradas = (r.paradas || []).map(p => {
    const vivo = lista.find(x => String(x.id) === String(p.pid));
    return vivo ? vivo : { id: p.pid, nombre: p.nombre, lat: p.lat, lng: p.lng, municipio: p.municipio, estatus: p.estatus || 'nuevo', telefono: p.telefono };
  });
  cerrarLista();
  try { cargarRutaDeEntregas(paradas, r.id); } catch (e) { toast('No se pudo abrir la ruta'); }
}

/* ───────────── Piezas que se insertan en la hoja «Ruta» de Maps ───────────── */
function htmlBarra() {
  estilos();
  const act = rutaActiva(), hay = (function () { try { return rutaCalculada && rutaCalculada.paradas.length > 0; } catch (e) { return false; } })();
  const pr = act ? progreso(act) : null;
  return `<div style="margin:0 0 12px">${act ? `<div style="font-weight:700;font-size:14px">📦 ${esc(act.nombre)} · ${pr.hechas} de ${pr.total} entregado${pr.total === 1 ? '' : 's'}</div><div class="re-prog"><i style="width:${pr.total ? Math.round(pr.hechas * 100 / pr.total) : 0}%"></i></div><div class="re-dim" style="margin-bottom:8px">${esc(estadoSyncTexto())}</div>` : ''}
    <div class="save-row">${hay ? `<button class="btn primary" id="btnReGuardar" style="flex:2">📦 ${act ? 'Editar folios de la ruta' : 'Folios y guardar ruta de entregas'}</button>` : ''}
    <button class="btn" id="btnReLista" style="flex:${hay ? 1 : 2}">Mis rutas (${rutas.length})</button></div></div>`;
}
function htmlParada(p) {
  const r = rutaActiva(); if (!r) return '';
  const sp = (r.paradas || []).find(x => String(x.pid) === String(p.id)); if (!sp) return '';
  const folios = sp.folios || [];
  if (!folios.length) {
    const k = kEntrega(sp.pid, ''), ok = esEntregado(r, k);
    return `<div class="re-folios"><div class="re-f ${ok ? 'ok' : ''}"><div class="re-fh re-dim">Sin folios asignados</div><button class="re-ent" data-re-ent="${esc(r.id)}|${esc(k)}|${ok ? 0 : 1}">${ok ? '✓ Visitada (deshacer)' : 'Marcar parada como atendida'}</button></div></div>`;
  }
  return `<div class="re-folios">${folios.map(f => {
    const k = kEntrega(sp.pid, f.folio), ok = esEntregado(r, k), its = f.items || [];
    return `<div class="re-f ${ok ? 'ok' : ''}"><div class="re-fh"><b>${esc(f.folio)}</b>${f.cliente ? ' · ' + esc(f.cliente) : ''}${f.total ? `<span class="t">${moneda(f.total)}</span>` : ''}</div>
      ${its.length ? `<details><summary>${its.length} producto${its.length === 1 ? '' : 's'} a entregar</summary>${its.map(i => `<div>${esc(i.c)} × ${esc(i.d)}${i.s ? ' <span style="opacity:.7">(' + esc(i.s) + ')</span>' : ''}</div>`).join('')}</details>` : ''}
      <button class="re-ent" data-re-ent="${esc(r.id)}|${esc(k)}|${ok ? 0 : 1}">${ok ? '✓ Entregado (deshacer)' : 'Marcar entregado'}</button></div>`;
  }).join('')}</div>`;
}
function enlazar(root) {
  if (!root) return;
  root.querySelectorAll('[data-re-ent]').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation(); const [rid, key, v] = b.dataset.reEnt.split('|'); marcar(rid, key, v === '1');
  }));
  root.querySelectorAll('.re-folios details').forEach(d => d.addEventListener('click', e => e.stopPropagation()));
  const g = root.querySelector('#btnReGuardar'); if (g) g.addEventListener('click', abrirEditor);
  const l = root.querySelector('#btnReLista'); if (l) l.addEventListener('click', abrirLista);
}
function refrescarVistas() {
  try { if (ovLista) pintarLista(); } catch (e) {}
  try { if (typeof currentTab !== 'undefined' && currentTab === 'ruta' && typeof renderRuta === 'function' && !ovEd && !ovPick) renderRuta(); } catch (e) {}
}

window.RutasEntrega = {
  htmlBarra: htmlBarra, htmlParada: htmlParada, enlazar: enlazar, abrirLista: abrirLista, abrirEditor: abrirEditor, siguientePendiente: siguientePendiente,
  cantidad: () => rutas.length, activa: rutaActiva,
  _t: { rutas: () => rutas, guardarRuta: guardarRuta, marcar: marcar, progreso: progreso, kEntrega: kEntrega, fusionarEntregas: fusionarEntregas, iniciarSync: iniciarSync, buscarCot: buscarCot, cargar: cargar }
};
})();
