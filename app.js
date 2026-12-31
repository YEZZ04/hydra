'use strict';

const STORE = 'hydra:v1';
const CIRC = 540.35;
const DEFAULTS = {
  profile: { peso: 68, altura: 170, edad: 29, genero: 'Mujer', modo: 'auto', meta: 2.4, acepto: false },
  ready: false,          // true una vez guardada la meta
  days: {},              // 'AAAA-MM-DD' -> { ml, goal }
  avisos: { intervalo: 90, desde: '08:00', hasta: '22:00', sonido: true, noche: true, vibrar: false }
};

function load() {
  const base = structuredClone(DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem(STORE)) || {};
    return {
      profile: { ...base.profile, ...saved.profile },
      ready: !!saved.ready,
      days: saved.days || {},
      avisos: { ...base.avisos, ...saved.avisos }
    };
  } catch {
    return base;
  }
}

let state = load();
let draft = null; // perfil en edición, se guarda al confirmar
let calMes = 0;   // calendario: meses hacia atrás (0 = el actual)
let calDia = null; // día tocado en el calendario
const save = () => localStorage.setItem(STORE, JSON.stringify(state));
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Teléfonos justos (Tecno, Galaxy S9...): el desenfoque de fondo del "cristal" es lo más
// caro de dibujar. Con poca RAM o pocos núcleos se cambia por un cristal opaco parecido.
// Se puede forzar con localStorage 'hydra:lite' = '1' (ligero) o '0' (completo).
const forced = localStorage.getItem('hydra:lite');
const lite = forced !== null ? forced === '1'
  : ((navigator.deviceMemory || 8) <= 4 || (navigator.hardwareConcurrency || 8) <= 6);
document.documentElement.classList.toggle('lite', lite);

// Dentro de la app de Android (Capacitor) los avisos son nativos y suenan con la app cerrada.
const Cap = window.Capacitor;
const native = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
const LN = native ? Cap.Plugins.LocalNotifications : null; // permisos y canales
const HA = native ? Cap.Plugins.HydraAvisos : null; // avisos con botones (código Java propio)
let nativePerm = 'prompt'; // 'granted' | 'denied' | 'prompt'
let tokenPedido = false;
let sesionDada = '';

// Android necesita la sesión para subir el agua anotada desde la notificación o el widget.
function darSesion() {
  if (!HA?.sesion) return;
  const s = Nube.sesion;
  if (sesionDada === s.uid + s.refresh) return;
  sesionDada = s.uid + s.refresh;
  HA.sesion(s).catch((e) => { console.warn(e); sesionDada = ''; });
}

// Al abrir: primero el permiso de notificaciones y, una sola vez, el de seguir avisando con la app cerrada.
async function pedirPermisos() {
  if (!native) return;
  try {
    let permiso = (await LN.checkPermissions()).display;
    if (permiso !== 'granted') permiso = (await LN.requestPermissions()).display;
    nativePerm = permiso;
    if (permiso === 'granted' && HA?.bateria && !localStorage.getItem('hydra:bateria')) {
      localStorage.setItem('hydra:bateria', '1');
      await HA.bateria();
    }
    render();
    schedule();
  } catch (e) { console.warn('No se pudieron pedir los permisos', e); }
}

// Con la racha compartida, pide permiso y registra este teléfono para recibir pellizcos al instante.
async function prepararPush() {
  if (!HA?.tokenPush || tokenPedido || Nube.estado !== 'unido') return;
  tokenPedido = true;
  try {
    let permiso = (await LN.checkPermissions()).display;
    if (permiso !== 'granted') permiso = (await LN.requestPermissions()).display;
    nativePerm = permiso;
    Nube.ponerPush((await HA.tokenPush()).token);
  } catch (e) {
    console.warn('Sin avisos al instante', e);
    tokenPedido = false;
  }
}

/* ---------- Versión nueva ---------- */

// El número lo escribe el workflow al armar la APK; en la web queda vacío y no se revisa nada.
let versionApp = '';
let versionNueva = '';
let versionMirada = 0;
const APK_URL = 'https://github.com/YEZZ04/hydra/releases/latest/download/Hydra.apk';
const esMasNueva = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;

// Como mucho una consulta por hora; sin internet no pasa nada.
async function mirarVersion() {
  if (!versionApp || Date.now() - versionMirada < 3600000) return;
  versionMirada = Date.now();
  try {
    const res = await fetch('https://api.github.com/repos/YEZZ04/hydra/releases/latest', { cache: 'no-store' });
    if (!res.ok) return;
    const ultima = String((await res.json()).tag_name || '').replace(/^v/, '');
    if (!ultima || !esMasNueva(ultima, versionApp)) return;
    versionNueva = ultima;
    if (route() === 'hoy') render();
  } catch (e) { console.warn('No se pudo buscar actualizaciones', e); }
}
const avisoVersion = () => (versionNueva
  ? `<a class="version-nueva" href="${APK_URL}" target="_blank" rel="noopener">Hay una versión nueva<b>Actualizar</b></a>`
  : '');

/* ---------- Cálculos ---------- */

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const fmt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const litros = (ml) => (ml / 1000).toFixed(ml % 100 ? 2 : 1).replace('.', ',');
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

// Estimación orientativa (no es consejo médico), redondeada a 100 ml.
// Base: la regla por peso que cita Omni Calculator (libras ÷ 2 = onzas líquidas al día),
// es decir unos 32,6 ml por kilo. https://www.omnicalculator.com/health/water-intake
// Esa es la meta completa; para la racha alcanza con llegar al 80 % (ver RACHA_MIN).
// Género, edad y altura son ajustes pequeños propios de Hydra, no de esa calculadora.
const ML_POR_KG = 2.20462 / 2 * 29.5735;
const GENERO = { Hombre: 1, Mujer: 0.95, Otro: 0.975 };
const porEdad = (edad) => (edad <= 55 ? 1 : edad <= 65 ? 0.92 : 0.87);
const autoGoal = (p) => {
  const peso = Number(p.peso) || 0;
  const edad = Number(p.edad) || 30;
  const altura = Number(p.altura) || 170;
  const alt = 1 + clamp((altura - 170) * 0.002, -0.03, 0.03); // ±0,2 % por cm, tope ±3 %
  const ml = peso * ML_POR_KG * porEdad(edad) * (GENERO[p.genero] || 1) * alt;
  return clamp(Math.round(ml / 100) * 100, 1000, 3500); // la meta propia sí puede llegar a 6 L
};
const VASO = 200; // ml de un vaso, para el "≈ N vasos"
const goalOf = (p) => (p.modo === 'propia' && p.acepto ? Math.round(p.meta * 1000) : autoGoal(p));

const today = () => state.days[dayKey(new Date())] || { ml: 0, goal: goalOf(state.profile) };
const RACHA_MIN = 0.8; // un día cuenta para la racha desde el 80 % de la meta
const met = (key) => !!state.days[key] && state.days[key].ml >= state.days[key].goal * RACHA_MIN;

// Protectores de racha: cuántos hay por mes según los días que lleva la racha.
const cupoProtectores = (n) => (n >= 30 ? 5 : n >= 20 ? 4 : n >= 10 ? 3 : 0);

// Recorre los días desde `desde`: un día sin cumplir gasta un protector del mes (la racha no
// suma, pero tampoco se corta); sin protectores, vuelve a cero. Hoy suma solo si ya se cumplió.
function recorrerRacha(desde, cumplido) {
  const hoy = dayKey(new Date());
  const usados = {};
  let n = 0;
  if (desde) {
    const [a, m, dia] = desde.split('-').map(Number);
    for (let d = new Date(a, m - 1, dia); dayKey(d) < hoy; d = addDays(d, 1)) {
      const k = dayKey(d);
      const mes = k.slice(0, 7);
      if (cumplido(k)) n++;
      else if ((usados[mes] || 0) < cupoProtectores(n)) usados[mes] = (usados[mes] || 0) + 1;
      else n = 0;
    }
  }
  if (cumplido(hoy)) n++;
  const cupo = cupoProtectores(n);
  return { n, cupo, quedan: Math.max(0, cupo - (usados[hoy.slice(0, 7)] || 0)) };
}

const miRacha = () => recorrerRacha(Object.keys(state.days).sort()[0], met);
const streak = () => miRacha().n;

// Un escudo por protector: lleno si queda, apagado si ya se usó, punteado si todavía no se ganó.
function escudos({ n, cupo, quedan }) {
  const fila = [...Array(cupo || 3)].map((_, i) => `<svg class="escudo${!cupo ? '' : i < quedan ? ' lleno' : ' usado'}" viewBox="0 0 24 28" aria-hidden="true"><path d="M12 2 21 5.5V13c0 6-4 10.5-9 13-5-2.5-9-7-9-13V5.5z"/></svg>`).join('');
  const texto = cupo
    ? `Te quedan ${quedan} de ${cupo} protectores este mes`
    : `Te ${10 - n === 1 ? 'falta 1 día' : `faltan ${10 - n} días`} de racha para ganar 3 protectores`;
  return `<div class="escudos"><div class="escudos-fila">${fila}</div><small>${texto}</small></div>`;
}

const minutes = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

// Próximo aviso a partir de "desde", cada "intervalo" minutos.
function nextReminder(now = new Date()) {
  const a = state.avisos;
  const start = a.noche ? minutes(a.desde) : 0;
  let end = a.noche ? minutes(a.hasta) : 24 * 60 - 1;
  if (end <= start) end += 24 * 60;
  for (let offset = -1; offset <= 1; offset++) {
    const midnight = addDays(now, offset);
    for (let m = start; m <= end; m += a.intervalo) {
      const t = new Date(midnight.getFullYear(), midnight.getMonth(), midnight.getDate(), 0, m);
      if (t > now) return t;
    }
  }
  return null;
}

// Avisos inteligentes: se va atrasado si, para esta hora, faltan 300 ml o más del ritmo del día.
// El mismo cálculo está en android-app/java/app/hydra/agua/Avisos.java.
function atrasado(ml, goal, ahora = new Date()) {
  const desde = minutes(state.avisos.desde);
  let hasta = minutes(state.avisos.hasta);
  if (hasta <= desde) hasta += 24 * 60;
  let m = ahora.getHours() * 60 + ahora.getMinutes();
  if (m < desde && m + 24 * 60 <= hasta) m += 24 * 60;
  return goal * clamp((m - desde) / (hasta - desde), 0, 1) - ml >= 300;
}

// Como nextReminder, pero con un aviso más a mitad del intervalo cuando se va atrasado.
function proximoAviso(ahora = new Date()) {
  const next = nextReminder(ahora);
  if (!next) return null;
  const antes = new Date(next - state.avisos.intervalo * 60000);
  const medio = new Date(next - state.avisos.intervalo * 30000);
  const t = today();
  const entreAvisos = nextReminder(new Date(antes - 1000))?.getTime() === antes.getTime();
  return medio > ahora && entreAvisos && dayKey(medio) === dayKey(ahora) && atrasado(t.ml, t.goal, ahora) ? medio : next;
}

const fechaDe = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Lo que falta se reparte entre los avisos que quedan hoy: 1 o 2 vasos cada vez.
// El mismo cálculo está en android-app/java/app/hydra/agua/Avisos.java.
function vasosSugeridos(falta, ahora = new Date()) {
  let quedan = 0;
  for (let t = nextReminder(ahora); t && dayKey(t) === dayKey(ahora); t = nextReminder(t)) quedan++;
  return clamp(Math.ceil(falta / (VASO * Math.max(1, quedan))), 1, 2);
}

function reminderBody() {
  const t = today();
  const falta = Math.max(0, t.goal - t.ml);
  if (!falta) return `Ya cumpliste tu meta de ${fmt(t.goal)} ml.`;
  const vasos = vasosSugeridos(falta);
  return `Llevás ${fmt(t.ml)} de ${fmt(t.goal)} ml. Ahora te ${vasos === 1 ? 'toca 1 vaso' : 'tocan 2 vasos'}.`;
}
// Las mismas frases están en android-app/java/app/hydra/agua/Avisos.java.
const FRASES = ['Hora de tomar agua', '¡A hidratarse!', 'Tu cuerpo te pide agua', 'Un vasito y seguimos', 'Pausa de agua',
  '¿Ya tomaste agua?', 'Agua ahora, gracias después', 'Tu cerebro también tiene sed', 'Un trago de energía', 'No esperes a tener sed',
  'Refrescate un momento', 'Tu piel te lo va a agradecer', 'Momento de recargar', 'Gota a gota se llega', 'Hidratarse es quererse',
  'Alguien quiere que tomes agua', 'Salud: levantá ese vaso', 'Estirate y tomá agua', 'El agua te está esperando'];
// Frasecita tierna, mezclada con las demás: cambia según el género del perfil.
const TE_QUIERO = { Mujer: 'Te quiero hidratada y conmigo', Hombre: 'Te quiero hidratado y conmigo', Otro: 'Te quiero con agua y conmigo' };
const todasLasFrases = (genero) => [...FRASES, TE_QUIERO[genero] || TE_QUIERO.Otro];
let ultimaFrase = -1;
const FRASE_RACHA = 'Cuidá tu racha, tomá agua';
// La racha está en juego de noche (desde las 20:00) si falta poco (hasta 3 vasos) para que el día cuente.
function rachaEnJuego(ml, goal, ahora = new Date()) {
  const falta = goal * RACHA_MIN - ml;
  return ahora.getHours() >= 20 && falta > 0 && falta <= 3 * VASO;
}
// Al azar, sin repetir la anterior; si la racha está en juego, se avisa de eso.
function frase() {
  const t = today();
  if (rachaEnJuego(t.ml, t.goal)) return FRASE_RACHA;
  const lista = todasLasFrases(state.profile.genero);
  let i;
  do { i = Math.floor(Math.random() * lista.length); } while (i === ultimaFrase);
  ultimaFrase = i;
  return lista[i];
}

