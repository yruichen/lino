import AppKit

/// Sidebar presentation drawn from the active theme rather than the system source list:
/// text-first rows on one left edge, a neutral rounded selection and hover, quiet section
/// titles. Metrics follow the interface density; colours resolve when drawn, so a theme or
/// appearance change needs only a redraw.
@MainActor
enum SidebarStyle {
    static var compact: Bool { ThemePalette.preferences?.interface_density == "compact" }
    /// Horizontal inset of every rounded row from the sidebar edges.
    static let rowInset: CGFloat = 8
    /// Padding inside a row; icons, file names and section titles all start here.
    static let rowPadding: CGFloat = 10
    /// List rows plus the table's 2 pt intercell spacing match the action rows above.
    static var rowHeight: CGFloat { compact ? 26 : 32 }
    static var actionHeight: CGFloat { compact ? 28 : 34 }
    static var footerHeight: CGFloat { compact ? 36 : 44 }
    static var radius: CGFloat { compact ? 7 : 9 }
    static var indentation: CGFloat { compact ? 12 : 14 }
    static var rowFont: NSFont { .systemFont(ofSize: compact ? 13 : 14) }
    static var sectionFont: NSFont { .systemFont(ofSize: compact ? 11 : 12.5, weight: .medium) }
    static var symbolSize: CGFloat { compact ? 14 : 16 }
    static var text: NSColor { ThemePalette.color("text") }
    static var muted: NSColor { ThemePalette.color("muted") }
    static var icon: NSColor { ThemePalette.color("text", alpha: 0.9) }
    static var divider: NSColor { ThemePalette.color("border", alpha: 0.8) }
    /// Neutral overlays of the text colour, so every theme gets a quiet, untinted highlight.
    static var hover: NSColor { ThemePalette.color("text", alpha: 0.05) }
    static var selection: NSColor { ThemePalette.color("text", alpha: 0.085) }
    /// Labels keep these colours through theme refreshes instead of the generic text roles.
    static let textIdentifier = NSUserInterfaceItemIdentifier("sidebar-text")
    static func symbol(_ name: String, size: CGFloat? = nil, weight: NSFont.Weight = .regular) -> NSImage? {
        NSImage(systemSymbolName: name, accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: size ?? symbolSize, weight: weight))
    }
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
        let radius = SidebarStyle.radius
        return NSBezierPath(
            roundedRect: bounds.insetBy(dx: SidebarStyle.rowInset, dy: 1), xRadius: radius, yRadius: radius)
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

/// A tree row: a chevron slot, then the name. The slot is kept when any sibling can open, so
/// names line up; otherwise names sit on the sidebar's shared left edge. Used for files and
/// folders and for outline headings.
@MainActor
class SidebarTreeCell: NSTableCellView {
    static let chevronWidth: CGFloat = 12
    let chevron = NSImageView()
    let title = NSTextField(labelWithString: "")
    private let row = NSStackView()
    private var chevronSlot: NSLayoutConstraint!
    init(identifier: NSUserInterfaceItemIdentifier) {
        super.init(frame: .zero)
        self.identifier = identifier
        title.identifier = SidebarStyle.textIdentifier
        row.setViews([chevron, title], in: .leading)
        row.spacing = 6
        row.alignment = .centerY
        row.detachesHiddenViews = false
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(
                equalTo: leadingAnchor, constant: SidebarStyle.rowInset + SidebarStyle.rowPadding),
            row.trailingAnchor.constraint(
                lessThanOrEqualTo: trailingAnchor, constant: -(SidebarStyle.rowInset + SidebarStyle.rowPadding)),
            row.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
        chevronSlot = chevron.widthAnchor.constraint(equalToConstant: Self.chevronWidth)
        chevronSlot.isActive = true
        textField = title
    }
    required init?(coder: NSCoder) { fatalError("Use init(identifier:)") }
    func setChevron(visible: Bool, expanded: Bool, reserved: Bool) {
        chevronSlot.constant = reserved ? Self.chevronWidth : 0
        row.spacing = reserved ? 6 : 0
        chevron.isHidden = !visible
        chevron.image = SidebarStyle.symbol(
            expanded ? "chevron.down" : "chevron.right", size: SidebarStyle.compact ? 8 : 9, weight: .semibold)
        chevron.contentTintColor = SidebarStyle.muted
    }
    /// Whether a point in this cell's coordinates falls on a visible chevron.
    func chevronContains(_ point: NSPoint) -> Bool {
        guard !chevron.isHidden else { return false }
        return chevron.convert(chevron.bounds, to: self).insetBy(dx: -5, dy: -6).contains(point)
    }
}

