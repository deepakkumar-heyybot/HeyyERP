/**
 * Dashboard work queues and the order-to-cash flow strip.
 *
 * Every entry is declared from evidence already in this frontend:
 *  - the list endpoint, its `status` / `unit_id` / `overdue` / `unapplied` query parameters and the
 *    paged `{ items, total, limit, offset }` response come from the bundled OpenAPI snapshot;
 *  - each status value is one the existing module screens already test for in their action rules
 *    (for example `OPEN` / `PARTIALLY_RECEIVED` receivable POs in procurement.tsx, `DRAFT` / `DISPATCHED`
 *    dispatch actions in sales.tsx).
 *
 * A queue is visible only when the signed-in person has the module (to read the list) and the
 * permission that acts on it. Nothing is assigned to a person: these are counts of records in the
 * caller's plant scope, read with `limit=1` so only the server's `total` is used.
 */
export type QueueTone = "attention" | "critical" | "brand";

export type ListCount = {
  /** API path without the /api/v1 prefix. */
  path: string;
  /** Fixed query filters (each value proven by an existing screen or the contract). */
  query: Record<string, string | boolean>;
  /** The endpoint accepts `unit_id`, so the selected plant is sent. */
  plantParam?: boolean;
};

export type WorkQueue = {
  id: string;
  /** Sentence fragment after the count, e.g. "approved indents ready for a purchase order". */
  label: (count: number) => string;
  module: string;
  /** Permission that acts on these records. */
  permission: string;
  /** One or more list counts whose totals are added together. */
  counts: ListCount[];
  /** Screen that shows the same records (filtered list). */
  to: string;
  tone: QueueTone;
};

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

