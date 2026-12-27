// The Snippets page: the user's own ;name snippets, beside the ones Lino has built in.
// A snippet is edited in a small form and saved as a whole, so a half-typed name never
// reaches the preferences, and the form survives the page redrawing under it.
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import type { UserSnippet } from '@lino/protocol/generated/UserSnippet';
import { lino, setPreference } from '../state.ts';
import { t } from '../i18n.ts';
import { textButton as button } from '../controls.ts';
import { buttons, group, row, segmented } from './controls.ts';

type Language = 'markdown' | 'latex';
interface Draft {
  /** The snippet being changed, by its place in the list; null for a new one. */
  index: number | null;
  snippet: UserSnippet;
  error: string;
}
let draft: Draft | null = null;
let focusName = false;
let redraw = () => {};
/** Settings redraws the page when a draft opens or closes. */
export function onSnippetDraft(draw: () => void): void {
  redraw = draw;
}

/** Opens the form for a new snippet, holding the editor's selection when there is one. */
export function newSnippet(language?: Language, body = ''): void {
  const picked = body ? null : lino()?.snippetSelection?.();
  draft = {
    index: null,
    snippet: {
      name: '',
      language: language ?? picked?.language ?? 'markdown',
      body: body || picked?.text || '',
      description: '',
    },
    error: '',
  };
  focusName = true;
}

/** Mirrors the runtime's checks, so a mistake is shown beside the field instead of
 * being refused when the preferences are saved. */
export function snippetProblem(snippet: UserSnippet, others: readonly UserSnippet[]): string {
  if (!/^[A-Za-z0-9-]{1,32}$/.test(snippet.name))
    return t('settings.snippetBadName', 'Use letters, digits and hyphens for the name, up to 32.');
  if (!snippet.body.trim()) return t('settings.snippetEmpty', 'Write the text the snippet inserts.');
  if ([...snippet.body].length > 4000) return t('settings.snippetTooLong', 'The text can be up to 4,000 characters.');
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(snippet.body))
    return t('settings.snippetEmpty', 'Write the text the snippet inserts.');
  if ([...snippet.description].length > 80 || /[\u0000-\u001f\u007f]/.test(snippet.description))
    return t('settings.snippetDescriptionLong', 'Keep the description to one line of up to 80 characters.');
  const name = snippet.name.toLowerCase();
  if (others.some(other => other.language === snippet.language && other.name.toLowerCase() === name))
    return t('settings.snippetTaken', 'You already have ;%@ for this kind of document.', snippet.name);
  if (others.length >= 200) return t('settings.snippetLimit', 'You can keep up to 200 snippets.');
  return '';
}

const languageName = (language: string) =>
  language === 'latex' ? t('settings.snippetLatex', 'LaTeX') : t('settings.snippetMarkdown', 'Markdown');

function save(value: EditorPreferences): void {
  if (!draft) return;
  const snippet: UserSnippet = {
    ...draft.snippet,
    name: draft.snippet.name.trim().replace(/^;/, ''),
    description: draft.snippet.description.trim(),
  };
  const list = value.snippets ?? [];
  const others = list.filter((_, index) => index !== draft!.index);
  const problem = snippetProblem(snippet, others);
  if (problem) {
    draft.error = problem;
    redraw();
    return;
  }
  const index = draft.index;
  draft = null;
  setPreference(next => {
    next.snippets = [...(next.snippets ?? [])];
    if (index === null) next.snippets.push(snippet);
    else next.snippets[index] = snippet;
  });
  redraw();
}

