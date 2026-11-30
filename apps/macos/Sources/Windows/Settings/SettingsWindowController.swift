import AppKit

/// Native preferences window: toolbar tabs and one two-column form per tab.
@MainActor
final class SettingsWindowController: NSWindowController, NSToolbarDelegate {
    static let categories = ["general", "appearance", "writing", "files", "updates"]
    private static let symbols = [
        "general": "gearshape", "appearance": "circle.lefthalf.filled", "writing": "textformat",
        "files": "folder", "updates": "arrow.triangle.2.circlepath",
    ]
    // Older entry points name pages that were merged into these tabs.
    private static let aliases = ["editing": "writing", "typography": "writing", "navigation": "files"]
    private static let width: CGFloat = 640
    // Page width presets on the existing data model: fixed pixel widths, or the theme's adaptive width.
    private static let widths: [(key: String, mode: String, pixels: UInt32?)] = [
        ("settings.widthNarrow", "fixed", 640), ("settings.widthMedium", "adaptive", nil),
        ("settings.widthWide", "fixed", 1040), ("settings.widthFull", "fixed", 2000),
    ]
    private static let lineSpacings: [UInt32] = [140, 160, 180, 200]
    /// 140 → "1.4", 200 → "2.0", 176 → "1.76".
    private static func spacingTitle(_ percent: UInt32) -> String {
        var text = String(format: "%.2f", Double(percent) / 100)
        while text.hasSuffix("0") && !text.hasSuffix(".0") { text.removeLast() }
        return text
    }

    let languageControl = NSPopUpButton(frame: .zero, pullsDown: false)
    private let values: () -> EditorPreferences?
    private let apply: (EditorPreferences) async throws -> Void
    private let selectLanguage: (InterfaceLanguage) async throws -> Void
    private let navigation: NavigationCoordinator
    private let updates: UpdateCoordinator
    private var updateObserver: UUID?
    private let updateStatus = NSTextField(wrappingLabelWithString: "")
    private let updateDate = NSTextField(labelWithString: "")
    private let updateButton = NSButton()
    private let releaseButton = NSButton()
    private let page = NSView()
    private let errorLabel = NSTextField(wrappingLabelWithString: "")
    private var bindings: [ObjectIdentifier: (NSControl, inout EditorPreferences) -> Void] = [:]
    private var navigationBindings: [ObjectIdentifier: WritableKeyPath<NavigationPreferences, Bool>] = [:]
    private(set) var applyingLanguage = false
    private(set) var lastError: String?
    private(set) var selectedCategory = "general"

