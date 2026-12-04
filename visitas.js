/* visitas.js — Rutas por VISITA: plan semanal, agenda, ruta del día y vista de equipo.
   · Una visita = prospecto + fecha + estado (pendiente / hecha / omitida) + observación + folios (opcionales).
   · LOCAL-FIRST: todo se guarda primero en IndexedDB de este aparato (base «gc_visitas»). Sin internet funciona igual;
     lo pendiente se envía solo a Firestore (visitas_ruta / planes_ruta) cuando hay conexión real.
   · El plan semanal asigna población(es) a cada día; las visitas sugeridas salen de los prospectos de esa zona según su frecuencia.
   · Usa globales de Maps solo al ejecutarse: usuarioActual, esAdmin, prospectos, dbVentaRuta, firebaseVentaRutaListo, LOGIN_API_URL,
     tokenActual, mostrarToast, optimizarRuta, obtenerUbicacionReciente, cargarRutaDelDia, registrarVisitaProspecto, abrirDetalle,
     cambiarTab, currentTab, renderRuta, proximaVisitaManual, telefonoDeProspecto, confirmarMaps. */
(function () {
'use strict';

/* ───────────── Utilidades ───────────── */
const usr = () => { try { return String(usuarioActual || '').toLowerCase().trim(); } catch (e) { return ''; } };
const soyAdmin = () => { try { return !!esAdmin; } catch (e) { return false; } };
const P = () => { try { return prospectos || []; } catch (e) { return []; } };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toast = m => { try { mostrarToast(m); } catch (e) { try { alert(m); } catch (_) {} } };
const moneda = n => '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const soloDig = s => String(s || '').replace(/\D/g, '');
const norm = s => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const telDe = p => { try { return typeof telefonoDeProspecto === 'function' ? String(telefonoDeProspecto(p) || '') : String(p.telefono || ''); } catch (e) { return String(p.telefono || ''); } };
const pad = n => String(n).padStart(2, '0');
const isoDe = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const hoyIso = () => isoDe(new Date());
const fechaDeIso = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3], 12, 0, 0) : null; };
const sumaDias = (iso, n) => { const d = fechaDeIso(iso); d.setDate(d.getDate() + n); return isoDe(d); };
const lunesDe = iso => { const d = fechaDeIso(iso); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return isoDe(d); };
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fechaLarga = iso => { const d = fechaDeIso(iso); return d ? DIAS[d.getDay()] + ', ' + pad(d.getDate()) + '-' + pad(d.getMonth() + 1) + '-' + d.getFullYear() : ''; };
const fechaCorta = iso => { const d = fechaDeIso(iso); return d ? d.getDate() + ' ' + MES[d.getMonth()] : ''; };
const horaTxt = h => { const m = /^(\d{1,2}):(\d{2})/.exec(String(h || '')); if (!m) return ''; const H = +m[1]; return pad(((H + 11) % 12) + 1) + ':' + m[2] + ' ' + (H >= 12 ? 'pm' : 'am'); };
const limpiaK = s => 'k' + String(s == null ? '' : s).replace(/[^A-Za-z0-9_-]/g, '_');
const nuevoId = () => 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const conTope = (p, ms) => Promise.race([Promise.resolve(p), new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('tope'), { code: 'timeout' })), ms))]);

/* ───────────── Almacén local (IndexedDB) ───────────── */
let _db = null;
function abrirDB() {
  if (_db) return _db;
  _db = new Promise((res, rej) => {
    try {
      const rq = indexedDB.open('gc_visitas', 1);
      rq.onupgradeneeded = () => { const d = rq.result; ['visitas', 'planes', 'meta'].forEach(n => { if (!d.objectStoreNames.contains(n)) d.createObjectStore(n, { keyPath: n === 'meta' ? 'k' : 'id' }); }); };
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => rej(rq.error);
      rq.onblocked = () => rej(new Error('bloqueada'));
    } catch (e) { rej(e); }
  });
  _db.catch(() => { _db = null; });
  return _db;
}
const idbAll = s => abrirDB().then(db => new Promise((res, rej) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => res(r.result || []); r.onerror = () => rej(r.error); })).catch(() => null);
const idbPut = (s, o) => abrirDB().then(db => new Promise(res => { const tx = db.transaction(s, 'readwrite'); tx.objectStore(s).put(o); tx.oncomplete = () => res(true); tx.onerror = () => res(false); tx.onabort = () => res(false); })).catch(() => false);
const metaGet = k => abrirDB().then(db => new Promise(res => { const r = db.transaction('meta').objectStore('meta').get(k); r.onsuccess = () => res(r.result ? r.result.v : null); r.onerror = () => res(null); })).catch(() => null);
const metaSet = (k, v) => idbPut('meta', { k: k, v: v });

const V = new Map();    // id → visita
const PL = new Map();   // id → plan semanal
let cargado = false, cargando = null, errorAlmacen = false;
function asegurar() {
  if (cargado) return Promise.resolve();
  if (cargando) return cargando;
  cargando = Promise.all([idbAll('visitas'), idbAll('planes')]).then(r => {
    if (r[0] === null || r[1] === null) errorAlmacen = true;
    (r[0] || []).forEach(v => { if (!V.has(v.id)) V.set(v.id, v); });
    (r[1] || []).forEach(p => { if (!PL.has(p.id)) PL.set(p.id, p); });
    cargado = true; cargando = null;
  });
  return cargando;
}

/* ───────────── Visitas: operaciones ───────────── */
const pPorId = id => P().find(p => String(p.id) === String(id)) || null;
const snap = p => ({ nombre: p.nombre || '', lat: p.lat, lng: p.lng, municipio: p.municipio || '', localidad: p.localidad || '', telefono: telDe(p), estatus: p.estatus || '' });
function guardarV(v) { v.upd = Math.max(Date.now(), (v.upd || 0) + 1); v.pend = true; V.set(v.id, v); idbPut('visitas', v); sincronizarLuego(); }
function guardarPlan(pl) { pl.upd = Math.max(Date.now(), (pl.upd || 0) + 1); pl.pend = true; PL.set(pl.id, pl); idbPut('planes', pl); sincronizarLuego(); }
const activas = () => { const u = usr(); return [...V.values()].filter(v => v.owner === u && v.estado !== 'omitida'); };
const delDia = (f, u) => [...V.values()].filter(v => v.owner === (u || usr()) && v.fecha === f && v.estado !== 'omitida').sort((a, b) => (a.orden || 0) - (b.orden || 0));
const pendienteDe = pid => activas().find(v => v.pid === String(pid) && v.estado === 'pendiente') || null;

function programar(p, fecha, origen, orden) {
  const u = usr(), pid = String(p.id);
  let v = [...V.values()].find(x => x.owner === u && x.pid === pid && x.fecha === fecha && x.estado !== 'omitida');
  if (v) { if (orden != null && v.orden !== orden) { v.orden = orden; guardarV(v); } return v; }
  const max = delDia(fecha).reduce((m, x) => Math.max(m, x.orden || 0), -1);
  v = Object.assign({ id: nuevoId(), pid: pid, owner: u, fecha: fecha, orden: orden != null ? orden : max + 1, estado: 'pendiente', origen: origen || 'manual', obs: '', folios: [], hechaTs: 0 }, snap(p));
  guardarV(v); return v;
}
function reprogramar(id, fecha) {
  const v = V.get(id); if (!v || !fecha) return;
  const dup = [...V.values()].find(x => x.id !== v.id && x.owner === v.owner && x.pid === v.pid && x.fecha === fecha && x.estado !== 'omitida');
  if (dup) { dup.obs = [dup.obs, v.obs].filter(Boolean).join(' · '); dup.folios = (dup.folios || []).concat((v.folios || []).filter(f => !(dup.folios || []).some(y => y.folio === f.folio))); guardarV(dup); v.estado = 'omitida'; v.omitidaTs = Date.now(); v.reinicia = false; guardarV(v); return; }
  v.fecha = fecha; v.estado = 'pendiente'; v.hechaTs = 0; v.orden = delDia(fecha).reduce((m, x) => Math.max(m, x.orden || 0), -1) + 1; guardarV(v);
}
// Quitar = solo sale de la lista. Si era una SUGERENCIA, reinicia el ciclo desde hoy (no reaparece mañana) sin tocar la última visita del prospecto.
function quitar(id) {
  const v = V.get(id); if (!v) return;
  v.reinicia = v.origen === 'sugerida'; v.omitidaTs = Date.now(); v.estado = 'omitida'; guardarV(v);
}
function omitirSugerida(pid, fecha) {   // sugerencia que aún no era visita guardada
  const p = pPorId(pid); if (!p) return;
  const v = Object.assign({ id: nuevoId(), pid: String(pid), owner: usr(), fecha: fecha, orden: 0, estado: 'omitida', origen: 'sugerida', reinicia: true, omitidaTs: Date.now(), obs: '', folios: [], hechaTs: 0 }, snap(p));
  guardarV(v);
}
function marcarHecha(id, valor) {
  const v = V.get(id); if (!v) return;
  const p = pPorId(v.pid);
  if (valor) {
    v.estado = 'hecha'; v.hechaTs = Date.now(); v.prevUlt = p ? (p.fechaUltimaVisita || null) : null;
    guardarV(v);
    if (v.origen !== 'migrada') { try { registrarVisitaProspecto(v.pid, v.hechaTs); } catch (e) {} }
  } else {
    const hechaTs = v.hechaTs; v.estado = 'pendiente'; v.hechaTs = 0; guardarV(v);
    if (p && v.origen !== 'migrada' && hechaTs && p.fechaUltimaVisita === hechaTs) { try { registrarVisitaProspecto(v.pid, v.prevUlt || null); } catch (e) {} }
  }
  refrescar();
}
function setObs(id, txt) { const v = V.get(id); if (!v) return; v.obs = String(txt || '').trim().slice(0, 500); guardarV(v); refrescar(); }
function agregarFolio(id, c) { const v = V.get(id); if (!v || !c || !c.folio) return; v.folios = v.folios || []; if (v.folios.some(f => f.folio === c.folio)) return; v.folios.push(Object.assign({ cliente: '', telefono: '', total: 0, estado: '', items: [] }, c, { entregado: false })); guardarV(v); refrescar(); }
function quitarFolio(id, folio) { const v = V.get(id); if (!v) return; v.folios = (v.folios || []).filter(f => f.folio !== folio); guardarV(v); refrescar(); }
function marcarFolio(id, folio, val) { const v = V.get(id); if (!v) return; const f = (v.folios || []).find(x => x.folio === folio); if (!f) return; f.entregado = !!val; f.entregadoTs = val ? Date.now() : 0; guardarV(v); refrescar(); }