// Lo máximo que suman en un día los avisos si se responde "2 vasos" a todos.
function avisoCorto() {
  const meta = today().goal;
  const max = cubrenLosAvisos();
  return meta > max ? `Con este horario los avisos suman hasta ${litros(max)} L y tu meta es ${litros(meta)} L. Acortá el intervalo.` : '';
}

function cubrenLosAvisos() {
  const a = state.avisos;
  const start = a.noche ? minutes(a.desde) : 0;
  let end = a.noche ? minutes(a.hasta) : 24 * 60 - 1;
  if (end <= start) end += 24 * 60;
  return (Math.floor((end - start) / a.intervalo) + 1) * 2 * VASO;
}

/* ---------- Íconos ---------- */

const svg = (size, body, { width = 2, stroke = 'currentColor' } = {}) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const PATHS = {
  duo: '<circle cx="9" cy="9" r="3.5"/><circle cx="17" cy="10" r="2.5"/><path d="M3 20a6 6 0 0 1 12 0M15.5 15.2A5 5 0 0 1 21 20"/>',
  drop: '<path d="M12 3c-3 4-6 7-6 11a6 6 0 0 0 12 0c0-4-3-7-6-11z"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  medal: '<circle cx="12" cy="9" r="6"/><path d="M8.5 14L7 22l5-3 5 3-1.5-8"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  glass: '<path d="M6 3h12l-1.6 17a1 1 0 0 1-1 .9H8.6a1 1 0 0 1-1-.9z"/><path d="M7 10h10"/>',
  bottle: '<path d="M10 2h4v3l2 3v12a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V8l2-3z"/><path d="M8 13h8"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  warn: '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'
};

const RANKS = [
  { nombre: 'Gota', dias: 0, desc: 'Empezaste tu racha',
    art: '<circle cx="32" cy="32" r="30" fill="#0a2540" stroke="#8fb3cc" stroke-width="2"/><path d="M32 14 C 26 22 21 28 21 35 a 11 11 0 0 0 22 0 C 43 28 38 22 32 14 Z" fill="rgba(143,179,204,.25)" stroke="#cfe6f5" stroke-width="2"/>' },
  { nombre: 'Arroyo', dias: 30, desc: 'Un mes constante',
    art: '<circle cx="32" cy="32" r="30" fill="#0b2c4a" stroke="#7dd3fc" stroke-width="2"/><path d="M32 10 C 27 17 23 22 23 28 a 9 9 0 0 0 18 0 C 41 22 37 17 32 10 Z" fill="rgba(125,211,252,.3)" stroke="#bae6fd" stroke-width="2"/><path d="M12 44 c 5 -4 10 -4 15 0 s 10 4 15 0 s 7 -3 10 -1" stroke="#7dd3fc" stroke-width="2.4" stroke-linecap="round"/>' },
  { nombre: 'Río', dias: 50, desc: 'Sin cortar el flujo',
    art: '<circle cx="32" cy="32" r="30" fill="#0b3354" stroke="#38bdf8" stroke-width="2.4"/><path d="M10 30 c 5 -5 11 -5 16 0 s 11 5 16 0 s 8 -4 12 -2" stroke="#bae6fd" stroke-width="2.4" stroke-linecap="round"/><path d="M10 40 c 5 -5 11 -5 16 0 s 11 5 16 0 s 8 -4 12 -2" stroke="#38bdf8" stroke-width="2.4" stroke-linecap="round"/><path d="M14 50 c 5 -4 10 -4 14 0 s 10 4 14 0 s 6 -3 9 -1" stroke="#38bdf8" stroke-opacity=".6" stroke-width="2" stroke-linecap="round"/><circle cx="32" cy="16" r="3" fill="#bae6fd"/>' },
  { nombre: 'Océano', dias: 100, desc: 'Nivel leyenda',
    art: '<circle cx="32" cy="32" r="30" fill="#0c3a5e" stroke="#fcd34d" stroke-width="2.6"/><circle cx="32" cy="32" r="25.5" stroke="#fcd34d" stroke-opacity=".35" stroke-width="1"/><path d="M9 44 C 14 30 22 20 32 18 C 42 16 49 22 48 30 C 47 36 41 38 38 35 C 35 32 37 28 40 29" stroke="#bae6fd" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M9 50 c 5 -4 9 -4 13 0 s 9 4 13 0 s 9 -4 13 0 s 5 3 8 1" stroke="#7dd3fc" stroke-width="2" stroke-linecap="round"/><path d="M20 23 c -1 -4 -5 -6 -9 -5 M27 19 c -1 -4 -4 -7 -8 -7" stroke="#fcd34d" stroke-width="1.8" stroke-linecap="round"/>' }
];
const rankArt = (r, size) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none">${r.art}</svg>`;

/* ---------- Fondos ---------- */

// Ballenita pintada como a crayón, mirando a la izquierda, en un lienzo de 210 × 100.
const BALLENA = '<path d="M0 46 C 8 18 56 6 106 18 C 132 24 150 40 170 38 C 180 36 184 26 180 12 C 191 21 198 21 208 8 C 211 26 202 40 190 45 C 172 62 134 76 86 75 C 44 74 8 66 0 46 Z"/>'
  + '<path d="M5 52 C 26 68 66 74 120 64 C 98 76 46 80 5 52 Z" fill="#f4faff" stroke="none"/>'
  + '<path d="M16 62 C 40 72 72 72 100 68 M30 69 C 48 75 68 75 84 73" fill="none" stroke="#4f86c9" stroke-width="2" stroke-linecap="round"/>'
  + '<path d="M58 62 C 60 82 74 98 98 100 C 90 88 86 76 92 64 Z" fill="#6fa3e0"/>'
  + '<path d="M28 26 C 50 16 84 16 112 24 M122 34 C 138 42 152 46 166 45" fill="none" stroke="#7fb0e8" stroke-width="3.5" stroke-linecap="round" opacity=".7"/>'
  + '<circle cx="28" cy="42" r="3.4" fill="#06223a" stroke="none"/>';
const ballena = (x, y, escala, { color = '#2a63ad', borde = '#d8ecff', op = 1, giro = 0, chorro = false, clase = 'nada', derecha = false } = {}) =>
  `<g transform="translate(${x} ${y}) rotate(${giro}) scale(${derecha ? -escala : escala} ${escala})" opacity="${op}"><g class="${clase}" fill="${color}" stroke="${borde}" stroke-width="2.4" stroke-linejoin="round">${BALLENA}${
    chorro ? '<path d="M36 10 C 34 -4 24 -10 16 -6 M36 10 C 38 -6 48 -12 56 -7" fill="none" stroke="#f4faff" stroke-linecap="round"/>' : ''}</g></g>`;

// Dibujitos blancos hechos a mano: espiral, corazón, destello y burbujas.
const GARABATOS = {
  espiral: 'M0 0 c 3 -1 4 3 1 4 c -4 2 -8 -2 -6 -6 c 2 -6 11 -6 13 0 c 2 7 -5 12 -11 10',
  corazon: 'M0 4 C -10 -4 -6 -12 0 -6 C 6 -12 10 -4 0 4 Z',
  destello: 'M0 -9 Q 1 -1 8 0 Q 1 1 0 9 Q -1 1 -8 0 Q -1 -1 0 -9 Z',
  cruz: 'M-4 0 H 4 M0 -4 V 4',
  burbujas: 'M-6 0 a 4 4 0 1 0 8 0 a 4 4 0 1 0 -8 0 M5 4 a 2.5 2.5 0 1 0 5 0 a 2.5 2.5 0 1 0 -5 0'
};
const garabatos = (lista) => lista.map(([tipo, x, y, s = 1]) =>
  `<path d="${GARABATOS[tipo]}" transform="translate(${x} ${y}) scale(${s})" fill="${tipo === 'destello' ? '#fff' : 'none'}" stroke="#fff" stroke-opacity=".85" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`).join('');

// Tiburón ballena visto desde arriba: cuerpo moteado y contorno dibujado alrededor.
const CUERPO = 'M50 6 C 78 6 88 24 86 48 C 85 62 82 72 82 82 C 94 90 106 104 110 120 C 96 114 84 108 76 104 C 70 136 66 168 74 194 C 80 210 92 222 108 230 C 92 232 80 230 72 226 C 74 238 72 250 64 262 C 62 246 58 236 54 228 C 40 206 32 174 30 142 C 29 128 27 116 25 104 C 16 112 4 118 -10 120 C -6 104 6 90 18 82 C 18 70 14 60 14 46 C 14 22 24 6 50 6 Z';
// [alto, borde izquierdo, borde derecho] por donde se reparten las motas.
const ANCHOS = [[14, 26, 74], [30, 18, 82], [46, 16, 83], [62, 19, 82], [78, 22, 80], [94, 27, 79], [110, 30, 74], [130, 33, 70], [150, 35, 67], [170, 39, 67], [190, 45, 70], [210, 54, 72]];
function tiburon(x, y, giro, escala) {
  let motas = '';
  ANCHOS.forEach(([py, a, b], fila) => {
    for (let px = a + (fila % 2 ? 6 : 2), n = 0; px < b - 1; px += 8.5, n++) {
      motas += `<circle cx="${px}" cy="${py + (n % 2 ? 4 : -2)}" r="${py < 60 ? 1.3 : 1.8}"/>`;
    }
  });
  return `<g transform="translate(${x} ${y}) rotate(${giro}) scale(${escala}) translate(-50 -134)"><g class="nada-lento">
    <path d="${CUERPO}" transform="translate(12 16)" fill="#06394a" fill-opacity=".35"/>
    <path d="${CUERPO}" transform="translate(50 134) scale(1.11 1.06) translate(-50 -134)" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="1.2" stroke-dasharray="26 6 5 6" stroke-linecap="round"/>
    <path d="${CUERPO}" fill="#0c2f4a"/>
    <path d="M50 24 C 48 80 50 160 62 224" fill="none" stroke="#9fd8e8" stroke-opacity=".3" stroke-width="1.2"/>
    <g fill="#e8fbff" fill-opacity=".85">${motas}</g>
  </g></g>`;
}

// Red de reflejos: celdas irregulares que se repiten sin costura (rejilla movida al azar fijo).
const REFLEJOS = (() => {
  const N = 4, L = 40;
  const azar = (i, j, s) => { const v = Math.sin((((i % N) + N) % N) * 127.1 + (((j % N) + N) % N) * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v) - .5; };
  const punto = (i, j) => [i * L + azar(i, j, 1) * L * .75, j * L + azar(i, j, 2) * L * .75];
  const tramo = (a, b, curva) => `M${a[0].toFixed(1)} ${a[1].toFixed(1)}Q${((a[0] + b[0]) / 2 + curva * (b[1] - a[1])).toFixed(1)} ${((a[1] + b[1]) / 2 - curva * (b[0] - a[0])).toFixed(1)} ${b[0].toFixed(1)} ${b[1].toFixed(1)}`;
  let d = '';
  for (let i = -1; i <= N; i++) for (let j = -1; j <= N; j++) {
    d += tramo(punto(i, j), punto(i + 1, j), azar(i, j, 3) * .7) + tramo(punto(i, j), punto(i, j + 1), azar(i, j, 4) * .7);
  }
  return d;
})();

// Agua turquesa con los reflejos de luz del fondo.
const agua = (arriba, medio, abajo, reflejo, id) => `<defs>
    <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${arriba}"/><stop offset=".55" stop-color="${medio}"/><stop offset="1" stop-color="${abajo}"/></linearGradient>
    <pattern id="${id}-luz" width="160" height="160" patternUnits="userSpaceOnUse">
      <path d="${REFLEJOS}" fill="none" stroke="#e6fffb" stroke-width="4.5" stroke-opacity=".3" stroke-linecap="round"/>
      <path d="${REFLEJOS}" fill="none" stroke="#f4fffd" stroke-width="1.3" stroke-linecap="round"/>
    </pattern></defs>
  <rect width="390" height="844" fill="url(#${id})"/><rect class="reflejos" x="-60" y="-60" width="510" height="964" fill="url(#${id}-luz)" opacity="${reflejo}"/>`;

// Portada: dos tiburones ballena dando vueltas en agua clara.
function oceano() {
  return `<svg class="backdrop cover-art" aria-hidden="true" viewBox="0 0 390 844" preserveAspectRatio="xMidYMid slice">
    ${agua('#3fb3bd', '#1d8093', '#052a3a', .3, 'mar-portada')}
    <g class="ronda">
    ${tiburon(118, 222, 38, .98)}
    ${tiburon(280, 372, 218, .98)}
    </g>
    ${garabatos([['corazon', 214, 190, 1.3], ['espiral', 66, 318], ['espiral', 340, 262, .9], ['destello', 258, 236], ['cruz', 244, 218], ['cruz', 274, 254], ['destello', 140, 374, .8], ['corazon', 138, 450], ['burbujas', 320, 500], ['espiral', 190, 290, .8], ['destello', 196, 124, .7], ['corazon', 196, 300, 2], ['corazon', 56, 130, 1.2], ['corazon', 336, 190, 1], ['corazon', 232, 470, 1.3], ['corazon', 40, 420, .9]])}
  </svg>`;
}

