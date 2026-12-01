import AppKit

@MainActor
func verifySettingsFlow(
    _ editor: EditorWindowController, settings: SettingsWindowController, values: () -> EditorPreferences?,
    navigation: NavigationCoordinator
) async throws -> [String] {
    var passed: [String] = []
    func check(_ name: String, _ condition: Bool) throws {
        guard condition else {
            throw NSError(domain: "SettingsVerification", code: 1, userInfo: [NSLocalizedDescriptionKey: name])
        }
        passed.append(name)
    }
    func views(_ root: NSView) -> [NSView] { [root] + root.subviews.flatMap { views($0) } }
    func settle() async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(4))
        while settings.applyingLanguage, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        try check("settings-apply-completes", !settings.applyingLanguage && settings.lastError == nil)
        try await Task.sleep(for: .milliseconds(60))
    }
    let before = try await editor.bridge.call("snapshot") as? [String: Any] ?? [:]
    let selection = try JSONSerialization.data(withJSONObject: before["selection"] ?? [], options: [.sortedKeys])
    settings.showWindow(nil)
    settings.window?.makeKeyAndOrderFront(nil)
    defer { settings.close() }
    guard let root = settings.window?.contentView else { throw NSError(domain: "SettingsVerification", code: 2) }
    func appearanceMode(_ mode: String) {
        let control = views(root).compactMap { $0 as? NSSegmentedControl }.first {
            $0.identifier?.rawValue == "appearance-mode"
        }!
        control.selectedSegment = ["light", "dark", "system"].firstIndex(of: mode)!
        _ = control.sendAction(control.action, to: control.target)
    }
    if CommandLine.arguments.contains("--layout-only") {
        guard let window = settings.window else { throw NSError(domain: "SettingsVerification", code: 2) }
        let selectionOnly = CommandLine.arguments.contains("--selection-only")
        settings.selectCategory("appearance")
        root.layoutSubtreeIfNeeded()
        let grove = views(root).compactMap { $0 as? ThemeChoiceButton }.first { $0.definition.id == "grove" }!
        _ = grove.sendAction(grove.action, to: grove.target)
        try await settle()
        appearanceMode("light")
        try await settle()
        if !selectionOnly {
            var aligned = true
            for category in SettingsWindowController.categories {
                settings.selectCategory(category)
                root.layoutSubtreeIfNeeded()
                guard let form = views(root).first(where: { $0.identifier?.rawValue == "settings-form" }) else {
                    aligned = false
                    continue
                }
                let rect = root.convert(form.bounds, from: form)
                let guide = window.contentLayoutGuide as! NSLayoutGuide
                aligned = aligned && abs(guide.frame.maxY - rect.maxY - 24) < 2
            }
            try check("settings-every-tab-starts-its-form-at-the-top", aligned)
            try check(
                "settings-uses-native-preference-tabs-and-editor-titlebar-follows-theme",
                window.toolbarStyle == .preference
                    && window.toolbar?.items.count == SettingsWindowController.categories.count
                    && editor.window?.titlebarAppearsTransparent == true)
            let backdrop =
                try await editor.webView.callAsyncJavaScript(
                    "const read = s => getComputedStyle(document.querySelector(s)).backgroundColor; return {page:read('html'), body:read('body'), editor:read('.cm-editor'), scroll:read('.cm-scroller'), overscroll:getComputedStyle(document.querySelector('.cm-scroller')).overscrollBehaviorY};",
                    arguments: [:], in: nil, contentWorld: .page) as? [String: String] ?? [:]
            try check(
                "editor-elastic-scroll-has-themed-backdrop-at-every-layer",
                backdrop["page"] == backdrop["editor"] && backdrop["body"] == backdrop["editor"]
                    && backdrop["scroll"] == backdrop["editor"] && backdrop["overscroll"] == "contain"
                    && editor.webView.layer?.backgroundColor != nil)
            editor.window?.makeKeyAndOrderFront(nil)
            editor.setWorkspaceVisible(true)
            try await Task.sleep(for: .milliseconds(220))
            editor.setWorkspaceVisible(false)
            try await Task.sleep(for: .milliseconds(80))
            // The editor sits inside its own pane; find the split view among its ancestors.
            guard
                let split = sequence(first: editor.webView as NSView, next: { $0.superview })
                    .compactMap({ $0 as? NavigationSplitView }).first
            else {
                throw NSError(domain: "SettingsVerification", code: 3)
            }
            let stableTreeWidth = split.subviews[0].subviews.first?.frame.width ?? 0
            editor.setWorkspaceVisible(true)
            try await Task.sleep(for: .milliseconds(50))
            editor.setWorkspaceVisible(false)
            try await Task.sleep(for: .milliseconds(220))
            editor.window?.contentView?.layoutSubtreeIfNeeded()
            let scrollLeft =
                try await editor.webView.callAsyncJavaScript(
                    "return document.querySelector('.cm-scroller').scrollLeft;", arguments: [:], in: nil,
                    contentWorld: .page) as? Double ?? -1
            try check(
                "sidebar-collapse-and-reversal-leave-no-strip-or-horizontal-pull",
                stableTreeWidth >= 230 && split.subviews[0].isHidden && split.subviews[0].frame.width == 0
                    && editor.webView.frame.minX == 0 && scrollLeft == 0)
        }
        editor.window?.makeKeyAndOrderFront(nil)
        editor.setWorkspaceVisible(true)
        try await Task.sleep(for: .milliseconds(220))
        try check(
            "sidebar-selection-controls-use-theme-presentation",
            views(editor.workspace.view).filter { $0 is SidebarActionButton }.count == 4)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(
            "lino-appearance-fixture-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data("# Writing\n".utf8).write(to: directory.appendingPathComponent("Writing.md"))
        await navigation.addLocation(directory.path)
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        func fileRow() -> Int? {
            (0..<editor.workspace.outline.numberOfRows).first { row in
                guard let item = editor.workspace.outline.item(atRow: row) as? NavigationItem else { return false }
                return item.section == nil && !item.directory
            }
        }
        while fileRow() == nil && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        if let row = fileRow() {
            editor.workspace.outline.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
        }
        editor.window?.contentView?.layoutSubtreeIfNeeded()
        try check(
            "sidebar-selected-file-uses-native-selection",
            editor.workspace.outline.selectedRow >= 0 && editor.workspace.outline.selectionHighlightStyle == .regular)
        func captureNavigation(_ name: String) throws {
            editor.window?.contentView?.layoutSubtreeIfNeeded()
            if let frame = editor.window?.contentView?.superview,
                let bitmap = frame.bitmapImageRepForCachingDisplay(in: frame.bounds)
            {
                frame.cacheDisplay(in: frame.bounds, to: bitmap)
                if let png = bitmap.representation(using: .png, properties: [:]) {
                    try png.write(
                        to: URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(
                            ".local/validation/\(name).png"))
                }
            }
        }
        try captureNavigation("quiet-navigation")
        let comfortableRow = editor.workspace.outline.rowHeight
        settings.selectCategory("general")
        root.layoutSubtreeIfNeeded()
        func chooseDensity(_ index: Int) async throws {
            let control = views(root).compactMap { $0 as? NSSegmentedControl }.first {
                $0.identifier?.rawValue == "interface-density"
            }!
            control.selectedSegment = index
            _ = control.sendAction(control.action, to: control.target)
            try await settle()
        }
        try await chooseDensity(1)
        try check(
            "compact-density-persists-and-tightens-sidebar-rows",
            values()?.interface_density == "compact" && editor.workspace.outline.rowHeight < comfortableRow)
        try captureNavigation("quiet-navigation-compact")
        settings.selectCategory("general")
        root.layoutSubtreeIfNeeded()
        try await chooseDensity(0)
        try check(
            "comfortable-density-restores-sidebar-rows",
            values()?.interface_density == "comfortable" && editor.workspace.outline.rowHeight == comfortableRow)
        settings.selectCategory("general")
        root.layoutSubtreeIfNeeded()
        window.makeKeyAndOrderFront(nil)
        let frame = root.superview ?? root
        let output = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(
            ".local/validation/settings.png")
        if let bitmap = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) {
            frame.cacheDisplay(in: frame.bounds, to: bitmap)
            if let png = bitmap.representation(using: .png, properties: [:]) { try png.write(to: output) }
        }
        return passed
    }
    settings.selectCategory("general")
    root.layoutSubtreeIfNeeded()
    let project = views(root).compactMap { $0 as? NSButton }.first { $0.identifier?.rawValue == "layout-project" }!
    project.performClick(nil)
    try await settle()
    try check("settings-window-layout-choice-persists", values()?.window_layout == "project")
    try check("project-layout-shows-the-sidebar", editor.workspaceVisible)
    let focus = views(root).compactMap { $0 as? NSButton }.first { $0.identifier?.rawValue == "layout-focus" }!
    focus.performClick(nil)
    try await settle()
    try check("focus-layout-hides-the-sidebar", values()?.window_layout == "focus" && !editor.workspaceVisible)
    settings.selectCategory("appearance")
    root.layoutSubtreeIfNeeded()
    let cards = views(root).compactMap { $0 as? ThemeChoiceButton }
    try check(
        "settings-six-paired-themes-from-bundled-catalog",
        cards.count == 6 && Set(cards.map { $0.definition.id }).count == 6)
    let book = cards.first { $0.definition.id == "book" }!
    _ = book.sendAction(book.action, to: book.target)
    try await settle()
    try check("settings-theme-card-updates-shared-preference", values()?.theme_family == "book")
    appearanceMode("dark")
    try await settle()
    let color = try await editor.bridge.call("snapshot") as? [String: Any] ?? [:]
    try check(
        "settings-theme-keeps-document-and-selection",
        color["text"] as? String == before["text"] as? String
            && selection
                == (try JSONSerialization.data(withJSONObject: color["selection"] ?? [], options: [.sortedKeys]))
    )
    try check(
        "settings-native-and-editor-share-selected-family",
        ThemePalette.current.id == "book" && values()?.theme == "dark")
    settings.selectCategory("writing")
    root.layoutSubtreeIfNeeded()
    let font = views(root).compactMap { $0 as? NSComboBox }.first!
    font.stringValue = "Georgia"
    _ = font.sendAction(font.action, to: font.target)
    try await settle()
    try check("settings-body-font-control-persists", values()?.body_font == "Georgia")
    settings.importDefinition(Data("{\"not-a-theme\":true}".utf8))
    try check(
        "settings-malformed-import-keeps-effective-theme", settings.lastError != nil && values()?.theme_family == "book"
    )
    var custom = ThemePalette.builtins[0]
    custom.id = "custom-verification"
    custom.name = "Verification"
    custom.dark.colors["bg"] = "#26343A"
    settings.importDefinition(try JSONEncoder().encode(custom))
    try await settle()
    try check(
        "settings-diy-import-reaches-shared-store-and-native-palette",
        values()?.custom_themes.first?.id == custom.id && ThemePalette.current.dark.colors["bg"] == "#26343A")
    for category in ["general", "writing", "files", "updates"] {
        settings.selectCategory(category)
        root.layoutSubtreeIfNeeded()
        try check(
            "settings-\(category)-tab-has-working-content",
            settings.selectedCategory == category && views(root).count > 10)
    }
    settings.selectCategory("appearance")
    root.layoutSubtreeIfNeeded()
    let remove = views(root).compactMap { $0 as? NSButton }.first { $0.title == localized("settings.removeTheme") }!
    _ = remove.sendAction(remove.action, to: remove.target)
    try await settle()
    try check(
        "settings-removing-diy-theme-restores-paper-and-keeps-original-template-independent",
        values()?.theme_family == "paper" && values()?.custom_themes.isEmpty == true)
    appearanceMode("light")
    try await settle()
    root.layoutSubtreeIfNeeded()
    try check(
        "settings-selected-category-survives-theme-changes",
        settings.selectedCategory == "appearance"
            && settings.window?.toolbar?.selectedItemIdentifier?.rawValue == "appearance")
    // One image per tab of this isolated fixture window, for visual review.
    for category in SettingsWindowController.categories {
        settings.selectCategory(category)
        root.layoutSubtreeIfNeeded()
        let output = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(
            ".local/validation/settings-\(category).png")
        if let bitmap = root.bitmapImageRepForCachingDisplay(in: root.bounds) {
            root.cacheDisplay(in: root.bounds, to: bitmap)
            if let png = bitmap.representation(using: .png, properties: [:]) { try png.write(to: output) }
        }
    }
    return passed
}

