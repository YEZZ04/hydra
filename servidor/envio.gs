// Envío de pellizcos al instante. Se publica como aplicación web en Google Apps Script
// (ejecutar como: tú; acceso: cualquiera). No guarda claves: usa tu propio permiso.
// Solo responde a los dos teléfonos aprobados: con su credencial lee la base de datos,
// y son las reglas de Firestore las que deciden si puede.
const PROYECTO = 'hydra-agua';
const DOCS = 'https://firestore.googleapis.com/v1/projects/' + PROYECTO + '/databases/(default)/documents/';

function doPost(e) {
  try {
    const pedido = JSON.parse(e.postData.contents);
    const credencial = String(pedido.idToken || '');
    const carga = credencial.split('.')[1] || '';
    const uid = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(carga + '==='.slice((carga.length + 3) % 4))).getDataAsString()).sub;

    const miembros = leer('pareja/miembros', credencial).uids.arrayValue.values.map(function (v) { return v.stringValue; });
    if (miembros.indexOf(uid) < 0) return responder({ ok: false });
    const otro = miembros.filter(function (u) { return u !== uid; })[0];

    const cache = CacheService.getScriptCache();
    if (cache.get(uid)) return responder({ ok: false, motivo: 'espera' });

    const destino = leer('agua/' + otro, credencial).token;
    if (!destino) return responder({ ok: false, motivo: 'sin-telefono' });
    const nombre = (leer('agua/' + uid, credencial).nombre || {}).stringValue || 'Tu compañero';

    const r = UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + PROYECTO + '/messages:send', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'x-goog-user-project': PROYECTO },
      muteHttpExceptions: true,
      payload: JSON.stringify({ message: {
        token: destino.stringValue,
        notification: { title: nombre + ' te pellizcó 💙', body: String(pedido.mensaje || '¡Tomá agua!').slice(0, 80) },
        android: { priority: 'HIGH', ttl: '86400s', notification: { channel_id: 'pellizcos', tag: 'pellizco' } }
      } })
    });
    if (r.getResponseCode() !== 200) {
      console.error(r.getContentText());
      return responder({ ok: false, motivo: 'fcm' });
    }
    cache.put(uid, '1', 10);
    return responder({ ok: true });
  } catch (err) {
    console.error(err);
    return responder({ ok: false });
  }
}

function leer(ruta, credencial) {
  const r = UrlFetchApp.fetch(DOCS + ruta, { headers: { Authorization: 'Bearer ' + credencial } });
  return JSON.parse(r.getContentText()).fields || {};
}

function responder(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// Ejecutar una vez desde el editor para conceder el permiso.
function autorizar() {
  ScriptApp.getOAuthToken();
  UrlFetchApp.fetch(DOCS + 'pareja/miembros', { muteHttpExceptions: true });
}