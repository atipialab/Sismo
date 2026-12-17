import {
  auth, db, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  collection, doc, addDoc, updateDoc, deleteDoc, getDoc, getDocs, setDoc,
  onSnapshot, runTransaction, serverTimestamp, query, orderBy, writeBatch, increment, Timestamp
} from "./firebase.js";
import {
  formatearFecha, fechaMov, escapeHtml, etiquetaCategoria, etiquetaTipoMov, normalizarTexto,
  buscarColumna, esAfirmativo, numeroRud, cedulaNormalizada, num, debounce, fechaDesdeInput
} from "./utils.js";
import { registrarAuditoria, snapshotDe, initAuditoria } from "./auditoria.js";
import { initUsuarios } from "./usuarios.js";
import { generarComprobante } from "./comprobante.js";
import { abrirEscaner } from "./escaner.js";
import { initInformes } from "./informes.js";
import { initReiniciar } from "./reiniciar.js";
import { initImportadorConsolidado } from "./importar-consolidado.js";

// ---------- Estado local (se llena con los listeners en tiempo real) ----------
let damnificados = [];
let inventario = [];
let movimientos = [];
let familiares = [];
let resumen = null;
let personasSinRud = [];
let damnificadoEnEdicion = null; // referencia al damnificado que está abierto en el modal, para refrescar su núcleo familiar en vivo

// ============================================================
// AUTENTICACIÓN
// ============================================================
const loginScreen = document.getElementById("login-screen");
const appShell = document.getElementById("app-shell");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.hidden = true;
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;
  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    loginError.textContent = "No se pudo ingresar. Revisa el correo y la contraseña.";
    loginError.hidden = false;
  }
});

document.getElementById("logout-btn").addEventListener("click", () => signOut(auth).then(() => location.reload()));
document.getElementById("sin-rol-salir").addEventListener("click", () => signOut(auth).then(() => location.reload()));

onAuthStateChanged(auth, async (user) => {
  if (user) {
    loginScreen.hidden = true;
    document.getElementById("session-email").textContent = user.email;
    const tieneRol = await cargarRol(user);
    if (!tieneRol) {
      appShell.hidden = true;
      document.getElementById("sin-rol-email").textContent = user.email;
      document.getElementById("sin-rol-uid").textContent = user.uid;
      document.getElementById("sin-rol-screen").hidden = false;
      return;
    }
    document.getElementById("sin-rol-screen").hidden = true;
    appShell.hidden = false;
    iniciarListeners();
  } else {
    loginScreen.hidden = false;
    appShell.hidden = true;
    document.getElementById("sin-rol-screen").hidden = true;
    rolActual = null;
  }
});

// ============================================================
// ROLES Y PERMISOS
// ============================================================
let rolActual = "consulta"; // valor por defecto más restrictivo, hasta confirmar el real

// Devuelve false si el usuario no tiene un rol válido (en ese caso las reglas de Firestore
// le niegan todo, y la app muestra una pantalla explicándolo en vez de fallar en silencio).
async function cargarRol(user) {
  try {
    const snap = await getDoc(doc(db, "usuarios", user.uid));
    const rol = snap.exists() ? snap.data().rol : null;
    if (!["admin", "inventario", "consulta"].includes(rol)) { rolActual = null; return false; }
    rolActual = rol;
  } catch (err) {
    console.error(err);
    rolActual = null;
    return false;
  }
  document.getElementById("session-rol").textContent =
    { admin: "Administrador", inventario: "Inventario", consulta: "Solo consulta" }[rolActual] || rolActual;
  aplicarPermisos();
  return true;
}

function aplicarPermisos() {
  const puedeEditarDamnificados = rolActual === "admin";
  const puedeInventario = rolActual === "admin" || rolActual === "inventario";

  document.getElementById("btn-importar-excel").hidden = !puedeEditarDamnificados;
  document.getElementById("btn-registrar-damnificado").hidden = !puedeEditarDamnificados;
  document.getElementById("btn-importar-familiares").hidden = !puedeEditarDamnificados;
  document.getElementById("btn-importar-resumen").hidden = !puedeEditarDamnificados;
  document.getElementById("btn-importar-entregas").hidden = !puedeEditarDamnificados;
  document.getElementById("btn-borrar-entregas").hidden = !puedeEditarDamnificados;
  document.getElementById("btn-registrar-sin-rud").hidden = !puedeEditarDamnificados;
  document.getElementById("btn-agregar-item").hidden = !puedeInventario;
  document.getElementById("btn-importar-inventario").hidden = !puedeInventario;
  document.getElementById("btn-recalcular-stock").hidden = !(rolActual === "admin");
  document.querySelectorAll("[data-solo-admin]").forEach((el) => { el.hidden = rolActual !== "admin"; });
  document.getElementById("btn-registrar-entrada").hidden = !puedeInventario;
  document.getElementById("btn-registrar-salida").hidden = !puedeInventario;

  renderDamnificados();
  renderInventario();
}

// ============================================================
// NAVEGACIÓN ENTRE PANELES
// ============================================================
document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".nav-item").forEach((b) => b.classList.remove("is-active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("is-active"));
    btn.classList.add("is-active");
    document.getElementById(btn.dataset.panel).classList.add("is-active");
    document.querySelector(".sidebar").classList.remove("is-open");
    if (btn.dataset.panel === "panel-duplicados") renderDuplicados();
  });
});

document.getElementById("menu-toggle").addEventListener("click", () => {
  document.querySelector(".sidebar").classList.toggle("is-open");
});

// ============================================================
// MODALES (abrir / cerrar)
// ============================================================
document.querySelectorAll("[data-open-modal]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const modal = document.getElementById(btn.dataset.openModal);
    modal.hidden = false;
    if (modal.id === "modal-entrada") pobladorSelectItem("entrada");
    if (modal.id === "modal-salida") {
      pobladorSelectItem("salida");
      lineasEntregaActuales = [];
      renderLineasEntrega();
    }
  });
});
document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const overlay = btn.closest(".modal-overlay");
    overlay.hidden = true;
    if (overlay.id === "modal-damnificado") damnificadoEnEdicion = null;
  });
});
document.querySelectorAll(".modal-overlay").forEach((overlay) => {
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) {
      overlay.hidden = true;
      if (overlay.id === "modal-damnificado") damnificadoEnEdicion = null;
    }
  });
});

function cerrarModal(id) {
  document.getElementById(id).hidden = true;
  if (id === "modal-damnificado") damnificadoEnEdicion = null;
}

function mostrarToast(mensaje, esError = false) {
  const toast = document.getElementById("toast");
  toast.textContent = mensaje;
  toast.classList.toggle("is-error", esError);
  toast.hidden = false;
  setTimeout(() => { toast.hidden = true; }, 3200);
}

// ============================================================
// LISTENERS EN TIEMPO REAL
// ============================================================
let listenersIniciados = false;
function iniciarListeners() {
  if (listenersIniciados) return;
  listenersIniciados = true;

  onSnapshot(query(collection(db, "damnificados"), orderBy("nombre")), (snap) => {
    damnificados = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderDamnificados();
    renderDuplicadosSiActivo();
    renderReporteSiHayBusqueda();
    renderDashboard();
  });

  onSnapshot(collection(db, "inventario"), (snap) => {
    inventario = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderInventario();
    renderDashboard();
  });

  onSnapshot(query(collection(db, "movimientos"), orderBy("fecha", "desc")), (snap) => {
    movimientos = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    reconstruirConteos();
    renderMovimientos();
    renderDamnificados();
    renderReporteSiHayBusqueda();
    renderDashboard();
    renderSinRud();
  });

  onSnapshot(collection(db, "familiares"), (snap) => {
    familiares = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderNucleoPanel();
    if (damnificadoEnEdicion) {
      const actualizado = damnificados.find((x) => x.id === damnificadoEnEdicion.id) || damnificadoEnEdicion;
      renderNucleoFamiliarEnModal(actualizado);
    }
    renderDashboard();
  });

  onSnapshot(doc(db, "resumen", "general"), (snap) => {
    resumen = snap.exists() ? snap.data() : null;
    renderDashboard();
  });

  onSnapshot(collection(db, "personas_sin_rud"), (snap) => {
    personasSinRud = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderSinRud();
    renderReporteSiHayBusqueda();
  });
}

// ============================================================
// DAMNIFICADOS
// ============================================================
const formDamnificado = document.getElementById("form-damnificado");
formDamnificado.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errorEl = formDamnificado.querySelector(".form-error");
  errorEl.hidden = true;
  const datos = {
    nombre: document.getElementById("damnificado-nombre").value.trim(),
    cedula: document.getElementById("damnificado-cedula").value.trim(),
    rud: document.getElementById("damnificado-rud").value.trim(),
    telefono: document.getElementById("damnificado-telefono").value.trim(),
    vereda: document.getElementById("damnificado-vereda").value.trim(),
    direccion: document.getElementById("damnificado-direccion").value.trim(),
    categoriaRufe: document.getElementById("damnificado-rufe").value.trim(),
    formatoIngenieros: document.getElementById("damnificado-ingenieros").value.trim(),
    tipoBien: document.getElementById("damnificado-tipobien").value.trim(),
    tenenciaVivienda: document.getElementById("damnificado-tenencia").value,
    estadoVivienda: document.getElementById("damnificado-estado").value,
    habitantes: Number(document.getElementById("damnificado-habitantes").value) || 0,
    adultos: Number(document.getElementById("damnificado-adultos").value) || 0,
    menores: Number(document.getElementById("damnificado-menores").value) || 0,
    edad: document.getElementById("damnificado-edad").value.trim(),
    enfermedadesBase: document.getElementById("damnificado-enfermedades").value.trim(),
    afectacionServicios: document.getElementById("damnificado-servicios").value.trim(),
    viviendaAveriadaTecho: document.getElementById("damnificado-vivienda-techo").checked,
    viviendaAveriadaPared: document.getElementById("damnificado-vivienda-pared").checked,
    viviendaAveriadaPisos: document.getElementById("damnificado-vivienda-pisos").checked,
    viviendaAveriadaOtro: document.getElementById("damnificado-vivienda-otro").value.trim(),
    viviendaAfectadaEstructural: document.getElementById("damnificado-vivienda-estructural").checked,
    viviendaColapsada: document.getElementById("damnificado-vivienda-colapsada").checked,
    formatoDesalojoFirmado: document.getElementById("damnificado-desalojo-firmado").checked,
    desalojados: document.getElementById("damnificado-desalojados").checked,
    edificacionAveriada: document.getElementById("damnificado-edif-averiada").checked,
    edificacionAfectadaEstructural: document.getElementById("damnificado-edif-estructural").checked,
    edificacionColapsada: document.getElementById("damnificado-edif-colapsada").checked,
    infraestructuraVialAfectada: document.getElementById("damnificado-via-afectada").checked,
    personas: Number(document.getElementById("damnificado-habitantes").value) || 1,
  };
  const idEdicion = document.getElementById("damnificado-id").value;
  const duplicado = buscarDuplicadoDamnificado(datos, idEdicion);
  if (duplicado) {
    errorEl.textContent = duplicado;
    errorEl.hidden = false;
    return;
  }
  try {
    const id = idEdicion;
    if (id) {
      const original = damnificados.find((x) => x.id === id) || {};
      const cambios = Object.keys(datos)
        .filter((k) => JSON.stringify(original[k] ?? "") !== JSON.stringify(datos[k] ?? ""))
        .map((k) => `${k}: ${JSON.stringify(original[k] ?? "")} → ${JSON.stringify(datos[k])}`);
      await updateDoc(doc(db, "damnificados", id), datos);
      if (cambios.length) registrarAuditoria("Editó damnificado", `${datos.nombre} (CC ${datos.cedula}) — ${cambios.join("; ")}`);
      mostrarToast("Damnificado actualizado.");
    } else {
      await addDoc(collection(db, "damnificados"), {
        ...datos,
        fechaRegistro: serverTimestamp(),
        registradoPor: auth.currentUser.email,
      });
      registrarAuditoria("Registró damnificado", `${datos.nombre} (CC ${datos.cedula}, RUD ${datos.rud})`);
      mostrarToast("Damnificado registrado.");
    }
    formDamnificado.reset();
    document.getElementById("damnificado-id").value = "";
    cerrarModal("modal-damnificado");
  } catch (err) {
    errorEl.textContent = "No se pudo guardar. Intenta de nuevo.";
    errorEl.hidden = false;
  }
});

// Conteos de entregas por persona y categoría, calculados una sola vez por cambio en movimientos
// (antes se recorría todo el historial por cada fila de cada tabla).
let conteosEntregas = new Map();
function reconstruirConteos() {
  conteosEntregas = new Map();
  movimientos.forEach((m) => {
    if (m.tipo !== "salida") return;
    const dueno = m.damnificadoId || m.personaSinRudId;
    if (!dueno) return;
    const k = `${dueno}|${m.categoria}`;
    conteosEntregas.set(k, (conteosEntregas.get(k) || 0) + 1);
  });
}
function contarEntregas(damnificadoId, categoria) {
  return conteosEntregas.get(`${damnificadoId}|${categoria}`) || 0;
}

// ---------- Paginación de tablas largas ----------
const TAM_PAGINA = 50;
const paginasActuales = {};
function paginar(clave, lista, contenedorId, rerender) {
  const total = lista.length;
  const totalPaginas = Math.max(1, Math.ceil(total / TAM_PAGINA));
  const p = Math.min(Math.max(1, paginasActuales[clave] || 1), totalPaginas);
  paginasActuales[clave] = p;
  const cont = document.getElementById(contenedorId);
  if (cont) {
    cont.innerHTML = total <= TAM_PAGINA ? "" : `
      <button type="button" class="btn btn-ghost btn-small" data-pg="-1" ${p === 1 ? "disabled" : ""}>‹ Anterior</button>
      <span>Página ${p} de ${totalPaginas} · ${total} registros</span>
      <button type="button" class="btn btn-ghost btn-small" data-pg="1" ${p === totalPaginas ? "disabled" : ""}>Siguiente ›</button>`;
    cont.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      paginasActuales[clave] = p + Number(b.dataset.pg);
      rerender();
    }));
  }
  return lista.slice((p - 1) * TAM_PAGINA, p * TAM_PAGINA);
}

