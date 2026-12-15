// Lectura de la cédula con la cámara (EXPERIMENTAL).
// Usa BarcodeDetector (Chrome en Android y algunos navegadores de escritorio) para leer el
// código PDF417 de la cédula. Si el navegador no lo soporta, avisa y se escribe a mano.
export async function abrirEscaner(alEncontrar) {
  if (!("BarcodeDetector" in window)) {
    alert("Este navegador no puede leer el código de la cédula. Usa Chrome en Android, o escribe el número a mano.");
    return;
  }
  let formatos = [];
  try { formatos = await window.BarcodeDetector.getSupportedFormats(); } catch { /* ignora */ }
  const usar = ["pdf417", "qr_code", "code_128"].filter((f) => formatos.includes(f));
  if (usar.length === 0) {
    alert("Este dispositivo no soporta la lectura de códigos de la cédula. Escribe el número a mano.");
    return;
  }

  const overlay = document.createElement("div");
  overlay.className = "escaner-overlay";
  overlay.innerHTML = `
    <div class="escaner-caja">
      <video autoplay playsinline muted></video>
      <p>Apunta al código de barras de la cédula (parte trasera).</p>
      <button type="button" class="btn btn-ghost">Cancelar</button>
    </div>`;
  document.body.appendChild(overlay);
  const video = overlay.querySelector("video");
  let flujo = null;
  let activo = true;

  function cerrar() {
    activo = false;
    if (flujo) flujo.getTracks().forEach((t) => t.stop());
    overlay.remove();
  }
  overlay.querySelector("button").addEventListener("click", cerrar);

  try {
    flujo = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    video.srcObject = flujo;
  } catch {
    cerrar();
    alert("No se pudo abrir la cámara. Revisa los permisos del navegador.");
    return;
  }

  const detector = new window.BarcodeDetector({ formats: usar });
  const ciclo = async () => {
    if (!activo) return;
    try {
      const codigos = await detector.detect(video);
      for (const c of codigos) {
        const numero = extraerNumeroCedula(c.rawValue || "");
        if (numero) {
          cerrar();
          if (confirm(`Cédula detectada: ${numero}\n\n¿Usar este número?`)) alEncontrar(numero);
          return;
        }
      }
    } catch { /* sigue intentando */ }
    setTimeout(ciclo, 300);
  };
  ciclo();
}

// El PDF417 de la cédula trae datos binarios; se busca la primera secuencia de 7 a 10 dígitos
// que no sea parte de una secuencia más larga. Siempre se pide confirmación al usuario.
export function extraerNumeroCedula(texto) {
  const limpio = String(texto).replace(/[^\x20-\x7E]/g, " ");
  const m = limpio.match(/(?<!\d)\d{7,10}(?!\d)/);
  return m ? m[0].replace(/^0+/, "") : "";
}