export const WORK_QUEUES: WorkQueue[] = [
  {
    id: "indents-ready-for-po", module: "procurement", permission: "po.create", tone: "attention",
    label: (n) => `approved ${plural(n, "indent", "indents")} ready for a purchase order`,
    counts: [{ path: "/procurement/indents", query: { status: "APPROVED" }, plantParam: true }],
    to: "/procurement/indents?status=APPROVED",
  },
  {
    id: "pos-open-for-receipt", module: "procurement", permission: "grn.post", tone: "attention",
    label: (n) => `${plural(n, "purchase order", "purchase orders")} open for goods receipt`,
    counts: [
      { path: "/procurement/purchase-orders", query: { status: "OPEN" }, plantParam: true },
      { path: "/procurement/purchase-orders", query: { status: "PARTIALLY_RECEIVED" }, plantParam: true },
    ],
    to: "/procurement/purchase-orders?status=OPEN",
  },
  {
    id: "transfers-to-receive", module: "inventory", permission: "inv.transfer", tone: "attention",
    label: (n) => `${plural(n, "transfer", "transfers")} dispatched and waiting to be received`,
    counts: [{ path: "/inventory/transfers", query: { status: "DISPATCHED" } }],
    to: "/inventory/transfers?status=DISPATCHED",
  },
  {
    id: "counts-to-recount", module: "inventory", permission: "inv.count", tone: "critical",
    label: (n) => `stock ${plural(n, "count", "counts")} sent back for recount`,
    counts: [{ path: "/inventory/counts", query: { status: "RECOUNT" } }],
    to: "/inventory/counts?status=RECOUNT",
  },
  {
    id: "lots-in-process", module: "manufacturing", permission: "route.move", tone: "brand",
    label: (n) => `production ${plural(n, "lot", "lots")} in process on the route board`,
    counts: [{ path: "/manufacturing/lots", query: { status: "IN_PROCESS" } }],
    to: "/manufacturing/board",
  },
  {
    id: "ncrs-open", module: "quality", permission: "ncr", tone: "attention",
    label: (n) => `open ${plural(n, "NCR", "NCRs")} (open or in progress)`,
    counts: [
      { path: "/quality/ncrs", query: { status: "OPEN" } },
      { path: "/quality/ncrs", query: { status: "IN_PROGRESS" } },
    ],
    to: "/quality/ncrs?status=OPEN",
  },
  {
    id: "dispatches-to-confirm", module: "sales", permission: "sales.dispatch", tone: "attention",
    label: (n) => `draft ${plural(n, "dispatch", "dispatches")} to confirm`,
    counts: [{ path: "/sales/dispatches", query: { status: "DRAFT" } }],
    to: "/sales/dispatches?status=DRAFT",
  },
  {
    id: "dispatches-to-invoice", module: "sales", permission: "sales.dispatch", tone: "attention",
    label: (n) => `${plural(n, "dispatch", "dispatches")} shipped and waiting for an invoice`,
    counts: [{ path: "/sales/dispatches", query: { status: "DISPATCHED", invoiced: false } }],
    to: "/sales/dispatches?status=DISPATCHED&invoiced=false",
  },
  {
    id: "schedule-imports-preview", module: "sales", permission: "sales.order", tone: "attention",
    label: (n) => `customer schedule ${plural(n, "import", "imports")} waiting in preview`,
    counts: [{ path: "/sales/schedule-imports", query: { status: "PREVIEW" } }],
    to: "/sales/schedule-imports?status=PREVIEW",
  },
  {
    id: "challans-overdue", module: "sales", permission: "challan", tone: "critical",
    label: (n) => `returnable ${plural(n, "challan", "challans")} overdue for return`,
    counts: [{ path: "/sales/challans", query: { overdue: true } }],
    to: "/sales/challans?overdue=true",
  },
  {
    id: "bill-exceptions", module: "finance", permission: "fin.bill", tone: "critical",
    label: (n) => `supplier ${plural(n, "bill", "bills")} with a match exception`,
    counts: [
      { path: "/finance/bills", query: { status: "EXCEPTION" }, plantParam: true },
      { path: "/finance/bills", query: { status: "UNMATCHED" }, plantParam: true },
    ],
    to: "/finance/bills?status=EXCEPTION",
  },
  {
    id: "bills-to-book", module: "finance", permission: "fin.bill", tone: "attention",
    label: (n) => `matched or approved supplier ${plural(n, "bill", "bills")} ready to book`,
    counts: [
      { path: "/finance/bills", query: { status: "MATCHED" }, plantParam: true },
      { path: "/finance/bills", query: { status: "APPROVED" }, plantParam: true },
    ],
    to: "/finance/bills?status=MATCHED",
  },
  {
    id: "payments-proposed", module: "finance", permission: "fin.pay", tone: "attention",
    label: (n) => `proposed ${plural(n, "payment", "payments")} waiting to be paid`,
    counts: [{ path: "/finance/payments", query: { status: "PROPOSED" }, plantParam: true }],
    to: "/finance/payments?status=PROPOSED",
  },
  {
    id: "journals-draft", module: "finance", permission: "fin.voucher", tone: "attention",
    label: (n) => `draft ${plural(n, "journal", "journals")} not yet posted`,
    counts: [{ path: "/finance/journals", query: { status: "DRAFT" }, plantParam: true }],
    to: "/finance/journals?status=DRAFT",
  },
  {
    id: "receipts-unapplied", module: "finance", permission: "fin.voucher", tone: "attention",
    label: (n) => `customer ${plural(n, "receipt", "receipts")} not yet applied to invoices`,
    counts: [{ path: "/finance/receipts", query: { unapplied: true }, plantParam: true }],
    to: "/finance/receipts",
  },
  {
    id: "breakdowns-open", module: "maintenance", permission: "mnt", tone: "critical",
    label: (n) => `open ${plural(n, "breakdown", "breakdowns")}`,
    counts: [{ path: "/maintenance/breakdowns", query: { status: "OPEN" }, plantParam: true }],
    to: "/maintenance/breakdowns?status=OPEN",
  },
  {
    id: "pm-overdue", module: "maintenance", permission: "mnt", tone: "critical",
    label: (n) => `preventive maintenance ${plural(n, "plan", "plans")} overdue`,
    counts: [{ path: "/maintenance/pm-plans", query: { status: "OVERDUE" }, plantParam: true }],
    to: "/maintenance/pm?status=OVERDUE",
  },
  {
    id: "appraisals-hr", module: "hr", permission: "hr.manage", tone: "attention",
    label: (n) => `${plural(n, "appraisal", "appraisals")} waiting for the HR score`,
    counts: [{ path: "/hr/appraisals", query: { status: "PENDING_APPROVAL" } }],
    to: "/hr/appraisals?status=PENDING_APPROVAL",
  },
  {
    id: "kaizen-evaluation", module: "kaizen", permission: "kaizen.manage", tone: "attention",
    label: (n) => `kaizen ${plural(n, "idea", "ideas")} submitted or under evaluation`,
    counts: [
      { path: "/kaizen", query: { status: "SUBMITTED" }, plantParam: true },
      { path: "/kaizen", query: { status: "UNDER_EVALUATION" }, plantParam: true },
    ],
    to: "/kaizen?status=SUBMITTED",
  },
];

