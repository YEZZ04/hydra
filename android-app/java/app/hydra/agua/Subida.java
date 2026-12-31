package app.hydra.agua;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;

/** Sube al servidor el agua anotada desde la notificación o el widget, con la app cerrada. */
final class Subida {
    // La clave web no es secreta (la misma de nube.js): el acceso lo deciden las reglas.
    private static final String CLAVE = "AIzaSyCo9WtDkzeluv8A3EAO6xf2UI09AYhC44k";
    private static final String DOCS = "https://firestore.googleapis.com/v1/projects/hydra-agua/databases/(default)/documents/";

    private Subida() {}

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("hydra_nube", Context.MODE_PRIVATE);
    }

    /** La app entrega la sesión de la racha; vacía cuando se deja de compartir. */
    static void sesion(Context c, String uid, String refresh) {
        prefs(c).edit().putString("uid", uid).putString("refresh", refresh).apply();
    }

    static void subir(Context c, String dia, int ml, int meta, BroadcastReceiver.PendingResult pendiente) {
        final String uid = prefs(c).getString("uid", "");
        final String refresh = prefs(c).getString("refresh", "");
        new Thread(() -> {
            try {
                if (!uid.isEmpty() && !refresh.isEmpty() && meta > 0) enviar(uid, refresh, dia, ml, meta);
            } catch (Exception e) {
                // Sin internet: se subirá al abrir la app.
                Log.w("Hydra", "No se pudo subir el agua", e);
            } finally {
                pendiente.finish();
            }
        }).start();
    }

    private static void enviar(String uid, String refresh, String dia, int ml, int meta) throws Exception {
        String token = new JSONObject(pedir("POST", "https://securetoken.googleapis.com/v1/token?key=" + CLAVE, null,
            "application/x-www-form-urlencoded", "grant_type=refresh_token&refresh_token=" + URLEncoder.encode(refresh, "UTF-8")))
            .getString("id_token");
        String ruta = DOCS + "agua/" + uid;
        JSONObject actual = new JSONObject(pedir("GET", ruta, token, null, null)).getJSONObject("fields");
        JSONObject campos = new JSONObject()
            .put("ml", new JSONObject().put("integerValue", String.valueOf(ml)))
            .put("meta", new JSONObject().put("integerValue", String.valueOf(meta)))
            .put("dia", new JSONObject().put("stringValue", dia));
        String mascara = "?updateMask.fieldPaths=ml&updateMask.fieldPaths=meta&updateMask.fieldPaths=dia";
        JSONObject previos = actual.optJSONObject("logrados");
        String logrados = previos == null ? "" : previos.optString("stringValue", "");
        // La racha de dos cuenta el día con el 60 % de la meta.
        if (ml * 10 >= meta * 6 && !logrados.contains(dia) && logrados.length() < 1900) {
            campos.put("logrados", new JSONObject().put("stringValue", logrados.isEmpty() ? dia : logrados + "," + dia));
            mascara += "&updateMask.fieldPaths=logrados";
        }
        // HttpURLConnection no admite PATCH: se pide con la cabecera de reemplazo.
        pedir("PATCH", ruta + mascara, token, "application/json", new JSONObject().put("fields", campos).toString());
    }

    private static String pedir(String metodo, String url, String token, String tipo, String cuerpo) throws IOException {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(4000);
        h.setReadTimeout(4000);
        if ("PATCH".equals(metodo)) {
            h.setRequestMethod("POST");
            h.setRequestProperty("X-HTTP-Method-Override", "PATCH");
        } else {
            h.setRequestMethod(metodo);
        }
        if (token != null) h.setRequestProperty("Authorization", "Bearer " + token);
        if (cuerpo != null) {
            h.setDoOutput(true);
            h.setRequestProperty("Content-Type", tipo);
            try (OutputStream o = h.getOutputStream()) {
                o.write(cuerpo.getBytes("UTF-8"));
            }
        }
        int estado = h.getResponseCode();
        if (estado != 200) throw new IOException("HTTP " + estado);
        try (InputStream i = h.getInputStream()) {
            ByteArrayOutputStream todo = new ByteArrayOutputStream();
            byte[] trozo = new byte[4096];
            for (int n = i.read(trozo); n > 0; n = i.read(trozo)) todo.write(trozo, 0, n);
            return todo.toString("UTF-8");
        }
    }
}