// The Updates page: the installed version, where updating stands with the one action that
// moves it on, and the update preferences. The host checks, downloads and installs; the
// page draws its status and sends what the reader chose.
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import type { UpdateStatus } from '@lino/protocol/generated/UpdateStatus';
import { textButton as button } from '../controls.ts';
import { post, state } from '../state.ts';
import { t } from '../i18n.ts';
import { group, row, set, switchRow } from './controls.ts';

const action = (name: 'check' | 'restart' | 'release') => post({ kind: 'updates', action: name });

/** Why a newer version has to be downloaded by hand. */
function manualReason(status: UpdateStatus): string {
  switch (status.manual) {
    case 'development':
      return t(
        'updates.manualDevelopment',
        'This is a development build, which never replaces itself. Download the new version from its release page.',
      );
    case 'translocated':
      return t(
        'updates.manualTranslocated',
        'Move Lino to the Applications folder to update it from here. Until then, download the new version from its release page.',
      );
    case 'read_only':
      return t(
        'updates.manualReadOnly',
        'Lino can’t replace itself where it is installed. Download the new version from its release page.',
      );
    default:
      return t('updates.manualUnsupported', 'Download the new version from its release page.');
  }
}

function failureText(status: UpdateStatus): string {
  switch (status.failure) {
    case 'rate_limited':
      return t('updates.rateLimited', 'The update service is busy. Please try again later.');
    case 'http':
      return t('updates.httpError', 'GitHub returned an error (%ld). Please try again.', status.http_status ?? 0);
    case 'invalid_response':
      return t('updates.invalidResponse', 'The release information could not be read. Please try again later.');
    case 'corrupt':
      return t(
        'updates.corrupt',
        'The download did not match its published checksum, so it was discarded. Please try again.',
      );
    case 'unverified':
      return t('updates.unverified', 'The downloaded app could not be verified, so it was discarded.');
    case 'disk':
      return t(
        'updates.disk',
        'The update could not be saved on this Mac. Check that there is free space and try again.',
      );
    default:
      return t('updates.networkError', 'Could not check for updates. Check your connection and try again.');
  }
}

function lastChecked(status: UpdateStatus): string | null {
  if (!status.last_checked) return null;
  const when = new Date(status.last_checked * 1000).toLocaleString(document.documentElement.lang || undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return t('updates.lastChecked', 'Last checked: %@', when);
}

/** The status sentence and the buttons that go with it. */
function describe(status: UpdateStatus): { lines: string[]; controls: HTMLElement[] } {
  const version = status.version ?? '';
  const notes = () => button(t('updates.releaseNotes', 'Release Notes'), () => action('release'));
  const check = (label = t('updates.checkNow', 'Check Now')) => button(label, () => action('check'));
  switch (status.phase) {
    case 'checking': {
      const busy = check();
      busy.setAttribute('disabled', '');
      return { lines: [t('updates.checking', 'Checking for updates…')], controls: [busy] };
    }
    case 'current':
      return {
        lines: [t('updates.current', 'You are up to date.'), lastChecked(status) ?? ''],
        controls: [check()],
      };
    case 'available':
      return {
        lines: [t('updates.available', 'A new version is available: %@', version), manualReason(status)],
        controls: [button(t('updates.viewRelease', 'View Release & Download'), () => action('release'))],
      };
    case 'downloading': {
      const percent = status.progress === null ? '' : ` ${Math.floor(status.progress * 100)}%`;
      return {
        lines: [t('updates.downloading', 'Downloading version %@…', version) + percent],
        controls: [notes()],
      };
    }
    case 'ready':
      return {
        lines: [
          t(
            'updates.readyToInstall',
            'Version %@ is ready. It installs the next time Lino quits, or restart now.',
            version,
          ),
        ],
        controls: [notes(), button(t('updates.restart', 'Restart to Update'), () => action('restart'))],
      };
    case 'failed':
      return {
        lines: [failureText(status), lastChecked(status) ?? ''],
        controls: [check(t('updates.tryAgain', 'Try Again'))],
      };
    default:
      return {
        lines: [lastChecked(status) ?? t('updates.ready', 'Ready to check for updates.')],
        controls: [check()],
      };
  }
}

function statusRow(status: UpdateStatus): HTMLElement {
  const { lines, controls } = describe(status);
  const controlBox = document.createElement('div');
  controlBox.className = 'update-actions';
  controlBox.append(...controls);
  const element = row(t('updates.currentVersion', 'Installed version: %@', status.current), controlBox);
  element.classList.add('update-status');
  const text = element.querySelector('.setting-text')!;
  for (const line of lines.filter(Boolean)) {
    const note = document.createElement('p');
    note.className = 'setting-note';
    note.textContent = line;
    text.append(note);
  }
  if (status.phase === 'downloading') {
    const bar = document.createElement('div');
    bar.className = 'update-progress';
    bar.setAttribute('role', 'progressbar');
    const fill = document.createElement('span');
    if (status.progress === null) bar.classList.add('indeterminate');
    else {
      bar.setAttribute('aria-valuenow', String(Math.floor(status.progress * 100)));
      fill.style.width = `${Math.max(2, status.progress * 100)}%`;
    }
    bar.append(fill);
    text.append(bar);
  }
  return element;
}

export function updates(value: EditorPreferences): HTMLElement[] {
  const status = state.updates;
  return [
    group(t('updates.version', 'Lino version'), status ? [statusRow(status)] : []),
    group(
      t('updates.preferences', 'Update preferences'),
      [
        switchRow(
          t('updates.automatic', 'Automatically check for updates'),
          value.automatic_update_checks,
          checked => set('automatic_update_checks', checked),
          t(
            'updates.preferencesDetail',
            'Lino checks at most once a day while you use it. A new version downloads in the background and installs the next time Lino quits.',
          ),
        ),
        switchRow(
          t('updates.includeBeta', 'Include Beta and prerelease versions'),
          value.include_prerelease_updates,
          checked => set('include_prerelease_updates', checked),
        ),
      ],
      t(
        'updates.source',
        'Checks use Lino’s public website. No GitHub account is needed. Downloads are hosted on GitHub Releases.',
      ),
    ),
  ];
}
