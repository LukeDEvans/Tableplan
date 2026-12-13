import Foundation
import Capacitor

// Hands the receipt share token to the Share Extension, exposed as the
// "ShareToken" plugin (native-bridge.js → nativeShareToken()).
//   • set({ token })  → stores it in the shared keychain group; rejects with
//                       the OSStatus if the keychain refuses
//   • clear()         → removes it (sign-out)
//   • status()        → { present: Bool }
//   • setLiv({ key }) / clearLiv() / statusLiv() → Liv's share key (#26), its own item
@objc(ShareTokenPlugin)
public class ShareTokenPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ShareTokenPlugin"
    public let jsName = "ShareToken"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        // Liv's share key (#26) — its own methods, so an app build that predates
        // them can never write it over the receipt token.
        CAPPluginMethod(name: "setLiv", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearLiv", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "statusLiv", returnType: CAPPluginReturnPromise)
    ]

    @objc func set(_ call: CAPPluginCall) {
        guard let token = call.getString("token"), !token.isEmpty, token.count < 4096 else {
            call.reject("token required", "INVALID")
            return
        }
        let status = ShareTokenStore.save(token)
        if status == errSecSuccess {
            call.resolve()
        } else {
            call.reject("Keychain refused the token (\(status))", "KEYCHAIN")
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        ShareTokenStore.clear()
        call.resolve()
    }

    @objc func status(_ call: CAPPluginCall) {
        call.resolve(["present": ShareTokenStore.load() != nil])
    }

    @objc func setLiv(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), key.hasPrefix("lsk1."), key.count < 256 else {
            call.reject("key required", "INVALID")
            return
        }
        let status = ShareTokenStore.save(key, account: ShareTokenStore.livAccount)
        if status == errSecSuccess { call.resolve() } else { call.reject("Keychain refused the key (\(status))", "KEYCHAIN") }
    }

    @objc func clearLiv(_ call: CAPPluginCall) {
        ShareTokenStore.clear(account: ShareTokenStore.livAccount)
        call.resolve()
    }

    @objc func statusLiv(_ call: CAPPluginCall) {
        call.resolve(["present": ShareTokenStore.load(account: ShareTokenStore.livAccount) != nil])
    }
}
