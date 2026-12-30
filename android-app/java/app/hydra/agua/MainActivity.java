package app.hydra.agua;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(HydraAvisosPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
