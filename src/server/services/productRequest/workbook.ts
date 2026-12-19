import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import type { WorkbookScore } from '../../../shared/types/productRequestEvaluation';

const MAX_XML_BYTES = 8 * 1024 * 1024;
const MAX_CELLS = 25_000;
const MAX_CHARACTERS = 40_000;
const invalid = (): never => {
  throw new Error('Unsupported workbook');
};
type XmlNode = Element;
const elements = (parent: XmlNode, tag: string) => Array.from(parent.getElementsByTagNameNS('*', tag));
const hidden = (element: XmlNode) => /^(1|true)$/i.test(element.getAttribute('hidden') ?? '');
const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
const richText = (element: XmlNode) =>
  clean(
    elements(element, 't')
      .map((node) => node.textContent)
      .join(''),
  );
const number = (text?: string) => (text && /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN);

/** Only compare visible, complete numeric rows on an explicitly labelled scale. */
function scoreRows(sheet: string, rows: Map<string, string>[]): WorkbookScore[] {
  const [headers, ...data] = rows;
  if (!headers || !data.length) return [];
  const columns = Array.from(headers);
  const weights = columns.filter(([, name]) => /^weight$/i.test(name));
  if (weights.length !== 1) return [];
  const weight = weights[0][0];
  const scores: WorkbookScore[] = [];
  for (const [column, label] of columns) {
    const scale = label.match(/^(.*(?:score|fit|rating))\s*\(?\s*\/\s*(\d+)\)?$/i);
    if (!scale) continue;
    const maximum = Number(scale[2]);
    if (!Number.isSafeInteger(maximum) || maximum <= 0) continue;
    let earned = 0,
      possible = 0;
    const valid = data.every((row) => {
      const w = number(row.get(weight));
      const rating = number(row.get(column));
      if (!Number.isFinite(w) || !Number.isFinite(rating) || rating > maximum) return false;
      earned += w * rating;
      possible += w * maximum;
      return possible <= Number.MAX_SAFE_INTEGER;
    });
    if (valid && possible > 0)
      scores.push({
        sheet,
        label,
        rows: data.length,
        earned,
        possible,
        percent: Math.round((earned / possible) * 1000) / 10,
      });
  }
  return scores;
}

/** Read only OOXML sheet values. Do not evaluate formulas, follow external links or expose hidden ranges. */
export async function readWorkbook(bytes: Buffer) {
  const zip = await JSZip.loadAsync(bytes);
  if (Object.keys(zip.files).length > 2000) invalid();
  let remaining = MAX_XML_BYTES;
  let cells = 0;
  const xml = async (path: string) => {
    const entry = zip.file(path) ?? invalid();
    const parts: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      const stream = entry.nodeStream('nodebuffer');
      stream
        .on('data', (chunk: Buffer) => {
          remaining -= chunk.length;
          if (remaining < 0) {
            stream.pause();
            reject(new Error('Workbook exceeds the XML limit'));
            return;
          }
          parts.push(chunk);
        })
        .on('error', reject)
        .on('end', resolve);
    });
    const source = Buffer.concat(parts).toString('utf8');
    if (/<!DOCTYPE|<!ENTITY/i.test(source)) invalid();
    const parser = new DOMParser({ errorHandler: { warning: invalid, error: invalid, fatalError: invalid } });
    return parser.parseFromString(source, 'application/xml').documentElement;
  };
  const workbook = await xml('xl/workbook.xml');
  const links = elements(await xml('xl/_rels/workbook.xml.rels'), 'Relationship');
  const strings = zip.file('xl/sharedStrings.xml') ? elements(await xml('xl/sharedStrings.xml'), 'si').map(richText) : [];
  const results: { page: null; text: string; scores: WorkbookScore[] }[] = [];
  let size = 0;
  for (const sheet of elements(workbook, 'sheet')) {
    if (sheet.getAttribute('state') && sheet.getAttribute('state') !== 'visible') continue;
    const name = clean(sheet.getAttribute('name') || invalid());
    const ref = sheet.getAttribute('r:id') || invalid();
    const link = links.find((r) => r.getAttribute('Id') === ref) ?? invalid();
    if (link.getAttribute('TargetMode') === 'External') continue;
    const path = (link.getAttribute('Target') ?? '').replace(/^\/xl\//, '');
    if (!/^worksheets\/[\w.-]+\.xml$/i.test(path)) continue;
    const doc = await xml(`xl/${path}`);
    const excluded = elements(doc, 'col')
      .filter(hidden)
      .map((c) => [Number(c.getAttribute('min')), Number(c.getAttribute('max'))]);
    if (excluded.length > 256) invalid();
    const rows: Map<string, string>[] = [];
    const lines: string[] = [];
    for (const row of elements(doc, 'row')) {
      if (hidden(row)) continue;
      const values = new Map<string, string>();
      const line: string[] = [];
      let rowSize = 0;
      for (const cell of elements(row, 'c')) {
        if (++cells > MAX_CELLS) invalid();
        const address = cell.getAttribute('r') ?? '';
        const column = address.match(/^([A-Z]{1,3})\d+$/)?.[1] ?? invalid();
        const col = [...column].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
        if (excluded.some(([min, max]) => col >= min && col <= max)) continue;
        const type = cell.getAttribute('t');
        const raw = clean(elements(cell, 'v')[0]?.textContent ?? '');
        const formula = elements(cell, 'f').length > 0;
        const value = type === 's' ? (strings[number(raw)] ?? invalid()) : type === 'inlineStr' ? richText(cell) : raw;
        if (!value && !formula) continue;
        // Formula caches may be out of date. Never use them for calculated scores.
        values.set(column, formula || type === 'e' || type === 'b' ? '' : value);
        const entry = `${address}: ${formula ? `[cached formula: ${value || 'unavailable'}]` : value}`;
        line.push(entry.slice(0, MAX_CHARACTERS + 1));
        rowSize += entry.length;
        if (rowSize > MAX_CHARACTERS) break;
      }
      if (!line.length) continue;
      rows.push(values);
      const text = `${name} · ${line.join(' | ')}`;
      lines.push(text);
      size += text.length + 1;
      if (size > MAX_CHARACTERS) break;
    }
    const scores = size > MAX_CHARACTERS ? [] : scoreRows(name, rows);
    for (const score of scores)
      lines.push(
        `${name} · ${score.label} · Apex weighted fit for ${score.rows} visible rows: ${score.earned}/${score.possible} (${score.percent}%)`,
      );
    if (lines.length) results.push({ page: null, text: lines.join('\n'), scores });
    if (size > MAX_CHARACTERS) break;
  }
  return results;
}
