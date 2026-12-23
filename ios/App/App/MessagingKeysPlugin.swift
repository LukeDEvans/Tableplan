import Foundation
import Capacitor
import Security

// The wrapping key for encrypted messaging's on-device store (MESSAGING_DESIGN.md §3),
// exposed as the "MessagingKeys" plugin (native-bridge.js → nativeMessagingKeys()).
//
// One random 32-byte key, created on first use and kept in this app's Keychain:
// readable only after the phone's first unlock since boot, never synced to iCloud
// or restored to another phone (…ThisDeviceOnly). The web view uses it to encrypt
// everything messaging stores in IndexedDB, so the store is useless without this
// phone's Keychain.
//   • wrapKey()  → { key: "<base64>" } — creates it the first time
//   • destroy()  → deletes it (Reset messaging); everything stored becomes unreadable
//   • secretGet/secretSet/secretRemove({ name[, value] }) — a small secret in its own
//     Keychain item (service …liv-secrets, account = name), readable only while the
//     phone is unlocked, never synced or restored elsewhere. Names must start "ha:"
//     (the Home Assistant address and token, HOME_DESIGN.md; the owner 2026-12-13).
@objc(MessagingKeysPlugin)
public class MessagingKeysPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MessagingKeysPlugin"
    public let jsName = "MessagingKeys"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "wrapKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "destroy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secretGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secretSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secretRemove", returnType: CAPPluginReturnPromise)
    ]

    private let secretService = "com.mrlukedevans.live.liv-secrets"

    private func secretName(_ call: CAPPluginCall) -> String? {
        guard let name = call.getString("name"), name.hasPrefix("ha:"), name.count <= 100 else {
            call.reject("Not an allowed secret name.", "NAME")
            return nil
        }
        return name
    }

    private func secretQuery(_ name: String) -> [String: Any] {
        return [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: secretService, kSecAttrAccount as String: name]
    }

    @objc func secretGet(_ call: CAPPluginCall) {
        guard let name = secretName(call) else { return }
        var query = secretQuery(name)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &out)
        if status == errSecSuccess, let data = out as? Data, let value = String(data: data, encoding: .utf8) {
            call.resolve(["value": value])
        } else {
            call.resolve(["value": NSNull()])
        }
    }

    @objc func secretSet(_ call: CAPPluginCall) {
        guard let name = secretName(call) else { return }
        guard let value = call.getString("value"), value.utf8.count <= 16384 else { call.reject("No value.", "VALUE"); return }
        SecItemDelete(secretQuery(name) as CFDictionary)
        var item = secretQuery(name)
        item[kSecValueData as String] = Data(value.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        if status == errSecSuccess { call.resolve() } else { call.reject("Keychain refused it (\(status))", "KEYCHAIN") }
    }

    @objc func secretRemove(_ call: CAPPluginCall) {
        guard let name = secretName(call) else { return }
        SecItemDelete(secretQuery(name) as CFDictionary)
        call.resolve()
    }

    private let service = "com.mrlukedevans.live.messaging"
    private let account = "store-wrap-key-v1"

    private func baseQuery() -> [String: Any] {
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }

    private func load() -> Data? {
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &out)
        guard status == errSecSuccess, let data = out as? Data, data.count == 32 else { return nil }
        return data
    }

    @objc func wrapKey(_ call: CAPPluginCall) {
        if let existing = load() {
            call.resolve(["key": existing.base64EncodedString()])
            return
        }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            call.reject("No secure random bytes", "RANDOM")
            return
        }
        let data = Data(bytes)
        var item = baseQuery()
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        if status == errSecSuccess {
            call.resolve(["key": data.base64EncodedString()])
        } else if status == errSecDuplicateItem, let existing = load() {
            call.resolve(["key": existing.base64EncodedString()])
        } else {
            call.reject("Keychain refused the key (\(status))", "KEYCHAIN")
        }
    }

    @objc func destroy(_ call: CAPPluginCall) {
        SecItemDelete(baseQuery() as CFDictionary)
        call.resolve()
    }
}
