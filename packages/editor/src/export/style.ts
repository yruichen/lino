import type { ExportPresentation } from './html.ts';
import type { EditorPreferences } from '@lino/protocol/generated/EditorPreferences';
import { bodyFont, defaultReadingWidth, selectedTheme } from '../themes/catalog.ts';
// The editor's callout colours (styles/editor.css), light then dark.
const calloutColors = {
  note: ['#0969da', '#58a6ff'],
  tip: ['#1a7f37', '#3fb950'],
  important: ['#8250df', '#ab7df8'],
  warning: ['#9a6700', '#d29922'],
  caution: ['#cf222e', '#f85149'],
} as const;
function calloutStyle(dark: boolean, text: string): string {
  let css = `blockquote.callout{color:${text};padding:.5em 16px;border-radius:0 6px 6px 0;break-inside:avoid}blockquote.callout>:last-child{margin-bottom:0}.callout-title{margin:0 0 .35em;font-weight:600}`;
  for (const [kind, colors] of Object.entries(calloutColors)) {
    const color = colors[dark ? 1 : 0];
    css += `.callout-${kind}{border-left-color:${color};background:color-mix(in srgb,${color} 7%,transparent)}.callout-${kind} .callout-title{color:${color}}`;
  }
  return css;
}
export function exportStyle(p: EditorPreferences, presentation: ExportPresentation = {}, background = ''): string {
  const theme = selectedTheme(p),
    palette = p.theme === 'dark' ? theme.dark : theme.light,
    c = palette.colors;
  const size = presentation.fontSize ?? (p.use_theme_font_size ? theme.font_size : p.font_size),
    height = p.use_theme_line_height ? theme.line_height : p.line_height;
  const width = presentation.contentWidth ?? (p.content_width === 'fixed' ? p.page_width : defaultReadingWidth(theme));
  const maxWidth = typeof width === 'number' ? `${width}px` : width;
  const padding = presentation.padding ?? 32;
  if (background && !/^data:image\/[a-z\d.+-]+;base64,[a-z\d+/=]+$/i.test(background))
    throw new Error('Invalid export backdrop');
  return `:root{color-scheme:${p.theme === 'dark' ? 'dark' : 'light'};background:${c.bg}}body{margin:0;background:${c.bg};color:${c.text};font-family:${bodyFont(p)};font-size:${size}px;line-height:${height / 100};-webkit-print-color-adjust:exact;print-color-adjust:exact}article{display:flow-root;position:relative;z-index:1;box-sizing:border-box;background:${background ? 'transparent' : c.bg};min-height:100vh;box-decoration-break:clone;-webkit-box-decoration-break:clone;max-width:${maxWidth};margin:auto;padding:32px ${padding}px;overflow-wrap:break-word}h1{font-size:2em}h2{font-size:1.55em}h3{font-size:1.3em}h4{font-size:1.15em}h5{font-size:1.05em}h6{font-size:1em}h1,h2,h3,h4,h5,h6{color:${c.heading};line-height:inherit;break-after:avoid}a{color:${c.link}}.export-paper{position:fixed;inset:0;background:${c.bg}}.export-backdrop{position:fixed;inset:0;opacity:${p.background_opacity / 100}}.export-backdrop img{position:absolute;inset:0;width:100%;height:100%;max-width:none;object-fit:cover}.export-image{display:flex;flex-direction:column;align-items:center;margin:16px 0 24px}.export-image img{border-radius:8px;box-shadow:0 2px 5px ${p.theme === 'dark' ? '#0006' : '#0003'},0 12px 28px ${p.theme === 'dark' ? '#0008' : '#0003'}}.image-caption{color:${c.muted};font-size:.85em;margin-top:10px;text-align:center}.image-caption:empty{display:none}.export-diagram{display:flex;justify-content:safe center;padding:18px;background:${c.surface};border-radius:10px}img,svg{max-width:100%;height:auto}pre{padding:8px 12px;border:1px solid ${c.border};border-radius:10px;font:14px/1.7 ui-monospace,SFMono-Regular,Menlo,monospace;background:${c.code};overflow:auto;white-space:pre}pre.wrap{white-space:pre-wrap}pre code{font:inherit}code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em}blockquote{border-left:3px solid ${c.border};margin-left:0;padding-left:20px;color:${c.quote}}${calloutStyle(p.theme === 'dark', c.text)}.export-table-scroll{max-width:100%;overflow-x:auto}table{border-collapse:collapse;max-width:100%}td,th{overflow-wrap:anywhere}caption{text-align:left;font-size:.85em;color:${c.muted};padding:.5em 0}td,th{border:1px solid ${c.border};padding:6px 12px}th{background:${c.surface}}mark{background:${c.match}}ins.critic{text-decoration:underline;text-decoration-color:#2e9b5c;background:#2e9b5c1f}del.critic{text-decoration-color:#d4483b;background:#d4483b1a}.critic-comment{color:${c.muted};font-size:.85em;font-style:italic;background:${c.surface};border-radius:4px;padding:0 .35em;margin:0 .15em}input[type=checkbox]{margin-right:.6em}.tok-keyword{color:${c.keyword}}.tok-string{color:${c.string}}.tok-number{color:${c.number}}.tok-comment{color:${c.muted}}.contents ul{list-style:none;padding-left:0}.contents .level-2{padding-left:1em}.contents .level-3{padding-left:2em}.contents .level-4{padding-left:3em}.footnotes{font-size:.9em}.references{list-style:none;padding-left:0}.references li{padding-left:2em;text-indent:-2em;margin:.35em 0}.citation{color:inherit;text-decoration:none}.cross-reference{color:inherit;text-decoration:none}.figure-number,.table-number{font-weight:600}.export-equation{position:relative}.equation-number{position:absolute;right:0;top:50%;transform:translateY(-50%)}@media print{.export-table-scroll{overflow:visible}body{background:transparent}.export-paper{display:none}.export-backdrop{display:none}article{max-width:100%;padding:0;background:transparent}pre{white-space:pre-wrap;overflow:visible}thead{display:table-header-group}tr,img,svg{break-inside:avoid}}`;
}
