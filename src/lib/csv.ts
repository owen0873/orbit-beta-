/**
 * CSV files for the tables BLOOM shows. Written so that Excel, Numbers and Google Sheets open them correctly (UTF-8 marker,
 * quoted commas and line breaks) and so that text which came from outside, such as a customer's name or a payment
 * description, can't run as a spreadsheet formula.
 */
import { minorDigits } from "./format";

export interface CsvColumn<R> { header: string; value: (row: R) => string | number | boolean | null | undefined }

/** A spreadsheet treats a cell starting with one of these as a formula, so text that does gets a leading apostrophe. */
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "boolean") return v ? "yes" : "no";
  let s = String(v);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv<R>(columns: CsvColumn<R>[], rows: R[]): string {
  const lines = [columns.map((c) => csvCell(c.header)).join(","), ...rows.map((r) => columns.map((c) => csvCell(c.value(r))).join(","))];
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

/** Amount in minor units (cents, pence) as a plain number in major units, so a spreadsheet can add it up. */
export function major(minor: number | null | undefined, currency: string): number | null {
  if (minor == null) return null;
  const d = minorDigits(currency);
  return Number((minor / 10 ** d).toFixed(d));
}

/** `bloom-transactions-2026-11-01-2026-11-30.csv` */
export const csvName = (what: string, ...parts: (string | null | undefined)[]) =>
  `bloom-${[what, ...parts].filter(Boolean).join("-")}.csv`.replace(/[^A-Za-z0-9._-]+/g, "-");

export function downloadCsv(filename: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** The most rows one export reads. A bigger table is exported by narrowing the date range. */
export const EXPORT_LIMIT = 5000;
export interface PageOf<R> { items: R[]; next?: string | undefined }

/** Reads a table page by page, up to the limit. */
export async function collectRows<R>(fetchPage: (cursor: string | undefined) => Promise<PageOf<R>>, limit = EXPORT_LIMIT): Promise<{ rows: R[]; truncated: boolean }> {
  const rows: R[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 200; guard++) {
    const page = await fetchPage(cursor);
    rows.push(...page.items);
    if (rows.length >= limit) return { rows: rows.slice(0, limit), truncated: rows.length > limit || !!page.next };
    if (!page.next || page.items.length === 0) return { rows, truncated: false };
    cursor = page.next;
  }
  return { rows, truncated: true };
}
