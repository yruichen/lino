import AppKit

// This controller intentionally owns the native sidebar presentation, outline,
// search bridge and file mutations as one lifecycle-bound coordinator; the
// suppression keeps its lifecycle boundary visible without hiding member checks.
// swiftlint:disable type_body_length

/// Native navigation presentation. Directory and mutation semantics stay in Rust;
/// sidebar presentation is shared; headings belong to the active document.
@MainActor
final class WorkspaceController: NSObject, NSOutlineViewDataSource, NSOutlineViewDelegate, NSMenuDelegate {
    let view = NSStackView()
    private weak var window: NSWindow?
    private let navigation: NavigationCoordinator
    private let verifying: Bool
    let outline = NavigationOutlineView()
    let scroll = NSScrollView()
    private let navigationContent = NSView()
    private lazy var searchRow = SidebarActionButton(
        symbol: "magnifyingglass", shortcut: "⌘P", target: self, action: #selector(openQuickOpen))
    private lazy var filesRow = SidebarActionButton(symbol: "folder", target: self, action: #selector(showFiles))
    private lazy var outlineRow = SidebarActionButton(
        symbol: "list.bullet.indent", target: self, action: #selector(showOutlinePage))
    private lazy var newRow = SidebarActionButton(
        symbol: "plus", target: self, action: #selector(addContextFile))
    private lazy var folderButton = SidebarFolderButton(target: self, action: #selector(showFolderMenu))
    private let sectionLabel = NSTextField(labelWithString: "")
    private let header = NSStackView()
    private let actionRows = NSStackView()
    private var folderMenu = NSMenu()
    private var selectedRoot: String?
    private var searching = false
    private var browseOrigin = NSPoint.zero
    private var pageOrigins: [Bool: NSPoint] = [:]
    private var browsingOutline = false
    private var scrollObserver: NSObjectProtocol?
    private let footer = NSStackView()
    private lazy var contentSearch = SidebarSearchController(navigation: navigation)
    private let continueButton = NSButton()
    var onContinueOutline: (() -> Void)?
    private let notice = NSTextField(wrappingLabelWithString: "")
    private let outlineEmpty = NSTextField(wrappingLabelWithString: "")
    private var headingNoticeKey: String?
    private var headingsExhausted = false
    private let empty = NSStackView()
    private let emptyLabel = NSTextField(wrappingLabelWithString: "")
    private let openButton = NSButton()
    private var items: [NavigationItem] = []
    private var nodes: [String: NavigationItem] = [:]
    private var headings: [NavigationHeading] = []
    /// The active document's headings in document order, with the token that addresses them.
    var documentHeadings: (token: String, entries: [NavigationHeading]) {
        var flat: [NavigationHeading] = []
        func visit(_ list: [NavigationHeading]) {
            for heading in list {
                flat.append(heading)
                visit(heading.children)
            }
        }
        visit(headings)
        return (headingToken, flat)
    }
    private var headingToken = ""
    /// Parents ("root" for the top level) whose headings keep a chevron slot because one can open.
    private var headingChevronGroups = Set<String>()
    private var headingCurrent: Int?
    private var observer: UUID?
    private var tasks: [String: Task<Void, Never>] = [:]
    private var auxiliaryServices: [String: WorkspaceService] = [:]
    private var contextItem: NavigationItem?
    private var searchObserver: UUID?
    private var presentationObserver: UUID?
    private var applyingPresentation = false
    private var lastPresentation = SidebarPresentation.Values()
    private var disposed = false
    private var rebuilding = false
    private var applyingExpansion = false
    private var expanded = Set<String>()
    private var collapsedHeadings = Set<String>()
    private var collapsedSections = Set<String>()
    private var selectedID: String?
    private var renderedPreferences: NavigationPreferences?
    private var renderedOpenFiles: [String] = []
    private var renderedRecents: [String] = []
    private let dragType = NSPasteboard.PasteboardType("dev.lino.navigation-item")
    private(set) var currentFile: String?
    private(set) var showingOutline = false
    var currentRoot: String? {
        if let selectedRoot, navigation.values.locations.contains(selectedRoot) { return selectedRoot }
        return navigation.values.locations.first
    }
    var onOpen: ((String, Int?) -> Void)?
    var onOpenDialog: (() -> Void)?
    var onError: ((String) -> Void)?
    var onVisibility: ((Bool) -> Void)?
    var onOutlineVisibility: ((Bool) -> Void)?
    var onHeading: ((Int, String) -> Void)?
    var onQuickOpen: (() -> Void)?
    var onContentSearch: (() -> Void)?
    init(navigation: NavigationCoordinator, window: NSWindow, verifying: Bool) {
        self.navigation = navigation
        self.window = window
        self.verifying = verifying
        super.init()
        // Rows for New, Search, Files and Outline, the list, and the current folder at the
        // foot. Icons, names and section titles share one left edge.
        actionRows.orientation = .vertical
        actionRows.spacing = 0
        for row in [newRow, searchRow, filesRow, outlineRow] {
            actionRows.addArrangedSubview(row)
            row.widthAnchor.constraint(equalTo: actionRows.widthAnchor).isActive = true
        }
        sectionLabel.identifier = SidebarStyle.textIdentifier
        sectionLabel.textColor = SidebarStyle.muted
        sectionLabel.lineBreakMode = .byTruncatingTail
        // A long folder name truncates instead of pushing past the shared left edge.
        sectionLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let section = NSStackView(views: [sectionLabel, NSView()])
        section.edgeInsets = NSEdgeInsets(top: 0, left: SidebarStyle.rowPadding, bottom: 0, right: 0)
        header.orientation = .vertical
        header.alignment = .leading
        header.edgeInsets = NSEdgeInsets(
            top: 4, left: SidebarStyle.rowInset, bottom: 4, right: SidebarStyle.rowInset)
        for view in [actionRows, section] {
            header.addArrangedSubview(view)
            view.translatesAutoresizingMaskIntoConstraints = false
            view.widthAnchor.constraint(equalTo: header.widthAnchor, constant: -2 * SidebarStyle.rowInset)
                .isActive = true
        }
        folderButton.identifier = NSUserInterfaceItemIdentifier("folder-menu")
        let divider = SidebarDivider()
        footer.orientation = .vertical
        footer.spacing = 2
        footer.addArrangedSubview(divider)
        footer.addArrangedSubview(folderButton)
        footer.edgeInsets = NSEdgeInsets(top: 0, left: 0, bottom: 4, right: 0)
        divider.translatesAutoresizingMaskIntoConstraints = false
        divider.widthAnchor.constraint(equalTo: footer.widthAnchor).isActive = true
        folderButton.widthAnchor.constraint(equalTo: footer.widthAnchor, constant: -2 * SidebarStyle.rowInset)
            .isActive = true
        outline.headerView = nil
        outline.style = .plain
        outline.selectionHighlightStyle = .regular
        outline.backgroundColor = .clear
        outline.intercellSpacing = NSSize(width: 0, height: 2)
        outline.columnAutoresizingStyle = .firstColumnOnlyAutoresizingStyle
        let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("navigation"))
        outline.addTableColumn(column)
        outline.outlineTableColumn = column
        outline.dataSource = self
        outline.delegate = self
        outline.target = self
        outline.action = #selector(clicked)
        outline.onOpen = { [weak self] in self?.openSelection() }
        outline.onDoubleClick = { [weak self] row in self?.openSelection(row: row) }
        outline.registerForDraggedTypes([dragType, .fileURL])
        outline.setDraggingSourceOperationMask([.copy, .move], forLocal: true)
        let menu = NSMenu()
        menu.delegate = self
        outline.menu = menu
        scroll.documentView = outline
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = true
        scroll.scrollerStyle = .overlay
        scroll.autohidesScrollers = true
        scroll.borderType = .noBorder
        scroll.contentView.drawsBackground = false
        scroll.backgroundColor = ThemePalette.navigationBackground
        outline.backgroundColor = ThemePalette.navigationBackground
        outlineEmpty.identifier = NSUserInterfaceItemIdentifier("outline-empty")
        outlineEmpty.font = .systemFont(ofSize: 13)
        outlineEmpty.textColor = .secondaryLabelColor
        outlineEmpty.alignment = .center
        outlineEmpty.isHidden = true
        for subview in [scroll, outlineEmpty] {
            subview.translatesAutoresizingMaskIntoConstraints = false
            navigationContent.addSubview(subview)
        }
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: navigationContent.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: navigationContent.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: navigationContent.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: navigationContent.bottomAnchor),
            outlineEmpty.centerXAnchor.constraint(equalTo: navigationContent.centerXAnchor),
            outlineEmpty.centerYAnchor.constraint(equalTo: navigationContent.centerYAnchor),
            outlineEmpty.leadingAnchor.constraint(greaterThanOrEqualTo: navigationContent.leadingAnchor, constant: 20),
            outlineEmpty.trailingAnchor.constraint(lessThanOrEqualTo: navigationContent.trailingAnchor, constant: -20),
        ])
        notice.font = .systemFont(ofSize: 11)
        notice.textColor = .secondaryLabelColor
        notice.isHidden = true
        openButton.bezelStyle = .rounded
        openButton.target = self
        openButton.action = #selector(openDocument)
        let addEmpty = NSButton(title: "", target: self, action: #selector(chooseFolder))
        addEmpty.identifier = NSUserInterfaceItemIdentifier("add-folder")
        addEmpty.bezelStyle = .rounded
        empty.orientation = .vertical
        empty.alignment = .centerX
        empty.spacing = 12
        empty.edgeInsets = NSEdgeInsets(top: 24, left: 16, bottom: 24, right: 16)
        empty.addArrangedSubview(emptyLabel)
        empty.addArrangedSubview(openButton)
        empty.addArrangedSubview(addEmpty)
        emptyLabel.alignment = .center
        emptyLabel.textColor = .secondaryLabelColor
        view.orientation = .vertical
        view.alignment = .leading
        view.spacing = 0
        view.distribution = .fill
        header.setContentHuggingPriority(.required, for: .vertical)
        footer.setContentHuggingPriority(.required, for: .vertical)
        navigationContent.setContentHuggingPriority(.defaultLow, for: .vertical)
        contentSearch.view.setContentHuggingPriority(.defaultLow, for: .vertical)
        continueButton.target = self
        continueButton.action = #selector(continueOutline)
        continueButton.bezelStyle = .inline
        continueButton.isHidden = true
        for subview in [header, empty, navigationContent, notice, continueButton] {
            view.addArrangedSubview(subview)
            subview.translatesAutoresizingMaskIntoConstraints = false
            subview.widthAnchor.constraint(equalTo: view.widthAnchor).isActive = true
        }
        notice.setContentHuggingPriority(.required, for: .vertical)
        contentSearch.view.isHidden = true
        view.addArrangedSubview(contentSearch.view)
        contentSearch.view.translatesAutoresizingMaskIntoConstraints = false
        contentSearch.view.widthAnchor.constraint(equalTo: view.widthAnchor).isActive = true
        view.addArrangedSubview(footer)
        footer.translatesAutoresizingMaskIntoConstraints = false
        footer.widthAnchor.constraint(equalTo: view.widthAnchor).isActive = true
        contentSearch.onOpen = { [weak self] path, line in self?.onOpen?(path, line) }
        contentSearch.onClose = { [weak self] in self?.hideContentSearch() }
        observer = navigation.observe { [weak self] root in self?.navigationChanged(root) }
        scroll.contentView.postsBoundsChangedNotifications = true
        scrollObserver = NotificationCenter.default.addObserver(
            forName: NSView.boundsDidChangeNotification, object: scroll.contentView, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, !self.applyingPresentation, !self.rebuilding, !self.searching else { return }
                self.browsingOutline = true
                self.pageOrigins[self.showingOutline] = self.scroll.contentView.bounds.origin
                self.saveWindowState(persist: false)
            }
        }
        searchObserver = navigation.contentSearch.observe { [weak self] in
            guard let self, searching != navigation.contentSearch.active else { return }
            if navigation.contentSearch.active { presentContentSearch() } else { hideContentSearch() }
        }
        applyPresentation(navigation.sidebar.values)
        presentationObserver = navigation.sidebar.observe { [weak self] value in self?.applyPresentation(value) }
        if navigation.contentSearch.active { presentContentSearch() }
        relocalize()
        rebuild()
    }
    private func applyPresentation(_ value: SidebarPresentation.Values) {
        guard value != lastPresentation else { return }
        let structureChanged =
            selectedRoot != value.workspace || expanded != value.expanded
            || collapsedSections != value.collapsedSections || showingOutline != value.outline
        let changedPage = showingOutline != value.outline
        applyingPresentation = true
        selectedRoot = value.workspace
        expanded = value.expanded
        collapsedSections = value.collapsedSections
        showingOutline = value.outline
        pageOrigins[false] = NSPoint(x: value.filesX, y: value.filesY)
        pageOrigins[true] = NSPoint(x: value.outlineX, y: value.outlineY)
        lastPresentation = value
        if structureChanged {
            rebuild()
            if searching { contentSearch.rebind(root: currentRoot) }
        }
        filesRow.chosen = !value.outline
        outlineRow.chosen = value.outline
        if changedPage { onOutlineVisibility?(showingOutline) }
        if !searching {
            scroll.contentView.scroll(to: pageOrigins[showingOutline] ?? .zero)
            scroll.reflectScrolledClipView(scroll.contentView)
        }
        applyingPresentation = false
    }
    private func saveWindowState(persist: Bool = true) {
        guard !applyingPresentation else { return }
        navigation.sidebar.change(persist: persist) {
            $0.workspace = selectedRoot
            $0.expanded = expanded
            $0.collapsedSections = collapsedSections
            $0.outline = showingOutline
            if let origin = pageOrigins[false] {
                $0.filesX = origin.x
                $0.filesY = origin.y
            }
            if let origin = pageOrigins[true] {
                $0.outlineX = origin.x
                $0.outlineY = origin.y
            }
        }
    }
    func relocalize() {
        newRow.label = localized("menu.new")
        newRow.toolTip = localized("workspace.newNote")
        searchRow.label = localized("workspace.quickSearch")
        filesRow.label = localized("navigation.files")
        outlineRow.label = localized("writing.outline")
        applyDensity()
        updateSectionLabel()
        emptyLabel.stringValue = localized("navigation.empty")
        outlineEmpty.stringValue = localized("analysis.empty")
        openButton.title = localized("menu.open")
        (empty.arrangedSubviews.last as? NSButton)?.title = localized("navigation.addFolder")
        outline.setAccessibilityLabel(localized(showingOutline ? "writing.outline" : "navigation.files"))
        contentSearch.relocalize()
        rebuild()
    }
    /// Fonts, row heights and spacing for the current interface density; colours resolve on draw.
    private func applyDensity() {
        let compact = SidebarStyle.compact
        sectionLabel.font = SidebarStyle.sectionFont
        header.spacing = compact ? 14 : 22
        for row in [newRow, searchRow, filesRow, outlineRow] { row.applyDensity() }
        folderButton.applyDensity()
        outline.indentationPerLevel = SidebarStyle.indentation
    }
    func chooseRoot() async {
        guard let window else { return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = true
        panel.title = localized("navigation.addFolder")
        panel.prompt = localized("navigation.add")
        guard await panel.beginSheetModal(for: window) == .OK else { return }
        for url in panel.urls { if let root = await navigation.addLocation(url.path) { selectedRoot = root } }
        saveWindowState()
        rebuild()
        if searching { contentSearch.rebind(root: currentRoot) }
        onVisibility?(true)
    }
    @objc private func searchContents() { onContentSearch?() }
    @objc private func addContextFile() {
        guard let root = currentRoot else {
            chooseFolder()
            return
        }
        contextItem = fileNode(root, prefix: "location", directory: true)
        newFile()
    }
    @objc private func changeLocation(_ sender: NSMenuItem) {
        guard let root = sender.representedObject as? String else { return }
        selectedRoot = root
        saveWindowState()
        rebuild()
        if searching { contentSearch.rebind(root: currentRoot) }
    }
    @objc private func revealRoot() {
        if let root = currentRoot { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: root)]) }
    }
    @objc private func removeCurrentLocation() {
        guard let root = currentRoot else { return }
        Task { await navigation.change { $0.locations.removeAll { $0 == root } } }
    }
    /// The header menu: the current folder as its title, then every folder and folder actions.
    private func rebuildFolderMenu() {
        let menu = NSMenu()
        func entry(_ title: String, _ selector: Selector?) -> NSMenuItem {
            let item = menu.addItem(withTitle: title, action: selector, keyEquivalent: "")
            item.target = self
            return item
        }
        for root in navigation.values.locations {
            let item = entry(URL(fileURLWithPath: root).lastPathComponent, #selector(changeLocation(_:)))
            item.representedObject = root
            item.toolTip = root
            item.state = root == currentRoot ? .on : .off
        }
        if !navigation.values.locations.isEmpty { menu.addItem(.separator()) }
        _ = entry(localized("navigation.addFolder"), #selector(chooseFolder))
        if currentRoot != nil {
            _ = entry(localized("workspace.searchContents"), #selector(searchContents))
            _ = entry(localized("workspace.reveal"), #selector(revealRoot))
            _ = entry(localized("navigation.removeLocation"), #selector(removeCurrentLocation))
        }
        folderMenu = menu
        folderButton.name =
            currentRoot.map { URL(fileURLWithPath: $0).lastPathComponent } ?? localized("navigation.addFolder")
        folderButton.toolTip = currentRoot.map { ($0 as NSString).abbreviatingWithTildeInPath }
        updateSectionLabel()
    }
    /// The list's title: the folder on the Files page, the document on the Outline page.
    private func updateSectionLabel() {
        sectionLabel.stringValue =
            showingOutline
            ? localized("navigation.onThisPage")
            : currentRoot.map { URL(fileURLWithPath: $0).lastPathComponent } ?? ""
    }
    @objc private func showFolderMenu() {
        folderMenu.popUp(positioning: nil, at: NSPoint(x: 8, y: 0), in: folderButton)
    }
    @objc private func openQuickOpen() { onQuickOpen?() }
    @objc private func showFiles() { setOutline(false) }
    @objc private func showOutlinePage() { setOutline(true) }
    @objc private func chooseFolder() { Task { await chooseRoot() } }
    @objc private func openDocument() { onOpenDialog?() }
    func setOutline(_ value: Bool) {
        guard value != showingOutline else { return }
        pageOrigins[showingOutline] = scroll.contentView.bounds.origin
        showingOutline = value
        browsingOutline = false
        // Publish and perform native layout only after the outline's cached
        // rows match its new data source, including a zero-heading page.
        rebuild()
        filesRow.chosen = !value
        outlineRow.chosen = value
        updateSectionLabel()
        onOutlineVisibility?(value)
        saveWindowState()
        scroll.contentView.scroll(to: pageOrigins[value] ?? .zero)
        scroll.reflectScrolledClipView(scroll.contentView)
    }
    func setCurrentFile(_ path: String?) {
        guard currentFile != path else { return }
        currentFile = path
        rebuild()
        followCurrentFile()
    }
    private func followCurrentFile() {
        if navigation.values.follow_active, !showingOutline, let path = currentFile {
            // Follow only already-visible rows; never reopen a deliberately collapsed tree.
            if let row = (0..<outline.numberOfRows).first(where: {
                (outline.item(atRow: $0) as? NavigationItem)?.path == path
            }) {
                outline.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
                let visible = outline.rows(in: outline.visibleRect)
                if visible.location != NSNotFound && row >= visible.location - 3 && row <= NSMaxRange(visible) + 3 {
                    outline.scrollRowToVisible(row)
                }
            }
        }
    }
    func applyHeadings(_ projection: [String: Any]) {
        guard let token = projection["token"] as? String else { return }
        let entries = projection["entries"] as? [[String: Any]] ?? []
        let changed = token != headingToken
        let previousCurrent = headingCurrent
        headingToken = token
        headingCurrent = projection["current"] as? Int
        headingNoticeKey =
            projection["truncated"] as? Bool == true
            ? "navigation.headingLimit"
            : projection["exhausted"] as? Bool == true
                ? "navigation.headingPartial"
                : projection["complete"] as? Bool == false ? "analysis.parsing" : nil
        headingsExhausted = projection["exhausted"] as? Bool == true
        var structureChanged = false
        if changed {
            var existing: [String: NavigationHeading] = [:]
            func collect(_ list: [NavigationHeading]) {
                for heading in list {
                    existing[heading.id] = heading
                    collect(heading.children)
                }
            }
            collect(headings)
            var parents: [NavigationHeading] = [], next: [NavigationHeading] = []
            var relationships: [String: [String]] = [:],
                oldRelationships: [String: [String]] = ["root": headings.map(\.id)]
            for heading in existing.values { oldRelationships[heading.id] = heading.children.map(\.id) }
            var live = Set<String>()
            for entry in entries {
                guard let id = entry["id"] as? String, let from = entry["from"] as? Int,
                    let level = entry["level"] as? Int, let title = entry["title"] as? String
                else { continue }
                let item = existing[id] ?? NavigationHeading(id: id, from: from, title: title, level: level)
                if item.title != title || item.level != level { structureChanged = true }
                item.from = from
                item.title = title
                item.level = level
                item.children = []
                live.insert(id)
                while let last = parents.last, last.level >= level { parents.removeLast() }
                if let parent = parents.last {
                    parent.children.append(item)
                    relationships[parent.id, default: []].append(id)
                } else {
                    next.append(item)
                    relationships["root", default: []].append(id)
                }
                parents.append(item)
            }
            for id in live { relationships[id] = relationships[id] ?? [] }
            structureChanged = structureChanged || relationships != oldRelationships
            headings = next
            headingChevronGroups = Set(
                relationships.compactMap { parent, children in
                    children.contains { !(relationships[$0] ?? []).isEmpty } ? parent : nil
                })
            collapsedHeadings.formIntersection(live)
        }
        if showingOutline && !searching {
            if structureChanged {
                let origin = scroll.contentView.bounds.origin
                applyingExpansion = true
                outline.reloadData()
                restoreHeadingExpansion()
                applyingExpansion = false
                scroll.contentView.scroll(to: origin)
                scroll.reflectScrolledClipView(scroll.contentView)
            }
            if let current = headingCurrent,
                let row = (0..<outline.numberOfRows).first(where: {
                    (outline.item(atRow: $0) as? NavigationHeading)?.from == current
                })
            {
                outline.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
                let visible = outline.rows(in: outline.visibleRect)
                if !changed, previousCurrent != current, !browsingOutline, visible.location != NSNotFound,
                    (row < visible.location || row >= NSMaxRange(visible))
                {
                    outline.scrollRowToVisible(row)
                }
            } else {
                outline.deselectAll(nil)
            }
            updateHeadingStatus()
        }
    }
    private func updateHeadingStatus() {
        outlineEmpty.isHidden = !showingOutline || searching || !headings.isEmpty || headingNoticeKey != nil
        guard showingOutline, !searching else { return }
        notice.stringValue = headingNoticeKey.map { localized($0) } ?? ""
        notice.isHidden = notice.stringValue.isEmpty
        continueButton.isHidden = !headingsExhausted
        continueButton.title = localized("navigation.loadHeadings")
    }
    @objc private func continueOutline() { onContinueOutline?() }
    private func navigationChanged(_ root: String?) {
        // Removing a location revokes its pending listing even when the update
        // is a configuration publication rather than a directory invalidation.
        let roots = Set(navigation.values.locations + navigation.values.favorites)
        for id in Array(tasks.keys) {
            if let node = nodes[id], let owner = node.root, !roots.contains(owner) {
                tasks.removeValue(forKey: id)?.cancel()
                node.loading = false
                node.loaded = false
            }
        }
        if let root {
            let invalidated = nodes.values.filter { $0.section == nil && (root.isEmpty || $0.root == root) }
            for node in invalidated {
                tasks.removeValue(forKey: node.id)?.cancel()
                // A watcher invalidates knowledge of directory membership, not
                // the last complete presentation. Keep that list until the
                // replacement has arrived, including during atomic saves.
                node.loaded = false
                node.loading = false
            }
            if !showingOutline {
                for node in invalidated where node.directory {
                    let hiddenRoot = !navigation.values.show_root && node.id == "location:" + (currentRoot ?? "")
                    if hiddenRoot || outline.isItemExpanded(node) { load(node) }
                }
            }
            return
        }
        let values = navigation.values
        let followingEnabled = renderedPreferences?.follow_active != true && values.follow_active
        guard
            renderedPreferences != values
                || values.show_open_files && renderedOpenFiles != navigation.openFiles
                || values.show_recents && renderedRecents != navigation.recent
        else { return }
        rebuild()
        if followingEnabled { followCurrentFile() }
    }
    private func node(_ id: String, title: String) -> NavigationItem {
        if let item = nodes[id] {
            item.title = title
            return item
        }
        let item = NavigationItem(id: id, title: title)
        nodes[id] = item
        return item
    }
    private func fileNode(_ path: String, prefix: String, directory: Bool = false) -> NavigationItem {
        let title = URL(fileURLWithPath: path).lastPathComponent
        let item = node(prefix + ":" + path, title: title)
        item.path = path
        item.directory = directory
        if let root = navigation.values.locations.filter({ path == $0 || path.hasPrefix($0 + "/") }).max(by: {
            $0.count < $1.count
        }) {
            item.root = root
            item.relative = path == root ? "" : String(path.dropFirst(root.count + 1))
        } else if directory {
            item.root = path
            item.relative = ""
        } else {
            item.root = (path as NSString).deletingLastPathComponent
            item.relative = URL(fileURLWithPath: path).lastPathComponent
        }
        return item
    }
    private func rebuild() {
        guard !disposed, !rebuilding else { return }
        rebuilding = true
        defer { rebuilding = false }
        let scrollOrigin = scroll.contentView.bounds.origin
        let values = navigation.values
        if renderedPreferences?.sort != values.sort {
            // Sorting is a presentation of cached directory entries. Changing
            // the setting must take effect without waiting for another I/O.
            for item in nodes.values where item.section == nil && item.directory {
                item.children = sortedChildren(item.children)
            }
        }
        renderedPreferences = values
        renderedOpenFiles = navigation.openFiles
        renderedRecents = navigation.recent
        if !showingOutline {
            // One tree: the current folder's contents. Other folders are in the header menu;
            // recent and open files are in Quick Open and the File menu.
            if let root = currentRoot {
                let folder = fileNode(root, prefix: "location", directory: true)
                if !folder.loaded { load(folder) }
                items = folder.children
            } else {
                items = []
            }
        }
        // The data-source projection above is pure Swift. Commit its row cache
        // before AppKit setters can synchronously lay out a floating group row.
        applyingExpansion = true
        outline.reloadData()
        if showingOutline {
            restoreHeadingExpansion()
        } else {
            for item in items where item.section != nil && !collapsedSections.contains(item.id) {
                outline.expandItem(item)
            }
            for id in expanded { if let item = nodes[id] { outline.expandItem(item) } }
            if let selectedID, let item = nodes[selectedID], outline.row(forItem: item) >= 0 {
                outline.selectRowIndexes(IndexSet(integer: outline.row(forItem: item)), byExtendingSelection: false)
            }
        }
        applyingExpansion = false
        outline.selectionHighlightStyle = .regular
        outline.rowHeight = SidebarStyle.rowHeight
        rebuildFolderMenu()
        if !showingOutline {
            continueButton.isHidden = true
            notice.isHidden = true
        }
        empty.isHidden = showingOutline || currentRoot != nil || searching
        navigationContent.isHidden = (!showingOutline && currentRoot == nil) || searching
        updateHeadingStatus()
        scroll.contentView.scroll(to: scrollOrigin)
        scroll.reflectScrolledClipView(scroll.contentView)
        if searching {
            empty.isHidden = true
            navigationContent.isHidden = true
            notice.isHidden = true
            continueButton.isHidden = true
        }
    }
    private func sortedChildren(_ children: [NavigationItem]) -> [NavigationItem] {
        let modified = navigation.values.sort == "modified"
        return children.sorted { left, right in
            if left.directory != right.directory { return left.directory }
            if modified && left.modified != right.modified { return left.modified > right.modified }
            let name = left.title.localizedStandardCompare(right.title)
            return name == .orderedSame ? left.id < right.id : name == .orderedAscending
        }
    }
    private func load(_ item: NavigationItem) {
        guard item.directory, !item.loaded, !item.loading, let root = item.root else { return }
        item.loading = true
        let relative = item.relative
        tasks[item.id] = Task { [weak self, weak item] in
            guard let self, let item else { return }
            do {
                let service: WorkspaceService
                if let existing = navigation.services[root] ?? auxiliaryServices[root] {
                    service = existing
                } else {
                    service = try await navigation.backend.perform { try $0.openWorkspace(path: root) }
                    guard !Task.isCancelled else { return }
                    auxiliaryServices[root] = service
                }
                let listing = try await Task.detached(priority: .userInitiated) {
                    try service.list(path: relative, hidden: false)
                }.value
                guard !Task.isCancelled, !disposed else { return }
                let previous = item.children.map { ($0.id, $0.directory) }
                let children = listing.entries.map { entry in
                    let child = fileNode(
                        (root as NSString).appendingPathComponent(entry.path), prefix: item.id,
                        directory: entry.directory)
                    child.root = root
                    child.relative = entry.path
                    child.modified = entry.modified
                    return child
                }
                item.children = sortedChildren(children)
                let structureChanged =
                    previous.count != item.children.count
                    || zip(previous, item.children).contains { old, child in
                        old.0 != child.id || old.1 != child.directory
                    }
                item.loaded = true
                item.loading = false
                tasks.removeValue(forKey: item.id)
                if listing.truncated {
                    notice.stringValue = localized("workspace.listTruncated")
                    notice.isHidden = false
                }
                // Metadata only affects presentation when it changes the
                // selected sort order; otherwise preserve native row state.
                if structureChanged && !showingOutline { rebuild() }
            } catch {
                guard !Task.isCancelled else { return }
                item.loading = false
                item.loaded = true
                notice.stringValue = userFacingError(error)
                notice.isHidden = false
            }
        }
    }
    func outlineView(_ outlineView: NSOutlineView, numberOfChildrenOfItem item: Any?) -> Int {
        if showingOutline { return (item as? NavigationHeading)?.children.count ?? headings.count }
        guard let item = item as? NavigationItem else { return items.count }
        if item.directory && !item.loaded { load(item) }
        return item.children.count
    }
    func outlineView(_ outlineView: NSOutlineView, child index: Int, ofItem item: Any?) -> Any {
        if showingOutline { return (item as? NavigationHeading)?.children[index] ?? headings[index] }
        return (item as? NavigationItem)?.children[index] ?? items[index]
    }
    func outlineView(_ outlineView: NSOutlineView, isItemExpandable item: Any) -> Bool {
        if let heading = item as? NavigationHeading { return !heading.children.isEmpty }
        guard let item = item as? NavigationItem else { return false }
        return item.section != nil || item.directory
    }
    func outlineView(_ outlineView: NSOutlineView, isGroupItem item: Any) -> Bool {
        (item as? NavigationItem)?.section != nil
    }
    func outlineView(_ outlineView: NSOutlineView, shouldSelectItem item: Any) -> Bool {
        (item as? NavigationItem)?.section == nil
    }
    func outlineView(_ outlineView: NSOutlineView, rowViewForItem item: Any) -> NSTableRowView? { SidebarRowView() }
    /// Rows draw their own chevron, so its state follows expansion.
    private func refreshChevron(_ notification: Notification) {
        guard let item = notification.userInfo?["NSObject"] else { return }
        let row = outline.row(forItem: item)
        if row >= 0 { outline.reloadData(forRowIndexes: IndexSet(integer: row), columnIndexes: IndexSet(integer: 0)) }
    }
    func outlineView(_ outlineView: NSOutlineView, viewFor tableColumn: NSTableColumn?, item: Any) -> NSView? {
        if let item = item as? NavigationItem, item.section != nil {
            let label = NSTextField(labelWithString: item.title.uppercased())
            label.font = .systemFont(ofSize: 10, weight: .semibold)
            label.textColor = .labelColor.withAlphaComponent(0.65)
            return label
        }
        let cell =
            outlineView.makeView(withIdentifier: WorkspaceRowView.reuseIdentifier, owner: self) as? WorkspaceRowView
            ?? WorkspaceRowView(frame: .zero)
        if let heading = item as? NavigationHeading {
            let headingCell =
                outlineView.makeView(withIdentifier: OutlineHeadingCell.reuseIdentifier, owner: self)
                as? OutlineHeadingCell ?? OutlineHeadingCell()
            headingCell.configure(
                title: heading.title.isEmpty ? localized("analysis.untitled") : heading.title, level: heading.level,
                expandable: !heading.children.isEmpty, expanded: outlineView.isItemExpanded(heading),
                reserved: headingChevronGroups.contains(
                    (outlineView.parent(forItem: heading) as? NavigationHeading)?.id ?? "root"))
            return headingCell
        } else if let item = item as? NavigationItem {
            let name =
                navigation.values.show_extensions || item.directory
                ? item.title : (item.title as NSString).deletingPathExtension
            let file =
                outlineView.makeView(withIdentifier: SidebarFileCell.reuseIdentifier, owner: self) as? SidebarFileCell
                ?? SidebarFileCell()
            file.configure(
                name: name, directory: item.directory, expanded: outlineView.isItemExpanded(item),
                // Folders sort first, so the first sibling says whether any can open.
                reserved: ((outlineView.parent(forItem: item) as? NavigationItem)?.children ?? items)
                    .first?.directory == true,
                path: item.path)
            return file
        }
        return cell
    }
    private func restoreHeadingExpansion() {
        func expand(_ nodes: [NavigationHeading]) {
            for heading in nodes where !collapsedHeadings.contains(heading.id) {
                outline.expandItem(heading)
                expand(heading.children)
            }
        }
        expand(headings)
    }
    func outlineViewItemDidExpand(_ notification: Notification) {
        refreshChevron(notification)
        if !applyingExpansion, let heading = notification.userInfo?["NSObject"] as? NavigationHeading {
            collapsedHeadings.remove(heading.id)
            return
        }
        guard !applyingExpansion, let item = notification.userInfo?["NSObject"] as? NavigationItem else { return }
        if item.section != nil {
            collapsedSections.remove(item.id)
        } else {
            expanded.insert(item.id)
            load(item)
        }
        saveWindowState()
    }
    func outlineViewItemDidCollapse(_ notification: Notification) {
        refreshChevron(notification)
        if !applyingExpansion, let heading = notification.userInfo?["NSObject"] as? NavigationHeading {
            collapsedHeadings.insert(heading.id)
            return
        }
        guard !applyingExpansion, let item = notification.userInfo?["NSObject"] as? NavigationItem else { return }
        if item.section != nil { collapsedSections.insert(item.id) } else { expanded.remove(item.id) }
        saveWindowState()
    }
    func outlineViewSelectionDidChange(_ notification: Notification) {
        if let item = outline.item(atRow: outline.selectedRow) as? NavigationItem { selectedID = item.id }
    }
    @objc private func clicked() { openSelection() }
    private func openSelection(row explicitRow: Int? = nil) {
        // During an NSOutlineView double action, clickedRow can be valid while
        // selectedRow still refers to the previous row. Prefer the event row so
        // a double-click always opens the file under the pointer.
        let row = explicitRow ?? (outline.clickedRow >= 0 ? outline.clickedRow : outline.selectedRow)
        guard row >= 0, let item = outline.item(atRow: row) else { return }
        if outline.selectedRow != row {
            outline.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
        }
        if let heading = item as? NavigationHeading {
            browsingOutline = false
            onHeading?(heading.from, headingToken)
        } else if let item = item as? NavigationItem, !item.directory, let path = item.path {
            onOpen?(path, nil)
        } else if let item = item as? NavigationItem, item.directory, explicitRow == nil {
            // Folders have no disclosure triangle; a click opens or closes them.
            if outline.isItemExpanded(item) { outline.collapseItem(item) } else { outline.expandItem(item) }
        }
    }
    func quickOpen() { onQuickOpen?() }
    func searchWorkspace() { onContentSearch?() }
    func showContentSearch() {
        navigation.contentSearch.show(root: currentRoot)
        presentContentSearch()
        contentSearch.show(root: currentRoot, window: window)
    }
    private func presentContentSearch() {
        if !searching { browseOrigin = scroll.contentView.bounds.origin }
        searching = true
        footer.isHidden = true
        empty.isHidden = true
        navigationContent.isHidden = true
        notice.isHidden = true
        continueButton.isHidden = true
        contentSearch.view.isHidden = false
    }
    private func hideContentSearch() {
        searching = false
        contentSearch.view.isHidden = true
        footer.isHidden = false
        rebuild()
        scroll.contentView.scroll(to: browseOrigin)
        scroll.reflectScrolledClipView(scroll.contentView)
    }
    func detach() {
        guard !disposed else { return }
        disposed = true
        navigation.sidebar.save()
        if let presentationObserver {
            navigation.sidebar.removeObserver(presentationObserver)
            self.presentationObserver = nil
        }
        if let searchObserver {
            navigation.contentSearch.removeObserver(searchObserver)
            self.searchObserver = nil
        }
        contentSearch.detach()
        if let scrollObserver {
            NotificationCenter.default.removeObserver(scrollObserver)
            self.scrollObserver = nil
        }
        for task in tasks.values { task.cancel() }
        tasks.removeAll()
        if let observer { navigation.removeObserver(observer) }
        observer = nil
        // AppKit can retain a closed tab's view for a later layout pass. Clear
        // its floating row while this data source is still alive, then commit
        // an empty table before weak delegate/data-source references disappear.
        outline.floatsGroupRows = false
        outline.delegate = nil
        outline.dataSource = nil
        outline.reloadData()
        outline.target = nil
        outline.onOpen = nil
        outline.menu?.delegate = nil
    }
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        contextItem =
            outline.item(atRow: outline.clickedRow >= 0 ? outline.clickedRow : outline.selectedRow) as? NavigationItem
        func action(_ key: String, _ selector: Selector) {
            let entry = menu.addItem(withTitle: localized(key), action: selector, keyEquivalent: "")
            entry.target = self
        }
        guard !showingOutline, let item = contextItem, let path = item.path else {
            action("navigation.addFolder", #selector(chooseFolder))
            return
        }
        if item.relative.isEmpty && navigation.values.locations.contains(path) {
            action("navigation.removeLocation", #selector(removeLocation))
            menu.addItem(.separator())
        }
        action("workspace.reveal", #selector(revealFile))
        action("navigation.copyPath", #selector(copyPath))
        if item.root != nil && !item.relative.isEmpty {
            menu.addItem(.separator())
            action("navigation.rename", #selector(renameFile))
            action("workspace.move", #selector(moveFile))
            action("navigation.duplicate", #selector(duplicateFile))
            action("workspace.trash", #selector(trashFile))
        }
        if item.root != nil {
            menu.addItem(.separator())
            action("workspace.newFile", #selector(newFile))
            action("workspace.newFolder", #selector(newFolder))
        }
    }
    @objc private func removeLocation() {
        guard let path = contextItem?.path else { return }
        Task { await navigation.change { $0.locations.removeAll { $0 == path } } }
    }
    @objc private func copyPath() {
        guard let path = contextItem?.path else { return }
        NSPasteboard.general.clearContents()
        if !NSPasteboard.general.setString(path, forType: .string) { onError?(localized("error.clipboard")) }
    }
    @objc private func revealFile() {
        if let path = contextItem?.path { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)]) }
    }
    private func askName(_ key: String, initial: String) async -> String? {
        guard let window else { return nil }
        let alert = NSAlert()
        alert.messageText = localized(key)
        alert.informativeText = localized("navigation.nameDetail")
        let input = NSTextField(string: initial)
        input.frame.size = NSSize(width: 300, height: 24)
        alert.accessoryView = input
        alert.window.initialFirstResponder = input
        alert.addButton(withTitle: localized("button.ok"))
        alert.addButton(withTitle: localized("button.cancel"))
        window.makeFirstResponder(input)
        guard await alert.beginSheetModal(for: window) == .alertFirstButtonReturn else { return nil }
        return input.stringValue
    }
    private func mutate(_ operation: WorkspaceMutation, key: String, initial: String? = nil) {
        guard let item = contextItem, let root = item.root else { return }
        let source = item.relative,
            directory = item.directory ? item.relative : (item.relative as NSString).deletingLastPathComponent
        Task {
            guard let name = await askName(key, initial: initial ?? item.title), !name.isEmpty else { return }
            let destination = (directory as NSString).appendingPathComponent(name)
            let target =
                operation == .move || operation == .copy
                ? ((source as NSString).deletingLastPathComponent as NSString).appendingPathComponent(name)
                : destination
            do {
                let service = try await navigation.backend.perform { try $0.openWorkspace(path: root) }
                try await Task.detached { try service.mutate(operation: operation, source: source, target: target) }
                    .value
                if operation == .move, let old = item.path {
                    let new = (root as NSString).appendingPathComponent(target)
                    await navigation.change { config in config.favorites = config.favorites.map { $0 == old ? new : $0 }
                    }
                }
                await navigation.refresh()
            } catch { reportFileFailure(error, moving: operation == .move) }
        }
    }
    @objc private func renameFile() { mutate(.move, key: "navigation.rename") }
    @objc private func moveFile() {
        guard let item = contextItem, let path = item.path, let root = item.root, let window else { return }
        Task {
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.directoryURL = URL(fileURLWithPath: root)
            panel.prompt = localized("navigation.moveHere")
            guard await panel.beginSheetModal(for: window) == .OK, let destination = panel.url else { return }
            guard destination.path == root || destination.path.hasPrefix(root + "/") else {
                onError?(localized("navigation.moveInside"))
                return
            }
            let relative =
                destination.path == root
                ? item.title : String(destination.path.dropFirst(root.count + 1)) + "/" + item.title
            transfer(path, root: root, destination: relative, copy: false)
        }
    }
    @objc private func duplicateFile() {
        guard let name = contextItem?.title else { return }
        let ext = (name as NSString).pathExtension, stem = (name as NSString).deletingPathExtension
        mutate(
            .copy, key: "navigation.duplicate",
            initial: stem + " " + localized("navigation.copySuffix") + (ext.isEmpty ? "" : "." + ext))
    }
    @objc private func newFile() {
        mutate(.newFile, key: "workspace.newFile", initial: localized("document.defaultFilename"))
    }
    @objc private func newFolder() {
        mutate(.newDirectory, key: "workspace.newFolder", initial: localized("navigation.newFolderName"))
    }
    @objc private func trashFile() {
        guard let item = contextItem, let root = item.root, let window else { return }
        Task {
            let alert = NSAlert()
            alert.messageText = localized("workspace.trashTitle", item.title)
            alert.informativeText = localized("workspace.trashDetail")
            alert.addButton(withTitle: localized("button.cancel"))
            alert.addButton(withTitle: localized("workspace.trash"))
            guard await alert.beginSheetModal(for: window) == .alertSecondButtonReturn else { return }
            do {
                let service = try await navigation.backend.perform { try $0.openWorkspace(path: root) }
                let relative = item.relative
                try await Task.detached { try service.trash(path: relative) }.value
                await navigation.refresh()
            } catch { reportFileFailure(error, moving: true) }
        }
    }
    private func reportFileFailure(_ error: Error, moving: Bool) {
        let detail = userFacingError(error)
        onError?(
            moving && (error as? BackendFailure)?.code == "busy" ? localized("navigation.closeBeforeMove") : detail)
    }
    private func transfer(_ source: String, root: String, destination: String, copy: Bool) {
        Task {
            do {
                let service = try await navigation.backend.perform { try $0.openWorkspace(path: root) }
                try await Task.detached { try service.transfer(source: source, target: destination, copy: copy) }.value
                if !copy {
                    let target = (root as NSString).appendingPathComponent(destination)
                    await navigation.change { config in
                        config.favorites = config.favorites.map {
                            $0 == source
                                ? target : $0.hasPrefix(source + "/") ? target + $0.dropFirst(source.count) : $0
                        }
                    }
                }
                await navigation.refresh()
                notice.stringValue = localized(copy ? "navigation.copied" : "navigation.moved")
                notice.isHidden = false
            } catch { reportFileFailure(error, moving: !copy) }
        }
    }
    func outlineView(_ outlineView: NSOutlineView, pasteboardWriterForItem item: Any) -> NSPasteboardWriting? {
        guard !showingOutline, let item = item as? NavigationItem, let path = item.path else { return nil }
        let board = NSPasteboardItem()
        board.setString(item.id, forType: dragType)
        board.setString(URL(fileURLWithPath: path).absoluteString, forType: .fileURL)
        return board
    }
    func outlineView(
        _ outlineView: NSOutlineView, validateDrop info: NSDraggingInfo, proposedItem item: Any?,
        proposedChildIndex index: Int
    ) -> NSDragOperation {
        guard !showingOutline else { return [] }
        if let id = info.draggingPasteboard.string(forType: dragType), let source = nodes[id],
            let target = item as? NavigationItem
        {
            if target.section == "favorites" && id.hasPrefix("favorite:")
                || target.section == "locations" && id.hasPrefix("location:")
            {
                return .move
            }
            if target.directory, source.path != target.path {
                return NSApp.currentEvent?.modifierFlags.contains(.option) == true ? .copy : .move
            }
        }
        if info.draggingPasteboard.canReadObject(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) {
            return .copy
        }
        return []
    }
    func outlineView(_ outlineView: NSOutlineView, acceptDrop info: NSDraggingInfo, item: Any?, childIndex index: Int)
        -> Bool
    {
        if let id = info.draggingPasteboard.string(forType: dragType), let source = nodes[id],
            let target = item as? NavigationItem
        {
            if let section = target.section, ["favorites", "locations"].contains(section), let path = source.path {
                Task {
                    await navigation.change { values in
                        var list = section == "favorites" ? values.favorites : values.locations
                        guard let old = list.firstIndex(of: path) else { return }
                        list.remove(at: old)
                        list.insert(path, at: min(list.count, max(0, index - (old < index ? 1 : 0))))
                        if section == "favorites" { values.favorites = list } else { values.locations = list }
                    }
                }
                return true
            }
            if target.directory, let root = target.root, let path = source.path {
                let destination = (target.relative as NSString).appendingPathComponent(source.title)
                transfer(
                    path, root: root, destination: destination,
                    copy: NSApp.currentEvent?.modifierFlags.contains(.option) == true)
                return true
            }
            return false
        }
        guard
            let urls = info.draggingPasteboard.readObjects(
                forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]
        else { return false }
        Task {
            for url in urls {
                let isDirectory = (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
                if let target = item as? NavigationItem, target.directory, let root = target.root {
                    transfer(
                        url.path, root: root,
                        destination: (target.relative as NSString).appendingPathComponent(url.lastPathComponent),
                        copy: true)
                } else if isDirectory {
                    await navigation.addLocation(url.path)
                } else {
                    onOpen?(url.path, nil)
                }
            }
        }
        return true
    }
}

// swiftlint:enable type_body_length
