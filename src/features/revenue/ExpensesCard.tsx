import { useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { useAddExpense, useDeleteExpense } from "../../api/hooks";
import type { Expense } from "../../api/types";
import type { Filters } from "../../lib/useFilters";
import { Button, Card, EmptyState, ErrorState, Field, Modal, Skeleton } from "../../components/ui";
import { IconPlus, IconTrash } from "../../components/icons";
import { dateLong, money, toMinor } from "../../lib/format";

export function ExpensesCard({ ws, currency, filters, query, demo }: { ws: string; currency: string; filters: Filters; query: UseQueryResult<Expense[]>; demo?: boolean }) {
  const [adding, setAdding] = useState(false);
  const del = useDeleteExpense(ws);
  const rows = query.data ?? [];
  const mine = rows.filter((e) => e.currency.toLowerCase() === currency.toLowerCase());
  return (
    <Card title="Expenses" sub={`Costs you've logged between ${dateLong(filters.from)} and ${dateLong(filters.to)}`} actions={<Button size="sm" variant="primary" disabled={demo} title={demo ? "Demo workspaces are read-only" : undefined} onClick={() => setAdding(true)}><IconPlus />Add expense</Button>} flush>
      {query.isLoading ? <div style={{ padding: 18 }}><Skeleton h={120} /></div> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} />
        : !rows.length ? <EmptyState title="No expenses logged">Expenses aren't pulled from Stripe. Add them here so profit is accurate.</EmptyState>
        : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th>Date</th><th>Category</th><th>Note</th><th className="r">Amount</th><th /></tr></thead>
            <tbody>{rows.map((e) => (
              <tr key={e.id}>
                <td className="muted num">{dateLong(e.incurred_on)}</td><td>{e.category}</td><td className="muted trunc" style={{ maxWidth: 260 }}>{e.note ?? "—"}</td>
                <td className="r num">{money(e.amount_cents, e.currency)}{e.currency.toLowerCase() !== currency.toLowerCase() && <span className="faint"> (not in totals)</span>}</td>
                <td className="r"><button className="btn icon sm ghost" aria-label={`Delete ${e.category} expense`} disabled={del.isPending || demo} onClick={() => { if (window.confirm("Delete this expense?")) del.mutate(e.id); }}><IconTrash /></button></td>
              </tr>))}</tbody>
          </table></div>
        )}
      {rows.length > 0 && <p className="faint" style={{ padding: "10px 18px 14px", fontSize: 12.5 }}>{mine.length} of {rows.length} counted in the {currency.toUpperCase()} totals.</p>}
      {adding && <AddExpense ws={ws} open onClose={() => setAdding(false)} defaultCurrency={currency} />}
    </Card>
  );
}

function AddExpense({ ws, open, onClose, defaultCurrency }: { ws: string; open: boolean; onClose: () => void; defaultCurrency: string }) {
  const add = useAddExpense(ws);
  const [category, setCategory] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(defaultCurrency.toUpperCase());
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState("");
  const cur = currency.trim().toLowerCase();
  const minor = /^[a-z]{3}$/.test(cur) ? toMinor(amount, cur) : null;
  const valid = category.trim() && minor && minor > 0 && /^[a-z]{3}$/.test(cur) && date;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || !minor) return;
    add.mutate({ category: category.trim(), amount_cents: minor, currency: cur, incurred_on: date, note: note.trim() || null }, {
      onSuccess: () => { setCategory(""); setAmount(""); setNote(""); onClose(); },
    });
  }
  return (
    <Modal open={open} onClose={onClose} title="Add expense">
      <form className="stack" onSubmit={submit}>
        <Field label="Category">{(id) => <input id={id} className="input" value={category} maxLength={60} onChange={(e) => setCategory(e.target.value)} placeholder="Hosting, Ads, Payroll…" autoFocus />}</Field>
        <div className="row" style={{ alignItems: "flex-start" }}>
          <div className="grow"><Field label="Amount" hint={amount && minor === null ? "Enter a valid amount, e.g. 120.50" : undefined}>{(id) => <input id={id} className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" style={{ width: "100%" }} />}</Field></div>
          <div style={{ width: 90 }}><Field label="Currency">{(id) => <input id={id} className="input" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} style={{ width: "100%" }} />}</Field></div>
        </div>
        <Field label="Date">{(id) => <input id={id} className="input" type="date" value={date} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} />}</Field>
        <Field label="Note (optional)">{(id) => <input id={id} className="input" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />}</Field>
        {add.isError && <p className="neg" role="alert">{(add.error as Error).message}</p>}
        <div className="row"><Button type="button" onClick={onClose}>Cancel</Button><Button className="right" variant="primary" type="submit" loading={add.isPending} disabled={!valid}>Save expense</Button></div>
      </form>
    </Modal>
  );
}
