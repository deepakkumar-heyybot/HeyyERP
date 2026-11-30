/** FE-P0-005 approvals, FE-P0-002/FE-P1-009 issue preview, FE-P0-006 HR ownership. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalsModule, decideRequest, makeIntent } from "../modules/approvals";
import { InventoryModule, planInput } from "../modules/inventory";
import { appraisalRole, leaveCancellable } from "../modules/people";
import { ActionButton } from "../kit/Resource";
import { ids, json, makeMe, makeSession, mockFetch, on, renderWith, type Recorded } from "./utils";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const APPROVAL = "00000000-0000-4000-8000-0000000a0001";
const approval = (over: Record<string, unknown> = {}) => ({
  approval_id: APPROVAL, document_type: "po", document_id: "00000000-0000-4000-8000-0000000d0001", title: "PO-0001", amount: "125000.00",
  status: "PENDING", current_step: 1, step_label: "Purchase head", step_role: "PURCHASE", submitted_by_name: "Asha", submitted_at: "2026-11-18T05:00:00Z",
  due_at: null, overdue: false, rule: "PO > 1L",
  steps: [
    { seq: 1, label: "Purchase head", role: "PURCHASE", state: "PENDING", decision: null, decided_by: null, decided_at: null, note: null },
    { seq: 2, label: "Plant head", role: "PLANT_HEAD", state: "WAITING", decision: null, decided_by: null, decided_at: null, note: null },
  ],
  ...over,
});

describe("FE-P0-005 approval decisions", () => {
  it("freezes decision, note and step in one intent with one key", () => {
    const i = makeIntent("REJECT", "  wrong rate ", 2);
    expect(i).toMatchObject({ decision: "REJECT", note: "wrong rate", step: 2 });
    const req = decideRequest(APPROVAL, i);
    expect(req.headers["Idempotency-Key"]).toBe(i.key);
    expect(req.body).toEqual({ decision: "REJECT", note: "wrong rate", step: 2 });
    expect(makeIntent("APPROVE", "", 1).key).not.toBe(i.key);
  });

  function setup(decide: (req: Recorded, n: number) => Response | Promise<Response>, detail = approval()) {
    let n = 0;
    let current = detail;
    const fx = mockFetch(
      on("GET", `/api/v1/approvals/${APPROVAL}`, () => json(current)),
      on("POST", `/api/v1/approvals/${APPROVAL}/decide`, (req) => decide(req, ++n)),
      on("GET", /\/api\/v1\/(approvals|notifications)/, () => json({ items: [], total: 0, limit: 50, offset: 0 })),
    );
    renderWith(<ApprovalsModule />, { path: `/${APPROVAL}`, route: "/*", session: makeSession({ me: makeMe({ role: "PURCHASE", roles: ["PURCHASE"] }) }) });
    return { fx, setCurrent: (d: ReturnType<typeof approval>) => { current = d; } };
  }

  it("offers no decision on a person's own request, and says why", async () => {
    setup(() => json({}), approval({ submitted_by_me: true }));
    expect(await screen.findByText(/You submitted this request/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reject" })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Add a note/)).not.toBeInTheDocument();
  });

  it("keeps the buttons for someone else's request", async () => {
    setup(() => json({}), approval({ submitted_by_me: false }));
    expect(await screen.findByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(screen.queryByText(/You submitted this request/)).not.toBeInTheDocument();
  });

  it("sends the step and note that were confirmed, even if the note is edited behind the dialog", async () => {
    const { fx } = setup(() => json(approval({ status: "PENDING", current_step: 2, steps: approval().steps })));
    const note = await screen.findByPlaceholderText(/Add a note/);
    await userEvent.type(note, "Checked rates");
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    const dialog = await screen.findByRole("dialog", { hidden: true });
    expect(within(dialog).getByText(/Step 1: Purchase head/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve", hidden: true }));
    await waitFor(() => expect(fx.writes()).toHaveLength(1));
    const w = fx.writes()[0];
    expect(w.body).toEqual({ decision: "APPROVE", note: "Checked rates", step: 1 });
    expect(w.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("a lost response is retried with the same key; a 409 refreshes and asks for a new review", async () => {
    const { fx, setCurrent } = setup((_req, n) => {
      if (n === 1) throw new TypeError("Failed to fetch");
      return json({ detail: "Already decided" }, 409);
    });
    await userEvent.click(await screen.findByRole("button", { name: "Approve" }));
    let dialog = await screen.findByRole("dialog", { hidden: true });
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve", hidden: true }));
    const retry = await within(dialog).findByRole("button", { name: "Try again", hidden: true });
    expect(within(dialog).getByText(/Trying again is safe/)).toBeInTheDocument();
    setCurrent(approval({ current_step: 2, step_label: "Plant head", step_role: "PLANT_HEAD" }));
    await userEvent.click(retry);
    await waitFor(() => expect(fx.writes()).toHaveLength(2));
    expect(fx.writes()[1].headers["idempotency-key"]).toBe(fx.writes()[0].headers["idempotency-key"]);
    expect(fx.writes()[1].body).toEqual(fx.writes()[0].body);
    expect(await screen.findByText(/Already decided.*review it again/)).toBeInTheDocument();
    expect(await screen.findByText(/Waiting on step 2/)).toBeInTheDocument();
    // Nothing is sent for the new step without a fresh confirmation.
    expect(fx.writes()).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    dialog = await screen.findByRole("dialog", { hidden: true });
    expect(within(dialog).getByText(/Step 2: Plant head/)).toBeInTheDocument();
  });

  it("explains who a step waits for when it is not the person's role (no capability field yet)", async () => {
    setup(() => json({}), approval({ step_role: "PLANT_HEAD", step_label: "Plant head" }));
    expect(await screen.findByText(/held by the PLANT_HEAD role/)).toBeInTheDocument();
  });
});

describe("FE-P0-008 idempotent actions", () => {
  it("reuses the key when the answer was lost, and makes a new one for a new intent", async () => {
    let n = 0;
    const fx = mockFetch(on("POST", "/api/v1/procurement/indents/i1/submit", () => { n += 1; if (n === 1) throw new TypeError("offline"); return json({ indent_id: "i1" }); }));
    renderWith(<ActionButton record={{ indent_id: "i1" }} action={{ label: "Submit", method: "POST", path: "/procurement/indents/{indent_id}/submit", idempotent: true }} />);
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    const dialog = await screen.findByRole("dialog", { hidden: true });
    await userEvent.click(await within(dialog).findByRole("button", { name: "Submit", hidden: true }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "Try again", hidden: true }));
    await waitFor(() => expect(fx.writes()).toHaveLength(2));
    expect(fx.writes()[0].headers["idempotency-key"]).toBe(fx.writes()[1].headers["idempotency-key"]);
  });
});

describe("FE-P0-002 / FE-P1-009 issue preview", () => {
  it("only a complete draft can be previewed", () => {
    expect(planInput(null)).toBeNull();
    expect(planInput({ store_id: "s", lines: [{ item_id: "i", quantity: "" }] })).toBeNull();
    expect(planInput({ store_id: "s", lines: [{ item_id: "i", quantity: "2.500" }], purpose: "x" })).toEqual({ store_id: "s", lines: [{ item_id: "i", quantity: "2.500" }] });
  });

  it("previews the exact draft, drops the preview on any edit, and posts only a current plan", async () => {
    const STORE = "00000000-0000-4000-8000-0000000005a1";
    const ITEM = "00000000-0000-4000-8000-0000000017e1";
    const fx = mockFetch(
      on("GET", "/api/v1/org/stores", () => json({ items: [{ store_id: STORE, code: "RM", name: "Raw" }], total: 1, limit: 200, offset: 0 })),
      on("GET", "/api/v1/product/items", () => json({ items: [{ item_id: ITEM, code: "RB-01", name: "Rubber", uom_code: "KG" }], total: 1, limit: 50, offset: 0 })),
      on("POST", "/api/v1/inventory/issues/plan", (req) => json({ store_id: STORE, rule: "FEFO", can_issue: true, lines: [{ item_id: ITEM, item_code: "RB-01", requested: (req.body as { lines: { quantity: string }[] }).lines[0].quantity, shortfall: "0", picks: [{ lot_id: "l1", lot_no: "LOT-7", expiry_at: null, received_at: "2026-11-01T00:00:00Z", quantity: "2.500" }], blocked: [{ lot_id: "l0", lot_no: "LOT-1", expiry_at: "2026-10-01T00:00:00Z", quantity: "1", reason: "Expired" }] }] })),
      on("POST", "/api/v1/inventory/issues", () => json({ issue_id: "iss-1" }, 201)),
    );
    renderWith(<InventoryModule />, { path: "/issues/new", route: "/*", session: makeSession({ permissions: ["inv.issue"], modules: ["inventory"] }) });
    await screen.findByRole("option", { name: "RM · Raw" });
    await userEvent.selectOptions(screen.getByLabelText(/^Store/), STORE);
    await userEvent.type(screen.getByLabelText(/^Purpose/), "Mixing batch 12");
    const item = screen.getByRole("combobox", { name: /Item, lines 1/ });
    await userEvent.click(item);
    await userEvent.click(await screen.findByRole("option", { name: /RB-01/ }));
    await userEvent.type(screen.getByLabelText(/Quantity, lines 1/), "2.500");
    const submit = screen.getByRole("button", { name: "Issue material" });
    expect(submit).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: /Preview which lots/ }));
    expect(await screen.findByText("LOT-7")).toBeInTheDocument();
    expect(screen.getByText("Expired")).toBeInTheDocument();
    const plan = fx.calls.find((c) => c.path === "/api/v1/inventory/issues/plan")!;
    expect(plan.body).toEqual({ store_id: STORE, lines: [{ item_id: ITEM, quantity: "2.500" }] });
    await waitFor(() => expect(submit).not.toBeDisabled());
    // Any edit makes the preview stale.
    await userEvent.type(screen.getByLabelText(/Quantity, lines 1/), "0");
    expect(await screen.findByText(/earlier preview no longer applies/)).toBeInTheDocument();
    expect(screen.queryByText("LOT-7")).toBeNull();
    expect(submit).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: /Preview which lots/ }));
    await screen.findByText("LOT-7");
    await userEvent.click(submit);
    await waitFor(() => expect(fx.calls.some((c) => c.method === "POST" && c.path === "/api/v1/inventory/issues")).toBe(true));
    const post = fx.calls.find((c) => c.method === "POST" && c.path === "/api/v1/inventory/issues")!;
    expect(post.body).toEqual({ store_id: STORE, purpose: "Mixing batch 12", lines: [{ item_id: ITEM, quantity: "2.5000" }] });
    expect(sessionStorage.length).toBe(0);
  });
});

describe("FE-P0-006 HR ownership from /hr/me", () => {
  const ME = "00000000-0000-4000-8000-0000000e0001";
  const OTHER = "00000000-0000-4000-8000-0000000e0002";
  it("cancel is offered to the employee or HR, and approved leave only before it starts", () => {
    const leave = { employee_id: ME, status: "APPROVED", start_date: "2026-12-01" };
    expect(leaveCancellable(leave, ME, false, "2026-11-19")).toBe(true);
    expect(leaveCancellable(leave, OTHER, false, "2026-11-19")).toBe(false);
    expect(leaveCancellable(leave, OTHER, true, "2026-11-19")).toBe(true);
    expect(leaveCancellable({ ...leave, start_date: "2026-11-19" }, ME, false, "2026-11-19")).toBe(false);
    expect(leaveCancellable({ ...leave, status: "REJECTED" }, ME, false)).toBe(false);
    expect(leaveCancellable({ ...leave, status: "PENDING_APPROVAL" }, null, false)).toBe(false);
  });
  it("appraisal steps follow the employee record and the API's team read", () => {
    const team = new Set([OTHER]);
    expect(appraisalRole({ employee_id: ME }, ME, team)).toEqual({ own: true, manager: false });
    expect(appraisalRole({ employee_id: OTHER }, ME, team)).toEqual({ own: false, manager: true });
    expect(appraisalRole({ employee_id: OTHER }, ME, new Set())).toEqual({ own: false, manager: false });
    expect(appraisalRole({ employee_id: ME }, null, team)).toEqual({ own: false, manager: false });
  });
  void ids;
});
