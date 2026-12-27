// The Files page: the folders shown in the sidebar and in search, how images are added,
// how the sidebar lists files, and where the literature library is.
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import { icon } from '../icons.ts';
import { baseName, post, state } from '../state.ts';
import { revealLabel, t } from '../i18n.ts';
import { searchBox, textButton } from '../controls.ts';
import { buttons, group, row, segmented, select, set, switchRow } from './controls.ts';

let folderFilter = '';

function folderList(): HTMLElement {
  const navigation = state.navigation;
  const locations = navigation?.values.locations ?? [];
  const list = document.createElement('div');
  list.className = 'folder-list';
  const empty = document.createElement('p');
  empty.className = 'setting-detail';
  empty.textContent = t('settings.noFolderMatch', 'No folders match.');
  const rows = locations.map(location => {
    const row = document.createElement('div');
    row.className = 'folder-row';
    row.classList.toggle('chosen', location === state.root);
    row.title = location;
    row.innerHTML = `${icon('folder')}<button class="folder-open"><span class="label"></span><span class="folder-path"></span></button><button class="link-button"></button>`;
    row.querySelector('.label')!.textContent = baseName(location);
    row.querySelector('.folder-path')!.textContent = location.slice(0, location.length - baseName(location).length);
    row.querySelector('.folder-open')!.addEventListener('click', () => post({ kind: 'switch-folder', root: location }));
    const remove = row.querySelector<HTMLButtonElement>('.link-button')!;
    remove.textContent = t('settings.removeFolder', 'Remove');
    remove.addEventListener('click', () =>
      post({
        kind: 'navigation',
        values: { ...navigation!.values, locations: locations.filter(path => path !== location) },
      }),
    );
    list.append(row);
    return { row, text: location.toLocaleLowerCase() };
  });
  // Filtering hides rows in place, so typing keeps focus and the list stays as the runtime sent it.
  const filter = () => {
    const query = folderFilter.trim().toLocaleLowerCase();
    for (const { row, text } of rows) row.hidden = !!query && !text.includes(query);
    empty.hidden = !query || rows.some(({ row }) => !row.hidden);
  };
  const header = buttons(textButton(t('navigation.addFolder', 'Add Folder…'), () => post({ kind: 'choose-folder' })));
  const parts: HTMLElement[] = [header];
  if (locations.length > 6) {
    const search = document.createElement('input');
    search.placeholder = t('settings.filterFolders', 'Filter folders');
    search.value = folderFilter;
    search.addEventListener('input', () => {
      folderFilter = search.value;
      filter();
    });
    header.append(searchBox(search));
  } else folderFilter = '';
  filter();
  if (locations.length) parts.push(list, empty);
  else {
    const none = document.createElement('p');
    none.className = 'setting-detail';
    none.textContent = t('settings.noFolders', 'No folders yet.');
    parts.push(none);
  }
  const element = document.createElement('div');
  element.className = 'stack';
  element.append(...parts);
  return element;
}

/** Where the literature library is kept. Another folder is another library: nothing is moved. */
function library(): HTMLElement {
  const place = state.libraryPlace;
  const act = (action: string) => () => post({ kind: 'library', action });
  const entry = row(
    t('library.folder', 'Library folder'),
    buttons(
      ...(place ? [textButton(revealLabel(), act('reveal'))] : []),
      textButton(t('library.changeButton', 'Change…'), act('change')),
    ),
    place ?? t('library.notStarted', 'Made in Documents when you add the first paper.'),
  );
  if (place) {
    // A long path breaks only after a slash.
    const note = entry.querySelector('.setting-note')!;
    note.replaceChildren(...place.split(/(?<=\/)/).flatMap(part => [part, document.createElement('wbr')]));
  }
  return group(
    t('reading.papers', 'Papers'),
    [entry],
    t(
      'library.folderDetail',
      'Holds a copy of every PDF you add, with its highlights and note, and the list of your papers. Back up or move it as one folder, then choose it here.',
    ),
  );
}

export function files(value: EditorPreferences): HTMLElement[] {
  const navigation = state.navigation;
  const setNavigation = (change: Partial<NonNullable<typeof navigation>['values']>) =>
    post({ kind: 'navigation', values: { ...navigation!.values, ...change } });
  return [
    group(t('settings.imagesLabel', 'Images'), [
      row(
        t('settings.imageAdding', 'Adding an image'),
        select(
          [
            ['reference', t('settings.imageReference', 'Link to the original')],
            ['copy', t('settings.imageCopy', 'Copy next to the document')],
          ],
          value.image_insertion,
          mode => set('image_insertion', mode),
        ),
        t(
          'settings.imageInsertionDetail',
          'Original images are linked by default. Copying creates a document .assets folder.',
        ),
      ),
    ]),
    group(t('settings.sidebarMaterial', 'Sidebar'), [
      switchRow(
        t('settings.showExtensions', 'Show file extensions'),
        navigation?.values.show_extensions ?? true,
        checked => setNavigation({ show_extensions: checked }),
      ),
      row(
        t('settings.sortBy', 'Sort files by'),
        segmented(
          [
            ['name', t('settings.sortName', 'Name')],
            ['modified', t('settings.sortModified', 'Date Modified')],
          ],
          navigation?.values.sort ?? 'name',
          sort => setNavigation({ sort }),
        ),
        t('settings.sortDetail', 'Folders are listed first.'),
      ),
    ]),
    library(),
    group(
      t('settings.folders', 'Folders'),
      [row(t('settings.foldersClick', 'Click a folder to show it in this window.'), folderList(), undefined, true)],
      t('settings.foldersDetail', 'Folders appear in the sidebar and in ⌘P search.'),
    ),
  ];
}
