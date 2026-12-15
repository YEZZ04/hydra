'use strict';

const STORE = 'hydra:v1';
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
const save = () => localStorage.setItem(STORE, JSON.stringify(state));

/* ---------- Cálculos ---------- */

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const fmt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const litros = (ml) => (ml / 1000).toFixed(1).replace('.', ',');
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

// Estimación orientativa: 35 ml por kilo, redondeada a 100 ml.
const autoGoal = (p) => clamp(Math.round((Number(p.peso) || 0) * 35 / 100) * 100, 500, 6000);
const goalOf = (p) => (p.modo === 'propia' && p.acepto ? Math.round(p.meta * 1000) : autoGoal(p));

const today = () => state.days[dayKey(new Date())] || { ml: 0, goal: goalOf(state.profile) };
const met = (key) => !!state.days[key] && state.days[key].ml >= state.days[key].goal;

// Días seguidos con la meta cumplida. Hoy suma solo si ya se cumplió.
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

const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const reminderBody = () => {
  const t = today();
  return t.ml >= t.goal
    ? `Ya cumpliste tu meta de ${fmt(t.goal)} ml.`
    : `Llevás ${fmt(t.ml)} de ${fmt(t.goal)} ml. Un vaso ahora y seguís en ritmo.`;
};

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
  return `<svg class="backdrop" aria-hidden="true" viewBox="0 0 390 844" preserveAspectRatio="xMidYMid slice">${out}</svg>`;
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

const tabs = (current) => `<nav class="tabs glass" aria-label="Secciones">${[
  ['hoy', 'drop', 'Hoy'], ['logros', 'medal', 'Logros'], ['avisos', 'bell', 'Avisos'], ['meta', 'user', 'Perfil']
].map(([route, icon, label]) =>
  `<a class="tab" href="#/${route}"${route === current ? ' aria-current="page"' : ''}>${svg(22, PATHS[icon])}${label}</a>`).join('')}</nav>`;

const backLink = (route) => `<a class="icon-btn glass" href="#/${route}" aria-label="Volver">${svg(18, PATHS.back, { width: 2.2 })}</a>`;