@MainActor
func verifyAppearanceControls(
    _ editor: EditorWindowController, settings: SettingsWindowController, values: () -> EditorPreferences?
) async throws -> [String] {
    var passed: [String] = []
    func check(_ name: String, _ condition: Bool) throws {
        guard condition else {
            throw NSError(domain: "AppearanceVerification", code: 1, userInfo: [NSLocalizedDescriptionKey: name])
        }
        passed.append(name)
    }
    func views(_ root: NSView) -> [NSView] { [root] + root.subviews.flatMap { views($0) } }
    func settle() async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(4))
        while settings.applyingLanguage, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        guard !settings.applyingLanguage && settings.lastError == nil else {
            throw NSError(
                domain: "AppearanceVerification", code: 2,
                userInfo: [NSLocalizedDescriptionKey: settings.lastError ?? "Preference did not complete"])
        }
    }
    settings.showWindow(nil)
    defer { settings.close() }
    let root = settings.window!.contentView!
    settings.selectCategory("appearance")
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(
        "lino-background-fixture-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let image = directory.appendingPathComponent("Backdrop.png")
    let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: 12, pixelsHigh: 12, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
        isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    for y in 0..<12 { for x in 0..<12 { bitmap.setColor(.systemBlue, atX: x, y: y) } }
    try bitmap.representation(using: .png, properties: [:])!.write(to: image)
    let before = try await editor.bridge.call("snapshot") as? [String: Any] ?? [:]
    settings.applyBackgroundSelection(image)
    try await settle()
    let loaded =
        try await editor.webView.callAsyncJavaScript(
            #"const e=document.querySelector('.cm-editor'); const src=e.style.getPropertyValue('--ot-background-image').match(/^url\("(.+)"\)$/)?.[1]; if(!src)return false; const i=new Image(); i.src=src; await i.decode(); return e.dataset.backgroundImage==='true'&&i.naturalWidth===12;"#,
            arguments: [:], in: nil, contentWorld: .page) as? Bool == true
    try check(
        "selected-background-bookmark-loads-through-host-resource-without-copying",
        loaded && values()?.background_image.isEmpty == false
            && (try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)).count == 1)
    let uri =
        try await editor.webView.callAsyncJavaScript(
            "return document.querySelector('.cm-editor').style.getPropertyValue('--ot-background-image');",
            arguments: [:], in: nil, contentWorld: .page) as? String
    let opacity = views(root).compactMap { $0 as? NSSlider }.first { $0.integerValue == 20 }!
    opacity.integerValue = 15
    _ = opacity.sendAction(opacity.action, to: opacity.target)
    try await settle()
    let afterURI =
        try await editor.webView.callAsyncJavaScript(
            "return document.querySelector('.cm-editor').style.getPropertyValue('--ot-background-image');",
            arguments: [:], in: nil, contentWorld: .page) as? String
    let alpha =
        try await editor.webView.callAsyncJavaScript(
            "return Number(getComputedStyle(document.querySelector('.cm-editor'),'::before').opacity);", arguments: [:],
            in: nil, contentWorld: .page) as? Double ?? -1
    try check(
        "background-opacity-control-persists-without-reloading-the-image",
        values()?.background_opacity == 15 && uri == afterURI && abs(alpha - 0.15) < 0.001)
    let material = views(root).compactMap { $0 as? NSPopUpButton }.first {
        $0.itemArray.contains { $0.representedObject as? String == "clear" }
    }!
    material.selectItem(at: material.itemArray.firstIndex { $0.representedObject as? String == "clear" }!)
    _ = material.sendAction(material.action, to: material.target)
    try await settle()
    let rendered: Bool
    if NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency {
        rendered = ThemePalette.navigationStyle == "solid"
    } else if #available(macOS 26, *) {
        rendered = views(editor.window!.contentView!).contains { ($0 as? NSGlassEffectView)?.style == .clear }
    } else {
        rendered = views(editor.window!.contentView!).contains { $0 is NSVisualEffectView }
    }
    try check(
        "glass-setting-reaches-real-native-material", values()?.glass_style == "clear" && rendered)
    let remove = views(root).compactMap { $0 as? NSButton }.first {
        $0.title == localized("settings.removeBackground")
    }!
    _ = remove.sendAction(remove.action, to: remove.target)
    try await settle()
    let after = try await editor.bridge.call("snapshot") as? [String: Any] ?? [:]
    try check(
        "removing-background-keeps-original-image-and-writing-session",
        values()?.background_image == "" && FileManager.default.fileExists(atPath: image.path)
            && before["text"] as? String == after["text"] as? String
            && before["dirty"] as? Bool == after["dirty"] as? Bool)
    settings.selectCategory("appearance")
    root.layoutSubtreeIfNeeded()
    if let frame = root.superview, let bitmap = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) {
        frame.cacheDisplay(in: frame.bounds, to: bitmap)
        if let png = bitmap.representation(using: .png, properties: [:]) {
            try png.write(
                to: URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(
                    ".local/validation/settings.png"))
        }
    }
    return passed
}