// Fondo de las pantallas: mar de noche, con luna, estrellas, ballenas y corazones.
// El envoltorio se queda pegado arriba para que el fondo no se corte al deslizar.
const ESTRELLAS = [...Array(70)].map((_, i) => `<circle cx="${(i * 97 + 31) % 390}" cy="${(i * 211 + 57) % 844}" r="${i % 7 ? 0.9 : 1.8}" fill="#e8f6ff" opacity="${(0.25 + (i % 4) * 0.14).toFixed(2)}"/>`).join('');
function mar() {
  return `<div class="fondo" aria-hidden="true"><svg class="backdrop" viewBox="0 0 390 844" preserveAspectRatio="xMidYMid slice">
    <defs><linearGradient id="mar-noche" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1a1f55"/><stop offset=".55" stop-color="#0c1334"/><stop offset="1" stop-color="#060a1c"/></linearGradient>
    <radialGradient id="mar-luna"><stop offset="0" stop-color="#cfe3ff" stop-opacity=".35"/><stop offset="1" stop-color="#cfe3ff" stop-opacity="0"/></radialGradient></defs>
    <rect width="390" height="844" fill="url(#mar-noche)"/><circle cx="330" cy="60" r="190" fill="url(#mar-luna)"/>
    ${ESTRELLAS}
    ${tiburon(292, 640, 58, .9)}
    ${ballena(215, 34, .32, { color: '#4b63c9', giro: -10 })}
    ${ballena(44, 690, .3, { color: '#4b63c9', op: .9 })}
    ${garabatos([['corazon', 300, 46, 1.5], ['corazon', 60, 520, 1.1], ['corazon', 196, 720, 2], ['destello', 356, 200], ['destello', 40, 330, .8], ['cruz', 300, 110]])}
  </svg></div>`;
}
const glow = (style, color, alpha, stop = 62) =>
  `<div class="glow" aria-hidden="true" style="${style};background:radial-gradient(circle,rgba(${color},${alpha}),rgba(${color},0) ${stop}%)"></div>`;

/* ---------- Componentes ---------- */

// La barra vive fuera de las pantallas: así la píldora se desliza entre secciones.
const TAB_ROUTES = ['hoy', 'racha', 'logros', 'avisos', 'meta'];
const PASO_TAB = 70; // ancho de cada pestaña más el espacio, como en styles.css
const tabs = () => `<nav class="tabs glass hidden" aria-label="Secciones"><span class="tab-pill" aria-hidden="true"></span>${[
  ['hoy', 'drop', 'Hoy'], ['racha', 'duo', 'Racha'], ['logros', 'medal', 'Logros'], ['avisos', 'bell', 'Avisos'], ['meta', 'user', 'Perfil']
].map(([route, icon, label]) =>
  `<a class="tab" href="#/${route}" data-tab="${route}">${svg(22, PATHS[icon])}${label}</a>`).join('')}</nav>`;

const backLink = (route) => `<a class="icon-btn glass" href="#/${route}" aria-label="Volver">${svg(18, PATHS.back, { width: 2.2 })}</a>`;

const segmented = (action, options, value, extra = '') => `<div class="segmented ${extra}"><span class="seg-pill" aria-hidden="true"></span>${options.map(([v, label]) =>
  `<button type="button" data-action="${action}" data-value="${v}" aria-pressed="${v === value}">${label}</button>`).join('')}</div>`;

/* ---------- Pantallas ---------- */

