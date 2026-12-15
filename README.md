# Registro de damnificados — Sismo del 10 de agosto

Aplicación web (HTML + CSS + JavaScript, sin instalación ni compilación) de la Alcaldía de San José, Caldas.
Se publica en GitHub Pages y usa **Firebase Authentication + Firestore** como base de datos compartida en tiempo real.

## Qué hace

- Registro y búsqueda de damnificados (cédula, RUD, vivienda, afectaciones, composición familiar).
- Núcleo familiar enlazado por RUD ↔ número de formulario; los integrantes también pueden recibir entregas.
- Personas sin RUD (no son damnificados ni están en un núcleo familiar).
- Inventario de mercados, materiales y kits de aseo, con entradas, salidas y ajustes.
- Entregas de varios artículos en una sola operación, con **comprobante en PDF** para firma.
- Dashboard, informes (Excel y PDF) y **respaldo completo en JSON**.
- Panel de **duplicados**, **auditoría** (con restauración de lo eliminado) y **usuarios y roles**.
- Funciona en celular, se puede instalar como app y permite consultar sin conexión.

## Estructura

| Archivo | Qué contiene |
|---|---|
| `index.html` | Pantallas, paneles y ventanas |
| `css/styles.css` | Estilos (incluye la versión móvil) |
| `js/app.js` | Lógica principal: damnificados, inventario, entregas, importadores, dashboard |
| `js/firebase.js` | Inicialización de Firebase (con caché sin conexión) |
| `js/firebase-config.js` | Configuración pública del proyecto Firebase |
| `js/utils.js` | Funciones puras (fechas, texto, cédulas, etc.) |
| `js/auditoria.js` | Registro de auditoría y restauración |
| `js/usuarios.js` | Alta de usuarios y asignación de roles |
| `js/comprobante.js` | Comprobante de entrega en PDF |
| `js/escaner.js` | Lectura de la cédula con la cámara (experimental) |
| `js/informes.js` | Informes Excel/PDF y respaldo JSON |
| `firestore.rules` | Reglas de seguridad (**copia de respaldo**, ver abajo) |
| `sw.js`, `manifest.webmanifest` | App instalable y apertura sin conexión |

## Puesta en marcha

1. **Firebase**: crea el proyecto, activa *Authentication → Correo/contraseña* y *Firestore*.
2. **Configuración**: pega los datos web del proyecto en `js/firebase-config.js` (son públicos por diseño; la seguridad está en las reglas).
3. **Reglas**: copia el contenido de `firestore.rules` en *Firestore → Reglas → Publicar*. **GitHub no las aplica solas**: cada cambio de este archivo hay que pegarlo a mano en la consola.
4. **Primer administrador** (una sola vez, a mano):
   - En *Authentication → Usuarios* crea tu cuenta y copia su **UID**.
   - En *Firestore* crea la colección `usuarios`, con un documento cuyo ID sea ese UID y los campos `rol` = `admin` y `email` = tu correo.
   - A partir de ahí, crea los demás usuarios desde el panel **Usuarios y roles** de la app.
5. **GitHub Pages**: *Settings → Pages* → rama `main`, carpeta raíz.

## Roles

| Rol | Puede |
|---|---|
| `admin` | Todo: damnificados, importaciones, borrar, usuarios, auditoría, respaldos |
| `inventario` | Ver todo; registrar entradas, entregas y editar inventario |
| `consulta` | Solo ver |

Un usuario **sin documento en `usuarios`** no puede ver nada: la app le muestra una pantalla con su identificador para pasárselo al administrador.

## Cómo se calcula el stock

`stock = entradas − salidas ± ajustes`. Todo cambio de stock deja un movimiento:

- Stock inicial de un artículo nuevo → **entrada** "Stock inicial".
- Importar inventario desde Excel → pregunta si **sumar** (entrada) o **reemplazar** (ajuste). Ya no pisa el stock en silencio.
- Importar entregas ya realizadas → salidas con la **fecha real** que indiques (campo `fechaEntrega`; la fecha de registro se conserva aparte).
- **Conciliar stock** (Inventario): compara el stock con el historial y corrige las diferencias. Se puede ejecutar varias veces sin riesgo; si todo cuadra, no cambia nada.

## Formatos de Excel (una sola fila de encabezados, sin celdas combinadas)

- **Damnificados**: Nombre y apellidos completos, Cédula, R.U.D, Teléfono, Vereda, … (ver `MAPA_COLUMNAS` en `app.js`). Las filas con cédula o RUD ya existente se omiten y se te avisa cuáles.
- **Núcleo familiar**: Número Formulario, Primer/Segundo nombre, Primer/Segundo apellido, Parentesco, Tipo Documento, Número Documento. Reemplaza todo el núcleo anterior.
- **Inventario**: Categoría, Descripción / Elemento, Cantidad, Unidad / Detalle.
- **Resumen**: Familias, Personas, Viviendas habitables / no habitables / destruidas / averiadas.
- **Entregas ya realizadas**: Nombre, Cedula, RUD y una columna por artículo con la cantidad entregada.

## Sin conexión

- Los datos ya cargados se pueden **consultar** sin internet (caché del navegador).
- Registrar **entregas y entradas necesita internet**: se hacen con transacciones para no descuadrar el stock entre varias personas, y Firestore no las permite sin conexión.

## Respaldo

- **Informes → Respaldo completo (JSON)** (solo admin). Descárgalo periódicamente y guárdalo en un lugar seguro: contiene datos personales.
- Opcional, con el plan Blaze de Firebase: exportaciones programadas de Firestore con `gcloud firestore export`.

## Privacidad

La base contiene cédulas, teléfonos y datos de salud de personas damnificadas. Usa cuentas individuales (no compartidas), da a cada persona el rol mínimo que necesita y retira el acceso (panel Usuarios) cuando termine su labor.

## Limitaciones conocidas

- La lectura de cédula con cámara es **experimental**: depende de que el navegador tenga `BarcodeDetector` (Chrome en Android); siempre pide confirmar el número detectado.
- Todas las colecciones se cargan en el navegador. Con la caché sin conexión las recargas son baratas, pero con decenas de miles de registros convendría pasar a consultas paginadas en servidor.
- Las importaciones desde Excel siguen en `app.js`; es la parte que más conviene separar en un módulo propio.
