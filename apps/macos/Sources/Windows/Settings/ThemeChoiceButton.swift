import AppKit

/// A theme tile showing its light and dark pages side by side. It is a plain
/// button, so it is reachable by keyboard and VoiceOver reads both theme names.
@MainActor
final class ThemeChoiceButton: NSButton {
    let definition: ThemeDefinition
    var chosen = false {
        didSet {
            needsDisplay = true
            setAccessibilityValue(chosen ? localized("settings.selected") : nil)
        }
    }
    init(_ definition: ThemeDefinition, target: AnyObject, action: Selector) {
        self.definition = definition
        super.init(frame: .zero)
        self.target = target
        self.action = action
        isBordered = false
        title = ""
        let name = definition.displayName(dark: false) + " / " + definition.displayName(dark: true)
        setAccessibilityLabel(name)
        toolTip = name
        translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            widthAnchor.constraint(equalToConstant: 116), heightAnchor.constraint(equalToConstant: 60),
        ])
    }
    required init?(coder: NSCoder) { fatalError("Use init(_:target:action:)") }

    override func draw(_ dirtyRect: NSRect) {
        let page = bounds.insetBy(dx: 3, dy: 3)
        let shape = NSBezierPath(roundedRect: page, xRadius: 7, yRadius: 7)
        NSGraphicsContext.saveGraphicsState()
        shape.addClip()
        let font = definition.font_families.compactMap { NSFont(name: $0, size: 18) }.first ?? .systemFont(ofSize: 18)
        for (index, variant) in [definition.light, definition.dark].enumerated() {
            let half = NSRect(
                x: page.minX + CGFloat(index) * page.width / 2, y: page.minY, width: page.width / 2,
                height: page.height)
            ThemePalette.hex(variant.colors["bg"] ?? "#FFFFFF").setFill()
            half.fill()
            let sample = NSAttributedString(
                string: "Aa",
                attributes: [
                    .font: font,
                    .foregroundColor: ThemePalette.hex(
                        variant.colors["heading"] ?? variant.colors["text"] ?? "#000000"),
                ])
            let size = sample.size()
            sample.draw(at: NSPoint(x: half.midX - size.width / 2, y: half.midY - size.height / 2))
        }
        NSGraphicsContext.restoreGraphicsState()
        if chosen {
            NSColor.controlAccentColor.setStroke()
            let ring = NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 9, yRadius: 9)
            ring.lineWidth = 2
            ring.stroke()
        } else {
            NSColor.separatorColor.setStroke()
            shape.lineWidth = 1
            shape.stroke()
        }
    }
}

/// A small drawing of a window layout. Clicking it selects the radio button below it.
@MainActor
final class LayoutPreview: NSView {
    private let layout: String
    private let selected: Bool
    private let choose: () -> Void
    init(layout: String, selected: Bool, choose: @escaping () -> Void) {
        self.layout = layout
        self.selected = selected
        self.choose = choose
        super.init(frame: .zero)
        setAccessibilityElement(false)
        translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            widthAnchor.constraint(equalToConstant: 156), heightAnchor.constraint(equalToConstant: 92),
        ])
    }
    required init?(coder: NSCoder) { fatalError("Use init(layout:selected:choose:)") }
    override var isFlipped: Bool { true }
    override func mouseDown(with event: NSEvent) { choose() }

    override func draw(_ dirtyRect: NSRect) {
        let frame = bounds.insetBy(dx: 1.5, dy: 1.5)
        let outline = NSBezierPath(roundedRect: frame, xRadius: 8, yRadius: 8)
        NSColor.textBackgroundColor.setFill()
        outline.fill()
        NSGraphicsContext.saveGraphicsState()
        outline.addClip()
        var text = frame.insetBy(dx: 26, dy: 14)
        if layout == "project" {
            let sidebar = NSRect(x: frame.minX, y: frame.minY, width: 42, height: frame.height)
            NSColor.windowBackgroundColor.setFill()
            sidebar.fill()
            NSColor.separatorColor.setFill()
            NSRect(x: sidebar.maxX, y: frame.minY, width: 1, height: frame.height).fill()
            for (index, width) in [26.0, 22, 28, 20].enumerated() {
                line(x: sidebar.minX + 8, y: frame.minY + 14 + CGFloat(index) * 10, width: width, strong: index == 2)
            }
            text = NSRect(x: sidebar.maxX + 14, y: frame.minY + 14, width: frame.maxX - sidebar.maxX - 28, height: 0)
        }
        line(x: text.midX - text.width * 0.22, y: text.minY, width: text.width * 0.44, strong: true, height: 5)
        for (index, fraction) in [1.0, 0.86, 1.0, 0.7].enumerated() {
            line(x: text.minX, y: text.minY + 14 + CGFloat(index) * 10, width: text.width * fraction, strong: false)
        }
        NSGraphicsContext.restoreGraphicsState()
        (selected ? NSColor.controlAccentColor : NSColor.separatorColor).setStroke()
        outline.lineWidth = selected ? 2 : 1
        outline.stroke()
    }
    private func line(x: CGFloat, y: CGFloat, width: CGFloat, strong: Bool, height: CGFloat = 4) {
        (strong ? NSColor.tertiaryLabelColor : NSColor.quaternaryLabelColor).setFill()
        NSBezierPath(
            roundedRect: NSRect(x: x, y: y, width: width, height: height), xRadius: height / 2, yRadius: height / 2
        ).fill()
    }
}