// Devuelve un texto de error si la cédula o el RUD ya los tiene otro damnificado.
// Al editar, solo se valida el dato que realmente cambió (no se bloquea por duplicados antiguos).
function buscarDuplicadoDamnificado(datos, idActual) {
  const original = idActual ? damnificados.find((x) => x.id === idActual) : null;
  const ced = cedulaNormalizada(datos.cedula);
  const rud = numeroRud(datos.rud);
  const cedCambio = !original || cedulaNormalizada(original.cedula) !== ced;
  const rudCambio = !original || numeroRud(original.rud) !== rud;
  for (const d of damnificados) {
    if (d.id === idActual) continue;
    if (cedCambio && ced && cedulaNormalizada(d.cedula) === ced) {
      return `Ya existe un damnificado con la cédula ${datos.cedula}: ${d.nombre} (RUD ${d.rud}).`;
    }
    if (rudCambio && rud !== null && numeroRud(d.rud) === rud) {
      return `Ya existe un damnificado con el RUD ${datos.rud}: ${d.nombre} (CC ${d.cedula}).`;
    }
  }
  return "";
}

const ETIQUETAS_AYUDAS = {
  mercados: "Mercados", mercadosPorFamilia: "Mercados por familia", kitCruzRoja: "Kit Cruz Roja", materiales: "Materiales",
  visitasFase1: "Visitas fase 1", casasGobernacion: "Casas Gobernación", techosGobernacion: "Techos Gobernación",
  kitOIM: "Kit OIM", casasDelAlma: "Casas del alma", apoyoNacion: "Apoyo Nación",
  arriendoMunicipio: "Arriendo Municipio", arriendoGobernacion: "Arriendo Gobernación",
};
function renderAyudasEnModal(d) {
  const cont = document.getElementById("damnificado-ayudas");
  const h = d.ayudasHogar || {};
  const filas = Object.entries(ETIQUETAS_AYUDAS).filter(([k]) => h[k]);
  cont.innerHTML = filas.length === 0
    ? `<p class="empty-state">Este hogar no tiene ayudas registradas desde el Excel.</p>`
    : `<p class="panel-hint">Total del hogar (suma de todos sus integrantes).</p><ul>${filas.map(([k, t]) => `<li>${t}: <strong>${num(h[k])}</strong></li>`).join("")}</ul>`;
}

function renderDamnificados() {
  const tbody = document.getElementById("tabla-damnificados");
  const filtro = document.getElementById("buscar-damnificado").value.trim().toLowerCase();
  const filtrados = damnificados.filter((d) => coincideBusqueda(d, filtro));
  const visibles = paginar("damnificados", filtrados, "pager-damnificados", renderDamnificados);

  if (filtrados.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="8">${
      filtro ? "Nadie coincide con esa búsqueda." : "Todavía no hay damnificados registrados."
    }</td></tr>`;
    return;
  }

  tbody.innerHTML = visibles.map((d) => `
    <tr>
      <td>${escapeHtml(d.nombre)}</td>
      <td>${escapeHtml(d.cedula)}</td>
      <td>${escapeHtml(d.rud)}</td>
      <td>${escapeHtml(d.telefono || "—")}</td>
      <td><span class="badge badge-count">${contarEntregas(d.id, "mercado")}</span></td>
      <td><span class="badge badge-count">${contarEntregas(d.id, "material")}</span></td>
      <td><span class="badge badge-count">${contarEntregas(d.id, "kit")}</span></td>
      <td>
        ${rolActual === "admin" ? `
          <button class="btn btn-ghost btn-small" data-editar-damnificado="${d.id}">Editar</button>
          <button class="btn btn-ghost btn-small" data-eliminar-damnificado="${d.id}">Eliminar</button>
        ` : ""}
      </td>
    </tr>
  `).join("");

  tbody.querySelectorAll("[data-editar-damnificado]").forEach((btn) => {
    btn.addEventListener("click", () => abrirEdicionDamnificado(btn.dataset.editarDamnificado));
  });

  tbody.querySelectorAll("[data-eliminar-damnificado]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const d = damnificados.find((x) => x.id === btn.dataset.eliminarDamnificado);
      if (!d) return;
      const nEntregas = movimientos.filter((m) => m.tipo === "salida" && m.damnificadoId === d.id).length;
      if (confirm(`¿Eliminar a ${d.nombre} (CC ${d.cedula}, RUD ${d.rud})?\n\n` +
        `${nEntregas ? `Tiene ${nEntregas} registro(s) de entrega: se conservan en el historial, pero quedarán sin damnificado asociado.` : "No tiene entregas registradas."}\n\n` +
        `Queda guardada una copia en Auditoría y podrás restaurarla desde allí.`)) {
        try {
          await deleteDoc(doc(db, "damnificados", d.id));
          await registrarAuditoria("Eliminó damnificado", `${d.nombre} (CC ${d.cedula}, RUD ${d.rud}) — ${nEntregas} entrega(s) asociadas`,
            { coleccion: "damnificados", docId: d.id, snapshot: snapshotDe(d) });
          mostrarToast("Damnificado eliminado (se puede restaurar desde Auditoría).");
        } catch (err) {
          mostrarToast("No se pudo eliminar. Intenta de nuevo.", true);
        }
      }
    });
  });
}

function abrirEdicionDamnificado(id) {
  const d = damnificados.find((x) => x.id === id);
  if (!d) return;
  document.getElementById("damnificado-id").value = d.id;
  document.getElementById("damnificado-nombre").value = d.nombre || "";
  document.getElementById("damnificado-cedula").value = d.cedula || "";
  document.getElementById("damnificado-rud").value = d.rud || "";
  document.getElementById("damnificado-telefono").value = d.telefono || "";
  document.getElementById("damnificado-vereda").value = d.vereda || "";
  document.getElementById("damnificado-direccion").value = d.direccion || "";
  document.getElementById("damnificado-rufe").value = d.categoriaRufe || "";
  document.getElementById("damnificado-ingenieros").value = d.formatoIngenieros || "";
  document.getElementById("damnificado-tipobien").value = d.tipoBien || "";
  document.getElementById("damnificado-tenencia").value = d.tenenciaVivienda || "";
  document.getElementById("damnificado-estado").value = d.estadoVivienda || "";
  renderAyudasEnModal(d);
  document.getElementById("damnificado-habitantes").value = d.habitantes || "";
  document.getElementById("damnificado-adultos").value = d.adultos || "";
  document.getElementById("damnificado-menores").value = d.menores || "";
  document.getElementById("damnificado-edad").value = d.edad || "";
  document.getElementById("damnificado-enfermedades").value = d.enfermedadesBase || "";
  document.getElementById("damnificado-servicios").value = d.afectacionServicios || "";
  document.getElementById("damnificado-vivienda-techo").checked = !!d.viviendaAveriadaTecho;
  document.getElementById("damnificado-vivienda-pared").checked = !!d.viviendaAveriadaPared;
  document.getElementById("damnificado-vivienda-pisos").checked = !!d.viviendaAveriadaPisos;
  document.getElementById("damnificado-vivienda-otro").value = d.viviendaAveriadaOtro || "";
  document.getElementById("damnificado-vivienda-estructural").checked = !!d.viviendaAfectadaEstructural;
  document.getElementById("damnificado-vivienda-colapsada").checked = !!d.viviendaColapsada;
  document.getElementById("damnificado-desalojo-firmado").checked = !!d.formatoDesalojoFirmado;
  document.getElementById("damnificado-desalojados").checked = !!d.desalojados;
  document.getElementById("damnificado-edif-averiada").checked = !!d.edificacionAveriada;
  document.getElementById("damnificado-edif-estructural").checked = !!d.edificacionAfectadaEstructural;
  document.getElementById("damnificado-edif-colapsada").checked = !!d.edificacionColapsada;
  document.getElementById("damnificado-via-afectada").checked = !!d.infraestructuraVialAfectada;
  damnificadoEnEdicion = d;
  renderNucleoFamiliarEnModal(d);
  document.getElementById("modal-damnificado").hidden = false;
}

document.getElementById("btn-registrar-damnificado").addEventListener("click", () => {
  formDamnificado.reset();
  document.getElementById("damnificado-id").value = "";
  damnificadoEnEdicion = null;
  document.getElementById("damnificado-nucleo-familiar").innerHTML =
    `<p class="empty-state">Guarda primero el damnificado; una vez guardado, edítalo de nuevo para agregarle integrantes del núcleo familiar.</p>`;
});

function renderNucleoFamiliarEnModal(d) {
  const cont = document.getElementById("damnificado-nucleo-familiar");
  const num = numeroRud(d.rud);
  const miembros = num === null ? [] : familiares.filter((f) => f.formularioNum === num);

  const tablaHtml = miembros.length === 0
    ? `<p class="empty-state">No hay integrantes registrados para este RUD todavía.</p>`
    : `
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Parentesco</th><th>Nombre completo</th><th>Documento</th><th></th></tr></thead>
          <tbody>
            ${miembros.map((f) => `
              <tr>
                <td>${escapeHtml(f.parentesco || "—")}</td>
                <td>${escapeHtml(f.nombreCompleto)}</td>
                <td>${escapeHtml(f.tipoDocumento || "")} ${escapeHtml(f.numeroDocumento || "")}</td>
                <td>${rolActual === "admin" ? `<button type="button" class="btn btn-ghost btn-small" data-eliminar-familiar="${f.id}">Eliminar</button>` : ""}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;

  const formHtml = rolActual === "admin" ? `
    <div class="agregar-familiar">
      <label>Nombre completo <input type="text" id="familiar-nombre" /></label>
      <label>Parentesco <input type="text" id="familiar-parentesco" placeholder="Hijo(a), cónyuge…" /></label>
      <label>Tipo de documento
        <select id="familiar-tipo-doc">
          <option value="CC">CC</option>
          <option value="TI">TI</option>
          <option value="RC">RC</option>
          <option value="CE">CE</option>
          <option value="Otro">Otro</option>
        </select>
      </label>
      <label>Número de documento <input type="text" id="familiar-num-doc" /></label>
      <button type="button" class="btn btn-secondary btn-small" id="btn-agregar-familiar">Agregar integrante</button>
      <p class="form-error" id="familiar-error" hidden></p>
    </div>
  ` : "";

  cont.innerHTML = tablaHtml + formHtml;

  cont.querySelectorAll("[data-eliminar-familiar]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (confirm("¿Eliminar este integrante del núcleo familiar?")) {
        try {
          const fam = familiares.find((x) => x.id === btn.dataset.eliminarFamiliar);
          await deleteDoc(doc(db, "familiares", btn.dataset.eliminarFamiliar));
          if (fam) registrarAuditoria("Eliminó integrante", `${fam.nombreCompleto} (Doc. ${fam.numeroDocumento || "—"}) del formulario ${fam.formulario}`,
            { coleccion: "familiares", docId: fam.id, snapshot: snapshotDe(fam) });
        } catch (err) {
          mostrarToast("No se pudo eliminar el integrante.", true);
        }
      }
    });
  });

  const btnAgregarFamiliar = document.getElementById("btn-agregar-familiar");
  if (btnAgregarFamiliar) {
    btnAgregarFamiliar.addEventListener("click", async () => {
      const errorEl = document.getElementById("familiar-error");
      errorEl.hidden = true;
      const nombreCompleto = document.getElementById("familiar-nombre").value.trim();
      const parentesco = document.getElementById("familiar-parentesco").value.trim();
      const tipoDocumento = document.getElementById("familiar-tipo-doc").value;
      const numeroDocumento = document.getElementById("familiar-num-doc").value.trim();

      if (!nombreCompleto) {
        errorEl.textContent = "Escribe el nombre completo del integrante.";
        errorEl.hidden = false;
        return;
      }
      const numRud = numeroRud(d.rud);
      if (numRud === null) {
        errorEl.textContent = "Este damnificado no tiene un RUD válido; no se puede asociar el integrante.";
        errorEl.hidden = false;
        return;
      }
      const docNorm = cedulaNormalizada(numeroDocumento);
      if (docNorm) {
        const repetido = familiares.find((f) => cedulaNormalizada(f.numeroDocumento) === docNorm)
          || damnificados.find((x) => cedulaNormalizada(x.cedula) === docNorm);
        if (repetido && !confirm(`Ese documento ya aparece registrado (${repetido.nombreCompleto || repetido.nombre}). ¿Agregarlo de todos modos?`)) return;
      }
      try {
        await addDoc(collection(db, "familiares"), {
          formulario: String(numRud),
          formularioNum: numRud,
          nombreCompleto,
          parentesco,
          tipoDocumento,
          numeroDocumento,
          fechaImportacion: serverTimestamp(),
          registradoPor: auth.currentUser.email,
        });
        mostrarToast("Integrante agregado al núcleo familiar.");
      } catch (err) {
        errorEl.textContent = "No se pudo agregar. Intenta de nuevo.";
        errorEl.hidden = false;
      }
    });
  }
}

document.getElementById("buscar-damnificado").addEventListener("input", () => { paginasActuales.damnificados = 1; renderDamnificados(); });

function coincideBusqueda(d, filtro) {
  if (!filtro) return true;
  return [d.nombre, d.cedula, d.rud].some((v) => (v || "").toLowerCase().includes(filtro));
}

// ============================================================
// INVENTARIO
// ============================================================
const formItem = document.getElementById("form-item");
formItem.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errorEl = formItem.querySelector(".form-error");
  errorEl.hidden = true;
  const datos = {
    categoria: document.getElementById("item-categoria").value,
    nombre: document.getElementById("item-nombre").value.trim(),
    unidad: document.getElementById("item-unidad").value.trim(),
    minimo: Number(document.getElementById("item-minimo").value) || 0,
  };
  try {
    const id = document.getElementById("item-id").value;
    if (id) {
      await updateDoc(doc(db, "inventario", id), datos);
      mostrarToast("Artículo actualizado.");
    } else {
      const repetido = inventario.find((i) => i.categoria === datos.categoria && normalizarTexto(i.nombre) === normalizarTexto(datos.nombre));
      if (repetido) {
        errorEl.textContent = `Ya existe "${repetido.nombre}" en esta categoría. Registra una entrada en vez de crear otro artículo.`;
        errorEl.hidden = false;
        return;
      }
      // El stock inicial se registra también como una ENTRADA, para que el historial siempre cuadre con el stock.
      const stockInicial = Number(document.getElementById("item-stock").value) || 0;
      const ref = doc(collection(db, "inventario"));
      const batch = writeBatch(db);
      batch.set(ref, { ...datos, stock: stockInicial });
      if (stockInicial > 0) {
        batch.set(doc(collection(db, "movimientos")), {
          tipo: "entrada", categoria: datos.categoria, itemId: ref.id, itemNombre: datos.nombre,
          cantidad: stockInicial, procedencia: "Stock inicial", fecha: serverTimestamp(),
          responsable: auth.currentUser.email,
        });
      }
      await batch.commit();
      mostrarToast("Artículo agregado al inventario.");
    }
    formItem.reset();
    document.getElementById("item-id").value = "";
    cerrarModal("modal-item");
  } catch (err) {
    errorEl.textContent = "No se pudo guardar el artículo.";
    errorEl.hidden = false;
  }
});

document.getElementById("btn-agregar-item").addEventListener("click", () => {
  formItem.reset();
  document.getElementById("item-id").value = "";
  document.getElementById("modal-item-titulo").textContent = "Agregar artículo al inventario";
  document.getElementById("item-stock-label").hidden = false;
});

function abrirEdicionItem(id) {
  const i = inventario.find((x) => x.id === id);
  if (!i) return;
  document.getElementById("item-id").value = i.id;
  document.getElementById("item-categoria").value = i.categoria || "mercado";
  document.getElementById("item-nombre").value = i.nombre || "";
  document.getElementById("item-unidad").value = i.unidad || "";
  document.getElementById("item-minimo").value = i.minimo || 0;
  document.getElementById("modal-item-titulo").textContent = "Editar artículo del inventario";
  // El stock no se edita aquí para no descuadrar el historial de entradas/salidas;
  // se ajusta registrando una entrada o salida.
  document.getElementById("item-stock-label").hidden = true;
  document.getElementById("modal-item").hidden = false;
}

function renderInventario() {
  renderTablaInventario("mercado", "tabla-inventario-mercado");
  renderTablaInventario("material", "tabla-inventario-material");
  renderTablaInventario("kit", "tabla-inventario-kit");
}

document.getElementById("buscar-inventario").addEventListener("input", renderInventario);

function renderTablaInventario(categoria, tbodyId) {
  const tbody = document.getElementById(tbodyId);
  const filtro = document.getElementById("buscar-inventario").value.trim().toLowerCase();
  const items = inventario.filter((i) => i.categoria === categoria && (!filtro || i.nombre.toLowerCase().includes(filtro)));
  if (items.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="4">${filtro ? "Ningún artículo coincide con esa búsqueda." : "Sin artículos todavía."}</td></tr>`;
    return;
  }
  tbody.innerHTML = items.map((i) => `
    <tr>
      <td>${escapeHtml(i.nombre)}</td>
      <td>${escapeHtml(i.unidad)}</td>
      <td>${i.stock <= 0 ? `<span class="badge badge-low">0 — agotado</span>`
        : (i.minimo > 0 && i.stock <= i.minimo ? `${i.stock} <span class="badge badge-low">bajo (mín. ${i.minimo})</span>` : i.stock)}</td>
      <td>
        ${(rolActual === "admin" || rolActual === "inventario") ? `<button class="btn btn-ghost btn-small" data-editar-item="${i.id}">Editar</button>` : ""}
        ${rolActual === "admin" ? `<button class="btn btn-ghost btn-small" data-eliminar-item="${i.id}">Eliminar</button>` : ""}
      </td>
    </tr>
  `).join("");

  tbody.querySelectorAll("[data-editar-item]").forEach((btn) => {
    btn.addEventListener("click", () => abrirEdicionItem(btn.dataset.editarItem));
  });

  tbody.querySelectorAll("[data-eliminar-item]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const item = inventario.find((x) => x.id === btn.dataset.eliminarItem);
      if (item && confirm(`¿Eliminar "${item.nombre}" del inventario? Su historial de movimientos se conserva. Queda una copia en Auditoría.`)) {
        await deleteDoc(doc(db, "inventario", item.id));
        registrarAuditoria("Eliminó artículo", `${etiquetaCategoria(item.categoria)} — ${item.nombre} (stock ${item.stock})`,
          { coleccion: "inventario", docId: item.id, snapshot: snapshotDe(item) });
      }
    });
  });
}