const segmented = (action, options, value, extra = '') => `<div class="segmented ${extra}">${options.map(([v, label]) =>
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
    </div>
  </div>`,

  meta: () => {
    const p = draft || (draft = { ...state.profile });
    const propia = p.modo === 'propia';
    const bloqueado = propia && !p.acepto;
    const meta = Math.round(p.meta * 1000);
    const vasos = (ml) => Math.round(ml / 240);
    const field = (key, label, unit, min, max) => `<label class="row"><span style="color:var(--soft)">${label}</span>
      <span style="display:flex;align-items:baseline;gap:6px"><input class="field num" type="number" inputmode="numeric" min="${min}" max="${max}" data-field="${key}" value="${p[key]}"><span style="font-size:14px;color:var(--accent)">${unit}</span></span></label>`;
    return `<div class="screen">
    ${glow('width:420px;height:420px;right:-170px;top:260px', '56,189,248', .28, 65)}
    ${glow('width:360px;height:360px;left:-160px;top:-80px', '14,165,233', .22, 65)}
    ${waves()}
    <div class="content" style="gap:12px">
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
        ${propia ? `<div style="display:flex;flex-direction:column;align-items:center;gap:6px">
          <span class="kicker">TU META PERSONALIZADA</span>
          <div style="width:100%;display:flex;align-items:center;justify-content:space-between">
            <button type="button" class="step" data-action="ajustar" data-value="-0.1" aria-label="Restar 100 ml">${svg(18, PATHS.minus, { width: 2.4 })}</button>
            <span class="big" aria-live="polite">${litros(meta)} L</span>
            <button type="button" class="step" data-action="ajustar" data-value="0.1" aria-label="Sumar 100 ml">${svg(18, PATHS.plus, { width: 2.4 })}</button>
          </div>
          <span class="note">≈ ${vasos(meta)} vasos de 240 ml · de 0,5 a 6 L</span>
        </div>` : `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 4px">
          <div style="display:flex;flex-direction:column;gap:6px">
            <span class="kicker">META ESTIMADA</span>
            <span class="big" data-auto-liters>${litros(autoGoal(p))} L</span>
            <span class="note" data-auto-note>≈ ${vasos(autoGoal(p))} vasos de 240 ml · según tus datos</span>
          </div>
          <svg aria-hidden="true" width="56" height="74" viewBox="0 0 64 84" fill="none"><path d="M32 4 C 20 24 6 40 6 56 a 26 26 0 0 0 52 0 C 58 40 44 24 32 4 Z" stroke="#7dd3fc" stroke-width="1.6" fill="rgba(125,211,252,.12)"/><path d="M12 58 c 6 -5 12 -5 20 0 s 14 5 20 0" stroke="#bae6fd" stroke-width="1.4" stroke-linecap="round"/><path d="M16 68 c 5 -4 10 -4 16 0 s 11 4 16 0" stroke="#bae6fd" stroke-opacity=".6" stroke-width="1.2" stroke-linecap="round"/></svg>
        </div>`}
      </div>
      ${propia ? `<div class="warning">
        <div style="display:flex;gap:10px;align-items:flex-start"><span style="flex-shrink:0;margin-top:1px">${svg(18, PATHS.warn, { stroke: '#fcd34d' })}</span>
          <p>Esta meta la definís vos y queda <b>bajo tu responsabilidad</b>. Si seguís un plan propio por motivos médicos, deportivos u otros, te recomendamos acordarlo con un profesional.</p></div>
        <label class="accept"><input type="checkbox" data-field="acepto"${p.acepto ? ' checked' : ''}> Entiendo y acepto</label>
      </div>` : ''}
      ${bloqueado
        ? '<button type="button" class="primary disabled" disabled>Aceptá el aviso para guardar</button>'
        : '<button type="button" class="primary" data-action="guardar">Guardar y empezar</button>'}
      ${propia ? '' : '<p class="disclaimer">Es una estimación orientativa. Si tenés una condición médica, consultá a tu médico.</p>'}
    </div>
  </div>`;
  },

  hoy: () => {
    const t = today();
    const pct = Math.min(1, t.ml / t.goal);
    const circ = 540.35;
    const falta = Math.max(0, t.goal - t.ml);
    const next = nextReminder();
    const a = state.avisos;
    const n = streak();
    const date = new Intl.DateTimeFormat('es', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
    const add = (ml, icon, name) => `<button type="button" class="glass add" data-action="sumar" data-value="${ml}">
      ${svg(21, PATHS[icon], { width: 1.8, stroke: '#7dd3fc' })}<b>${ml} ml</b><small>${name}</small></button>`;
    return `<div class="screen">
    ${glow('width:480px;height:480px;left:-45px;top:40px', '56,189,248', .30)}${waves()}
    <div class="content with-nav">
      <div class="today-head">
        <div style="display:flex;flex-direction:column;gap:4px"><span class="today-date">${date[0].toUpperCase() + date.slice(1)}</span><h1>Hoy</h1></div>
        <div style="display:flex;align-items:center;gap:8px">
          <a class="streak glass" href="#/logros" aria-label="Racha de ${n} días, ver logros">${svg(16, PATHS.drop, { width: 2.2, stroke: '#7dd3fc' })}${n} ${n === 1 ? 'día' : 'días'}</a>
          <a class="icon-btn glass" href="#/avisos" aria-label="Avisos">${svg(18, PATHS.bell)}</a>
        </div>
      </div>
      <div class="glass card-lg ring-card">
        <div class="ring">
          <svg aria-hidden="true" width="200" height="200" viewBox="0 0 200 200">
            <circle cx="100" cy="100" r="86" fill="none" stroke="rgba(125,211,252,.14)" stroke-width="14"/>
            ${pct > 0 ? `<circle cx="100" cy="100" r="86" fill="none" stroke="#7dd3fc" stroke-width="14" stroke-linecap="round" stroke-dasharray="${(pct * circ).toFixed(1)} ${circ}" transform="rotate(-90 100 100)"/>` : ''}
            <path d="M44 128 c 10 -7 20 -7 30 0 s 20 7 30 0 s 20 -7 30 0 s 14 6 22 2" fill="none" stroke="#bae6fd" stroke-opacity=".35" stroke-width="1.4" stroke-linecap="round"/>
            <path d="M52 142 c 9 -6 18 -6 27 0 s 18 6 27 0 s 18 -6 27 0 s 10 5 16 2" fill="none" stroke="#bae6fd" stroke-opacity=".2" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
          <div class="ring-center" aria-live="polite"><span class="ring-ml">${fmt(t.ml)}</span><span class="ring-goal">de ${fmt(t.goal)} ml</span></div>
        </div>
        <div class="ring-foot"><span style="font-weight:600;color:var(--accent)">${Math.round(pct * 100)}% de tu meta</span><span style="color:var(--muted)">${falta ? `Faltan ${fmt(falta)} ml` : '¡Meta cumplida!'}</span></div>
      </div>
      <div style="display:flex;flex-direction:column;gap:10px">
        <span class="label inset">Añadir</span>
        <div class="adds">${add(100, 'drop', 'Sorbo')}${add(250, 'glass', 'Vaso')}${add(500, 'bottle', 'Botella')}</div>
      </div>
      <a class="next glass" href="#/avisos">
        <span class="next-icon">${svg(20, PATHS.clock, { stroke: '#7dd3fc' })}</span>
        <span style="display:flex;flex-direction:column;gap:2px;flex:1">
          <span style="font-size:17px;font-weight:600">Próximo aviso: ${next ? hhmm(next) : '—'}</span>
          <span style="font-size:13px;color:var(--muted)">Cada ${a.intervalo === 120 ? '2 h' : `${a.intervalo} min`} · ${a.noche ? `de ${a.desde} a ${a.hasta}` : 'todo el día'}</span>
        </span>
        ${svg(16, PATHS.chevron, { width: 2.2, stroke: '#8fb3cc' })}
      </a>
    </div>
  </div>${tabs('hoy')}`;
  },

  avisos: () => {
    const a = state.avisos;
    const time = (key, label) => `<label class="row"><span>${label}</span><input class="field time" type="time" data-aviso="${key}" value="${a[key]}"></label>`;
    const toggle = (key, label, sub) => `<div class="row"><span class="row-text"><span>${label}</span><small>${sub}</small></span>
      <button type="button" class="switch" role="switch" aria-checked="${a[key]}" aria-label="${label}" data-action="alternar" data-value="${key}"><span class="knob"></span></button></div>`;
    const permiso = 'Notification' in window && Notification.permission === 'default';
    return `<div class="screen">
    ${glow('width:440px;height:440px;left:-40px;top:-120px', '56,189,248', .32)}${waves()}
    <div class="content with-nav">
      <div style="display:flex;align-items:center;gap:14px">${backLink('hoy')}<h1>Avisos</h1></div>
      <div class="section">
        <span class="label inset">Así se ve el aviso</span>
        <div class="glass card preview">
          <span class="preview-icon"><svg aria-hidden="true" width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="#7dd3fc" stroke-width="1.4" stroke-linecap="round"><path d="M2 16 C 6 8 14 6 18 10 C 21 13 18 17 15 15 C 13 14 14 11 16 12"/><path d="M2 21 c 4 -3 8 -3 12 0 s 8 3 10 0"/></svg></span>
          <span style="display:flex;flex-direction:column;gap:3px;flex:1">
            <span style="display:flex;justify-content:space-between;font-size:12px;color:var(--dim)"><span style="font-weight:600;letter-spacing:1px">HYDRA</span><span>ahora</span></span>
            <span style="font-size:15px;font-weight:600;color:var(--title)">Hora de un vaso de agua</span>
            <span style="font-size:13px;line-height:1.4;color:var(--muted)">${reminderBody()}</span>
          </span>
        </div>
      </div>
      ${permiso ? '<button type="button" class="primary" data-action="permiso">Activar notificaciones</button>' : ''}
      <div class="section">
        <span class="label inset">Frecuencia</span>
        <div class="glass card">
          <div class="row tight"><span>Intervalo</span>${segmented('intervalo', [['60', '60 min'], ['90', '90 min'], ['120', '2 h']], String(a.intervalo))}</div>
          ${time('desde', 'Desde')}
          ${time('hasta', 'Hasta')}
        </div>
      </div>
      <div class="glass card">
        ${toggle('sonido', 'Sonido de ola', 'Un tono suave, sin alarma')}
        ${toggle('noche', 'Pausar de noche', 'Fuera del horario no avisa')}
        ${toggle('vibrar', 'Solo vibrar', 'Sin sonido en reuniones')}
      </div>
    </div>
  </div>${tabs('avisos')}`;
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
      return `<div class="day">${dot}<span>${letra}</span></div>`;
    }).join('');
    return `<div class="screen">
    ${glow('width:460px;height:460px;left:-150px;top:-60px', '56,189,248', .26)}
    ${glow('width:360px;height:360px;right:-160px;top:380px', '252,211,77', .08)}
    <div class="content with-nav">
      <h1>Logros</h1>
      <div class="glass card-lg rank-card">
        <div style="display:flex;align-items:center;gap:16px">
          <div style="width:88px;height:88px;flex-shrink:0">${rankArt(rank, 88)}</div>
          <div style="display:flex;flex-direction:column;gap:2px;min-width:0">
            <span style="font-size:13px;color:var(--dim)">Tu rango actual</span>
            <span style="font-family:var(--display);font-weight:700;font-size:28px;line-height:34px;color:var(--title)">${rank.nombre}</span>
            <span style="font-size:15px;color:var(--soft)"><b style="font-family:var(--round);color:var(--accent)">${racha} ${racha === 1 ? 'día' : 'días'}</b> seguidos cumpliendo tu meta</span>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <div class="bar"><div style="width:${progreso}%"></div></div>
          <span class="note">${sig ? `Faltan ${sig.dias - racha} días para llegar a ${sig.nombre}` : 'Llegaste al rango máximo. Mantené tu racha.'}</span>
        </div>
      </div>
      <div class="glass card" style="padding:14px 16px;display:flex;flex-direction:column;gap:10px">
        <span class="label">Esta semana</span>
        <div class="week">${semana}</div>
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
  </div>${tabs('logros')}`;
  }
};

