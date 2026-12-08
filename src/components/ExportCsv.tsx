import { useState } from "react";
import { Button } from "./ui";
import { IconDownload } from "./icons";
import { collectRows, downloadCsv, toCsv, type CsvColumn, type PageOf } from "../lib/csv";
import { int } from "../lib/format";

/** "Export CSV" for a table: reads every row the table's filters match (up to a limit), then hands the browser a file. */
export function ExportCsv<R>({ name, columns, fetchPage, disabled }: {
  name: string;
  columns: CsvColumn<R>[];
  fetchPage: (cursor: string | undefined) => Promise<PageOf<R>>;
  disabled?: boolean;
}) {
  const [state, setState] = useState<{ busy: boolean; note?: string; error?: string }>({ busy: false });

  async function run() {
    setState({ busy: true });
    try {
      const { rows, truncated } = await collectRows(fetchPage);
      if (!rows.length) { setState({ busy: false, note: "Nothing to export for these filters." }); return; }
      downloadCsv(name, toCsv(columns, rows));
      setState({ busy: false, note: truncated ? `Downloaded the first ${int(rows.length)} rows. Narrow the date range for the rest.` : `Downloaded ${int(rows.length)} row${rows.length === 1 ? "" : "s"}.` });
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : "Couldn't export. Try again." });
    }
  }

  return (
    <>
      <Button size="sm" onClick={() => void run()} loading={state.busy} disabled={disabled} title="Download the rows these filters match as a CSV file"><IconDownload />Export CSV</Button>
      {state.note && <span className="faint" role="status" style={{ fontSize: 12.5 }}>{state.note}</span>}
      {state.error && <span className="neg" role="alert" style={{ fontSize: 12.5 }}>{state.error}</span>}
    </>
  );
}