const screens = {
  portada: () => `<div class="screen">
    ${oceano()}<div class="cover-shade" aria-hidden="true"></div>
    <div class="cover-top">
      <div class="cover-mark glass" role="img" aria-label="Ballena"><svg width="38" height="20" viewBox="-4 0 218 104" fill="#2a63ad" stroke="#d8ecff" stroke-width="4">${BALLENA}</svg></div>
      <div class="cover-pill glass">${svg(14, PATHS.check, { width: 2.2, stroke: '#7dd3fc' })}Funciona sin internet</div>
    </div>
    <div class="cover-card glass card-lg">
      <p class="cover-kicker">HIDRATACIÓN DIARIA</p>
      <h1>Hydra</h1>
      <p class="cover-text">Tomá agua al ritmo de tu cuerpo. Calculamos tu meta y te avisamos cuándo tomar.</p>
      <a class="primary" href="#/meta">Comenzar ${svg(16, PATHS.arrow, { width: 2.2 })}</a>
      <button type="button" class="nube-boton" data-action="recuperarAbrir">Tengo un código de recuperación</button>
    </div>
  </div>`,

  meta: () => {
    const p = draft || (draft = { ...state.profile });
    const propia = p.modo === 'propia';
    const bloqueado = propia && !p.acepto;
    const meta = Math.round(p.meta * 1000);
    const vasos = (ml) => Math.round(ml / VASO);
    const field = (key, label, unit, min, max) => `<label class="row"><span style="color:var(--soft)">${label}</span>
      <span style="display:flex;align-items:baseline;gap:6px"><input class="field num" type="number" inputmode="numeric" min="${min}" max="${max}" data-field="${key}" value="${p[key]}"><span style="font-size:14px;color:var(--accent)">${unit}</span></span></label>`;
    return `<div class="screen">
    ${glow('width:420px;height:420px;right:-170px;top:260px', '56,189,248', .28, 65)}
    ${glow('width:360px;height:360px;left:-160px;top:-80px', '14,165,233', .22, 65)}
    ${mar()}
    <div class="content${state.ready ? ' with-nav' : ''}" style="gap:12px">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:4px">${backLink(state.ready ? 'hoy' : '')}<h1>Tu meta diaria</h1></div>
      ${state.ready ? `<div class="glass card nube"><span class="inicial" aria-hidden="true">${escapar((Nube.nombre || '?').slice(0, 1).toUpperCase())}</span><div class="nube-texto perfil-texto"><b>${escapar(Nube.nombre || 'Sin nombre')}</b><small>Tu nombre en la racha</small></div><button type="button" class="nube-boton" data-action="nombreAbrir">Cambiar</button></div>` : ''}
      <div class="glass card">
        ${field('peso', 'Peso', 'kg', 20, 300)}
        ${field('altura', 'Altura', 'cm', 80, 250)}
        ${field('edad', 'Edad', 'años', 5, 120)}
        <div class="row tight"><span style="color:var(--soft)">Género</span>
          ${segmented('genero', [['Mujer', 'Mujer'], ['Hombre', 'Hombre'], ['Otro', 'Otro']], p.genero)}</div>
      </div>
      <div class="glass card goal-card">
        ${segmented('modo', [['auto', 'Automática'], ['propia', 'Personalizada']], p.modo, 'wide')}
        ${propia ? `<div class="swap" style="display:flex;flex-direction:column;align-items:center;gap:6px">
          <span class="kicker">TU META PERSONALIZADA</span>
          <div style="width:100%;display:flex;align-items:center;justify-content:space-between">
            <button type="button" class="step" data-action="ajustar" data-value="-0.1" aria-label="Restar 100 ml">${svg(18, PATHS.minus, { width: 2.4 })}</button>
            <span class="big" aria-live="polite">${litros(meta)} L</span>
            <button type="button" class="step" data-action="ajustar" data-value="0.1" aria-label="Sumar 100 ml">${svg(18, PATHS.plus, { width: 2.4 })}</button>
          </div>
          <span class="note" data-vasos>≈ ${vasos(meta)} vasos de 200 ml · de 0,5 a 6 L</span>
          <label class="row" style="width:100%;margin-top:6px"><span style="color:var(--soft)">Escribí los ml</span>
            <span style="display:flex;align-items:baseline;gap:6px"><input class="field num" type="number" inputmode="numeric" min="500" max="6000" step="50" data-field="metaml" value="${meta}" aria-label="Meta en mililitros"><span style="font-size:14px;color:var(--accent)">ml</span></span></label>
        </div>` :`<div class="swap" style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 4px">
          <div style="display:flex;flex-direction:column;gap:6px">
            <span class="kicker">META ESTIMADA</span>
            <span class="big" data-auto-liters>${litros(autoGoal(p))} L</span>
            <span class="note" data-auto-note>≈ ${vasos(autoGoal(p))} vasos de 200 ml · según tus datos</span>
          </div>
          <svg class="drop-art" aria-hidden="true" width="56" height="74" viewBox="0 0 64 84" fill="none"><path d="M32 4 C 20 24 6 40 6 56 a 26 26 0 0 0 52 0 C 58 40 44 24 32 4 Z" stroke="#7dd3fc" stroke-width="1.6" fill="rgba(125,211,252,.12)"/><path d="M12 58 c 6 -5 12 -5 20 0 s 14 5 20 0" stroke="#bae6fd" stroke-width="1.4" stroke-linecap="round"/><path d="M16 68 c 5 -4 10 -4 16 0 s 11 4 16 0" stroke="#bae6fd" stroke-opacity=".6" stroke-width="1.2" stroke-linecap="round"/></svg>
        </div>`}
      </div>
      ${propia ? `<div class="warning swap">
        <div style="display:flex;gap:10px;align-items:flex-start"><span style="flex-shrink:0;margin-top:1px">${svg(18, PATHS.warn, { stroke: '#fcd34d' })}</span>
          <p>Esta meta la definís vos y queda <b>bajo tu responsabilidad</b>. Si seguís un plan propio por motivos médicos, deportivos u otros, te recomendamos acordarlo con un profesional.</p></div>
        <label class="accept"><input type="checkbox" data-field="acepto"${p.acepto ? ' checked' : ''}> Entiendo y acepto</label>
      </div>` : ''}
      <button type="button" class="primary${bloqueado ? ' disabled' : ''}" data-save ${bloqueado ? 'disabled' : 'data-action="guardar"'}>${bloqueado ? 'Aceptá el aviso para guardar' : 'Guardar y empezar'}</button>
      ${propia ? '' : '<p class="disclaimer">Es una estimación orientativa. Si tenés una condición médica, consultá a tu médico.</p>'}
      ${Nube.recuperacion ? `<div class="glass card nube"><div class="nube-texto"><small>Tu código de recuperación · anotalo</small><b class="nube-clave">${escapar(Nube.recuperacion)}</b></div><button type="button" class="nube-boton" data-action="codigoAbrir">Cambiar</button></div>` : ''}
      <button type="button" class="nube-boton" data-action="recuperarAbrir">Recuperar datos con un código</button>
      <button type="button" class="nube-boton" data-action="politicaAbrir">Políticas de uso</button>
    </div>
  </div>`;
  },

  hoy: (animate) => {
    const t = today();
    const pct = Math.min(1, t.ml / t.goal);
    const falta = Math.max(0, t.goal - t.ml);
    const next = proximoAviso();
    const a = state.avisos;
    const n = streak();
    // Al entrar, el anillo y la cifra parten de cero y se llenan (ver paintHoy).
    const shown = animate ? 0 : t.ml;
    const arc = animate ? 0 : pct * CIRC;
    const date = new Intl.DateTimeFormat('es', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
    const add = (ml, icon, name) => `<button type="button" class="glass add" data-action="sumar" data-value="${ml}">
      ${svg(21, PATHS[icon], { width: 1.8, stroke: '#7dd3fc' })}<b>${ml} ml</b><small>${name}</small></button>`;
    return `<div class="screen">
    ${glow('width:480px;height:480px;left:-45px;top:40px', '56,189,248', .30)}${mar()}
    <div class="content with-nav">
      <div class="today-head">
        <div style="display:flex;flex-direction:column;gap:4px"><span class="today-date">${date[0].toUpperCase() + date.slice(1)}</span><h1>Hoy</h1></div>
        <div style="display:flex;align-items:center;gap:8px">
          <a class="streak glass" data-streak-link href="#/calendario" aria-label="Racha de ${n} días, ver calendario">${svg(16, PATHS.drop, { width: 2.2, stroke: '#7dd3fc' })}<span data-streak>${n} ${n === 1 ? 'día' : 'días'}</span></a>
          <a class="icon-btn glass" href="#/avisos" aria-label="Avisos">${svg(18, PATHS.bell)}</a>
        </div>
      </div>
      ${avisoVersion()}
      <div class="glass card-lg ring-card" data-ringcard>
        <div class="ring">
          <svg aria-hidden="true" width="200" height="200" viewBox="0 0 200 200">
            <circle cx="100" cy="100" r="86" fill="none" stroke="rgba(125,211,252,.14)" stroke-width="14"/>
            <circle class="ring-arc" data-ring cx="100" cy="100" r="86" fill="none" stroke="#7dd3fc" stroke-width="14" stroke-linecap="round" style="stroke-dasharray:${arc.toFixed(1)} ${CIRC};opacity:${arc > 0 ? 1 : 0}" transform="rotate(-90 100 100)"/>
            <path d="M100 172 C 66 152 74 126 100 142 C 126 126 134 152 100 172 Z" fill="none" stroke="#a9d4ff" stroke-width="5" stroke-linecap="round" stroke-dasharray="40 3" opacity=".55"/>${ballena(74, 139, .24, {})}
            ${garabatos([['destello', 142, 130, .6], ['cruz', 56, 146]])}
            <path class="wave wave-b" d="M52 158 c 9 -6 18 -6 27 0 s 18 6 27 0 s 18 -6 27 0 s 10 5 16 2" fill="none" stroke="#bae6fd" stroke-opacity=".25" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
          <div class="ring-center" aria-live="polite"><span class="ring-ml" data-ml>${fmt(shown)}</span><span class="ring-goal" data-goal>de ${fmt(t.goal)} ml</span></div>
        </div>
        <div class="ring-foot"><span data-pct style="font-weight:600;color:var(--accent)">${Math.round(pct * 100)}% de tu meta</span><span data-falta style="color:var(--muted)">${falta ? `Faltan ${fmt(falta)} ml` : '¡Meta cumplida!'}</span></div>
      </div>
      <div style="display:flex;flex-direction:column;gap:10px">
        <span class="label inset">Añadir</span>
        <div class="adds">${add(100, 'drop', 'Sorbo')}${add(200, 'glass', 'Vaso')}${add(500, 'bottle', 'Termo')}</div>
      </div>
      <div data-nube>${nubeTarjeta()}</div>
      <a class="next glass" href="#/avisos">
        <span class="next-icon">${svg(20, PATHS.clock, { stroke: '#7dd3fc' })}</span>
        <span style="display:flex;flex-direction:column;gap:2px;flex:1">
          <span style="font-size:17px;font-weight:600">Próximo aviso: ${next ? hhmm(next) : '—'}</span>
          <span style="font-size:13px;color:var(--muted)">Cada ${a.intervalo === 120 ? '2 h' : `${a.intervalo} min`} · ${a.noche ? `de ${a.desde} a ${a.hasta}` : 'todo el día'}</span>
        </span>
        ${svg(16, PATHS.chevron, { width: 2.2, stroke: '#8fb3cc' })}
      </a>
    </div>
  </div>`;
  },

  avisos: () => {
    const a = state.avisos;
    const time = (key, label) => `<label class="row"><span>${label}</span><input class="field time" type="time" data-aviso="${key}" value="${a[key]}"></label>`;
    const toggle = (key, label, sub) => `<div class="row"><span class="row-text"><span>${label}</span><small>${sub}</small></span>
      <button type="button" class="switch" role="switch" aria-checked="${a[key]}" aria-label="${label}" data-action="alternar" data-value="${key}"><span class="knob"></span></button></div>`;
    const permiso = native ? nativePerm !== 'granted' : 'Notification' in window && Notification.permission === 'default';
    return `<div class="screen">
    ${glow('width:440px;height:440px;left:-40px;top:-120px', '56,189,248', .32)}${mar()}
    <div class="content with-nav">
      <div style="display:flex;align-items:center;gap:14px">${backLink('hoy')}<h1>Avisos</h1></div>
      <div class="section">
        <span class="label inset">Así se ve el aviso · toca para probarlo</span>
        <button type="button" class="glass card preview" data-action="probar" aria-label="Probar el aviso: sonido y notificación">
          <span class="preview-icon"><svg aria-hidden="true" width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="#7dd3fc" stroke-width="1.4" stroke-linecap="round"><g transform="translate(1 6) scale(.115)" stroke-width="12">${BALLENA}</g></svg></span>
          <span style="display:flex;flex-direction:column;gap:3px;flex:1">
            <span style="display:flex;justify-content:space-between;font-size:12px;color:var(--dim)"><span style="font-weight:600;letter-spacing:1px">HYDRA</span><span>ahora</span></span>
            <span style="font-size:15px;font-weight:600;color:var(--title)">${frase()}</span>
            <span style="font-size:13px;line-height:1.4;color:var(--muted)">${reminderBody()}</span>
            <span style="display:flex;gap:18px;margin-top:6px;font-size:13px;font-weight:600;color:var(--accent)"><span>1 vaso</span><span>2 vasos</span><span>Ahora no</span></span>
          </span>
        </button>
      </div>
      ${permiso ? '<button type="button" class="primary" data-action="permiso">Activar notificaciones</button>' : ''}
      <div class="section">
        <span class="label inset">Frecuencia</span>
        <div class="glass card">
          <div class="row tight"><span>Intervalo</span>${segmented('intervalo', [['60', '60 min'], ['90', '90 min'], ['120', '2 h']], String(a.intervalo))}</div>
          ${time('desde', 'Desde')}
          ${time('hasta', 'Hasta')}
        </div>
        <small class="inset" style="color:var(--muted)">Si vas atrasado, te avisa más seguido.</small>
        <small class="inset" data-cubren style="color:var(--muted)">${avisoCorto()}</small>
      </div>
      <div class="glass card">
        ${toggle('sonido', 'Sonido de cristal', 'Una campanilla suave, sin alarma')}
        ${toggle('noche', 'Pausar de noche', 'Fuera del horario no avisa')}
        ${toggle('vibrar', 'Solo vibrar', 'Sin sonido en reuniones')}
      </div>
    </div>
  </div>`;
  },

  racha: () => `<div class="screen">
    ${glow('width:440px;height:440px;left:-60px;top:-100px', '56,189,248', .3)}${mar()}
    <div class="content with-nav" style="gap:12px">
      <h1>Racha de dos</h1>
      <div data-racha style="display:flex;flex-direction:column;gap:12px">${rachaContenido()}</div>
    </div>
  </div>`,

  calendario: () => {    const hoy = new Date();
    const hoyKey = dayKey(hoy);
    const inicio = Object.keys(state.days).sort()[0] || hoyKey;
    const primero = new Date(hoy.getFullYear(), hoy.getMonth() + calMes, 1);
    const dias = new Date(primero.getFullYear(), primero.getMonth() + 1, 0).getDate();
    const hueco = (primero.getDay() + 6) % 7; // la semana empieza el lunes
    const datos = (key) => (key === hoyKey ? today() : state.days[key] || { ml: 0, goal: goalOf(state.profile) });
    const pctDe = (d) => Math.round(d.ml / d.goal * 100);
    const celdas = Array.from({ length: dias }, (_, i) => {
      const key = dayKey(new Date(primero.getFullYear(), primero.getMonth(), i + 1));
      if (key < inicio || key > hoyKey) return `<span class="cal-day off"><b>${i + 1}</b></span>`;
      const d = datos(key);
      const clase = `${d.ml >= d.goal * RACHA_MIN ? ' done' : ''}${key === hoyKey ? ' today' : ''}`;
      return `<button type="button" class="cal-day${clase}" data-action="dia" data-value="${key}" aria-label="Día ${i + 1}: ${pctDe(d)} %" aria-pressed="${key === calDia}" style="--p:${Math.min(100, pctDe(d))}%"><b>${i + 1}</b></button>`;
    }).join('');

    // Resumen desde el primer día.
    let contados = 0, logrados = 0, suma = 0;
    for (let d = fechaDe(inicio); dayKey(d) <= hoyKey; d = addDays(d, 1)) {
      const x = datos(dayKey(d));
      contados++;
      suma += Math.min(100, pctDe(x));
      if (x.ml >= x.goal * RACHA_MIN) logrados++;
    }

    const elegido = calDia && calDia >= inicio && calDia <= hoyKey ? calDia : hoyKey;
    const d = datos(elegido);
    const largo = (key, extra) => new Intl.DateTimeFormat('es', { day: 'numeric', month: 'long', ...extra }).format(fechaDe(key));
    const mes = new Intl.DateTimeFormat('es', { month: 'long', year: 'numeric' }).format(primero);
    const flecha = (v, icono, label, activa) => `<button type="button" class="step" data-action="mes" data-value="${v}" aria-label="${label}"${activa ? '' : ' disabled'}>${svg(18, icono, { width: 2.2 })}</button>`;
    return `<div class="screen">
    ${glow('width:440px;height:440px;left:-120px;top:-80px', '56,189,248', .26)}${mar()}
    <div class="content">
      <div style="display:flex;align-items:center;gap:14px">${backLink('hoy')}<h1>Calendario</h1></div>
      <div class="glass card cal-summary">
        <span><b>${streak()}</b><small>racha</small></span>
        <span><b>${logrados} de ${contados}</b><small>días con 80 % o más</small></span>
        <span><b>${Math.round(suma / contados)}%</b><small>promedio</small></span>
      </div>
      <div class="glass card cal">
        <div class="cal-head">${flecha(-1, PATHS.back, 'Mes anterior', dayKey(primero).slice(0, 7) > inicio.slice(0, 7))}<span>${mes[0].toUpperCase() + mes.slice(1)}</span>${flecha(1, PATHS.chevron, 'Mes siguiente', calMes < 0)}</div>
        <div class="cal-grid">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((l) => `<span class="cal-week">${l}</span>`).join('')}${'<span></span>'.repeat(hueco)}${celdas}</div>
      </div>
      <div class="glass card cal-detail" aria-live="polite">
        <span>${largo(elegido)}</span><b>${pctDe(d)}%</b>
        <small>${fmt(d.ml)} de ${fmt(d.goal)} ml</small>
      </div>
      <span class="note" style="text-align:center">Empezaste el ${largo(inicio, { year: 'numeric' })}</span>
    </div>
  </div>`;
  },

  logros: () => {
    const racha = streak();
    let actual = 0;
    RANKS.forEach((r, i) => { if (racha >= r.dias) actual = i; });
    const rank = RANKS[actual];
    const sig = RANKS[actual + 1];
    const progreso = sig ? Math.round((racha - rank.dias) / (sig.dias - rank.dias) * 100) : 100;
    const now = new Date();
    const monday = addDays(now, -((now.getDay() + 6) % 7));
    const semana = ['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((letra, i) => {
      const key = dayKey(addDays(monday, i));
      const t = today();
      const dot = met(key)
        ? `<span class="dot done">${svg(14, PATHS.check, { width: 3 })}</span>`
        : key === dayKey(now)
          ? `<span class="dot today">${Math.round(t.ml / t.goal * 100)}%</span>`
          : '<span class="dot"></span>';
      return `<div class="day" style="--i:${i}">${dot}<span>${letra}</span></div>`;
    }).join('');
    return `<div class="screen">
    ${glow('width:460px;height:460px;left:-150px;top:-60px', '56,189,248', .26)}
    ${glow('width:360px;height:360px;right:-160px;top:380px', '252,211,77', .08)}
    ${mar()}
    <div class="content with-nav">
      <h1>Logros</h1>
      <div class="glass card-lg rank-card">
        <div style="display:flex;align-items:center;gap:16px">
          <div class="medal" style="width:88px;height:88px;flex-shrink:0">${rankArt(rank, 88)}</div>
          <div style="display:flex;flex-direction:column;gap:2px;min-width:0">
            <span style="font-size:13px;color:var(--dim)">Tu rango actual</span>
            <span style="font-family:var(--display);font-weight:700;font-size:28px;line-height:34px;color:var(--title)">${rank.nombre}</span>
            <span style="font-size:15px;color:var(--soft)"><b style="font-family:var(--round);color:var(--accent)">${racha} ${racha === 1 ? 'día' : 'días'}</b> seguidos llegando al 80 % o más</span>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <div class="bar"><div data-bar="${progreso}" style="width:0"></div></div>
          <span class="note">${sig ? `Faltan ${sig.dias - racha} días para llegar a ${sig.nombre}` : 'Llegaste al rango máximo. Mantené tu racha.'}</span>
        </div>
      </div>
      <div class="glass card" style="padding:14px 16px;display:flex;flex-direction:column;gap:10px">
        <span class="label">Esta semana</span>
        <div class="week">${semana}</div>
        <a href="#/calendario" class="cal-link">Ver calendario completo</a>
      </div>
      <div class="section">
<div class="glass card protectores">${escudos(miRacha())}<p class="note">Si un día no llegás, se usa uno solo y tu racha no se corta. Con 10 días de racha son 3 por mes, con 20 son 4 y con 30 son 5.</p></div>
        <span class="label inset">Rangos</span>
        <div class="glass card">${RANKS.map((r) => `<div class="rank">
          <div style="width:44px;height:44px;flex-shrink:0;opacity:${racha >= r.dias ? 1 : .4}">${rankArt(r, 44)}</div>
          <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px">
            <span style="font-size:17px;font-weight:600;color:var(--title)">${r.nombre} <span style="font-size:13px;font-weight:400;color:var(--dim)">· ${r.dias === 0 ? 'inicio' : r.dias === 100 ? '100+ días' : `${r.dias} días`}</span></span>
            <span class="note">${r.desc}</span>
          </div>
          ${racha >= r.dias
            ? `<span class="badge won">${svg(14, PATHS.check, { width: 3 })}Logrado</span>`
            : `<span class="badge">${svg(13, PATHS.lock, { width: 2.4 })}Faltan ${r.dias - racha}</span>`}
        </div>`).join('')}</div>
      </div>
    </div>
  </div>`;
  }
};

/* ---------- Compartir con tu pareja ---------- */

const escapar = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
let dejando = false;

