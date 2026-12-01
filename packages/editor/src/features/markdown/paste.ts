const safeURL = (url: string): boolean =>
  !/^[\s\u0000-\u001f]*\/\//.test(url) && (!/^[a-z][a-z\d+.-]*:/i.test(url) || /^(?:https?:|mailto:)/i.test(url));
const destination = (url: string): string => url.replace(/[()\\]/g, '\\$&').replace(/ /g, '%20');

const blockTags = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);
const droppedTags = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'form',
  'template',
  'noscript',
  'meta',
  'link',
  'title',
]);
const tagOf = (node: Element): string => node.tagName.toLowerCase();
const dropped = (node: Node): boolean => node instanceof Element && droppedTags.has(tagOf(node));
// Code editors (VS Code, browsers' code views) copy lines as styled divs rather than <pre>.
const preformatted = (node: Element): boolean =>
  tagOf(node) === 'pre' ||
  /white-space\s*:\s*(?:pre|pre-wrap|break-spaces)\s*(?:[;!]|$)/i.test(node.getAttribute('style') ?? '');
// An inline wrapper around blocks (Google Docs wraps a whole copy in <b>) is a transparent container.
const blockCache = new WeakMap<Element, boolean>();
function blockLike(node: Node): node is Element {
  if (!(node instanceof Element)) return false;
  let value = blockCache.get(node);
  if (value === undefined) {
    value = blockTags.has(tagOf(node)) || preformatted(node) || Array.from(node.children).some(blockLike);
    blockCache.set(node, value);
  }
  return value;
}

