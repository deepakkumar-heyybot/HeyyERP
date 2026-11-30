import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { Badge, Card, EmptyState, ErrorAlert, Spinner } from "../components/ui";
import { call } from "../kit/http";
import { date } from "../lib/format";

type Comparison = components["schemas"]["Comparison"];

function ComparisonCell({ label, children, numeric }: { label: string; children: ReactNode; numeric?: boolean }) {
  return <td className={numeric ? "num" : undefined} role="cell">
    <span className="mobile-record-label" aria-hidden="true">{label}</span>
    <div>{children}</div>
  </td>;
}

export function RfqComparison({ id }: { id: string }) {
  const comparison = useQuery({
    queryKey: ["rfq-comparison", id],
    queryFn: () => call<Comparison>("GET", "/procurement/rfqs/{rfq_id}/comparison", { params: { rfq_id: id } }),
  });
  const data = comparison.data;

  return <Card title="Comparison">
    {comparison.error ? <ErrorAlert error={comparison.error} onRetry={() => void comparison.refetch()} />
      : !data ? <Spinner label="Loading quote comparison" />
      : <div className="stack">
        {data.vendors.length > 0 ? <>
          <p className="small muted" style={{ margin: 0 }}>Totals use the requested quantities on quoted lines. Check coverage and expiry before awarding.</p>
          <div className="table-wrap" tabIndex={0} aria-label="Vendor totals">
            <table className="table mobile-records quote-comparison" role="table" aria-label="Vendor totals">
              <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Vendor</th><th scope="col" role="columnheader">Coverage</th><th scope="col" role="columnheader">Validity</th>
                <th scope="col" role="columnheader" className="num">Total</th><th scope="col" role="columnheader" className="num">Longest lead (days)</th></tr></thead>
              <tbody role="rowgroup">
                {data.vendors.map((v) => <tr role="row" key={v.vendor_id}>
                  <th scope="row" role="rowheader">{v.vendor_code} · {v.vendor_name}{v.vendor_id === data.cheapest_vendor_id && <> <Badge tone="ok">Lowest eligible total</Badge></>}</th>
                  <ComparisonCell label="Coverage">{v.lines_quoted} of {data.lines.length} quoted · {v.covers_all_lines ? "Fully covered" : "Incomplete coverage"}</ComparisonCell>
                  <ComparisonCell label="Validity">{v.has_expired_offer ? "Contains expired offers" : "No expired offers"}</ComparisonCell>
                  <ComparisonCell label="Total" numeric>{v.total}</ComparisonCell><ComparisonCell label="Longest lead (days)" numeric>{v.max_lead_days ?? "—"}</ComparisonCell>
                </tr>)}
              </tbody>
            </table>
          </div>
        </> : <EmptyState title="No quotes yet" />}
        {data.lines.map((line) => {
          const heading = `Line ${line.line_no} · ${line.item_code}`;
          const quoted = new Set(line.offers.map((offer) => offer.vendor_id));
          const missing = data.vendors.filter((vendor) => !quoted.has(vendor.vendor_id));
          return <section key={line.rfq_line_id}>
            <h3>{heading} · {line.quantity} requested</h3>
            {line.offers.length === 0 ? <p className="small muted">No offers for this line.</p> : (
              <div className="table-wrap" tabIndex={0} aria-label={heading}>
                <table className="table mobile-records quote-comparison" role="table" aria-label={heading}>
                  <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Vendor</th><th scope="col" role="columnheader" className="num">Unit price</th>
                    <th scope="col" role="columnheader" className="num">Quoted quantity</th><th scope="col" role="columnheader" className="num">Requested total</th>
                    <th scope="col" role="columnheader" className="num">Lead (days)</th><th scope="col" role="columnheader">Valid until</th><th scope="col" role="columnheader">Offer checks</th></tr></thead>
                  <tbody role="rowgroup">
                    {line.offers.map((o) => <tr role="row" key={o.vendor_id}>
                      <th scope="row" role="rowheader">{o.vendor_code}</th><ComparisonCell label="Unit price" numeric>{o.unit_price}</ComparisonCell>
                      <ComparisonCell label="Quoted quantity" numeric>{o.quoted_qty}</ComparisonCell><ComparisonCell label="Requested total" numeric>{o.line_total}</ComparisonCell>
                      <ComparisonCell label="Lead (days)" numeric>{o.lead_days ?? "—"}</ComparisonCell><ComparisonCell label="Valid until">{date(o.valid_until)}</ComparisonCell>
                      <ComparisonCell label="Offer checks"><div className="row">
                        {o.expired && <Badge tone="warn">Expired</Badge>}
                        {!o.covers_quantity && <Badge tone="warn">Short quantity</Badge>}
                        {o.is_lowest && <Badge tone="ok">Lowest eligible price</Badge>}
                        {!o.expired && o.covers_quantity && !o.is_lowest && <span>Covers requested quantity</span>}
                      </div></ComparisonCell>
                    </tr>)}
                    {missing.map((vendor) => <tr role="row" key={vendor.vendor_id}>
                      <th scope="row" role="rowheader">{vendor.vendor_code}</th>
                      <td role="cell" colSpan={6} className="muted quote-no-offer">No offer</td>
                    </tr>)}
                  </tbody>
                </table>
              </div>
            )}
          </section>;
        })}
      </div>}
  </Card>;
}
