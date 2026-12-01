package ai.harness.remote;

import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import android.webkit.PermissionRequest;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(BackgroundAttentionPlugin.class);
        registerPlugin(LiveEventsPlugin.class);
        registerPlugin(PairingScannerPlugin.class);
        final boolean lk = "ai.harness.remote.lk".equals(getPackageName());
        if (lk) registerPlugin(LkVoicePlugin.class);
        super.onCreate(savedInstanceState);
        if (bridge != null) {
            if (lk) bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(bridge) {
                @Override
                public void onPermissionRequest(PermissionRequest request) {
                    final String[] resources = request.getResources();
                    final boolean local = "http://localhost".equals(request.getOrigin().toString())
                        || "http://localhost/".equals(request.getOrigin().toString());
                    if (local && resources.length == 1 && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])
                        && checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                        request.grant(resources);
                    } else request.deny();
                }
            });
            bridge.addWebViewListener(new WebViewListener() {
                /**
                 * Android may kill the WebView renderer while the app sits in the background. Left
                 * unhandled, the app process is killed and the next notification tap can show an
                 * empty page. Rebuild this activity instead, so only that case reloads the app;
                 * an ordinary notification tap keeps the running app as it is.
                 */
                @Override
                public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                    Log.w("HarnessRemote", "WebView renderer gone; recreating the activity");
                    runOnUiThread(() -> {
                        if (!isFinishing() && !isDestroyed()) recreate();
                    });
                    return true;
                }
            });
        }
    }
}