function pobladorSelectItem(prefijo) {
  const categoriaSel = document.getElementById(`${prefijo}-categoria`);
  const itemSel = document.getElementById(`${prefijo}-item`);
  function poblar() {
    const cat = categoriaSel.value;
    const items = inventario.filter((i) => i.categoria === cat);
    itemSel.innerHTML = items.map((i) => `<option value="${i.id}">${escapeHtml(i.nombre)} (stock: ${i.stock} ${escapeHtml(i.unidad)})</option>`).join("")
      || `<option value="">No hay artículos en esta categoría</option>`;
    if (prefijo === "salida") actualizarInfoStockSalida();
  }
  categoriaSel.onchange = poblar;
  itemSel.onchange = prefijo === "salida" ? actualizarInfoStockSalida : null;
  poblar();
}

function actualizarInfoStockSalida() {
  const itemId = document.getElementById("salida-item").value;
  const item = inventario.find((i) => i.id === itemId);
  const info = document.getElementById("salida-stock-info");
  info.textContent = item ? `Stock disponible: ${item.stock} ${item.unidad}` : "";
}

// ============================================================
// CONCILIAR STOCK
// Regla: stock = entradas − salidas + ajustes (según el historial de movimientos).
// Es seguro ejecutarlo varias veces: si todo cuadra, no cambia nada.
// ============================================================
function totalesPorItem() {
  const t = new Map();
  movimientos.forEach((m) => {
    if (!m.itemId) return;
    const x = t.get(m.itemId) || { entradas: 0, salidas: 0, ajustes: 0 };
    if (m.tipo === "entrada") x.entradas += num(m.cantidad);
    else if (m.tipo === "salida") x.salidas += num(m.cantidad);
    else if (m.tipo === "ajuste") x.ajustes += num(m.cantidad);
    t.set(m.itemId, x);
  });
  return t;
}

document.getElementById("btn-recalcular-stock").addEventListener("click", async () => {
  const totales = totalesPorItem();
  const sinHistorial = []; // tienen stock pero ninguna entrada ni ajuste registrados
  const descuadrados = []; // tienen historial de entradas pero el stock no coincide

  inventario.forEach((i) => {
    const t = totales.get(i.id) || { entradas: 0, salidas: 0, ajustes: 0 };
    if (t.entradas === 0 && t.ajustes === 0) {
      if ((i.stock || 0) !== 0 || t.salidas > 0) sinHistorial.push({ i, t });
      return;
    }
    const esperado = t.entradas - t.salidas + t.ajustes;
    if (Math.abs((i.stock || 0) - esperado) > 1e-9) descuadrados.push({ i, t, esperado });
  });

  if (sinHistorial.length === 0 && descuadrados.length === 0) {
    mostrarToast("El stock de todos los artículos cuadra con el historial de movimientos.");
    return;
  }

  let yaDescontadas = false;
  if (sinHistorial.length > 0) {
    yaDescontadas = confirm(
      `${sinHistorial.length} artículo(s) tienen stock pero NO tienen ninguna entrada registrada en el historial ` +
      `(por ejemplo, vinieron de un Excel de inventario).\n\n` +
      `Para ordenarlos se les crea un "saldo inicial". Pregunta clave:\n` +
      `¿El stock que ves HOY ya tiene descontadas las entregas registradas?\n\n` +
      `Aceptar = SÍ ya están descontadas (saldo inicial = stock actual + salidas)\n` +
      `Cancelar = NO, el stock es lo recibido en total (saldo inicial = stock actual, y se le restan las salidas)`
    );
  }

  const plan = [];
  sinHistorial.forEach(({ i, t }) => {
    const saldoInicial = yaDescontadas ? (i.stock || 0) + t.salidas : (i.stock || 0);
    plan.push({ i, saldoInicial, nuevoStock: saldoInicial - t.salidas, texto: `${i.nombre}: saldo inicial ${saldoInicial}, salidas ${t.salidas} → stock ${saldoInicial - t.salidas}` });
  });
  descuadrados.forEach(({ i, esperado }) => {
    plan.push({ i, saldoInicial: null, nuevoStock: esperado, texto: `${i.nombre}: stock ${i.stock || 0} → ${esperado} (según entradas − salidas ± ajustes)` });
  });

  const vista = plan.slice(0, 12).map((x) => x.texto).join("\n") + (plan.length > 12 ? `\n… y ${plan.length - 12} más.` : "");
  if (!confirm(`Se van a corregir ${plan.length} artículo(s):\n\n${vista}\n\n¿Aplicar?`)) return;

  try {
    const LOTE = 150;
    for (let k = 0; k < plan.length; k += LOTE) {
      const batch = writeBatch(db);
      plan.slice(k, k + LOTE).forEach(({ i, saldoInicial, nuevoStock }) => {
        batch.update(doc(db, "inventario", i.id), { stock: nuevoStock });
        if (saldoInicial !== null && saldoInicial !== 0) {
          batch.set(doc(collection(db, "movimientos")), {
            tipo: saldoInicial > 0 ? "entrada" : "ajuste", categoria: i.categoria, itemId: i.id, itemNombre: i.nombre,
            cantidad: saldoInicial, procedencia: "Saldo inicial (conciliación)", fecha: serverTimestamp(),
            responsable: auth.currentUser.email,
          });
        }
      });
      await batch.commit();
    }
    registrarAuditoria("Concilió stock", `${plan.length} artículo(s): ${plan.slice(0, 8).map((x) => x.texto).join("; ")}`);
    mostrarToast(`Stock conciliado en ${plan.length} artículo(s).`);
  } catch (err) {
    console.error(err);
    mostrarToast("No se pudo conciliar el stock.", true);
  }
});

// Cambia el stock de un artículo y deja el movimiento correspondiente, en una sola transacción.
async function moverStock(itemId, { delta, reemplazarPor, tipo, procedencia }) {
  await runTransaction(db, async (tx) => {
    const ref = doc(db, "inventario", itemId);
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("ITEM_NO_EXISTE");
    const it = snap.data();
    const stockActual = it.stock || 0;
    const d = reemplazarPor !== undefined ? reemplazarPor - stockActual : delta;
    if (!d) return;
    tx.update(ref, { stock: stockActual + d });
    tx.set(doc(collection(db, "movimientos")), {
      tipo: tipo || (d > 0 ? "entrada" : "ajuste"), categoria: it.categoria, itemId, itemNombre: it.nombre,
      cantidad: d, procedencia: procedencia || null, fecha: serverTimestamp(),
      responsable: auth.currentUser.email,
    });
  });
}

// ============================================================
// MOVIMIENTOS: ENTRADA
// ============================================================
// Si el usuario indicó la fecha real del movimiento, se guarda aparte de la fecha de registro.
function fechaEntregaCampos(valorInput) {
  const f = fechaDesdeInput(valorInput);
  return f ? { fechaEntrega: Timestamp.fromDate(f) } : {};
}

const formEntrada = document.getElementById("form-entrada");
formEntrada.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errorEl = formEntrada.querySelector(".form-error");
  errorEl.hidden = true;
  const itemId = document.getElementById("entrada-item").value;
  const cantidad = Number(document.getElementById("entrada-cantidad").value);
  const item = inventario.find((i) => i.id === itemId);
  if (!item || !cantidad || cantidad <= 0) {
    errorEl.textContent = "Selecciona un artículo y una cantidad válida.";
    errorEl.hidden = false;
    return;
  }
  try {
    await runTransaction(db, async (tx) => {
      const itemRef = doc(db, "inventario", itemId);
      const itemSnap = await tx.get(itemRef);
      const stockActual = itemSnap.data().stock || 0;
      tx.update(itemRef, { stock: stockActual + cantidad });
      tx.set(doc(collection(db, "movimientos")), {
        tipo: "entrada",
        categoria: item.categoria,
        itemId,
        itemNombre: item.nombre,
        cantidad,
        procedencia: document.getElementById("entrada-procedencia").value.trim() || null,
        ...fechaEntregaCampos(document.getElementById("entrada-fecha").value),
        fecha: serverTimestamp(),
        responsable: auth.currentUser.email,
      });
    });
    mostrarToast("Entrada registrada y stock actualizado.");
    formEntrada.reset();
    cerrarModal("modal-entrada");
  } catch (err) {
    errorEl.textContent = "No se pudo registrar la entrada.";
    errorEl.hidden = false;
  }
});

// ============================================================
// MOVIMIENTOS: SALIDA (entrega a un damnificado o a un integrante de su núcleo familiar,
// con varios artículos de cualquier categoría en una sola entrega)
// ============================================================
const buscarSalidaInput = document.getElementById("salida-buscar-damnificado");
const resultadosSalida = document.getElementById("salida-damnificado-resultados");
let resultadosSalidaActuales = [];
let lineasEntregaActuales = [];

// Busca coincidencias tanto en la lista de damnificados (jefes de hogar) como en el
// núcleo familiar importado — pero un integrante del núcleo familiar solo puede recibir
// si su formulario coincide con el RUD de un damnificado ya registrado.
function buscarPersonasEntregables(filtro) {
  const resultados = [];

  damnificados.forEach((d) => {
    if (coincideBusqueda(d, filtro)) {
      resultados.push({
        tipoBeneficiario: "damnificado",
        damnificadoId: d.id,
        damnificadoNombre: d.nombre,
        damnificadoCedula: d.cedula,
        damnificadoRud: d.rud,
        entregadoNombre: d.nombre,
        entregadoDocumento: d.cedula,
        entregadoParentesco: "Jefe de hogar",
        etiqueta: `${d.nombre} — Jefe de hogar (CC ${d.cedula}, RUD ${d.rud})`,
      });
    }
  });

  familiares.forEach((f) => {
    if (f.formularioNum === null || f.formularioNum === undefined) return;
    const damnificado = damnificados.find((d) => numeroRud(d.rud) === f.formularioNum);
    if (!damnificado) return; // debe pertenecer al núcleo familiar de un RUD ya registrado
    const coincide = (f.nombreCompleto || "").toLowerCase().includes(filtro) ||
      (f.numeroDocumento || "").toLowerCase().includes(filtro);
    if (coincide) {
      resultados.push({
        tipoBeneficiario: "damnificado",
        damnificadoId: damnificado.id,
        damnificadoNombre: damnificado.nombre,
        damnificadoCedula: damnificado.cedula,
        damnificadoRud: damnificado.rud,
        entregadoNombre: f.nombreCompleto,
        entregadoDocumento: f.numeroDocumento,
        entregadoParentesco: f.parentesco || "Familiar",
        etiqueta: `${f.nombreCompleto} — ${f.parentesco || "Familiar"} (Doc. ${f.tipoDocumento || ""} ${f.numeroDocumento || "sin documento"}, RUD ${damnificado.rud}, hogar de ${damnificado.nombre})`,
      });
    }
  });

  personasSinRud.forEach((p) => {
    if (coincideBusquedaSinRud(p, filtro)) {
      resultados.push({
        tipoBeneficiario: "sin_rud",
        personaSinRudId: p.id,
        entregadoNombre: p.nombre,
        entregadoDocumento: p.cedula || "",
        entregadoParentesco: "Sin RUD ni núcleo asociado",
        etiqueta: `${p.nombre} — Sin RUD ni núcleo asociado ${p.cedula ? `(CC ${p.cedula})` : ""}`,
      });
    }
  });

  return resultados.slice(0, 8);
}

