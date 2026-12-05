import Foundation
import Security

// The calendar widget's data: one JSON snapshot per view (personal / household /
// business), kept in the keychain group the app and its extensions share (the
// same group as ShareTokenStore — keychain-access-groups in App.entitlements and
// LivWidget.entitlements). The app writes (LivWidgetPlugin, from
// calendar/widget-snapshot.js); the widget only reads. A keychain group is used
// rather than an App Group container because it already signs cleanly through
// the CI's ad hoc archive + cloud-signed export (CAPACITOR.md → Share sheet).
//
// Compiled into BOTH the app and the LivWidget extension.
enum WidgetSnapshotStore {
    // Same group as ShareTokenStore.accessGroup (spelled out: the widget target
    // doesn't compile ShareTokenStore). Must match the .entitlements files.
    static let accessGroup = "6RTNUZR7K5.com.mrlukedevans.live.shared"
    private static let service = "com.mrlukedevans.live.widget"
    static let views = ["personal", "household", "business"]
    private static let lastViewAccount = "last-view"

    private static func query(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: accessGroup
        ]
    }

    @discardableResult
    private static func write(_ account: String, _ data: Data) -> OSStatus {
        let update: [String: Any] = [
            kSecValueData as String: data,
            // The widget draws while the phone is locked, so not WhenUnlocked.
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let status = SecItemUpdate(query(account) as CFDictionary, update as CFDictionary)
        if status != errSecItemNotFound { return status }
        var add = query(account)
        add.merge(update) { _, new in new }
        return SecItemAdd(add as CFDictionary, nil)
    }

    private static func read(_ account: String) -> Data? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess else { return nil }
        return item as? Data
    }

    /// Stores one view's snapshot and remembers it as the view last used.
    @discardableResult
    static func save(view: String, json: String) -> OSStatus {
        guard views.contains(view) else { return errSecParam }
        let status = write("snapshot-\(view)", Data(json.utf8))
        if status == errSecSuccess { write(lastViewAccount, Data(view.utf8)) }
        return status
    }

    static func load(view: String) -> Data? {
        guard views.contains(view) else { return nil }
        return read("snapshot-\(view)")
    }

    static func lastView() -> String? {
        guard let data = read(lastViewAccount), let view = String(data: data, encoding: .utf8), views.contains(view) else { return nil }
        return view
    }

    /// The Lock Screen weather widget's place and last reading (weather-condition.js
    /// widgetWeatherPayload). Not tied to a view.
    @discardableResult
    static func saveWeather(json: String) -> OSStatus { write("weather", Data(json.utf8)) }

    static func loadWeather() -> Data? { read("weather") }

    static func clearAll() {
        SecItemDelete(query("weather") as CFDictionary)
        for view in views { SecItemDelete(query("snapshot-\(view)") as CFDictionary) }
        SecItemDelete(query(lastViewAccount) as CFDictionary)
    }
}