/* ───────────── Motor de frecuencia y sugerencias ───────────── */
const INTERVALO = { Semanal: 7, Quincenal: 15, Mensual: 30 };
const EXCLUIDOS = ['Competencia', 'Descartado', 'Unidad de negocio'];
const DIA_MS = 86400000;
const ini = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
function ultimaReinicia(pid, u) { let m = 0; V.forEach(v => { if (v.pid === String(pid) && v.owner === u && v.estado === 'omitida' && v.reinicia && (v.omitidaTs || 0) > m) m = v.omitidaTs; }); return m; }
function ciclo(p, u) {
  u = u || usr();
  let man = null; try { man = typeof proximaVisitaManual === 'function' ? proximaVisitaManual(p) : null; } catch (e) {}
  if (man) return { tipo: 'manual', vence: ini(man) };
  const int = INTERVALO[p.frecuencia]; if (!int) return { tipo: 'sin' };
  const base = Math.max(Number(p.fechaUltimaVisita) || 0, ultimaReinicia(p.id, u));
  if (!base) return { tipo: 'nunca' };
  return { tipo: 'ciclo', vence: ini(base) + int * DIA_MS };
}
function tope() { let n = 12; try { n = parseInt(localStorage.getItem('gc_visitas_tope'), 10); } catch (e) {} return n > 0 ? n : 12; }
function coincideZona(p, zs) { const m = norm(p.municipio), l = norm(p.localidad); return zs.some(z => z && (m === z || l === z || (z.length >= 4 && (m.includes(z) || l.includes(z))))); }
const elegible = p => !EXCLUIDOS.includes(p.estatus) && isFinite(p.lat) && isFinite(p.lng) && p.lat != null && p.lng != null;
// Prospectos de la(s) zona(s) que ya les toca, ordenados por urgencia. dias de holgura: se incluyen los que vencen en ≤ holgura días.
function candidatosZona(zonas, fecha, holgura) {
  const zs = (zonas || []).map(norm).filter(Boolean); if (!zs.length) return [];
  const f0 = ini(fechaDeIso(fecha).getTime()), u = usr();
  return P().filter(p => elegible(p) && coincideZona(p, zs) && !pendienteDe(p.id) && !delDia(fecha).some(v => v.pid === String(p.id)))
    .map(p => { const c = ciclo(p, u); let score = null;
      if (c.tipo === 'nunca') score = 0.5;
      else if (c.vence != null && c.tipo !== 'sin') { const d = (f0 - c.vence) / DIA_MS; if (d >= -(holgura == null ? 3 : holgura)) score = d; }
      return score == null ? null : { p: p, score: score + (p.prioridad ? 100 : 0), tipo: c.tipo, atraso: c.vence != null ? Math.round((f0 - c.vence) / DIA_MS) : null }; })
    .filter(Boolean).sort((a, b) => b.score - a.score);
}
function sugeridasDia(fecha) {
  const pl = planDe(fecha), d = pl && pl.dias[fecha]; if (!d || !(d.zonas || []).length) return [];
  const libre = Math.max(0, tope() - delDia(fecha).length), cands = candidatosZona(d.zonas, fecha);
  if (d.zonas.length < 2) return cands.slice(0, libre);
  // Varias poblaciones el mismo día: por turnos, el más urgente de cada una (si no, todas las sugeridas saldrían de la primera).
  const grupos = d.zonas.map(z => cands.filter(c => coincideZona(c.p, [norm(z)]))), usados = new Set(), out = [];
  for (let r = 0; out.length < libre; r++) {
    let hubo = false;
    grupos.forEach(g => { const c = g.filter(x => !usados.has(String(x.p.id)))[0]; if (c && out.length < libre) { usados.add(String(c.p.id)); out.push(c); hubo = true; } });
    if (!hubo) break;
  }
  return out.sort((a, b) => b.score - a.score);
}
function rankingZonas(fecha) {
  const mapa = {}, f0 = ini(fechaDeIso(fecha || hoyIso()).getTime()), u = usr();
  P().forEach(p => { if (!elegible(p) || pendienteDe(p.id)) return; const z = (p.municipio || p.localidad || '').trim(); if (!z) return;
    const e = mapa[z] || (mapa[z] = { zona: z, pend: 0, total: 0 }); e.total++;
    const c = ciclo(p, u); if (c.tipo === 'nunca' || (c.vence != null && c.tipo !== 'sin' && c.vence <= f0 + 3 * DIA_MS)) e.pend++; });
  return Object.values(mapa).filter(e => e.pend > 0).sort((a, b) => b.pend - a.pend || b.total - a.total);
}
function ordenar(fecha, origen) {   // acomoda las visitas pendientes del día con la ruta más corta (las hechas van primero)
  const vs = delDia(fecha); if (vs.length < 2) return;
  const hechas = vs.filter(v => v.estado === 'hecha'), pend = vs.filter(v => v.estado !== 'hecha');
  const pts = pend.map(v => { const p = pPorId(v.pid); return { id: v.id, lat: Number(p ? p.lat : v.lat), lng: Number(p ? p.lng : v.lng) }; });
  let orden = pts; try { orden = optimizarRuta(origen || null, pts); } catch (e) {}
  let i = 0; hechas.concat(orden.map(o => V.get(o.id))).forEach(v => { if (v && v.orden !== i) { v.orden = i; guardarV(v); } i++; });
}
function confirmarSugeridas(fecha) {
  const s = sugeridasDia(fecha); if (!s.length) { toast('No hay sugeridas para este día'); return; }
  s.forEach(x => programar(x.p, fecha, 'sugerida'));
  const fin = origen => { ordenar(fecha, origen); refrescar(); toast(s.length + ' visita' + (s.length === 1 ? '' : 's') + ' programada' + (s.length === 1 ? '' : 's')); };
  if (fecha === hoyIso()) { try { obtenerUbicacionReciente(120000, fin, () => fin(null)); return; } catch (e) {} }
  fin(null);
}

/* ───────────── Ubicación de cada población ─────────────
   1) localidades.json (centro de cada localidad, ya guardado en el celular: funciona sin internet)
   2) promedio de los prospectos de esa población  3) búsqueda en línea al agregarla (se guarda en el aparato) */
