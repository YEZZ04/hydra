package app.hydra.agua;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.view.View;
import android.widget.RemoteViews;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;

/** Avisos con botones: se anota agua desde la notificación sin abrir la app. */
final class Avisos {
    static final String DISPARAR = "app.hydra.agua.DISPARAR";
    static final String TOMAR = "app.hydra.agua.TOMAR";
    static final String LUEGO = "app.hydra.agua.LUEGO";
    static final String EXTRA = "app.hydra.agua.EXTRA";
    static final String VASOS = "vasos";

    private static final int VASO_ML = 200;
    private static final int ID_AVISO = 7001;
    private static final int MAX_ALARMAS = 60;
    private static final int COD_LUEGO = 1000;
    private static final long ESPERA = 15 * 60000L;
    private static final int COD_EXTRA = 1001;

    // Las mismas frases están en app.js.
    private static final String[] FRASES = {
        "Hora de tomar agua", "¡A hidratarse!", "Tu cuerpo te pide agua", "Un vasito y seguimos", "Pausa de agua",
        "¿Ya tomaste agua?", "Agua ahora, gracias después", "Tu cerebro también tiene sed", "Un trago de energía", "No esperes a tener sed",
        "Refrescate un momento", "Tu piel te lo va a agradecer", "Momento de recargar", "Gota a gota se llega", "Hidratarse es quererse",
        "Alguien quiere que tomes agua", "Salud: levantá ese vaso", "Estirate y tomá agua", "El agua te está esperando"
    };

    private Avisos() {}

    /** Al azar, sin repetir la anterior; si la racha está en juego, se avisa de eso (como en app.js). */
    private static String frase(Context c, int ml, int meta) {
        double falta = meta * 0.8 - ml;
        if (Calendar.getInstance().get(Calendar.HOUR_OF_DAY) >= 20 && falta > 0 && falta <= 3 * VASO_ML) {
            return "Cuidá tu racha, tomá agua";
        }
        int anterior = prefs(c).getInt("frase", -1);
        int i;
        // La última posición es la frase que cambia según el género del perfil.
        do { i = (int) (Math.random() * (FRASES.length + 1)); } while (i == anterior);
        prefs(c).edit().putInt("frase", i).apply();
        if (i < FRASES.length) return FRASES[i];
        String genero = prefs(c).getString("genero", "");
        if ("Mujer".equals(genero)) return "Te quiero hidratada y conmigo";
        if ("Hombre".equals(genero)) return "Te quiero hidratado y conmigo";
        return "Te quiero con agua y conmigo";
    }

    /** {ml tomados hoy, meta de hoy}. Suma lo anotado que la app todavía no recogió. */
    private static int[] hoy(Context c) {
        SharedPreferences p = prefs(c);
        String hoy = dia(System.currentTimeMillis());
        boolean mismoDia = hoy.equals(p.getString("dia", ""));
        int ml = mismoDia ? p.getInt("ml", 0) : 0;
        int meta = p.getInt(mismoDia ? "meta" : "metaBase", 0);
        JSONArray anotados = registros(c);
        for (int i = 0; i < anotados.length(); i++) {
            JSONObject r = anotados.optJSONObject(i);
            if (r != null && hoy.equals(r.optString("dia"))) ml += r.optInt("ml");
        }
        return new int[] { ml, meta };
    }

