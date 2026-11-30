import { TransportError } from '../client/documents.ts';
import type { EditorHostEvent } from '../client/editor-host.ts';
type HostWindow = Window & {
  __linoViewGeneration?: number;
  webkit?: {
    messageHandlers?: { editor?: { postMessage: (event: EditorHostEvent & { viewGeneration?: number }) => void } };
  };
  // The cross-platform Rust shell (wry) exposes one string channel on every platform.
  ipc?: { postMessage: (message: string) => void };
};

// The only frontend modules allowed to touch the platform message handlers.
export function notifyHost(event: EditorHostEvent): void {
  const host = window as HostWindow;
  const message = { ...event, viewGeneration: host.__linoViewGeneration };
  const handler = host.webkit?.messageHandlers?.editor;
  if (handler) handler.postMessage(message);
  else if (host.ipc) {
    host.ipc.postMessage(JSON.stringify(message));
    // The Rust shell draws its window chrome in this same page; it observes editor events here.
    if (event.kind !== 'rpc') window.dispatchEvent(new CustomEvent(hostEventName, { detail: event }));
  } else if (event.kind === 'rpc') throw new TransportError('Open the editor in the Lino application.');
}
export const hostEventName = 'lino:host-event';
export function hostGeneration(): number | undefined {
  return (window as HostWindow).__linoViewGeneration;
}
/** Window chrome sharing the editor's page posts on its own channel, apart from editor events. */
export function postToShell(message: { kind: string } & Record<string, unknown>): void {
  (window as HostWindow).ipc?.postMessage(JSON.stringify({ ...message, channel: 'shell' }));
}
