import { Compartment, EditorSelection, EditorState } from '@codemirror/state';
import { history, undo, undoDepth } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { themeConfiguration } from './editor.ts';
import { applyThemeTokens, selectedTheme } from './catalog.ts';
import { MarkdownEditor } from '../engine/editor.ts';

type Rgba = [number, number, number, number];

/** A computed colour as channels from 0 to 1: `rgb()`/`rgba()`, or `color(srgb …)` from color-mix(). */
function parse(color: string): Rgba {
  const values = color.match(/[\d.]+/g)?.map(Number) ?? [];
  if (color.startsWith('color(')) return [values[0] ?? 0, values[1] ?? 0, values[2] ?? 0, values[3] ?? 1];
  if (values.length < 3) return [0, 0, 0, 0];
  return [values[0]! / 255, values[1]! / 255, values[2]! / 255, values[3] ?? 1];
}

const over = ([r, g, b, a]: Rgba, [br, bg, bb]: Rgba): Rgba => [
  r * a + br * (1 - a),
  g * a + bg * (1 - a),
  b * a + bb * (1 - a),
  1,
];

/** What an element's text is drawn on: its background and its ancestors', layered over the white page. */
function backdrop(element: Element): Rgba {
  const layers: Rgba[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) {
    const layer = parse(getComputedStyle(node).backgroundColor);
    if (layer[3] > 0) layers.push(layer);
    if (layer[3] >= 1) break;
  }
  return layers.reduceRight<Rgba>((below, layer) => over(layer, below), [1, 1, 1, 1]);
}

function contrast(a: string | Rgba, b: string | Rgba): number {
  const background = typeof b === 'string' ? over(parse(b), [1, 1, 1, 1]) : b;
  const foreground = over(typeof a === 'string' ? parse(a) : a, background);
  const luminance = (color: Rgba) => {
    const linear = color
      .slice(0, 3)
      .map(value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
  };
  const values = [luminance(foreground), luminance(background)].sort((x, y) => y - x);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

export async function verifyTheme(): Promise<{ passed: string[]; failed: string[] }> {
  const passed: string[] = [],
    failed: string[] = [];
  const check = (name: string, ok: boolean) => (ok ? passed : failed).push(`theme-${name}`);
  const mount = document.body.appendChild(document.createElement('section'));
  mount.style.cssText = 'position:fixed;inset:0;z-index:15';
  const actual = new MarkdownEditor(mount, '', () => {});
  check(
    'engine-initial-system-appearance',
    actual.view.state.facet(EditorView.darkTheme) === matchMedia('(prefers-color-scheme: dark)').matches,
  );
  actual.destroy();
  const appearance = new Compartment();
  const view = new EditorView({
    parent: mount,
    state: EditorState.create({
      doc: '# 标题\n正文',
      extensions: [history(), markdown(), appearance.of(themeConfiguration(false))],
    }),
  });
  const panel = view.dom.appendChild(document.createElement('section'));
  panel.className = 'cm-panel ot-search';
  const input = panel.appendChild(document.createElement('input'));
  input.className = 'ot-search-input';
  input.value = '查找';
  const button = panel.appendChild(document.createElement('button'));
  button.textContent = '下一项';
  try {
    view.dispatch({ changes: { from: view.state.doc.length, insert: '🙂' }, selection: EditorSelection.cursor(9) });
    const text = view.state.doc.toString(),
      selection = view.state.selection,
      depth = undoDepth(view.state);
    const colors: string[] = [];
    for (const dark of [false, true, false]) {
      // Apply the palette the way editorTheme() does in the product; older WebKit does not
      // refresh light-dark() fallbacks when only the colour scheme changes.
      applyThemeTokens(view.dom, selectedTheme(), dark);
      view.dispatch({ effects: appearance.reconfigure(themeConfiguration(dark)) });
      view.focus();
      // Computed style forces style resolution even in a hidden native fixture;
      // requestAnimationFrame may never fire for an off-screen WKWebView.
      const surface = getComputedStyle(view.dom),
        content = getComputedStyle(view.contentDOM);
      const heading = view.contentDOM.querySelector('.cm-line span');
      colors.push(content.caretColor);
      check(
        `${dark ? 'dark' : 'light'}-caret-and-text`,
        view.state.facet(EditorView.darkTheme) === dark &&
          contrast(content.caretColor, surface.backgroundColor) >= 4.5 &&
          contrast(content.color, surface.backgroundColor) >= 4.5,
      );
      check(
        `${dark ? 'dark' : 'light'}-heading-contrast`,
        !!heading && contrast(getComputedStyle(heading).color, surface.backgroundColor) >= 4.5,
      );
      check(
        `${dark ? 'dark' : 'light'}-panel-input-button-contrast`,
        [panel, input, button].every(element => {
          // Buttons transition their colors; an off-screen view never advances time,
          // so measure the state the transition ends in.
          for (const animation of element.getAnimations()) animation.finish();
          // Buttons are transparent on the panel; measure against what is drawn beneath.
          return contrast(getComputedStyle(element).color, backdrop(element)) >= 4.5;
        }),
      );
      check(
        `${dark ? 'dark' : 'light'}-preserves-edit-state`,
        view.state.doc.toString() === text && view.state.selection.eq(selection) && undoDepth(view.state) === depth,
      );
    }
    // A failure names the colours seen (light, dark, light) so a host's WebKit difference shows in the report.
    if (colors[0] !== colors[1] && colors[0] === colors[2]) check('appearance-changes-native-caret-color', true);
    else failed.push(`theme-appearance-changes-native-caret-color: ${colors.join(' | ')}`);
    check('undo-after-appearance-change', undo(view) && view.state.doc.toString() === '# 标题\n正文');
  } catch (error) {
    failed.push(`theme-exception: ${String(error)}`);
  } finally {
    view.destroy();
    mount.remove();
  }
  return { passed, failed };
}