function nubeTarjeta() {
  const e = Nube.estado;
  const fila = (titulo, detalle, extra = '') => `<div class="glass card nube"><div class="nube-texto"><b>${titulo}</b><small>${detalle}</small></div>${extra}</div>`;
  const boton = (accion, texto) => `<button type="button" class="nube-boton" data-action="${accion}">${texto}</button>`;
  // Toda la tarjeta lleva a la pestaña Racha, haya o no con quién compartir.
  const irse = (html) => html.replace('class="glass card nube"', 'class="glass card nube" data-action="irRacha"');
  if (e === 'no') return irse(fila('Racha compartida', 'Ahora no estás compartiendo', boton('nubeAbrir', 'Conectar')));
  if (e === 'solicitado') {
    return irse(fila(`Tu código: ${escapar(Nube.codigo)}`, Nube.error ? 'Sin conexión, reintenta solo' : 'Pasáselo a tu compañero o escribí el suyo en Racha', boton('rachaUnirme', 'Conectar')));
  }
  if (e !== 'unido') return '';
  const ver = boton('irRacha', 'Ver racha');
  const o = Nube.otro;
  if (!o) return irse(fila('Conectado', Nube.error ? 'Sin conexión, reintenta solo' : 'Todavía no hay datos de tu compañero de racha', ver));
  const hoy = o.dia === dayKey(new Date());
  const ml = hoy ? o.ml : 0;
  const pct = o.meta ? Math.round((ml / o.meta) * 100) : 0;
  return irse(fila(`${escapar(o.nombre)} · ${pct} %`,
    `${hoy ? `${fmt(ml)} de ${fmt(o.meta)} ml` : 'Hoy todavía no registró'} · racha ${o.racha} ${o.racha === 1 ? 'día' : 'días'}`, ver));
}

// Pregunta una sola vez, cuando la meta ya está guardada.
function paintNube() {
  // En medio de un deslizamiento no se redibuja, para que no se trabe.
  if (pager?.lock || pager?.fin) { setTimeout(paintNube, 500); return; }
  darSesion();
  prepararPush();
  const hueco = q('#view [data-nube]');
  if (hueco) hueco.innerHTML = nubeTarjeta();
  paintRacha();
  // La hoja de recuperar avanza sola cuando aprueban el teléfono.
  const rec = q('.recuperar[data-estado]');
  if (rec && rec.dataset.estado !== (Nube.estado || '')) abrirRecuperar();
  const preguntar = state.ready && Nube.estado === undefined && route() === 'hoy';
  let hoja = q('.nube-hoja:not(.recuperar):not(.politica):not(.mensaje)');
  if (!preguntar) { cerrarHoja(hoja); return; }
  if (hoja || q('.recuperar')) return;
  app.insertAdjacentHTML('beforeend', `<div class="nube-hoja" role="dialog" aria-modal="true" aria-labelledby="nube-titulo">
    <div class="glass card nube-caja">
      <h2 id="nube-titulo">Únete a la racha</h2>
      <input class="nube-nombre" data-nombre maxlength="24" placeholder="Tu nombre" aria-label="Tu nombre" value="${escapar(Nube.nombre)}">
      <p class="nube-aviso" data-nube-aviso></p>
      <button type="button" class="primary" data-action="nubeAceptar">Aceptar</button>
      ${NOTA_POLITICAS}
      <button type="button" class="nube-boton" data-action="nubeNo">Ahora no</button>
    </div></div>`);
}

function datosParaCompartir() {
  if (!state.ready) return null;
  const t = today();
  const logrados = Object.keys(state.days).filter(metDuo).sort().slice(-120).join(',');
  return { ml: t.ml, meta: t.goal, racha: streak(), dia: dayKey(new Date()), logrados };
}

/* ---------- Racha de dos ---------- */

// En la racha de dos cada uno tiene que tomar el 60 % de su propia meta.
const RACHA_DUO = 0.6;
const metDuo = (key) => !!state.days[key] && state.days[key].ml >= state.days[key].goal * RACHA_DUO;

// Días seguidos en que llegaron los dos. Hoy suma solo si ya llegaron los dos.
function rachaJuntos(otros) {
  const suyos = new Set(otros);
  const los2 = (k) => metDuo(k) && suyos.has(k);
  return recorrerRacha(Object.keys(state.days).filter(los2).sort()[0], los2);
}

function rachaContenido() {
  const e = Nube.estado;
  const tarjeta = (titulo, texto, extra = '') => `<div class="glass card racha-aviso"><b>${titulo}</b><p>${texto}</p>${extra}</div>`;
  if (e === 'solicitado') {
    return tarjeta(`Tu código: ${escapar(Nube.codigo)}`, 'Pasáselo a la otra persona, o escribí acá el suyo. Con que uno de los dos lo haga, quedan conectados.',
      `<input class="nube-nombre nube-codigo" data-invitacion maxlength="6" autocapitalize="characters" autocomplete="off" placeholder="SU CÓDIGO" aria-label="Código de la otra persona">
      <p class="nube-aviso" data-inv-aviso></p>
      <button type="button" class="primary" data-action="conectarCodigo">Conectar</button>
      <button type="button" class="nube-boton" data-action="nubeDejar">Cancelar</button>`);
  }
  if (e !== 'unido') {
    return tarjeta('Todavía no tenés racha compartida', 'Cómo se arma: cada uno escribe su nombre y toca «Aceptar», y le sale un código. Uno escribe el código del otro y quedan conectados.',
      `<button type="button" class="primary" data-action="rachaUnirme">Unirme</button>`);
  }
  const o = Nube.otro;
  const dejar = `<button type="button" class="nube-boton" data-action="dejarAbrir">Terminar la racha</button>`;
  if (!o) return tarjeta('Falta tu compañero', 'Cuando la otra persona abra Hydra, aparece acá.', dejar);
  const nombre = escapar(o.nombre || 'Tu compañero');
  const suyos = (o.logrados || '').split(',').filter(Boolean);
  const juntos = rachaJuntos(suyos);
  const n = juntos.n;
  const hoy = dayKey(new Date());
  const yo = today();
  // Una cápsula de agua por persona; la línea punteada es lo que pide el día.
  const ola = (clase) => `<svg class="${clase}" viewBox="0 0 720 14" preserveAspectRatio="none"><path d="M0 7${'q30-10 60 0t60 0'.repeat(6)}V14H0Z"/></svg>`;
  const vaso = (quien, ml, meta, sinDatos) => {
    const pct = meta ? Math.round((ml / meta) * 100) : 0;
    return `<figure><div class="vaso">${pct ? `<div class="agua" style="height:calc(${Math.min(100, pct)}% + 120px)">${ola('atras')}${ola('')}<i></i><i></i><i></i></div>` : ''}
      <span class="linea" style="bottom:${RACHA_DUO * 100}%"></span><b>${quien}</b><small>${pct} %</small></div>
      <figcaption>${sinDatos ? 'Sin agua hoy' : `${fmt(ml)} de ${fmt(meta)} ml`}</figcaption></figure>`;
  };
  const semana = [...Array(7)].map((_, i) => {
    const d = addDays(new Date(), i - 6);
    const k = dayKey(d);
    const cuantos = (metDuo(k) ? 1 : 0) + (suyos.includes(k) ? 1 : 0);
    return `<span class="racha-dia d${cuantos}" aria-label="${k}: ${cuantos} de 2">${'DLMMJVS'[d.getDay()]}</span>`;
  }).join('');
  const cortada = rachaCortada(n, suyos)
    ? `<div class="glass card racha-aviso"><b>Se cortó la racha</b><p>Ya no quedaban protectores. La nueva es con ${nombre} y le llega un pellizco.</p>
      <button type="button" class="primary" data-action="rachaNueva">Empezar nueva racha</button></div>`
    : '';
  return `${cortada}<div class="glass card racha-grande">
      <svg width="170" height="96" viewBox="-20 -24 250 140">
        <path d="M108 108 C 40 70 52 -6 108 30 C 164 -6 176 70 108 108 Z" fill="none" stroke="#a9d4ff" stroke-width="9" stroke-linecap="round" stroke-dasharray="70 4" opacity=".55"/>
        <g fill="#2a63ad" stroke="#d8ecff" stroke-width="2.4" stroke-linejoin="round">${BALLENA}</g>${garabatos([['destello', 214, 76, 1.4], ['cruz', 2, 96, 1.4], ['burbujas', 200, -8, 1.3]])}
      </svg>
      <b>${n}</b><small>${n === 1 ? 'día' : 'días'} juntos</small>
      <small>El día cuenta cuando cada uno toma el 60 % de su meta.</small>
      ${escudos(juntos)}
    </div>
    <div class="glass card vasos">${vaso(escapar(Nube.nombre || 'Vos'), yo.ml, yo.goal)}${o.dia === hoy ? vaso(nombre, o.ml, o.meta) : vaso(nombre, 0, o.meta, true)}</div>
    <div class="glass card racha-semana">${semana}</div>
    <button type="button" class="primary" data-action="pellizcar">Pellizcar a ${nombre}</button>
    <p class="note" style="text-align:center" data-pellizco-aviso>${Nube.instantaneo ? 'Le llega como notificación, aunque tenga Hydra cerrada.' : 'Lo verá en cuanto abra Hydra.'}</p>
    ${historialPellizcos(nombre)}
    <button type="button" class="nube-boton" data-action="nombreAbrir">Cambiar mi nombre (${escapar(Nube.nombre)})</button>
    ${dejar}`;
}

// Pellizcos de hoy, enviados y recibidos; a la medianoche la lista empieza de nuevo.
function historialPellizcos(nombre) {
  const lista = Nube.historial;
  const hora = (t) => new Date(t).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
  return `<div class="glass card historial"><b>Pellizcos de hoy</b>${lista.length
    ? `<ul>${lista.map((p) => `<li><time>${hora(p.t)}</time><span><b>${p.mio ? 'Vos' : nombre}</b> ${escapar(p.m || '¡Tomá agua!')}</span></li>`).join('')}</ul>`
    : '<p class="note">Todavía no hubo ninguno.</p>'}</div>`;
}

