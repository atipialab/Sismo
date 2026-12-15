// Inicialización de Firebase y reexportación de las funciones que usa la app.
// Firestore se abre con caché persistente (IndexedDB): al recargar la página los datos
// salen del dispositivo y solo se descargan los cambios, lo que baja el consumo de lecturas
// y permite consultar sin conexión.
import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  createUserWithEmailAndPassword, sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {
  getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, addDoc, updateDoc, deleteDoc, getDoc, getDocs, setDoc,
  onSnapshot, runTransaction, serverTimestamp, query, orderBy, limit, writeBatch,
  increment, Timestamp
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

let _db;
try {
  _db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch (err) {
  console.warn("Caché persistente no disponible, se usa Firestore normal.", err);
  _db = getFirestore(app);
}
export const db = _db;

export { firebaseConfig, initializeApp, getAuth };
export {
  onAuthStateChanged, signInWithEmailAndPassword, signOut,
  createUserWithEmailAndPassword, sendPasswordResetEmail,
  collection, doc, addDoc, updateDoc, deleteDoc, getDoc, getDocs, setDoc,
  onSnapshot, runTransaction, serverTimestamp, query, orderBy, limit, writeBatch,
  increment, Timestamp
};
