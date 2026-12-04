// sw.js — Prospectos & Rutas GC
// Estrategia: cache-first para el shell de la app y para tiles de mapa,
// para que la herramienta funcione sin señal una vez usada al menos una vez
// en la zona donde se necesita.

const CACHE_SHELL = 'rutas-gc-shell-v138';
const CACHE_TILES = 'rutas-gc-tiles-v1';

const SHELL_ASSETS = [
  './',
  './index.html',
  './nota-venta.js',
  './red-real.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon.svg',
  './apple-touch-icon.png',
  './denue-import.json',
  './leaflet-rotate.js',
  './logos-marcas.js',
  './cotizador.js',
  './visitas.js',
  './diagnostico.js',
  './promos-imagen.js',
  './spotify.js',
  './fronteras.json',
  './estados.json',
  './localidades.json',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.css',
  'https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.Default.css',
  'https://unpkg.com/leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js',
  // Firebase (bloquea el arranque de la app si no carga) y librerías de PDF/Excel:
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js',
  './vendor/firebase-firestore-compat-10.14.1-gc.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore-compat.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
  'https://cdn.sheetjs.com/xlsx-0.18.5/package/dist/xlsx.full.min.js'
];

// Precarga tolerante: cada archivo por separado. Antes un solo cache.addAll: si UNO fallaba
// (por ejemplo por señal débil) no se guardaba NINGUNO y la app quedaba sin caché.
// Si el servidor externo no permite CORS se guarda igual la respuesta "opaca", que
// sirve para cargar el <script> sin conexión.
async function precargarShell(){
  const cache = await caches.open(CACHE_SHELL);
  await Promise.all(SHELL_ASSETS.map(async (url) => {
    try{
      if(await cache.match(url)) return;
      const resp = await fetch(url, { cache: 'reload' });
      if(resp && (resp.ok || resp.type === 'opaque')){ await cache.put(url, resp); return; }
    } catch(e){}
    try{
      const resp = await fetch(new Request(url, { mode: 'no-cors' }));
      if(resp) await cache.put(url, resp);
    } catch(e){}
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(precargarShell().catch(() => {
    // Si falla el precache (p.ej. sin señal en la primera instalación),
    // no tronar la instalación; se irá cacheando bajo demanda con fetch.
  }));
  self.skipWaiting();
});

// Archivos sin los que la app no abre. Si el caché nuevo no los tiene completos (p. ej. se instaló con
// señal mala o con datos móviles sin acceso a github.io), NO se borra el caché anterior: así la app
// sigue abriendo con la versión que ya funcionaba en lugar de mostrar «504 Offline y sin caché».
const SHELL_CRITICO = ['./index.html', './cotizador.js', './nota-venta.js', './manifest.json'];

async function shellNuevoCompleto(){
  try{
    const cache = await caches.open(CACHE_SHELL);
    const r = await Promise.all(SHELL_CRITICO.map((u) => cache.match(u)));
    return r.every(Boolean);
  } catch(e){ return false; }
}

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    if(await shellNuevoCompleto()){
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE_SHELL && k !== CACHE_TILES).map((k) => caches.delete(k)));
    }
  })());
  self.clients.claim();
});

// Busca primero en el caché actual y, si no está, en cualquiera de los anteriores que sigan guardados.
async function matchShell(request, opts){
  try{
    const actual = await caches.open(CACHE_SHELL);
    const r = await actual.match(request, opts);
    if(r) return r;
  } catch(e){}
  return caches.match(request, opts);
}

function isTileRequest(url) {
  return /tile\.openstreetmap\.org|tile\.osm\.org|\{s\}\.tile/.test(url);
}