// El agua de las cápsulas sigue al teléfono como un líquido: tiene inercia, se pasa de largo,
// vuelve a balancearse hasta calmarse, y se encrespa si se lo sacude.
let giroActivo = false, giroMeta = 0, giro = 0, giroVel = 0, agite = 0, cuadro = 0, antes = 0;
function moverAgua(t) {
  const dt = Math.min(.033, (t - antes) / 1000 || .016);
  antes = t;
  giroVel += ((giroMeta - giro) * 42 - giroVel * 3.2) * dt; // resorte poco amortiguado
  giro += giroVel * dt;
  agite *= Math.exp(-1.6 * dt);
  const alto = 1 + Math.min(2.2, agite + Math.abs(giroVel) / 45);
  const vasos = document.querySelectorAll('.vasos');
  vasos.forEach((v) => {
    v.style.setProperty('--giro', `${giro.toFixed(2)}deg`);
    v.style.setProperty('--oleaje', alto.toFixed(2));
  });
  const quieto = Math.abs(giroVel) < .2 && Math.abs(giroMeta - giro) < .2 && agite < .03;
  cuadro = quieto || !vasos.length ? 0 : requestAnimationFrame(moverAgua);
}
function inclinarAgua(e) {
  if (!document.querySelector('.vasos')) { removeEventListener('devicemotion', inclinarAgua); giroActivo = false; return; }
  const g = e.accelerationIncludingGravity;
  if (!g || g.x === null) return;
  // Con el teléfono acostado no hay un "abajo" claro: el agua queda derecha.
  giroMeta = Math.hypot(g.x, g.y) < 3 ? 0 : Math.max(-28, Math.min(28, Math.atan2(g.x, g.y) * 180 / Math.PI));
  const a = e.acceleration;
  if (a && a.x !== null) {
    const fuerza = Math.hypot(a.x, a.y, a.z);
    if (fuerza > 1.5) { agite = Math.min(2, agite + fuerza / 40); giroVel += a.x * 1.5; }
  }
  if (!cuadro && (Math.abs(giroMeta - giro) > .4 || agite > .05)) { antes = performance.now(); cuadro = requestAnimationFrame(moverAgua); }
}
function seguirInclinacion() {
  if (giroActivo || !q('.vasos') || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  giroActivo = true;
  addEventListener('devicemotion', inclinarAgua);
}

// La racha se cortó (no quedaban protectores) y todavía no se empezó otra.
function rachaCortada(n, suyos) {
  const hoy = dayKey(new Date());
  const ultimo = Object.keys(state.days).filter((k) => k < hoy && metDuo(k) && suyos.includes(k)).sort().pop();
  return !n && ultimo && localStorage.getItem('hydra:rachaNueva') !== ultimo ? ultimo : '';
}
function paintRacha() {
  const hueco = q('[data-racha]');
  if (hueco) {
    const html = rachaContenido();
    if (hueco.dataset.html !== html) { hueco.innerHTML = html; hueco.dataset.html = html; }
    seguirInclinacion();
  }
  const llegado = Nube.pellizcoNuevo();
  if (!llegado) return;
  q('.pellizco')?.remove();
  const aviso = document.createElement('div');
  aviso.className = 'pellizco';
  aviso.setAttribute('role', 'status');
  aviso.innerHTML = `<small>${escapar(llegado.nombre)}</small>${escapar(llegado.mensaje)}`;
  app.append(aviso);
  navigator.vibrate?.([80, 60, 80]);
  setTimeout(() => aviso.remove(), 6000);
}
const FRASES_PELLIZCO = ['¡Tomá agua!', 'Un vasito por mí', 'Cuidemos la racha'];
function abrirPellizco() {
  app.insertAdjacentHTML('beforeend', `<div class="nube-hoja mensaje" role="dialog" aria-modal="true" aria-labelledby="pel-titulo">
    <div class="glass card nube-caja">
      <h2 id="pel-titulo">Pellizcar a ${escapar(Nube.otro?.nombre || 'tu compañero')}</h2>
      <div class="frases">${FRASES_PELLIZCO.map((f) => `<button type="button" data-action="frasePellizco" data-value="${f}">${f}</button>`).join('')}</div>
      <input class="nube-nombre" data-mensaje maxlength="80" placeholder="O escribí tu mensaje" aria-label="Mensaje">
      <p class="nube-aviso" data-pel-aviso></p>
      <button type="button" class="primary" data-action="enviarPellizco">Enviar pellizco</button>
      <button type="button" class="nube-boton" data-action="pellizcoNo">Cancelar</button>
    </div></div>`);
}

/* ---------- Copia de seguridad ---------- */

function datosParaRespaldar() {
  if (!state.ready) return null;
  const { profile, ready, days, avisos } = state;
  return { profile, ready, days, avisos };
}

// Suma la copia a lo que haya en el teléfono; de cada día queda el que tenga más agua.
function restaurar(copia) {
  const days = { ...copia.days };
  Object.entries(state.days).forEach(([k, d]) => { if (!days[k] || d.ml > days[k].ml) days[k] = d; });
  state = {
    profile: { ...DEFAULTS.profile, ...copia.profile },
    ready: !!copia.ready,
    days,
    avisos: { ...DEFAULTS.avisos, ...copia.avisos }
  };
  draft = null;
  save();
}

// Políticas de uso: tienen que describir exactamente lo que hacen nube.js y firestore.rules.
const NOTA_POLITICAS = '<p class="nube-nota">Tu agua y tu racha se comparten. <button type="button" class="nube-enlace" data-action="politicaAbrir">Políticas de uso</button></p>';
const POLITICA = [
  ['Qué es Hydra', 'Una aplicación personal para tomar agua, sin fines de lucro. No tiene publicidad y tus datos no se venden.'],
  ['Es voluntario', 'Podés tocar «Ahora no» y usar Hydra igual: en ese caso tus datos quedan solo en tu teléfono.'],
  ['Qué ve la otra persona', 'Si aceptás, la persona con la que compartís la racha ve tu nombre, el agua que tomaste hoy, tu meta, tu racha, los días en que tomaste al menos el 60 % de tu meta y los pellizcos que le mandes, con su mensaje. Para avisarle también ve un identificador técnico de tu teléfono para notificaciones.'],
  ['Copia de seguridad', 'También se guardan tu peso, altura, edad y género, tu historial de agua y tus horarios de avisos, para recuperarlos con tu código. La otra persona no los ve en la app.'],
  ['Quién administra los datos', 'La racha se arma con un código y es solo de dos teléfonos. La persona que administra Hydra puede ver todo lo guardado, incluida la copia de seguridad, y cambiar qué teléfonos participan.'],
  ['Dónde se guardan', 'Lo que anotás desde la notificación o el widget se sube aunque Hydra esté cerrada. Se guarda en un proyecto privado de la aplicación en Google Firebase, en servidores de Estados Unidos. Los pellizcos se entregan con el servicio de notificaciones de Google, a través de un envío alojado en la cuenta de quien administra Hydra. Google puede registrar datos técnicos, como la dirección IP. No se recoge tu ubicación. Para avisarte de versiones nuevas, la app de Android consulta la página de descargas en GitHub, que puede registrar tu dirección IP.'],
  ['Tu código de recuperación', 'Quien tenga tu código y un teléfono aprobado puede recuperar tu copia. No lo compartas.'],
  ['Cómo dejar de compartir', 'Tocá «Terminar la racha» al final de la pestaña Racha: se termina para los dos, se borra tu agua compartida y no se envía nada más. La copia de seguridad se conserva hasta que pidas borrarla.'],
  ['Borrar o consultar tus datos', 'Pedíselo a quien administra Hydra (quien te la instaló): puede mostrarte o borrar todo lo tuyo.']
];

function abrirPolitica() {
  document.activeElement?.blur();
  app.insertAdjacentHTML('beforeend', `<div class="nube-hoja politica" role="dialog" aria-modal="true" aria-labelledby="pol-titulo">
    <div class="glass card nube-caja">
      <h2 id="pol-titulo">Políticas de uso</h2>
      <div class="politica-texto">${POLITICA.map(([t, p]) => `<h3>${t}</h3><p>${p}</p>`).join('')}</div>
      <button type="button" class="primary" data-action="politicaNo">Entendido</button>
    </div></div>`);
}

// Mientras se escribe, la hoja se desliza arriba (el teclado tapa la parte de abajo).
// Solo cuenta el campo de texto: tocar un botón no la mueve.
function acomodarHoja() {
  const campo = document.activeElement?.matches('.nube-hoja input') ? document.activeElement : null;
  document.querySelectorAll('.nube-hoja .nube-caja').forEach((caja) => {
    const arriba = campo && caja.contains(campo) ? caja.offsetTop - parseFloat(getComputedStyle(caja.parentElement).paddingTop) : 0;
    caja.style.translate = arriba > 0 ? `0 ${-arriba}px` : '';
  });
}
document.addEventListener('focusin', acomodarHoja);
document.addEventListener('focusout', () => setTimeout(acomodarHoja));
window.addEventListener('resize', acomodarHoja);
// Tocar un botón con el teclado abierto no le quita el foco al campo: así la hoja no se escapa del dedo.
document.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.nube-hoja button') && document.activeElement?.matches('.nube-hoja input')) e.preventDefault();
});

// La hoja sale deslizándose antes de quitarse.
function cerrarHoja(el) {
  if (!el) return;
  if (el.querySelector('.nube-caja')?.style.translate) el.classList.add('arriba');
  if (el.contains(document.activeElement)) document.activeElement.blur();
  el.classList.remove('nube-hoja', 'recuperar');
  el.classList.add('nube-sale');
  setTimeout(() => el.remove(), 260);
}

function hojaRecuperar(titulo, cuerpo, extra = '') {
  q('.nube-hoja')?.remove();
  app.insertAdjacentHTML('beforeend', `<div class="nube-hoja recuperar" ${extra} role="dialog" aria-modal="true" aria-labelledby="rec-titulo">
    <div class="glass card nube-caja">
      <h2 id="rec-titulo">${titulo}</h2>
      ${cuerpo}
      <p class="nube-aviso" data-rec-aviso></p>
      <button type="button" class="nube-boton" data-action="recuperarNo">Cerrar</button>
    </div></div>`);
}

const campoCodigo = '<input class="nube-nombre nube-codigo" data-codigo maxlength="12" autocapitalize="characters" autocomplete="off" aria-label="Código">';

// Recuperar pide primero que el teléfono esté aprobado; después, el código.
function abrirRecuperar() {
  const e = Nube.estado;
  const extra = `data-estado="${e || ''}"`;
  if (e === 'unido') {
    hojaRecuperar('Recuperar mis datos', `<p>Escribí tu código de recuperación.</p>${campoCodigo}
      <button type="button" class="primary" data-action="recuperarYa">Recuperar</button>`, extra);
  } else if (e === 'solicitado') {
    hojaRecuperar(`Tu código: ${escapar(Nube.codigo)}`, '<p>Primero conectá este teléfono desde Racha. Si es un teléfono nuevo y la racha ya estaba armada, pedile a quien administra Hydra que lo apruebe.</p>', extra);
  } else {
    hojaRecuperar('Recuperar mis datos', `<p>Primero hay que aprobar este teléfono. Escribí tu nombre.</p>
      <input class="nube-nombre" data-nombre maxlength="24" placeholder="Tu nombre" aria-label="Tu nombre" value="${escapar(Nube.nombre)}">
      <button type="button" class="primary" data-action="nubeAceptar">Pedir aprobación</button>${NOTA_POLITICAS}`, extra);
  }
}
/* ---------- Movimiento ---------- */

const app = document.getElementById('app');
const q = (sel) => app.querySelector(sel);

// Reinicia una animación de CSS sobre el mismo elemento.
function bump(el, cls) {
  if (!el || reduceMotion) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

// Marca un botón como activo dentro de su grupo sin redibujar (así la transición se ve).
// Marca deslizante de los selectores, igual que la píldora de la barra de abajo.
function movePill(seg) {
  const on = seg.querySelector('button[aria-pressed="true"]');
  const pill = seg.querySelector('.seg-pill');
  if (!on || !pill) return null;
  const to = [on.offsetLeft, on.offsetWidth];
  pill.style.width = `${to[1]}px`;
  pill.style.transform = `translateX(${to[0]}px)`;
  return to;
}

// Coloca las marcas tras dibujar. Si el selector ya estaba en pantalla (prev), parte de donde
// estaba y se desliza hasta la opción nueva; si no, aparece directamente en su sitio.
function placePills(root, prev = {}) {
  root.querySelectorAll('.segmented').forEach((seg) => {
    const pill = seg.querySelector('.seg-pill');
    const from = prev[seg.querySelector('button')?.dataset.action];
    pill.style.transition = 'none';
    if (from) { pill.style.width = `${from[1]}px`; pill.style.transform = `translateX(${from[0]}px)`; }
    else movePill(seg);
    void pill.offsetWidth; // fija el punto de partida
    pill.style.transition = '';
    movePill(seg);
  });
}

function setPressed(button) {
  button.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
  movePill(button.parentElement);
}

const counters = new WeakMap();
function countTo(el, to, ms = 900) {
  cancelAnimationFrame(counters.get(el));
  const from = Number(el.textContent.replace(/\./g, '')) || 0;
  if (reduceMotion || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / ms);
    el.textContent = fmt(Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3))));
    if (k < 1) counters.set(el, requestAnimationFrame(step));
  };
  counters.set(el, requestAnimationFrame(step));
}

// Actualiza la pantalla "Hoy" sobre el mismo DOM: el anillo y la cifra se animan solos.
function paintHoy(pulse) {
  const ring = q('[data-ring]');
  if (!ring) return;
  const t = today();
  const pct = Math.min(1, t.ml / t.goal);
  const falta = Math.max(0, t.goal - t.ml);
  const n = streak();
  ring.style.opacity = pct > 0 ? 1 : 0;
  ring.style.strokeDasharray = `${(pct * CIRC).toFixed(1)} ${CIRC}`;
  countTo(q('[data-ml]'), t.ml);
  q('[data-goal]').textContent = `de ${fmt(t.goal)} ml`;
  q('[data-pct]').textContent = `${Math.round(pct * 100)}% de tu meta`;
  q('[data-falta]').textContent = falta ? `Faltan ${fmt(falta)} ml` : '¡Meta cumplida!';
  const label = `${n} ${n === 1 ? 'día' : 'días'}`;
  const chip = q('[data-streak]');
  if (chip.textContent !== label) { chip.textContent = label; bump(q('[data-streak-link]'), 'pop'); }
  q('[data-streak-link]').setAttribute('aria-label', `Racha de ${label}, ver logros`);
  if (pulse) {
    bump(q('.ring'), 'splash');
    if (!falta) bump(q('[data-ringcard]'), 'celebrate');
  }
}

function paintTabs(name) {
  const bar = q('.tabs');
  // Antes de guardar la primera meta, Perfil es el paso inicial: sin barra.
  const i = name === 'meta' && !state.ready ? -1 : TAB_ROUTES.indexOf(name);
  bar.classList.toggle('hidden', i < 0);
  bar.querySelectorAll('[data-tab]').forEach((a) => {
    if (a.dataset.tab === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  if (i >= 0) bar.querySelector('.tab-pill').style.transform = `translateX(${i * PASO_TAB}px)`;
}

function paintSave() {
  const b = q('[data-save]');
  const blocked = draft.modo === 'propia' && !draft.acepto;
  b.disabled = blocked;
  b.classList.toggle('disabled', blocked);
  b.textContent = blocked ? 'Aceptá el aviso para guardar' : 'Guardar y empezar';
  if (blocked) b.removeAttribute('data-action'); else b.dataset.action = 'guardar';
}

/* ---------- Navegación y eventos ---------- */

function route() {
  const name = location.hash.replace('#/', '');
  if (screens[name]) return name;
  return state.ready ? 'hoy' : 'portada';
}

// Redibuja conservando la posición de scroll y el foco. Con animate, la pantalla entra con movimiento.
function render({ keep = true, animate = false } = {}) {
  const view = q('#view');
  const name = route();
  const scroll = keep ? view.querySelector('.screen')?.scrollTop : 0;
  const el = keep && app.contains(document.activeElement) ? document.activeElement : null;
  const focus = el?.dataset.action
    ? `[data-action="${el.dataset.action}"]${el.dataset.value ? `[data-value="${el.dataset.value}"]` : ''}`
    : null;
  // Dónde estaba cada marca antes de redibujar, para deslizarla desde ahí.
  const prevPills = {};
  if (keep) view.querySelectorAll('.segmented').forEach((seg) => {
    const pill = seg.querySelector('.seg-pill');
    const x = new DOMMatrixReadOnly(getComputedStyle(pill).transform).m41;
    prevPills[seg.querySelector('button')?.dataset.action] = [x, pill.offsetWidth];
  });
  view.innerHTML = screens[name](animate);
  placePills(view, prevPills);
  const screen = view.firstElementChild;
  if (animate) screen.classList.add('enter');
  if (scroll) screen.scrollTop = scroll;
  if (focus) view.querySelector(focus)?.focus({ preventScroll: true });
  paintTabs(name);
  paintNube();
  // Dos cuadros después, para que el navegador vea el valor inicial y anime hacia el final.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    view.querySelectorAll('[data-bar]').forEach((b) => { b.style.width = `${b.dataset.bar}%`; });
    if (name === 'hoy' && animate) paintHoy(false);
  }));
}

