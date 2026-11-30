import AppKit

/// Sidebar presentation drawn from the active theme rather than the system source list:
/// text-first rows, a soft rounded selection and hover, and quiet section titles.
@MainActor
enum SidebarStyle {
    static let rowHeight: CGFloat = 32
    static var text: NSColor { ThemePalette.color("text") }
    static var muted: NSColor { ThemePalette.color("muted") }
    static var accent: NSColor { ThemePalette.color("accent") }
    static var selection: NSColor { ThemePalette.color("sidebarActive") }
    static var hover: NSColor { ThemePalette.color("sidebarActive").withAlphaComponent(0.55) }
    static let rowFont = NSFont.systemFont(ofSize: 14)
    static let sectionFont = NSFont.systemFont(ofSize: 12, weight: .medium)
}

/// Rounded selection and hover inset from the sidebar edges.
@MainActor
final class SidebarRowView: NSTableRowView {
    private var hovering = false { didSet { needsDisplay = true } }
    private var tracking: NSTrackingArea?
    override var isEmphasized: Bool {
        get { false }
        set {}
    }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(
            rect: bounds, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self)
        addTrackingArea(area)
        tracking = area
    }
    override func mouseEntered(with event: NSEvent) { hovering = true }
    override func mouseExited(with event: NSEvent) { hovering = false }
    override func prepareForReuse() {
        super.prepareForReuse()
        hovering = false
    }
    private var pill: NSBezierPath {
        NSBezierPath(roundedRect: bounds.insetBy(dx: 8, dy: 1), xRadius: 8, yRadius: 8)
    }
    override func drawBackground(in dirtyRect: NSRect) {
        guard hovering, !isSelected else { return }
        SidebarStyle.hover.setFill()
        pill.fill()
    }
    override func drawSelection(in dirtyRect: NSRect) {
        SidebarStyle.selection.setFill()
        pill.fill()
    }
}

/// A file or folder row: the name only, folders muted with a small chevron.
@MainActor
final class SidebarFileCell: NSTableCellView {
    static let reuseIdentifier = NSUserInterfaceItemIdentifier("sidebar-file-row")
    private let chevron = NSImageView()
    private let title = NSTextField(labelWithString: "")
    override init(frame: NSRect) {
        super.init(frame: frame)
        identifier = Self.reuseIdentifier
        title.font = SidebarStyle.rowFont
        title.lineBreakMode = .byTruncatingMiddle
        chevron.symbolConfiguration = .init(pointSize: 9, weight: .semibold)
        let row = NSStackView(views: [chevron, title])
        row.spacing = 6
        row.alignment = .centerY
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            row.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -10),
            row.centerYAnchor.constraint(equalTo: centerYAnchor),
            chevron.widthAnchor.constraint(equalToConstant: 10),
        ])
        textField = title
    }
    required init?(coder: NSCoder) { fatalError("Use init(frame:)") }
    func configure(name: String, directory: Bool, expanded: Bool, path: String?) {
        title.stringValue = name
        title.textColor = directory ? SidebarStyle.muted : SidebarStyle.text
        chevron.isHidden = !directory
        chevron.image = NSImage(
            systemSymbolName: expanded ? "chevron.down" : "chevron.right", accessibilityDescription: nil)
        chevron.contentTintColor = SidebarStyle.muted
        toolTip = path ?? name
        setAccessibilityLabel(name)
    }
}

