import { Link } from "react-router-dom";
import type { components } from "../api/schema";
import { useCanOpen } from "../app/session";
import { AutoTable, Facts } from "../kit/AutoView";
import { dateTime, humanize } from "../lib/format";

type Trace = components["schemas"]["Trace"];

const documents: Readonly<Record<string, string>> = {
  GRN: "/inventory/grns",
  ISSUE: "/inventory/issues",
  TRANSFER: "/inventory/transfers",
  COUNT: "/inventory/counts",
};

export function StockLotTrace({ trace }: { trace: Trace }) {
  const canOpen = useCanOpen();
  const origin = trace.origin;
  return <div className="card-body stack">
    {origin && <section>
      <h3>Supplier receipt</h3>
      <Facts data={{
        grn_no: origin.grn_no, po_no: origin.po_no, vendor: origin.vendor, supplier_dc_no: origin.supplier_dc_no,
        received_at: origin.received_at, received_qty: origin.received_qty, accepted_qty: origin.accepted_qty, rejected_qty: origin.rejected_qty,
      }} />
    </section>}
    <section>
      <h3>Stock movements</h3>
      {trace.moves?.length ? <div className="table-wrap" role="region" tabIndex={0} aria-label="Stock movements">
        <table className="table">
          <thead><tr><th scope="col">When</th><th scope="col">Movement</th><th scope="col">Document</th><th scope="col" className="num">Quantity</th></tr></thead>
          <tbody>{trace.moves.map((move, index) => {
            const base = documents[move.reference_type];
            const to = base && move.document_no ? `${base}/${move.reference_id}` : null;
            return <tr key={`${move.reference_id}/${index}`}>
              <td>{dateTime(move.occurred_at)}</td><th scope="row">{humanize(move.movement_type)}</th>
              <td>{to && canOpen(to) ? <Link to={to}>{move.document_no}</Link> : move.document_no ?? humanize(move.reference_type)}</td>
              <td className="num">{move.quantity}</td>
            </tr>;
          })}</tbody>
        </table>
      </div> : <p className="muted">No stock movements recorded.</p>}
    </section>
    {!!trace.links?.length && <section>
      <h3>Related lots from transfers</h3>
      <AutoTable rows={trace.links.map(({ lot_id, ...row }) => ({
        ...row, linked_lot_id: lot_id, direction: humanize(row.direction),
      }))}
        columns={["lot_no", "direction", "store_code", "transfer_no", "quantity"]} label="Related lots from transfers"
        rowLink={(r) => {
          const to = r.linked_lot_id ? `/inventory/lots/${r.linked_lot_id}` : null;
          return to && canOpen(to) ? to : null;
        }} />
    </section>}
  </div>;
}