function limpiarSeleccionSalida() {
  document.getElementById("salida-damnificado-id").value = "";
  document.getElementById("salida-tipo-beneficiario").value = "";
  document.getElementById("salida-persona-sin-rud-id").value = "";
  document.getElementById("salida-entregado-nombre").value = "";
  document.getElementById("salida-entregado-documento").value = "";
  document.getElementById("salida-entregado-parentesco").value = "";
  document.getElementById("salida-damnificado-elegido").hidden = true;
}

buscarSalidaInput.addEventListener("input", () => {
  const filtro = buscarSalidaInput.value.trim().toLowerCase();
  limpiarSeleccionSalida();
  if (!filtro) { resultadosSalida.innerHTML = ""; resultadosSalidaActuales = []; return; }

  resultadosSalidaActuales = buscarPersonasEntregables(filtro);
  resultadosSalida.innerHTML = resultadosSalidaActuales.map((r, idx) =>
    `<div class="autocomplete-item" data-idx="${idx}">${escapeHtml(r.etiqueta)}</div>`
  ).join("");

  resultadosSalida.querySelectorAll(".autocomplete-item").forEach((el) => {
    el.addEventListener("click", () => {
      const r = resultadosSalidaActuales[Number(el.dataset.idx)];
      document.getElementById("salida-tipo-beneficiario").value = r.tipoBeneficiario;
      document.getElementById("salida-damnificado-id").value = r.damnificadoId || "";
      document.getElementById("salida-persona-sin-rud-id").value = r.personaSinRudId || "";
      document.getElementById("salida-entregado-nombre").value = r.entregadoNombre;
      document.getElementById("salida-entregado-documento").value = r.entregadoDocumento;
      document.getElementById("salida-entregado-parentesco").value = r.entregadoParentesco;
      buscarSalidaInput.value = r.entregadoNombre;
      resultadosSalida.innerHTML = "";
      const nota = document.getElementById("salida-damnificado-elegido");
      if (r.tipoBeneficiario === "sin_rud") {
        nota.textContent = `Se entregará a: ${r.entregadoNombre}${r.entregadoDocumento ? ` (CC ${r.entregadoDocumento})` : ""} — sin RUD ni núcleo familiar asociado`;
      } else if (r.entregadoParentesco === "Jefe de hogar") {
        nota.textContent = `Se entregará a: ${r.entregadoNombre} (CC ${r.entregadoDocumento}) — Jefe de hogar, RUD ${r.damnificadoRud}`;
      } else {
        nota.textContent = `Se entregará a: ${r.entregadoNombre} (Doc. ${r.entregadoDocumento || "sin documento"}, ${r.entregadoParentesco}) — núcleo familiar de ${r.damnificadoNombre}, RUD ${r.damnificadoRud}`;
      }
      nota.hidden = false;
    });
  });
});

function renderLineasEntrega() {
  const cont = document.getElementById("salida-lineas");
  if (!cont) return;
  if (lineasEntregaActuales.length === 0) {
    cont.innerHTML = `<p class="empty-state">Todavía no has agregado artículos a esta entrega.</p>`;
    return;
  }
  cont.innerHTML = `
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>Categoría</th><th>Artículo</th><th>Cantidad</th><th></th></tr></thead>
        <tbody>
          ${lineasEntregaActuales.map((l, idx) => `
            <tr>
              <td>${etiquetaCategoria(l.categoria)}</td>
              <td>${escapeHtml(l.itemNombre)}</td>
              <td>${l.cantidad} ${escapeHtml(l.itemUnidad || "")}</td>
              <td><button type="button" class="btn btn-ghost btn-small" data-quitar-linea="${idx}">Quitar</button></td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
  cont.querySelectorAll("[data-quitar-linea]").forEach((btn) => {
    btn.addEventListener("click", () => {
      lineasEntregaActuales.splice(Number(btn.dataset.quitarLinea), 1);
      renderLineasEntrega();
    });
  });
}

document.getElementById("btn-agregar-linea-entrega").addEventListener("click", () => {
  const errorEl = formSalida.querySelector(".form-error");
  errorEl.hidden = true;

  const categoria = document.getElementById("salida-categoria").value;
  const itemId = document.getElementById("salida-item").value;
  const cantidad = Number(document.getElementById("salida-cantidad").value);
  const item = inventario.find((i) => i.id === itemId);

  if (!item || !cantidad || cantidad <= 0) {
    errorEl.textContent = "Selecciona un artículo y una cantidad válida antes de agregarlo.";
    errorEl.hidden = false;
    return;
  }

  const lineaExistente = lineasEntregaActuales.find((l) => l.itemId === itemId);
  const cantidadYaAgregada = lineaExistente ? lineaExistente.cantidad : 0;
  if (cantidadYaAgregada + cantidad > (item.stock || 0)) {
    errorEl.textContent = `No hay suficiente stock de "${item.nombre}" (disponible: ${item.stock || 0}, ya agregado en esta entrega: ${cantidadYaAgregada}).`;
    errorEl.hidden = false;
    return;
  }

  if (lineaExistente) {
    lineaExistente.cantidad += cantidad;
  } else {
    lineasEntregaActuales.push({ categoria, itemId, itemNombre: item.nombre, itemUnidad: item.unidad, cantidad });
  }

  document.getElementById("salida-cantidad").value = "";
  renderLineasEntrega();
});

const formSalida = document.getElementById("form-salida");
formSalida.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errorEl = formSalida.querySelector(".form-error");
  errorEl.hidden = true;

  const tipoBeneficiario = document.getElementById("salida-tipo-beneficiario").value;
  const entregadoNombre = document.getElementById("salida-entregado-nombre").value;
  const entregadoDocumento = document.getElementById("salida-entregado-documento").value;
  const entregadoParentesco = document.getElementById("salida-entregado-parentesco").value;

  let datosBeneficiario = null;
  if (tipoBeneficiario === "damnificado") {
    const damnificadoId = document.getElementById("salida-damnificado-id").value;
    const damnificado = damnificados.find((d) => d.id === damnificadoId);
    if (!damnificado) {
      errorEl.textContent = "Selecciona una persona de la lista de resultados.";
      errorEl.hidden = false;
      return;
    }
    datosBeneficiario = {
      damnificadoId,
      damnificadoNombre: damnificado.nombre,
      damnificadoCedula: damnificado.cedula,
    };
  } else if (tipoBeneficiario === "sin_rud") {
    const personaSinRudId = document.getElementById("salida-persona-sin-rud-id").value;
    const persona = personasSinRud.find((p) => p.id === personaSinRudId);
    if (!persona) {
      errorEl.textContent = "Selecciona una persona de la lista de resultados.";
      errorEl.hidden = false;
      return;
    }
    datosBeneficiario = {
      personaSinRudId,
      personaSinRudNombre: persona.nombre,
      personaSinRudCedula: persona.cedula || "",
    };
  } else {
    errorEl.textContent = "Selecciona una persona de la lista de resultados.";
    errorEl.hidden = false;
    return;
  }

  if (lineasEntregaActuales.length === 0) {
    errorEl.textContent = "Agrega al menos un artículo a la entrega.";
    errorEl.hidden = false;
    return;
  }

  const entregaId = doc(collection(db, "movimientos")).id;
  const camposFecha = fechaEntregaCampos(document.getElementById("salida-fecha").value);
  const lineasCopia = lineasEntregaActuales.map((l) => ({ ...l }));
  try {
    await runTransaction(db, async (tx) => {
      // Firestore exige leer todo antes de escribir nada dentro de una misma transacción.
      const lecturas = [];
      for (const linea of lineasEntregaActuales) {
        const itemRef = doc(db, "inventario", linea.itemId);
        const snap = await tx.get(itemRef);
        const stockActual = snap.exists() ? (snap.data().stock || 0) : 0;
        if (linea.cantidad > stockActual) {
          throw new Error(`STOCK_INSUFICIENTE:${linea.itemNombre}`);
        }
        lecturas.push({ itemRef, stockActual, linea });
      }
      lecturas.forEach(({ itemRef, stockActual, linea }) => {
        tx.update(itemRef, { stock: stockActual - linea.cantidad });
        tx.set(doc(collection(db, "movimientos")), {
          tipo: "salida",
          categoria: linea.categoria,
          itemId: linea.itemId,
          itemNombre: linea.itemNombre,
          cantidad: linea.cantidad,
          ...datosBeneficiario,
          entregadoNombre,
          entregadoDocumento,
          entregadoParentesco,
          entregaId,
          ...camposFecha,
          fecha: serverTimestamp(),
          responsable: auth.currentUser.email,
        });
      });
    });
    mostrarToast(`Entrega registrada con ${lineasEntregaActuales.length} artículo(s).`);
    const movsComprobante = lineasCopia.map((l) => ({
      entregaId, categoria: l.categoria, itemNombre: l.itemNombre, cantidad: l.cantidad,
      ...datosBeneficiario, entregadoNombre, entregadoDocumento, entregadoParentesco,
      fecha: Timestamp.now(), ...camposFecha, responsable: auth.currentUser.email,
    }));
    const hogarComprobante = datosBeneficiario.damnificadoId ? damnificados.find((d) => d.id === datosBeneficiario.damnificadoId) : null;
    formSalida.reset();
    resultadosSalida.innerHTML = "";
    limpiarSeleccionSalida();
    lineasEntregaActuales = [];
    renderLineasEntrega();
    cerrarModal("modal-salida");
    if (confirm("Entrega registrada.\n\n¿Generar el comprobante en PDF para que firme quien recibe?")) {
      generarComprobante(movsComprobante, { hogar: hogarComprobante });
    }
  } catch (err) {
    if (typeof err.message === "string" && err.message.startsWith("STOCK_INSUFICIENTE:")) {
      errorEl.textContent = `No hay suficiente stock de "${err.message.split(":")[1]}" para completar esta entrega. No se guardó ningún artículo.`;
    } else {
      errorEl.textContent = navigator.onLine
        ? "No se pudo registrar la entrega."
        : "Sin conexión: las entregas necesitan internet para descontar el stock de forma segura. Intenta de nuevo cuando vuelva la señal.";
    }
    errorEl.hidden = false;
  }
});

// ============================================================
// TABLA DE MOVIMIENTOS
// ============================================================
function formatEntregadoA(m) {
  const nombreHogar = m.damnificadoNombre || m.personaSinRudNombre || "—";
  if (!m.entregadoNombre || m.entregadoNombre === nombreHogar) {
    const documento = m.damnificadoCedula || m.personaSinRudCedula || "";
    return `${nombreHogar}${documento ? ` (CC ${documento})` : ""}`;
  }
  return `${m.entregadoNombre} (Doc. ${m.entregadoDocumento || "sin documento"}, ${m.entregadoParentesco || "Familiar"})${m.damnificadoId ? ` — hogar de ${nombreHogar}` : ""}`;
}

