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
// Hydra pide el 80 % de esa cifra, porque parte del agua del día viene de la comida.
// Género, edad y altura son ajustes pequeños propios de Hydra, no de esa calculadora.
const ML_POR_KG = 2.20462 / 2 * 29.5735 * 0.8;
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

// Días seguidos llegando al mínimo. Hoy suma solo si ya llegó.
function streak() {
  let d = new Date();
  if (!met(dayKey(d))) d = addDays(d, -1);
  let n = 0;
  while (met(dayKey(d))) { n++; d = addDays(d, -1); }
  return n;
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

function scales() {
  let out = '';
  for (let r = 0; r < 48; r++) {
    for (let x = -40 + (r % 2 ? 40 : 0); x <= 440; x += 80) {
      const y = r * 20;
      out += [[40, '#3f86a3', 3.5], [31, '#b9e2f2', 3.5], [22, '#3f86a3', 3.5], [13, '#b9e2f2', 3.5], [5, '#3f86a3', 3]]
        .map(([rad, fill, w]) => `<circle cx="${x}" cy="${y}" r="${rad}" fill="${fill}" stroke="#06111d" stroke-width="${w}"/>`)
        .join('');
    }
  }
  return `<svg class="backdrop cover-art" aria-hidden="true" viewBox="0 0 390 844" preserveAspectRatio="xMidYMid slice">${out}</svg>`;
}

function waves() {
  let out = '<path d="M-10 690 C 60 650 120 610 200 604 C 268 600 318 630 312 668 C 308 694 276 700 266 682 C 258 668 272 656 284 664" fill="none" stroke="#7dd3fc" stroke-opacity=".22" stroke-width="1.4" stroke-linecap="round"/>'
    + '<path d="M-10 712 C 70 676 130 640 200 636 C 240 634 270 646 282 664" fill="none" stroke="#7dd3fc" stroke-opacity=".14" stroke-width="1.2" stroke-linecap="round"/>';
  for (let r = 0; r < 11; r++) {
    const y = 712 + r * 14;
    const o = (0.26 - r * 0.012).toFixed(3);
    for (let x = -26 + (r % 2 ? 26 : 0); x <= 420; x += 52) {
      out += [26, 19, 12, 5].map((rad, i) =>
        `<circle cx="${x}" cy="${y}" r="${rad}" fill="${i ? 'none' : '#050c16'}" stroke="#7dd3fc" stroke-opacity="${o}"/>`).join('');
    }
  }
  return `<svg class="backdrop" aria-hidden="true" viewBox="0 0 390 844" preserveAspectRatio="xMidYMax slice">${out}</svg>`;
}

const glow = (style, color, alpha, stop = 62) =>
  `<div class="glow" aria-hidden="true" style="${style};background:radial-gradient(circle,rgba(${color},${alpha}),rgba(${color},0) ${stop}%)"></div>`;

/* ---------- Componentes ---------- */

// La barra vive fuera de las pantallas: así la píldora se desliza entre secciones.
const TAB_ROUTES = ['hoy', 'logros', 'avisos', 'meta'];
const tabs = () => `<nav class="tabs glass hidden" aria-label="Secciones"><span class="tab-pill" aria-hidden="true"></span>${[
  ['hoy', 'drop', 'Hoy'], ['logros', 'medal', 'Logros'], ['avisos', 'bell', 'Avisos'], ['meta', 'user', 'Perfil']
].map(([route, icon, label]) =>
  `<a class="tab" href="#/${route}" data-tab="${route}">${svg(22, PATHS[icon])}${label}</a>`).join('')}</nav>`;

const backLink = (route) => `<a class="icon-btn glass" href="#/${route}" aria-label="Volver">${svg(18, PATHS.back, { width: 2.2 })}</a>`;

const segmented = (action, options, value, extra = '') => `<div class="segmented ${extra}"><span class="seg-pill" aria-hidden="true"></span>${options.map(([v, label]) =>
  `<button type="button" data-action="${action}" data-value="${v}" aria-pressed="${v === value}">${label}</button>`).join('')}</div>`;

/* ---------- Pantallas ---------- */

const screens = {
  portada: () => `<div class="screen">
    ${scales()}<div class="cover-shade" aria-hidden="true"></div>
    <div class="cover-top">
      <div class="cover-mark glass" role="img" aria-label="Agua">水</div>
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
    ${waves()}
    <div class="content${state.ready ? ' with-nav' : ''}" style="gap:12px">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:4px">${backLink(state.ready ? 'hoy' : '')}<h1>Tu meta diaria</h1></div>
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
    ${glow('width:480px;height:480px;left:-45px;top:40px', '56,189,248', .30)}${waves()}
    <div class="content with-nav">
      <div class="today-head">
        <div style="display:flex;flex-direction:column;gap:4px"><span class="today-date">${date[0].toUpperCase() + date.slice(1)}</span><h1>Hoy</h1></div>
        <div style="display:flex;align-items:center;gap:8px">
          <a class="streak glass" data-streak-link href="#/calendario" aria-label="Racha de ${n} días, ver calendario">${svg(16, PATHS.drop, { width: 2.2, stroke: '#7dd3fc' })}<span data-streak>${n} ${n === 1 ? 'día' : 'días'}</span></a>
          <a class="icon-btn glass" href="#/avisos" aria-label="Avisos">${svg(18, PATHS.bell)}</a>
        </div>
      </div>
      <div class="glass card-lg ring-card" data-ringcard>
        <div class="ring">
          <svg aria-hidden="true" width="200" height="200" viewBox="0 0 200 200">
            <circle cx="100" cy="100" r="86" fill="none" stroke="rgba(125,211,252,.14)" stroke-width="14"/>
            <circle class="ring-arc" data-ring cx="100" cy="100" r="86" fill="none" stroke="#7dd3fc" stroke-width="14" stroke-linecap="round" style="stroke-dasharray:${arc.toFixed(1)} ${CIRC};opacity:${arc > 0 ? 1 : 0}" transform="rotate(-90 100 100)"/>
            <path class="wave wave-a" d="M44 128 c 10 -7 20 -7 30 0 s 20 7 30 0 s 20 -7 30 0 s 14 6 22 2" fill="none" stroke="#bae6fd" stroke-opacity=".35" stroke-width="1.4" stroke-linecap="round"/>
            <path class="wave wave-b" d="M52 142 c 9 -6 18 -6 27 0 s 18 6 27 0 s 18 -6 27 0 s 10 5 16 2" fill="none" stroke="#bae6fd" stroke-opacity=".2" stroke-width="1.2" stroke-linecap="round"/>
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
    ${glow('width:440px;height:440px;left:-40px;top:-120px', '56,189,248', .32)}${waves()}
    <div class="content with-nav">
      <div style="display:flex;align-items:center;gap:14px">${backLink('hoy')}<h1>Avisos</h1></div>
      <div class="section">
        <span class="label inset">Así se ve el aviso · toca para probarlo</span>
        <button type="button" class="glass card preview" data-action="probar" aria-label="Probar el aviso: sonido y notificación">
          <span class="preview-icon"><svg aria-hidden="true" width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="#7dd3fc" stroke-width="1.4" stroke-linecap="round"><path d="M2 16 C 6 8 14 6 18 10 C 21 13 18 17 15 15 C 13 14 14 11 16 12"/><path d="M2 21 c 4 -3 8 -3 12 0 s 8 3 10 0"/></svg></span>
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

  calendario: () => {
    const hoy = new Date();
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
    ${glow('width:440px;height:440px;left:-120px;top:-80px', '56,189,248', .26)}${waves()}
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
let confirmarDejar = false;

function nubeTarjeta() {
  const e = Nube.estado;
  const fila = (titulo, detalle, extra = '') => `<div class="glass card nube"><div class="nube-texto"><b>${titulo}</b><small>${detalle}</small></div>${extra}</div>`;
  const boton = (accion, texto) => `<button type="button" class="nube-boton" data-action="${accion}">${texto}</button>`;
  if (e === 'no') return fila('Compartir con tu pareja', 'Ahora no estás compartiendo', boton('nubeAbrir', 'Conectar'));
  if (e === 'solicitado') {
    return fila(`Tu código: ${escapar(Nube.codigo)}`, Nube.error ? 'Sin conexión, reintenta solo' : 'Esperando que aprueben este teléfono', boton('nubeDejar', confirmarDejar ? '¿Seguro?' : 'Cancelar'));
  }
  if (e !== 'unido') return '';
  const salir = boton('nubeDejar', confirmarDejar ? '¿Seguro?' : 'Dejar');
  const o = Nube.otro;
  if (!o) return fila('Conectado', Nube.error ? 'Sin conexión, reintenta solo' : 'Todavía no hay datos de tu pareja', salir);
  const hoy = o.dia === dayKey(new Date());
  const ml = hoy ? o.ml : 0;
  const pct = o.meta ? Math.round((ml / o.meta) * 100) : 0;
  return fila(`${escapar(o.nombre)} · ${pct} %`,
    `${hoy ? `${fmt(ml)} de ${fmt(o.meta)} ml` : 'Hoy todavía no registró'} · racha ${o.racha} ${o.racha === 1 ? 'día' : 'días'}`, salir);
}

// Pregunta una sola vez, cuando la meta ya está guardada.
function paintNube() {
  const hueco = q('#view [data-nube]');
  if (hueco) hueco.innerHTML = nubeTarjeta();
  // La hoja de recuperar avanza sola cuando aprueban el teléfono.
  const rec = q('.recuperar[data-estado]');
  if (rec && rec.dataset.estado !== (Nube.estado || '')) abrirRecuperar();
  const preguntar = state.ready && Nube.estado === undefined && route() === 'hoy';
  let hoja = q('.nube-hoja:not(.recuperar)');
  if (!preguntar) { hoja?.remove(); return; }
  if (hoja || q('.recuperar')) return;
  app.insertAdjacentHTML('beforeend', `<div class="nube-hoja" role="dialog" aria-modal="true" aria-labelledby="nube-titulo">
    <div class="glass card nube-caja">
      <h2 id="nube-titulo">¿Deseas conectar tus datos al servidor?</h2>
      <p>Pon tu nombre para estar más conectados y compartir tu agua. Se guarda una copia de tu progreso.</p>
      <input class="nube-nombre" data-nombre maxlength="24" placeholder="Tu nombre" aria-label="Tu nombre" value="${escapar(Nube.nombre)}">
      <p class="nube-aviso" data-nube-aviso></p>
      <button type="button" class="primary" data-action="nubeAceptar">Aceptar</button>
      <button type="button" class="nube-boton" data-action="nubeNo">Ahora no</button>
    </div></div>`);
}

function datosParaCompartir() {
  if (!state.ready) return null;
  const t = today();
  return { ml: t.ml, meta: t.goal, racha: streak(), dia: dayKey(new Date()) };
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
    hojaRecuperar(`Tu código: ${escapar(Nube.codigo)}`, '<p>Falta que aprueben este teléfono. Cuando esté, vas a poder escribir tu código de recuperación.</p>', extra);
  } else {
    hojaRecuperar('Recuperar mis datos', `<p>Primero hay que aprobar este teléfono. Escribí tu nombre.</p>
      <input class="nube-nombre" data-nombre maxlength="24" placeholder="Tu nombre" aria-label="Tu nombre" value="${escapar(Nube.nombre)}">
      <button type="button" class="primary" data-action="nubeAceptar">Pedir aprobación</button>`, extra);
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
  if (i >= 0) bar.querySelector('.tab-pill').style.transform = `translateX(${i * 80}px)`;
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
  recuperarNo: () => { q('.recuperar').remove(); paintNube(); return false; },
  recuperarYa: (v, b) => {
    const aviso = q('[data-rec-aviso]');
    b.disabled = true;
    aviso.textContent = 'Buscando…';
    Nube.recuperar(q('[data-codigo]').value).then((copia) => {
      if (!copia) { b.disabled = false; aviso.textContent = 'Ese código no existe. Revisalo.'; return; }
      draft = null;
      restaurar(copia);
      q('.recuperar')?.remove();
      if (route() === 'hoy') render({ keep: false, animate: true }); else location.hash = '#/hoy';
      schedule();
    }).catch(() => { b.disabled = false; aviso.textContent = 'No se pudo conectar. Revisá internet.'; });
    return false;
  },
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
      q('.recuperar')?.remove();
      render();
    }).catch(() => { b.disabled = false; aviso.textContent = 'No se pudo guardar. Revisá internet.'; });
    return false;
  },
  nubeAbrir: () => { Nube.volverAPreguntar(); return false; },
  nubeDejar: () => {
    if (!confirmarDejar) {
      confirmarDejar = true;
      setTimeout(() => { confirmarDejar = false; paintNube(); }, 4000);
    } else {
      confirmarDejar = false;
      Nube.dejar();
    }
    paintNube();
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
      if (ax < 8 && ay < 8) return;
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
    pill().style.transform = `translateX(${(g.i + p) * 80}px)`;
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
// Con la app a la vista, trae el agua del otro cada 30 segundos.
setInterval(() => { if (!document.hidden && (route() === 'hoy' || q('.recuperar'))) Nube.sincronizar(0); }, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) Nube.sincronizar(0); });
initPager();
document.fonts?.ready.then(() => placePills(q('#view'))); // con la fuente cargada cambian los anchos
window.addEventListener('resize', () => placePills(q('#view')));
render({ keep: false, animate: true });
if (native) {
  initNative().then(() => { render(); schedule(); });
  HA.addListener('registro', () => schedule()); // botón pulsado con la app abierta
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });
} else schedule();

if (!native && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
