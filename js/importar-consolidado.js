// Importador de la base consolidada (Excel con hoja "Damnificados": una fila por persona).
// - Filas con RUD = cabeza de hogar -> damnificado. Las filas siguientes sin RUD = su núcleo familiar.
// - Hoja "Eliminados": esas personas se excluyen.  Hoja "Añadidos": se suman al núcleo si no están ya.
// - Las columnas de ayudas se guardan como datos de la persona (no crean movimientos ni tocan el stock).
import {
  db, auth, collection, doc, writeBatch, setDoc, serverTimestamp
} from "./firebase.js";
import { buscarColumna, normalizarTexto, cedulaNormalizada, num } from "./utils.js";
import { registrarAuditoria } from "./auditoria.js";

const AYUDAS = {
  mercados: ["mercados"],
  mercadosPorFamilia: ["mercados por familia"],
  kitCruzRoja: ["kit cruz roja"],
  materiales: ["materiales"],
  visitasFase1: ["visitas fase 1"],
  casasGobernacion: ["casas gobernacion"],
  techosGobernacion: ["techos gobernacion"],
  kitOIM: ["kit oim"],
  casasDelAlma: ["casas del alma"],
  apoyoNacion: ["apoyo nacion"],
  arriendoMunicipio: ["arriendo municipio"],
  arriendoGobernacion: ["arriendo gobernacion"],
};

const txt = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

function fechaISO(v) {
  if (!v) return "";
  if (v instanceof Date && !isNaN(v)) return new Date(v.getTime() + 12 * 3600e3).toISOString().slice(0, 10);
  return txt(v);
}

function edadDe(fila, fechaNac) {
  const e = Number(fila.edad);
  if (Number.isFinite(e) && e >= 0 && e < 120 && fila.edad !== "") return e;
  if (fechaNac && /^\d{4}-\d{2}-\d{2}$/.test(fechaNac)) {
    const n = new Date(fechaNac + "T12:00:00");
    const hoy = new Date();
    let a = hoy.getFullYear() - n.getFullYear();
    if (hoy < new Date(hoy.getFullYear(), n.getMonth(), n.getDate())) a--;
    return a;
  }
  return null;
}

function estadoNormalizado(v) {
  const t = normalizarTexto(v);
  if (t.startsWith("destruid")) return "Destruida";
  if (t.startsWith("no habitable")) return "No habitable";
  if (t.startsWith("averiad")) return "Averiada";
  if (t.startsWith("habitable")) return "Habitable";
  return "No informa";
}

function tenenciaNormalizada(v) {
  const t = normalizarTexto(v);
  if (t.startsWith("propiet")) return "Propia";
  if (t.startsWith("arrendat")) return "Arrendada";
  if (t.startsWith("ocupante")) return "Ocupante";
  return "No informa";
}

function leerPersona(f) {
  const primerNombre = txt(buscarColumna(f, ["primer nombre"]));
  const segundoNombre = txt(buscarColumna(f, ["segundo nombre"]));
  const primerApellido = txt(buscarColumna(f, ["primer apellido"]));
  const segundoApellido = txt(buscarColumna(f, ["segundo apellido"]));
  const fechaNacimiento = fechaISO(buscarColumna(f, ["fecha nacimiento"]));
  const ayudas = {};
  for (const [k, cols] of Object.entries(AYUDAS)) {
    const n = num(buscarColumna(f, cols));
    if (n) ayudas[k] = n;
  }
  const crudo = {
    edad: buscarColumna(f, ["edad"]),
  };
  const rudCelda = buscarColumna(f, ["rud"]);
  return {
    rudCelda: rudCelda === "" || rudCelda === null ? null : String(rudCelda).replace(/\D/g, "") || null,
    numFamilia: String(buscarColumna(f, ["numero de familia"]) ?? "").replace(/\D/g, "") || null,
    primerNombre, segundoNombre, primerApellido, segundoApellido,
    nombreCompleto: [primerNombre, segundoNombre, primerApellido, segundoApellido].filter(Boolean).join(" "),
    parentesco: txt(buscarColumna(f, ["parentesco"])),
    tipoDocumento: txt(buscarColumna(f, ["documento"])),
    numeroDocumento: String(buscarColumna(f, ["numero documento"]) ?? "").replace(/\.0$/, "").trim(),
    fechaNacimiento,
    edad: edadDe(crudo, fechaNacimiento),
    etnia: txt(buscarColumna(f, ["etnia"])),
    telefono: String(buscarColumna(f, ["telefono"]) ?? "").replace(/\.0$/, "").trim(),
    tenencia: tenenciaNormalizada(buscarColumna(f, ["tenencia"])),
    estado: estadoNormalizado(buscarColumna(f, ["estado"])),
    demolicion: txt(buscarColumna(f, ["demolicion"])),
    vereda: txt(buscarColumna(f, ["barrio/vereda"])).toUpperCase(),
    sisben: txt(buscarColumna(f, ["sisben"])),
    observacionSisben: txt(buscarColumna(f, ["observacion sisben"])),
    ayudas,
  };
}