function renderMovimientos() {
  const tbody = document.getElementById("tabla-movimientos");
  const visibles = paginar("movimientos", movimientos, "pager-movimientos", renderMovimientos);
  if (movimientos.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="8">Todavía no hay movimientos registrados.</td></tr>`;
    return;
  }
  tbody.innerHTML = visibles.map((m) => `
    <tr>
      <td>${formatearFecha(fechaMov(m))}</td>
      <td>${etiquetaTipoMov(m.tipo)}</td>
      <td>${etiquetaCategoria(m.categoria)}</td>
      <td>${escapeHtml(m.itemNombre)}</td>
      <td>${m.cantidad}</td>
      <td>${m.tipo === "salida" ? escapeHtml(formatEntregadoA(m)) : (m.procedencia ? escapeHtml(m.procedencia) : "—")}</td>
      <td>${escapeHtml(m.responsable || "—")}</td>
      <td>
        ${m.tipo === "salida" ? `<button class="btn btn-ghost btn-small" data-comprobante="${m.id}">Comprobante</button>` : ""}
        ${rolActual === "admin" ? `<button class="btn btn-ghost btn-small" data-eliminar-movimiento="${m.id}">Eliminar</button>` : ""}
      </td>
    </tr>
  `).join("");

  tbody.querySelectorAll("[data-comprobante]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const m = movimientos.find((x) => x.id === btn.dataset.comprobante);
      if (!m) return;
      const grupo = m.entregaId ? movimientos.filter((x) => x.entregaId === m.entregaId) : [m];
      const hogar = m.damnificadoId ? damnificados.find((d) => d.id === m.damnificadoId) : null;
      generarComprobante(grupo, { hogar });
    });
  });

  tbody.querySelectorAll("[data-eliminar-movimiento]").forEach((btn) => {
    btn.addEventListener("click", () => eliminarMovimiento(btn.dataset.eliminarMovimiento));
  });
}

async function eliminarMovimiento(id) {
  const m = movimientos.find((x) => x.id === id);
  if (!m) return;

  const descripcion = `${etiquetaTipoMov(m.tipo)} de ${m.cantidad} ${etiquetaCategoria(m.categoria)} — ${m.itemNombre}`;
  if (!confirm(`¿Eliminar este movimiento?\n\n${descripcion}\n\nEsto también ajusta el stock del artículo para revertir el efecto de este movimiento.`)) {
    return;
  }

  try {
    await runTransaction(db, async (tx) => {
      const movRef = doc(db, "movimientos", id);
      const itemRef = doc(db, "inventario", m.itemId);
      const itemSnap = await tx.get(itemRef);

      if (itemSnap.exists()) {
        const stockActual = itemSnap.data().stock || 0;
        // Si era una salida, se le devuelve la cantidad al inventario; si era una entrada, se le resta.
        const nuevoStock = m.tipo === "salida" ? stockActual + m.cantidad : stockActual - m.cantidad;
        tx.update(itemRef, { stock: nuevoStock });
      }
      tx.delete(movRef);
    });
    registrarAuditoria("Eliminó movimiento", `${descripcion}${m.entregadoNombre ? ` (a ${m.entregadoNombre})` : ""} — stock revertido`);
    mostrarToast("Movimiento eliminado y stock ajustado.");
  } catch (err) {
    console.error(err);
    mostrarToast("No se pudo eliminar el movimiento.", true);
  }
}

// ============================================================
// REPORTES POR PERSONA
// ============================================================
const buscarReporteInput = document.getElementById("buscar-reporte");
buscarReporteInput.addEventListener("input", renderReporteSiHayBusqueda);

function formatRecibio(m, damnificadoPrincipal) {
  const nombre = m.entregadoNombre || damnificadoPrincipal.nombre;
  const partes = [];
  if (m.entregadoDocumento) partes.push(`Doc. ${m.entregadoDocumento}`);
  if (m.entregadoParentesco && m.entregadoParentesco !== "Jefe de hogar") partes.push(m.entregadoParentesco);
  return partes.length ? `${nombre} (${partes.join(", ")})` : nombre;
}

function tarjetaEntregas(nombre, subtitulo, historial, conteos) {
  return `
    <div class="reporte-persona">
      <h3>${escapeHtml(nombre)}</h3>
      <p>${subtitulo}</p>
      <div class="reporte-counts">
        <div class="count-card"><div class="n">${conteos.mercado}</div><div class="label">Entregas de mercado</div></div>
        <div class="count-card"><div class="n">${conteos.material}</div><div class="label">Entregas de materiales</div></div>
        <div class="count-card"><div class="n">${conteos.kit}</div><div class="label">Entregas de kits de aseo</div></div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Fecha</th><th>Categoría</th><th>Artículo</th><th>Cantidad</th><th>Recibió</th><th>Responsable</th></tr></thead>
          <tbody>
            ${historial.length === 0
              ? `<tr class="empty-row"><td colspan="6">Todavía no ha recibido entregas.</td></tr>`
              : historial.map((m) => `
                  <tr>
                    <td>${formatearFecha(fechaMov(m))}</td>
                    <td>${etiquetaCategoria(m.categoria)}</td>
                    <td>${escapeHtml(m.itemNombre)}</td>
                    <td>${m.cantidad}</td>
                    <td>${escapeHtml(formatRecibio(m, { nombre }))}</td>
                    <td>${escapeHtml(m.responsable || "—")}</td>
                  </tr>
                `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderReporteSiHayBusqueda() {
  const filtro = buscarReporteInput.value.trim().toLowerCase();
  const contenedor = document.getElementById("reporte-resultado");
  if (!filtro) {
    contenedor.innerHTML = `<p class="empty-state">Escribe un nombre, cédula o RUD para ver su historial de entregas.</p>`;
    return;
  }

  const bloques = [];

  damnificados.filter((d) => coincideBusqueda(d, filtro)).forEach((d) => {
    const entregasMercado = movimientos.filter((m) => m.tipo === "salida" && m.damnificadoId === d.id && m.categoria === "mercado");
    const entregasMaterial = movimientos.filter((m) => m.tipo === "salida" && m.damnificadoId === d.id && m.categoria === "material");
    const entregasKit = movimientos.filter((m) => m.tipo === "salida" && m.damnificadoId === d.id && m.categoria === "kit");
    const historial = [...entregasMercado, ...entregasMaterial, ...entregasKit].sort((a, b) => (fechaMov(b)?.seconds || 0) - (fechaMov(a)?.seconds || 0));
    bloques.push(tarjetaEntregas(
      d.nombre,
      `CC ${escapeHtml(d.cedula)} · RUD ${escapeHtml(d.rud)}`,
      historial,
      { mercado: entregasMercado.length, material: entregasMaterial.length, kit: entregasKit.length }
    ));
  });

  personasSinRud.filter((p) => coincideBusquedaSinRud(p, filtro)).forEach((p) => {
    const entregasMercado = movimientos.filter((m) => m.tipo === "salida" && m.personaSinRudId === p.id && m.categoria === "mercado");
    const entregasMaterial = movimientos.filter((m) => m.tipo === "salida" && m.personaSinRudId === p.id && m.categoria === "material");
    const entregasKit = movimientos.filter((m) => m.tipo === "salida" && m.personaSinRudId === p.id && m.categoria === "kit");
    const historial = [...entregasMercado, ...entregasMaterial, ...entregasKit].sort((a, b) => (fechaMov(b)?.seconds || 0) - (fechaMov(a)?.seconds || 0));
    bloques.push(tarjetaEntregas(
      p.nombre,
      `${p.cedula ? `CC ${escapeHtml(p.cedula)} · ` : ""}Sin RUD ni núcleo familiar asociado`,
      historial,
      { mercado: entregasMercado.length, material: entregasMaterial.length, kit: entregasKit.length }
    ));
  });

  if (bloques.length === 0) {
    contenedor.innerHTML = `<p class="empty-state">Nadie coincide con esa búsqueda.</p>`;
    return;
  }

  contenedor.innerHTML = bloques.join("<hr style='margin:1.5rem 0;border:none;border-top:1px solid var(--color-border)'>");
}

// ============================================================
// NÚCLEO FAMILIAR (panel de consulta agrupado por formulario/RUD)
// ============================================================
const buscarNucleoInput = document.getElementById("buscar-nucleo");
buscarNucleoInput.addEventListener("input", renderNucleoPanel);

function renderNucleoPanel() {
  const contenedor = document.getElementById("nucleo-resultado");
  if (!contenedor) return; // el panel puede no existir todavía en el DOM en el primer render
  const filtro = buscarNucleoInput.value.trim().toLowerCase();
  if (!filtro) {
    contenedor.innerHTML = `<p class="empty-state">Escribe un nombre, cédula, RUD o número de formulario para ver el núcleo familiar.</p>`;
    return;
  }

  const grupos = new Map();
  familiares.forEach((f) => {
    if (f.formularioNum === null || f.formularioNum === undefined) return;
    if (!grupos.has(f.formularioNum)) grupos.set(f.formularioNum, []);
    grupos.get(f.formularioNum).push(f);
  });

  const soloDigitos = filtro.replace(/\D/g, "");

  const resultados = [...grupos.entries()].filter(([num, miembros]) => {
    const damnificado = damnificados.find((d) => numeroRud(d.rud) === num);
    if (damnificado && coincideBusqueda(damnificado, filtro)) return true;
    if (soloDigitos && String(num).includes(soloDigitos)) return true;
    return miembros.some((f) =>
      (f.nombreCompleto || "").toLowerCase().includes(filtro) ||
      (f.numeroDocumento || "").toLowerCase().includes(filtro)
    );
  });

  if (resultados.length === 0) {
    contenedor.innerHTML = `<p class="empty-state">No se encontraron coincidencias.</p>`;
    return;
  }

  contenedor.innerHTML = resultados.map(([num, miembros]) => {
    const damnificado = damnificados.find((d) => numeroRud(d.rud) === num);
    return `
      <div class="reporte-persona">
        <h3>${damnificado ? escapeHtml(damnificado.nombre) : `Formulario ${num}`}</h3>
        <p>${damnificado
          ? `CC ${escapeHtml(damnificado.cedula)} · RUD ${escapeHtml(damnificado.rud)}`
          : "Sin damnificado principal asociado en la lista de damnificados"}</p>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Parentesco</th><th>Nombre completo</th><th>Documento</th></tr></thead>
            <tbody>
              ${miembros.map((f) => {
                const coincideMiembro = (f.nombreCompleto || "").toLowerCase().includes(filtro) ||
                  (f.numeroDocumento || "").toLowerCase().includes(filtro);
                return `
                <tr class="${coincideMiembro ? "fila-coincidente" : ""}">
                  <td>${escapeHtml(f.parentesco || "—")}</td>
                  <td>${escapeHtml(f.nombreCompleto)}</td>
                  <td>${escapeHtml(f.tipoDocumento || "")} ${escapeHtml(f.numeroDocumento || "")}</td>
                </tr>
              `;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }).join("<hr style='margin:1.5rem 0;border:none;border-top:1px solid var(--color-border)'>");
}

// ============================================================
// PERSONAS SIN RUD (sin damnificado ni núcleo familiar asociado)
// ============================================================
function contarEntregasSinRud(personaId, categoria) {
  return contarEntregas(personaId, categoria);
}

function coincideBusquedaSinRud(p, filtro) {
  if (!filtro) return true;
  return [p.nombre, p.cedula, p.rud].some((v) => (v || "").toLowerCase().includes(filtro));
}

function renderSinRud() {
  const tbody = document.getElementById("tabla-sin-rud");
  if (!tbody) return;
  const filtro = (document.getElementById("buscar-sin-rud")?.value || "").trim().toLowerCase();
  const filtrados = personasSinRud.filter((p) => coincideBusquedaSinRud(p, filtro));
  const visibles = paginar("sinrud", filtrados, "pager-sin-rud", renderSinRud);

  if (filtrados.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="7">${
      filtro ? "Nadie coincide con esa búsqueda." : "Todavía no hay personas registradas aquí."
    }</td></tr>`;
    return;
  }

  tbody.innerHTML = visibles.map((p) => `
    <tr>
      <td>${escapeHtml(p.nombre)}</td>
      <td>${escapeHtml(p.cedula || "—")}</td>
      <td>${escapeHtml(p.rud || "—")}</td>
      <td><span class="badge badge-count">${contarEntregasSinRud(p.id, "mercado")}</span></td>
      <td><span class="badge badge-count">${contarEntregasSinRud(p.id, "material")}</span></td>
      <td><span class="badge badge-count">${contarEntregasSinRud(p.id, "kit")}</span></td>
      <td>${rolActual === "admin" ? `<button class="btn btn-ghost btn-small" data-eliminar-sin-rud="${p.id}">Eliminar</button>` : ""}</td>
    </tr>
  `).join("");

  tbody.querySelectorAll("[data-eliminar-sin-rud]").forEach((btn) => {
    btn.addEventListener("click", () => eliminarSinRud(btn.dataset.eliminarSinRud));
  });
}

async function eliminarSinRud(id) {
  const p = personasSinRud.find((x) => x.id === id);
  if (!p) return;
  if (confirm(`¿Eliminar a ${p.nombre}? El historial de entregas que ya se le registraron se conserva, pero quedará sin persona asociada. Queda una copia en Auditoría.`)) {
    try {
      await deleteDoc(doc(db, "personas_sin_rud", p.id));
      registrarAuditoria("Eliminó persona sin RUD", `${p.nombre} (CC ${p.cedula || "—"})`,
        { coleccion: "personas_sin_rud", docId: p.id, snapshot: snapshotDe(p) });
      mostrarToast("Registro eliminado.");
    } catch (err) {
      mostrarToast("No se pudo eliminar.", true);
    }
  }
}

document.getElementById("buscar-sin-rud").addEventListener("input", () => { paginasActuales.sinrud = 1; renderSinRud(); });

const formSinRud = document.getElementById("form-sin-rud");
formSinRud.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errorEl = formSinRud.querySelector(".form-error");
  errorEl.hidden = true;
  const nombre = document.getElementById("sin-rud-nombre").value.trim();
  if (!nombre) {
    errorEl.textContent = "Escribe el nombre completo.";
    errorEl.hidden = false;
    return;
  }
  const cedulaSinRud = document.getElementById("sin-rud-cedula").value.trim();
  const cNorm = cedulaNormalizada(cedulaSinRud);
  if (cNorm) {
    const repetido = damnificados.find((d) => cedulaNormalizada(d.cedula) === cNorm)
      || familiares.find((f) => cedulaNormalizada(f.numeroDocumento) === cNorm)
      || personasSinRud.find((x) => cedulaNormalizada(x.cedula) === cNorm);
    if (repetido) {
      const donde = damnificados.includes(repetido) ? "damnificado" : (familiares.includes(repetido) ? "integrante de núcleo familiar" : "persona sin RUD");
      if (!confirm(`Esa cédula ya existe como ${donde}: ${repetido.nombre || repetido.nombreCompleto}.\n\nSi tiene RUD o núcleo familiar, no debería registrarse aquí. ¿Registrarla de todos modos?`)) return;
    }
  }
  try {
    await addDoc(collection(db, "personas_sin_rud"), {
      nombre,
      cedula: cedulaSinRud,
      rud: document.getElementById("sin-rud-rud").value.trim(),
      fechaRegistro: serverTimestamp(),
      registradoPor: auth.currentUser.email,
    });
    mostrarToast("Persona registrada.");
    formSinRud.reset();
    cerrarModal("modal-sin-rud");
  } catch (err) {
    errorEl.textContent = "No se pudo guardar. Intenta de nuevo.";
    errorEl.hidden = false;
  }
});

// ============================================================
// IMPORTAR NÚCLEO FAMILIAR DESDE EXCEL
// ============================================================
const btnImportarFamiliares = document.getElementById("btn-importar-familiares");
const inputExcelFamiliares = document.getElementById("input-excel-familiares");

btnImportarFamiliares.addEventListener("click", () => inputExcelFamiliares.click());

const MAPA_COLUMNAS_FAMILIA = {
  formulario: ["numero formulario", "número formulario", "formulario", "no. formulario"],
  primerNombre: ["primer nombre"],
  segundoNombre: ["segundo nombre"],
  primerApellido: ["primer apellido"],
  segundoApellido: ["segundo apellido"],
  parentesco: ["parentesco"],
  tipoDocumento: ["tipo documento"],
  numeroDocumento: ["numero documento", "número documento"],
};

inputExcelFamiliares.addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const buffer = await file.arrayBuffer();
    const libro = XLSX.read(buffer, { type: "array" });
    const hoja = libro.Sheets[libro.SheetNames[0]];
    const filas = XLSX.utils.sheet_to_json(hoja, { defval: "" });

    if (filas.length === 0) {
      mostrarToast("El archivo no tiene filas de datos.", true);
      return;
    }

    const registros = filas.map((fila) => {
      const formulario = String(buscarColumna(fila, MAPA_COLUMNAS_FAMILIA.formulario)).trim();
      const primerNombre = String(buscarColumna(fila, MAPA_COLUMNAS_FAMILIA.primerNombre)).trim();
      const segundoNombre = String(buscarColumna(fila, MAPA_COLUMNAS_FAMILIA.segundoNombre)).trim();
      const primerApellido = String(buscarColumna(fila, MAPA_COLUMNAS_FAMILIA.primerApellido)).trim();
      const segundoApellido = String(buscarColumna(fila, MAPA_COLUMNAS_FAMILIA.segundoApellido)).trim();
      return {
        formulario,
        formularioNum: numeroRud(formulario),
        primerNombre, segundoNombre, primerApellido, segundoApellido,
        nombreCompleto: [primerNombre, segundoNombre, primerApellido, segundoApellido].filter(Boolean).join(" "),
        parentesco: String(buscarColumna(fila, MAPA_COLUMNAS_FAMILIA.parentesco)).trim(),
        tipoDocumento: String(buscarColumna(fila, MAPA_COLUMNAS_FAMILIA.tipoDocumento)).trim(),
        numeroDocumento: String(buscarColumna(fila, MAPA_COLUMNAS_FAMILIA.numeroDocumento)).trim(),
      };
    }).filter((r) => r.formularioNum !== null && r.nombreCompleto);

    const omitidos = filas.length - registros.length;

    if (registros.length === 0) {
      mostrarToast("Ninguna fila tiene número de formulario y nombre válidos.", true);
      return;
    }

    if (!confirm(`Se van a importar ${registros.length} integrantes de núcleo familiar${omitidos ? ` (se omiten ${omitidos} filas sin formulario o nombre)` : ""}.\n\nEsto REEMPLAZARÁ por completo el núcleo familiar que tengas guardado actualmente (se borra todo lo anterior antes de subir lo nuevo). ¿Continuar?`)) {
      inputExcelFamiliares.value = "";
      return;
    }

    const LOTE = 400;

    // Borra todo el núcleo familiar existente antes de subir el nuevo, para que
    // volver a importar el mismo Excel (o una versión corregida) nunca duplique datos.
    const existentesSnap = await getDocs(collection(db, "familiares"));
    const idsExistentes = existentesSnap.docs.map((d) => d.id);
    for (let i = 0; i < idsExistentes.length; i += LOTE) {
      const batchBorrado = writeBatch(db);
      idsExistentes.slice(i, i + LOTE).forEach((id) => batchBorrado.delete(doc(db, "familiares", id)));
      await batchBorrado.commit();
    }

    for (let i = 0; i < registros.length; i += LOTE) {
      const batch = writeBatch(db);
      registros.slice(i, i + LOTE).forEach((r) => {
        const ref = doc(collection(db, "familiares"));
        batch.set(ref, { ...r, fechaImportacion: serverTimestamp(), registradoPor: auth.currentUser.email });
      });
      await batch.commit();
    }

    registrarAuditoria("Importó núcleo familiar", `${registros.length} integrantes (reemplazó ${idsExistentes.length} anteriores)`);
    mostrarToast(`${registros.length} integrantes de núcleo familiar importados correctamente.`);
  } catch (err) {
    console.error(err);
    mostrarToast("No se pudo leer el archivo. Verifica que sea un Excel o CSV válido.", true);
  } finally {
    inputExcelFamiliares.value = "";
  }
});

