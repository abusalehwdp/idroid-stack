import SwiftUI
import WebKit

struct AndroidWebView: UIViewRepresentable {
    let url: URL
    let reloadTrigger: Int

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.javaScriptCanOpenWindowsAutomatically = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.uiDelegate = context.coordinator
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 0.035, green: 0.047, blue: 0.078, alpha: 1.0)
        webView.scrollView.bounces = false
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never

        context.coordinator.lastLoadedURL = url
        context.coordinator.lastReloadTrigger = reloadTrigger
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        if context.coordinator.lastLoadedURL != url || context.coordinator.lastReloadTrigger != reloadTrigger {
            context.coordinator.lastLoadedURL = url
            context.coordinator.lastReloadTrigger = reloadTrigger
            webView.load(URLRequest(url: url))
        }
    }

    final class Coordinator: NSObject, WKUIDelegate, WKNavigationDelegate {
        var lastLoadedURL: URL?
        var lastReloadTrigger: Int = 0

        func webView(
            _ webView: WKWebView,
            runJavaScriptAlertPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping () -> Void
        ) {
            presentAlert(title: "iDroidStack", message: message, isConfirm: false) { _ in
                completionHandler()
            }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptConfirmPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (Bool) -> Void
        ) {
            presentAlert(title: "Confirm", message: message, isConfirm: true, completion: completionHandler)
        }

        private func presentAlert(
            title: String,
            message: String,
            isConfirm: Bool,
            completion: @escaping (Bool) -> Void
        ) {
            guard
                let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
                let root = scene.windows.first(where: { $0.isKeyWindow })?.rootViewController
            else {
                completion(false)
                return
            }

            let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
            if isConfirm {
                alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completion(false) })
                alert.addAction(UIAlertAction(title: "OK", style: .destructive) { _ in completion(true) })
            } else {
                alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completion(true) })
            }
            root.present(alert, animated: true)
        }
    }
}
