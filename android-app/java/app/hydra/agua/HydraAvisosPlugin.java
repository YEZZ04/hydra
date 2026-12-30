package app.hydra.agua;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import com.google.firebase.messaging.FirebaseMessaging;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Puente entre la app web y los avisos nativos. */
@CapacitorPlugin(name = "HydraAvisos")
public class HydraAvisosPlugin extends Plugin {
    private static HydraAvisosPlugin activo;

    @Override
    public void load() {
        activo = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (activo == this) activo = null;
    }

    static void avisarRegistro() {
        if (activo != null) activo.notifyListeners("registro", new JSObject());
    }

    /** Prepara el canal de pellizcos y devuelve la dirección de avisos de este teléfono. */
    @PluginMethod
    public void tokenPush(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel canal = new NotificationChannel("pellizcos", "Pellizcos", NotificationManager.IMPORTANCE_HIGH);
                canal.enableVibration(true);
                canal.setVibrationPattern(new long[] { 0, 120, 80, 120 });
                getContext().getSystemService(NotificationManager.class).createNotificationChannel(canal);
            }
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(tarea -> {
                JSObject out = new JSObject();
                out.put("token", tarea.isSuccessful() && tarea.getResult() != null ? tarea.getResult() : "");
                call.resolve(out);
            });
        } catch (Exception e) {
            call.reject("Sin avisos al instante", e);
        }
    }

    /** Pide que el ahorro de batería no frene los avisos con la app cerrada. */
    @PluginMethod
    public void bateria(PluginCall call) {
        try {
            Context c = getContext();
            PowerManager energia = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
            if (Build.VERSION.SDK_INT >= 23 && !energia.isIgnoringBatteryOptimizations(c.getPackageName())) {
                getActivity().startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + c.getPackageName())));
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("No se pudo pedir", e);
        }
    }

    /** Sesión de la racha, para subir el agua anotada con la app cerrada. */
    @PluginMethod
    public void sesion(PluginCall call) {
        Subida.sesion(getContext(), call.getString("uid", ""), call.getString("refresh", ""));
        call.resolve();
    }

    @PluginMethod
    public void programar(PluginCall call) {
        Avisos.programar(getContext(),
            call.getString("tiempos", ""),
            call.getString("dia", ""),
            call.getInt("ml", 0),
            call.getInt("meta", 2000),
            call.getInt("metaBase", 2000),
            call.getString("canal", "hydra-cristal-v1"),
            call.getString("genero", ""),
            call.getInt("desde", 8 * 60),
            call.getInt("hasta", 22 * 60));
        call.resolve();
    }

    @PluginMethod
    public void probar(PluginCall call) {
        Avisos.mostrar(getContext(), true);
        call.resolve();
    }

    @PluginMethod
    public void recoger(PluginCall call) {
        JSObject out = new JSObject();
        out.put("registros", Avisos.recoger(getContext()));
        call.resolve(out);
    }
}
