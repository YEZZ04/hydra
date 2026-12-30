package app.hydra.agua;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Alarmas, botones de la notificación y reinicio del teléfono. No abre la app. */
public class AvisosReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        String accion = intent.getAction();
        if (Avisos.DISPARAR.equals(accion)) {
            Avisos.mostrar(c, false);
            Avisos.adelantar(c);
        } else if (Avisos.EXTRA.equals(accion)) {
            if (Avisos.atrasado(c)) Avisos.mostrar(c, false);
        } else if (Avisos.TOMAR.equals(accion)) {
            Avisos.tomar(c, intent.getIntExtra(Avisos.VASOS, 1));
            Avisos.compartir(c, goAsync());
            HydraAvisosPlugin.avisarRegistro();
        } else if (Avisos.LUEGO.equals(accion)) {
            Avisos.luego(c);
        } else if (Intent.ACTION_BOOT_COMPLETED.equals(accion) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(accion)) {
            Avisos.ponerAlarmas(c);
        }
    }
}
