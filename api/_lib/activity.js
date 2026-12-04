/** What shows on a customer's timeline for a payment or refund (null when it shouldn't show). */
export function activityFor(tx) {
  if (!tx.customer_external_id || tx.status !== "succeeded") return null;
  return {
    customer_external_id: tx.customer_external_id,
    type: tx.type,
    external_id: tx.external_id,
    occurred_at: tx.occurred_at,
    description: tx.type === "refund" ? "Refund issued" : tx.description ?? "Payment received",
    metadata: { amount_cents: tx.amount_cents, currency: tx.currency },
  };
}