/// A file or folder row: the name, folders with a chevron that follows expansion.
@MainActor
final class SidebarFileCell: SidebarTreeCell {
    static let reuseIdentifier = NSUserInterfaceItemIdentifier("sidebar-file-row")
    init() {
        super.init(identifier: Self.reuseIdentifier)
        title.lineBreakMode = .byTruncatingMiddle
    }
    required init?(coder: NSCoder) { fatalError("Use init()") }
    func configure(name: String, directory: Bool, expanded: Bool, reserved: Bool, path: String?) {
        title.stringValue = name
        title.font = SidebarStyle.rowFont
        title.textColor = SidebarStyle.text
        setChevron(visible: directory, expanded: expanded, reserved: reserved)
        toolTip = path ?? name
        setAccessibilityLabel(name)
    }
}

/// A full-width sidebar row such as New, Search, Files or Outline: an icon, a label and an
/// optional shortcut hint shown on hover. A chosen row shows the page in the list below.
@MainActor
final class SidebarActionButton: NSButton {
    private let symbolName: String
    private let shortcut: String
    private var height: NSLayoutConstraint!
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
        height = heightAnchor.constraint(equalToConstant: SidebarStyle.actionHeight)
        height.isActive = true
        addTrackingArea(
            NSTrackingArea(
                rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    }
    required init?(coder: NSCoder) { fatalError("Use init(symbol:shortcut:target:action:)") }
    func applyDensity() {
        height.constant = SidebarStyle.actionHeight
        needsDisplay = true
    }
    override func mouseEntered(with event: NSEvent) { hovering = true }
    override func mouseExited(with event: NSEvent) { hovering = false }
    override func draw(_ dirtyRect: NSRect) {
        if chosen || hovering || isHighlighted {
            (chosen || isHighlighted ? SidebarStyle.selection : SidebarStyle.hover).setFill()
            NSBezierPath(roundedRect: bounds, xRadius: SidebarStyle.radius, yRadius: SidebarStyle.radius).fill()
        }
        let slot: CGFloat = SidebarStyle.compact ? 18 : 20
        let mark = NSRect(x: SidebarStyle.rowPadding, y: (bounds.height - slot) / 2, width: slot, height: slot)
        if let symbol = SidebarStyle.symbol(symbolName) {
            let tinted = symbol.tinted(SidebarStyle.icon)
            tinted.draw(
                in: NSRect(
                    x: mark.midX - tinted.size.width / 2, y: mark.midY - tinted.size.height / 2,
                    width: tinted.size.width, height: tinted.size.height),
                from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
        let font = SidebarStyle.rowFont
        let text = NSAttributedString(
            string: label,
            attributes: [
                .font: chosen ? NSFont.systemFont(ofSize: font.pointSize, weight: .medium) : font,
                .foregroundColor: SidebarStyle.text,
            ])
        text.draw(at: NSPoint(x: mark.maxX + 7, y: (bounds.height - text.size().height) / 2))
        if !shortcut.isEmpty, hovering {
            let hint = NSAttributedString(
                string: shortcut,
                attributes: [
                    .font: NSFont.systemFont(ofSize: SidebarStyle.compact ? 11 : 12),
                    .foregroundColor: SidebarStyle.muted,
                ])
            hint.draw(
                at: NSPoint(
                    x: bounds.maxX - hint.size().width - SidebarStyle.rowPadding,
                    y: (bounds.height - hint.size().height) / 2))
        }
    }
}

/// The current folder at the foot of the sidebar, below a hairline, on one line: a small
/// round badge, its name and a chevron. Clicking it opens the folder menu.
@MainActor
final class SidebarFolderButton: NSButton {
    private var height: NSLayoutConstraint!
    private var hovering = false { didSet { needsDisplay = true } }
    var name = "" {
        didSet {
            setAccessibilityLabel(name)
            needsDisplay = true
        }
    }
    init(target: AnyObject, action: Selector) {
        super.init(frame: .zero)
        self.target = target
        self.action = action
        isBordered = false
        title = ""
        translatesAutoresizingMaskIntoConstraints = false
        height = heightAnchor.constraint(equalToConstant: SidebarStyle.footerHeight)
        height.isActive = true
        addTrackingArea(
            NSTrackingArea(
                rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    }
    required init?(coder: NSCoder) { fatalError("Use init(target:action:)") }
    func applyDensity() {
        height.constant = SidebarStyle.footerHeight
        needsDisplay = true
    }
    override func mouseEntered(with event: NSEvent) { hovering = true }
    override func mouseExited(with event: NSEvent) { hovering = false }
    override func draw(_ dirtyRect: NSRect) {
        let compact = SidebarStyle.compact
        if hovering || isHighlighted {
            (isHighlighted ? SidebarStyle.selection : SidebarStyle.hover).setFill()
            NSBezierPath(
                roundedRect: bounds.insetBy(dx: 0, dy: 4), xRadius: SidebarStyle.radius, yRadius: SidebarStyle.radius
            ).fill()
        }
        let size: CGFloat = compact ? 20 : 24
        let badge = NSRect(x: SidebarStyle.rowPadding - 2, y: (bounds.height - size) / 2, width: size, height: size)
        SidebarStyle.selection.setFill()
        NSBezierPath(ovalIn: badge).fill()
        let initial = NSAttributedString(
            string: String(name.prefix(1)).uppercased(),
            attributes: [
                .font: NSFont.systemFont(ofSize: compact ? 10 : 11.5, weight: .semibold),
                .foregroundColor: SidebarStyle.text,
            ])
        initial.draw(
            at: NSPoint(x: badge.midX - initial.size().width / 2, y: badge.midY - initial.size().height / 2))
        let truncating = NSMutableParagraphStyle()
        truncating.lineBreakMode = .byTruncatingTail
        let titleText = NSAttributedString(
            string: name,
            attributes: [
                .font: SidebarStyle.rowFont, .foregroundColor: SidebarStyle.text, .paragraphStyle: truncating,
            ])
        let chevron = SidebarStyle.symbol("chevron.down", size: compact ? 8 : 9, weight: .semibold)?
            .tinted(SidebarStyle.muted)
        let textX = badge.maxX + 8
        let textWidth = min(titleText.size().width, bounds.width - textX - (chevron?.size.width ?? 0) - 14)
        let textHeight = titleText.size().height
        titleText.draw(
            with: NSRect(x: textX, y: (bounds.height - textHeight) / 2, width: textWidth, height: textHeight),
            options: [.usesLineFragmentOrigin])
        if let chevron {
            chevron.draw(
                in: NSRect(
                    x: textX + textWidth + 6, y: (bounds.height - chevron.size.height) / 2,
                    width: chevron.size.width, height: chevron.size.height),
                from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
    }
}

/// A one-pixel rule in the theme's border colour.
@MainActor
final class SidebarDivider: NSView {
    override var intrinsicContentSize: NSSize { NSSize(width: NSView.noIntrinsicMetric, height: 1) }
    override func draw(_ dirtyRect: NSRect) {
        SidebarStyle.divider.setFill()
        NSRect(x: 0, y: 0, width: bounds.width, height: 1 / max(1, window?.backingScaleFactor ?? 2)).fill()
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
