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
