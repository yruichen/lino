// The General page: the window, the language, what opens at launch and saving.
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import { mac, t } from '../i18n.ts';
import { group, row, seconds_, segmented, select, set, switchRow } from './controls.ts';

const languages: [string, string][] = [
  ['system', 'System'],
  ['en', 'English'],
  ['zh-Hans', '简体中文'],
  ['zh-Hant', '繁體中文'],
  ['ja', '日本語'],
  ['ko', '한국어'],
  ['es', 'Español'],
  ['fr', 'Français'],
  ['de', 'Deutsch'],
];
const saveDelays = [1, 2, 5, 10, 30];

export function general(value: EditorPreferences): HTMLElement[] {
  return [
    group(t('settings.window', 'Window'), [
      row(
        t('settings.windowLayout', 'Window layout'),
        segmented(
          [
            ['focus', t('settings.layoutFocus', 'Focus')],
            ['project', t('settings.layoutProject', 'Project')],
          ],
          value.window_layout,
          layout => set('window_layout', layout),
        ),
        t(
          'settings.layoutDetail',
          'Focus hides the sidebar; press ⌘P to switch files or jump to a heading. Project keeps files and the outline beside the page.',
        ),
      ),
      row(
        t('settings.density', 'Density'),
        segmented(
          [
            ['comfortable', t('settings.densityComfortable', 'Comfortable')],
            ['compact', t('settings.densityCompact', 'Compact')],
          ],
          value.interface_density,
          density => set('interface_density', density),
        ),
      ),
      row(
        t('settings.interfaceText', 'Interface text'),
        segmented(
          [
            ['standard', t('settings.interfaceTextStandard', 'Standard')],
            ['large', t('settings.interfaceTextLarge', 'Large')],
          ],
          value.interface_text,
          size => set('interface_text', size),
        ),
        t(
          'settings.interfaceTextDetail',
          'For the sidebar, tabs, menus and settings. Documents have a size of their own.',
        ),
      ),
      switchRow(
        t('settings.showStatusBar', 'Show the status bar'),
        value.show_status_bar,
        checked => set('show_status_bar', checked),
        t('settings.showStatusBarDetail', 'When off, it still appears if a file cannot be saved or changed elsewhere.'),
      ),
      switchRow(
        t('settings.animations', 'Animations'),
        value.animations,
        checked => set('animations', checked),
        t(
          'settings.animationsDetail',
          'Menus, dialogs and side panels ease in. The system’s Reduce Motion setting always turns this off.',
        ),
      ),
      row(
        t('settings.language', 'Language'),
        select(
          languages.map(([code, name]) => [code, code === 'system' ? t('language.system', name) : name]),
          value.language,
          language => set('language', language),
        ),
      ),
      row(
        t('settings.openIn', 'Open files in'),
        segmented(
          [
            ['tab', t('settings.openInTab', 'Tabs')],
            ['window', t('settings.openInWindow', 'New windows')],
          ],
          value.open_in,
          where => set('open_in', where),
        ),
        // Only macOS has a Dock to open files from.
        mac
          ? t(
              'settings.openInDetail',
              'For File ▸ Open, Open Recent and the Dock menu. Files clicked in the sidebar open in the same window.',
            )
          : t(
              'settings.openInDetailFiles',
              'For File ▸ Open and Open Recent. Files clicked in the sidebar open in the same window.',
            ),
      ),
    ]),
    group(t('settings.startup', 'At launch'), [
      row(
        t('settings.startWith', 'Start with'),
        segmented(
          [
            ['welcome', t('settings.startWelcome', 'Welcome page')],
            ['blank', t('settings.startBlank', 'Blank note')],
          ],
          value.start_with,
          start => set('start_with', start),
        ),
        t('settings.startWithDetail', 'When there are no documents to open.'),
      ),
      switchRow(
        t('settings.reopenDocuments', 'Reopen the documents that were open when Lino quit'),
        value.reopen_documents,
        checked => set('reopen_documents', checked),
        t(
          'settings.reopenDetail',
          'Only saved files reopen. Unsaved documents are offered through draft recovery instead.',
        ),
      ),
    ]),
    group(t('settings.saving', 'Saving'), [
      switchRow(t('settings.autosavePause', 'Save automatically after a pause'), value.auto_save, checked =>
        set('auto_save', checked),
      ),
      ...(value.auto_save
        ? [
            row(
              t('settings.saveAfter', 'Save after'),
              segmented(
                saveDelays.map(seconds => [String(seconds), seconds_(seconds)] as [string, string]),
                String(value.auto_save_delay),
                seconds => set('auto_save_delay', Number(seconds)),
              ),
            ),
          ]
        : []),
    ]),
  ];
}
