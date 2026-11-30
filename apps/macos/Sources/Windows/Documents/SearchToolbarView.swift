import AppKit

/// AppKit owns expansion, right anchoring and the single search glyph.
@MainActor
final class SearchToolbarItem: NSSearchToolbarItem {
    init() {
        super.init(itemIdentifier: NSToolbarItem.Identifier("editor-find"))
        let field = NSSearchField()
        field.font = .systemFont(ofSize: 13)
        field.sendsSearchStringImmediately = false
        field.sendsWholeSearchString = true
        searchField = field
        // Compact like Notes and Mail: present, but not competing with the page.
        preferredWidthForSearchField = 180
        // The toolbar can stretch a search item to fill free space; keep it compact.
        field.translatesAutoresizingMaskIntoConstraints = false
        field.widthAnchor.constraint(lessThanOrEqualToConstant: 180).isActive = true
        resignsFirstResponderWithCancel = false
    }
    required init(coder: NSCoder) { fatalError("Use init()") }
}
