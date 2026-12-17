// Service worker: deja la app abrir sin conexión (los datos los guarda Firestore en el dispositivo).
// Estrategia: red primero (para recibir siempre la última versión) y, si no hay red, lo guardado.
// Nunca intercepta las llamadas a Firebase/Firestore: esas las maneja el SDK.
const CACHE = "sismo-shell-v2";
const BASE = ["./", "index.html", "css/styles.css", "js/app.js", "js/firebase.js", "js/firebase-config.js",
  "js/utils.js", "js/auditoria.js", "js/usuarios.js", "js/comprobante.js", "js/escaner.js", "js/informes.js", "js/reiniciar.js", "js/importar-consolidado.js",
  "img/logo-alcaldia.png", "img/icon-192.png", "manifest.webmanifest"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(BASE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (/firestore|identitytoolkit|securetoken|googleapis\.com\/(v1|google)/.test(url.hostname + url.pathname)) return;
  // Librerías (CDN), fuentes y archivos propios: red primero, caché de respaldo.
  e.respondWith(
    fetch(req).then((resp) => {
      if (resp && (resp.ok || resp.type === "opaque")) {
        const copia = resp.clone();
        caches.open(CACHE).then((c) => c.put(req, copia));
      }
      return resp;
    }).catch(() => caches.match(req).then((r) => r || caches.match("index.html")))
  );
});