let LOC = null, locCarga = null;
function cargarLocalidades() {
  if (locCarga) return locCarga;
  locCarga = fetch('./localidades.json').then(r => r.json()).then(a => { LOC = {}; (a || []).forEach(x => { const k = norm(x[0]); if (!LOC[k] || (x[3] || 0) > (LOC[k][3] || 0)) LOC[k] = x; }); refrescar(); }).catch(() => { locCarga = null; });
  return locCarga;
}
const LS_UBIC = 'gc_zonas_ubic_v1';
const leerUbic = () => { try { return JSON.parse(localStorage.getItem(LS_UBIC) || '{}') || {}; } catch (e) { return {}; } };
function ubicZona(z) {
  const k = norm(z); if (!k) return null;
  if (LOC && LOC[k]) return { lat: Number(LOC[k][1]), lng: Number(LOC[k][2]), fuente: 'catalogo' };
  const ps = P().filter(p => elegible(p) && coincideZona(p, [k]));
  if (ps.length) return { lat: ps.reduce((a, p) => a + Number(p.lat), 0) / ps.length, lng: ps.reduce((a, p) => a + Number(p.lng), 0) / ps.length, fuente: 'prospectos' };
  const g = leerUbic()[k]; return g || null;
}
async function geocodificar(z) {
  if (!navigator.onLine || !z) return; const k = norm(z); if (leerUbic()[k]) return;
  const ctl = new AbortController(), corte = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=mx&accept-language=es&q=' + encodeURIComponent(z), { signal: ctl.signal });
    const a = await r.json();
    if (a && a[0] && isFinite(a[0].lat)) { const u = leerUbic(); u[k] = { lat: Number(a[0].lat), lng: Number(a[0].lon), fuente: 'busqueda' }; localStorage.setItem(LS_UBIC, JSON.stringify(u)); refrescar(); }
  } catch (e) {} finally { clearTimeout(corte); }
}
function distKm(a, b) { const R = 6371, rad = x => x * Math.PI / 180, dl = rad(b.lat - a.lat), dg = rad(b.lng - a.lng), h = Math.sin(dl / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dg / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
function recorridoTxt(zonas) {
  const u = (zonas || []).map(z => ({ z: z, u: ubicZona(z) })); if (u.length < 2 || u.some(x => !x.u)) return '';
  let km = 0; for (let i = 1; i < u.length; i++) km += distKm(u[i - 1].u, u[i].u);
  return `<div class="vs-dim" style="margin-top:6px">Recorrido: ${u.map(x => esc(x.z)).join(' → ')} · ≈ ${Math.round(km)} km en línea recta entre poblaciones</div>`;
}
function htmlZonasIr(fecha, zonas) {
  const it = (zonas || []).map((z, k) => ({ z: z, k: k, u: ubicZona(z) })); if (!it.some(x => x.u)) return '';
  return `<div style="margin:8px 0">${it.map(x => x.u ? `<button class="vs-chip" data-vs-a="ir-zona" data-vs-id="${esc(fecha)}" data-vs-x="${x.k}">${IC('nav', 15)} Ir a ${esc(x.z)}</button>` : `<span class="vs-chip add">${esc(x.z)} · sin ubicación</span>`).join('')}</div>`;
}

/* ───────────── Plan semanal ───────────── */
const planId = (u, lunes) => u + '|' + lunes;
function planDe(fecha) { return PL.get(planId(usr(), lunesDe(fecha))) || null; }
function planEdit(fecha) {
  const u = usr(), l = lunesDe(fecha); let pl = PL.get(planId(u, l));
  if (!pl) pl = { id: planId(u, l), owner: u, semana: l, dias: {} };
  if (!pl.dias[fecha]) pl.dias[fecha] = { zonas: [], ini: '09:00', fin: '17:00', nota: '' };
  return pl;
}
function ponerZonas(fecha, zonas) { const pl = planEdit(fecha); pl.dias[fecha].zonas = zonas.slice(0, 6); guardarPlan(pl); zonas.forEach(z => { if (!ubicZona(z)) geocodificar(z); }); refrescar(); }
function ponerHorario(fecha, a, b) { const pl = planEdit(fecha); pl.dias[fecha].ini = a || '09:00'; pl.dias[fecha].fin = b || '17:00'; guardarPlan(pl); refrescar(); }
function sugerirSemana(lunes) {
  const usadas = new Set(); for (let i = 0; i < 6; i++) { const d = planDe(sumaDias(lunes, i)); const z = d && d.dias[sumaDias(lunes, i)]; (z ? z.zonas : []).forEach(x => usadas.add(norm(x))); }
  const rank = rankingZonas(lunes).filter(r => !usadas.has(norm(r.zona))); let n = 0;
  for (let i = 0; i < 5 && rank.length; i++) { const f = sumaDias(lunes, i), d = planDe(f), z = d && d.dias[f];
    if (z && (z.zonas || []).length) continue; ponerZonas(f, [rank.shift().zona]); n++; }
  toast(n ? 'Propuse ' + n + ' día' + (n === 1 ? '' : 's') + ' según lo que más hay por visitar. Ajusta lo que quieras.' : 'Todos los días de lunes a viernes ya tienen población.');
}
function textoPlan(lunes) {
  const filas = []; for (let i = 0; i < 6; i++) { const f = sumaDias(lunes, i), pl = planDe(f), d = pl && pl.dias[f]; if (d && (d.zonas || []).length) filas.push(fechaLarga(f) + ' | ' + horaTxt(d.ini) + ' - ' + horaTxt(d.fin) + ' | ' + d.zonas.join(' / ')); }
  return filas.length ? 'FECHA | HORARIO | RUTA\n' + filas.join('\n') : '';
}
async function compartirPlan(lunes) {
  const t = textoPlan(lunes); if (!t) { toast('Primero asigna poblaciones a los días'); return; }
  try { if (navigator.share) { await navigator.share({ title: 'Plan de rutas', text: t }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(t); toast('Plan copiado: pégalo donde lo envías'); }
  catch (e) { window.open('https://wa.me/?text=' + encodeURIComponent(t), '_blank'); }
}
const icsEsc = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function textoIcs(lunes) {
  const u = usr(), ahora = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, ''), L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Maps GC//Rutas//ES', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (let i = 0; i < 6; i++) { const f = sumaDias(lunes, i), pl = planDe(f), d = pl && pl.dias[f]; if (!d || !(d.zonas || []).length) continue;
    const dd = f.replace(/-/g, ''), tt = h => String(h || '09:00').replace(':', '') + '00', vs = delDia(f);
    L.push('BEGIN:VEVENT', 'UID:plan-' + u.replace(/[^a-z0-9]/g, '') + '-' + dd + '@gc-maps', 'DTSTAMP:' + ahora + 'Z', 'DTSTART:' + dd + 'T' + tt(d.ini), 'DTEND:' + dd + 'T' + tt(d.fin),
      'SUMMARY:' + icsEsc('Ruta: ' + d.zonas.join(' / ')), 'DESCRIPTION:' + icsEsc(vs.length ? vs.map((v, k) => (k + 1) + '. ' + v.nombre).join('\n') : (d.nota || 'Ruta programada')), 'END:VEVENT'); }
  L.push('END:VCALENDAR'); return L.join('\r\n');
}
function exportarIcs(lunes) {
  if (!textoPlan(lunes)) { toast('Primero asigna poblaciones a los días'); return; }
  const blob = new Blob([textoIcs(lunes)], { type: 'text/calendar;charset=utf-8' }), a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'rutas-' + lunes + '.ics'; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

/* ───────────── Migración de las rutas de entrega de v123 ───────────── */
async function migrar() {
  const u = usr(); if (!u) return;
  const clave = 'migrado_v123:' + u; if (await metaGet(clave)) return;
  let rutas = []; try { rutas = JSON.parse(localStorage.getItem('gc_rutas_entrega_v1:' + u) || '[]') || []; } catch (e) {}
  let n = 0;
  rutas.forEach(r => {
    const ent = r.entregas || {}, ok = k => !!(ent[k] && ent[k].v);
    (r.paradas || []).forEach((pa, i) => {
      const id = 'm_' + limpiaK(r.id) + '_' + limpiaK(pa.pid); if (V.has(id)) return;
      const fol = (pa.folios || []).map(f => Object.assign({}, f, { entregado: ok(limpiaK(pa.pid) + '__' + limpiaK(f.folio)) }));
      const hecha = fol.length ? fol.every(f => f.entregado) : ok(limpiaK(pa.pid) + '__' + limpiaK('parada'));
      const v = { id: id, pid: String(pa.pid), owner: u, fecha: r.fecha || hoyIso(), orden: i, estado: hecha ? 'hecha' : 'pendiente', origen: 'migrada', obs: r.nombre ? 'Ruta: ' + r.nombre : '', folios: fol, hechaTs: hecha ? (r.actualizada || Date.now()) : 0,
        nombre: pa.nombre || '', lat: pa.lat, lng: pa.lng, municipio: pa.municipio || '', localidad: '', telefono: pa.telefono || '', estatus: pa.estatus || '' };
      guardarV(v); n++;
    });
  });
  await metaSet(clave, Date.now());
  if (n) toast('Tus rutas de entrega anteriores ahora están en Rutas (' + n + ' visita' + (n === 1 ? '' : 's') + ').');
}

/* ───────────── Sincronización con Firestore (réplica entre aparatos) ───────────── */
const fb = () => { try { return dbVentaRuta; } catch (e) { return null; } };
const fbListo = () => { try { return !!firebaseVentaRutaListo; } catch (e) { return false; } };
let unsubs = [], subKey = '', errSync = '', empujando = false, timerSync = null, ultSync = 0;
function detener() { unsubs.forEach(f => { try { f(); } catch (e) {} }); unsubs = []; subKey = ''; }
function fusionar(mapa, store, r) {
  if (!r || !r.id) return; const l = mapa.get(r.id);
  if (l && (l.upd || 0) >= (r.upd || 0)) return;
  const nuevo = Object.assign({}, r, { pend: false }); mapa.set(r.id, nuevo); idbPut(store, nuevo);
}
let dedupOcupado = false;
function deduplicar() {   // v139: la misma visita (dueño + prospecto + día) capturada en dos aparatos: se queda UNA y las demás pasan a «omitida» (nada se borra)
  if (dedupOcupado) return; dedupOcupado = true;
  try {
    const u = usr(); if (!u) return;
    const grupos = new Map();
    V.forEach(v => { if (v.owner === u && v.estado !== 'omitida' && v.pid && v.fecha) { const k = v.pid + '|' + v.fecha; if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(v); } });
    grupos.forEach(lista => {
      if (lista.length < 2) return;
      // orden determinista (igual en todos los aparatos): hecha primero, más folios, hecha más reciente, y por último el id
      lista.sort((a, b) => ((b.estado === 'hecha') - (a.estado === 'hecha')) || ((b.folios || []).length - (a.folios || []).length) || ((b.hechaTs || 0) - (a.hechaTs || 0)) || (a.id < b.id ? -1 : 1));
      const g = lista[0];
      lista.slice(1).forEach(p => {
        let cambio = false;
        (p.folios || []).forEach(f => { if (f && !(g.folios || []).some(x => x && x.folio === f.folio)) { (g.folios = g.folios || []).push(f); cambio = true; } });
        if (cambio) guardarV(g);
        p.estado = 'omitida'; p.omitidaTs = Date.now(); p.dup = true; guardarV(p);
      });
    });
  } catch (e) { console.warn('[Rutas] deduplicar:', e); } finally { dedupOcupado = false; }
}
function iniciarSync() {
  const u = usr(); if (!u || !fb() || !fbListo()) return;
  const admin = soyAdmin(), key = u + '|' + (admin ? 'A' : 'V'); if (key === subKey) return;
  detener(); subKey = key;
  try {
    const desde = sumaDias(hoyIso(), -21);
    let qv = fb().collection('visitas_ruta'), qp = fb().collection('planes_ruta');
    if (admin) { qv = qv.where('fecha', '>=', desde); qp = qp.where('semana', '>=', lunesDe(desde)); }
    else { qv = qv.where('owner', '==', u); qp = qp.where('owner', '==', u); }
    const onErr = err => { errSync = (err && err.code) || 'error'; refrescar(); };
    unsubs.push(qv.onSnapshot(s => { errSync = ''; s.docChanges().forEach(c => fusionar(V, 'visitas', c.doc.data())); deduplicar(); refrescar(); }, onErr));
    unsubs.push(qp.onSnapshot(s => { s.docChanges().forEach(c => fusionar(PL, 'planes', c.doc.data())); refrescar(); }, onErr));
  } catch (e) { errSync = 'error'; }
}
function sincronizarLuego() { clearTimeout(timerSync); timerSync = setTimeout(empujar, 1500); }
let ultErrMsg = '', diagFs = '';
const limpiarDoc = o => { try { return JSON.parse(JSON.stringify(o)); } catch (e) { return Object.assign({}, o); } }; // Firestore rechaza campos undefined
async function diagnosticar() {   // v135: diagnóstico por pasos; cada paso se ve al terminar y la prueba REST dice el motivo real de Google
  const partes = [];
  const mostrar = extra => { diagFs = partes.join(' · ') + (extra ? (partes.length ? ' · ' : '') + extra : ''); try { refrescar(); } catch (x) {} };
  mostrar('probando…');
  const u = (() => { try { return appVentaRuta.auth().currentUser; } catch (x) { return null; } })();
  partes.push('sesión:' + (u ? 'ok' : 'NO'));
  mostrar('probando Google…');
  try { await conTope(fetch('https://firestore.googleapis.com/', { mode: 'no-cors', cache: 'no-store' }), 6000); partes.push('Google:alcanzable'); }
  catch (x) { partes.push('Google:SIN RESPUESTA'); }
  mostrar('probando REST…');
  const tk = await (async () => { try { return u ? await conTope(u.getIdToken(), 6000) : ''; } catch (x) { return ''; } })();
  const probarRest = async (dbId, etiqueta) => {
    try {
      const url = 'https://firestore.googleapis.com/v1/projects/' + firebaseConfig.projectId + '/databases/' + dbId + '/documents/visitas_ruta?pageSize=1&key=' + encodeURIComponent(firebaseConfig.apiKey);
      const r = await conTope(fetch(url, { headers: tk ? { Authorization: 'Bearer ' + tk } : {} }), 9000);
      let msg = '';
      if (!r.ok) { try { const j = await r.json(); msg = j && j.error ? ((j.error.status || '') + ' ' + (j.error.message || '')).trim().slice(0, 70) : ''; } catch (x) {} }
      return etiqueta + ':' + r.status + (msg ? ' ' + msg : '');
    } catch (x) { return etiqueta + ':' + ((x && (x.code || x.message)) || 'error'); }
  };
  const rr = await Promise.all([probarRest('(default)', 'BD(default)'), probarRest('default', 'BD«default»')]);
  rr.forEach(t => partes.push(t));
  mostrar('probando SDK…');
  try { await conTope(fb().collection('visitas_ruta').limit(1).get({ source: 'server' }), 8000); partes.push('SDK:ok'); }
  catch (x) { partes.push('SDK:' + ((x && (x.code || x.message)) || 'error')); }
  try { if (navigator.connection) partes.push('red:' + (navigator.connection.effectiveType || '?')); } catch (x) {}
  diagFs = partes.join(' · ');
  try { console.log('[Diag]', diagFs); } catch (x) {}
  try { refrescar(); } catch (x) {}
  try { toast('Diagnóstico: ' + diagFs); } catch (x) {}
}
async function empujar(forzar) {
  if ((empujando && !forzar) || !cargado || !navigator.onLine || !fb() || !fbListo()) return null;
  const u = usr(); if (!u) return null;
  const pv = [...V.values()].filter(v => v.pend && v.owner === u), pp = [...PL.values()].filter(p => p.pend && p.owner === u);
  if (!pv.length && !pp.length) return null;
  empujando = true;
  try {
    // en PARALELO y cada uno por su cuenta: uno que falle no frena a los demás, y toda la pasada dura ~10 s como máximo
    const enviar = async (col, id, obj, store) => {
      const c = limpiarDoc(obj); delete c.pend;
      await conTope(fb().collection(col).doc(id).set(c), 10000);
      if (obj.upd === c.upd) { obj.pend = false; idbPut(store, obj); }
    };
    const res = await Promise.allSettled([
      ...pv.map(v => enviar('visitas_ruta', v.id, v, 'visitas')),
      ...pp.map(p => enviar('planes_ruta', p.id.replace(/[\/\s]/g, '_'), p, 'planes'))
    ]);
    const fallos = res.filter(r => r.status === 'rejected');
    if (!fallos.length) diagFs = '';
    if (fallos.length) {
      const e = fallos[0].reason; errSync = (e && e.code) || 'error'; ultErrMsg = String((e && e.message) || '').slice(0, 90);
      try { console.warn('[Rutas] no se enviaron ' + fallos.length + ' de ' + res.length, fallos.slice(0, 3).map(f => f.reason)); } catch (x) {}
    } else { errSync = ''; ultErrMsg = ''; ultSync = Date.now(); metaSet('ultSync', ultSync); }
    return { ok: res.length - fallos.length, total: res.length, err: errSync };
  } catch (e) { errSync = (e && e.code) || 'error'; ultErrMsg = String((e && e.message) || '').slice(0, 90); return { ok: 0, total: 0, err: errSync }; }
  finally { empujando = false; refrescar(); }
}
const pendientesEnvio = () => { const u = usr(); return [...V.values()].filter(v => v.pend && v.owner === u).length + [...PL.values()].filter(p => p.pend && p.owner === u).length; };
function estadoSyncTexto() {
  const n = pendientesEnvio();
  if (errSync === 'permission-denied') return '⚠️ No se puede sincronizar: faltan permisos en Firestore para visitas_ruta y planes_ruta. Todo se guarda en este aparato.';
  if (window._fsRoto) return '⚠️ El motor de Firestore se trabó en este aparato' + (n ? ' (' + n + ' por enviar, a salvo en este aparato)' : '') + '. Pulsa «Sincronizar ahora» para repararlo.';
  if (!navigator.onLine) return 'Sin conexión: todo se guarda en este aparato' + (n ? ' (' + n + ' por enviar)' : '') + ' y se envía solo al volver la señal.';
  if (errSync) return '⚠️ No se pudo sincronizar ahora' + (n ? ' (' + n + ' por enviar)' : '') + ' [' + errSync + (ultErrMsg ? ': ' + ultErrMsg : '') + ']' + (diagFs ? ' Diagnóstico: ' + diagFs + '.' : '') + ' Se reintenta solo.';
  if (diagFs && !errSync && /^probando/.test(diagFs)) return 'Sincronizando… ' + diagFs;
  if (!errSync && !n) diagFs = '';   // v138: sin errores y sin pendientes, el diagnóstico ya no hace falta
  if (!fbListo()) return 'Conectando con el servidor…' + (n ? ' (' + n + ' por enviar)' : '') + ' Se reintenta solo.';
  return n ? 'Enviando ' + n + ' cambio' + (n === 1 ? '' : 's') + '…' : 'Todo sincronizado.';
}

/* ───────────── Búsqueda de folios (opcional) ───────────── */
const LS_COT = () => 'gc_rutas_cot_cache_v1:' + usr();
const leerCot = () => { try { return JSON.parse(localStorage.getItem(LS_COT()) || '[]') || []; } catch (e) { return []; } };
function recordarCot(lista) { try { const m = {}; leerCot().concat(lista).forEach(c => { if (c && c.folio) m[c.folio] = c; }); localStorage.setItem(LS_COT(), JSON.stringify(Object.values(m).slice(-300))); } catch (e) {} }
const compacta = c => ({ idCliente: String(c.idCliente || ''), folio: String(c.folio || ''), cliente: String(c.cliente || ''), telefono: String(c.telefono || ''), total: Number(c.total) || 0, estado: String(c.estado || ''),
  items: (c.items || []).slice(0, 60).map(it => ({ c: Number(it.cantidad) || 1, d: String(it.descripcion || it.sku || '').slice(0, 90), s: String(it.sku || '') })) });
async function buscarCot(texto) {
  const t = String(texto || '').trim(), tn = t.toLowerCase();
  const local = () => leerCot().filter(c => !tn || [c.folio, c.cliente, c.telefono, c.idCliente].join(' ').toLowerCase().indexOf(tn) !== -1).slice(0, 30);
  if (!navigator.onLine) return { ok: true, offline: true, lista: local() };
  const ctl = new AbortController(), corte = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(LOGIN_API_URL, { method: 'POST', mode: 'cors', headers: { 'Content-Type': 'text/plain' }, signal: ctl.signal, body: JSON.stringify({ action: 'consultarCotizaciones', correo: usuarioActual, token: tokenActual, filtros: { pagina: 1, texto: t, estado: '' } }) });
    const rs = await r.json();
    if (!rs || !rs.success) return { ok: false, mensaje: (rs && rs.message) || 'No se pudieron consultar las cotizaciones.', lista: local() };
    const lista = (rs.cotizaciones || []).map(compacta); recordarCot(lista); return { ok: true, lista: lista };
  } catch (e) { return { ok: true, offline: true, lista: local() }; } finally { clearTimeout(corte); }
}

/* ───────────── Interfaz ───────────── */
let vista = 'hoy', semLunes = null, abierto = '', raiz = null, equipoSel = '', equipoLunes = null;
const semanaInicial = () => { const h = hoyIso(), d = fechaDeIso(h).getDay(); return lunesDe(d === 6 || d === 0 ? sumaDias(h, 3) : h); };   // sábado/domingo: ya se planea la siguiente
const ICO = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  nav: '<polygon points="3 11 22 2 13 21 11 13 3 11"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  route: '<circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="5" r="2.5"/><path d="M8.5 19H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h6.5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  sync: '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'
};
const IC = (k, w) => `<svg class="vs-ic" width="${w || 18}" height="${w || 18}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO[k]}</svg>`;
function estilos() {
  if (document.getElementById('vs-estilos')) return;
  const s = document.createElement('style'); s.id = 'vs-estilos';
  s.textContent = `
  .vs-seg{display:flex;gap:6px;margin:0 0 12px}.vs-seg button{flex:1;min-height:40px;border:1px solid var(--line);border-radius:10px;background:var(--surface-2);color:var(--text);font-weight:700;font-size:14px}
  .vs-seg button.on{background:var(--accent);color:var(--accent-ink);border-color:transparent}
  .vs-dim{font-size:12px;color:var(--text-dim)}.vs-prog{height:6px;border-radius:3px;background:var(--surface-2);margin:8px 0}.vs-prog i{display:block;height:100%;border-radius:3px;background:var(--accent)}
  .vs-v{border:1px solid var(--line);border-radius:12px;padding:10px;margin-bottom:10px;background:var(--surface)}.vs-v.hecha{opacity:.65}
  .vs-vh{display:flex;gap:10px;align-items:flex-start}.vs-n{min-width:24px;height:24px;border-radius:50%;background:var(--accent);color:var(--accent-ink);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700}
  .vs-v.hecha .vs-n{background:var(--teal)}.vs-nm{flex:1;min-width:0}.vs-nm b{display:block;font-size:14px}
  .vs-mas{border:0;background:none;color:var(--text);font-size:22px;min-width:44px;min-height:44px;margin:-8px -8px 0 0}
  .vs-obs{font-size:13px;background:var(--surface-2);border-radius:8px;padding:6px 8px;margin-top:6px}
  .vs-fo{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.vs-fc{border:1px solid var(--line);background:var(--surface-2);color:var(--text);border-radius:999px;padding:6px 12px;font-size:13px;min-height:36px}.vs-fc.ok{opacity:.6;border-style:dashed}
  .vs-acc{display:flex;gap:6px;margin-top:8px}.vs-acc button{flex:1;min-height:44px;border-radius:10px;border:1px solid var(--line);background:var(--surface-2);color:var(--text);font-weight:700;font-size:13px}
  .vs-acc button.pri{background:var(--accent);color:var(--accent-ink);border:0;flex:2}.vs-v.hecha .vs-acc button.pri{background:transparent;color:var(--text-dim);border:1px solid var(--line)}
  .vs-dia{border:1px solid var(--line);border-radius:12px;padding:10px;margin-bottom:10px}.vs-dia.hoy{border-color:var(--accent)}
  .vs-dh{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.vs-dh b{font-size:14px;flex:1;min-width:150px}
  .vs-chip{display:inline-flex;align-items:center;gap:4px;background:var(--surface-2);border:1px solid var(--line);color:var(--text);border-radius:999px;padding:6px 12px;font-size:13px;min-height:36px;margin:6px 6px 0 0}
  .vs-chip.add{border-style:dashed;color:var(--text-dim)}.vs-chip.sel{background:var(--accent);color:var(--accent-ink);border-color:transparent}
  .vs-fila{display:flex;gap:8px;align-items:center;padding:8px 0;border-top:1px solid var(--line);font-size:13px}.vs-fila .t{flex:1;min-width:0}.vs-fila.sug .t b::after{content:' · sugerida';font-weight:400;color:var(--text-dim)}
  .vs-btn{min-height:44px;border-radius:10px;border:1px solid var(--line);background:var(--surface-2);color:var(--text);font-weight:700;font-size:14px;padding:0 14px}.vs-btn.pri{background:var(--accent);color:var(--accent-ink);border:0}.vs-btn.blk{width:100%;margin-top:8px}
  .vs-ov{position:fixed;inset:0;z-index:3000;background:rgba(0,0,0,.6);display:flex;align-items:flex-end;justify-content:center}.vs-ov.alto{z-index:3100}
  .vs-card{background:var(--surface);color:var(--text);width:100%;max-width:560px;max-height:92vh;border-radius:18px 18px 0 0;display:flex;flex-direction:column;overflow:hidden}
  @media(min-width:768px){.vs-ov{align-items:center}.vs-card{border-radius:18px}}
  .vs-h{display:flex;align-items:center;gap:8px;padding:14px 16px;border-bottom:1px solid var(--line);font-weight:700;font-size:16px}.vs-h button{margin-left:auto;background:none;border:0;color:var(--text);font-size:22px;min-width:44px;min-height:44px}
  .vs-b{padding:12px 16px;overflow:auto;flex:1}.vs-b .vs-btn{width:100%;margin-bottom:8px}
  .vs-in{width:100%;min-height:44px;border-radius:10px;border:1px solid var(--line);background:var(--surface-2);color:var(--text);padding:8px 12px;font-size:16px;margin:4px 0 10px;box-sizing:border-box}
  .vs-res{border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:8px;font-size:13px}
  .vs-seg{background:var(--surface-2);border:1px solid var(--line);border-radius:12px;padding:4px;gap:4px}.vs-seg button{border:0;background:transparent;color:var(--text-dim);min-height:42px;border-radius:9px;transition:background 150ms,color 150ms}.vs-seg button.on{background:var(--accent);color:var(--accent-ink)}
  .vs-hd{font-weight:700;font-size:17px;line-height:1.25;text-transform:capitalize}
  .vs-prog{height:8px;border-radius:4px;margin:10px 0 6px}.vs-prog i{transition:width 250ms ease}
  .vs-ic{flex:none}
  .vs-v{border-radius:14px;padding:12px;box-shadow:var(--shadow-1)}.vs-v.hecha{opacity:1;background:var(--surface-2);border-left:3px solid var(--teal)}.vs-v.hecha .vs-nm b{color:var(--text-dim)}
  .vs-n{min-width:28px;height:28px;font-size:13px}.vs-nm b{font-size:15px;line-height:1.25}.vs-cli{font-size:12px;color:var(--text-dim);margin-top:2px}
  .vs-mas{display:flex;align-items:center;justify-content:center;color:var(--text-dim)}
  .vs-acc{gap:8px;margin-top:10px}.vs-acc button{display:flex;align-items:center;justify-content:center;gap:6px;min-height:46px;border-radius:12px;font-size:13.5px;transition:transform 150ms,filter 150ms}.vs-acc button:active{transform:scale(.98)}.vs-acc button.sec{flex:0 0 auto;padding:0 14px}
  .vs-dock{position:sticky;bottom:0;z-index:4;background:linear-gradient(to top,var(--surface) 72%,transparent);padding:16px 0 6px;margin-top:2px}
  .vs-go{display:flex;align-items:center;justify-content:center;gap:12px;min-height:58px;margin:0;border-radius:14px;text-align:left}.vs-go-t{display:flex;flex-direction:column;line-height:1.2}.vs-go-t b{font-size:15px}.vs-go-t small{font-weight:500;font-size:12px;opacity:.8}
  .vs-sec2{display:flex;gap:8px;margin-top:8px}.vs-sec2 .vs-btn{flex:1;margin:0;width:auto;display:flex;align-items:center;justify-content:center;gap:6px;font-size:13px;padding:0 8px}
  .vs-foot{display:flex;align-items:center;gap:8px;margin-top:14px;padding-top:6px;border-top:1px solid var(--line)}.vs-foot .vs-dim{flex:1}
  .vs-link{display:inline-flex;align-items:center;gap:6px;background:none;border:0;color:var(--text-dim);font-size:13px;font-weight:600;min-height:44px;padding:0 6px}
  .vs-chip svg{margin-right:2px}
  .vs-acc button:focus-visible,.vs-btn:focus-visible,.vs-seg button:focus-visible,.vs-mas:focus-visible,.vs-link:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
  @media(prefers-reduced-motion:reduce){.vs-acc button,.vs-seg button,.vs-prog i{transition:none}.vs-acc button:active{transform:none}}`;
  document.head.appendChild(s);
}
function overlay(clase) { estilos(); const o = document.createElement('div'); o.className = 'vs-ov ' + (clase || ''); document.body.appendChild(o); return o; }
function cierra(o) { if (o && o.parentNode) o.remove(); }
const hayOverlay = () => !!document.querySelector('.vs-ov');

function refrescar() {
  try {
    if (hayOverlay()) return;
    if (typeof currentTab !== 'undefined' && currentTab === 'agenda' && raiz && raiz.isConnected) pintar();
    else if (typeof currentTab !== 'undefined' && currentTab === 'ruta' && typeof renderRuta === 'function') renderRuta();
  } catch (e) {}
}
function render(root) {
  raiz = root || raiz; estilos();
  if (semLunes == null) semLunes = semanaInicial();
  if (!cargado) { raiz.innerHTML = '<div class="empty">Cargando…</div>'; asegurar().then(pintar); return; }
  pintar();
}
function pintar() {
  if (!raiz) return;
  const adm = soyAdmin(), tabs = [['hoy', 'Hoy'], ['semana', 'Semana']].concat(adm ? [['equipo', 'Equipo']] : []);
  raiz.innerHTML = `<div class="vs-seg">${tabs.map(t => `<button class="${vista === t[0] ? 'on' : ''}" data-vs-a="vista" data-vs-id="${t[0]}">${t[1]}</button>`).join('')}</div>` +
    (vista === 'hoy' ? htmlHoy() : vista === 'semana' ? htmlSemana() : htmlEquipo()) + `<div class="vs-foot"><span class="vs-dim">${esc(estadoSyncTexto())}</span><button class="vs-link" data-vs-a="sync-ahora">${IC('sync', 15)}Sincronizar ahora</button></div>`;
  enlazar(raiz);
}
const lugarDe = v => (v.localidad || v.municipio || '') + (v.telefono ? (v.localidad || v.municipio ? ' · ' : '') + v.telefono : '');
function htmlFolios(v) {
  const fs = v.folios || []; if (!fs.length) return '';
  return `<div class="vs-fo">${fs.map(f => `<button class="vs-fc ${f.entregado ? 'ok' : ''}" data-vs-a="folio" data-vs-id="${esc(v.id)}" data-vs-x="${esc(f.folio)}">${f.entregado ? '✓ ' : ''}${esc(f.folio)}${f.total ? ' · ' + moneda(f.total) : ''}</button>`).join('')}</div>` +
    fs.filter(f => (f.items || []).length).map(f => `<details class="vs-dim" style="margin-top:4px"><summary>${esc(f.folio)}: ${f.items.length} producto${f.items.length === 1 ? '' : 's'}</summary>${f.items.map(i => `<div>${esc(i.c)} × ${esc(i.d)}${i.s ? ' (' + esc(i.s) + ')' : ''}</div>`).join('')}</details>`).join('');
}
function htmlVisita(v, i, soloLeer) {
  const hecha = v.estado === 'hecha', lugar = lugarDe(v);
  return `<article class="vs-v ${v.estado}"><div class="vs-vh"><span class="vs-n" aria-label="Parada ${i + 1}">${hecha ? IC('check', 15) : i + 1}</span><div class="vs-nm"><b>${esc(v.nombre)}</b>${lugar ? `<div class="vs-dim">${esc(lugar)}</div>` : ''}${v.cli ? `<div class="vs-cli">Cliente: ${esc(v.cli.nombre)}${v.cli.id ? ' · ID ' + esc(v.cli.id) : ''}</div>` : ''}</div>${soloLeer ? '' : `<button class="vs-mas" data-vs-a="mas" data-vs-id="${esc(v.id)}" aria-label="Más opciones">${IC('more', 20)}</button>`}</div>
    ${v.obs ? `<div class="vs-obs">${esc(v.obs)}</div>` : ''}${htmlFolios(v)}
    ${soloLeer ? '' : `<div class="vs-acc"><button class="pri" data-vs-a="hecha" data-vs-id="${esc(v.id)}">${IC(hecha ? 'undo' : 'check')}<span>${hecha ? 'Visitada · deshacer' : 'Visita hecha'}</span></button><button class="sec" data-vs-a="ir" data-vs-id="${esc(v.id)}" aria-label="Ir a esta parada">${IC('nav')}<span>Ir</span></button><button class="sec" data-vs-a="ficha" data-vs-id="${esc(v.id)}">${IC('file')}<span>Ficha</span></button></div>`}</article>`;
}
function htmlHoy() {
  const f = hoyIso(), vs = delDia(f), pl = planDe(f), d = pl && pl.dias[f], hechas = vs.filter(v => v.estado === 'hecha').length, sug = sugeridasDia(f);
  const atras = activas().filter(v => v.estado === 'pendiente' && v.fecha < f && v.fecha >= sumaDias(f, -14));
  let h = `<div class="vs-hd">${esc(fechaLarga(f))}</div><div class="vs-dim">${d && d.zonas.length ? esc(d.zonas.join(' / ')) + ' · ' + horaTxt(d.ini) + ' - ' + horaTxt(d.fin) : 'Sin población asignada hoy. Asígnala en «Semana» o agrega paradas desde el mapa.'}</div>`;
  if (d && d.zonas.length) h += htmlZonasIr(f, d.zonas);
  if (vs.length) h += `<div class="vs-prog" role="progressbar" aria-valuemin="0" aria-valuemax="${vs.length}" aria-valuenow="${hechas}"><i style="width:${Math.round(hechas * 100 / vs.length)}%"></i></div><div class="vs-dim" style="margin-bottom:12px">${hechas} de ${vs.length} visita${vs.length === 1 ? '' : 's'}</div>`;
  if (sug.length) h += `<div class="vs-dia"><b>${sug.length} sugerida${sug.length === 1 ? '' : 's'} para hoy</b><div class="vs-dim">Según la frecuencia de cada prospecto en ${esc(d.zonas.join(' / '))}.</div>${sug.slice(0, 5).map(x => `<div class="vs-fila"><div class="t"><b>${esc(x.p.nombre)}</b><div class="vs-dim">${esc(x.p.localidad || x.p.municipio || '')}${x.tipo === 'nunca' ? ' · sin visita previa' : x.atraso > 0 ? ' · vencida hace ' + x.atraso + ' d' : ''}</div></div><button class="vs-btn" data-vs-a="quitar-sug" data-vs-id="${esc(x.p.id)}" data-vs-x="${f}" aria-label="Quitar sugerida">✕</button></div>`).join('')}${sug.length > 5 ? `<div class="vs-dim">y ${sug.length - 5} más…</div>` : ''}<button class="vs-btn pri blk" data-vs-a="conf-sug" data-vs-id="${f}">Programar las ${sug.length}</button></div>`;
  h += vs.length ? vs.map((v, i) => htmlVisita(v, i)).join('') : (sug.length ? '' : '<div class="empty">No hay visitas para hoy.</div>');
  const pend = vs.filter(v => v.estado !== 'hecha').length;
  if (pend) h += `<div class="vs-dock"><button class="vs-btn pri blk vs-go" data-vs-a="ruta-mapa">${IC('route', 22)}<span class="vs-go-t"><b>Ver ruta en el mapa</b><small>${pend} parada${pend === 1 ? '' : 's'} pendiente${pend === 1 ? '' : 's'}</small></span></button></div>`;
  h += `<div class="vs-sec2"><button class="vs-btn" data-vs-a="cliente" data-vs-id="${f}">${IC('search', 17)}<span>Buscar cliente</span></button><button class="vs-btn" data-vs-a="agregar-mapa">${IC('plus', 17)}<span>Agregar del mapa</span></button></div>`;
  if (atras.length) h += `<div style="margin-top:14px;font-weight:700;font-size:14px">Atrasadas (${atras.length})</div>` + atras.sort((a, b) => a.fecha < b.fecha ? 1 : -1).map(v => `<div class="vs-fila"><div class="t"><b>${esc(v.nombre)}</b><div class="vs-dim">${esc(fechaCorta(v.fecha))} · ${esc(v.localidad || v.municipio || '')}</div></div><button class="vs-btn" data-vs-a="mas" data-vs-id="${esc(v.id)}">⋯</button><button class="vs-btn" data-vs-a="hoy-mover" data-vs-id="${esc(v.id)}">Pasar a hoy</button></div>`).join('');
  return h;
}
function htmlSemana() {
  if (semLunes == null) semLunes = semanaInicial();
  const lunes = semLunes, h0 = hoyIso(), hasta = sumaDias(lunes, 4);
  let h = `<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px"><button class="vs-btn" data-vs-a="sem" data-vs-id="-7" aria-label="Semana anterior">‹</button><div style="flex:1;text-align:center;font-weight:700;font-size:14px">Semana del ${esc(fechaCorta(lunes))} al ${esc(fechaCorta(hasta))}${lunes === lunesDe(h0) ? '<div class="vs-dim">esta semana</div>' : ''}</div><button class="vs-btn" data-vs-a="sem" data-vs-id="7" aria-label="Semana siguiente">›</button></div>`;
  for (let i = 0; i < 6; i++) {
    const f = sumaDias(lunes, i), pl = planDe(f), d = pl && pl.dias[f] || { zonas: [], ini: '09:00', fin: '17:00' }, vs = delDia(f), sug = sugeridasDia(f), abierta = abierto === f;
    h += `<div class="vs-dia ${f === h0 ? 'hoy' : ''}"><div class="vs-dh"><b>${esc(fechaLarga(f))}</b><button class="vs-chip" style="margin:0" data-vs-a="hor" data-vs-id="${f}">${horaTxt(d.ini)} - ${horaTxt(d.fin)}</button></div>
      <div>${d.zonas.map((z, k) => `<span class="vs-chip">${ubicZona(z) ? '📍 ' : ''}${esc(z)} <button style="border:0;background:none;color:var(--text-dim);font-size:16px;min-width:24px" data-vs-a="zona-quita" data-vs-id="${f}" data-vs-x="${k}" aria-label="Quitar población">✕</button></span>`).join('')}<button class="vs-chip add" data-vs-a="zonas" data-vs-id="${f}">＋ Población</button></div>${recorridoTxt(d.zonas)}
      <div class="vs-dim" style="margin-top:6px">${vs.length} programada${vs.length === 1 ? '' : 's'}${sug.length ? ' · ' + sug.length + ' sugerida' + (sug.length === 1 ? '' : 's') : ''}${vs.length || sug.length ? ` · <a href="#" data-vs-a="dia" data-vs-id="${f}" style="color:var(--accent)">${abierta ? 'Ocultar' : 'Ver'}</a>` : ''}</div>`;
    h += `<button class="vs-btn blk" data-vs-a="cliente" data-vs-id="${f}" style="min-height:40px;margin-top:6px">🔎 Buscar cliente y programar visita</button>`;
    if (abierta) {
      h += vs.map(v => `<div class="vs-fila"><div class="t"><b>${esc(v.nombre)}</b><div class="vs-dim">${esc(v.localidad || v.municipio || '')}${v.estado === 'hecha' ? ' · ✓ hecha' : ''}${v.obs ? ' · ' + esc(v.obs.slice(0, 40)) : ''}${(v.folios || []).length ? ' · ' + v.folios.length + ' folio' + (v.folios.length === 1 ? '' : 's') : ''}</div></div><button class="vs-btn" data-vs-a="mas" data-vs-id="${esc(v.id)}" aria-label="Más opciones">⋯</button></div>`).join('') +
        sug.map(x => `<div class="vs-fila sug"><div class="t"><b>${esc(x.p.nombre)}</b><div class="vs-dim">${esc(x.p.localidad || x.p.municipio || '')}${x.tipo === 'nunca' ? ' · sin visita previa' : x.atraso > 0 ? ' · vencida hace ' + x.atraso + ' d' : ''}</div></div><button class="vs-btn" data-vs-a="quitar-sug" data-vs-id="${esc(x.p.id)}" data-vs-x="${f}" aria-label="Quitar sugerida">✕</button></div>`).join('');
    }
    if (sug.length) h += `<button class="vs-btn pri blk" data-vs-a="conf-sug" data-vs-id="${f}">Programar las ${sug.length} sugeridas</button>`;
    h += '</div>';
  }
  return h + `<button class="vs-btn blk" data-vs-a="sug-semana">✨ Sugerir la semana (según lo que más hay por visitar)</button><button class="vs-btn blk" data-vs-a="compartir">📤 Compartir plan (tabla para enviar)</button><button class="vs-btn blk" data-vs-a="ics">📅 Exportar a calendario (.ics)</button><div class="vs-dim" style="margin-top:6px">Tope sugerido: ${tope()} paradas por día.</div>`;
}
function htmlEquipo() {
  const dueños = {}; V.forEach(v => { dueños[v.owner] = 1; }); PL.forEach(p => { dueños[p.owner] = 1; });
  const lista = Object.keys(dueños).sort(); if (!equipoSel || !dueños[equipoSel]) equipoSel = lista[0] || ''; if (equipoLunes == null) equipoLunes = semanaInicial();
  if (!lista.length) return `<div class="empty">Aún no hay rutas de vendedores para mostrar. Aparecen aquí cuando cada uno guarda su plan con señal.</div>`;
  let h = `<select class="vs-in" id="vsEquipoSel" aria-label="Vendedor">${lista.map(o => `<option value="${esc(o)}" ${o === equipoSel ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px"><button class="vs-btn" data-vs-a="eq-sem" data-vs-id="-7">‹</button><div style="flex:1;text-align:center;font-weight:700;font-size:14px">Semana del ${esc(fechaCorta(equipoLunes))} al ${esc(fechaCorta(sumaDias(equipoLunes, 4)))}</div><button class="vs-btn" data-vs-a="eq-sem" data-vs-id="7">›</button></div>`;
  for (let i = 0; i < 6; i++) {
    const f = sumaDias(equipoLunes, i), pl = PL.get(planId(equipoSel, equipoLunes)), d = pl && pl.dias[f], vs = delDia(f, equipoSel), hechas = vs.filter(v => v.estado === 'hecha').length;
    if (!d && !vs.length) continue;
    h += `<div class="vs-dia"><div class="vs-dh"><b>${esc(fechaLarga(f))}</b><span class="vs-dim">${d ? horaTxt(d.ini) + ' - ' + horaTxt(d.fin) : ''}</span></div><div class="vs-dim">${d ? esc(d.zonas.join(' / ')) : 'Sin población asignada'} · ${hechas} de ${vs.length} visita${vs.length === 1 ? '' : 's'}</div>${vs.length ? `<div class="vs-prog"><i style="width:${Math.round(hechas * 100 / vs.length)}%"></i></div>` : ''}${vs.map(v => `<div class="vs-fila"><div class="t"><b>${v.estado === 'hecha' ? '✓ ' : ''}${esc(v.nombre)}</b><div class="vs-dim">${esc(v.localidad || v.municipio || '')}${v.obs ? ' · ' + esc(v.obs.slice(0, 60)) : ''}${(v.folios || []).length ? ' · ' + v.folios.length + ' folio(s)' : ''}</div></div></div>`).join('')}</div>`;
  }
  return h + `<div class="vs-dim">Solo lectura. Muestra lo que cada vendedor ya envió con señal.</div>`;
}

/* Acciones */
function accion(a, id, x) {
  const v = V.get(id);
  switch (a) {
    case 'vista': vista = id; return pintar();
    case 'sem': semLunes = sumaDias(semLunes, Number(id)); abierto = ''; return pintar();
    case 'eq-sem': equipoLunes = sumaDias(equipoLunes, Number(id)); return pintar();
    case 'dia': abierto = abierto === id ? '' : id; return pintar();
    case 'hecha': return v && marcarHecha(id, v.estado !== 'hecha');
    case 'ir': { const p = v && (pPorId(v.pid) || v); if (p) try { abrirParadaEnMapas({ lat: p.lat, lng: p.lng }, 'google'); } catch (e) {} return; }
    case 'ficha': if (v) { try { abrirDetalle(v.pid, 'agenda'); } catch (e) { toast('No se encontró la ficha'); } } return;
    case 'mas': return abrirMas(id);
    case 'folio': { const f = v && (v.folios || []).find(q => q.folio === x); if (f) marcarFolio(id, x, !f.entregado); return; }
    case 'hoy-mover': return reprogramar(id, hoyIso()), refrescar();
    case 'conf-sug': return confirmarSugeridas(id);
    case 'quitar-sug': omitirSugerida(id, x); return refrescar();
    case 'cliente': return abrirCliente(id);
    case 'ir-zona': { const pl = planDe(id), z = pl && pl.dias[id] && pl.dias[id].zonas[Number(x)], u = z && ubicZona(z); if (u) { try { abrirParadaEnMapas({ lat: u.lat, lng: u.lng }, 'google'); } catch (e) {} } else toast('Esa población aún no tiene ubicación'); return; }
    case 'zonas': return abrirZonas(id);
    case 'zona-quita': { const d = planDe(id), z = d && d.dias[id]; if (z) ponerZonas(id, z.zonas.filter((_, k) => k !== Number(x))); return; }
    case 'hor': return abrirHorario(id);
    case 'sug-semana': return sugerirSemana(semLunes), pintar();
    case 'compartir': return compartirPlan(semLunes);
    case 'ics': return exportarIcs(semLunes);
    case 'ruta-mapa': return verRutaEnMapa();
    case 'agregar-mapa': { const b = document.getElementById('btnPlanRuta'); if (b) b.click(); return; }
    case 'cierra': return cierra(document.querySelector('.vs-ov:last-child'));
  }
}
function enlazar(root) {
  if (!root) return;
  root.querySelectorAll('[data-vs-a]').forEach(b => { if (b._vs) return; b._vs = 1; b.addEventListener('click', e => { e.stopPropagation(); e.preventDefault(); accionExtra(b.dataset.vsA, b.dataset.vsId, b.dataset.vsX); }); });
  const s = root.querySelector('#vsEquipoSel'); if (s && !s._vs) { s._vs = 1; s.addEventListener('change', () => { equipoSel = s.value; pintar(); }); }
}
function verRutaEnMapa() {
  const f = hoyIso(), vs = delDia(f).filter(v => v.estado !== 'hecha'); if (!vs.length) { toast('No hay visitas pendientes hoy'); return; }
  const construir = origen => { ordenar(f, origen);
    const paradas = delDia(f).filter(v => v.estado !== 'hecha').map(v => pPorId(v.pid) || { id: v.pid, nombre: v.nombre, lat: v.lat, lng: v.lng, municipio: v.municipio, estatus: v.estatus || 'Prospecto', telefono: v.telefono });
    try { cargarRutaDelDia(paradas, origen); } catch (e) { toast('No se pudo abrir la ruta'); } };
  try { obtenerUbicacionReciente(120000, construir, () => construir(null)); } catch (e) { construir(null); }
}

/* Hojas de acción */
function abrirMas(id) {
  const v = V.get(id); if (!v) return; const o = overlay();
  o.innerHTML = `<div class="vs-card"><div class="vs-h">${esc(v.nombre)}<button data-x aria-label="Cerrar">✕</button></div><div class="vs-b">
    <button class="vs-btn" data-k="obs">📝 Observación${v.obs ? ' (editar)' : ''}</button><button class="vs-btn" data-k="folio">🧾 Agregar folio de cotización</button>
    <button class="vs-btn" data-k="rep">📆 Reprogramar</button><button class="vs-btn" data-k="quita" style="color:#ff6b6b">Quitar de la lista</button>
    <div class="vs-dim">Quitar solo la saca de esta lista; el prospecto sigue en el mapa con su frecuencia.</div></div></div>`;
  o.onclick = async e => { const t = e.target.closest('button');
    if (!t) { if (e.target === o) cierra(o); return; }
    if (t.hasAttribute('data-x')) return cierra(o);
    const k = t.dataset.k; cierra(o);
    if (k === 'obs') return abrirObs(id); if (k === 'folio') return abrirPicker(id); if (k === 'rep') return abrirReprogramar(id);
    if (k === 'quita') { let ok = true; try { ok = await confirmarMaps({ titulo: '¿Quitar de la lista?', mensaje: v.nombre + ' sale de esta lista. El prospecto no se borra.', confirmar: 'Quitar', tipo: 'peligro' }); } catch (e2) {} if (ok) { quitar(id); toast('Quitada de la lista'); refrescar(); } } };
}
function abrirObs(id) {
  const v = V.get(id); if (!v) return; const o = overlay('alto');
  o.innerHTML = `<div class="vs-card"><div class="vs-h">Observación · ${esc(v.nombre)}<button data-x aria-label="Cerrar">✕</button></div><div class="vs-b"><textarea class="vs-in" id="vsObs" rows="4" maxlength="500" placeholder="Ej. Pidió cotización de balatas, regresar el jueves">${esc(v.obs)}</textarea><button class="vs-btn pri" data-k="ok">Guardar</button></div></div>`;
  o.onclick = e => { const t = e.target.closest('button'); if (!t) { if (e.target === o) cierra(o); return; } if (t.hasAttribute('data-x')) return cierra(o); const val = o.querySelector('#vsObs').value; cierra(o); setObs(id, val); };
}
function abrirReprogramar(id) {
  const v = V.get(id); if (!v) return; const o = overlay('alto'), h = hoyIso();
  o.innerHTML = `<div class="vs-card"><div class="vs-h">Reprogramar · ${esc(v.nombre)}<button data-x aria-label="Cerrar">✕</button></div><div class="vs-b">
    <button class="vs-btn" data-f="${sumaDias(h, 1)}">Mañana · ${esc(fechaLarga(sumaDias(h, 1)))}</button><button class="vs-btn" data-f="${sumaDias(v.fecha, 7)}">+1 semana · ${esc(fechaLarga(sumaDias(v.fecha, 7)))}</button>
    <label class="vs-dim">Otra fecha</label><input class="vs-in" id="vsFecha" type="date" value="${esc(v.fecha)}"><button class="vs-btn pri" data-f="otra">Mover a esa fecha</button></div></div>`;
  o.onclick = e => { const t = e.target.closest('button'); if (!t) { if (e.target === o) cierra(o); return; } if (t.hasAttribute('data-x')) return cierra(o);
    const f = t.dataset.f === 'otra' ? o.querySelector('#vsFecha').value : t.dataset.f; if (!f) return; cierra(o); reprogramar(id, f); toast('Visita movida al ' + fechaLarga(f)); refrescar(); };
}
function abrirHorario(fecha) {
  const pl = planDe(fecha), d = pl && pl.dias[fecha] || { ini: '09:00', fin: '17:00' }, o = overlay('alto');
  o.innerHTML = `<div class="vs-card"><div class="vs-h">Horario · ${esc(fechaLarga(fecha))}<button data-x aria-label="Cerrar">✕</button></div><div class="vs-b"><label class="vs-dim">Inicio</label><input class="vs-in" id="vsIni" type="time" value="${esc(d.ini)}"><label class="vs-dim">Fin</label><input class="vs-in" id="vsFin" type="time" value="${esc(d.fin)}"><button class="vs-btn pri" data-k="ok">Guardar</button></div></div>`;
  o.onclick = e => { const t = e.target.closest('button'); if (!t) { if (e.target === o) cierra(o); return; } if (t.hasAttribute('data-x')) return cierra(o); const a = o.querySelector('#vsIni').value, b = o.querySelector('#vsFin').value; cierra(o); ponerHorario(fecha, a, b); };
}
function abrirZonas(fecha) {
  const pl = planDe(fecha), sel = new Set(pl && pl.dias[fecha] ? pl.dias[fecha].zonas : []), rank = rankingZonas(fecha).slice(0, 24), o = overlay('alto');
  const todas = {}; P().forEach(p => { if (p.municipio) todas[p.municipio] = 1; if (p.localidad) todas[p.localidad] = 1; });
  const pinta = () => { o.innerHTML = `<div class="vs-card"><div class="vs-h">Población · ${esc(fechaLarga(fecha))}<button data-x aria-label="Cerrar">✕</button></div><div class="vs-b">
    <div class="vs-dim">Ordenadas por lo que más hay por visitar. Puedes elegir más de una.</div>
    <div>${[...new Set(rank.map(r => r.zona).concat([...sel]))].map(z => { const r = rank.find(q => q.zona === z); return `<button class="vs-chip ${sel.has(z) ? 'sel' : ''}" data-z="${esc(z)}">${esc(z)}${r ? ' · ' + r.pend : ''}</button>`; }).join('')}</div>
    <label class="vs-dim" style="display:block;margin-top:10px">Otra población</label><input class="vs-in" id="vsZ" list="vsZl" placeholder="Escribe para buscar" autocomplete="off"><datalist id="vsZl">${Object.keys(todas).sort().slice(0, 600).map(z => `<option value="${esc(z)}">`).join('')}</datalist>
    <button class="vs-btn" data-k="add">Agregar</button><button class="vs-btn pri" data-k="ok">Guardar</button></div></div>`; };
  pinta();
  o.onclick = e => { const t = e.target.closest('button'); if (!t) { if (e.target === o) cierra(o); return; } if (t.hasAttribute('data-x')) return cierra(o);
    if (t.dataset.z) { sel.has(t.dataset.z) ? sel.delete(t.dataset.z) : sel.add(t.dataset.z); return pinta(); }
    if (t.dataset.k === 'add') { const z = (o.querySelector('#vsZ').value || '').trim(); if (z) sel.add(z); return pinta(); }
    if (t.dataset.k === 'ok') { const z = (o.querySelector('#vsZ').value || '').trim(); if (z) sel.add(z); cierra(o); ponerZonas(fecha, [...sel]); } };
}
function abrirPicker(id) {
  const v = V.get(id); if (!v) return; const o = overlay('alto'); let seq = 0, timer = null, ultima = [];
  o.innerHTML = `<div class="vs-card"><div class="vs-h">Folio · ${esc(v.nombre)}<button data-x aria-label="Cerrar">✕</button></div><div class="vs-b"><input class="vs-in" id="vsBusca" placeholder="Folio, cliente, número de cliente o teléfono" value="${esc((v.cli && v.cli.id) || soloDig(v.telefono).slice(-10))}" autocomplete="off"><div id="vsRes" class="vs-dim">Buscando…</div><button class="vs-btn" data-k="man">Escribir folio a mano</button></div></div>`;
  const pintar = (r, texto) => { ultima = r.lista || []; const box = o.querySelector('#vsRes'); if (!box) return;
    box.innerHTML = (r.offline ? '<div class="vs-dim" style="margin-bottom:8px">Sin conexión: solo cotizaciones ya consultadas en este aparato.</div>' : '') + (r.mensaje ? `<div class="vs-dim">${esc(r.mensaje)}</div>` : '') +
      (ultima.length ? ultima.map((c, k) => `<div class="vs-res"><b>${esc(c.folio)}</b> · ${esc(c.cliente)} <span style="float:right;font-weight:700">${moneda(c.total)}</span><div class="vs-dim">${esc(c.estado)}${c.idCliente ? ' · ID ' + esc(c.idCliente) : ''}${c.telefono ? ' · ' + esc(c.telefono) : ''}</div><button class="vs-btn pri" data-k="el" data-n="${k}" style="margin-top:6px">Agregar</button></div>`).join('') : '<div class="vs-dim">Sin resultados' + (texto ? ' para «' + esc(texto) + '»' : '') + '.</div>'); };
  const buscar = async () => { const t = o.querySelector('#vsBusca').value, mi = ++seq; const r = await buscarCot(t); if (mi !== seq || !o.isConnected) return; pintar(r, t); };
  o.querySelector('#vsBusca').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(buscar, 450); });
  o.onclick = e => { const t = e.target.closest('button'); if (!t) { if (e.target === o) cierra(o); return; } if (t.hasAttribute('data-x')) return cierra(o);
    if (t.dataset.k === 'el') { const c = ultima[Number(t.dataset.n)]; cierra(o); if (c) agregarFolio(id, c); return; }
    if (t.dataset.k === 'man') { const f = (prompt('Folio de la cotización (ej. M00086):') || '').trim().toUpperCase(); cierra(o); if (f) agregarFolio(id, { folio: f, manual: true }); } };
  buscar();
}