// Respuesta de reserva cuando no hay caché ni red disponible, para nunca
// resolver el fetch event con `undefined` (eso el navegador lo trata como
// un error de red "misterioso", en vez de un 504 explicable).
function offlineFallbackResponse() {
  return new Response('', { status: 504, statusText: 'Offline y sin caché' });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = request.url;

  // favicon.ico no forma parte de los assets del proyecto: no lo
  // interceptamos, se deja pasar directo a la red del navegador.
  if (url.endsWith('/favicon.ico')) return;

  // Prueba de conexión real (red-real.js): debe ir SIEMPRE a la red; si la atendiera el caché diría «hay internet» sin haberla.
  if (url.indexOf('__ping=') !== -1) return;

  // Datos "en vivo" (lista de cuadros del radar, clima y satélite): siempre directo a la
  // red. Antes caían en cache-first y devolvían la respuesta de la vez
  // anterior, por lo que el radar/pronóstico podían mostrarse desfasados.
  // Sin señal simplemente fallan y la app ya avisa.
  if (/api\.rainviewer\.com|api\.open-meteo\.com|gibs\.earthdata\.nasa\.gov|mapservices\.weather\.noaa\.gov|ibasemaps-api\.arcgis\.com/.test(url)) return;

  // Spotify (estado de reproducción, playlists, portadas): siempre directo a la red. En cache-first el
  // reproductor mostraría la canción de hace rato y se guardarían portadas sin necesidad.
  if (/api\.spotify\.com|accounts\.spotify\.com|\.scdn\.co/.test(url)) return;

  // Mapa vectorial (mosaicos, estilos, tipografías) y su librería: directo a la red y a la caché HTTP del
  // navegador. Si pasaran por aquí se guardarían en el shell sin límite y con `cache:'reload'` irían más lentas.
  // Sin señal la app usa el mapa clásico, que sí trae sus mosaicos guardados.
  if (/tiles\.openfreemap\.org|unpkg\.com\/maplibre-gl|realearth\.ssec\.wisc\.edu/.test(url)) return; // RealEarth (satélite y rayos): siempre datos frescos de la red

  if (isTileRequest(url)) {
    // Tiles: cache-first, y se van guardando conforme el usuario navega el mapa
    // con señal, para poder verlos después sin conexión.
    event.respondWith(
      caches.open(CACHE_TILES).then((cache) =>
        cache.match(request).then((cached) => {
          if (cached) return cached;
          // Tope de 4 s: con el paquete de datos agotado el celular dice «4G» pero la petición se queda colgada.
          const ctl = new AbortController(); const tope = setTimeout(() => ctl.abort(), 4000);
          return fetch(request, { signal: ctl.signal })
            .then((response) => {
              clearTimeout(tope);
              if (response && response.status === 200) {
                cache.put(request, response.clone()).catch(() => {});
              }
              return response;
            })
            .catch(() => { clearTimeout(tope); return cached || offlineFallbackResponse(); });
        })
      )
    );
    return;
  }

  // Shell y librerías: cache-first con actualización en segundo plano.
  // cache:'reload' obliga a saltarse la caché HTTP del navegador/CDN para
  // esta petición puntual — sin esto, el "fetch de red" de aquí podía
  // recibir una respuesta vieja igual, y la app tardaba mucho más de lo
  // esperado en reflejar cambios nuevos.
  const esNavegacion = request.mode === 'navigate';
  event.respondWith(
    matchShell(request, esNavegacion ? { ignoreSearch: true } : undefined).then((cachedDirecto) => {
      const cached = cachedDirecto || (esNavegacion ? matchShell('./index.html') : null);
      return Promise.resolve(cached);
    }).then((cached) => {
      const network = fetch(request, { cache: 'reload' })
        .then((response) => {
          // Clonamos de inmediato, antes de que nadie más pueda leer el
          // cuerpo de la respuesta — evita el error "Response body is
          // already used" si esta misma respuesta llega a tocarse dos veces.
          // Las respuestas opacas (sin CORS) solo se guardan si son scripts/estilos: cada una
          // cuenta ~7 MB de cuota en Chrome, no conviene guardar imágenes así.
          const opacaUtil = response && response.type === 'opaque' && (request.destination === 'script' || request.destination === 'style');
          if (response && (response.status === 200 || opacaUtil)) {
            const copy = response.clone();
            caches.open(CACHE_SHELL).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => cached || offlineFallbackResponse());
      return cached || network;
    })
  );
});