// ============================================================
// IMPORTAR INVENTARIO DESDE EXCEL (Categoría, Descripción/Elemento, Cantidad, Unidad/Detalle)
// ============================================================
const btnImportarInventario = document.getElementById("btn-importar-inventario");
const inputExcelInventario = document.getElementById("input-excel-inventario");

btnImportarInventario.addEventListener("click", () => inputExcelInventario.click());

const MAPA_COLUMNAS_INVENTARIO = {
  categoria: ["categoria"],
  nombre: ["descripcion / elemento", "descripcion/elemento", "descripcion", "elemento", "articulo"],
  cantidad: ["cantidad"],
  unidad: ["unidad / detalle", "unidad/detalle", "unidad", "detalle"],
};

function inferirCategoriaInventario(valor) {
  const t = normalizarTexto(valor);
  if (t.includes("mercado") || t.includes("alimento") || t.includes("comida")) return "mercado";
  if (t.includes("aseo") || t.includes("higiene") || t.includes("kit")) return "kit";
  return "material";
}

inputExcelInventario.addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const buffer = await file.arrayBuffer();
    const libro = XLSX.read(buffer, { type: "array" });
    const hoja = libro.Sheets[libro.SheetNames[0]];
    const filas = XLSX.utils.sheet_to_json(hoja, { defval: "" });

    if (filas.length === 0) {
      mostrarToast("El archivo no tiene filas de datos.", true);
      return;
    }

    const registros = filas.map((fila) => {
      const categoriaTexto = String(buscarColumna(fila, MAPA_COLUMNAS_INVENTARIO.categoria)).trim();
      return {
        categoria: inferirCategoriaInventario(categoriaTexto),
        categoriaOriginal: categoriaTexto,
        nombre: String(buscarColumna(fila, MAPA_COLUMNAS_INVENTARIO.nombre)).trim(),
        stock: Number(buscarColumna(fila, MAPA_COLUMNAS_INVENTARIO.cantidad)) || 0,
        unidad: String(buscarColumna(fila, MAPA_COLUMNAS_INVENTARIO.unidad)).trim(),
      };
    }).filter((r) => r.nombre);

    const omitidos = filas.length - registros.length;

    if (registros.length === 0) {
      mostrarToast("Ninguna fila tiene un nombre de artículo válido.", true);
      return;
    }

    const resumenPorCategoria = registros.reduce((acc, r) => {
      acc[r.categoria] = (acc[r.categoria] || 0) + 1;
      return acc;
    }, {});
    const resumenTexto = Object.entries(resumenPorCategoria)
      .map(([cat, n]) => `${etiquetaCategoria(cat)}: ${n}`)
      .join(", ");

    if (!confirm(`Se van a importar ${registros.length} artículos${omitidos ? ` (se omiten ${omitidos} filas sin nombre)` : ""}.\n\n${resumenTexto}\n\nSi un artículo ya existe (mismo nombre y categoría) no se duplica: te pregunto a continuación qué hacer con su cantidad. ¿Continuar?`)) {
      inputExcelInventario.value = "";
      return;
    }

    const existentes = registros.filter((r) => inventario.some(
      (i) => i.categoria === r.categoria && normalizarTexto(i.nombre) === normalizarTexto(r.nombre)));
    let modo = "1";
    if (existentes.length > 0) {
      modo = (prompt(
        `${existentes.length} artículo(s) del Excel ya existen en el inventario.\n\n` +
        `1 = SUMAR la cantidad del Excel al stock actual (queda registrada como una ENTRADA)\n` +
        `2 = REEMPLAZAR el stock por la cantidad del Excel (queda registrado como un AJUSTE)\n\n` +
        `Escribe 1 o 2 (Cancelar para abortar):`, "1") || "").trim();
      if (modo !== "1" && modo !== "2") {
        mostrarToast("Importación cancelada.");
        inputExcelInventario.value = "";
        return;
      }
    }

    let creados = 0;
    let actualizados = 0;
    const idsCreados = new Map(); // categoría|nombre -> id, por si el Excel repite un artículo

    for (const r of registros) {
      const clave = `${r.categoria}|${normalizarTexto(r.nombre)}`;
      const existente = inventario.find(
        (i) => i.categoria === r.categoria && normalizarTexto(i.nombre) === normalizarTexto(r.nombre)
      );
      const idExistente = existente ? existente.id : idsCreados.get(clave);
      if (idExistente) {
        if (modo === "1") {
          if (r.stock > 0) await moverStock(idExistente, { delta: r.stock, tipo: "entrada", procedencia: "Importación Excel" });
        } else {
          await moverStock(idExistente, { reemplazarPor: r.stock, tipo: "ajuste", procedencia: "Reemplazo por importación Excel" });
        }
        if (existente && r.unidad && r.unidad !== existente.unidad) {
          await updateDoc(doc(db, "inventario", existente.id), { unidad: r.unidad });
        }
        actualizados++;
      } else {
        const ref = doc(collection(db, "inventario"));
        const batch = writeBatch(db);
        batch.set(ref, { categoria: r.categoria, nombre: r.nombre, unidad: r.unidad, stock: r.stock, minimo: 0 });
        if (r.stock > 0) {
          batch.set(doc(collection(db, "movimientos")), {
            tipo: "entrada", categoria: r.categoria, itemId: ref.id, itemNombre: r.nombre, cantidad: r.stock,
            procedencia: "Importación Excel", fecha: serverTimestamp(), responsable: auth.currentUser.email,
          });
        }
        await batch.commit();
        idsCreados.set(clave, ref.id);
        creados++;
      }
    }

    registrarAuditoria("Importó inventario", `${creados} nuevos, ${actualizados} existentes (${modo === "1" ? "sumado como entrada" : "reemplazado como ajuste"})`);
    mostrarToast(`Inventario importado: ${creados} artículos nuevos, ${actualizados} actualizados.`);
  } catch (err) {
    console.error(err);
    mostrarToast("No se pudo leer el archivo. Verifica que sea un Excel o CSV válido.", true);
  } finally {
    inputExcelInventario.value = "";
  }
});

// ============================================================
// BORRAR TODAS LAS ENTREGAS (para volver a importar el Excel desde cero)
// ============================================================
document.getElementById("btn-borrar-entregas").addEventListener("click", async () => {
  const salidas = movimientos.filter((m) => m.tipo === "salida");
  if (salidas.length === 0) {
    mostrarToast("No hay entregas registradas para borrar.");
    return;
  }
  if (!confirm(`Vas a borrar TODAS las entregas registradas (${salidas.length} registros) y devolver esas cantidades al stock de cada artículo. Esta acción no se puede deshacer.\n\n¿Continuar?`)) {
    return;
  }
  if (!confirm("Confirma una última vez: esto borra por completo el historial de entregas actual. ¿Seguro que quieres continuar?")) {
    return;
  }

  try {
    mostrarToast("Borrando entregas, esto puede tardar unos segundos…");

    // Sumar cuánto hay que devolverle a cada artículo, y hacerlo en un solo ajuste por artículo.
    const devolucionPorItem = new Map();
    salidas.forEach((m) => {
      if (!m.itemId) return;
      devolucionPorItem.set(m.itemId, (devolucionPorItem.get(m.itemId) || 0) + (Number(m.cantidad) || 0));
    });
    for (const [itemId, cantidad] of devolucionPorItem) {
      const item = inventario.find((i) => i.id === itemId);
      if (!item) continue;
      await updateDoc(doc(db, "inventario", itemId), { stock: increment(cantidad) });
    }

    const LOTE = 400;
    for (let i = 0; i < salidas.length; i += LOTE) {
      const batch = writeBatch(db);
      salidas.slice(i, i + LOTE).forEach((m) => batch.delete(doc(db, "movimientos", m.id)));
      await batch.commit();
    }

    registrarAuditoria("Borró todas las entregas", `${salidas.length} registros; stock devuelto a ${devolucionPorItem.size} artículo(s)`);
    mostrarToast(`Se borraron ${salidas.length} entregas y se devolvió el stock correspondiente.`);
  } catch (err) {
    console.error(err);
    mostrarToast("No se pudo completar el borrado. Intenta de nuevo.", true);
  }
});

// ============================================================
// IMPORTAR ENTREGAS YA REALIZADAS (formato ancho: Nombre, Cedula, RUD,
// y una columna por cada artículo con la cantidad entregada a esa persona)
// ============================================================
const btnImportarEntregas = document.getElementById("btn-importar-entregas");
const inputExcelEntregas = document.getElementById("input-excel-entregas");

btnImportarEntregas.addEventListener("click", () => inputExcelEntregas.click());