/* ---------- Navegación y eventos ---------- */

const app = document.getElementById('app');

function route() {
  const name = location.hash.replace('#/', '');
  if (screens[name]) return name;
  return state.ready ? 'hoy' : 'portada';
}

// Redibuja conservando la posición de scroll y el foco.
function render({ keep = true } = {}) {
  const scroll = keep ? app.querySelector('.screen')?.scrollTop : 0;
  const el = keep && app.contains(document.activeElement) ? document.activeElement : null;
  const focus = el?.dataset.action
    ? `[data-action="${el.dataset.action}"]${el.dataset.value ? `[data-value="${el.dataset.value}"]` : ''}`
    : null;
  app.innerHTML = screens[route()]();
  if (scroll) app.querySelector('.screen').scrollTop = scroll;
  if (focus) app.querySelector(focus)?.focus({ preventScroll: true });
}

const actions = {
  genero: (v) => { draft.genero = v; },
  modo: (v) => { draft.modo = v; },
  ajustar: (v) => { draft.meta = clamp(Math.round((draft.meta + Number(v)) * 10) / 10, 0.5, 6); },
  guardar: () => {
    state.profile = { ...draft };
    state.ready = true;
    const key = dayKey(new Date());
    if (state.days[key]) state.days[key].goal = goalOf(state.profile);
    save();
    location.hash = '#/hoy';
  },
  sumar: (v) => {
    const t = today();
    state.days[dayKey(new Date())] = { ml: t.ml + Number(v), goal: t.goal };
    save();
  },
  intervalo: (v) => { state.avisos.intervalo = Number(v); save(); schedule(); },
  alternar: (v) => { state.avisos[v] = !state.avisos[v]; save(); schedule(); },
  permiso: () => { Notification.requestPermission().then(() => render()); }
};

