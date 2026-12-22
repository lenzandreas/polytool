import type { Converter, OutFile } from '../types';
import { ConvertError } from '../types';
import { baseName } from '../formats';

const INPUTS = ['csv', 'tsv', 'xlsx', 'xls', 'ods', 'json', 'xml', 'yaml', 'toml'];
const OUTPUTS = ['csv', 'tsv', 'xlsx', 'ods', 'json', 'xml', 'yaml', 'toml', 'html', 'md'];
const TABULAR_IN = new Set(['csv', 'tsv', 'xlsx', 'xls', 'ods']);

type Cell = string | number | boolean | null;
interface Sheet {
  name: string;
  rows: Cell[][];
}
type Parsed = { kind: 'tables'; sheets: Sheet[] } | { kind: 'tree'; value: unknown };

/* ------------------------------------------------------------ parsing */

async function parse(file: File, from: string): Promise<Parsed> {
  if (TABULAR_IN.has(from)) {
    const XLSX = await import('xlsx');
    const wb =
      from === 'csv' || from === 'tsv'
        ? XLSX.read(await file.text(), { type: 'string', raw: true, FS: from === 'tsv' ? '\t' : undefined, dense: true })
        : XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array', cellDates: true, dense: true });
    const sheets = wb.SheetNames.map((name) => ({
      name,
      rows: XLSX.utils.sheet_to_json<Cell[]>(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false }).map((r) =>
        r.map((c) => ((c as unknown) instanceof Date ? (c as unknown as Date).toISOString() : c)),
      ),
    }));
    return { kind: 'tables', sheets };
  }
  const text = await file.text();
  try {
    switch (from) {
      case 'json':
        return { kind: 'tree', value: JSON.parse(text) };
      case 'yaml': {
        const YAML = await import('yaml');
        const docs = YAML.parseAllDocuments(text).map((d) => d.toJS());
        return { kind: 'tree', value: docs.length === 1 ? docs[0] : docs };
      }
      case 'toml': {
        const { parse: parseToml } = await import('smol-toml');
        return { kind: 'tree', value: parseToml(text) };
      }
      case 'xml': {
        const { XMLParser } = await import('fast-xml-parser');
        const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: true, trimValues: true });
        const value = parser.parse(text);
        delete value['?xml'];
        return { kind: 'tree', value };
      }
    }
  } catch (e) {
    throw new ConvertError(`Could not parse ${from.toUpperCase()}: ${(e as Error).message}`);
  }
  throw new ConvertError(`Unsupported input ${from}`);
}

/* ------------------------------------------------------------ model conversions */

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function flatten(obj: Record<string, unknown>, prefix = '', out: Record<string, Cell> = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isPlainObject(v)) flatten(v, key, out);
    else if (Array.isArray(v)) out[key] = v.every((x) => !isPlainObject(x) && !Array.isArray(x)) ? v.join(', ') : JSON.stringify(v);
    else if (v instanceof Date) out[key] = v.toISOString();
    else out[key] = (v as Cell) ?? null;
  }
  return out;
}

function recordsToRows(records: unknown[]): Cell[][] {
  const flat = records.map((r) => (isPlainObject(r) ? flatten(r) : { value: (r as Cell) ?? null }));
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const r of flat) for (const k of Object.keys(r)) if (!seen.has(k)) seen.add(k), headers.push(k);
  return [headers, ...flat.map((r) => headers.map((h) => r[h] ?? null))];
}

/** Find the most table-like part of a tree: an array, or an object whose values are arrays. */
function treeToSheets(value: unknown): Sheet[] {
  if (Array.isArray(value)) return [{ name: 'Sheet1', rows: recordsToRows(value) }];
  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    // { sheetA: [...], sheetB: [...] }
    if (entries.length && entries.every(([, v]) => Array.isArray(v))) {
      return entries.map(([name, v]) => ({ name: name.slice(0, 31), rows: recordsToRows(v as unknown[]) }));
    }
    // single wrapper key like { root: { item: [...] } } (typical for XML)
    if (entries.length === 1 && isPlainObject(entries[0][1])) {
      const inner = Object.values(entries[0][1] as object);
      const arr = inner.find(Array.isArray);
      if (arr) return [{ name: entries[0][0].slice(0, 31), rows: recordsToRows(arr) }];
      return treeToSheets(entries[0][1]);
    }
    return [{ name: 'Sheet1', rows: recordsToRows([value]) }];
  }
  return [{ name: 'Sheet1', rows: [['value'], [(value as Cell) ?? null]] }];
}

function rowsToRecords(rows: Cell[][]): Record<string, Cell>[] {
  if (!rows.length) return [];
  const headers = rows[0].map((h, i) => (h === null || h === '' ? `column${i + 1}` : String(h)));
  return rows.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? null])));
}

function sheetsToTree(sheets: Sheet[]): unknown {
  if (sheets.length === 1) return rowsToRecords(sheets[0].rows);
  return Object.fromEntries(sheets.map((s) => [s.name, rowsToRecords(s.rows)]));
}

const toSheets = (p: Parsed) => (p.kind === 'tables' ? p.sheets : treeToSheets(p.value));
const toTree = (p: Parsed) => (p.kind === 'tree' ? p.value : sheetsToTree(p.sheets));

/** TOML cannot store null and needs a table at the root. */
function tomlSafe(v: unknown): unknown {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(tomlSafe);
  if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tomlSafe(x)]));
  return v;
}