// Puntos donde se necesita el mapa con calles: poblaciones del plan (esta semana y la siguiente, de hoy en adelante) y visitas pendientes de los próximos 14 días.
function puntosDeDetalle() {
  const h = hoyIso(), lun = lunesDe(h), pts = [], zs = new Set();
  for (let i = 0; i < 14; i++) { const f = sumaDias(lun, i); if (f < h) continue; const pl = planDe(f), d = pl && pl.dias[f]; (d ? d.zonas || [] : []).forEach(z => zs.add(z)); }
  zs.forEach(z => { P().filter(p => elegible(p) && coincideZona(p, [norm(z)])).forEach(p => pts.push({ lat: Number(p.lat), lng: Number(p.lng) })); const u = ubicZona(z); if (u) pts.push({ lat: u.lat, lng: u.lng }); });
  activas().filter(v => v.estado === 'pendiente' && v.fecha >= h && v.fecha <= sumaDias(h, 14)).forEach(v => { const p = pPorId(v.pid) || v; if (isFinite(p.lat) && isFinite(p.lng)) pts.push({ lat: Number(p.lat), lng: Number(p.lng) }); });
  return { puntos: pts, zonas: [...zs] };
}

/* ───────────── Cliente: buscar por nombre, número o teléfono y programar la visita ───────────── */
const LS_CLI = () => 'gc_visitas_clientes_v1:' + usr();
const leerCli = () => { try { return JSON.parse(localStorage.getItem(LS_CLI()) || '[]') || []; } catch (e) { return []; } };
function recordarCli(l) { try { const m = {}; leerCli().concat(l).forEach(c => { if (c && (c.id || c.telefono)) m[(c.id || '') + '|' + (c.telefono || '')] = c; }); localStorage.setItem(LS_CLI(), JSON.stringify(Object.values(m).slice(-400))); } catch (e) {} }
const ult10 = s => soloDig(s).slice(-10);
function coincideCli(c, q) {
  const t = String(q || '').trim(), qn = norm(t); if (!qn) return false;
  if (/^\d+$/.test(t)) return String(c.id || '').toLowerCase().indexOf(t.toLowerCase()) === 0 || (t.length >= 4 && soloDig(c.telefono).indexOf(t) !== -1);
  return qn.split(' ').every(w => norm(c.nombre).indexOf(w) !== -1);
}
async function apiPost(action, extra) {
  const ctl = new AbortController(), corte = setTimeout(() => ctl.abort(), 20000);
  try { const r = await fetch(LOGIN_API_URL, { method: 'POST', mode: 'cors', headers: { 'Content-Type': 'text/plain' }, signal: ctl.signal, body: JSON.stringify(Object.assign({ action: action, correo: usuarioActual, token: tokenActual }, extra)) }); return await r.json(); }
  finally { clearTimeout(corte); }
}
async function buscarClientes(q) {
  const t = String(q || '').trim(), local = () => leerCli().filter(c => coincideCli(c, t)).slice(0, 15);
  if (t.length < 2) return { lista: [] };
  if (!navigator.onLine) return { offline: true, lista: local() };
  try {
    const rs = await apiPost('buscarMecanicoDirectorio', { consulta: t });
    if (!rs || !rs.success) return { mensaje: (rs && rs.message) || 'No se pudo buscar.', lista: local() };
    const lista = rs.coincidencias || []; recordarCli(lista); return { lista: lista };
  } catch (e) { return { offline: true, lista: local() }; }
}
function prospectosDeCliente(cli) {   // el prospecto del mapa que corresponde al cliente: por teléfono; si no, por nombre
  const t = ult10(cli.telefono), ps = P().filter(elegible), porTel = t.length >= 7 ? ps.filter(p => ult10(telDe(p)) === t) : [];
  if (porTel.length) return porTel.slice(0, 5);
  const pal = norm(cli.nombre).split(' ').filter(w => w.length > 2);
  return pal.length ? ps.filter(p => { const n = norm(p.nombre); return pal.every(w => n.indexOf(w) !== -1); }).slice(0, 5) : [];
}
function buscarProspectosLocal(q) {
  const qn = norm(q), qd = soloDig(q); if (qn.length < 2) return [];
  return P().filter(p => elegible(p) && ((qd.length >= 4 && soloDig(telDe(p)).indexOf(qd) !== -1) || qn.split(' ').every(w => norm(p.nombre + ' ' + (p.localidad || '') + ' ' + (p.municipio || '')).indexOf(w) !== -1))).slice(0, 15);
}
function abrirCliente(fecha) {
  const o = overlay('alto'); let seq = 0, timer = null, res = { lista: [] }, ps = [];
  const fechaSel = fecha || hoyIso();
  o.innerHTML = `<div class="vs-card"><div class="vs-h"><span id="vsCt">Buscar cliente</span><button data-x aria-label="Cerrar">✕</button></div><div class="vs-b" id="vsCb"></div></div>`;
  const cb = o.querySelector('#vsCb');
  const paso1 = () => {
    o.querySelector('#vsCt').textContent = 'Buscar cliente';
    cb.innerHTML = `<div class="vs-dim">Para programar la visita del ${esc(fechaLarga(fechaSel))}. Busca por nombre, número de cliente o teléfono.</div><input class="vs-in" id="vsCq" placeholder="Nombre, número de cliente o teléfono" autocomplete="off"><div id="vsCr" class="vs-dim"></div>`;
    cb.querySelector('#vsCq').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(buscar, 350); });
    setTimeout(() => { const i = cb.querySelector('#vsCq'); if (i) i.focus(); }, 30);
  };
  const pinta = q => {
    const box = cb.querySelector('#vsCr'); if (!box) return;
    box.innerHTML = (res.offline ? '<div style="margin-bottom:8px">Sin conexión: solo clientes que ya habías buscado en este aparato.</div>' : '') + (res.mensaje ? `<div style="margin-bottom:8px">${esc(res.mensaje)}</div>` : '') +
      (res.lista.length ? '<div style="font-weight:700;margin:6px 0">Clientes</div>' + res.lista.map((c, k) => `<div class="vs-res"><b>${esc(c.nombre)}</b><div class="vs-dim">${c.id ? 'ID ' + esc(c.id) + ' · ' : ''}${esc(c.telefono || '')}</div><button class="vs-btn pri" data-k="cli" data-n="${k}" style="margin-top:6px">Elegir</button></div>`).join('') : '') +
      (ps.length ? '<div style="font-weight:700;margin:10px 0 6px">Prospectos en el mapa</div>' + ps.map((p, k) => `<div class="vs-res"><b>${esc(p.nombre)}</b><div class="vs-dim">${esc(p.localidad || p.municipio || '')}${telDe(p) ? ' · ' + esc(telDe(p)) : ''}</div><button class="vs-btn" data-k="pro" data-n="${k}" style="margin-top:6px">Programar visita</button></div>`).join('') : '') +
      (!res.lista.length && !ps.length && String(q || '').trim().length >= 2 ? '<div>Sin resultados para «' + esc(q) + '».</div>' : '');
  };
  const buscar = async () => {
    const i = cb.querySelector('#vsCq'); if (!i) return; const q = i.value, mi = ++seq;
    ps = buscarProspectosLocal(q); pinta(q);   // lo del mapa sale al instante, aun sin internet
    const r = await buscarClientes(q); if (mi !== seq || !o.isConnected || !cb.querySelector('#vsCq')) return; res = r; pinta(q);
  };
  const paso2 = cli => {
    o.querySelector('#vsCt').textContent = 'Cliente';
    const cand = prospectosDeCliente(cli); let selPid = cand[0] ? String(cand[0].id) : null; const folSel = new Map(); let lista = [];
    cb.innerHTML = `<button class="vs-btn" data-k="atras" style="margin-bottom:8px">‹ Otra búsqueda</button>
      <div class="vs-res"><b>${esc(cli.nombre)}</b><div class="vs-dim">${cli.id ? 'ID ' + esc(cli.id) + ' · ' : ''}${esc(cli.telefono || '')}</div></div>
      <div style="font-weight:700;margin:10px 0 6px">¿Dónde está? (prospecto del mapa)</div><div id="vsPros"></div>
      <input class="vs-in" id="vsPq" placeholder="Buscar su ubicación por nombre o población" autocomplete="off"><div id="vsPl"></div>
      <div style="font-weight:700;margin:10px 0 6px">Folios de este cliente (opcional)</div><div id="vsFol" class="vs-dim">Buscando…</div>
      <label class="vs-dim" style="display:block;margin-top:10px">Fecha de la visita</label><input class="vs-in" id="vsFc" type="date" value="${esc(fechaSel)}"><button class="vs-btn pri" data-k="prog">Programar visita</button>`;
    const pintaPros = (arr, caja) => { cb.querySelector(caja).innerHTML = arr.length ? arr.map(p => `<label class="vs-res" style="display:flex;gap:10px;align-items:center"><input type="radio" name="vsP" data-pid="${esc(p.id)}" ${String(p.id) === selPid ? 'checked' : ''}><span><b>${esc(p.nombre)}</b><div class="vs-dim">${esc(p.localidad || p.municipio || '')}${telDe(p) ? ' · ' + esc(telDe(p)) : ''}</div></span></label>`).join('') : ''; };
    if (cand.length) pintaPros(cand, '#vsPros'); else cb.querySelector('#vsPros').innerHTML = '<div class="vs-dim">No encontré a este cliente entre tus prospectos. Búscalo abajo; si no está, agrégalo como prospecto desde el mapa (＋).</div>';
    cb.querySelector('#vsPq').addEventListener('input', e => { const arr = buscarProspectosLocal(e.target.value); pintaPros(arr, '#vsPl'); });
    const pintaFol = r => {
      const caja = cb.querySelector('#vsFol'); if (!caja) return;
      const t10 = ult10(cli.telefono), nn = norm(cli.nombre);
      lista = (r.lista || []).filter(c => (cli.id && c.idCliente && String(c.idCliente) === String(cli.id)) || (t10.length >= 7 && ult10(c.telefono) === t10) || (nn && norm(c.cliente) === nn));
      caja.innerHTML = (r.offline ? '<div style="margin-bottom:6px">Sin conexión: solo cotizaciones ya consultadas en este aparato.</div>' : '') + (lista.length ? lista.map((c, k) => `<label class="vs-res" style="display:flex;gap:10px;align-items:center"><input type="checkbox" data-f="${k}"><span><b>${esc(c.folio)}</b> · ${moneda(c.total)}<div class="vs-dim">${esc(c.estado)} · ${(c.items || []).length} producto${(c.items || []).length === 1 ? '' : 's'}</div></span></label>`).join('') : 'No hay cotizaciones de este cliente.');
    };
    buscarCot(cli.id || ult10(cli.telefono) || cli.nombre).then(pintaFol);
    cb.onchange = e => { const t = e.target;
      if (t.name === 'vsP') selPid = t.dataset.pid;
      if (t.dataset.f != null) { const c = lista[Number(t.dataset.f)]; if (c) { t.checked ? folSel.set(c.folio, c) : folSel.delete(c.folio); } } };
    cb.onclick = e => { const t = e.target.closest('button'); if (!t) return;
      if (t.dataset.k === 'atras') return paso1o();
      if (t.dataset.k === 'prog') {
        const p = pPorId(selPid); if (!p) { toast('Elige el prospecto donde está el cliente'); return; }
        const f = o.querySelector('#vsFc').value || fechaSel, fols = [...folSel.values()];
        cierra(o); const v = programar(p, f, 'cliente'); v.cli = { id: cli.id || '', nombre: cli.nombre || '', tel: cli.telefono || '' }; guardarV(v); fols.forEach(c => agregarFolio(v.id, c));
        toast('Visita programada: ' + cli.nombre + ' · ' + fechaLarga(f) + (fols.length ? ' · ' + fols.length + ' folio' + (fols.length === 1 ? '' : 's') : '')); refrescar();
      } };
  };
  const paso1o = () => { cb.onchange = null; cb.onclick = clic1; paso1(); };
  const clic1 = e => { const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.k === 'cli') { const c = res.lista[Number(t.dataset.n)]; if (c) paso2(c); return; }
    if (t.dataset.k === 'pro') { const p = ps[Number(t.dataset.n)]; if (!p) return; cierra(o); programar(p, fechaSel, 'manual'); toast('Visita programada: ' + p.nombre + ' · ' + fechaLarga(fechaSel)); refrescar(); } };
  o.onclick = e => { if (e.target === o) return cierra(o); const t = e.target.closest('button'); if (t && t.hasAttribute('data-x')) return cierra(o); };
  cb.onclick = clic1;
  paso1();
}

