import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = CAPBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        // Opened by holding the app icon and choosing "Chat".
        if let item = connectionOptions.shortcutItem { _ = openShortcut(item) }
    }

    // Hold the app icon -> "Chat" (Info.plist UIApplicationShortcutItems): the
    // page gets credencehr://chat/open?t=<time> the way any app link reaches it
    // (@capacitor/app appUrlOpen, or getLaunchUrl on a cold start) and opens
    // Chat only (src/lib/chatApp.ts). The time makes each press its own.
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
        completionHandler(openShortcut(shortcutItem))
    }

    private func openShortcut(_ item: UIApplicationShortcutItem) -> Bool {
        guard item.type == "com.credence.chat",
              let url = URL(string: "credencehr://chat/open?t=\(Int(Date().timeIntervalSince1970 * 1000))") else { return false }
        return ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
