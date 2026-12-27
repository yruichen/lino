// Text that LaTeX commands print, shared by the Document view's inline text and its tables.

// siunitx: \si{\kilo\metre\per\second} reads as km s⁻¹, its default way of writing units.
const PREFIXES: Record<string, string> = {
  giga: 'G',
  mega: 'M',
  kilo: 'k',
  centi: 'c',
  milli: 'm',
  micro: 'µ',
  nano: 'n',
  pico: 'p',
};
const UNITS: Record<string, string> = {
  metre: 'm',
  meter: 'm',
  second: 's',
  gram: 'g',
  kilogram: 'kg',
  kelvin: 'K',
  ampere: 'A',
  mole: 'mol',
  candela: 'cd',
  hertz: 'Hz',
  newton: 'N',
  pascal: 'Pa',
  joule: 'J',
  watt: 'W',
  volt: 'V',
  ohm: 'Ω',
  coulomb: 'C',
  celsius: '°C',
  degreeCelsius: '°C',
  degree: '°',
  percent: '%',
  litre: 'L',
  liter: 'L',
  minute: 'min',
  hour: 'h',
  day: 'd',
  electronvolt: 'eV',
  byte: 'B',
  bit: 'bit',
};
const POWERS: Record<string, number> = { squared: 2, cubed: 3 };

/** A siunitx unit argument as it prints, or null when it holds something not known here. */
export function unitText(argument: string): string | null {
  if (!argument.includes('\\')) return argument.trim() || null;
  const units: { symbol: string; power: number }[] = [];
  let prefix = '';
  let per = false;
  for (const [, name, rest] of argument.matchAll(/\\([A-Za-z]+)|([^\\]+)/g)) {
    const last = units[units.length - 1];
    if (rest !== undefined) {
      if (rest.trim()) return null;
    } else if (name in PREFIXES) prefix += PREFIXES[name];
    else if (name === 'per') per = true;
    else if (name in POWERS && last) last.power *= POWERS[name];
    else if (name in UNITS) {
      units.push({ symbol: prefix + UNITS[name], power: per ? -1 : 1 });
      prefix = '';
      per = false;
    } else return null;
  }
  if (!units.length || prefix || per) return null;
  return units.map(unit => unit.symbol + (unit.power === 1 ? '' : superscript(unit.power))).join('\u2009');
}

function superscript(power: number): string {
  const digits = '⁰¹²³⁴⁵⁶⁷⁸⁹';
  return (power < 0 ? '⁻' : '') + [...String(Math.abs(power))].map(digit => digits[Number(digit)]).join('');
}
// Commands that print a word or a sign, like \LaTeX and \ldots, read as what they print.
export const WORDS: Record<string, string> = {
  TeX: 'TeX',
  LaTeX: 'LaTeX',
  LaTeXe: 'LaTeX2ε',
  BibTeX: 'BibTeX',
  ldots: '…',
  dots: '…',
  textellipsis: '…',
  S: '§',
  P: '¶',
  copyright: '©',
  textregistered: '®',
  texttrademark: '™',
  textdegree: '°',
};

/** A siunitx number as it prints, so \num{1e-3} reads 1 × 10⁻³; null when it is not a plain number. */
export function numberText(value: string): string | null {
  const match = /^([-+]?[\d.,]+)(?:\s*[eE]\s*([-+]?\d+))?$/.exec(value.trim());
  if (!match) return null;
  const [, mantissa, exponent] = match;
  const sign = mantissa.startsWith('-') ? '−' + mantissa.slice(1) : mantissa;
  return exponent === undefined ? sign : `${sign} × 10${superscript(Number(exponent))}`;
}

/** A formula with its siunitx commands written as the typesetter can draw them: KaTeX
 * knows none of \num, \si, \unit, \SI or \qty. A command it can't read stays as it is. */
export function siunitxMath(tex: string): string {
  if (!/\\(?:num|si|unit|SI|qty)\b/.test(tex)) return tex;
  let out = '';
  let index = 0;
  const pattern = /\\(num|si|unit|SI|qty)(?![A-Za-z])\s*(?:\[[^\]\n]*\]\s*)?\{/g;
  for (let match = pattern.exec(tex); match; match = pattern.exec(tex)) {
    const command = match[1];
    const open = match.index + match[0].length - 1;
    const close = braceClose(tex, open);
    if (close === -1) break;
    const first = tex.slice(open + 1, close);
    let end = close + 1;
    let drawn: string | null = null;
    if (command === 'num') drawn = numberMath(first);
    else if (command === 'si' || command === 'unit') drawn = unitMath(first);
    else {
      const second = /^\s*(?:\[[^\]\n]*\]\s*)?\{/.exec(tex.slice(end));
      const secondOpen = second ? end + second[0].length - 1 : -1;
      const secondClose = secondOpen === -1 ? -1 : braceClose(tex, secondOpen);
      const number = numberMath(first);
      const unit = secondClose === -1 ? null : unitMath(tex.slice(secondOpen + 1, secondClose));
      if (number !== null && unit !== null) {
        drawn = `${number}\\,${unit}`;
        end = secondClose + 1;
      }
    }
    if (drawn === null) continue;
    out += tex.slice(index, match.index) + `{${drawn}}`;
    index = end;
    pattern.lastIndex = end;
  }
  return out + tex.slice(index);
}

function numberMath(value: string): string | null {
  const match = /^([-+]?[\d.,]+)(?:\s*[eE]\s*([-+]?\d+))?$/.exec(value.trim());
  if (!match) return null;
  return match[2] === undefined ? match[1] : `${match[1]}\\times 10^{${match[2]}}`;
}

function unitMath(value: string): string | null {
  const text = unitText(value);
  return text === null ? null : `\\text{${text.replace(/[\\{}$&#^_%~]/g, '')}}`;
}

function braceClose(source: string, open: number): number {
  let depth = 0;
  for (let index = open; index < source.length; index++) {
    const char = source[index];
    if (char === '\\') index++;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return index;
  }
  return -1;
}
