// Stroke icons drawn on a 24-unit grid; colour follows the surrounding text.
const paths = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  findText: '<circle cx="10.5" cy="10.5" r="6"/><path d="m19.5 19.5-4.7-4.7M7.8 9h5.4M7.8 12h3.6"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  outline: '<path d="M9 6.5h11M9 12h11M9 17.5h11"/><path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" stroke-width="2.4"/>',
  sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.5 4.5v15"/>',
  chevronRight: '<path d="m9.5 6 6 6-6 6"/>',
  chevronDown: '<path d="m6 9.5 6 6 6-6"/>',
  chevronLeft: '<path d="m14.5 6-6 6 6 6"/>',
  file: '<path d="M7 3.5h6.5l4 4v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z"/><path d="M13.5 3.5v4h4"/>',
  heading: '<path d="M6 5v14M18 5v14M6 12h12"/>',
  command: '<path d="m7 8 4 4-4 4M13 16h5"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.2M12 18.3v2.2M20.5 12h-2.2M5.7 12H3.5M18 6l-1.6 1.6M7.6 16.4 6 18M18 18l-1.6-1.6M7.6 7.6 6 6"/>',
  close: '<path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/>',
  library: '<path d="M5.5 4.5h3v15h-3zM10.5 4.5h3v15h-3z"/><path d="m15.6 5.3 2.9-.8 3.1 14.6-2.9.8z"/>',
  printer: '<path d="M7 9V4.5h10V9"/><rect x="4.5" y="9" width="15" height="7" rx="1.5"/><path d="M7.5 14h9v5.5h-9z"/>',
  check: '<path d="m5.5 12.5 4 4 9-9"/>',
  bookmark: '<path d="M7 4.5h10a.5.5 0 0 1 .5.5v14.5L12 16l-5.5 3.5V5a.5.5 0 0 1 .5-.5z"/>',
  play: '<path fill="currentColor" d="M8.5 6.2v11.6a.6.6 0 0 0 .9.5l9-5.8a.6.6 0 0 0 0-1l-9-5.8a.6.6 0 0 0-.9.5z"/>',
  locate: '<circle cx="12" cy="12" r="5.5"/><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3"/>',
  log: '<rect x="4.5" y="3.5" width="15" height="17" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  download: '<path d="M12 4.5v10M7.5 10.5 12 15l4.5-4.5M5.5 19.5h13"/>',
  panelRight: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/>',
  inspector:
    '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/><path d="M16.8 8.5h1.4M16.8 11.5h1.4M16.8 14.5h1.4"/>',
  sliders:
    '<path d="M4 7h9.5M18.5 7H20M4 17h3.5M12.5 17H20"/><circle cx="16" cy="7" r="2.5"/><circle cx="10" cy="17" r="2.5"/>',
  palette:
    '<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1 0 1.7-.7 1.7-1.6 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.8-1.7 1.7-1.7h2a4.1 4.1 0 0 0 4.1-4.1c0-4-3.8-7.2-8.5-7.2z"/><circle cx="7.5" cy="11.5" r=".9"/><circle cx="10" cy="7.5" r=".9"/><circle cx="14.8" cy="7.5" r=".9"/>',
  pen: '<path d="m15 5.5 3.5 3.5L8.5 19H5v-3.5z"/><path d="m12.5 8 3.5 3.5"/>',
  // Two cards, one behind the other.
  cards:
    '<rect x="3.5" y="7.5" width="13" height="10" rx="1.5"/><path d="M7.5 7.5v-1a1.5 1.5 0 0 1 1.5-1.5h10a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-2.5"/>',
  text: '<path d="M4.5 7.5v-2h10v2M9.5 5.5v13M7.5 18.5h4M17.5 10v8.5M15.5 10h4M15.5 18.5h4"/>',
  braces:
    '<path d="M9 4.5c-2 0-2.5 1-2.5 2.5v2.5c0 1.2-.8 2-2 2.5 1.2.5 2 1.3 2 2.5V17c0 1.5.5 2.5 2.5 2.5M15 4.5c2 0 2.5 1 2.5 2.5v2.5c0 1.2.8 2 2 2.5-1.2.5-2 1.3-2 2.5V17c0 1.5-.5 2.5-2.5 2.5"/>',
  sigma: '<path d="M17.5 7V4.5h-11l6 7.5-6 7.5h11V17"/>',
};
export type IconName = keyof typeof paths;

/** The icon of a file in a list, by what kind of document it is. */
export function fileIcon(name: string): IconName {
  if (/\.(tex|ltx|sty|cls)$/i.test(name)) return 'sigma';
  if (/\.bib$/i.test(name)) return 'library';
  return 'file';
}

export function icon(name: IconName, size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}
