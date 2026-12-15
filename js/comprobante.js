// Comprobante de entrega en PDF, con espacio para firma de quien recibe.
import { escapeHtml, etiquetaCategoria, formatearSoloFecha, fechaMov } from "./utils.js";

async function logoDataUrl() {
  try {
    const resp = await fetch("img/logo-alcaldia.png");
    const blob = await resp.blob();
    return await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = rej;
      r.readAsDataURL(blob);
    });
  } catch { return null; }
}

// movs: movimientos de salida que pertenecen a una misma entrega
export async function generarComprobante(movs, { hogar } = {}) {
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  const m0 = movs[0];
  const numero = (m0.entregaId || m0.id || "").slice(0, 8).toUpperCase();
  let y = 40;

  const logo = await logoDataUrl();
  if (logo) { try { pdf.addImage(logo, "PNG", 40, y, 48, 60); } catch { /* sin logo */ } }
  pdf.setFontSize(14);
  pdf.text("Alcaldía de San José — Caldas", 100, y + 20);
  pdf.setFontSize(11);
  pdf.text("Comprobante de entrega — Sismo del 10 de agosto", 100, y + 38);
  pdf.setFontSize(9);
  pdf.text(`N.º ${numero}`, 100, y + 54);
  y += 90;

  pdf.setFontSize(10);
  const receptor = m0.entregadoNombre || m0.damnificadoNombre || m0.personaSinRudNombre || "—";
  const doc = m0.entregadoDocumento || m0.damnificadoCedula || m0.personaSinRudCedula || "sin documento";
  const filasDatos = [
    ["Fecha de entrega", formatearSoloFecha(fechaMov(m0))],
    ["Recibe", receptor],
    ["Documento", doc],
    ["Parentesco / condición", m0.entregadoParentesco || "—"],
  ];
  if (hogar) filasDatos.push(["Hogar (RUD)", `${hogar.nombre} — RUD ${hogar.rud}`]);
  filasDatos.forEach(([k, v]) => {
    pdf.setFont(undefined, "bold"); pdf.text(`${k}:`, 40, y);
    pdf.setFont(undefined, "normal"); pdf.text(String(v), 190, y);
    y += 16;
  });
  y += 8;

  pdf.autoTable({
    startY: y,
    head: [["Categoría", "Artículo", "Cantidad"]],
    body: movs.map((m) => [etiquetaCategoria(m.categoria), m.itemNombre || "", String(m.cantidad)]),
    theme: "grid", styles: { fontSize: 10 }, headStyles: { fillColor: [31, 75, 74] },
  });
  y = pdf.lastAutoTable.finalY + 70;

  pdf.line(40, y, 260, y); pdf.line(310, y, 540, y);
  pdf.setFontSize(9);
  pdf.text("Firma de quien recibe", 40, y + 14);
  pdf.text(`C.C. ${doc}`, 40, y + 27);
  pdf.text("Entregado por", 310, y + 14);
  pdf.text(m0.responsable || "—", 310, y + 27);

  pdf.setFontSize(8);
  pdf.text("Documento generado por el sistema de registro de damnificados.", 40, 800);
  pdf.save(`comprobante-${numero || "entrega"}.pdf`);
}