inputExcelEntregas.addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const buffer = await file.arrayBuffer();
    const libro = XLSX.read(buffer, { type: "array" });
    const hoja = libro.Sheets[libro.SheetNames[0]];
    const filas = XLSX.utils.sheet_to_json(hoja, { defval: "" });

    if (filas.length === 0) {
      mostrarToast("El archivo no tiene filas de datos.", true);
      return;
    }

    // Identifica las columnas fijas (Nombre, Cedula, RUD) y trata TODAS las demás
    // columnas como artículos, usando el encabezado tal cual como nombre del artículo.
    const clavesTodas = Object.keys(filas[0]);
    const clavesFijas = new Set();
    function marcarClaveFija(opciones) {
      const encontrada = clavesTodas.find((k) => opciones.includes(normalizarTexto(k)));
      if (encontrada) clavesFijas.add(encontrada);
      return encontrada;
    }
    const claveNombre = marcarClaveFija(["nombre"]);
    const claveCedula = marcarClaveFija(["cedula", "cédula", "cc"]);
    const claveRud = marcarClaveFija(["rud"]);
    const clavesArticulos = clavesTodas.filter((k) => !clavesFijas.has(k));

    if (!claveNombre || !claveCedula) {
      mostrarToast('El archivo debe tener columnas "Nombre" y "Cedula".', true);
      return;
    }
    if (clavesArticulos.length === 0) {
      mostrarToast("No se encontró ninguna columna de artículos.", true);
      return;
    }

    // ---------- Fase 1: analizar el archivo sin escribir nada todavía ----------
    const damnificadosPorCedula = new Map(
      damnificados.filter((d) => d.cedula).map((d) => [String(d.cedula).trim(), d])
    );
    const familiaresPorDocumento = new Map(
      familiares.filter((f) => f.numeroDocumento).map((f) => [String(f.numeroDocumento).trim(), f])
    );
    const personasSinRudPorCedula = new Map(
      personasSinRud.filter((p) => p.cedula).map((p) => [String(p.cedula).trim(), p])
    );
    const itemsPorNombre = new Map(
      inventario.map((i) => [normalizarTexto(i.nombre), i])
    );
    const personasSinRudNuevasPlan = new Map(); // cedula -> {nombre, cedula, rud}
    const itemsNuevosPlan = new Map(); // nombreNormalizado -> nombreOriginal
    const totalPorItem = new Map(); // nombreNormalizado -> cantidad total a descontar
    const entregasPlan = []; // { tipoBeneficiario, claveBeneficiario, entregadoNombre, entregadoDocumento, entregadoParentesco, itemClave, itemNombreOriginal, cantidad }

    let contadorDirectos = 0;
    let contadorPorNucleo = 0;
    let contadorSinRud = 0;

    filas.forEach((fila) => {
      const nombre = String(fila[claveNombre] ?? "").trim();
      const cedula = String(fila[claveCedula] ?? "").trim();
      const rud = claveRud ? String(fila[claveRud] ?? "").trim() : "";
      if (!nombre && !cedula) return; // fila vacía

      // Cantidades de esta fila (se calculan una sola vez, se usan sea cual sea el tipo de beneficiario)
      const cantidadesFila = clavesArticulos
        .map((clave) => ({ clave, cantidad: Number(fila[clave]) }))
        .filter((c) => c.cantidad && c.cantidad > 0);
      if (cantidadesFila.length === 0) return; // fila sin ninguna entrega

      let tipoBeneficiario, claveBeneficiario, entregadoNombre, entregadoDocumento, entregadoParentesco;

      if (cedula && damnificadosPorCedula.has(cedula)) {
        // 1) Es damnificado directamente
        const d = damnificadosPorCedula.get(cedula);
        tipoBeneficiario = "damnificado";
        claveBeneficiario = String(d.cedula).trim();
        entregadoNombre = nombre || d.nombre;
        entregadoDocumento = cedula;
        entregadoParentesco = "Jefe de hogar";
        contadorDirectos++;
      } else if (cedula && familiaresPorDocumento.has(cedula)) {
        // 2) Pertenece al núcleo familiar de un damnificado ya registrado
        const f = familiaresPorDocumento.get(cedula);
        const jefe = damnificados.find((d) => numeroRud(d.rud) === f.formularioNum);
        if (jefe) {
          tipoBeneficiario = "damnificado";
          claveBeneficiario = String(jefe.cedula).trim();
          entregadoNombre = nombre || f.nombreCompleto;
          entregadoDocumento = cedula;
          entregadoParentesco = f.parentesco || "Familiar";
          contadorPorNucleo++;
        }
      }

      if (!tipoBeneficiario) {
        // 3) No es damnificado ni pertenece a un núcleo familiar registrado → Personas sin RUD
        tipoBeneficiario = "sin_rud";
        claveBeneficiario = cedula || `sin-cedula:${nombre}`;
        entregadoNombre = nombre || "(sin nombre)";
        entregadoDocumento = cedula;
        entregadoParentesco = "Sin RUD ni núcleo asociado";
        contadorSinRud++;
        if (!personasSinRudPorCedula.has(claveBeneficiario) && !personasSinRudNuevasPlan.has(claveBeneficiario)) {
          personasSinRudNuevasPlan.set(claveBeneficiario, { nombre: entregadoNombre, cedula, rud });
        }
      }

      cantidadesFila.forEach(({ clave, cantidad }) => {
        const itemClave = normalizarTexto(clave);
        if (!itemsPorNombre.has(itemClave) && !itemsNuevosPlan.has(itemClave)) {
          itemsNuevosPlan.set(itemClave, clave.trim());
        }
        totalPorItem.set(itemClave, (totalPorItem.get(itemClave) || 0) + cantidad);
        entregasPlan.push({
          tipoBeneficiario, claveBeneficiario, entregadoNombre, entregadoDocumento, entregadoParentesco,
          itemClave, itemNombreOriginal: clave.trim(), cantidad,
        });
      });
    });

    if (entregasPlan.length === 0) {
      mostrarToast("No se encontró ninguna cantidad mayor a cero en las columnas de artículos.", true);
      return;
    }

    const resumenTexto =
      `Filas identificadas como damnificado directo: ${contadorDirectos}\n` +
      `Filas identificadas por núcleo familiar de un damnificado: ${contadorPorNucleo}\n` +
      `Filas sin RUD ni núcleo asociado: ${contadorSinRud}\n` +
      `Personas nuevas a crear en "Personas sin RUD": ${personasSinRudNuevasPlan.size}\n` +
      `Artículos nuevos a crear en inventario: ${itemsNuevosPlan.size}\n` +
      `Registros de entrega a crear: ${entregasPlan.length}\n` +
      `Se descontará del stock actual de cada artículo (puede quedar en negativo si el stock registrado no alcanza).`;

    if (!confirm(`Vas a importar entregas ya realizadas:\n\n${resumenTexto}\n\n¿Continuar?`)) {
      inputExcelEntregas.value = "";
      return;
    }

    const textoFecha = prompt("¿En qué fecha se hicieron realmente estas entregas?\nEscribe AAAA-MM-DD (por ejemplo 2026-08-20).\nDéjalo vacío si quieres usar la fecha de hoy:", "");
    if (textoFecha === null) { inputExcelEntregas.value = ""; return; }
    const fechaReal = fechaDesdeInput(textoFecha);
    if (textoFecha.trim() && !fechaReal) {
      mostrarToast("Fecha no válida. Usa el formato AAAA-MM-DD.", true);
      inputExcelEntregas.value = "";
      return;
    }
    const camposFechaImport = fechaReal ? { fechaEntrega: Timestamp.fromDate(fechaReal) } : {};

    mostrarToast("Importando entregas, esto puede tardar unos segundos…");

    // ---------- Fase 2: crear personas nuevas en "Personas sin RUD" ----------
    const mapaSinRud = new Map(personasSinRudPorCedula);
    for (const [clave, datos] of personasSinRudNuevasPlan) {
      const ref = await addDoc(collection(db, "personas_sin_rud"), {
        nombre: datos.nombre,
        cedula: datos.cedula,
        rud: datos.rud,
        fechaRegistro: serverTimestamp(),
        registradoPor: auth.currentUser.email,
      });
      mapaSinRud.set(clave, { id: ref.id, nombre: datos.nombre, cedula: datos.cedula, rud: datos.rud });
    }

    // ---------- Fase 3: crear artículos nuevos en inventario ----------
    const mapaItems = new Map(itemsPorNombre);
    for (const [clave, nombreOriginal] of itemsNuevosPlan) {
      const ref = await addDoc(collection(db, "inventario"), {
        categoria: "material",
        nombre: nombreOriginal,
        unidad: "unidad",
        stock: 0,
      });
      mapaItems.set(clave, { id: ref.id, categoria: "material", nombre: nombreOriginal, unidad: "unidad", stock: 0 });
    }

    // ---------- Fase 4: descontar el stock de cada artículo (una sola vez por artículo) ----------
    for (const [clave, cantidadTotal] of totalPorItem) {
      const item = mapaItems.get(clave);
      await updateDoc(doc(db, "inventario", item.id), { stock: increment(-cantidadTotal) });
    }

    // ---------- Fase 5: crear los registros de entrega (movimientos) ----------
    const LOTE = 400;
    for (let i = 0; i < entregasPlan.length; i += LOTE) {
      const batch = writeBatch(db);
      entregasPlan.slice(i, i + LOTE).forEach((p) => {
        const item = mapaItems.get(p.itemClave);
        if (!item) return;

        let datosBeneficiario = null;
        if (p.tipoBeneficiario === "damnificado") {
          const dam = damnificadosPorCedula.get(p.claveBeneficiario);
          if (!dam) return;
          datosBeneficiario = { damnificadoId: dam.id, damnificadoNombre: dam.nombre, damnificadoCedula: dam.cedula };
        } else {
          const persona = mapaSinRud.get(p.claveBeneficiario);
          if (!persona) return;
          datosBeneficiario = { personaSinRudId: persona.id, personaSinRudNombre: persona.nombre, personaSinRudCedula: persona.cedula || "" };
        }

        batch.set(doc(collection(db, "movimientos")), {
          tipo: "salida",
          categoria: item.categoria,
          itemId: item.id,
          itemNombre: item.nombre,
          cantidad: p.cantidad,
          ...datosBeneficiario,
          entregadoNombre: p.entregadoNombre,
          entregadoDocumento: p.entregadoDocumento,
          entregadoParentesco: p.entregadoParentesco,
          ...camposFechaImport,
          fecha: serverTimestamp(),
          responsable: auth.currentUser.email,
        });
      });
      await batch.commit();
    }

    registrarAuditoria("Importó entregas", `${entregasPlan.length} entregas, ${personasSinRudNuevasPlan.size} personas sin RUD nuevas, ${itemsNuevosPlan.size} artículos nuevos${fechaReal ? `, fecha ${textoFecha.trim()}` : ""}`);
    mostrarToast(`Listo: ${personasSinRudNuevasPlan.size} personas nuevas sin RUD, ${itemsNuevosPlan.size} artículos nuevos, ${entregasPlan.length} entregas registradas.`);
  } catch (err) {
    console.error(err);
    mostrarToast("No se pudo procesar el archivo. Revisa que tenga columnas Nombre, Cedula, RUD y una columna por artículo.", true);
  } finally {
    inputExcelEntregas.value = "";
  }
});

// ============================================================
// DASHBOARD
// ============================================================
let chartViviendas = null;
let chartEntregas = null;
let chartInventario = null;

const renderDashboard = debounce(renderDashboardAhora, 200); // evita redibujar los gráficos en cada cambio

function renderDashboardAhora() {
  const cont = document.getElementById("resumen-familias");
  if (!cont) return; // el panel puede no existir todavía en el DOM en el primer render

  // ---------- Tarjetas del resumen importado ----------
  document.getElementById("resumen-familias").textContent = resumen ? num(resumen.familias).toLocaleString("es-CO") : "—";
  document.getElementById("resumen-personas").textContent = resumen ? num(resumen.personas).toLocaleString("es-CO") : "—";
  document.getElementById("resumen-habitables").textContent = resumen ? num(resumen.viviendasHabitables).toLocaleString("es-CO") : "—";
  document.getElementById("resumen-no-habitables").textContent = resumen ? num(resumen.viviendasNoHabitables).toLocaleString("es-CO") : "—";
  document.getElementById("resumen-destruidas").textContent = resumen ? num(resumen.viviendasDestruidas).toLocaleString("es-CO") : "—";
  document.getElementById("resumen-averiadas").textContent = resumen ? num(resumen.viviendasAveriadas).toLocaleString("es-CO") : "—";

  const metaEl = document.getElementById("resumen-meta");
  metaEl.textContent = resumen && resumen.actualizadoEn
    ? `Última actualización: ${formatearFecha(resumen.actualizadoEn)} · por ${resumen.actualizadoPor || "—"}`
    : "Todavía no se ha importado un resumen general.";

  // ---------- Cálculos a partir del registro ----------
  const totalDamnificados = damnificados.length;
  const totalHabitantes = damnificados.reduce((acc, d) => acc + num(d.habitantes), 0);
  const totalColapsadas = damnificados.filter((d) => d.viviendaColapsada || d.estadoVivienda === "Destruida").length;
  const totalAveriadas = damnificados.filter((d) => d.estadoVivienda === "Averiada" || (d.estadoVivienda !== "Destruida" && (d.viviendaAveriadaTecho || d.viviendaAveriadaPared || d.viviendaAveriadaPisos))).length;
  const totalFamiliares = familiares.length;
  const entregasMercado = movimientos.filter((m) => m.tipo === "salida" && m.categoria === "mercado").length;
  const entregasMaterial = movimientos.filter((m) => m.tipo === "salida" && m.categoria === "material").length;
  const entregasKit = movimientos.filter((m) => m.tipo === "salida" && m.categoria === "kit").length;
  const agotados = inventario.filter((i) => (i.stock || 0) <= 0).length;

  document.getElementById("op-damnificados").textContent = totalDamnificados.toLocaleString("es-CO");
  document.getElementById("op-habitantes").textContent = totalHabitantes.toLocaleString("es-CO");
  document.getElementById("op-familiares").textContent = totalFamiliares.toLocaleString("es-CO");
  document.getElementById("op-entregas-mercado").textContent = entregasMercado.toLocaleString("es-CO");
  document.getElementById("op-entregas-material").textContent = entregasMaterial.toLocaleString("es-CO");
  document.getElementById("op-entregas-kit").textContent = entregasKit.toLocaleString("es-CO");
  document.getElementById("op-agotados").textContent = agotados.toLocaleString("es-CO");
  const bajos = inventario.filter((i) => (i.stock || 0) > 0 && i.minimo > 0 && i.stock <= i.minimo).length;
  document.getElementById("op-bajos").textContent = bajos.toLocaleString("es-CO");

  // ---------- Disponible por categoría (stock actual menos lo entregado) ----------
  const stockMercado = inventario.filter((i) => i.categoria === "mercado").reduce((acc, i) => acc + num(i.stock), 0);
  const stockMaterial = inventario.filter((i) => i.categoria === "material").reduce((acc, i) => acc + num(i.stock), 0);
  const stockKit = inventario.filter((i) => i.categoria === "kit").reduce((acc, i) => acc + num(i.stock), 0);

  const unidadesEntregadasMercado = movimientos.filter((m) => m.tipo === "salida" && m.categoria === "mercado").reduce((acc, m) => acc + num(m.cantidad), 0);
  const unidadesEntregadasMaterial = movimientos.filter((m) => m.tipo === "salida" && m.categoria === "material").reduce((acc, m) => acc + num(m.cantidad), 0);
  const unidadesEntregadasKit = movimientos.filter((m) => m.tipo === "salida" && m.categoria === "kit").reduce((acc, m) => acc + num(m.cantidad), 0);

  document.getElementById("disp-mercado").textContent = stockMercado.toLocaleString("es-CO");
  document.getElementById("disp-material").textContent = stockMaterial.toLocaleString("es-CO");
  document.getElementById("disp-kit").textContent = stockKit.toLocaleString("es-CO");
  document.getElementById("disp-entregado-mercado").textContent = unidadesEntregadasMercado.toLocaleString("es-CO");
  document.getElementById("disp-entregado-material").textContent = unidadesEntregadasMaterial.toLocaleString("es-CO");
  document.getElementById("disp-entregado-kit").textContent = unidadesEntregadasKit.toLocaleString("es-CO");

  // ---------- Tabla de concordancia ----------
  const filasConcordancia = [
    { etiqueta: "Familias", importado: resumen ? num(resumen.familias) : null, calculado: totalDamnificados },
    { etiqueta: "Personas", importado: resumen ? num(resumen.personas) : null, calculado: totalHabitantes },
    { etiqueta: "Viviendas destruidas", importado: resumen ? num(resumen.viviendasDestruidas) : null, calculado: totalColapsadas },
    { etiqueta: "Viviendas averiadas", importado: resumen ? num(resumen.viviendasAveriadas) : null, calculado: totalAveriadas },
  ];
  document.getElementById("tabla-concordancia").innerHTML = filasConcordancia.map((f) => {
    if (f.importado === null) {
      return `<tr><td>${escapeHtml(f.etiqueta)}</td><td>—</td><td>${f.calculado.toLocaleString("es-CO")}</td><td>—</td></tr>`;
    }
    const diferencia = f.importado - f.calculado;
    const claseDif = diferencia === 0 ? "diff-ok" : "diff-warn";
    const textoDif = diferencia === 0 ? "Coincide" : (diferencia > 0 ? `+${diferencia}` : String(diferencia));
    return `
      <tr>
        <td>${escapeHtml(f.etiqueta)}</td>
        <td>${f.importado.toLocaleString("es-CO")}</td>
        <td>${f.calculado.toLocaleString("es-CO")}</td>
        <td class="${claseDif}">${textoDif}</td>
      </tr>
    `;
  }).join("");

  // ---------- Gráficos ----------
  if (typeof Chart === "undefined") return; // por si el CDN todavía no cargó

  const dataViviendas = resumen
    ? [num(resumen.viviendasHabitables), num(resumen.viviendasNoHabitables), num(resumen.viviendasDestruidas), num(resumen.viviendasAveriadas)]
    : [0, 0, 0, 0];
  if (chartViviendas) chartViviendas.destroy();
  chartViviendas = new Chart(document.getElementById("chart-viviendas"), {
    type: "bar",
    data: {
      labels: ["Habitables", "No habitables", "Destruidas", "Averiadas"],
      datasets: [{ data: dataViviendas, backgroundColor: ["#1F4B4A", "#D98E3B", "#B23A34", "#5B6664"] }],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
    },
  });

  if (chartEntregas) chartEntregas.destroy();
  chartEntregas = new Chart(document.getElementById("chart-entregas"), {
    type: "doughnut",
    data: {
      labels: ["Mercado", "Material", "Kit de aseo"],
      datasets: [{ data: [entregasMercado, entregasMaterial, entregasKit], backgroundColor: ["#1F4B4A", "#D98E3B", "#5B6664"] }],
    },
    options: { responsive: true, maintainAspectRatio: false },
  });

  if (chartInventario) chartInventario.destroy();
  chartInventario = new Chart(document.getElementById("chart-inventario"), {
    type: "bar",
    data: {
      labels: ["Mercado", "Material", "Kit de aseo"],
      datasets: [{ data: [stockMercado, stockMaterial, stockKit], backgroundColor: ["#1F4B4A", "#D98E3B", "#5B6664"] }],
    },
    options: {
      responsive: true, maintainAspectRatio: false, indexAxis: "y",
      plugins: { legend: { display: false } },
      scales: { x: { beginAtZero: true, ticks: { precision: 0 } } },
    },
  });
}

