package app.tastytunes.mobile;

import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(android.os.Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(AxnDiscoveryPlugin.class);
        registerPlugin(AxnMediaPlugin.class);
        super.onCreate(savedInstanceState);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (bridge != null) {
                    bridge.triggerDocumentJSEvent("backbutton");
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                }
            }
        });
    }

    @Override
    public void onStart() {
        super.onStart();
        Diagnostics.get(this).record("App visibility", "foreground");
    }

    @Override
    public void onStop() {
        Diagnostics.get(this).record("App visibility", "background");
        super.onStop();
    }
}
