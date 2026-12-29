# Runs on Codemagic before the build. Adds iCloud save to the iPhone app.
from pathlib import Path

app = Path("ios/App/App")

(app / "CapacitorView.swift").write_text('''import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        MainViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(ICloudPlugin())
    }
}

public class ICloudPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ICloudPlugin"
    public let jsName = "ICloud"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise)
    ]
    private let store = NSUbiquitousKeyValueStore.default

    override public func load() {
        NotificationCenter.default.addObserver(
            self, selector: #selector(changedInCloud),
            name: NSUbiquitousKeyValueStore.didChangeExternallyNotification, object: store)
        store.synchronize()
    }

    @objc func changedInCloud() {
        notifyListeners("changed", data: [:])
    }

    @objc func get(_ call: CAPPluginCall) {
        let key = call.getString("key") ?? ""
        call.resolve(["value": store.string(forKey: key) ?? ""])
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let value = call.getString("value") else {
            call.reject("Missing key or value")
            return
        }
        store.set(value, forKey: key)
        store.synchronize()
        call.resolve()
    }
}
''')

(app / "App.entitlements").write_text('''<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>com.apple.developer.ubiquity-kvstore-identifier</key>
    <string>$(TeamIdentifierPrefix)$(CFBundleIdentifier)</string>
</dict>
</plist>
''')

project = Path("ios/App/App.xcodeproj/project.pbxproj")
text = project.read_text()
if "CODE_SIGN_ENTITLEMENTS" not in text:
    marker = "CODE_SIGN_STYLE = Automatic;\n"
    assert marker in text, "Could not find the signing settings"
    text = text.replace(marker, marker + "\t\t\t\tCODE_SIGN_ENTITLEMENTS = App/App.entitlements;\n")
    project.write_text(text)
print("iCloud added")
