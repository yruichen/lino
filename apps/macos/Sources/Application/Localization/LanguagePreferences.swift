import Foundation

/// Interface languages, in menu order. The editor and Rust validation offer the same list.
enum InterfaceLanguage: String, CaseIterable {
    case system
    case english = "en"
    case simplifiedChinese = "zh-Hans"
    case traditionalChinese = "zh-Hant"
    case japanese = "ja"
    case korean = "ko"
    case spanish = "es"
    case french = "fr"
    case german = "de"
    /// The language's own name, shown untranslated in the language menu.
    var endonym: String {
        switch self {
        case .system: ""
        case .english: "English"
        case .simplifiedChinese: "简体中文"
        case .traditionalChinese: "繁體中文"
        case .japanese: "日本語"
        case .korean: "한국어"
        case .spanish: "Español"
        case .french: "Français"
        case .german: "Deutsch"
        }
    }
    /// Maps a system language tag such as "zh-Hant-TW", "ja-JP" or "pt_BR" to an interface language.
    static func matching(_ tag: String) -> InterfaceLanguage? {
        let parts = tag.lowercased().replacingOccurrences(of: "_", with: "-").split(separator: "-").map(String.init)
        guard let base = parts.first else { return nil }
        if base == "zh" {
            let traditionalRegion = parts.contains { ["tw", "hk", "mo"].contains($0) }
            let traditional = parts.contains("hant") || (!parts.contains("hans") && traditionalRegion)
            return traditional ? .traditionalChinese : .simplifiedChinese
        }
        return allCases.first { $0 != .system && $0.rawValue.lowercased() == base }
    }
}

@MainActor
final class LanguagePreferences {
    static let shared = LanguagePreferences()
    private(set) var preference: InterfaceLanguage = .system
    private(set) var locale = "en"
    private var preferredLanguages: [String] = ["en"]
    private var usesSystemLanguages = true
    private var bundle = Bundle.main

    private init() {}

    func configure(verifying: Bool) {
        usesSystemLanguages = !verifying
        preferredLanguages = verifying ? ["en"] : Locale.preferredLanguages
        update(.system)
    }

    static func resolve(_ preference: InterfaceLanguage, preferredLanguages: [String]) -> String {
        guard preference == .system else { return preference.rawValue }
        for language in preferredLanguages {
            if let match = InterfaceLanguage.matching(language) { return match.rawValue }
        }
        return "en"
    }

    func select(_ preference: InterfaceLanguage) {
        if usesSystemLanguages { preferredLanguages = Locale.preferredLanguages }
        update(preference)
    }

    private func update(_ preference: InterfaceLanguage) {
        self.preference = preference
        locale = Self.resolve(preference, preferredLanguages: preferredLanguages)
        bundle = Bundle.main.path(forResource: locale, ofType: "lproj").flatMap(Bundle.init(path:)) ?? Bundle.main
    }

    func string(_ key: String, arguments: [CVarArg]) -> String {
        let format = bundle.localizedString(forKey: key, value: key, table: "Localizable")
        return arguments.isEmpty
            ? format : String(format: format, locale: Locale(identifier: locale), arguments: arguments)
    }
}

@MainActor
func localized(_ key: String, _ arguments: CVarArg...) -> String {
    LanguagePreferences.shared.string(key, arguments: arguments)
}

// Keep the original code and diagnostic on BackendFailure; present the action
// the user can take rather than appending untranslated runtime messages.
@MainActor
func userFacingError(_ error: Error) -> String {
    guard let failure = error as? BackendFailure else {
        let native = error as NSError
        if native.domain == "Lino" || native.domain == "Lino.Resources" { return native.localizedDescription }
        NSLog("Lino operation failed [%@]: %@", native.domain, native.localizedDescription)
        return localized(
            native.domain == NSCocoaErrorDomain || native.domain == NSURLErrorDomain ? "failure.io" : "failure.internal"
        )
    }
    NSLog("Lino operation failed [%@]: %@", failure.code, failure.message)
    let key = "failure." + failure.code
    let message = localized(key)
    return message == key ? localized("failure.internal") : message
}
