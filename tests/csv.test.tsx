import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExportCsv } from "../src/components/ExportCsv";
import { collectRows, csvCell, csvName, EXPORT_LIMIT, major, toCsv } from "../src/lib/csv";
import { BANK_COLUMNS, CUSTOMER_COLUMNS, STORE_ORDER_COLUMNS, TRANSACTION_COLUMNS } from "../src/lib/exports";
import type { BankTransaction, StoreOrder, Transaction } from "../src/api/types";

describe("csvCell", () => {
  it("leaves plain text alone and quotes what would break a row", () => {
    expect(csvCell("hello")).toBe("hello");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
  });
  it("writes empty for nothing, numbers as they are, and yes/no for booleans", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(-12.5)).toBe("-12.5");
    expect(csvCell(0)).toBe("0");
    expect(csvCell(NaN)).toBe("");
    expect(csvCell(true)).toBe("yes");
    expect(csvCell(false)).toBe("no");
  });
  it("stops text from running as a spreadsheet formula, but never touches real numbers", () => {
    expect(csvCell("=HYPERLINK(\"http://evil\",\"x\")")).toBe(`"'=HYPERLINK(""http://evil"",""x"")"`);
    expect(csvCell("+1 555")).toBe("'+1 555");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tcmd")).toBe("'\tcmd");
    expect(csvCell(-7)).toBe("-7");
  });
});

describe("toCsv", () => {
  it("starts with a UTF-8 marker, uses CRLF, and writes a header then one line per row", () => {
    const out = toCsv([{ header: "Name", value: (r: { n: string }) => r.n }, { header: "Total", value: (r: { t: number }) => r.t }] as never, [{ n: "Zoë, Inc.", t: 12.5 }, { n: "=1+1", t: -3 }] as never);
    expect(out.charCodeAt(0)).toBe(0xfeff);
    expect(out.slice(1)).toBe('Name,Total\r\n"Zoë, Inc.",12.5\r\n\'=1+1,-3\r\n');
  });
});

describe("major", () => {
  it("turns cents into plain numbers for the currency's own decimals", () => {
    expect(major(12345, "gbp")).toBe(123.45);
    expect(major(-1234, "usd")).toBe(-12.34);
    expect(major(500, "jpy")).toBe(500);
    expect(major(null, "gbp")).toBeNull();
    expect(major(10, "usd")).toBe(0.1);
  });
});

describe("csvName", () => {
  it("makes a safe file name", () => {
    expect(csvName("transactions", "2026-11-01", "2026-11-30")).toBe("bloom-transactions-2026-11-01-2026-11-30.csv");
    expect(csvName("customers", undefined)).toBe("bloom-customers.csv");
    expect(csvName("a/b c", "x?y")).toBe("bloom-a-b-c-x-y.csv");
  });
});

describe("collectRows", () => {
  it("reads page after page until there is no next page", async () => {
    const pages: Record<string, { items: number[]; next?: string }> = { start: { items: [1, 2], next: "b" }, b: { items: [3], next: "c" }, c: { items: [4] } };
    const seen: (string | undefined)[] = [];
    const r = await collectRows(async (cursor) => { seen.push(cursor); return pages[cursor ?? "start"]; });
    expect(r).toEqual({ rows: [1, 2, 3, 4], truncated: false });
    expect(seen).toEqual([undefined, "b", "c"]);
  });
  it("stops at the limit and says the export is partial", async () => {
    const r = await collectRows(async (c) => ({ items: [1, 2, 3], next: String((Number(c) || 0) + 1) }), 7);
    expect(r.rows).toHaveLength(7);
    expect(r.truncated).toBe(true);
    expect(EXPORT_LIMIT).toBe(5000);
  });
  it("doesn't loop forever on a page that is empty but claims there is more", async () => {
    const r = await collectRows(async () => ({ items: [], next: "again" }));
    expect(r).toEqual({ rows: [], truncated: false });
  });
});