    static synchronized void pintarWidgets(Context c) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(c);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(c, AvisosWidget.class));
        if (ids.length == 0) return;
        int[] h = hoy(c);
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget_hydra);
        boolean lista = h[1] > 0;
        int pct = lista ? Math.round(h[0] * 100f / h[1]) : 0;
        v.setTextViewText(R.id.widget_pct, lista ? pct + "%" : "");
        v.setTextViewText(R.id.widget_detalle, lista ? miles(h[0]) + " de " + miles(h[1]) + " ml" : "Abrí Hydra para empezar");
        v.setProgressBar(R.id.widget_barra, 100, Math.min(100, pct), false);
        v.setViewVisibility(R.id.widget_vaso, lista ? View.VISIBLE : View.GONE);
        v.setOnClickPendingIntent(R.id.widget_fondo, abrirApp(c));
        v.setOnClickPendingIntent(R.id.widget_vaso, difusion(c, TOMAR, 2004, 1));
        mgr.updateAppWidget(ids, v);
    }

    private static PendingIntent abrirApp(Context c) {
        Intent abrir = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(c, 0, abrir, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("hydra_avisos", Context.MODE_PRIVATE);
    }

    private static String dia(long t) {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(t));
    }

    private static String miles(int n) {
        return String.valueOf(n).replaceAll("\\B(?=(\\d{3})+(?!\\d))", ".");
    }

    /** Guarda lo que manda la app y deja puestas las alarmas. */
    static synchronized void programar(Context c, String tiempos, String dia, int ml, int meta, int metaBase, String canal, String genero, int desde, int hasta) {
        prefs(c).edit()
            .putString("tiempos", tiempos).putString("dia", dia).putInt("ml", ml)
            .putInt("meta", meta).putInt("metaBase", metaBase).putString("canal", canal).putString("genero", genero)
            .putInt("desde", desde).putInt("hasta", hasta)
            .apply();
        ponerAlarmas(c);
        pintarWidgets(c);
    }

    static synchronized void ponerAlarmas(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        long[] tiempos = tiempos(c);
        long ahora = System.currentTimeMillis();
        for (int i = 0; i < MAX_ALARMAS; i++) {
            if (i < tiempos.length && tiempos[i] > ahora) alarma(c, am, i, tiempos[i]);
            else am.cancel(difusion(c, DISPARAR, i, 0));
        }
        long luego = prefs(c).getLong("luego", 0);
        if (luego > ahora) alarma(c, am, COD_LUEGO, luego);
        if (tiempos.length == 0) {
            am.cancel(difusion(c, DISPARAR, COD_LUEGO, 0));
            am.cancel(difusion(c, EXTRA, COD_EXTRA, 0));
            prefs(c).edit().remove("luego").apply();
        }
    }

    private static void alarma(Context c, AlarmManager am, int codigo, long cuando) {
        alarma(c, am, difusion(c, DISPARAR, codigo, 0), cuando);
    }

    private static void alarma(Context c, AlarmManager am, PendingIntent pi, long cuando) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, cuando, pi);
        } else {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, cuando, pi);
        }
    }

    private static PendingIntent difusion(Context c, String accion, int codigo, int vasos) {
        Intent i = new Intent(c, AvisosReceiver.class).setAction(accion).putExtra(VASOS, vasos);
        return PendingIntent.getBroadcast(c, codigo, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static long[] tiempos(Context c) {
        String s = prefs(c).getString("tiempos", "");
        if (s.isEmpty()) return new long[0];
        String[] partes = s.split(",");
        long[] out = new long[partes.length];
        for (int i = 0; i < partes.length; i++) out[i] = Long.parseLong(partes[i]);
        return out;
    }

    private static JSONArray registros(Context c) {
        try {
            return new JSONArray(prefs(c).getString("registros", "[]"));
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    /** Atrasado: para esta hora faltan 300 ml o más del ritmo del día (como en app.js). */
    static synchronized boolean atrasado(Context c) {
        int desde = prefs(c).getInt("desde", 8 * 60);
        int hasta = prefs(c).getInt("hasta", 22 * 60);
        if (hasta <= desde) hasta += 24 * 60;
        Calendar ahora = Calendar.getInstance();
        int m = ahora.get(Calendar.HOUR_OF_DAY) * 60 + ahora.get(Calendar.MINUTE);
        if (m < desde && m + 24 * 60 <= hasta) m += 24 * 60;
        double parte = Math.max(0, Math.min(1, (m - desde) / (double) (hasta - desde)));
        int[] h = hoy(c);
        return h[1] * parte - h[0] >= 300;
    }

    /** Si va atrasado, pone un aviso más a mitad de camino del siguiente de hoy. */
    static synchronized void adelantar(Context c) {
        if (!atrasado(c)) return;
        long ahora = System.currentTimeMillis();
        for (long t : tiempos(c)) {
            if (t <= ahora + 60000L) continue;
            if (dia(ahora).equals(dia(t))) {
                AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
                alarma(c, am, difusion(c, EXTRA, COD_EXTRA, 0), ahora + (t - ahora) / 2);
            }
            return;
        }
    }

    /** Muestra el aviso. Si la meta del día ya está cumplida no molesta (salvo en la prueba). */
    static synchronized void mostrar(Context c, boolean prueba) {
        SharedPreferences p = prefs(c);
        long ahora = System.currentTimeMillis();
        String hoy = dia(ahora);
        pintarWidgets(c);
        int[] h = hoy(c);
        int ml = h[0];
        int meta = h[1] > 0 ? h[1] : 2000;
        int falta = meta - ml;
        if (falta <= 0 && !prueba) return;

        // Lo que falta se reparte entre los avisos que quedan hoy: 1 o 2 vasos cada vez.
        int quedan = 0;
        for (long t : tiempos(c)) if (t >= ahora - 5 * 60000L && hoy.equals(dia(t))) quedan++;
        quedan = Math.max(1, quedan);
        int vasos = Math.max(1, Math.min(2, (int) Math.ceil(falta / (double) (VASO_ML * quedan))));
        String texto = falta <= 0
            ? "Ya cumpliste tu meta de " + miles(meta) + " ml."
            : "Llevás " + miles(ml) + " de " + miles(meta) + " ml · Ahora: " + (vasos == 1 ? "1 vaso" : "2 vasos");

        int icono = c.getResources().getIdentifier("ic_stat_hydra", "drawable", c.getPackageName());
        Notification n = new NotificationCompat.Builder(c, p.getString("canal", "hydra-cristal-v1"))
            .setSmallIcon(icono != 0 ? icono : android.R.drawable.ic_popup_reminder)
            .setColor(0xFF38BDF8)
            .setContentTitle(frase(c, ml, meta))
            .setContentText(texto)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(texto))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(abrirApp(c))
            .addAction(0, "1 vaso", difusion(c, TOMAR, 2001, 1))
            .addAction(0, "2 vasos", difusion(c, TOMAR, 2002, 2))
            .addAction(0, "Ahora no", difusion(c, LUEGO, 2003, 0))
            .build();
        try {
            NotificationManagerCompat.from(c).notify(ID_AVISO, n);
        } catch (SecurityException ignorada) {
            // Sin permiso de notificaciones no hay nada que mostrar.
        }
    }

    static synchronized void tomar(Context c, int vasos) {
        long ahora = System.currentTimeMillis();
        JSONArray anotados = registros(c);
        try {
            anotados.put(new JSONObject().put("dia", dia(ahora)).put("ml", vasos * VASO_ML));
        } catch (JSONException e) {
            return;
        }
        // commit: el sistema puede cerrar el proceso nada más terminar.
        prefs(c).edit().putString("registros", anotados.toString()).remove("luego").commit();
        ((AlarmManager) c.getSystemService(Context.ALARM_SERVICE)).cancel(difusion(c, DISPARAR, COD_LUEGO, 0));
        NotificationManagerCompat.from(c).cancel(ID_AVISO);
        pintarWidgets(c);
    }

    /** Lo que hay que contar al servidor: se calcula antes de que la app recoja lo anotado. */
    static synchronized void compartir(Context c, android.content.BroadcastReceiver.PendingResult pendiente) {
        int[] h = hoy(c);
        Subida.subir(c, dia(System.currentTimeMillis()), h[0], h[1], pendiente);
    }

    static synchronized void luego(Context c) {
        long cuando = System.currentTimeMillis() + ESPERA;
        prefs(c).edit().putLong("luego", cuando).commit();
        alarma(c, (AlarmManager) c.getSystemService(Context.ALARM_SERVICE), COD_LUEGO, cuando);
        NotificationManagerCompat.from(c).cancel(ID_AVISO);
    }

    /** Entrega a la app lo anotado desde las notificaciones y lo borra de aquí. */
    static synchronized JSONArray recoger(Context c) {
        JSONArray anotados = registros(c);
        prefs(c).edit().remove("registros").commit();
        return anotados;
    }
}
