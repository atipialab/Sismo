// Administración de usuarios y roles (solo admin).
// Crear un usuario usa una segunda instancia de Firebase para no cerrar la sesión del admin.
import {
  db, auth, firebaseConfig, initializeApp, getAuth, createUserWithEmailAndPassword,
  sendPasswordResetEmail, signOut, collection, doc, setDoc, deleteDoc, onSnapshot, serverTimestamp
} from "./firebase.js";
import { escapeHtml, formatearFecha } from "./utils.js";
import { registrarAuditoria } from "./auditoria.js";

const ROLES = { admin: "Administrador", inventario: "Inventario", consulta: "Solo consulta" };

export function initUsuarios({ mostrarToast, esAdmin }) {
  const tbody = document.getElementById("tabla-usuarios");
  const form = document.getElementById("form-usuario");
  let usuarios = [];
  let escuchando = false;

  function pintar() {
    if (usuarios.length === 0) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="4">No hay usuarios con rol asignado.</td></tr>`;
      return;
    }
    tbody.innerHTML = usuarios.map((u) => `
      <tr>
        <td>${escapeHtml(u.email || "(sin correo guardado)")}<br><small class="muted">${escapeHtml(u.id)}</small></td>
        <td>
          <select data-rol-de="${u.id}">
            ${Object.entries(ROLES).map(([v, t]) => `<option value="${v}" ${u.rol === v ? "selected" : ""}>${t}</option>`).join("")}
          </select>
        </td>
        <td>${u.fecha ? formatearFecha(u.fecha) : "—"}</td>
        <td>
          ${u.email ? `<button class="btn btn-ghost btn-small" data-reset="${u.id}">Restablecer clave</button>` : ""}
          ${u.id !== auth.currentUser?.uid ? `<button class="btn btn-ghost btn-small" data-quitar="${u.id}">Quitar acceso</button>` : ""}
        </td>
      </tr>`).join("");

    tbody.querySelectorAll("[data-rol-de]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        const u = usuarios.find((x) => x.id === sel.dataset.rolDe);
        if (!u) return;
        if (u.id === auth.currentUser?.uid && sel.value !== "admin" &&
            !confirm("Te vas a quitar a ti mismo el rol de administrador. ¿Seguro?")) {
          sel.value = u.rol; return;
        }
        try {
          await setDoc(doc(db, "usuarios", u.id), { ...stripId(u), rol: sel.value });
          await registrarAuditoria("Cambió rol", `${u.email || u.id}: ${u.rol} → ${sel.value}`);
          mostrarToast("Rol actualizado.");
        } catch (err) {
          console.error(err); mostrarToast("No se pudo cambiar el rol.", true); sel.value = u.rol;
        }
      });
    });
    tbody.querySelectorAll("[data-quitar]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const u = usuarios.find((x) => x.id === btn.dataset.quitar);
        if (!u || !confirm(`¿Quitar el acceso a ${u.email || u.id}? Su cuenta sigue existiendo pero ya no podrá ver ni modificar datos.`)) return;
        try {
          await deleteDoc(doc(db, "usuarios", u.id));
          await registrarAuditoria("Quitó acceso", u.email || u.id);
          mostrarToast("Acceso retirado.");
        } catch (err) { console.error(err); mostrarToast("No se pudo quitar el acceso.", true); }
      });
    });
    tbody.querySelectorAll("[data-reset]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const u = usuarios.find((x) => x.id === btn.dataset.reset);
        try {
          await sendPasswordResetEmail(auth, u.email);
          mostrarToast(`Se envió un correo de restablecimiento a ${u.email}.`);
        } catch (err) { console.error(err); mostrarToast("No se pudo enviar el correo.", true); }
      });
    });
  }

  function stripId(u) { const { id, ...r } = u; return r; }

  function escuchar() {
    if (escuchando || !esAdmin()) return;
    escuchando = true;
    onSnapshot(collection(db, "usuarios"), (snap) => {
      usuarios = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(a.email || "").localeCompare(String(b.email || "")));
      pintar();
    }, (err) => console.error("usuarios:", err));
  }

  document.querySelector('[data-panel="panel-usuarios"]').addEventListener("click", escuchar);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errorEl = form.querySelector(".form-error");
    errorEl.hidden = true;
    const email = document.getElementById("usuario-email").value.trim();
    const clave = document.getElementById("usuario-clave").value;
    const rol = document.getElementById("usuario-rol").value;
    if (clave.length < 6) {
      errorEl.textContent = "La contraseña debe tener al menos 6 caracteres.";
      errorEl.hidden = false; return;
    }
    let secundaria;
    try {
      secundaria = initializeApp(firebaseConfig, "secundaria-" + Date.now());
      const authSec = getAuth(secundaria);
      const cred = await createUserWithEmailAndPassword(authSec, email, clave);
      await signOut(authSec);
      await setDoc(doc(db, "usuarios", cred.user.uid), {
        email, rol, creadoPor: auth.currentUser.email, fecha: serverTimestamp(),
      });
      await registrarAuditoria("Creó usuario", `${email} con rol ${rol}`);
      mostrarToast(`Usuario ${email} creado con rol ${ROLES[rol]}.`);
      form.reset();
    } catch (err) {
      console.error(err);
      const msgs = {
        "auth/email-already-in-use": "Ese correo ya tiene cuenta. Si perdió el rol, asígnaselo en la lista de abajo con su UID o pídele que use \"restablecer clave\".",
        "auth/invalid-email": "El correo no es válido.",
        "auth/weak-password": "La contraseña es muy débil.",
      };
      errorEl.textContent = msgs[err.code] || "No se pudo crear el usuario.";
      errorEl.hidden = false;
    }
  });
}