// ============================================================
// IMPORTAR RESUMEN GENERAL DESDE EXCEL
// ============================================================
const btnImportarResumen = document.getElementById("btn-importar-resumen");
const inputExcelResumen = document.getElementById("input-excel-resumen");

btnImportarResumen.addEventListener("click", () => inputExcelResumen.click());

const MAPA_COLUMNAS_RESUMEN = {
  familias: ["familias"],
  personas: ["personas"],
  viviendasHabitables: ["viviendas habitables"],
  viviendasNoHabitables: ["viviendas no habitables"],
  viviendasDestruidas: ["viviendas destruidas"],
  viviendasAveriadas: ["viviendas averiadas"],
};

inputExcelResumen.addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const buffer = await file.arrayBuffer();
    const libro = XLSX.read(buffer, { type: "array" });
    const hoja = libro.Sheets[libro.SheetNames[0]];
    const filas = XLSX.utils.sheet_to_json(hoja, { defval: "" });

    if (filas.length === 0) {
      mostrarToast("El archivo no tiene filas de datos.", true);
      return;
    }

    // Si hay varias filas (por ejemplo una por vereda), se suman todas para el total general.
    const totales = { familias: 0, personas: 0, viviendasHabitables: 0, viviendasNoHabitables: 0, viviendasDestruidas: 0, viviendasAveriadas: 0 };
    filas.forEach((fila) => {
      for (const campo of Object.keys(MAPA_COLUMNAS_RESUMEN)) {
        totales[campo] += Number(buscarColumna(fila, MAPA_COLUMNAS_RESUMEN[campo])) || 0;
      }
    });

    if (!confirm(`Se va a reemplazar el resumen general con:\n\nFamilias: ${totales.familias}\nPersonas: ${totales.personas}\nViviendas habitables: ${totales.viviendasHabitables}\nViviendas no habitables: ${totales.viviendasNoHabitables}\nViviendas destruidas: ${totales.viviendasDestruidas}\nViviendas averiadas: ${totales.viviendasAveriadas}\n\n¿Continuar?`)) {
      inputExcelResumen.value = "";
      return;
    }

    await setDoc(doc(db, "resumen", "general"), {
      ...totales,
      actualizadoEn: serverTimestamp(),
      actualizadoPor: auth.currentUser.email,
    });

    registrarAuditoria("Importó resumen general", JSON.stringify(totales));
    mostrarToast("Resumen general actualizado.");
  } catch (err) {
    console.error(err);
    mostrarToast("No se pudo leer el archivo. Verifica que sea un Excel o CSV válido.", true);
  } finally {
    inputExcelResumen.value = "";
  }
});

// ============================================================
// IMPORTAR DAMNIFICADOS DESDE EXCEL
// ============================================================
const btnImportar = document.getElementById("btn-importar-excel");
const inputExcel = document.getElementById("input-excel");

btnImportar.addEventListener("click", () => inputExcel.click());

// Cada dato reconoce varios posibles nombres de columna (sin importar tildes/mayúsculas).
const MAPA_COLUMNAS = {
  nombre: ["nombre y apellidos completos", "nombre completo", "nombre"],
  cedula: ["cedula ciudadania", "cedula", "cédula", "cc"],
  telefono: ["telefono", "teléfono", "celular"],
  vereda: ["vereda"],
  direccion: ["direccion", "dirección", "albergue"],
  rud: ["r.u.d", "rud"],
  categoriaRufe: ["formato de rufe", "categoria según rufe", "categoria rufe"],
  formatoIngenieros: ["formato ingenieros"],
  tipoBien: ["tipo de bien"],
  tenenciaVivienda: ["tenencia vivienda", "propia", "arrendada", "no informe", "no informa"],
  habitantes: ["habitantes"],
  adultos: ["adultos"],
  menores: ["menores"],
  edad: ["edad"],
  enfermedadesBase: ["enfermedades de base"],
  afectacionServicios: ["afectacion en servicios", "afectación en servicios"],
  viviendaAveriadaTecho: ["techo"],
  viviendaAveriadaPared: ["pared"],
  viviendaAveriadaPisos: ["pisos"],
  viviendaAveriadaOtro: ["otro"],
  formatoDesalojoFirmado: ["formato de desalojo", "firmado"],
  desalojados: ["desalojados"],
  viviendaAfectadaEstructural: ["viviendas afectadas estructuralmente", "vivienda afectada estructuralmente"],
  viviendaColapsada: ["viviendas colapsadas", "vivienda colapsada"],
  edificacionAveriada: ["edificaciones averiadas", "edificacion averiada"],
  edificacionAfectadaEstructural: ["edificaciones afectadas estructuralmente", "edificacion afectada estructuralmente"],
  edificacionColapsada: ["edificaciones colapsadas", "edificacion colapsada"],
  infraestructuraVialAfectada: ["infraestructural víal afectada", "infraestructura vial afectada"],
};

const CAMPOS_TEXTO = ["nombre", "cedula", "telefono", "vereda", "direccion", "rud", "categoriaRufe", "formatoIngenieros", "tipoBien", "tenenciaVivienda", "edad", "enfermedadesBase", "afectacionServicios", "viviendaAveriadaOtro"];
const CAMPOS_NUMERO = ["habitantes", "adultos", "menores"];
const CAMPOS_SINO = ["viviendaAveriadaTecho", "viviendaAveriadaPared", "viviendaAveriadaPisos", "formatoDesalojoFirmado", "desalojados", "viviendaAfectadaEstructural", "viviendaColapsada", "edificacionAveriada", "edificacionAfectadaEstructural", "edificacionColapsada", "infraestructuraVialAfectada"];

inputExcel.addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const buffer = await file.arrayBuffer();
    const libro = XLSX.read(buffer, { type: "array" });
    const hoja = libro.Sheets[libro.SheetNames[0]];
    const filas = XLSX.utils.sheet_to_json(hoja, { defval: "" });

    if (filas.length === 0) {
      mostrarToast("El archivo no tiene filas de datos.", true);
      return;
    }

    const registros = filas.map((fila) => {
      const registro = {};
      for (const campo of CAMPOS_TEXTO) {
        registro[campo] = String(buscarColumna(fila, MAPA_COLUMNAS[campo])).trim();
      }
      for (const campo of CAMPOS_NUMERO) {
        registro[campo] = Number(buscarColumna(fila, MAPA_COLUMNAS[campo])) || 0;
      }
      for (const campo of CAMPOS_SINO) {
        registro[campo] = esAfirmativo(buscarColumna(fila, MAPA_COLUMNAS[campo]));
      }
      registro.personas = registro.habitantes || 1;
      return registro;
    }).filter((r) => r.nombre && r.cedula);

    const omitidos = filas.length - registros.length;

    if (registros.length === 0) {
      mostrarToast("Ninguna fila tiene nombre y cédula válidos.", true);
      return;
    }

    // Se omiten las filas cuya cédula o RUD ya existe (en la app o repetida dentro del mismo archivo).
    const cedulasVistas = new Set(damnificados.map((d) => cedulaNormalizada(d.cedula)).filter(Boolean));
    const rudsVistos = new Set(damnificados.map((d) => numeroRud(d.rud)).filter((n) => n !== null));
    const nuevos = [];
    const duplicados = [];
    registros.forEach((r) => {
      const c = cedulaNormalizada(r.cedula);
      const ru = numeroRud(r.rud);
      if ((c && cedulasVistas.has(c)) || (ru !== null && rudsVistos.has(ru))) { duplicados.push(r); return; }
      if (c) cedulasVistas.add(c);
      if (ru !== null) rudsVistos.add(ru);
      nuevos.push(r);
    });

    if (nuevos.length === 0) {
      mostrarToast(`Las ${registros.length} filas ya existen (cédula o RUD repetidos). No se importó nada.`, true);
      return;
    }
    const listaDup = duplicados.slice(0, 8).map((r) => `• ${r.nombre} (CC ${r.cedula}, RUD ${r.rud || "—"})`).join("\n");
    if (!confirm(
      `Se van a importar ${nuevos.length} damnificados nuevos${omitidos ? ` (${omitidos} filas sin nombre o cédula se omiten)` : ""}.\n` +
      (duplicados.length ? `\nSe OMITEN ${duplicados.length} por cédula o RUD ya existente:\n${listaDup}${duplicados.length > 8 ? `\n… y ${duplicados.length - 8} más.` : ""}\n` : "") +
      `\n¿Continuar?`)) {
      inputExcel.value = "";
      return;
    }

    const LOTE = 400; // Firestore permite máximo 500 operaciones por lote
    for (let i = 0; i < nuevos.length; i += LOTE) {
      const batch = writeBatch(db);
      nuevos.slice(i, i + LOTE).forEach((r) => {
        const ref = doc(collection(db, "damnificados"));
        batch.set(ref, {
          ...r,
          fechaRegistro: serverTimestamp(),
          registradoPor: auth.currentUser.email,
        });
      });
      await batch.commit();
    }

    registrarAuditoria("Importó damnificados", `${nuevos.length} nuevos, ${duplicados.length} omitidos por duplicado`);
    mostrarToast(`${nuevos.length} damnificados importados${duplicados.length ? `, ${duplicados.length} omitidos por duplicados` : ""}.`);
  } catch (err) {
    console.error(err);
    mostrarToast("No se pudo leer el archivo. Verifica que sea un Excel o CSV válido.", true);
  } finally {
    inputExcel.value = "";
  }
});


// ============================================================
// DUPLICADOS (panel solo para admin)
// ============================================================
function renderDuplicadosSiActivo() {
  if (document.getElementById("panel-duplicados")?.classList.contains("is-active")) renderDuplicados();
}

function renderDuplicados() {
  const cont = document.getElementById("duplicados-resultado");
  if (!cont || rolActual !== "admin") return;
  const grupos = [];

  const agrupar = (lista, clave) => {
    const m = new Map();
    lista.forEach((d) => { const k = clave(d); if (k !== "" && k !== null) m.set(k, [...(m.get(k) || []), d]); });
    return [...m.entries()].filter(([, v]) => v.length > 1);
  };
  const itemDam = (d) => ({ etiqueta: `Damnificado: ${d.nombre} — CC ${d.cedula}, RUD ${d.rud}`, tipo: "dam", id: d.id });
  const itemSin = (p) => ({ etiqueta: `Sin RUD: ${p.nombre} — CC ${p.cedula || "—"}`, tipo: "sin", id: p.id });

  agrupar(damnificados, (d) => cedulaNormalizada(d.cedula))
    .forEach(([k, v]) => grupos.push({ titulo: `Cédula repetida entre damnificados: ${k}`, items: v.map(itemDam) }));
  agrupar(damnificados, (d) => numeroRud(d.rud))
    .forEach(([k, v]) => grupos.push({ titulo: `RUD repetido entre damnificados: ${k}`, items: v.map(itemDam) }));
  agrupar(personasSinRud, (p) => cedulaNormalizada(p.cedula))
    .forEach(([k, v]) => grupos.push({ titulo: `Cédula repetida en Personas sin RUD: ${k}`, items: v.map(itemSin) }));

  const damPorCed = new Map(damnificados.map((d) => [cedulaNormalizada(d.cedula), d]));
  personasSinRud.forEach((p) => {
    const d = damPorCed.get(cedulaNormalizada(p.cedula));
    if (cedulaNormalizada(p.cedula) && d) {
      grupos.push({ titulo: `Está como "Sin RUD" pero ya es damnificado: ${p.cedula}`, items: [itemSin(p), itemDam(d)] });
    }
  });
  familiares.forEach((f) => {
    const c = cedulaNormalizada(f.numeroDocumento);
    const d = c && damPorCed.get(c);
    if (d && numeroRud(d.rud) !== f.formularioNum) {
      grupos.push({ titulo: `Integrante del formulario ${f.formulario} con la cédula de otro damnificado: ${c}`,
        items: [{ etiqueta: `Núcleo: ${f.nombreCompleto} (formulario ${f.formulario})`, tipo: "fam", id: f.id }, itemDam(d)] });
    }
  });

  if (grupos.length === 0) {
    cont.innerHTML = `<p class="empty-state">No se encontraron cédulas ni RUD repetidos. 🎉</p>`;
    return;
  }
  cont.innerHTML = `<p class="panel-hint">${grupos.length} posible(s) duplicado(s) encontrados.</p>` + grupos.map((g) => `
    <div class="dup-grupo">
      <h4>${escapeHtml(g.titulo)}</h4>
      <ul>${g.items.map((it) => `<li>${escapeHtml(it.etiqueta)}
        ${it.tipo === "dam" ? `<button class="btn btn-ghost btn-small" data-dup-editar="${it.id}">Abrir / editar</button>` : ""}
        ${it.tipo === "sin" ? `<button class="btn btn-ghost btn-small" data-dup-eliminar-sin="${it.id}">Eliminar</button>` : ""}
      </li>`).join("")}</ul>
    </div>`).join("");
  cont.querySelectorAll("[data-dup-editar]").forEach((b) => b.addEventListener("click", () => abrirEdicionDamnificado(b.dataset.dupEditar)));
  cont.querySelectorAll("[data-dup-eliminar-sin]").forEach((b) => b.addEventListener("click", () => eliminarSinRud(b.dataset.dupEliminarSin)));
}

// ============================================================
// ESCÁNER DE CÉDULA (experimental)
// ============================================================
function conectarEscaner(botonId, inputId) {
  const btn = document.getElementById(botonId);
  const input = document.getElementById(inputId);
  if (!btn || !input) return;
  btn.addEventListener("click", () => abrirEscaner((numero) => {
    input.value = numero;
    input.dispatchEvent(new Event("input"));
  }));
}
conectarEscaner("btn-escanear-salida", "salida-buscar-damnificado");
conectarEscaner("btn-escanear-damnificado", "buscar-damnificado");
conectarEscaner("btn-escanear-reporte", "buscar-reporte");

// ============================================================
// SIN CONEXIÓN + APP INSTALABLE (PWA)
// ============================================================
function actualizarBannerConexion() {
  document.getElementById("banner-offline").hidden = navigator.onLine;
}
window.addEventListener("online", actualizarBannerConexion);
window.addEventListener("offline", actualizarBannerConexion);
actualizarBannerConexion();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch((err) => console.warn("Service worker no registrado:", err));
}

// ============================================================
// MÓDULOS ADICIONALES
// ============================================================
const esAdmin = () => rolActual === "admin";
initAuditoria({ mostrarToast, esAdmin });
initReiniciar({ mostrarToast });
initImportadorConsolidado({ mostrarToast, estado: () => ({ damnificados }) });
initUsuarios({ mostrarToast, esAdmin });
initInformes({
  estado: () => ({ damnificados, inventario, movimientos, familiares, resumen }),
  contarEntregas, formatEntregadoA, esAdmin,
});