app.addEventListener('click', (e) => {
  const button = e.target.closest('[data-action]');
  if (!button) return;
  actions[button.dataset.action](button.dataset.value);
  render();
});

app.addEventListener('input', (e) => {
  const key = e.target.dataset.field;
  if (!key || key === 'acepto') return;
  draft[key] = e.target.value;
  // Actualiza solo la estimación para no perder el cursor.
  const big = app.querySelector('[data-auto-liters]');
  if (!big) return;
  big.textContent = `${litros(autoGoal(draft))} L`;
  app.querySelector('[data-auto-note]').textContent = `≈ ${Math.round(autoGoal(draft) / 240)} vasos de 240 ml · según tus datos`;
});

app.addEventListener('change', (e) => {
  const { field, aviso } = e.target.dataset;
  if (field === 'acepto') { draft.acepto = e.target.checked; render(); }
  if (aviso && e.target.value) { state.avisos[aviso] = e.target.value; save(); schedule(); }
});

window.addEventListener('hashchange', () => { draft = null; render({ keep: false }); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && route() !== 'meta') render(); });

/* ---------- Avisos (mientras la app está abierta) ---------- */

let timer;

function wave() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  const ctx = new Ctx();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.setValueAtTime(330, ctx.currentTime);
  osc.frequency.linearRampToValueAtTime(520, ctx.currentTime + 0.7);
  gain.gain.setValueAtTime(0.0001, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.3);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 1.2);
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + 1.3);
  osc.onended = () => ctx.close();
}

async function remind() {
  const a = state.avisos;
  if (a.vibrar) navigator.vibrate?.([200, 100, 200]);
  else if (a.sonido) wave();
  if ('Notification' in window && Notification.permission === 'granted') {
    const reg = await navigator.serviceWorker?.getRegistration();
    const options = { body: reminderBody(), icon: 'icons/icon-192.png', tag: 'hydra', silent: a.vibrar || !a.sonido };
    if (reg) reg.showNotification('Hora de un vaso de agua', options);
    else new Notification('Hora de un vaso de agua', options);
  }
}

function schedule() {
  clearTimeout(timer);
  const next = nextReminder();
  if (!next || !state.ready) return;
  timer = setTimeout(() => {
    // Si el equipo estuvo suspendido, no dispara un aviso atrasado.
    if (Date.now() - next.getTime() < 5 * 60000) remind();
    schedule();
    if (route() === 'hoy') render();
  }, next.getTime() - Date.now());
}

render();
schedule();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
