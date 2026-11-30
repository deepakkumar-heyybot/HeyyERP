/** "Shipped, not invoiced" must ask for dispatches without an invoice: status stays DISPATCHED. */
import { describe, expect, it } from "vitest";
import { FLOW_STAGES, WORK_QUEUES, listCountQuery } from "../lib/workQueues";

describe("dispatches waiting for an invoice", () => {
  it.each([
    ["the work queue", WORK_QUEUES.find((q) => q.id === "dispatches-to-invoice")],
    ["the invoice stage of the flow", FLOW_STAGES.find((s) => s.id === "invoice")],
  ])("%s counts and opens only those without an invoice", (_name, entry) => {
    expect(entry?.counts).toHaveLength(1);
    expect(listCountQuery(entry!.counts![0], null)).toMatchObject({ status: "DISPATCHED", invoiced: false });
    expect(entry!.to).toBe("/sales/dispatches?status=DISPATCHED&invoiced=false");
  });
});
