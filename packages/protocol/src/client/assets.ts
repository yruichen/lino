import type { EditorHostEvent } from './editor-host.ts';
export type AssetOperation =
  | 'import-image-path'
  | 'import-file'
  | 'paste-image'
  | 'reveal-image'
  | 'copy-image'
  | 'save-svg'
  | 'open-link'
  | 'open-note'
  | 'list-notes'
  | 'copy-save-images';
  | 'copy-save-images'
  | 'list-versions'
  | 'read-version';
  | 'copy-save-images'
  | 'list-citations';
export interface AssetPort {
  request(operation: AssetOperation, payload?: string): Promise<string | null>;
  imageURL(source: string, fresh?: boolean): string;
}
export function absoluteImageSource(source: string): boolean {
  return (source.startsWith('/') && !source.startsWith('//')) || /^[A-Za-z]:[/\\]/.test(source);
}
export class AssetError extends Error {
  readonly code: 'closed' | 'busy' | 'limit' | 'timeout';
  readonly diagnostic: string;
  constructor(code: 'closed' | 'busy' | 'limit' | 'timeout', diagnostic: string) {
    super(diagnostic);
    this.code = code;
    this.diagnostic = diagnostic;
  }
}
export class AssetLocationError extends Error {
  constructor() {
    super('Save or open a document file before loading relative images');
  }
}
export class AssetsClient implements AssetPort {
  private next = 0;
  private context = 0;
  private fileRef: string | null = null;
  private sessionId: string | null = null;
  private readonly namespace = Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16)).join(
    '-',
  );
  private destroyed = false;
  private readonly pending = new Map<
    string,
    { resolve(value: string | null): void; reject(error: Error): void; timer?: ReturnType<typeof setTimeout> }
  >();
  private readonly send: (event: EditorHostEvent) => void;
  constructor(send: (event: EditorHostEvent) => void) {
    this.send = send;
  }
  invalidate(): void {
    this.context++;
  }
  setDocument(sessionId: string | null, fileRef: string | null): void {
    if (this.sessionId !== sessionId || this.fileRef !== fileRef) {
      this.sessionId = sessionId;
      this.fileRef = fileRef;
      this.invalidate();
    }
  }
  imageURL(source: string, fresh = false): string {
    if (this.sessionId === null || (this.fileRef === null && !absoluteImageSource(source)))
      throw new AssetLocationError();
    if (fresh) this.invalidate();
    return `ot-image://local/image?view=${this.namespace}&context=${this.context}&session=${this.sessionId ?? ''}&file=${this.fileRef ?? ''}&source=${encodeURIComponent(source)}`;
  }
  request(operation: AssetOperation, payload = ''): Promise<string | null> {
    if (this.destroyed) return Promise.reject(new AssetError('closed', 'Resource connection closed'));
    if (this.pending.size) return Promise.reject(new AssetError('busy', 'A resource operation is already in progress'));
    if (new TextEncoder().encode(payload).byteLength > 4 * 1024 * 1024)
      return Promise.reject(new AssetError('limit', 'Resource payload exceeds the limit'));
    const requestId = String(++this.next);
    return new Promise((resolve, reject) => {
      // Interactive file panels have user-controlled duration. Only bounded
      // noninteractive I/O has a transport deadline; teardown always rejects.
      const timer =
        operation === 'import-file' || operation === 'paste-image' || operation === 'save-svg'
          ? undefined
          : setTimeout(() => {
              const request = this.pending.get(requestId);
              this.pending.delete(requestId);
              request?.reject(
                new AssetError('timeout', 'Resource operation timed out; a written resource may still exist'),
              );
            }, 120_000);
      this.pending.set(requestId, { resolve, reject, timer });
      try {
        this.send({
          kind: 'asset-operation',
          requestId,
          operation,
          payload,
          sessionId: this.sessionId,
          fileRef: this.fileRef,
        });
      } catch (error) {
        this.receive(requestId, null, String(error));
      }
    });
  }
  receive(id: string, value: string | null, error: string | null): boolean {
    const pending = this.pending.get(id);
    if (!pending) return false;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (error !== null) pending.reject(new Error(error));
    else pending.resolve(value);
    return true;
  }
  destroy(): void {
    this.destroyed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new AssetError('closed', 'Resource connection closed'));
    }
    this.pending.clear();
  }
}
