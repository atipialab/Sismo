// Utilidades puras (sin acceso a Firebase ni al DOM de la app).

export function formatearFecha(ts) {
  if (!ts || !ts.seconds) return "Justo ahora";
  return new Date(ts.seconds * 1000).toLocaleString("es-CO", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit"
  });
}

export function formatearSoloFecha(ts) {
  if (!ts || !ts.seconds) return "Hoy";
  return new Date(ts.seconds * 1000).toLocaleDateString("es-CO", { day: "2-digit", month: "2-digit", year: "numeric" });
}

// Fecha efectiva de un movimiento: la fecha real de la entrega si se indicó, si no la de registro.
export function fechaMov(m) {
  return m.fechaEntrega || m.fecha;
}

export function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

export function etiquetaCategoria(cat) {
  return { mercado: "Mercado", material: "Material", kit: "Kit de aseo" }[cat] || cat;
}

export function etiquetaTipoMov(tipo) {
  return { entrada: "Entrada", salida: "Salida", ajuste: "Ajuste" }[tipo] || tipo;
}

export function normalizarTexto(s) {
  return String(s ?? "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/_/g, " ")
    .trim()
    .toLowerCase();
}

export function buscarColumna(fila, opciones) {
  const claves = Object.keys(fila);
  const opcionesNormalizadas = opciones.map(normalizarTexto);
  for (let i = 0; i < opcionesNormalizadas.length; i++) {
    const encontrada = claves.find((k) => normalizarTexto(k) === opcionesNormalizadas[i]);
    if (encontrada) return fila[encontrada];
  }
  return "";
}

export function esAfirmativo(valor) {
  const v = String(valor ?? "").trim().toLowerCase();
  return ["si", "sí", "x", "1", "true", "verdadero"].includes(v);
}

export function numeroRud(valor) {
  const digitos = String(valor ?? "").replace(/\D/g, "");
  return digitos ? parseInt(digitos, 10) : null;
}

// Cédula comparable: solo dígitos y sin ceros a la izquierda.
export function cedulaNormalizada(valor) {
  const d = String(valor ?? "").replace(/\D/g, "").replace(/^0+/, "");
  return d || "";
}

export function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// "2026-08-15" -> Date a mediodía local (evita corrimientos de zona horaria)
export function fechaDesdeInput(valor) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(valor || "").trim());
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}