/** Stages of the BRD flow (indent → … → receipt) that have a supported, countable API today. */
export type FlowStage = {
  id: string;
  label: string;
  module: string;
  /** Short note after the count, e.g. "awaiting approval". */
  note: string;
  to: string;
  /** Either list totals, or a named dashboard dataset computed in Home.tsx. */
  counts?: ListCount[];
  dataset?: "qaGrnLots" | "reorder" | "wip";
};

export const FLOW_STAGES: FlowStage[] = [
  { id: "indent", label: "Indent", module: "procurement", note: "awaiting approval", to: "/procurement/indents?status=PENDING_APPROVAL",
    counts: [{ path: "/procurement/indents", query: { status: "PENDING_APPROVAL" }, plantParam: true }] },
  { id: "po", label: "Purchase order", module: "procurement", note: "open for receipt", to: "/procurement/purchase-orders?status=OPEN",
    counts: [
      { path: "/procurement/purchase-orders", query: { status: "OPEN" }, plantParam: true },
      { path: "/procurement/purchase-orders", query: { status: "PARTIALLY_RECEIVED" }, plantParam: true },
    ] },
  { id: "grn", label: "Goods receipt", module: "quality", note: "received lots awaiting QA", to: "/quality/queue", dataset: "qaGrnLots" },
  { id: "stores", label: "Stores", module: "inventory", note: "items below reorder point", to: "/inventory", dataset: "reorder" },
  { id: "production", label: "Production", module: "manufacturing", note: "lots in work in progress", to: "/manufacturing/board", dataset: "wip" },
  { id: "quality", label: "Quality", module: "quality", note: "open NCRs", to: "/quality/ncrs?status=OPEN",
    counts: [{ path: "/quality/ncrs", query: { status: "OPEN" } }, { path: "/quality/ncrs", query: { status: "IN_PROGRESS" } }] },
  { id: "dispatch", label: "Dispatch", module: "sales", note: "drafts to confirm", to: "/sales/dispatches?status=DRAFT",
    counts: [{ path: "/sales/dispatches", query: { status: "DRAFT" } }] },
  { id: "invoice", label: "Invoice", module: "sales", note: "shipped, not invoiced", to: "/sales/dispatches?status=DISPATCHED&invoiced=false",
    counts: [{ path: "/sales/dispatches", query: { status: "DISPATCHED", invoiced: false } }] },
  { id: "receipt", label: "Receipt", module: "finance", note: "receipts not applied", to: "/finance/receipts",
    counts: [{ path: "/finance/receipts", query: { unapplied: true }, plantParam: true }] },
];

/** Query key and request for one list total. Same key = one shared request between queues and the flow. */
export function listCountKey(count: ListCount, plantId: string | null) {
  return ["dashboard", "count", count.path, count.query, count.plantParam ? plantId : null] as const;
}

export function listCountQuery(count: ListCount, plantId: string | null): Record<string, string | number | boolean> {
  return { ...count.query, ...(count.plantParam && plantId ? { unit_id: plantId } : {}), limit: 1, offset: 0 };
}

/** True when the selected plant cannot be sent to every list behind a queue or stage. */
export function ignoresPlant(counts: ListCount[] | undefined, plantId: string | null) {
  return !!plantId && !!counts?.some((count) => !count.plantParam);
}