    init(
        selectLanguage: @escaping (InterfaceLanguage) async throws -> Void,
        values: @escaping () -> EditorPreferences?, apply: @escaping (EditorPreferences) async throws -> Void,
        navigation: NavigationCoordinator, updates: UpdateCoordinator
    ) {
        self.selectLanguage = selectLanguage
        self.values = values
        self.apply = apply
        self.navigation = navigation
        self.updates = updates
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: Self.width, height: 400),
            styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.toolbarStyle = .preference
        super.init(window: window)
        let toolbar = NSToolbar(identifier: "settings")
        toolbar.delegate = self
        toolbar.displayMode = .iconAndLabel
        toolbar.allowsUserCustomization = false
        window.toolbar = toolbar
        toolbar.selectedItemIdentifier = .init(selectedCategory)
        window.contentView = page
        errorLabel.font = .systemFont(ofSize: 12)
        errorLabel.textColor = .systemRed
        errorLabel.identifier = .init("theme-error")
        errorLabel.preferredMaxLayoutWidth = 380
        languageControl.target = self
        languageControl.action = #selector(languageChanged(_:))
        updateButton.target = self
        updateButton.action = #selector(checkUpdates)
        updateButton.bezelStyle = .rounded
        updateButton.identifier = .init("check-updates")
        releaseButton.target = self
        releaseButton.action = #selector(openRelease)
        releaseButton.bezelStyle = .rounded
        updateStatus.font = .systemFont(ofSize: 13)
        updateStatus.identifier = .init("update-status")
        updateStatus.preferredMaxLayoutWidth = 380
        updateDate.font = .systemFont(ofSize: 11)
        updateDate.textColor = .secondaryLabelColor
        updateObserver = updates.observe { [weak self] in self?.refreshUpdateStatus() }
        relocalize()
        window.center()
    }
    required init?(coder: NSCoder) { fatalError("Use init(selectLanguage:values:apply:navigation:updates:)") }

    // MARK: Tabs

    private var identifiers: [NSToolbarItem.Identifier] { Self.categories.map { .init($0) } }
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { identifiers }
    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { identifiers }
    func toolbarSelectableItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { identifiers }
    func toolbar(
        _ toolbar: NSToolbar, itemForItemIdentifier itemIdentifier: NSToolbarItem.Identifier,
        willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        let item = NSToolbarItem(itemIdentifier: itemIdentifier)
        item.image = NSImage(
            systemSymbolName: Self.symbols[itemIdentifier.rawValue] ?? "gearshape", accessibilityDescription: nil)
        item.label = localized("settings." + itemIdentifier.rawValue)
        item.target = self
        item.action = #selector(tabSelected(_:))
        return item
    }
    @objc private func tabSelected(_ sender: NSToolbarItem) { selectCategory(sender.itemIdentifier.rawValue) }
    func selectCategory(_ category: String) {
        let category = Self.aliases[category] ?? category
        guard Self.categories.contains(category) else { return }
        selectedCategory = category
        window?.toolbar?.selectedItemIdentifier = .init(category)
        render()
    }

    func relocalize() {
        languageControl.removeAllItems()
        for language in InterfaceLanguage.allCases {
            languageControl.addItem(withTitle: language == .system ? localized("language.system") : language.endonym)
            languageControl.lastItem?.representedObject = language.rawValue
        }
        languageControl.selectItem(
            at: languageControl.itemArray.firstIndex { $0.representedObject as? String == values()?.language } ?? 0)
        languageControl.setAccessibilityLabel(localized("settings.languageAccessibility"))
        languageControl.isEnabled = !applyingLanguage
        for item in window?.toolbar?.items ?? [] { item.label = localized("settings." + item.itemIdentifier.rawValue) }
        render()
    }

    // MARK: Pages

    private func render() {
        bindings.removeAll()
        navigationBindings.removeAll()
        window?.title = localized("settings." + selectedCategory)
        guard let value = values() else { return }
        var rows: [(label: String?, control: NSView)]
        switch selectedCategory {
        case "general": rows = generalRows(value)
        case "appearance": rows = appearanceRows(value)
        case "writing": rows = writingRows(value)
        case "files": rows = fileRows(value)
        default: rows = updateRows(value)
        }
        errorLabel.stringValue = lastError ?? ""
        if lastError != nil { rows.append((nil, errorLabel)) }
        install(rows)
    }

    private func generalRows(_ value: EditorPreferences) -> [(label: String?, control: NSView)] {
        let options = ["focus", "project"].map { layout -> NSView in
            let button = NSButton(
                radioButtonWithTitle: localized(layout == "focus" ? "settings.layoutFocus" : "settings.layoutProject"),
                target: nil, action: nil)
            button.state = value.window_layout == layout ? .on : .off
            button.identifier = .init("layout-" + layout)
            bind(button) { _, next in next.window_layout = layout }
            let preview = LayoutPreview(layout: layout, selected: value.window_layout == layout) { [weak button] in
                guard let button, button.isEnabled else { return }
                button.performClick(nil)
            }
            return stack([preview, button], spacing: 6)
        }
        let layouts = NSStackView(views: options)
        layouts.spacing = 12
        layouts.alignment = .top
        let densities = ["comfortable", "compact"]
        let density = NSSegmentedControl(
            labels: [localized("settings.densityComfortable"), localized("settings.densityCompact")],
            trackingMode: .selectOne, target: nil, action: nil)
        density.identifier = .init("interface-density")
        density.selectedSegment = densities.firstIndex(of: value.interface_density) ?? 0
        bind(density) { control, next in
            let index = (control as! NSSegmentedControl).selectedSegment
            if densities.indices.contains(index) { next.interface_density = densities[index] }
        }
        let installation = InstallationServices()
        let defaultApp = NSButton(
            title: localized("setup.makeDefault"), target: self, action: #selector(makeDefaultApplication))
        defaultApp.bezelStyle = .rounded
        defaultApp.isEnabled = installation.installed && !installation.isDefault
        let status = note(
            !installation.installed
                ? "setup.defaultNeedsInstall"
                : installation.isDefault ? "setup.defaultAlready" : "setup.defaultOptional")
        return [
            ("settings.windowLayout", stack([layouts, note("settings.layoutDetail")], spacing: 8)),
            ("settings.density", density),
            ("settings.language", languageControl),
            ("settings.defaultApp", stack([status, defaultApp], spacing: 8)),
        ]
    }

    private func appearanceRows(_ value: EditorPreferences) -> [(label: String?, control: NSView)] {
        let modes = ["light", "dark", "system"]
        let mode = NSSegmentedControl(
            labels: [localized("settings.light"), localized("settings.dark"), localized("settings.appearanceAuto")],
            trackingMode: .selectOne, target: nil, action: nil)
        mode.identifier = .init("appearance-mode")
        mode.selectedSegment = modes.firstIndex(of: value.theme) ?? 2
        bind(mode) { control, next in
            let index = (control as! NSSegmentedControl).selectedSegment
            if modes.indices.contains(index) { next.theme = modes[index] }
        }
        let tiles = (ThemePalette.builtins + value.custom_themes).map { theme -> NSView in
            let tile = ThemeChoiceButton(theme, target: self, action: #selector(themeSelected(_:)))
            tile.chosen = theme.id == value.theme_family
            tile.isEnabled = !applyingLanguage
            let name = NSTextField(labelWithString: theme.displayName(dark: false))
            name.font = .systemFont(ofSize: 11)
            name.textColor = tile.chosen ? .labelColor : .secondaryLabelColor
            name.lineBreakMode = .byTruncatingTail
            name.widthAnchor.constraint(lessThanOrEqualToConstant: 116).isActive = true
            let column = stack([tile, name], spacing: 4)
            column.alignment = .centerX
            return column
        }
        let themes = NSGridView(
            views: stride(from: 0, to: tiles.count, by: 3).map { start in
                (start..<min(start + 3, tiles.count)).map { tiles[$0] }
                    + Array(repeating: NSGridCell.emptyContentView, count: max(0, start + 3 - tiles.count))
            })
        themes.columnSpacing = 12
        themes.rowSpacing = 12
        let backgroundName = NSTextField(
            labelWithString: AppearanceImage.failure
                ?? (AppearanceImage.name.isEmpty ? localized("settings.noBackground") : AppearanceImage.name))
        backgroundName.textColor = .secondaryLabelColor
        backgroundName.lineBreakMode = .byTruncatingMiddle
        backgroundName.widthAnchor.constraint(lessThanOrEqualToConstant: 180).isActive = true
        let choose = button("settings.chooseBackground", #selector(chooseBackground))
        let background = NSStackView(views: [backgroundName, choose])
        background.spacing = 10
        if !value.background_image.isEmpty {
            background.addArrangedSubview(button("settings.removeBackground", #selector(removeBackground)))
        }
        let glass = popup(
            [("settings.glassSolid", "solid"), ("settings.glassRegular", "regular"), ("settings.glassClear", "clear")],
            selected: value.glass_style
        ) { control, next in
            next.glass_style = (control as! NSPopUpButton).selectedItem?.representedObject as? String ?? "solid"
        }
        let tint = NSStackView(views: [
            NSTextField(labelWithString: localized("settings.surfaceOpacity")),
            percentage(value.surface_opacity, \EditorPreferences.surface_opacity),
        ])
        tint.spacing = 8
        let custom = NSStackView(views: [
            button("settings.importTheme", #selector(importTheme)),
            button("settings.exportTheme", #selector(exportTheme)),
        ])
        custom.spacing = 8
        if value.theme_family.hasPrefix("custom-") {
            custom.addArrangedSubview(button("settings.removeTheme", #selector(removeTheme)))
        }
        var rows: [(label: String?, control: NSView)] = [
            ("settings.appearance", mode), ("settings.theme", themes), ("settings.background", background),
        ]
        if !value.background_image.isEmpty {
            rows.append(
                (
                    "settings.backgroundOpacity",
                    percentage(value.background_opacity, \EditorPreferences.background_opacity)
                ))
        }
        rows.append(
            ("settings.sidebarMaterial", stack([glass, tint, note("settings.sidebarMaterialDetail")], spacing: 8)))
        rows.append(("settings.customThemes", custom))
        return rows
    }

    private func writingRows(_ value: EditorPreferences) -> [(label: String?, control: NSView)] {
        let theme = ThemePalette.selected(value), font = NSComboBox()
        font.addItems(
            withObjectValues: [localized("settings.themeFont")] + NSFontManager.shared.availableFontFamilies.sorted())
        font.stringValue = value.body_font.isEmpty ? localized("settings.themeFont") : value.body_font
        font.widthAnchor.constraint(equalToConstant: 220).isActive = true
        bind(font) { control, next in
            let raw = (control as! NSComboBox).stringValue.trimmingCharacters(in: .whitespaces)
            next.body_font = raw == localized("settings.themeFont") ? "" : raw
        }
        let size = numeric(value.use_theme_font_size ? theme.font_size : value.font_size, range: 10...40) {
            next, number in
            next.font_size = number
            next.use_theme_font_size = false
        }
        size.widthAnchor.constraint(equalToConstant: 52).isActive = true
        let sizeRow = NSStackView(views: [
            size, NSTextField(labelWithString: localized("settings.points")),
            check("settings.useThemeSize", value.use_theme_font_size, \EditorPreferences.use_theme_font_size),
        ])
        sizeRow.spacing = 8
        sizeRow.setCustomSpacing(16, after: sizeRow.arrangedSubviews[1])
        let spacing = NSPopUpButton()
        spacing.addItem(withTitle: localized("settings.lineSpacingTheme"))
        spacing.lastItem?.representedObject = UInt32(0)
        var spacings = Self.lineSpacings
        if !value.use_theme_line_height && !spacings.contains(value.line_height) {
            spacings = (spacings + [value.line_height]).sorted()
        }
        for height in spacings {
            spacing.addItem(withTitle: Self.spacingTitle(height))
            spacing.lastItem?.representedObject = height
        }
        spacing.selectItem(
            at: value.use_theme_line_height
                ? 0 : spacing.itemArray.firstIndex { $0.representedObject as? UInt32 == value.line_height } ?? 0)
        bind(spacing) { control, next in
            let height = (control as! NSPopUpButton).selectedItem?.representedObject as? UInt32 ?? 0
            next.use_theme_line_height = height == 0
            if height != 0 { next.line_height = height }
        }
        let width = NSSegmentedControl(
            labels: Self.widths.map { localized($0.key) }, trackingMode: .selectOne, target: nil, action: nil)
        width.identifier = .init("page-width")
        width.selectedSegment =
            Self.widths.firstIndex {
                $0.mode == value.content_width && ($0.pixels == nil || $0.pixels == value.page_width)
            } ?? -1
        bind(width) { control, next in
            let index = (control as! NSSegmentedControl).selectedSegment
            guard Self.widths.indices.contains(index) else { return }
            next.content_width = Self.widths[index].mode
            if let pixels = Self.widths[index].pixels { next.page_width = pixels }
        }
        return [
            ("settings.bodyFont", font), ("settings.fontSize", sizeRow), ("settings.lineHeight", spacing),
            ("settings.pageWidth", width),
            (
                "settings.whileTyping",
                stack(
                    [
                        check("settings.checkSpelling", value.spell_check, \EditorPreferences.spell_check),
                        check("settings.continueLists", value.continue_lists, \EditorPreferences.continue_lists),
                    ], spacing: 6)
            ),
            (
                "settings.code",
                stack(
                    [
                        check("settings.codeWrap", value.code_wrap, \EditorPreferences.code_wrap),
                        check("settings.codeNumbers", value.code_numbers, \EditorPreferences.code_numbers),
                    ], spacing: 6)
            ),
            ("settings.saving", check("settings.autosavePause", value.auto_save, \EditorPreferences.auto_save)),
        ]
    }

    private func fileRows(_ value: EditorPreferences) -> [(label: String?, control: NSView)] {
        let images = popup(
            [("settings.imageReference", "reference"), ("settings.imageCopy", "copy")],
            selected: value.image_insertion
        ) { control, next in
            next.image_insertion = (control as! NSPopUpButton).selectedItem?.representedObject as? String ?? "reference"
        }
        var folders: [NSView] = navigation.values.locations.map { path in
            let icon = NSImageView(image: NSImage(systemSymbolName: "folder", accessibilityDescription: nil)!)
            icon.contentTintColor = .secondaryLabelColor
            let name = NSTextField(labelWithString: URL(fileURLWithPath: path).lastPathComponent)
            name.toolTip = path
            name.lineBreakMode = .byTruncatingMiddle
            name.widthAnchor.constraint(lessThanOrEqualToConstant: 220).isActive = true
            let remove = NSButton(
                title: localized("settings.removeFolder"), target: self, action: #selector(removeFolder(_:)))
            remove.bezelStyle = .rounded
            remove.controlSize = .small
            remove.identifier = .init(path)
            remove.setAccessibilityLabel(localized("settings.removeFolderNamed", name.stringValue))
            let row = NSStackView(views: [icon, name, remove])
            row.spacing = 8
            return row
        }
        if folders.isEmpty { folders.append(note("settings.noFolders")) }
        let add = NSButton(
            title: localized("navigation.addFolder"), target: self, action: #selector(addNavigationFolder))
        add.bezelStyle = .rounded
        let extensions = NSButton(
            checkboxWithTitle: localized("settings.showExtensions"), target: self,
            action: #selector(navigationChanged(_:)))
        extensions.state = navigation.values.show_extensions ? .on : .off
        navigationBindings[ObjectIdentifier(extensions)] = \NavigationPreferences.show_extensions
        return [
            ("settings.imagesLabel", stack([images, note("settings.imageInsertionDetail")], spacing: 6)),
            ("settings.folders", stack(folders + [add, note("settings.foldersDetail")], spacing: 8)),
            ("settings.fileNames", extensions),
        ]
    }

    private func updateRows(_ value: EditorPreferences) -> [(label: String?, control: NSView)] {
        let version = NSTextField(labelWithString: localized("updates.currentVersion", updates.currentVersion))
        version.font = .monospacedDigitSystemFont(ofSize: 13, weight: .regular)
        let controls = NSStackView(views: [updateButton, releaseButton])
        controls.spacing = 8
        refreshUpdateStatus()
        return [
            ("updates.version", stack([version, updateStatus, updateDate, controls], spacing: 6)),
            (
                "settings.updates",
                stack(
                    [
                        check(
                            "updates.automatic", value.automatic_update_checks,
                            \EditorPreferences.automatic_update_checks),
                        check(
                            "updates.includeBeta", value.include_prerelease_updates,
                            \EditorPreferences.include_prerelease_updates),
                    ], spacing: 6)
            ),
        ]
    }

    /// Lays the rows out as a right-aligned label column and a control column,
    /// then fits the window height to the page while keeping its top edge in place.
    private func install(_ rows: [(label: String?, control: NSView)]) {
        page.subviews.forEach { $0.removeFromSuperview() }
        let grid = NSGridView(
            views: rows.map { row in
                [
                    row.label.map { key -> NSView in
                        let label = NSTextField(labelWithString: localized("settings.field", localized(key)))
                        label.alignment = .right
                        return label
                    } ?? NSGridCell.emptyContentView, row.control,
                ]
            })
        grid.identifier = .init("settings-form")
        grid.columnSpacing = 12
        grid.rowSpacing = 18
        grid.rowAlignment = .firstBaseline
        grid.column(at: 0).xPlacement = .trailing
        grid.column(at: 0).width = 150
        grid.column(at: 1).xPlacement = .leading
        grid.translatesAutoresizingMaskIntoConstraints = false
        page.addSubview(grid)
        NSLayoutConstraint.activate([
            grid.topAnchor.constraint(equalTo: page.topAnchor, constant: 24),
            grid.leadingAnchor.constraint(equalTo: page.leadingAnchor, constant: 28),
            grid.trailingAnchor.constraint(lessThanOrEqualTo: page.trailingAnchor, constant: -28),
        ])
        guard let window else { return }
        let height = grid.fittingSize.height + 48
        var frame = window.frameRect(forContentRect: NSRect(x: 0, y: 0, width: Self.width, height: height))
        frame.origin = NSPoint(x: window.frame.minX, y: window.frame.maxY - frame.height)
        window.setFrame(frame, display: true, animate: window.isVisible)
    }

    // MARK: Controls

    private func stack(_ views: [NSView], spacing: CGFloat) -> NSStackView {
        let stack = NSStackView(views: views)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = spacing
        return stack
    }
    private func note(_ key: String) -> NSTextField {
        let field = NSTextField(wrappingLabelWithString: localized(key))
        field.font = .systemFont(ofSize: 11)
        field.textColor = .secondaryLabelColor
        field.preferredMaxLayoutWidth = 380
        return field
    }
    private func button(_ key: String, _ action: Selector) -> NSButton {
        let button = NSButton(title: localized(key), target: self, action: action)
        button.bezelStyle = .rounded
        button.isEnabled = !applyingLanguage
        return button
    }
    private func bind(_ control: NSControl, _ change: @escaping (NSControl, inout EditorPreferences) -> Void) {
        control.target = self
        control.action = #selector(preferenceChanged(_:))
        control.isEnabled = !applyingLanguage
        bindings[ObjectIdentifier(control)] = change
    }
    private func popup(
        _ entries: [(String, String)], selected: String, change: @escaping (NSControl, inout EditorPreferences) -> Void
    ) -> NSPopUpButton {
        let popup = NSPopUpButton()
        for (key, raw) in entries {
            popup.addItem(withTitle: localized(key))
            popup.lastItem?.representedObject = raw
        }
        popup.selectItem(at: entries.firstIndex { $0.1 == selected } ?? 0)
        bind(popup, change)
        return popup
    }
    private func numeric(
        _ value: UInt32, range: ClosedRange<UInt32>, change: @escaping (inout EditorPreferences, UInt32) -> Void
    ) -> NSTextField {
        let field = NSTextField(string: String(value))
        field.alignment = .right
        field.cell?.sendsActionOnEndEditing = true
        let formatter = NumberFormatter()
        formatter.allowsFloats = false
        formatter.minimum = NSNumber(value: range.lowerBound)
        formatter.maximum = NSNumber(value: range.upperBound)
        field.formatter = formatter
        bind(field) { control, next in
            let raw = (control as! NSTextField).integerValue
            if raw >= Int(range.lowerBound), raw <= Int(range.upperBound) { change(&next, UInt32(raw)) }
        }
        return field
    }
    private func check(_ key: String, _ value: Bool, _ path: WritableKeyPath<EditorPreferences, Bool>) -> NSButton {
        let button = NSButton(checkboxWithTitle: localized(key), target: nil, action: nil)
        button.state = value ? .on : .off
        button.identifier = .init(key)
        bind(button) { control, next in next[keyPath: path] = (control as! NSButton).state == .on }
        return button
    }
    private func percentage(_ value: UInt32, _ path: WritableKeyPath<EditorPreferences, UInt32>) -> NSView {
        let slider = NSSlider(value: Double(value), minValue: 0, maxValue: 100, target: nil, action: nil)
        slider.isContinuous = false
        bind(slider) { control, next in next[keyPath: path] = UInt32((control as! NSSlider).integerValue) }
        let label = NSTextField(labelWithString: "\(value)%")
        label.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
        label.textColor = .secondaryLabelColor
        let row = NSStackView(views: [slider, label])
        row.spacing = 8
        slider.widthAnchor.constraint(equalToConstant: 160).isActive = true
        return row
    }

    // MARK: Actions

    @objc private func checkUpdates() { updates.check() }
    @objc private func makeDefaultApplication(_ sender: NSButton) {
        guard InstallationServices().installed else { return }
        lastError = nil
        sender.isEnabled = false
        Task { [weak self] in
            guard let self else { return }
            do {
                try await InstallationServices().makeDefault()
                if !InstallationServices().isDefault { lastError = localized("setup.defaultUnchanged") }
            } catch { lastError = localized("setup.defaultFailed") }
            render()
        }
    }
    @objc private func openRelease() { updates.openRelease() }
    private func refreshUpdateStatus() {
        updateButton.title = localized("updates.checkNow")
        updateButton.isEnabled = true
        releaseButton.title = localized("updates.browseReleases")
        releaseButton.isHidden = false
        updateStatus.textColor = .labelColor
        switch updates.state {
        case .idle: updateStatus.stringValue = localized("updates.ready")
        case .checking:
            updateStatus.stringValue = localized("updates.checking")
            updateButton.isEnabled = false
        case .checked(let result):
            if let release = result.release {
                updateStatus.stringValue =
                    result.newer ? localized("updates.available", release.version) : localized("updates.current")
                releaseButton.title = localized("updates.viewRelease")
            } else {
                updateStatus.stringValue = localized("updates.noReleases")
            }
        case .failed(let message):
            updateStatus.stringValue = message
            if let previous = updates.lastResult?.release {
                updateStatus.stringValue += "\n" + localized("updates.previousResult", previous.version)
            }
            updateStatus.textColor = .systemRed
        }
        if let date = updates.lastChecked {
            updateDate.stringValue = localized(
                "updates.lastChecked", DateFormatter.localizedString(from: date, dateStyle: .medium, timeStyle: .short))
        } else {
            updateDate.stringValue = ""
        }
        updateDate.isHidden = updateDate.stringValue.isEmpty
    }
    @objc private func chooseBackground() {
        guard !applyingLanguage, let window else { return }
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: window) { [weak self] response in
            guard let self, response == .OK, let url = panel.url else { return }
            applyBackgroundSelection(url)
        }
    }
    func applyBackgroundSelection(_ url: URL) {
        guard !applyingLanguage, var next = values() else { return }
        do {
            next.background_image = try AppearanceImage.select(url)
            submit(next)
        } catch {
            lastError = localized("settings.backgroundInvalid")
            render()
        }
    }
    @objc private func removeBackground() {
        guard var next = values() else { return }
        next.background_image = ""
        submit(next)
    }
    @objc private func preferenceChanged(_ sender: NSControl) {
        guard !applyingLanguage, var next = values(), let change = bindings[ObjectIdentifier(sender)] else { return }
        change(sender, &next)
        submit(next)
    }
    private func submit(_ next: EditorPreferences, imported: Bool = false) {
        guard !applyingLanguage else { return }
        applyingLanguage = true
        lastError = nil
        render()
        Task { [weak self] in
            guard let self else { return }
            do { try await apply(next) } catch {
                lastError =
                    imported && (error as? BackendFailure)?.code == "invalid_message"
                    ? localized("settings.themeInvalidData") : userFacingError(error)
            }
            applyingLanguage = false
            relocalize()
        }
    }
    @objc private func languageChanged(_ sender: NSPopUpButton) {
        guard !applyingLanguage, let raw = sender.selectedItem?.representedObject as? String,
            let language = InterfaceLanguage(rawValue: raw)
        else { return }
        applyingLanguage = true
        lastError = nil
        languageControl.isEnabled = false
        Task { [weak self] in
            guard let self else { return }
            do { try await selectLanguage(language) } catch { lastError = userFacingError(error) }
            applyingLanguage = false
            relocalize()
        }
    }
    @objc private func themeSelected(_ sender: ThemeChoiceButton) {
        guard sender.isEnabled, var next = values() else { return }
        next.theme_family = sender.definition.id
        submit(next)
    }
    @objc private func navigationChanged(_ sender: NSButton) {
        guard let path = navigationBindings[ObjectIdentifier(sender)] else { return }
        let value = sender.state == .on
        Task {
            await navigation.change { $0[keyPath: path] = value }
            render()
        }
    }
    @objc private func addNavigationFolder() {
        guard let window else { return }
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        panel.beginSheetModal(for: window) { [weak self] response in
            guard let self, response == .OK, let path = panel.url?.path else { return }
            Task {
                await navigation.addLocation(path)
                render()
            }
        }
    }
    @objc private func removeFolder(_ sender: NSButton) {
        guard let path = sender.identifier?.rawValue else { return }
        Task {
            await navigation.change { $0.locations.removeAll { $0 == path } }
            render()
        }
    }
    @objc private func removeTheme() {
        guard var next = values() else { return }
        next.custom_themes.removeAll { $0.id == next.theme_family }
        next.theme_family = "paper"
        submit(next)
    }
    @objc private func exportTheme() {
        guard let value = values(), let window else { return }
        var definition = ThemePalette.selected(value)
        if !definition.id.hasPrefix("custom-") {
            definition.name = definition.displayName(dark: false) + " / " + definition.displayName(dark: true)
            definition.id = "custom-" + definition.id
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = definition.id + ".json"
        panel.allowedContentTypes = [.json]
        let template = definition
        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, let url = panel.url else { return }
            do {
                let encoder = JSONEncoder()
                encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
                try encoder.encode(template).write(to: url, options: .atomic)
            } catch {
                self?.lastError = localized("settings.themeExportFailed")
                self?.render()
            }
        }
    }
    @objc private func importTheme() {
        guard let window else { return }
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        panel.allowsMultipleSelection = false
        panel.beginSheetModal(for: window) { [weak self] response in
            guard let self, response == .OK, let url = panel.url else { return }
            do {
                importDefinition(try Data(contentsOf: url))
            } catch {
                lastError = localized("settings.themeImportFailed")
                render()
            }
        }
    }
    func importDefinition(_ data: Data) {
        guard !applyingLanguage, var next = values() else { return }
        do {
            let definition = try JSONDecoder().decode(ThemeDefinition.self, from: data)
            next.custom_themes.removeAll { $0.id == definition.id }
            next.custom_themes.append(definition)
            next.theme_family = definition.id
            submit(next, imported: true)
        } catch {
            lastError = localized("settings.themeImportFailed")
            render()
        }
    }
}
