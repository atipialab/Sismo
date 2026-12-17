// Reinicio de datos de personas (damnificados, núcleo familiar, personas sin RUD y entregas).
// Conserva: inventario (y su stock), entradas/ajustes, usuarios y roles, auditoría y resumen general.
import {
  db, auth, collection, doc, getDocs, writeBatch, increment
} from "./firebase.js";
import { registrarAuditoria } from "./auditoria.js";

const COLECCIONES_RESPALDO = ["damnificados", "familiares", "personas_sin_rud", "movimientos", "inventario"];
// Estas son opcionales: si las reglas todavía no las permiten, se omiten sin frenar el reinicio.
const COLECCIONES_OPCIONALES = ["resumen", "usuarios", "auditoria"];

async function descargarRespaldo() {
  const salida = { generado: new Date().toISOString(), por: auth.currentUser?.email || "", colecciones: {} };
  for (const nombre of COLECCIONES_RESPALDO) {
    const snap = await getDocs(collection(db, nombre));
    salida.colecciones[nombre] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }
  for (const nombre of COLECCIONES_OPCIONALES) {
    try {
      const snap = await getDocs(collection(db, nombre));
      salida.colecciones[nombre] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (err) {
      console.warn(`Respaldo: se omitió ${nombre}`, err);
    }
  }
  const blob = new Blob([JSON.stringify(salida)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `respaldo-antes-de-reiniciar-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return Object.fromEntries(Object.entries(salida.colecciones).map(([k, v]) => [k, v.length]));
}

async function borrarRefs(refs) {
  const LOTE = 400;
  for (let i = 0; i < refs.length; i += LOTE) {
    const batch = writeBatch(db);
    refs.slice(i, i + LOTE).forEach((r) => batch.delete(r));
    await batch.commit();
  }
}

export function initReiniciar({ mostrarToast }) {
  const btn = document.getElementById("btn-reiniciar");
  btn.addEventListener("click", async () => {
    if (!confirm(
      "REINICIAR DATOS DE PERSONAS\n\n" +
      "Se van a BORRAR:\n" +
      "• Todos los damnificados\n• Todo el núcleo familiar\n• Todas las personas sin RUD\n• Todas las entregas (salidas). Su cantidad se devuelve al stock.\n\n" +
      "Se CONSERVAN: inventario, entradas y ajustes, usuarios y roles, auditoría y resumen general.\n\n" +
      "Primero se descargará un respaldo completo. ¿Continuar?")) return;
    if (prompt("Para confirmar escribe REINICIAR (en mayúsculas):") !== "REINICIAR") {
      mostrarToast("Reinicio cancelado: no se borró nada.");
      return;
    }
    btn.disabled = true;
    let etapa = "respaldo";
    try {
      mostrarToast("Descargando respaldo completo…");
      const conteos = await descargarRespaldo();
      if (!confirm(
        `Se descargó el respaldo (${Object.entries(conteos).map(([k, v]) => `${k}: ${v}`).join(", ")}).\n\n` +
        "Comprueba que el archivo esté en tus descargas. Si aceptas, se borra de inmediato y no se puede deshacer. ¿Borrar ahora?")) {
        mostrarToast("Reinicio cancelado: no se borró nada.");
        return;
      }

      mostrarToast("Borrando… no cierres esta pestaña.");
      etapa = "lectura de movimientos e inventario";
      // 1) Entregas: se borran por lotes y, en el mismo lote, se devuelve su cantidad al stock.
      const movSnap = await getDocs(collection(db, "movimientos"));
      const invSnap = await getDocs(collection(db, "inventario"));
      const idsInv = new Set(invSnap.docs.map((d) => d.id));
      const salidas = movSnap.docs.filter((d) => d.data().tipo === "salida");
      etapa = "borrado de entregas y devolución de stock";
      const LOTE = 200;
      for (let i = 0; i < salidas.length; i += LOTE) {
        const trozo = salidas.slice(i, i + LOTE);
        const devol = new Map();
        trozo.forEach((d) => {
          const m = d.data();
          if (m.itemId && idsInv.has(m.itemId)) devol.set(m.itemId, (devol.get(m.itemId) || 0) + (Number(m.cantidad) || 0));
        });
        const batch = writeBatch(db);
        trozo.forEach((d) => batch.delete(d.ref));
        devol.forEach((cant, itemId) => batch.update(doc(db, "inventario", itemId), { stock: increment(cant) }));
        await batch.commit();
      }
      // 2) Personas
      const borrados = { salidas: salidas.length };
      for (const nombre of ["damnificados", "familiares", "personas_sin_rud"]) {
        etapa = `borrado de ${nombre}`;
        const snap = await getDocs(collection(db, nombre));
        await borrarRefs(snap.docs.map((d) => d.ref));
        borrados[nombre] = snap.size;
      }
      await registrarAuditoria("Reinició datos de personas",
        `Borró ${borrados.damnificados} damnificados, ${borrados.familiares} integrantes de núcleo familiar, ${borrados.personas_sin_rud} personas sin RUD y ${borrados.salidas} entregas (stock devuelto). Se descargó respaldo antes.`);
      mostrarToast(`Listo: ${borrados.damnificados} damnificados, ${borrados.familiares} familiares, ${borrados.personas_sin_rud} sin RUD y ${borrados.salidas} entregas borrados.`);
    } catch (err) {
      console.error(err);
      const motivo = err && err.code === "permission-denied"
        ? "Firestore negó el permiso: publica las reglas nuevas (firestore.rules) y confirma que tu usuario tenga rol admin."
        : (err && (err.code || err.message)) || "error desconocido";
      mostrarToast(`El reinicio se interrumpió en: ${etapa}. Motivo: ${motivo}. Es seguro repetirlo.`, true);
    } finally {
      btn.disabled = false;
    }
  });
}