/// A full-width sidebar row such as Search, Files or Outline: an icon, a label and an
/// optional shortcut hint. A chosen row shows the page currently in the list below.
@MainActor
final class SidebarActionButton: NSButton {
    private let symbolName: String
    private let shortcut: String
    private var hovering = false { didSet { needsDisplay = true } }
    var chosen = false {
        didSet {
            needsDisplay = true
            setAccessibilityValue(chosen ? localized("settings.selected") : nil)
        }
    }
    var label = "" {
        didSet {
            setAccessibilityLabel(label)
            needsDisplay = true
        }
    }
    init(symbol: String, shortcut: String = "", target: AnyObject, action: Selector) {
        symbolName = symbol
        self.shortcut = shortcut
        super.init(frame: .zero)
        self.target = target
        self.action = action
        isBordered = false
        title = ""
        translatesAutoresizingMaskIntoConstraints = false
        heightAnchor.constraint(equalToConstant: 36).isActive = true
        addTrackingArea(
            NSTrackingArea(
                rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    }
    required init?(coder: NSCoder) { fatalError("Use init(symbol:shortcut:target:action:)") }
    override func mouseEntered(with event: NSEvent) { hovering = true }
    override func mouseExited(with event: NSEvent) { hovering = false }
    override func draw(_ dirtyRect: NSRect) {
        if chosen || hovering || isHighlighted {
            (chosen ? SidebarStyle.selection : SidebarStyle.hover).setFill()
            NSBezierPath(roundedRect: bounds, xRadius: 9, yRadius: 9).fill()
        }
        let mark = NSRect(x: 8, y: (bounds.height - 24) / 2, width: 24, height: 24)
        if let symbol = NSImage(systemSymbolName: symbolName, accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 14, weight: .regular))
        {
            let tinted = symbol.tinted(SidebarStyle.muted)
            tinted.draw(
                in: NSRect(
                    x: mark.midX - tinted.size.width / 2, y: mark.midY - tinted.size.height / 2,
                    width: tinted.size.width, height: tinted.size.height),
                from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
        let text = NSAttributedString(
            string: label,
            attributes: [
                .font: NSFont.systemFont(ofSize: 14, weight: chosen ? .medium : .regular),
                .foregroundColor: SidebarStyle.text,
            ])
        text.draw(at: NSPoint(x: mark.maxX + 10, y: (bounds.height - text.size().height) / 2))
        if !shortcut.isEmpty {
            let hint = NSAttributedString(
                string: shortcut,
                attributes: [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: SidebarStyle.muted])
            hint.draw(at: NSPoint(x: bounds.maxX - hint.size().width - 10, y: (bounds.height - hint.size().height) / 2))
        }
    }
}

/// The current folder at the foot of the sidebar: a badge, its name and where it lives.
/// Clicking it opens the folder menu.
@MainActor
final class SidebarFolderButton: NSButton {
    private var hovering = false { didSet { needsDisplay = true } }
    var name = "" {
        didSet {
            setAccessibilityLabel(name)
            needsDisplay = true
        }
    }
    var detail = "" { didSet { needsDisplay = true } }
    init(target: AnyObject, action: Selector) {
        super.init(frame: .zero)
        self.target = target
        self.action = action
        isBordered = false
        title = ""
        translatesAutoresizingMaskIntoConstraints = false
        heightAnchor.constraint(equalToConstant: 52).isActive = true
        addTrackingArea(
            NSTrackingArea(
                rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    }
    required init?(coder: NSCoder) { fatalError("Use init(target:action:)") }
    override func mouseEntered(with event: NSEvent) { hovering = true }
    override func mouseExited(with event: NSEvent) { hovering = false }
    override func draw(_ dirtyRect: NSRect) {
        if hovering || isHighlighted {
            SidebarStyle.hover.setFill()
            NSBezierPath(roundedRect: bounds.insetBy(dx: 0, dy: 4), xRadius: 9, yRadius: 9).fill()
        }
        let badge = NSRect(x: 8, y: (bounds.height - 32) / 2, width: 32, height: 32)
        SidebarStyle.accent.withAlphaComponent(0.16).setFill()
        NSBezierPath(roundedRect: badge, xRadius: 8, yRadius: 8).fill()
        let initial = NSAttributedString(
            string: String(name.prefix(1)).uppercased(),
            attributes: [
                .font: NSFont.systemFont(ofSize: 14, weight: .semibold), .foregroundColor: SidebarStyle.accent,
            ])
        initial.draw(
            at: NSPoint(x: badge.midX - initial.size().width / 2, y: badge.midY - initial.size().height / 2))
        let titleText = NSAttributedString(
            string: name,
            attributes: [.font: NSFont.systemFont(ofSize: 13.5, weight: .medium), .foregroundColor: SidebarStyle.text])
        let detailText = NSAttributedString(
            string: detail, attributes: [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: SidebarStyle.muted])
        let textWidth = bounds.width - badge.maxX - 40
        let top = (bounds.height - titleText.size().height - detailText.size().height - 2) / 2
        titleText.draw(
            with: NSRect(x: badge.maxX + 10, y: top, width: textWidth, height: titleText.size().height),
            options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
        detailText.draw(
            with: NSRect(
                x: badge.maxX + 10, y: top + titleText.size().height + 2, width: textWidth,
                height: detailText.size().height),
            options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
        if let chevron = NSImage(systemSymbolName: "chevron.up.chevron.down", accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 10, weight: .semibold))?.tinted(SidebarStyle.muted)
        {
            chevron.draw(
                in: NSRect(
                    x: bounds.maxX - 12 - chevron.size.width, y: (bounds.height - chevron.size.height) / 2,
                    width: chevron.size.width, height: chevron.size.height),
                from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
    }
}

extension NSImage {
    /// A template symbol filled with one colour, for drawing outside an image view.
    fileprivate func tinted(_ color: NSColor) -> NSImage {
        NSImage(size: size, flipped: false) { rect in
            self.draw(in: rect)
            color.set()
            rect.fill(using: .sourceAtop)
            return true
        }
    }
}