describe("the columns of each table", () => {
  const tx = (over: Partial<Transaction>): Transaction => ({ id: "u", external_id: "ch_1", occurred_at: "2026-12-01T10:00:00Z", type: "payment", status: "succeeded", amount_cents: 1250, currency: "gbp", description: null, product_name: "Pro plan", source: "stripe", customer: { id: "c", name: "Ada", email: "ada@x.co" }, ...over } as Transaction);
  it("writes refunds as negative amounts and shows the money in the currency's major units", () => {
    const csv = toCsv(TRANSACTION_COLUMNS, [tx({}), tx({ type: "refund", amount_cents: 500, external_id: "re_1" })]);
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("\uFEFFDate (UTC),Type,Status,Customer,Customer email,Description,Source,Currency,Amount,ID");
    expect(lines[1]).toBe("2026-12-01T10:00:00Z,payment,succeeded,Ada,ada@x.co,Pro plan,stripe,GBP,12.5,ch_1");
    expect(lines[2]).toContain(",GBP,-5,re_1");
  });
  it("defuses a customer name that looks like a formula", () => {
    expect(toCsv(TRANSACTION_COLUMNS, [tx({ customer: { id: "c", name: "=cmd|' /C calc'!A0", email: null } })])).toContain("'=cmd|' /C calc'!A0");
  });
  it("exports customers with the page's currency", () => {
    const csv = toCsv(CUSTOMER_COLUMNS, [{ id: "u", customer_id: "cus_1", name: "Ada", email: "ada@x.co", subscription_status: "active", purchase_count: 3, lifetime_spend_cents: 30000, spend_by_currency: {}, first_purchase_at: "2026-01-01T00:00:00Z", last_activity_at: null, created_at: "2026-01-01T00:00:00Z", currency: "usd" }] as never);
    expect(csv.split("\r\n")[1]).toBe("Ada,ada@x.co,cus_1,active,3,300,USD,2026-01-01T00:00:00Z,,2026-01-01T00:00:00Z");
  });
  it("exports store orders and bank transactions", () => {
    const order = { id: "o", order_number: "#1001", occurred_at: "2026-12-02T10:30:00Z", total_cents: 4500, refunded_cents: 500, currency: "gbp", item_count: 2, financial_status: "PARTIALLY_REFUNDED", fulfillment_status: null, channel: "web", is_cancelled: false, customer: { id: null, name: "Bo", email: "bo@x.co" } } as StoreOrder;
    expect(toCsv(STORE_ORDER_COLUMNS, [order]).split("\r\n")[1]).toBe("#1001,2026-12-02T10:30:00Z,PARTIALLY_REFUNDED,,no,Bo,bo@x.co,2,GBP,45,5,web");
    const bank = { id: "b", account_id: "a", account_name: "Current", account_mask: "1234", amount_cents: -2599, currency: "gbp", booked_at: "2026-12-01", value_date: null, description: "Hosting", counterparty: "Vercel", reference: null } as BankTransaction;
    expect(toCsv(BANK_COLUMNS, [bank]).split("\r\n")[1]).toBe("2026-12-01,,Current …1234,Vercel,Hosting,,GBP,-25.99");
  });
});

/** jsdom's Blob isn't one Node's Response understands, so read it the way a browser would. */
const readBytes = (b: Blob) => new Promise<Uint8Array>((res, rej) => { const r = new FileReader(); r.onload = () => res(new Uint8Array(r.result as ArrayBuffer)); r.onerror = () => rej(r.error); r.readAsArrayBuffer(b); });

describe("ExportCsv button", () => {
  let blobs: Blob[] = [];
  let clicked: string[] = [];
  beforeEach(() => {
    blobs = []; clicked = [];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => { blobs.push(b); return "blob:test"; }, revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this.download); });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  const cols = [{ header: "N", value: (r: number) => r }];

  it("reads every page, downloads one file and says how many rows it holds", async () => {
    const fetchPage = vi.fn(async (cursor?: string) => (cursor ? { items: [3], next: undefined } : { items: [1, 2], next: "2" }));
    render(<ExportCsv name="bloom-test.csv" columns={cols} fetchPage={fetchPage} />);
    await userEvent.click(screen.getByRole("button", { name: /Export CSV/ }));
    expect(await screen.findByRole("status")).toHaveTextContent("Downloaded 3 rows.");
    expect(clicked).toEqual(["bloom-test.csv"]);
    const bytes = await readBytes(blobs[0]);
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // the UTF-8 marker Excel looks for
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)).toBe("\uFEFFN\r\n1\r\n2\r\n3\r\n");
    expect(blobs[0].type).toBe("text/csv;charset=utf-8");
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });
  it("says so when there is nothing to export, and downloads nothing", async () => {
    render(<ExportCsv name="x.csv" columns={cols} fetchPage={async () => ({ items: [], next: undefined })} />);
    await userEvent.click(screen.getByRole("button", { name: /Export CSV/ }));
    expect(await screen.findByRole("status")).toHaveTextContent("Nothing to export");
    expect(clicked).toEqual([]);
  });
  it("shows what went wrong and lets you try again", async () => {
    let fail = true;
    render(<ExportCsv name="x.csv" columns={cols} fetchPage={async () => { if (fail) throw new Error("The database is busy."); return { items: [1], next: undefined }; }} />);
    await userEvent.click(screen.getByRole("button", { name: /Export CSV/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The database is busy.");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: /Export CSV/ }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Downloaded 1 row."));
  });
  it("can be switched off", () => {
    render(<ExportCsv name="x.csv" columns={cols} fetchPage={async () => ({ items: [], next: undefined })} disabled />);
    expect(screen.getByRole("button", { name: /Export CSV/ })).toBeDisabled();
  });
});
