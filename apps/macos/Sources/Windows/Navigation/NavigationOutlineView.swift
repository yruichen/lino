import AppKit

@MainActor
final class NavigationOutlineView: NSOutlineView {
    var onOpen: (() -> Void)?
    var onDoubleClick: ((Int) -> Void)?

    override func mouseDown(with event: NSEvent) {
        let doubleClick = event.clickCount >= 2
        let point = convert(event.locationInWindow, from: nil)
        let row = row(at: point)
        // A heading's chevron opens or closes it; the rest of the row jumps to the heading.
        if row >= 0, let heading = item(atRow: row) as? NavigationHeading, !heading.children.isEmpty,
            let cell = view(atColumn: 0, row: row, makeIfNecessary: false) as? SidebarTreeCell,
            cell.chevronContains(cell.convert(point, from: self))
        {
            if isItemExpanded(heading) { collapseItem(heading) } else { expandItem(heading) }
            return
        }
        super.mouseDown(with: event)
        if doubleClick, row >= 0 { onDoubleClick?(row) }
    }

    /// Rows draw their own chevrons, so no space is kept for the standard disclosure control.
    override func frameOfOutlineCell(atRow row: Int) -> NSRect { .zero }

    /// Cells start at the sidebar edge plus their depth, so every level shares the left edge
    /// of the rows above the list.
    override func frameOfCell(atColumn column: Int, row: Int) -> NSRect {
        let frame = super.frameOfCell(atColumn: column, row: row)
        let indent = CGFloat(max(0, level(forRow: row))) * indentationPerLevel
        return NSRect(x: indent, y: frame.minY, width: max(0, bounds.width - indent), height: frame.height)
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 36 || event.keyCode == 76 {
            onOpen?()
            return
        }
        super.keyDown(with: event)
    }
}

@MainActor
final class NavigationItem {
    let id: String
    var title: String
    var path: String?
    var relative = ""
    var root: String?
    var directory = false
    var section: String?
    var children: [NavigationItem] = []
    var loaded = false
    var loading = false
    var modified: UInt64 = 0
    init(id: String, title: String) {
        self.id = id
        self.title = title
    }
}

@MainActor
final class NavigationHeading {
    let id: String
    var from: Int
    var title: String
    var level: Int
    var children: [NavigationHeading] = []
    init(id: String, from: Int, title: String, level: Int) {
        self.id = id
        self.from = from
        self.title = title
        self.level = level
    }
}

/// A heading row: the same chevron slot as file rows, top-level headings slightly heavier.
@MainActor
final class OutlineHeadingCell: SidebarTreeCell {
    static let reuseIdentifier = NSUserInterfaceItemIdentifier("outline-heading")
    init() {
        super.init(identifier: Self.reuseIdentifier)
        title.lineBreakMode = .byTruncatingTail
    }
    required init?(coder: NSCoder) { fatalError("Use init()") }
    func configure(title: String, level: Int, expandable: Bool, expanded: Bool, reserved: Bool) {
        self.title.stringValue = title
        self.title.font = .systemFont(ofSize: SidebarStyle.rowFont.pointSize, weight: level == 1 ? .medium : .regular)
        self.title.textColor = SidebarStyle.text
        setChevron(visible: expandable, expanded: expanded, reserved: reserved)
        toolTip = title
        setAccessibilityLabel(title)
    }
}
