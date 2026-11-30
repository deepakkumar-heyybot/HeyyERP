import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Card, StatusBadge } from "../components/ui";
import { date, dateTime, money, percent, qty } from "../lib/format";
import { labelFor } from "./spec";

type Row = Record<string, unknown>;

/** Where a record id points in the app; the sibling "number" field becomes the link text. */
export const RECORD_ROUTES: Record<string, string> = {
  po_id: "/procurement/purchase-orders", indent_id: "/procurement/indents", rfq_id: "/procurement/rfqs",
  grn_id: "/inventory/grns", lot_id: "/inventory/lots", issue_id: "/inventory/issues", transfer_id: "/inventory/transfers", count_id: "/inventory/counts",
  so_id: "/sales/orders", quote_id: "/sales/quotes", dispatch_id: "/sales/dispatches", invoice_id: "/sales/invoices", challan_id: "/sales/challans", scrap_id: "/sales/scrap-sales",
  work_order_id: "/manufacturing/work-orders", prod_lot_id: "/manufacturing/lots", batch_id: "/manufacturing/batches", compound_id: "/manufacturing/compounds",
  machine_id: "/manufacturing/machines", mould_id: "/manufacturing/moulds",
  approval_id: "/approvals", vendor_id: "/masters/vendors", customer_id: "/masters/customers", item_id: "/engineering/items", bom_id: "/engineering/boms", route_id: "/engineering/routes",
  ncr_id: "/quality/ncrs", inspection_id: "/quality/inspections", hold_id: "/quality/holds", instrument_id: "/quality/instruments", plan_id: "",
  bill_id: "/finance/bills", journal_id: "/finance/journals", payment_id: "/finance/payments", asset_id: "/finance/assets",
  employee_id: "/hr/employees", kaizen_id: "/kaizen", breakdown_id: "/maintenance/breakdowns",
};

/** For an id key, the keys that hold a readable number/code for it. */
function labelKeysFor(idKey: string): string[] {
  const stem = idKey.replace(/_id$/, "");
  return [`${stem}_no`, `${stem}_code`, `${stem}_name`, `${stem}_number`, stem === "prod_lot" ? "lot_no" : "", stem === "work_order" ? "work_order_no" : ""].filter(Boolean);
}

const MONEY = /((^|_)gst$|amount|price|value|total|cost|outstanding|paid|credit_limit|taxable|gross|net|balance|debit|credit|savings|reward|rate_inr|hourly_rate|labour_per_hour|unit_rate|^rate|_rate$)/;
const NOT_MONEY = /(gst_rate|tax_rate|_pct|percent|rate_pct|exchange_rate|depreciation_rate|scrap_rate)/;
const QTY = /(qty|quantity|on_hand|reserved|available|_kg$|^kg|shots|lots$|^lots)/;
const PCT = /(_pct$|percent|gst_rate|availability|quality$|performance|oee|tax_rate|depreciation_rate|scrap_rate)/;

export function isHiddenKey(key: string): boolean {
  return /_id$/.test(key) || key === "tenant_id" || key === "id";
}

export function formatValue(key: string, value: unknown, row?: Row): ReactNode {
  if (value === null || value === undefined || value === "") return <span className="muted">—</span>;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (key === "status" || key.endsWith("_status") || key === "result" || key === "decision") return <StatusBadge status={String(value)} />;
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v !== "object")) return value.length ? value.join(", ") : <span className="muted">—</span>;
    return <span className="muted">{value.length} rows</span>;
  }
  if (typeof value === "object") return <span className="mono small">{JSON.stringify(value)}</span>;
  const s = String(value);
  // Number/code fields link to their record when the row carries the id.
  if (row) {
    for (const [idKey, base] of Object.entries(RECORD_ROUTES)) {
      if (base && row[idKey] && labelKeysFor(idKey).includes(key)) {
        return <Link to={`${base}/${String(row[idKey])}`} className={/_no$|_code$/.test(key) ? "mono" : undefined}>{s}</Link>;
      }
    }
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return dateTime(s);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return date(s);
  if (PCT.test(key) && /^-?\d+(\.\d+)?$/.test(s)) return percent(s);
  if (MONEY.test(key) && !NOT_MONEY.test(key) && /^-?\d+(\.\d+)?$/.test(s)) return money(s);
  if (QTY.test(key) && /^-?\d+(\.\d+)?$/.test(s)) return qty(s, typeof row?.uom_code === "string" ? row.uom_code : undefined);
  if (/_no$|_code$|^code$|gstin|^pan$|irn|hsn/.test(key)) return <span className="mono">{s}</span>;
  return s;
}