function sumarAyudas(lista) {
  const t = {};
  lista.forEach((p) => Object.entries(p.ayudas).forEach(([k, v]) => { t[k] = (t[k] || 0) + v; }));
  return t;
}

// Analiza el libro y devuelve el plan (sin escribir nada).
export function planificarImportacion(libro, { cedulasExistentes = new Set(), rudsExistentes = new Set() } = {}) {
  const hoja = libro.Sheets["Damnificados"] || libro.Sheets[libro.SheetNames.find((n) => normalizarTexto(n).startsWith("damnificados"))];
  if (!hoja) throw new Error("NO_HOJA_DAMNIFICADOS");
  const filas = XLSX.utils.sheet_to_json(hoja, { defval: "", cellDates: true });

  const personas = filas.map(leerPersona).filter((p) => p.nombreCompleto);

  // Eliminados: por número de documento
  const excluidos = new Set();
  const hojaElim = libro.Sheets[libro.SheetNames.find((n) => normalizarTexto(n) === "eliminados")];
  let totalEliminados = 0;
  if (hojaElim) {
    XLSX.utils.sheet_to_json(hojaElim, { defval: "" }).forEach((f) => {
      const c = cedulaNormalizada(buscarColumna(f, ["numero documento"]));
      if (c) { excluidos.add(c); totalEliminados++; }
    });
  }

  // Agrupar por RUD: cada fila con RUD abre/continúa un hogar; las demás pertenecen al RUD vigente.
  const hogares = new Map(); // rud -> personas[]
  let vigente = null;
  const rudsRepetidos = new Set();
  personas.forEach((p) => {
    const rud = p.rudCelda || vigente || p.numFamilia;
    if (!rud) return;
    if (p.rudCelda) {
      if (hogares.has(p.rudCelda)) rudsRepetidos.add(p.rudCelda);
      vigente = p.rudCelda;
    }
    p.rud = rud;
    if (!hogares.has(rud)) hogares.set(rud, []);
    hogares.get(rud).push(p);
  });

  // Añadidos
  const hojaAnad = libro.Sheets[libro.SheetNames.find((n) => normalizarTexto(n) === "anadidos")];
  const cedulasEnBase = new Set(personas.map((p) => cedulaNormalizada(p.numeroDocumento)).filter(Boolean));
  let anadidosNuevos = 0, anadidosYaEstaban = 0, anadidosSinHogar = 0;
  if (hojaAnad) {
    XLSX.utils.sheet_to_json(hojaAnad, { defval: "" }).forEach((f) => {
      const p = leerPersona(f);
      const rud = String(buscarColumna(f, ["numero"]) ?? "").replace(/\D/g, "");
      if (!p.nombreCompleto) return;
      const c = cedulaNormalizada(p.numeroDocumento);
      if (c && cedulasEnBase.has(c)) { anadidosYaEstaban++; return; }
      if (!rud || !hogares.has(rud)) { anadidosSinHogar++; return; }
      p.rud = rud; p.parentesco = p.parentesco || "Añadido";
      hogares.get(rud).push(p);
      if (c) cedulasEnBase.add(c);
      anadidosNuevos++;
    });
  }

  // Aplicar exclusiones, elegir jefe y construir resultado
  const resultado = [];
  let excluidosEnPrincipal = 0, jefesReasignados = 0, hogaresSinNadie = 0, duplicadosEnBase = 0;
  const detalleReasignados = [];
  for (const [rud, miembrosTodos] of hogares) {
    const miembros = miembrosTodos.filter((p) => {
      const c = cedulaNormalizada(p.numeroDocumento);
      if (c && excluidos.has(c)) { excluidosEnPrincipal++; return false; }
      return true;
    });
    if (miembros.length === 0) { hogaresSinNadie++; continue; }
    // El jefe es la fila que trae el RUD (la que abre el hogar), aunque su parentesco diga otra cosa.
    let jefe = miembros.find((p) => p.rudCelda);
    let reasignado = false;
    if (!jefe) {
      jefe = miembros.find((p) => (p.edad ?? 18) >= 18) || miembros[0];
      reasignado = true; jefesReasignados++;
      detalleReasignados.push(`RUD ${rud}: ${jefe.nombreCompleto}`);
    }
    const cJefe = cedulaNormalizada(jefe.numeroDocumento);
    if ((cJefe && cedulasExistentes.has(cJefe)) || rudsExistentes.has(rud)) { duplicadosEnBase++; continue; }
    resultado.push({ rud, jefe, reasignado, miembros, familiares: miembros.filter((p) => p !== jefe) });
  }

  const conteoEstado = {};
  resultado.forEach((h) => { conteoEstado[h.jefe.estado] = (conteoEstado[h.jefe.estado] || 0) + 1; });

  return {
    hogares: resultado,
    resumen: {
      filasLeidas: personas.length, hogares: resultado.length,
      personas: resultado.reduce((a, h) => a + h.miembros.length, 0),
      familiares: resultado.reduce((a, h) => a + h.familiares.length, 0),
      totalEliminados, excluidosEnPrincipal, jefesReasignados, detalleReasignados,
      hogaresSinNadie, duplicadosEnBase, anadidosNuevos, anadidosYaEstaban, anadidosSinHogar,
      rudsRepetidos: [...rudsRepetidos], conteoEstado,
    },
  };
}

