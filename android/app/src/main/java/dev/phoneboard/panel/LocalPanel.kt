package dev.phoneboard.panel

import android.app.Activity
import android.net.Uri
import android.webkit.WebMessage
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream

internal class LocalPanel(
    activity: Activity,
    resources: PanelResources,
    private val pageChanged: () -> Unit,
    private val bridgeMessage: (String) -> Unit,
) {
    private val assets = WebViewAssetLoader.Builder()
        .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(activity))
        .build()

    val view = WebView(activity)
    val hasBridge = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
    var isReady = false
        private set
    var hasError = false
        private set

    init {
        view.setBackgroundColor(0xFF0C0F15.toInt())
        with(view.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            javaScriptCanOpenWindowsAutomatically = false
            mediaPlaybackRequiresUserGesture = true
        }
        if (hasBridge) {
            WebViewCompat.addWebMessageListener(view, "PhoneBoard", setOf(ORIGIN.toString())) {
                source, message, sourceOrigin, isMainFrame, _ ->
                if (isMainFrame && source.url == PANEL_URL && isLocalOrigin(sourceOrigin) &&
                    message.type == WebMessageCompat.TYPE_STRING
                ) {
                    message.data?.let(bridgeMessage)
                }
            }
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                val uri = request.url
                if (isLocalOrigin(uri) && request.method == "GET" && !request.isForMainFrame &&
                    uri.path?.startsWith("/resources/") == true) {
                    val key = uri.path!!.removePrefix("/resources/")
                    val mime = PanelResources.mime(key) ?: return emptyResponse(404, "Not Found")
                    val stream = resources.open(key) ?: return emptyResponse(404, "Not Found")
                    return WebResourceResponse(mime, null, 200, "OK", mapOf(
                        "Content-Security-Policy" to "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox",
                        "X-Content-Type-Options" to "nosniff", "Cache-Control" to "no-store",
                    ), stream)
                }
                if (!isPanelAsset(uri) || request.method != "GET") return emptyResponse(403, "Forbidden")
                val resource = assets.shouldInterceptRequest(uri) ?: return emptyResponse(404, "Not Found")
                if (resource.data == null) return emptyResponse(404, "Not Found")
                resource.responseHeaders = mapOf(
                    "Content-Security-Policy" to CONTENT_POLICY,
                    "X-Content-Type-Options" to "nosniff",
                )
                return resource
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (url != PANEL_URL || hasError) return
                isReady = true
                pageChanged()
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) fail()
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, error: WebResourceResponse) {
                if (request.isForMainFrame) fail()
            }
        }
    }

    fun load() {
        isReady = false
        hasError = false
        view.loadUrl(PANEL_URL)
    }

    fun send(payload: String) {
        if (isReady) view.postWebMessage(WebMessage(payload), ORIGIN)
    }

    private fun fail() {
        isReady = false
        hasError = true
        pageChanged()
    }

    private fun isPanelAsset(uri: Uri): Boolean {
        return isLocalOrigin(uri) && uri.port == -1 && uri.path?.startsWith("/assets/panel/") == true &&
            uri.pathSegments.none { it == "." || it == ".." }
    }

    private fun isLocalOrigin(uri: Uri): Boolean =
        uri.scheme == ORIGIN.scheme && uri.host == ORIGIN.host &&
            (uri.port == -1 || uri.port == 443) && uri.encodedUserInfo == null

    private fun emptyResponse(status: Int, reason: String): WebResourceResponse {
        return WebResourceResponse(
            "text/plain", "utf-8", status, reason, emptyMap(), ByteArrayInputStream(ByteArray(0)),
        )
    }

    private companion object {
        val ORIGIN: Uri = Uri.parse("https://${WebViewAssetLoader.DEFAULT_DOMAIN}")
        val PANEL_URL = "$ORIGIN/assets/panel/index.html"
        const val CONTENT_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
            "img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; " +
            "base-uri 'none'; frame-src 'none'; form-action 'none'"
    }
}