export function isNumericKey(key: string, value: unknown): boolean {
  return typeof value === "number" || (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value) && (MONEY.test(key) || QTY.test(key) || PCT.test(key)));
}

/** A table for an array of records: columns are the scalar keys of the first rows. */
export function AutoTable({ rows, columns, rowLink, empty = "Nothing here yet", rowActions, label = "Results" }: {
  rows: Row[]; columns?: string[]; label?: string; rowLink?: (r: Row) => string | null; empty?: string; rowActions?: (r: Row) => ReactNode;
}) {
  if (!rows.length) return <div className="empty" style={{ padding: 24 }}>{empty}</div>;
  const keys = columns ?? Array.from(new Set(rows.slice(0, 5).flatMap((r) => Object.keys(r))))
    .filter((k) => !isHiddenKey(k) && rows.some((r) => r[k] !== null && typeof r[k] !== "object"));
  return (
    <div className="table-wrap" role="region" aria-label={label} tabIndex={0}>
      <table className="table">
        <caption className="sr-only">{label}</caption>
        <thead><tr>{keys.map((k) => <th scope="col" key={k} className={isNumericKey(k, rows[0][k]) ? "num" : undefined}>{labelFor(k)}</th>)}{rowActions && <th><span className="sr-only">Actions</span></th>}</tr></thead>
        <tbody>
          {rows.map((r, i) => {
            const to = rowLink?.(r);
            return (
              <tr key={i}>
                {keys.map((k, j) => (
                  <td key={k} className={isNumericKey(k, r[k]) ? "num" : undefined}>
                    {to && j === 0 ? <Link to={to} className="strong">{formatValue(k, r[k])}</Link> : formatValue(k, r[k], r)}
                  </td>
                ))}
                {rowActions && <td className="num"><span className="row" style={{ justifyContent: "flex-end", gap: 6 }}>{rowActions(r)}</span></td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Facts for the scalar fields of a record. */
export function Facts({ data, omit = [] }: { data: Row; omit?: string[] }) {
  const keys = Object.keys(data).filter((k) => !omit.includes(k) && !isHiddenKey(k) && (data[k] === null || typeof data[k] !== "object" || (Array.isArray(data[k]) && (data[k] as unknown[]).every((v) => typeof v !== "object"))));
  return (
    <dl className="facts">
      {keys.map((k) => (
        <div key={k}><dt>{labelFor(k)}</dt><dd>{formatValue(k, data[k], data)}</dd></div>
      ))}
    </dl>
  );
}

/** Everything in a record: facts, then each nested object and list as its own card. */
export function AutoView({ data, omit = [], tableColumns = {} }: { data: Row; omit?: string[]; tableColumns?: Record<string, string[]> }) {
  const nested = Object.entries(data).filter(([k, v]) => !omit.includes(k) && v && typeof v === "object" && !(Array.isArray(v) && v.every((x) => typeof x !== "object")));
  return (
    <>
      <Card title="Details"><Facts data={data} omit={omit} /></Card>
      {nested.map(([k, v]) => Array.isArray(v) ? (
        <Card key={k} title={`${labelFor(k)} (${v.length})`} bodyless>
          <AutoTable rows={v as Row[]} columns={tableColumns[k]} />
        </Card>
      ) : (
        <Card key={k} title={labelFor(k)}><Facts data={v as Row} /></Card>
      ))}
    </>
  );
}