function form(value: EditorPreferences): HTMLElement {
  const current = draft!;
  const name = document.createElement('input');
  name.className = 'field text-input snippet-name';
  name.placeholder = 'table';
  name.value = current.snippet.name;
  name.spellcheck = false;
  name.setAttribute('aria-label', t('settings.snippetName', 'Name'));
  name.addEventListener('input', () => (current.snippet.name = name.value));
  const prefixed = document.createElement('label');
  prefixed.className = 'snippet-prefix';
  prefixed.append(';', name);
  const description = document.createElement('input');
  description.className = 'field text-input';
  description.placeholder = t('settings.snippetDescriptionPlaceholder', 'Shown in the list');
  description.value = current.snippet.description;
  description.maxLength = 80;
  description.addEventListener('input', () => (current.snippet.description = description.value));
  const body = document.createElement('textarea');
  body.className = 'field snippet-body';
  body.rows = 6;
  body.spellcheck = false;
  body.value = current.snippet.body;
  body.setAttribute('aria-label', t('settings.snippetText', 'Text'));
  body.addEventListener('input', () => (current.snippet.body = body.value));
  // Return saves from a one-line field and ⌘Return from the text, as a sheet's default
  // button would; Return that finishes an input method's word does not.
  for (const field of [name, description, body] as HTMLElement[])
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing && (event.metaKey || event.ctrlKey || field !== body)) {
        event.preventDefault();
        save(value);
      }
    });
  const rows = [
    row(t('settings.snippetName', 'Name'), prefixed, t('settings.snippetNameDetail', 'What you type after the ;')),
    row(
      t('settings.snippetEditor', 'Use in'),
      segmented<Language>(
        [
          ['markdown', languageName('markdown')],
          ['latex', languageName('latex')],
        ],
        current.snippet.language as Language,
        language => {
          current.snippet.language = language;
          redraw();
        },
      ),
    ),
    row(t('settings.snippetDescription', 'Description'), description),
    row(
      t('settings.snippetText', 'Text'),
      body,
      t('settings.snippetTextDetail', 'Write ${1:name} for a field that Tab moves to, and ${} where the cursor ends.'),
      true,
    ),
  ];
  if (current.error) {
    const error = document.createElement('p');
    error.className = 'setting-note snippet-error';
    error.setAttribute('role', 'alert');
    error.textContent = current.error;
    rows.push(row('', error));
  }
  const save_ = button(t('settings.snippetSave', 'Save'), () => save(value));
  save_.classList.add('primary');
  rows.push(
    row(
      '',
      buttons(
        button(t('settings.snippetCancel', 'Cancel'), () => {
          draft = null;
          redraw();
        }),
        save_,
      ),
    ),
  );
  if (focusName) {
    focusName = false;
    requestAnimationFrame(() => (name.isConnected ? name : body).focus());
  }
  return group(
    current.index === null
      ? t('settings.snippetCreating', 'New snippet')
      : t('settings.snippetEditing', 'Edit snippet'),
    rows,
  );
}

export function snippets(value: EditorPreferences): HTMLElement[] {
  const list = value.snippets ?? [];
  // A snippet edited in another window may have gone; its form then adds a new one.
  if (draft && draft.index !== null && draft.index >= list.length) draft.index = null;
  const rows = list.map((snippet, index) => {
    const edit = button(t('settings.snippetEdit', 'Edit'), () => {
      draft = { index, snippet: { ...snippet }, error: '' };
      focusName = true;
      redraw();
    });
    const remove = button(t('settings.snippetDelete', 'Delete'), () => {
      if (draft?.index === index) draft = null;
      else if (draft?.index !== null && draft && draft.index > index) draft.index--;
      setPreference(next => {
        next.snippets = (next.snippets ?? []).filter((_, at) => at !== index);
      });
    });
    const summary = [languageName(snippet.language), snippet.description || snippet.body.split('\n')[0]]
      .filter(Boolean)
      .join(' · ');
    return row(`;${snippet.name}`, buttons(edit, remove), summary);
  });
  if (!rows.length) rows.push(row(t('settings.snippetsNone', 'You haven’t made any snippets yet.'), null));
  rows.push(
    row(
      '',
      buttons(
        button(t('settings.snippetNew', 'New Snippet'), () => {
          newSnippet();
          redraw();
        }),
      ),
    ),
  );
  const groups = [
    group(
      t('settings.snippetsYours', 'Your snippets'),
      rows,
      t(
        'settings.snippetsFooter',
        'Type ; and the name, then press Tab. Yours are listed first, and one with the same name as a built-in snippet replaces it. New Snippet starts from the text you have selected.',
      ),
    ),
  ];
  if (draft) groups.unshift(form(value));
  return groups;
}