export function documentoDamnificado(h) {
  const j = h.jefe;
  const edades = h.miembros.map((p) => p.edad);
  const menores = edades.filter((e) => e !== null && e < 18).length;
  const damn = {
    nombre: j.nombreCompleto,
    cedula: cedulaNormalizada(j.numeroDocumento) ? j.numeroDocumento : `SIN-DOC-${h.rud}`,
    tipoDocumento: j.tipoDocumento,
    rud: String(h.rud),
    telefono: j.telefono || (h.miembros.find((p) => p.telefono) || {}).telefono || "",
    vereda: j.vereda,
    direccion: "",
    categoriaRufe: "", formatoIngenieros: "", tipoBien: "",
    tenenciaVivienda: j.tenencia,
    estadoVivienda: j.estado,
    demolicion: j.demolicion,
    habitantes: h.miembros.length,
    adultos: h.miembros.length - menores,
    menores,
    personas: h.miembros.length,
    edad: j.edad === null ? "" : String(j.edad),
    fechaNacimiento: j.fechaNacimiento,
    etnia: j.etnia,
    sisben: j.sisben,
    observacionSisben: j.observacionSisben,
    enfermedadesBase: "", afectacionServicios: "",
    viviendaAveriadaTecho: false, viviendaAveriadaPared: false, viviendaAveriadaPisos: false, viviendaAveriadaOtro: "",
    viviendaAfectadaEstructural: j.estado === "No habitable",
    viviendaColapsada: j.estado === "Destruida",
    formatoDesalojoFirmado: false, desalojados: false,
    edificacionAveriada: false, edificacionAfectadaEstructural: false, edificacionColapsada: false,
    infraestructuraVialAfectada: false,
    ayudas: j.ayudas,
    ayudasHogar: sumarAyudas(h.miembros),
    jefeReasignado: h.reasignado,
    origen: "consolidado",
  };
  return damn;
}

export function documentoFamiliar(h, p) {
  return {
    formulario: String(h.rud), formularioNum: parseInt(h.rud, 10),
    primerNombre: p.primerNombre, segundoNombre: p.segundoNombre,
    primerApellido: p.primerApellido, segundoApellido: p.segundoApellido,
    nombreCompleto: p.nombreCompleto, parentesco: p.parentesco,
    tipoDocumento: p.tipoDocumento, numeroDocumento: p.numeroDocumento,
    telefono: p.telefono, edad: p.edad === null ? "" : p.edad, fechaNacimiento: p.fechaNacimiento,
    etnia: p.etnia, ayudas: p.ayudas, origen: "consolidado",
  };
}

