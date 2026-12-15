// Registro de auditoría: quién hizo qué y cuándo. Las eliminaciones guardan una copia
// del documento borrado para poder restaurarlo desde el panel de Auditoría.
import {
  db, auth, collection, addDoc, serverTimestamp, getDocs, query, orderBy, limit,
  doc, setDoc, Timestamp
} from "./firebase.js";
import { escapeHtml, formatearFecha } from "./utils.js";

export function snapshotDe(obj) {
  const { id, ...resto } = obj || {};
  return JSON.stringify(resto);
}

export async function registrarAuditoria(accion, detalle, extra = {}) {
  try {
    await addDoc(collection(db, "auditoria"), {
      accion,
      detalle: String(detalle || "").slice(0, 900),
      usuario: auth.currentUser?.email || "",
      fecha: serverTimestamp(),
      ...extra,
    });
  } catch (err) {
    // La auditoría nunca debe impedir la operación principal.
    console.warn("No se pudo registrar la auditoría:", err);
  }
}

function reconstruirTimestamps(valor) {
  if (Array.isArray(valor)) return valor.map(reconstruirTimestamps);
  if (valor && typeof valor === "object") {
    if (typeof valor.seconds === "number" && typeof valor.nanoseconds === "number" && Object.keys(valor).length === 2) {
      return new Timestamp(valor.seconds, valor.nanoseconds);
    }
    return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, reconstruirTimestamps(v)]));
  }
  return valor;
}

export function initAuditoria({ mostrarToast, esAdmin }) {
  const tbody = document.getElementById("tabla-auditoria");
  const btnRefrescar = document.getElementById("btn-refrescar-auditoria");
  const filtroInput = document.getElementById("buscar-auditoria");
  let filas = [];

  function pintar() {
    const filtro = filtroInput.value.trim().toLowerCase();
    const visibles = filas.filter((f) =>
      !filtro || [f.accion, f.detalle, f.usuario].some((v) => String(v || "").toLowerCase().includes(filtro)));
    if (visibles.length === 0) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="5">Sin registros.</td></tr>`;
      return;
    }
    tbody.innerHTML = visibles.map((f) => `
      <tr>
        <td>${formatearFecha(f.fecha)}</td>
        <td>${escapeHtml(f.usuario)}</td>
        <td>${escapeHtml(f.accion)}</td>
        <td>${escapeHtml(f.detalle)}</td>
        <td>${f.snapshot && f.coleccion && f.docId && esAdmin()
          ? `<button class="btn btn-ghost btn-small" data-restaurar="${f.id}">Restaurar</button>` : ""}</td>
      </tr>`).join("");
    tbody.querySelectorAll("[data-restaurar]").forEach((btn) => {
      btn.addEventListener("click", () => restaurar(filas.find((x) => x.id === btn.dataset.restaurar)));
    });
  }

  async function cargar() {
    if (!esAdmin()) return;
    tbody.innerHTML = `<tr class="empty-row"><td colspan="5">Cargando…</td></tr>`;
    try {
      const snap = await getDocs(query(collection(db, "auditoria"), orderBy("fecha", "desc"), limit(300)));
      filas = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      pintar();
    } catch (err) {
      console.error(err);
      tbody.innerHTML = `<tr class="empty-row"><td colspan="5">No se pudo cargar la auditoría.</td></tr>`;
    }
  }

  async function restaurar(entrada) {
    if (!entrada) return;
    if (!confirm(`¿Restaurar el registro eliminado?\n\n${entrada.detalle}\n\nSe vuelve a crear con los mismos datos y el mismo identificador.`)) return;
    try {
      const datos = reconstruirTimestamps(JSON.parse(entrada.snapshot));
      await setDoc(doc(db, entrada.coleccion, entrada.docId), datos);
      await registrarAuditoria("Restauró", `Restauró en ${entrada.coleccion}: ${entrada.detalle}`);
      mostrarToast("Registro restaurado.");
      cargar();
    } catch (err) {
      console.error(err);
      mostrarToast("No se pudo restaurar el registro.", true);
    }
  }

  btnRefrescar.addEventListener("click", cargar);
  filtroInput.addEventListener("input", pintar);
  document.querySelector('[data-panel="panel-auditoria"]').addEventListener("click", cargar);
}