/* ───────────── Piezas para la hoja «Ruta» del mapa ───────────── */
const visitaDeHoy = pid => delDia(hoyIso()).find(v => v.pid === String(pid)) || null;
function htmlBarra() {
  const vs = delDia(hoyIso()); if (!vs.length) return ''; estilos();
  const h = vs.filter(v => v.estado === 'hecha').length;
  return `<div style="margin:0 0 12px"><div style="font-weight:700;font-size:14px">Hoy: ${h} de ${vs.length} visita${vs.length === 1 ? '' : 's'}</div><div class="vs-prog"><i style="width:${Math.round(h * 100 / vs.length)}%"></i></div><div class="vs-dim" style="margin-bottom:8px">${esc(estadoSyncTexto())}</div><button class="vs-btn blk" data-vs-a="abrir-rutas" style="margin:0">Abrir Rutas (hoy y semana)</button></div>`;
}
function htmlParada(p) {
  const v = visitaDeHoy(p.id); if (!v) return ''; estilos();
  return `${v.obs ? `<div class="vs-obs">${esc(v.obs)}</div>` : ''}${htmlFolios(v)}<div class="vs-acc"><button class="pri" data-vs-a="hecha" data-vs-id="${esc(v.id)}">${IC(v.estado === 'hecha' ? 'undo' : 'check')}<span>${v.estado === 'hecha' ? 'Visitada · deshacer' : 'Visita hecha'}</span></button><button class="sec" data-vs-a="mas" data-vs-id="${esc(v.id)}" aria-label="Más opciones">${IC('more', 20)}</button></div>`;
}
const _acc = accion;
function accionExtra(a, id, x) { if (a === 'sync-ahora') { API.sincronizarAhora(); try { toast('Sincronizando…'); } catch (e) {} return; } if (a === 'abrir-rutas') { try { cambiarTab('agenda', 'mapa'); } catch (e) {} return; } return _acc(a, id, x); }
function registrarRuta(paradas) {   // la ruta calculada en el mapa queda como visitas de HOY
  const f = hoyIso(); (paradas || []).forEach((p, i) => programar(p, f, 'manual', i)); refrescar();
}
function quitarPorProspecto(pid) { const v = visitaDeHoy(pid); if (v && v.estado === 'pendiente') { v.reinicia = false; v.omitidaTs = Date.now(); v.estado = 'omitida'; guardarV(v); } }
function siguientePendiente() {
  const v = delDia(hoyIso()).find(x => x.estado === 'pendiente'); if (!v) return null;
  const p = pPorId(v.pid); return p || { id: v.pid, lat: v.lat, lng: v.lng, nombre: v.nombre };
}

