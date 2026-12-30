'use strict';

/* Compartir el agua entre los dos teléfonos, con Firebase por REST (sin librerías).
   La clave web no es secreta: el acceso lo deciden las reglas de firestore.rules. */
const Nube = (() => {
  const KEY = 'AIzaSyCo9WtDkzeluv8A3EAO6xf2UI09AYhC44k';
  const DOCS = 'https://firestore.googleapis.com/v1/projects/hydra-agua/databases/(default)/documents';
  const STORE_NUBE = 'hydra:nube';

  // estado: undefined (sin preguntar) | 'no' | 'solicitado' | 'unido'
  let n = {};
  try { n = JSON.parse(localStorage.getItem(STORE_NUBE)) || {}; } catch { n = {}; }
  const guardar = () => localStorage.setItem(STORE_NUBE, JSON.stringify(n));

  let sesion = null; // { token, vence }
  let datos = () => null;
  let copia = () => null;
  const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const alAzar = (cuantas) => Array.from(crypto.getRandomValues(new Uint8Array(cuantas)), (b) => LETRAS[b % LETRAS.length]).join('');
  const limpiar = (c) => String(c).toUpperCase().replace(/[^A-Z0-9]/g, '');
  let alCambiar = () => {};
  let espera;
  let cola = Promise.resolve();
  let envio; // dirección que manda el aviso al instante (se lee de pareja/envio)
  let error = false;

  async function pedir(url, opciones) {
    const res = await fetch(url, opciones);
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return res.status === 204 ? null : res.json();
  }

  async function token() {
    if (sesion && Date.now() < sesion.vence) return sesion.token;
    let r;
    if (n.refresh) {
      r = await pedir(`https://securetoken.googleapis.com/v1/token?key=${KEY}`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(n.refresh)}`
      });
      r = { idToken: r.id_token, refreshToken: r.refresh_token, localId: r.user_id, expiresIn: r.expires_in };
    } else {
      r = await pedir(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${KEY}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"returnSecureToken":true}'
      });
    }
    n.uid = r.localId;
    n.refresh = r.refreshToken;
    guardar();
    sesion = { token: r.idToken, vence: Date.now() + (Number(r.expiresIn) - 60) * 1000 };
    return sesion.token;
  }

  const aCampos = (o) => ({ fields: Object.fromEntries(Object.entries(o).map(([k, v]) =>
    [k, typeof v === 'number' ? { integerValue: String(Math.round(v)) }
      : Array.isArray(v) ? { arrayValue: { values: v.map((x) => ({ stringValue: x })) } } : { stringValue: v }])) });
  const deCampos = (doc) => Object.fromEntries(Object.entries(doc.fields || {}).map(([k, v]) =>
    [k, v.integerValue !== undefined ? Number(v.integerValue)
      : v.arrayValue ? (v.arrayValue.values || []).map((x) => x.stringValue) : v.stringValue]));

  async function doc(ruta, metodo = 'GET', cuerpo) {
    const t = await token();
    const r = await pedir(`${DOCS}/${ruta}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
      body: cuerpo && JSON.stringify(aCampos(cuerpo))
    });
    return metodo === 'GET' ? deCampos(r) : r;
  }

  // El código que se le pasa a la otra persona: queda publicado para que ella pueda conectarse.
  async function publicarCodigo() {
    if (n.codigo?.length === 6 && n.invitado === n.codigo) return;
    if (n.codigo?.length !== 6) n.codigo = alAzar(6);
    try {
      await doc(`invitaciones/${n.codigo}`, 'PATCH', { uid: n.uid });
    } catch (e) {
      if (e.status !== 403) throw e;
      n.codigo = alAzar(6); // ese ya era de otro teléfono
      await doc(`invitaciones/${n.codigo}`, 'PATCH', { uid: n.uid });
    }
    n.invitado = n.codigo;
    guardar();
  }

  // Historial de pellizcos: solo el día de hoy, y no más de 20 por lado.
  const deHoy = (lista) => (lista || []).filter((p) => new Date(p.t).toDateString() === new Date().toDateString()).slice(-20);
  const unir = (...listas) => deHoy([...new Map(listas.flatMap((l) => l || []).map((p) => [p.t, p])).values()].sort((a, b) => a.t - b.t));
  const leer = (texto) => {
    try {
      return JSON.parse(texto).filter((p) => Number.isFinite(p?.t)).map((p) => ({ t: p.t, m: String(p.m || '').slice(0, 80) }));
    } catch { return []; }
  };

  async function ciclo() {
    if (n.estado !== 'solicitado' && n.estado !== 'unido') return;
    const antes = JSON.stringify([n.estado, n.otro, error, !!envio]);
    try {
      await token();
      let miembros = null;
      try {
        miembros = (await doc('pareja/miembros')).uids || [];
      } catch (e) {
        if (e.status !== 403 && e.status !== 404) throw e; // 403: todavía no aprobado
      }
      if (miembros && miembros.includes(n.uid)) {
        if (n.estado === 'no') return; // dejó de compartir mientras tanto
        n.estado = 'unido';
        if (!envio) { try { envio = (await doc('pareja/envio')).url; } catch { /* todavía sin envío al instante */ } }
        const d = datos();
        if (d) {
          const mio = { ...d, nombre: n.nombre, ...(n.pellizco ? { pellizco: n.pellizco, mensaje: n.mensaje || '' } : {}), ...(n.push ? { token: n.push } : {}) };
          const enviados = deHoy(n.enviados);
          try {
            await doc(`agua/${n.uid}`, 'PATCH', enviados.length ? { ...mio, pellizcos: JSON.stringify(enviados) } : mio);
          } catch (e) {
            // Si el servidor todavía no admite el historial, el agua se sube igual.
            if (e.status !== 403 || !enviados.length) throw e;
            await doc(`agua/${n.uid}`, 'PATCH', mio);
          }
        }
        // Copia de seguridad: solo se sube cuando algo cambió.
        const c = copia();
        if (c) {
          n.recuperacion = n.recuperacion || alAzar(8);
          const texto = JSON.stringify(c);
          const marca = `${n.recuperacion}|${texto}`;
          if (marca !== n.respaldado) {
            await doc(`respaldos/${n.recuperacion}`, 'PATCH', { nombre: n.nombre, datos: texto });
            n.respaldado = marca;
          }
        }
        const otro = miembros.find((u) => u !== n.uid);
        // Lo último que subió la otra persona se conserva si falla la conexión.
        if (!otro) n.otro = null;
        else {
          try { n.otro = await doc(`agua/${otro}`); } catch (e) { if (e.status !== 404) throw e; n.otro = null; }
        }
        // Los recibidos se guardan también acá: el servidor solo conserva los de quien los mandó.
        if (n.otro) n.recibidos = unir(n.recibidos, leer(n.otro.pellizcos), n.otro.pellizco ? [{ t: n.otro.pellizco, m: n.otro.mensaje || '' }] : []);
      } else {
        n.estado = 'solicitado';
        n.otro = null;
        await publicarCodigo();
        // El agua se sube desde ya: así el otro la ve apenas se conecten, sin esperar a que se abra Hydra.
        const d = datos();
        if (d) {
          try { await doc(`agua/${n.uid}`, 'PATCH', { ...d, nombre: n.nombre }); } catch (e) { if (e.status !== 403) throw e; }
        }
      }
      error = false;
    } catch (e) {
      console.warn('No se pudo sincronizar', e);
      error = true;
    }
    guardar();
    if (JSON.stringify([n.estado, n.otro, error, !!envio]) !== antes) alCambiar();
  }

  // Pide al servidor propio que notifique ya. Si no está configurado o falla, el pellizco
  // igual queda guardado y aparece cuando la otra persona abra Hydra.
  async function avisarAlInstante(mensaje) {
    try {
      if (!envio) envio = (await doc('pareja/envio')).url;
      if (!/^https:\/\/script\.google\.com\//.test(envio || '')) return false;
      const r = await pedir(envio, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ idToken: await token(), mensaje }) });
      return !!r?.ok;
    } catch (e) {
      console.warn('No se pudo avisar al instante', e);
      return false;
    }
  }

  const enFila = (tarea) => { cola = cola.then(tarea).catch((e) => console.warn(e)); return cola; };

  return {
    get estado() { return n.estado; },
    get nombre() { return n.nombre || ''; },
    get codigo() { return n.codigo || ''; },
    get otro() { return n.otro || null; },
    get error() { return error; },
    get instantaneo() { return !!envio; },
    // Para que Android suba el agua anotada con la app cerrada (solo mientras se comparte).
    get sesion() {
      const comparte = n.estado === 'unido' || n.estado === 'solicitado';
      return comparte && n.uid && n.refresh ? { uid: n.uid, refresh: n.refresh } : { uid: '', refresh: '' };
    },

    get recuperacion() { return n.recuperacion || ''; },

    // Devuelve el nombre del otro si mandó un pellizco que todavía no se mostró (de las últimas 24 h).
    pellizcoNuevo() {
      const o = n.otro;
      if (n.estado !== 'unido' || !o?.pellizco || o.pellizco <= (n.visto || 0)) return '';
      n.visto = o.pellizco;
      guardar();
      return Date.now() - o.pellizco < 24 * 3600 * 1000 ? { nombre: o.nombre || 'Tu compañero', mensaje: o.mensaje || '¡tomá agua!' } : null;
    },

    // Los pellizcos de hoy, el más nuevo primero.
    get historial() {
      return [
        ...deHoy(n.enviados).map((p) => ({ ...p, mio: true })),
        ...deHoy(n.recibidos).map((p) => ({ ...p, mio: false }))
      ].sort((a, b) => b.t - a.t);
    },

    async pellizcar(mensaje) {
      n.mensaje = String(mensaje || '').trim().slice(0, 80);
      n.pellizco = Date.now();
      n.enviados = unir(n.enviados, [{ t: n.pellizco, m: n.mensaje }]);
      guardar();
      await enFila(ciclo);
      if (error || n.estado !== 'unido') return '';
      return (await avisarAlInstante(n.mensaje)) ? 'ya' : 'luego';
    },

    // Guarda la dirección de avisos de este teléfono para que la otra persona pueda despertarlo.
    ponerPush(valor) {
      if (!valor || valor === n.push) return;
      n.push = valor;
      guardar();
      this.sincronizar(0);
    },
    iniciar(obtenerDatos, obtenerCopia, repintar) { datos = obtenerDatos; copia = obtenerCopia; alCambiar = repintar; },

    // Trae la copia guardada con ese código (solo en un teléfono aprobado). null si no existe.
    async recuperar(escrito) {
      const codigo = limpiar(escrito);
      if (codigo.length < 4 || codigo.length > 12) return null;
      let r;
      try { r = await doc(`respaldos/${codigo}`); } catch (e) { if (e.status === 404) return null; throw e; }
      const guardado = JSON.parse(r.datos);
      n.recuperacion = codigo;
      n.nombre = r.nombre;
      delete n.respaldado;
      guardar();
      return guardado;
    },

    // Cambia el código propio. Devuelve 'ok', 'corto' u 'ocupado'.
    async cambiarCodigo(escrito) {
      const codigo = limpiar(escrito);
      if (codigo.length < 4 || codigo.length > 12) return 'corto';
      try {
        const otro = await doc(`respaldos/${codigo}`);
        if (otro.nombre !== n.nombre) return 'ocupado';
      } catch (e) {
        if (e.status !== 404) throw e;
      }
      n.recuperacion = codigo;
      delete n.respaldado;
      guardar();
      await enFila(ciclo);
      return 'ok';
    },

    // Varias llamadas seguidas se juntan en una sola.
    sincronizar(ms = 1200) {
      clearTimeout(espera);
      espera = setTimeout(() => enFila(ciclo), ms);
    },

    // Conecta con el teléfono dueño de ese código. Devuelve 'ok', 'noexiste', 'propio', 'llena' o 'error'.
    async conectar(escrito) {
      const codigo = limpiar(escrito);
      if (codigo.length !== 6) return 'noexiste';
      let dueno;
      try {
        await token();
        dueno = (await doc(`invitaciones/${codigo}`)).uid;
      } catch (e) { return e.status === 404 ? 'noexiste' : 'error'; }
      if (dueno === n.uid) return 'propio';
      try {
        await doc('pareja/miembros', 'PATCH', { uids: [dueno, n.uid], codigo });
      } catch (e) { return e.status === 403 ? 'llena' : 'error'; }
      await enFila(ciclo);
      return 'ok';
    },

    // El usuario aceptó compartir: publica su código.
    aceptar(nombre) {
      return enFila(async () => {
        n.nombre = nombre.trim().slice(0, 24);
        try {
          await token();
          await publicarCodigo();
          await doc(`solicitudes/${n.uid}`, 'PATCH', { nombre: n.nombre, codigo: n.codigo });
          n.estado = 'solicitado';
          error = false;
          guardar();
          await ciclo();
        } catch (e) {
          console.warn('No se pudo conectar', e);
          error = true;
        }
        alCambiar();
      });
    },

    cambiarNombre(nombre) {
      n.nombre = nombre.trim().slice(0, 24);
      delete n.respaldado; // la copia también guarda el nombre
      guardar();
      this.sincronizar(0);
    },

    ahoraNo() { n.estado = 'no'; guardar(); alCambiar(); },

    // Borra lo compartido desde este teléfono.
    dejar() {
      return enFila(async () => {
        try {
          await token();
          await doc(`agua/${n.uid}`, 'DELETE');
          await doc(`solicitudes/${n.uid}`, 'DELETE');
          // Terminar la racha libera los dos lugares, para poder armar otra.
          if (n.estado === 'unido') await doc('pareja/miembros', 'DELETE');
          n.estado = 'no';
          n.otro = null;
          delete n.enviados;
          delete n.recibidos;
          error = false;
          guardar();
        } catch (e) {
          console.warn('No se pudo dejar de compartir', e);
          error = true;
        }
        alCambiar();
      });
    },

    volverAPreguntar() { delete n.estado; guardar(); alCambiar(); }
  };
})();
