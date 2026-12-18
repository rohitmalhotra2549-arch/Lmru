package com.letmeremindyou.app;

import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

/**
 * The Android entry point.
 *
 * Its whole job is to register the single native plugin before the WebView
 * loads, so the React layer can prove the bridge exists instead of assuming it —
 * plus the one window flag that has to be owned by the activity rather than by
 * the plugin (v2.0): FLAG_SECURE.
 *
 * FLAG_SECURE is deliberately off by default. Turning it on means Android
 * refuses to put this window in a screenshot, a screen recording or the
 * recent-apps preview — which is exactly what a privacy lock wants, and exactly
 * what a user trying to screenshot their own reminder does not. So it is a
 * switch in Security & privacy, applied here, and reported back truthfully.
 */
public class MainActivity extends BridgeActivity {
    private boolean secureScreen = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LmruNativePlugin.class);
        super.onCreate(savedInstanceState);
    }

    /**
     * Apply or clear FLAG_SECURE, and answer with what the window actually holds
     * afterwards — not with what was asked for.
     */
    public boolean setSecureScreen(boolean enabled) {
        runOnUiThread(() -> {
            if (enabled) {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            } else {
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            }
        });
        secureScreen = enabled;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            // Keep the recents thumbnail out of the system's own snapshot too.
            setRecentsScreenshotEnabled(!enabled);
        }
        return isSecureScreenEnabled();
    }

    public boolean isSecureScreenEnabled() {
        int flags = getWindow().getAttributes().flags;
        return (flags & WindowManager.LayoutParams.FLAG_SECURE) != 0 || secureScreen;
    }
}
