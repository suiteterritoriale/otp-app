package fr.gouv.anct.suite.totp;

import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeVaultPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // No screenshots, screen recording or casting of the codes, and a blank
        // thumbnail in the recent apps list.
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            setRecentsScreenshotEnabled(false);
        }
        WebView webView = getBridge().getWebView();
        // Ignore taps that go through another app's overlay (tapjacking);
        // Android 12 and later also block them system-wide.
        webView.setFilterTouchesWhenObscured(true);
        // Only accessibility tools (TalkBack...) may read the codes, not
        // other accessibility services, as used by banking trojans.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            webView.setAccessibilityDataSensitive(View.ACCESSIBILITY_DATA_SENSITIVE_YES);
        }
    }
}