const wordCharacter = (char: string | undefined): boolean => char !== undefined && /[\p{L}\p{N}]/u.test(char);
// Escape only characters that would otherwise start Markdown syntax, so ordinary
// prose such as "v1.2-beta" or "file_name.txt" is pasted unchanged.
function escapeText(value: string): string {
  return value.replace(/[\\`*_[\]~<]/g, (char, offset: number) => {
    const next = value[offset + 1];
    switch (char) {
      case '\\':
        return next === undefined || /[!-/:-@[-`{-~]/.test(next) ? '\\\\' : char;
      case '_':
        return wordCharacter(value[offset - 1]) && wordCharacter(next) ? char : '\\_';
      case '~':
        return next === '~' || value[offset - 1] === '~' ? '\\~' : char;
      case '<':
        return next !== undefined && /[A-Za-z/!?]/.test(next) ? '\\<' : char;
      default:
        return '\\' + char;
    }
  });
}
function escapeLineStart(line: string): string {
  if (/^(?:-[ \t]*){3,}$|^=+[ \t]*$/.test(line)) return '\\' + line;
  return line
    .replace(/^(?:#{1,6}(?=[ \t]|$)|[-+](?=[ \t]|$)|>)/, '\\$&')
    .replace(/^(\d{1,9})([.)])(?=[ \t]|$)/, '$1\\$2');
}
// Keep surrounding spaces outside emphasis markers; empty emphasis is dropped.
function wrap(content: string, marker: string): string {
  const [, before, body, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(content)!;
  return body ? `${before}${marker}${body}${marker}${after}` : content;
}
function codeSpan(text: string): string {
  const value = text.replace(/\r?\n/g, ' ');
  if (!value) return '';
  const fence = '`'.repeat(Math.max(0, ...Array.from(value.matchAll(/`+/g), match => match[0].length)) + 1);
  const pad = value.startsWith('`') || value.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${value}${pad}${fence}`;
}

function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeText((node.nodeValue ?? '').replace(/[ \t\r\n\f]+/g, ' '));
  if (!(node instanceof Element) || dropped(node)) return '';
  const tag = tagOf(node);
  if (tag === 'br') return '\n';
  if (tag === 'code' || tag === 'kbd' || tag === 'samp') return codeSpan(node.textContent ?? '');
  if (tag === 'img') {
    const src = node.getAttribute('src') ?? '',
      alt = escapeText(node.getAttribute('alt') ?? '');
    return /^https?:/i.test(src) && safeURL(src) ? `![${alt}](${destination(src)})` : alt;
  }
  const content = Array.from(node.childNodes).map(inline).join('');
  switch (tag) {
    case 'strong':
      return wrap(content, '**');
    case 'b':
      return /font-weight\s*:\s*(?:normal|[1-4]00)\b/i.test(node.getAttribute('style') ?? '')
        ? content
        : wrap(content, '**');
    case 'em':
    case 'i':
      return wrap(content, '*');
    case 'del':
    case 's':
    case 'strike':
      return wrap(content, '~~');
    case 'a': {
      const href = node.getAttribute('href') ?? '';
      return safeURL(href) && content.trim() ? `[${content.trim()}](${destination(href)})` : content;
    }
    default:
      return content;
  }
}
function paragraph(nodes: readonly Node[]): string {
  return nodes
    .map(inline)
    .join('')
    .split('\n')
    .map(line => escapeLineStart(line.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
function blocks(nodes: Iterable<Node>): string {
  const output: string[] = [];
  let run: Node[] = [];
  const flush = () => {
    const text = paragraph(run);
    if (text) output.push(text);
    run = [];
  };
  for (const node of nodes) {
    if (dropped(node)) continue;
    if (blockLike(node)) {
      flush();
      const text = block(node);
      if (text) output.push(text);
    } else run.push(node);
  }
  flush();
  return output.join('\n\n');
}

function preText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? '';
  if (!(node instanceof Element) || dropped(node)) return '';
  if (tagOf(node) === 'br') return '\n';
  const text = Array.from(node.childNodes).map(preText).join('');
  return blockTags.has(tagOf(node)) && text && !text.endsWith('\n') ? text + '\n' : text;
}
const preformattedText = (node: Element): string =>
  Array.from(node.childNodes).map(preText).join('').replace(/\r\n?/g, '\n').replace(/\n$/, '');
function fence(text: string): string {
  const marker = '`'.repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), match => match[0].length + 1)));
  return `${marker}\n${text}\n${marker}`;
}
const indentRest = (text: string, pad: string): string =>
  text
    .split('\n')
    .map((line, index) => (index && line ? pad + line : line))
    .join('\n');
function list(node: Element): string {
  const start = Number.parseInt(node.getAttribute('start') ?? '', 10);
  let index = Number.isInteger(start) && start >= 0 ? start : 1;
  return Array.from(node.children)
    .filter(child => tagOf(child) === 'li')
    .map(item => {
      const marker = tagOf(node) === 'ol' ? `${index++}.` : '-',
        pad = ' '.repeat(marker.length + 1);
      const own: Node[] = [],
        nested: string[] = [];
      for (const child of item.childNodes) {
        if (child instanceof Element && (tagOf(child) === 'ul' || tagOf(child) === 'ol')) nested.push(list(child));
        else own.push(child);
      }
      const body = indentRest(blocks(own), pad);
      return [`${marker} ${body}`.trimEnd(), ...nested.filter(Boolean).map(text => pad + indentRest(text, pad))].join(
        '\n',
      );
    })
    .join('\n');
}
function table(node: Element): string {
  const rows = Array.from(node.querySelectorAll('tr'))
    .filter(row => row.closest('table') === node)
    .map(row =>
      Array.from(row.children)
        .filter(cell => tagOf(cell) === 'td' || tagOf(cell) === 'th')
        .map(cell => blocks(cell.childNodes).replace(/\n+/g, '<br>').replace(/\|/g, '\\|')),
    );
  const columns = Math.max(0, ...rows.map(row => row.length));
  if (!columns) return '';
  const line = (cells: string[]) =>
    `| ${Array.from({ length: columns }, (_, column) => cells[column] ?? '').join(' | ')} |`;
  return [line(rows[0]), line(Array(columns).fill('---')), ...rows.slice(1).map(line)].join('\n');
}
function block(node: Element): string {
  const tag = tagOf(node);
  if (preformatted(node)) return fence(preformattedText(node));
  if (/^h[1-6]$/.test(tag)) {
    const text = Array.from(node.childNodes).map(inline).join('').replace(/\s+/g, ' ').trim();
    return text ? `${'#'.repeat(Number(tag[1]))} ${text}` : '';
  }
  if (tag === 'hr') return '---';
  if (tag === 'ul' || tag === 'ol') return list(node);
  if (tag === 'table') return table(node);
  if (tag === 'blockquote')
    return blocks(node.childNodes)
      .split('\n')
      .map(line => (line ? `> ${line}` : '>'))
      .join('\n');
  return blocks(node.childNodes);
}

/** Convert common rich-text clipboard markup to Markdown without executing it. */
export function htmlToMarkdown(source: string): string | undefined {
  if (!source.trim() || typeof document === 'undefined') return undefined;
  const Parser = document.defaultView?.DOMParser;
  if (!Parser) return undefined;
  const body = new Parser().parseFromString(source, 'text/html').body;
  const content = Array.from(body.childNodes).filter(
    node =>
      !dropped(node) && (node instanceof Element || (node.nodeType === Node.TEXT_NODE && !!node.nodeValue?.trim())),
  );
  // A single copied line from a code editor is ordinary text, not a code block.
  if (
    content.length === 1 &&
    content[0] instanceof Element &&
    preformatted(content[0]) &&
    !preformattedText(content[0]).includes('\n')
  )
    return undefined;
  return blocks(body.childNodes).trim() || undefined;
}

/** Whether rich clipboard markup carries text, rather than only an image reference. */
export function htmlHasText(source: string): boolean {
  if (!source.trim() || typeof document === 'undefined') return false;
  const Parser = document.defaultView?.DOMParser;
  return !!Parser && !!new Parser().parseFromString(source, 'text/html').body.textContent?.trim();
}
