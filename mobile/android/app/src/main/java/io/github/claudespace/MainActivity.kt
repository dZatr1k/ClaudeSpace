package io.github.claudespace

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    private var permissionResult: ((Boolean) -> Unit)? = null

    // Android's own permission dialog, registered before the activity starts (an activity result contract)
    private val notifyPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            permissionResult?.invoke(granted)
            permissionResult = null
        }

    /** the page's theme (BridgePlugin, ui.theme), applied again on resume: Capacitor's SystemBars resets the bars then */
    private var theme: Pair<Boolean, Int>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(BridgePlugin::class.java)
        super.onCreate(savedInstanceState)
        drawUnderBars()
        // screens are browser history entries (src/mobile/store.ts): back closes a chat or the settings first
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val web = bridge?.webView
                if (web != null && web.canGoBack()) {
                    web.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                }
            }
        })
    }

    /**
     * The page draws under the system bars and keeps clear of them itself: Capacitor's SystemBars puts the insets into
     * --safe-area-inset-* (src/mobile/styles.css). Android 15+ lays out every app this way. On Android 14 and older the
     * window also fitted its content to the bars, so the space was there twice: empty strips above the header, below
     * the input field and above the keyboard. Transparent bars show the page's background under them.
     */
    @Suppress("DEPRECATION")
    private fun drawUnderBars() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT < 35) {
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
        }
        // no grey scrim over the three-button navigation bar
        if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
    }

    /** the bars and the WebView for the journal, once per change: what to look at if strips show up again */
    private var lastWindowInfo: String? = null

    fun windowInfo(): String? {
        val insets = ViewCompat.getRootWindowInsets(window.decorView) ?: return null
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val d = resources.displayMetrics.density
        val webView = WebView.getCurrentWebViewPackage()?.versionName?.substringBefore('.') ?: "?"
        val info = "window: Android ${Build.VERSION.SDK_INT}, WebView $webView, under the bars, " +
            "bars top ${(bars.top / d).toInt()} dp, bottom ${(bars.bottom / d).toInt()} dp"
        if (info == lastWindowInfo) return null
        lastWindowInfo = info
        return info
    }

    override fun onResume() {
        super.onResume()
        theme?.let { (dark, color) -> paintBars(dark, color) }
    }

    fun applyTheme(dark: Boolean, background: String) {
        val color = runCatching { Color.parseColor(background) }.getOrDefault(if (dark) 0xFF121110.toInt() else 0xFFFBFAF8.toInt())
        theme = dark to color
        paintBars(dark, color)
    }

    private fun paintBars(dark: Boolean, color: Int) {
        window.decorView.setBackgroundColor(color)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    fun notificationsAllowed(): Boolean {
        val permitted = Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        return permitted && NotificationManagerCompat.from(this).areNotificationsEnabled()
    }

    /** Asks for POST_NOTIFICATIONS (Android 13+); the answer comes to `done`. Older Android has nothing to ask. */
    fun askNotifications(done: (Boolean) -> Unit) {
        if (Build.VERSION.SDK_INT < 33) return done(notificationsAllowed())
        permissionResult = done
        notifyPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
}
