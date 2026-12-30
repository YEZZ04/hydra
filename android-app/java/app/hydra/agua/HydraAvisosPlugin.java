package app.hydra.agua;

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
