import type { BankTransaction, CustomerRow, StoreOrder, Transaction } from "../api/types";
import { major, type CsvColumn } from "./csv";

const iso = (v: string | null | undefined) => v ?? "";

export const TRANSACTION_COLUMNS: CsvColumn<Transaction>[] = [
  { header: "Date (UTC)", value: (t) => iso(t.occurred_at) },
  { header: "Type", value: (t) => t.type },
  { header: "Status", value: (t) => t.status },
  { header: "Customer", value: (t) => t.customer?.name },
  { header: "Customer email", value: (t) => t.customer?.email },
  { header: "Description", value: (t) => t.product_name ?? t.description },
  { header: "Source", value: (t) => t.source },
  { header: "Currency", value: (t) => t.currency.toUpperCase() },
  { header: "Amount", value: (t) => major(t.type === "refund" ? -Math.abs(t.amount_cents) : t.amount_cents, t.currency) },
  { header: "ID", value: (t) => t.external_id },
];

export type CustomerExportRow = CustomerRow & { currency: string };
export const CUSTOMER_COLUMNS: CsvColumn<CustomerExportRow>[] = [
  { header: "Name", value: (c) => c.name },
  { header: "Email", value: (c) => c.email },
  { header: "Customer ID", value: (c) => c.customer_id },
  { header: "Subscription", value: (c) => c.subscription_status },
  { header: "Purchases", value: (c) => c.purchase_count },
  { header: "Lifetime spend", value: (c) => major(c.lifetime_spend_cents, c.currency) },
  { header: "Currency", value: (c) => c.currency.toUpperCase() },
  { header: "First purchase (UTC)", value: (c) => iso(c.first_purchase_at) },
  { header: "Last activity (UTC)", value: (c) => iso(c.last_activity_at) },
  { header: "Added (UTC)", value: (c) => iso(c.created_at) },
];

export const STORE_ORDER_COLUMNS: CsvColumn<StoreOrder>[] = [
  { header: "Order", value: (o) => o.order_number },
  { header: "Date (UTC)", value: (o) => iso(o.occurred_at) },
  { header: "Payment status", value: (o) => o.financial_status },
  { header: "Fulfilment", value: (o) => o.fulfillment_status },
  { header: "Cancelled", value: (o) => o.is_cancelled },
  { header: "Customer", value: (o) => o.customer?.name },
  { header: "Customer email", value: (o) => o.customer?.email },
  { header: "Items", value: (o) => o.item_count },
  { header: "Currency", value: (o) => o.currency.toUpperCase() },
  { header: "Total", value: (o) => major(o.total_cents, o.currency) },
  { header: "Refunded", value: (o) => major(o.refunded_cents, o.currency) },
  { header: "Channel", value: (o) => o.channel },
];

export const BANK_COLUMNS: CsvColumn<BankTransaction>[] = [
  { header: "Booked", value: (t) => iso(t.booked_at) },
  { header: "Value date", value: (t) => iso(t.value_date) },
  { header: "Account", value: (t) => [t.account_name, t.account_mask ? `…${t.account_mask}` : ""].filter(Boolean).join(" ") },
  { header: "Counterparty", value: (t) => t.counterparty },
  { header: "Description", value: (t) => t.description },
  { header: "Reference", value: (t) => t.reference },
  { header: "Currency", value: (t) => t.currency.toUpperCase() },
  { header: "Amount", value: (t) => major(t.amount_cents, t.currency) },
];