export function initImportadorConsolidado({ mostrarToast, estado }) {
  const btn = document.getElementById("btn-importar-consolidado");
  const input = document.getElementById("input-excel-consolidado");
  btn.addEventListener("click", () => input.click());

  input.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const { damnificados } = estado();
      const libro = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
      const plan = planificarImportacion(libro, {
        cedulasExistentes: new Set(damnificados.map((d) => cedulaNormalizada(d.cedula)).filter(Boolean)),
        rudsExistentes: new Set(damnificados.map((d) => String(d.rud).replace(/\D/g, "").replace(/^0+/, "")).filter(Boolean)),
      });
      const r = plan.resumen;
      if (r.hogares === 0) {
        mostrarToast("No se encontró ningún hogar para importar.", true);
        return;
      }
      const estados = Object.entries(r.conteoEstado).map(([k, v]) => `${k}: ${v}`).join(", ");
      const msg =
        `Base consolidada — resumen de lo que se va a cargar:\n\n` +
        `• Hogares (damnificados): ${r.hogares}\n` +
        `• Personas en total: ${r.personas} (núcleo familiar: ${r.familiares})\n` +
        `• Estado de vivienda → ${estados}\n\n` +
        `Excluidas por la hoja "Eliminados": ${r.excluidosEnPrincipal} (la hoja lista ${r.totalEliminados})\n` +
        (r.jefesReasignados ? `Hogares cuyo jefe estaba en Eliminados: ${r.jefesReasignados} (se toma como jefe al primer adulto restante)\n` : "") +
        (r.hogaresSinNadie ? `Hogares omitidos por quedar sin personas: ${r.hogaresSinNadie}\n` : "") +
        `Hoja "Añadidos": ${r.anadidosNuevos} nuevos, ${r.anadidosYaEstaban} ya estaban en la hoja principal, ${r.anadidosSinHogar} sin hogar\n` +
        (r.rudsRepetidos.length ? `RUD con dos cabezas de hogar (se unen en un solo hogar): ${r.rudsRepetidos.join(", ")}\n` : "") +
        (r.duplicadosEnBase ? `Omitidos por ya existir en la app: ${r.duplicadosEnBase}\n` : "") +
        (damnificados.length ? `\nOJO: la app ya tiene ${damnificados.length} damnificados. Para empezar de cero usa antes "Reiniciar datos".\n` : "") +
        `\nLas ayudas (mercados, materiales, kits…) se guardan como datos de la persona; no se crean entregas ni se toca el inventario.\n\n¿Continuar?`;
      if (!confirm(msg)) return;

      mostrarToast("Importando, esto puede tardar un minuto…");
      const LOTE = 400;
      const operaciones = [];
      plan.hogares.forEach((h) => {
        operaciones.push({ col: "damnificados", datos: { ...documentoDamnificado(h), fechaRegistro: serverTimestamp(), registradoPor: auth.currentUser.email } });
        h.familiares.forEach((p) => {
          operaciones.push({ col: "familiares", datos: { ...documentoFamiliar(h, p), fechaImportacion: serverTimestamp(), registradoPor: auth.currentUser.email } });
        });
      });
      for (let i = 0; i < operaciones.length; i += LOTE) {
        const batch = writeBatch(db);
        operaciones.slice(i, i + LOTE).forEach((op) => batch.set(doc(collection(db, op.col)), op.datos));
        await batch.commit();
      }

      if (confirm("¿Actualizar también el Resumen general del dashboard con estos totales?\n\n" +
        `Familias: ${r.hogares} · Personas: ${r.personas}\n` +
        `Habitables: ${r.conteoEstado["Habitable"] || 0} · No habitables: ${r.conteoEstado["No habitable"] || 0} · ` +
        `Destruidas: ${r.conteoEstado["Destruida"] || 0} · Averiadas: ${r.conteoEstado["Averiada"] || 0}`)) {
        await setDoc(doc(db, "resumen", "general"), {
          familias: r.hogares, personas: r.personas,
          viviendasHabitables: r.conteoEstado["Habitable"] || 0,
          viviendasNoHabitables: r.conteoEstado["No habitable"] || 0,
          viviendasDestruidas: r.conteoEstado["Destruida"] || 0,
          viviendasAveriadas: r.conteoEstado["Averiada"] || 0,
          actualizadoEn: serverTimestamp(), actualizadoPor: auth.currentUser.email,
        });
      }

      await registrarAuditoria("Importó base consolidada",
        `${r.hogares} hogares, ${r.familiares} integrantes de núcleo familiar. Excluidos por Eliminados: ${r.excluidosEnPrincipal}. Jefes reasignados: ${r.jefesReasignados}.`);
      mostrarToast(`Importados ${r.hogares} hogares y ${r.familiares} integrantes de núcleo familiar.`);
    } catch (err) {
      console.error(err);
      mostrarToast(err.message === "NO_HOJA_DAMNIFICADOS"
        ? 'El archivo no tiene una hoja llamada "Damnificados".'
        : "No se pudo importar el archivo. Revisa que sea el Excel consolidado.", true);
    } finally {
      input.value = "";
    }
  });
}
