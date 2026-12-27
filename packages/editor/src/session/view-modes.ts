/** Each file's last view, Document (or rich) or Source, so a file opens again as the writer left it. */
export type ViewMode = 'visual' | 'source';

const key = 'editor.viewModes';
/** The files remembered; the ones left longest ago are forgotten first. */
const limit = 500;

function read(): Record<string, ViewMode> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    return value && typeof value === 'object' ? (value as Record<string, ViewMode>) : {};
  } catch {
    return {};
  }
}

/** A TeX file never opened before opens as the last one was left: someone writing in
 * the Document view goes on in it from chapter to chapter. (A note shown as its source
 * once doesn't make every new note open as source.) */
function kindOf(file: string): string | undefined {
  return /\.tex$/i.test(file) ? '*.tex' : undefined;
}

function valid(mode: unknown): ViewMode | undefined {
  return mode === 'visual' || mode === 'source' ? mode : undefined;
}

export function rememberedViewMode(file: string | null | undefined): ViewMode | undefined {
  if (!file) return undefined;
  const modes = read();
  const kind = kindOf(file);
  return valid(modes[file]) ?? (kind ? valid(modes[kind]) : undefined);
}

export function rememberViewMode(file: string | null | undefined, mode: ViewMode): void {
  if (!file) return;
  const modes = read();
  const kind = kindOf(file);
  if (modes[file] === mode && (!kind || modes[kind] === mode)) return;
  for (const name of kind ? [file, kind] : [file]) {
    delete modes[name];
    modes[name] = mode;
  }
  const files = Object.keys(modes);
  for (const old of files.slice(0, Math.max(0, files.length - limit))) delete modes[old];
  try {
    localStorage.setItem(key, JSON.stringify(modes));
  } catch {
    /* storage may be unavailable; the view is then this launch's only */
  }
}
