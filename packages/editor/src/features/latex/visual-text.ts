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