const xmlName = (s: string) => {
  const n = s.replace(/[^A-Za-z0-9_.-]/g, '_');
  return /^[A-Za-z_]/.test(n) ? n : `_${n}`;
};
function xmlSafe(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(xmlSafe);
  if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k.startsWith('@_') ? k : xmlName(k), xmlSafe(x)]));
  return v;
}

/* ------------------------------------------------------------ writers */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cellStr = (c: Cell) => (c === null || c === undefined ? '' : String(c));

function htmlTables(sheets: Sheet[], title: string): string {
  const tables = sheets
    .map((s) => {
      const [head = [], ...body] = s.rows;
      return `${sheets.length > 1 ? `<h2>${esc(s.name)}</h2>\n` : ''}<table>
<thead><tr>${head.map((h) => `<th>${esc(cellStr(h))}</th>`).join('')}</tr></thead>
<tbody>
${body.map((r) => `<tr>${head.map((_, i) => `<td>${esc(cellStr(r[i]))}</td>`).join('')}</tr>`).join('\n')}
</tbody>
</table>`;
    })
    .join('\n');
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;margin-bottom:2rem}th,td{border:1px solid #ccc;padding:.3em .6em;text-align:left}th{background:#f2f4f7}tr:nth-child(even) td{background:#fafbfc}</style>
</head><body>
${tables}
</body></html>
`;
}

function mdTables(sheets: Sheet[]): string {
  const cell = (c: Cell) => cellStr(c).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  return sheets
    .map((s) => {
      const [head = [], ...body] = s.rows;
      const width = Math.max(head.length, ...body.map((r) => r.length), 1);
      const row = (r: Cell[]) => `| ${Array.from({ length: width }, (_, i) => cell(r[i] ?? null)).join(' | ')} |`;
      return `${sheets.length > 1 ? `## ${s.name}\n\n` : ''}${row(head)}\n| ${Array(width).fill('---').join(' | ')} |\n${body.map(row).join('\n')}`;
    })
    .join('\n\n') + '\n';
}

async function workbook(sheets: Sheet[], bookType: 'xlsx' | 'ods' | 'csv') {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();
  sheets.forEach((s, i) => {
    let name = (s.name || `Sheet${i + 1}`).replace(/[\\/?*[\]:]/g, '_').slice(0, 31);
    while (used.has(name)) name = `${name.slice(0, 28)}_${i}`;
    used.add(name);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.rows), name);
  });
  return { XLSX, wb };
}

/* ------------------------------------------------------------ converter */

export const dataConverter: Converter = {
  targets(from) {
    return INPUTS.includes(from) ? OUTPUTS.filter((t) => t !== from) : [];
  },
  async convert(file, from, to, _o, progress) {
    const base = baseName(file.name);
    progress(0.2);
    const parsed = await parse(file, from);
    progress(0.6);
    const text = (s: string, mime: string, ext = to): OutFile[] => [{ name: `${base}.${ext}`, blob: new Blob([s], { type: `${mime};charset=utf-8` }) }];

    switch (to) {
      case 'json':
        return text(JSON.stringify(toTree(parsed), null, 2) + '\n', 'application/json');
      case 'yaml': {
        const YAML = await import('yaml');
        return text(YAML.stringify(toTree(parsed)), 'application/yaml');
      }
      case 'toml': {
        const { stringify } = await import('smol-toml');
        let tree = tomlSafe(toTree(parsed));
        if (!isPlainObject(tree)) tree = { rows: tree };
        return text(stringify(tree as Record<string, unknown>), 'application/toml');
      }
      case 'xml': {
        const { XMLBuilder } = await import('fast-xml-parser');
        let tree = xmlSafe(toTree(parsed));
        if (Array.isArray(tree)) tree = { root: { row: tree } };
        else if (!isPlainObject(tree) || Object.keys(tree).length !== 1) tree = { root: tree };
        const builder = new XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: '@_', format: true, indentBy: '  ', suppressEmptyNode: true });
        return text(`<?xml version="1.0" encoding="UTF-8"?>\n${builder.build(tree)}`, 'application/xml');
      }
      case 'html':
        return text(htmlTables(toSheets(parsed), base), 'text/html');
      case 'md':
        return text(mdTables(toSheets(parsed)), 'text/markdown');
      case 'csv':
      case 'tsv': {
        const sheets = toSheets(parsed);
        const { XLSX, wb } = await workbook(sheets, 'csv');
        const sep = to === 'tsv' ? '\t' : ',';
        // One file per sheet; a BOM keeps Excel happy with UTF-8 umlauts.
        return wb.SheetNames.map((n) => ({
          name: wb.SheetNames.length > 1 ? `${base}-${n}.${to}` : `${base}.${to}`,
          blob: new Blob(['﻿' + XLSX.utils.sheet_to_csv(wb.Sheets[n], { FS: sep, blankrows: false })], {
            type: `${to === 'tsv' ? 'text/tab-separated-values' : 'text/csv'};charset=utf-8`,
          }),
        }));
      }
      case 'xlsx':
      case 'ods': {
        const { XLSX, wb } = await workbook(toSheets(parsed), to);
        const buf = XLSX.write(wb, { bookType: to, type: 'array', compression: true });
        const mime = to === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/vnd.oasis.opendocument.spreadsheet';
        return [{ name: `${base}.${to}`, blob: new Blob([buf], { type: mime }) }];
      }
    }
    throw new ConvertError(`Unsupported target ${to}`);
  },
};