// Burbujas o corazones que suben desde un botón.
function flotar(desde, tipo, cuantos) {
  if (!desde || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (lite) cuantos = Math.ceil(cuantos * .6);
  const a = app.getBoundingClientRect(), b = desde.getBoundingClientRect();
  for (let i = 0; i < cuantos; i++) {
    const s = document.createElement('span');
    const lado = 7 + Math.random() * (tipo === 'corazon' ? 16 : 11);
    s.className = tipo;
    s.setAttribute('aria-hidden', 'true');
    s.textContent = tipo === 'corazon' ? '♥' : '';
    s.style.cssText = `left:${b.left - a.left + Math.random() * b.width}px;top:${b.top - a.top + b.height * .4}px;` + (tipo === 'corazon' ? `font-size:${lado + 6}px` : `width:${lado}px;height:${lado}px`);
    app.append(s);
    s.animate([{ transform: 'translate(0,0) scale(.5)', opacity: 0 }, { opacity: .95, offset: .15 }, { transform: `translate(${Math.random() * 60 - 30}px,${-90 - Math.random() * 150}px) scale(1.15)`, opacity: 0 }],
      { duration: 900 + Math.random() * 700, delay: Math.random() * 220, easing: 'cubic-bezier(.2,.7,.4,1)', fill: 'backwards' }).onfinish = () => s.remove();
  }
}

const actions = {
  mes: (v) => { calMes += Number(v); calDia = null; },
  dia: (v) => { calDia = v; },
  genero: (v, b) => { draft.genero = v; setPressed(b); paintAuto(); return false; },
  modo: (v) => { draft.modo = v; },
  ajustar: (v) => {
    draft.meta = clamp(Math.round((draft.meta + Number(v)) * 1000) / 1000, 0.5, 6);
    const ml = Math.round(draft.meta * 1000);
    const big = q('.goal-card .big');
    big.textContent = `${litros(ml)} L`;
    q('[data-vasos]').textContent = `≈ ${Math.round(ml / VASO)} vasos de 200 ml · de 0,5 a 6 L`;
    q('[data-field="metaml"]').value = ml;
    bump(big, 'pop');
    return false;
  },
  guardar: () => {
    state.profile = { ...draft };
    state.ready = true;
    const key = dayKey(new Date());
    if (state.days[key]) state.days[key].goal = goalOf(state.profile);
    save();
    location.hash = '#/hoy';
    return false;
  },
  sumar: (v) => {
    const t = today();
    state.days[dayKey(new Date())] = { ml: t.ml + Number(v), goal: t.goal };
    save();
    paintHoy(true);
    flotar(q(`[data-action="sumar"][data-value="${v}"]`), 'burbuja', 6 + Number(v) / 50);
    schedule(); // el próximo aviso toma el progreso nuevo
    return false;
  },
  intervalo: (v, b) => { state.avisos.intervalo = Number(v); save(); schedule(); setPressed(b); q('[data-cubren]').textContent = avisoCorto(); return false; },
  alternar: (v, b) => {
    state.avisos[v] = !state.avisos[v];
    save(); schedule();
    b.setAttribute('aria-checked', String(state.avisos[v]));
    return false;
  },
  permiso: () => {
    if (native) {
      LN.requestPermissions().then((r) => { nativePerm = r.display; render(); schedule(); });
    } else {
      Notification.requestPermission().then(() => render());
    }
    return false;
  },
  probar: (v, b) => { bump(b, 'pop'); if (native) testNative(); else remind(); return false; },
  nubeAceptar: (v, b) => {
    const nombre = q('[data-nombre]').value.trim();
    const aviso = q('[data-nube-aviso]') || q('[data-rec-aviso]');
    if (!nombre) { aviso.textContent = 'Escribí tu nombre para que te reconozca.'; return false; }
    b.disabled = true;
    aviso.textContent = 'Conectando…';
    Nube.aceptar(nombre).then(() => {
      if (Nube.estado !== undefined) return;
      b.disabled = false;
      const a = q('[data-nube-aviso]') || q('[data-rec-aviso]');
      if (a) a.textContent = 'No se pudo conectar. Revisá internet y probá de nuevo.';
    });
    return false;
  },
  nubeNo: () => { Nube.ahoraNo(); return false; },
  recuperarAbrir: () => { abrirRecuperar(); return false; },
  recuperarNo: () => { cerrarHoja(q('.recuperar')); paintNube(); return false; },
  recuperarYa: (v, b) => {
    const aviso = q('[data-rec-aviso]');
    b.disabled = true;
    aviso.textContent = 'Buscando…';
    Nube.recuperar(q('[data-codigo]').value).then((copia) => {
      if (!copia) { b.disabled = false; aviso.textContent = 'Ese código no existe. Revisalo.'; return; }
      draft = null;
      restaurar(copia);
      cerrarHoja(q('.recuperar'));
      if (route() === 'hoy') render({ keep: false, animate: true }); else location.hash = '#/hoy';
      schedule();
    }).catch(() => { b.disabled = false; aviso.textContent = 'No se pudo conectar. Revisá internet.'; });
    return false;
  },
  politicaAbrir: () => { abrirPolitica(); return false; },
  politicaNo: () => { cerrarHoja(q('.politica')); return false; },
  codigoAbrir: () => {
    hojaRecuperar('Mi código de recuperación', `<p>Elegí uno que recuerdes, de 4 a 12 letras o números.</p>${campoCodigo}
      <button type="button" class="primary" data-action="codigoGuardar">Guardar código</button>`);
    return false;
  },
  codigoGuardar: (v, b) => {
    const aviso = q('[data-rec-aviso]');
    b.disabled = true;
    aviso.textContent = 'Guardando…';
    Nube.cambiarCodigo(q('[data-codigo]').value).then((r) => {
      if (r !== 'ok') { b.disabled = false; aviso.textContent = r === 'corto' ? 'Tiene que tener de 4 a 12 letras o números.' : 'Ese código ya está en uso.'; return; }
      cerrarHoja(q('.recuperar'));
      render();
    }).catch(() => { b.disabled = false; aviso.textContent = 'No se pudo guardar. Revisá internet.'; });
    return false;
  },
  nubeAbrir: () => { Nube.volverAPreguntar(); return false; },
  // Desliza hasta la pestaña Racha, igual que al tocar la barra.
  irRacha: () => { q('[data-tab="racha"]').click(); return false; },
  nombreAbrir: () => {
    hojaRecuperar('Cambiar mi nombre', `<p>Así te ve la otra persona.</p><input class="nube-nombre" data-nuevo-nombre maxlength="24" aria-label="Tu nombre" value="${escapar(Nube.nombre)}">
      <button type="button" class="primary" data-action="nombreGuardar">Guardar</button>`);
    return false;
  },
  nombreGuardar: () => {
    const nombre = q('[data-nuevo-nombre]').value.trim();
    if (!nombre) { q('[data-rec-aviso]').textContent = 'Escribí tu nombre.'; return false; }
    Nube.cambiarNombre(nombre);
    cerrarHoja(q('.recuperar'));
    render();
    return false;
  },
  // La hoja para unirse se muestra en Hoy; el código se escribe en Racha.
  rachaUnirme: () => {
    if (Nube.estado === 'solicitado') return actions.irRacha();
    if (Nube.estado === 'no') Nube.volverAPreguntar();
    location.hash = '#/hoy';
    return false;
  },
  conectarCodigo: (v, b) => {
    const aviso = q('[data-inv-aviso]');
    b.disabled = true;
    aviso.textContent = 'Conectando…';
    Nube.conectar(q('[data-invitacion]').value).then((r) => {
      if (r === 'ok') { flotar(b, 'corazon', 16); return; }
      b.disabled = false;
      aviso.textContent = { noexiste: 'Ese código no existe. Revisalo.', propio: 'Ese es tu código: escribí el de la otra persona.', llena: 'La racha ya está completa.' }[r] || 'No se pudo conectar. Revisá internet.';
    });
    return false;
  },
  pellizcar: () => { abrirPellizco(); return false; },
  pellizcoNo: () => { cerrarHoja(q('.mensaje')); return false; },
  frasePellizco: (v) => { q('[data-mensaje]').value = v; return false; },
  enviarPellizco: (v, b) => {
    const aviso = q('[data-pel-aviso]');
    b.disabled = true;
    aviso.textContent = 'Enviando…';
    Nube.pellizcar(q('[data-mensaje]').value).then((ok) => {
      if (ok) flotar(q('[data-action="pellizcar"]'), 'corazon', 14);
      if (!ok) { b.disabled = false; aviso.textContent = 'No se pudo enviar. Revisá internet.'; return; }
      cerrarHoja(q('.mensaje'));
      paintRacha(); // para que aparezca en el historial
      const a = q('[data-pellizco-aviso]');
      if (a) a.textContent = ok === 'ya' ? '¡Pellizco enviado! Ya le sonó el teléfono.' : 'Pellizco guardado. Lo verá al abrir Hydra.';
    });
    return false;
  },
  // Solo para retirar el código antes de tener compañero.
  nubeDejar: () => { Nube.dejar(); return false; },
  // Terminar una racha borra la de los dos: hay que escribirlo para confirmar.
  dejarAbrir: () => {
    hojaRecuperar('¿Terminar la racha?', `<p>Se termina para los dos y no se puede deshacer. Para confirmar, escribí TERMINAR.</p>
      <input class="nube-nombre" data-terminar maxlength="10" autocapitalize="characters" autocomplete="off" aria-label="Escribí TERMINAR">
      <button type="button" class="primary" data-action="recuperarNo">Seguir con la racha</button>
      <button type="button" class="nube-boton peligro" data-action="dejarConfirmar">Terminar para los dos</button>`);
    return false;
  },
  dejarConfirmar: () => {
    if (q('[data-terminar]').value.trim().toUpperCase() !== 'TERMINAR') { q('[data-rec-aviso]').textContent = 'Escribí TERMINAR para confirmar.'; return false; }
    if (dejando) return false;
    dejando = true;
    cerrarHoja(q('.recuperar'));
    Nube.dejar().then(() => { dejando = false; paintNube(); });
    return false;
  },
  rachaNueva: (v, b) => {
    const suyos = (Nube.otro?.logrados || '').split(',');
    const ultimo = rachaCortada(0, suyos);
    b.disabled = true;
    // El aviso se guarda solo si el pellizco salió; si no, el botón queda para reintentar.
    Nube.pellizcar('¡Empecemos una racha nueva!').then((ok) => {
      if (!ok) { b.disabled = false; b.textContent = 'Sin internet. Reintentar'; return; }
      if (ultimo) localStorage.setItem('hydra:rachaNueva', ultimo);
      paintRacha();
    });
    return false;
  }
};

app.addEventListener('click', (e) => {
  const button = e.target.closest('[data-action]');
  if (!button || button.disabled) return;
  if (actions[button.dataset.action](button.dataset.value, button) !== false) render();
});

app.addEventListener('input', (e) => {
  const key = e.target.dataset.field;
  if (!key || key === 'acepto') return;
  if (key === 'metaml') { // meta propia escrita en mililitros
    const ml = clamp(Math.round(Number(e.target.value) || 0), 500, 6000);
    draft.meta = ml / 1000;
    q('.goal-card .big').textContent = `${litros(ml)} L`;
    q('[data-vasos]').textContent = `≈ ${Math.round(ml / VASO)} vasos de 200 ml · de 0,5 a 6 L`;
    return;
  }
  draft[key] = e.target.value;
  paintAuto(); // solo la estimación, para no perder el cursor
});

// Refresca la meta automática de "Tu meta" cuando cambia algún dato.
function paintAuto() {
  const big = q('[data-auto-liters]');
  if (!big || !draft) return;
  const ml = autoGoal(draft);
  const nuevo = `${litros(ml)} L`;
  if (big.textContent !== nuevo) { big.textContent = nuevo; bump(big, 'pop'); }
  q('[data-auto-note]').textContent = `≈ ${Math.round(ml / VASO)} vasos de 200 ml · según tus datos`;
}

// Al salir del campo de ml, deja el valor dentro del rango permitido.
app.addEventListener('focusout', (e) => {
  if (e.target.dataset && e.target.dataset.field === 'metaml' && draft) e.target.value = Math.round(draft.meta * 1000);
});

app.addEventListener('change', (e) => {
  const { field, aviso } = e.target.dataset;
  if (field === 'acepto') { draft.acepto = e.target.checked; paintSave(); }
  if (aviso && e.target.value) { state.avisos[aviso] = e.target.value; save(); schedule(); }
});

window.addEventListener('hashchange', () => {
  draft = null;
  calMes = 0;
  calDia = null;
  // Si la sección ya se vio deslizando, se dibuja igual que estaba, sin repetir la entrada.
  const quiet = quietRender;
  quietRender = false;
  pager = null;
  render({ keep: false, animate: !quiet });
});

/* ---------- Deslizar entre secciones ---------- */
// Hoy, Logros, Avisos y Perfil forman un carrusel igual que la barra de abajo: la pantalla sigue al dedo,
// la vecina asoma por el lado y la píldora de la barra se mueve en la misma proporción
// (la pantalla recorre todo el ancho cuando la píldora recorre un botón). Tocar la barra hace
// el mismo deslizamiento.

let pager = null;         // gesto o animación en curso
let quietRender = false;  // la próxima navegación ya se vio: no repetir la animación de entrada
const PAGER_MOVE = 'transform .36s cubic-bezier(.22,1,.36,1)';
const pill = () => q('.tab-pill');

function pagerNeighbor(view, j, dir) {
  const holder = document.createElement('div');
  holder.innerHTML = screens[TAB_ROUTES[j]](false);
  const el = holder.firstElementChild;
  el.classList.add('pager');
  el.setAttribute('aria-hidden', 'true');
  el.style.transition = 'none';
  el.style.transform = `translateX(${dir * view.clientWidth}px)`;
  el.querySelectorAll('[data-bar]').forEach((b) => { b.style.width = `${b.dataset.bar}%`; });
  view.appendChild(el);
  placePills(el);
  return el;
}

function markTab(name) {
  q('.tabs').querySelectorAll('[data-tab]').forEach((a) => {
    if (a.dataset.tab === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

// Termina el recorrido hacia la sección j y después dibuja la pantalla de verdad.
function pagerGo(view, cur, nb, j, dir) {
  cur.style.transition = PAGER_MOVE;
  nb.style.transition = PAGER_MOVE;
  void nb.offsetWidth; // fija el punto de partida antes de animar
  cur.style.transform = `translateX(${-dir * view.clientWidth}px)`;
  nb.style.transform = 'translateX(0)';
  pill().style.transition = '';
  paintTabs(TAB_ROUTES[j]);
  setTimeout(() => {
    quietRender = true;
    const target = `#/${TAB_ROUTES[j]}`;
    if (location.hash === target) { pager = null; quietRender = false; render({ keep: false }); } else location.hash = target;
  }, 340);
}

// El gesto se suelta sin pasar el umbral: todo vuelve a su sitio.
function pagerBack(g) {
  const view = q('#view');
  g.cur.style.transition = PAGER_MOVE;
  g.cur.style.transform = 'translateX(0)';
  if (g.nb) { g.nb.style.transition = PAGER_MOVE; g.nb.style.transform = `translateX(${g.dir * view.clientWidth}px)`; }
  pill().style.transition = '';
  paintTabs(TAB_ROUTES[g.i]);
  setTimeout(() => {
    g.nb?.remove();
    g.cur.style.transition = ''; g.cur.style.transform = ''; g.cur.style.willChange = '';
    if (pager === g) pager = null;
  }, 380);
}

function initPager() {
  const view = q('#view');

  view.addEventListener('pointerdown', (e) => {
    if (pager || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const i = TAB_ROUTES.indexOf(route());
    if (i < 0 || !state.ready || e.target.closest('input, textarea, select')) return;
    pager = { id: e.pointerId, i, x: e.clientX, y: e.clientY, lock: false, x0: 0, dx: 0, v: 0, lx: 0, lt: 0,
      cur: view.firstElementChild, nb: null, dir: 0, near: i, w: view.clientWidth };
  });

  view.addEventListener('pointermove', (e) => {
    const g = pager;
    if (!g || g.id !== e.pointerId || g.fin) return;
    if (!g.lock) {
      const ax = Math.abs(e.clientX - g.x), ay = Math.abs(e.clientY - g.y);
      // Un toque con el dedo casi nunca queda quieto: hasta 18 px de costado sigue siendo un toque.
      if (ax < 18 && ay < 10) return;
      if (ax <= ay * 1.3) { pager = null; return; } // gesto vertical: es scroll, no es nuestro
      g.lock = true; g.x0 = e.clientX; g.lx = e.clientX; g.lt = e.timeStamp;
      try { view.setPointerCapture(e.pointerId); } catch { /* sin captura el gesto sigue funcionando */ }
      g.cur.style.transition = 'none';
      g.cur.style.willChange = 'transform';
      pill().style.transition = 'none';
    }
    const dt = e.timeStamp - g.lt;
    if (dt > 0) { g.v = 0.7 * g.v + 0.3 * ((e.clientX - g.lx) / dt); g.lx = e.clientX; g.lt = e.timeStamp; }
    let dx = e.clientX - g.x0;
    const dir = dx < 0 ? 1 : dx > 0 ? -1 : 0;
    if (dir && dir !== g.dir) { // cambió de lado: prepara la sección vecina de ese lado
      g.nb?.remove(); g.nb = null; g.dir = dir;
      const j = g.i + dir;
      if (j >= 0 && j < TAB_ROUTES.length) g.nb = pagerNeighbor(view, j, dir);
    }
    if (!g.nb) dx *= 0.28; // en el borde no hay vecina: la pantalla "estira" y vuelve
    g.dx = dx;
    g.cur.style.transform = `translateX(${dx}px)`;
    if (g.nb) g.nb.style.transform = `translateX(${g.dir * g.w + dx}px)`;
    const p = clamp(-dx / g.w, -1, 1);
    pill().style.transform = `translateX(${(g.i + p) * PASO_TAB}px)`;
    const near = g.i + (Math.abs(p) > 0.5 && g.nb ? g.dir : 0); // la etiqueta activa cambia al pasar la mitad
    if (near !== g.near) { g.near = near; markTab(TAB_ROUTES[near]); }
  });

  const end = (e) => {
    const g = pager;
    if (!g || g.id !== e.pointerId || g.fin) return;
    if (!g.lock) { pager = null; return; } // fue un toque: sigue su curso normal
    g.fin = true;
    const rapido = Math.abs(g.v) > 0.45 && Math.sign(g.v) === Math.sign(g.dx) && Math.abs(g.dx) > 24;
    const pasa = g.nb && e.type === 'pointerup' && (Math.abs(g.dx) > g.w * 0.28 || rapido);
    if (pasa) pagerGo(view, g.cur, g.nb, g.i + g.dir, g.dir); else pagerBack(g);
  };
  view.addEventListener('pointerup', end);
  view.addEventListener('pointercancel', end);

  // Tocar la barra desliza igual que con el dedo, en la dirección de la píldora.
  q('.tabs').addEventListener('click', (e) => {
    const a = e.target.closest('[data-tab]');
    if (!a) return;
    const i = TAB_ROUTES.indexOf(route());
    const j = TAB_ROUTES.indexOf(a.dataset.tab);
    if (!state.ready || i < 0 || j < 0 || i === j) return; // las demás van por su camino normal
    e.preventDefault();
    if (pager) return;
    const dir = j > i ? 1 : -1;
    const cur = view.firstElementChild;
    pager = { fin: true, i, cur, nb: null, dir };
    pagerGo(view, cur, pagerNeighbor(view, j, dir), j, dir);
  });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && route() !== 'meta') render(); });

/* ---------- Sonido y avisos (mientras la app está abierta) ---------- */

let audioCtx;
function audio() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  audioCtx = audioCtx || new Ctx();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
// Los navegadores solo dejan sonar tras un toque: se prepara el audio en el primero.
document.addEventListener('pointerdown', audio, { passive: true });

// Tono "cristal": campanilla de tres notas (do, mi, sol), igual que cristal.wav en Android.
function playTone() {
  const ctx = audio();
  if (!ctx) return;
  const now = ctx.currentTime + 0.02;
  [[0, 1046.5, 0.35], [0.14, 1318.5, 0.35], [0.28, 1568, 0.45]].forEach(([delay, freq, caida]) => {
    const t = now + delay;
    [[1, 0.22], [2, 0.055]].forEach(([armonico, volumen]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq * armonico;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(volumen, t + 0.005);
      gain.gain.setTargetAtTime(0.0001, t + 0.005, caida);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 1.3);
    });
  });
}

let timer;

async function remind() {
  const a = state.avisos;
  const visible = document.visibilityState === 'visible';
  if (a.vibrar) navigator.vibrate?.([120, 80, 120]);
  else if (a.sonido) playTone();
  if ('Notification' in window && Notification.permission === 'granted') {
    const reg = await navigator.serviceWorker?.getRegistration();
        const titulo = frase();
    // Con la app a la vista suena el tono de Hydra; si no, el sistema usa el suyo.
    const options = { body: reminderBody(), icon: 'icons/icon-192.png', tag: 'hydra', renotify: true, vibrate: [120, 80, 120], silent: visible || a.vibrar || !a.sonido };
    if (reg) reg.showNotification(titulo, options);
    else new Notification(titulo, options);
  }
}

/* ---------- Avisos nativos (Android) ---------- */

// Un canal por modo: en Android el sonido lo fija el canal, no cada aviso.
const CANALES = { sonido: 'hydra-cristal-v1', vibrar: 'hydra-vibrar-v1', silencio: 'hydra-silencio-v1' };
const canalActual = () => (state.avisos.vibrar ? CANALES.vibrar : state.avisos.sonido ? CANALES.sonido : CANALES.silencio);

async function initNative() {
  try {
    // Android no deja cambiar el sonido de un canal ya creado: canal nuevo y fuera el de la ola.
    await LN.deleteChannel({ id: 'hydra-ola-v1' }).catch(() => {});
    await LN.createChannel({ id: CANALES.sonido, name: 'Avisos con sonido de cristal', description: 'Recordatorios para tomar agua', importance: 4, sound: 'cristal.wav', vibration: true, visibility: 1 });
    await LN.createChannel({ id: CANALES.vibrar, name: 'Avisos solo con vibración', description: 'Recordatorios sin sonido', importance: 4, vibration: true, visibility: 1 });
    await LN.createChannel({ id: CANALES.silencio, name: 'Avisos en silencio', description: 'Recordatorios sin sonido ni vibración', importance: 2, visibility: 1 });
    nativePerm = (await LN.checkPermissions()).display;
  } catch (err) { console.warn('Avisos nativos no disponibles', err); }
  Cap.Plugins.StatusBar?.setStyle({ style: 'DARK' }).catch(() => {});
  Cap.Plugins.StatusBar?.setBackgroundColor({ color: '#050c16' }).catch(() => {});
}

// Suma a la app lo que se anotó con los botones de las notificaciones.
async function recogerRegistros() {
  const { registros = [] } = await HA.recoger();
  registros.forEach(({ dia, ml }) => {
    const d = state.days[dia] || { ml: 0, goal: goalOf(state.profile) };
    state.days[dia] = { ml: d.ml + Number(ml), goal: d.goal };
  });
  if (!registros.length) return;
  save();
  if (route() !== 'meta') render();
}

// Deja programados los próximos avisos; Android los entrega aunque la app esté cerrada.
async function programarNativo() {
  try {
    // Avisos que dejaron programados las versiones anteriores (sin botones).
    const viejos = await LN.getPending();
    if (viejos.notifications.length) await LN.cancel({ notifications: viejos.notifications.map(({ id }) => ({ id })) });
    await recogerRegistros();
    const tiempos = [];
    let from = new Date();
    while (state.ready && nativePerm === 'granted' && tiempos.length < 60) {
      from = nextReminder(from);
      if (!from) break;
      tiempos.push(from.getTime());
    }
    const t = today();
    await HA.programar({ tiempos: tiempos.join(','), dia: dayKey(new Date()), ml: t.ml, meta: state.ready ? t.goal : 0, metaBase: state.ready ? goalOf(state.profile) : 0, canal: canalActual(), genero: state.profile.genero, desde: minutes(state.avisos.desde), hasta: minutes(state.avisos.hasta) });
  } catch (err) { console.warn('No se pudieron programar los avisos', err); }
}

// Una programación cada vez, para que dos seguidas no se pisen.
let cola = Promise.resolve();
const scheduleNative = () => { cola = cola.then(programarNativo); return cola; };

async function testNative() {
  try {
    if (nativePerm !== 'granted') {
      nativePerm = (await LN.requestPermissions()).display;
      render();
      if (nativePerm !== 'granted') return;
    }
    await scheduleNative();
    await HA.probar();
  } catch (err) { console.warn('No se pudo mostrar el aviso de prueba', err); }
}
function schedule() {
  Nube.sincronizar(); // cada cambio de agua o de meta también llega al otro teléfono
  if (native){ scheduleNative(); return; }
  clearTimeout(timer);
  const next = proximoAviso();
  if (!next || !state.ready) return;
  timer = setTimeout(() => {
    // Si el equipo estuvo suspendido, no dispara un aviso atrasado.
    if (Date.now() - next.getTime() < 5 * 60000) remind();
    schedule();
    if (route() === 'hoy') render();
  }, next.getTime() - Date.now());
}

const hoyGuardado = state.days[dayKey(new Date())];
if (state.ready && hoyGuardado) { hoyGuardado.goal = goalOf(state.profile); save(); }

app.innerHTML = `<div id="view"></div>${tabs()}`;
Nube.iniciar(datosParaCompartir, datosParaRespaldar, paintNube);
// Con la app a la vista, revisa cada 8 segundos: así un pellizco llega casi al momento.
setInterval(() => { if (!document.hidden) Nube.sincronizar(0); }, 8000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) Nube.sincronizar(0); });
initPager();
document.fonts?.ready.then(() => placePills(q('#view'))); // con la fuente cargada cambian los anchos
window.addEventListener('resize', () => placePills(q('#view')));
render({ keep: false, animate: true });
pedirPermisos();
mirarVersion();
document.addEventListener('visibilitychange', () => { if (!document.hidden) mirarVersion(); });
if (native) {
  initNative().then(() => { render(); schedule(); });
  HA.addListener('registro', () => schedule()); // botón pulsado con la app abierta
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });
} else schedule();

if (!native && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