/* ───────────── Arranque ───────────── */
let usuarioMigrado = '';
function latido() {
  if (!cargado) return;
  deduplicar();
  if (!fbListo()) { try { iniciarFirebaseVentaRuta(); } catch (e) {} }
  iniciarSync();
  const u = usr(); if (u && u !== usuarioMigrado) { usuarioMigrado = u; migrar().then(refrescar); }
  empujar();
}
cargarLocalidades();
asegurar().then(() => { metaGet('ultSync').then(t => { ultSync = t || 0; }); latido(); });
setInterval(latido, 5000);
try { window.addEventListener('online', () => { latido(); refrescar(); }); window.addEventListener('offline', () => refrescar()); } catch (e) {}

const API = {
  render: render, htmlBarra: htmlBarra, htmlParada: htmlParada, registrarRuta: registrarRuta, quitarPorProspecto: quitarPorProspecto, siguientePendiente: siguientePendiente,
  enlazar: root => { if (!root) return; root.querySelectorAll('[data-vs-a]').forEach(b => { if (b._vs) return; b._vs = 1; b.addEventListener('click', e => { e.stopPropagation(); e.preventDefault(); accionExtra(b.dataset.vsA, b.dataset.vsId, b.dataset.vsX); }); }); },
  resumen: () => ({ visitas: V.size, planes: PL.size, pendientesEnvio: pendientesEnvio(), ultSync: ultSync, errorAlmacen: errorAlmacen, errSync: errSync, cargado: cargado }),
  sincronizarAhora: () => { if (window._fsRoto && typeof repararCacheFirestore === 'function') { try { toast('Reparando conexión…'); } catch (e) {} repararCacheFirestore(true); return; } try { reintentarFirebaseVentaRutaYa(); } catch (e) {} subKey = ''; iniciarSync(); refrescar(); diagnosticar(); return empujar(true).then(r => { try { toast(!r ? 'Nada pendiente por enviar' : r.ok === r.total ? 'Enviado ✔ (' + r.ok + ')' : 'No se pudo enviar (' + (r.total - r.ok) + ' de ' + r.total + '): ' + r.err); } catch (e) {} return r; }); },
  asegurar: asegurar,
  _t: { V: V, PL: PL, programar: programar, reprogramar: reprogramar, quitar: quitar, omitirSugerida: omitirSugerida, marcarHecha: marcarHecha, ciclo: ciclo, candidatosZona: candidatosZona, sugeridasDia: sugeridasDia, rankingZonas: rankingZonas,
    ponerZonas: ponerZonas, ponerHorario: ponerHorario, sugerirSemana: sugerirSemana, textoPlan: textoPlan, textoIcs: textoIcs, migrar: migrar, delDia: delDia, lunesDe: lunesDe, sumaDias: sumaDias, fechaLarga: fechaLarga, horaTxt: horaTxt, setObs: setObs, agregarFolio: agregarFolio, marcarFolio: marcarFolio, confirmarSugeridas: confirmarSugeridas, ordenar: ordenar, htmlHoy: htmlHoy, htmlSemana: htmlSemana, htmlEquipo: htmlEquipo }
};
API.puntosDeDetalle = puntosDeDetalle; API._t.ubicZona = ubicZona; API._t.htmlZonasIr = htmlZonasIr; API._t.recorridoTxt = recorridoTxt; API._t.abrirCliente = abrirCliente; API._t.cargarLocalidades = cargarLocalidades; API._t.buscarClientes = buscarClientes; API._t.prospectosDeCliente = prospectosDeCliente;
try { window.Visitas = API; } catch (e) {}
try { if (typeof module !== 'undefined' && module.exports) module.exports = API; } catch (e) {}
})();
