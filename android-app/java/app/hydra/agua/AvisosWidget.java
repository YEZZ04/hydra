package app.hydra.agua;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;

/** Widget de la pantalla de inicio: avance de hoy y botón "+ 1 vaso". */
public class AvisosWidget extends AppWidgetProvider {
    @Override
    public void onUpdate(Context c, AppWidgetManager mgr, int[] ids) {
        Avisos.pintarWidgets(c);
    }
}