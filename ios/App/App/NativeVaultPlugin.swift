import Capacitor
import CryptoKit
import Foundation
import LocalAuthentication
import Security
import UIKit
import UniformTypeIdentifiers

/// Native side of the vault, see src/platform/native.ts.
///
/// The key wrapping key is 32 random bytes stored as a Keychain item with an
/// access control of `.userPresence` (Face ID, Touch ID or the device
/// passcode) and `kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly`: the Secure
/// Enclave releases it only after the user authenticated, it never leaves the
/// device nor appears in backups, and it is deleted if the passcode is removed.
@objc(NativeVaultPlugin)
public class NativeVaultPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "NativeVaultPlugin"
    public let jsName = "NativeVault"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "createKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wrapKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unwrapKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readVault", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeVault", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteVault", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copySensitive", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveFile", returnType: CAPPluginReturnPromise),
    ]

    private let keyService = "fr.gouv.anct.suite.totp.vault-kek"
    private let keyAccount = "v1"
    private let cekBytes = 32
    private var pendingExport: (call: CAPPluginCall, url: URL)?
    private var privacyCover: UIView?

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(captureChanged), name: UIScreen.capturedDidChangeNotification, object: nil)
        center.addObserver(self, selector: #selector(coverScreen), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(uncoverScreen), name: UIApplication.didBecomeActiveNotification, object: nil)
        // Exports interrupted by the app being killed leave plaintext behind.
        try? FileManager.default.removeItem(at: exportDirectory)
    }

    // MARK: Key store

    @objc func getStatus(_ call: CAPPluginCall) {
        call.resolve(["deviceSecure": isDeviceSecure()])
    }

    /// deviceOwnerAuthentication can be evaluated when a passcode is set.
    private func isDeviceSecure() -> Bool {
        var error: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
    }

    @objc func createKey(_ call: CAPPluginCall) {
        deleteKeyItem()
        guard isDeviceSecure() else {
            call.reject("A device passcode is required", "NOT_SECURE")
            return
        }
        var flagsError: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .userPresence, &flagsError
        ) else {
            call.reject("Access control creation failed", "FAILED")
            return
        }
        var kek = Data(count: cekBytes)
        let random = kek.withUnsafeMutableBytes { buffer in
            SecRandomCopyBytes(kSecRandomDefault, buffer.count, buffer.baseAddress!)
        }
        defer { kek.resetBytes(in: 0..<kek.count) }
        guard random == errSecSuccess else {
            call.reject("Random generation failed", "FAILED")
            return
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keyService,
            kSecAttrAccount as String: keyAccount,
            kSecAttrSynchronizable as String: false,
            kSecAttrAccessControl as String: access,
            kSecValueData as String: kek,
        ]
        let status = SecItemAdd(query as CFDictionary, nil)
        if status == errSecSuccess {
            call.resolve()
        } else {
            call.reject("Keychain error \(status)", "FAILED")
        }
    }

    @objc func deleteKey(_ call: CAPPluginCall) {
        deleteKeyItem()
        call.resolve()
    }

    @objc func wrapKey(_ call: CAPPluginCall) {
        guard var cek = decode(call.getString("key")), cek.count == cekBytes else {
            call.reject("Invalid key", "FAILED")
            return
        }
        withKek(call) { kek in
            defer { cek.resetBytes(in: 0..<cek.count) }
            let sealed = try AES.GCM.seal(cek, using: kek)
            call.resolve([
                "iv": Data(sealed.nonce).base64EncodedString(),
                "encryptedKey": sealed.ciphertext.base64EncodedString(),
                "tag": sealed.tag.base64EncodedString(),
            ])
        }
    }

    @objc func unwrapKey(_ call: CAPPluginCall) {
        guard let iv = decode(call.getString("iv")), iv.count == 12,
              let tag = decode(call.getString("tag")), tag.count == 16,
              let encryptedKey = decode(call.getString("encryptedKey")), encryptedKey.count == cekBytes else {
            call.reject("Invalid wrapped key", "FAILED")
            return
        }
        withKek(call) { kek in
            let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: iv), ciphertext: encryptedKey, tag: tag)
            var cek = try AES.GCM.open(box, using: kek)
            defer { cek.resetBytes(in: 0..<cek.count) }
            call.resolve(["key": cek.base64EncodedString()])
        }
    }

    /// Reads the KEK from the Keychain, which shows the system authentication
    /// prompt, then runs `action` with it off the main thread.
    private func withKek(_ call: CAPPluginCall, _ action: @escaping (SymmetricKey) throws -> Void) {
        let context = LAContext()
        context.localizedReason = call.getString("reason") ?? "Unlock"
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keyService,
            kSecAttrAccount as String: keyAccount,
            kSecReturnData as String: true,
            kSecUseAuthenticationContext as String: context,
        ]
        DispatchQueue.global(qos: .userInitiated).async {
            var item: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &item)
            switch status {
            case errSecSuccess:
                guard var data = item as? Data, data.count == self.cekBytes else {
                    call.reject("Invalid key", "FAILED")
                    return
                }
                let kek = SymmetricKey(data: data)
                data.resetBytes(in: 0..<data.count)
                do {
                    try action(kek)
                } catch {
                    call.reject("Cryptographic operation failed", "FAILED")
                }
            case errSecUserCanceled:
                call.reject("Cancelled", "CANCELLED")
            case errSecItemNotFound:
                // Removing the device passcode deletes the item.
                call.reject("Key not found", "KEY_INVALIDATED")
            default:
                call.reject("Keychain error \(status)", "FAILED")
            }
        }
    }

    private func deleteKeyItem() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keyService,
            kSecAttrAccount as String: keyAccount,
        ]
        SecItemDelete(query as CFDictionary)
    }

    // MARK: Vault file

    private func vaultURL() throws -> URL {
        let directory = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        )
        return directory.appendingPathComponent("vault.json")
    }

    @objc func readVault(_ call: CAPPluginCall) {
        do {
            let url = try vaultURL()
            guard FileManager.default.fileExists(atPath: url.path) else {
                call.resolve(["data": NSNull()])
                return
            }
            call.resolve(["data": try String(contentsOf: url, encoding: .utf8)])
        } catch {
            call.reject("Vault read failed", "FAILED")
        }
    }

    @objc func writeVault(_ call: CAPPluginCall) {
        guard let data = call.getString("data")?.data(using: .utf8) else {
            call.reject("Missing data", "FAILED")
            return
        }
        do {
            var url = try vaultURL()
            // Encrypted by iOS while the device is locked, written atomically.
            try data.write(to: url, options: [.atomic, .completeFileProtection])
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try url.setResourceValues(values)
            call.resolve()
        } catch {
            call.reject("Vault write failed", "FAILED")
        }
    }

    @objc func deleteVault(_ call: CAPPluginCall) {
        if let url = try? vaultURL() {
            try? FileManager.default.removeItem(at: url)
        }
        call.resolve()
    }

    // MARK: Clipboard

    @objc func copySensitive(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        let seconds = Double(call.getInt("clearAfterSeconds") ?? 30)
        DispatchQueue.main.async {
            // Not synced to other devices through Universal Clipboard, and
            // removed by iOS once expired.
            UIPasteboard.general.setItems(
                [[UTType.utf8PlainText.identifier: text]],
                options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(seconds)]
            )
            call.resolve()
        }
    }

    // MARK: Files

    /// Lets the user pick where to save the file.
    @objc func saveFile(_ call: CAPPluginCall) {
        guard let data = call.getString("data")?.data(using: .utf8) else {
            call.reject("Missing data", "FAILED")
            return
        }
        let name = (call.getString("filename") ?? "export").replacingOccurrences(of: "/", with: "_")
        let directory = exportDirectory.appendingPathComponent(UUID().uuidString)
        let url = directory.appendingPathComponent(name)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
        } catch {
            call.reject("Write failed", "FAILED")
            return
        }
        DispatchQueue.main.async {
            // One save at a time: settle an older one rather than lose it.
            self.finishExport(cancelled: true)
            guard let controller = self.bridge?.viewController, controller.presentedViewController == nil else {
                try? FileManager.default.removeItem(at: directory)
                call.reject("Cannot show the save dialog", "FAILED")
                return
            }
            self.pendingExport = (call, url)
            let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
            picker.delegate = self
            controller.present(picker, animated: true)
        }
    }

    private var exportDirectory: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("exports", isDirectory: true)
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finishExport(cancelled: false)
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finishExport(cancelled: true)
    }

    private func finishExport(cancelled: Bool) {
        guard let pending = pendingExport else { return }
        pendingExport = nil
        try? FileManager.default.removeItem(at: pending.url.deletingLastPathComponent())
        if cancelled {
            pending.call.reject("Cancelled", "CANCELLED")
        } else {
            pending.call.resolve()
        }
    }

    // MARK: Screen protection

    private func isCaptured() -> Bool {
        bridge?.viewController?.view.window?.windowScene?.screen.isCaptured ?? false
    }

    @objc private func captureChanged() {
        notifyListeners("screenCaptureChanged", data: ["captured": isCaptured()])
    }

    /// Hides the codes from the app switcher snapshot.
    @objc private func coverScreen() {
        guard privacyCover == nil, let window = bridge?.viewController?.view.window else { return }
        let cover = UIView(frame: window.bounds)
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.backgroundColor = .systemBackground
        window.addSubview(cover)
        privacyCover = cover
    }

    @objc private func uncoverScreen() {
        privacyCover?.removeFromSuperview()
        privacyCover = nil
        // At load() the web view has no window yet, so a capture already
        // running at launch is only seen here. Retained until the web side
        // listens.
        if isCaptured() {
            notifyListeners("screenCaptureChanged", data: ["captured": true], retainUntilConsumed: true)
        }
    }

    // MARK: Helpers

    private func decode(_ value: String?) -> Data? {
        guard let value else { return nil }
        return Data(base64Encoded: value)
    }
}
