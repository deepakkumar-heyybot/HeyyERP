/** FE-P0-003, FE-P0-004, FE-P0-008, FE-P1-031: body building, validation, plant scope, action contracts. */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { Dialog } from "../components/ui";
import { SessionContext } from "../app/session";
import { validPlant } from "../app/session";
import { buildBody, initialValues, validate, SchemaForm } from "../kit/SchemaForm";
import { ActionButton, contractState, missingPathParams, ListPage, DetailPage } from "../kit/Resource";
import { bodyFields, type FieldSpec } from "../kit/spec";
import { businessDate, fromLocalInput, toLocalInput } from "../lib/format";
import { parseOffset } from "../lib/useListParams";
import { ids, json, makeSession, mockFetch, on, plant, renderWith } from "./utils";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

const f = (over: Partial<FieldSpec>): FieldSpec => ({ name: "x", label: "X", kind: "text", required: false, requiredKey: false, nullable: false, ...over });

describe("FE-P0-004 body building", () => {
  const fields: FieldSpec[] = [
    f({ name: "active", kind: "boolean" }),
    f({ name: "msme", kind: "boolean", default: false }),
    f({ name: "note", kind: "textarea", nullable: true }),
    f({ name: "rate", kind: "decimal", nullable: true }),
    f({ name: "code", kind: "text", required: true, requiredKey: true }),
    f({ name: "due", kind: "date", requiredKey: true, nullable: true }),
    f({ name: "tags", kind: "refs" }),
  ];

  it("POST: untouched checkbox is left out, required nullable key is sent as null, decimals stay strings", () => {
    const v = initialValues(fields, {});
    expect(v.active).toBeUndefined();
    expect(buildBody(fields, { ...v, code: "A1", rate: "12.50" }, { method: "POST" }))
      .toEqual({ msme: false, code: "A1", rate: "12.50", due: null });
  });

  it("POST: an emptied collection the person touched is sent as []; untouched is left out", () => {
    const v = { ...initialValues(fields, {}), code: "A1" };
    expect(buildBody(fields, v, { method: "POST" })).not.toHaveProperty("tags");
    expect(buildBody(fields, v, { method: "POST", touched: new Set(["tags"]) })).toHaveProperty("tags", []);
  });

  it("PATCH: sends only changes; clearing an optional field sends null; unchanged prefill is not resent", () => {
    const record = { active: true, msme: false, note: "old", rate: "5.00", code: "A1", due: "2026-11-01", tags: ["t1"] };
    const opened = initialValues(fields, {}, record);
    expect(buildBody(fields, opened, { method: "PATCH", initial: opened })).toEqual({});
    const edited = { ...opened, note: "", active: false };
    expect(buildBody(fields, edited, { method: "PATCH", initial: opened })).toEqual({ note: null, active: false });
  });

  it("PUT: a complete replacement, cleared optional fields as null", () => {
    const opened = initialValues(fields, {}, { active: true, note: "n", code: "A1", due: "2026-11-01", tags: [] });
    const body = buildBody(fields, { ...opened, note: "" }, { method: "PUT", initial: opened });
    expect(body).toEqual({ active: true, msme: false, note: null, rate: null, code: "A1", due: "2026-11-01", tags: [] });
  });

  it("required values, ranges and patterns are checked before sending", () => {
    const spec: FieldSpec[] = [
      f({ name: "code", required: true, requiredKey: true, minLength: 2 }),
      f({ name: "gstin", label: "GSTIN", pattern: "^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$" }),
      f({ name: "lines", kind: "lines", required: true, requiredKey: true, minItems: 1, maxItems: 2, fields: [
        f({ name: "quantity", kind: "decimal", required: true, requiredKey: true, exclusiveMinimum: 0 }),
      ] }),
    ];
    const errs = validate(spec, { code: "A", gstin: "27ABCDE1234F1Z", lines: [{ quantity: "2" }, { quantity: "-1" }] });
    expect(errs).toEqual({ code: "At least 2 characters.", gstin: "GSTIN is not in the expected format.", "lines.1.quantity": "Must be more than 0." });
    expect(validate(spec, { code: "AB", gstin: "", lines: [] })).toEqual({ lines: "Add at least 1 line." });
  });

  it("FE-P1-031: a timestamp edited in IST round-trips to the same instant", () => {
    vi.stubEnv("TZ", "Asia/Kolkata");
    const iso = "2026-11-19T04:30:00.000Z";
    const local = toLocalInput(iso);
    expect(fromLocalInput(local)).toBe(iso);
  });

  it("FE-P2-015: the business date is IST, not UTC, just after midnight", () => {
    expect(businessDate(new Date("2026-11-18T18:35:00Z"))).toBe("2026-11-19");
  });

  it("reads constraints and nullability from the real OpenAPI schema", async () => {
    const issue = await bodyFields("POST", "/inventory/issues");
    const lines = issue!.find((x) => x.name === "lines")!;
    expect(lines).toMatchObject({ kind: "lines", minItems: 1, maxItems: 50, required: true });
    expect(lines.fields!.find((x) => x.name === "quantity")).toMatchObject({ kind: "decimal", exclusiveMinimum: 0, maximum: 1000000000 });
    expect(issue!.find((x) => x.name === "reference")).toMatchObject({ nullable: true, required: false });
    expect(issue!.find((x) => x.name === "purpose")).toMatchObject({ minLength: 3, maxLength: 200 });
  });
});

describe("FE-P0-003 plant scope", () => {
  const plants = [plant(ids.plantA, "PA"), plant(ids.plantB, "PB")];
  it("uses a stored plant only when it is still one of the person's plants", () => {
    expect(validPlant(ids.plantB, plants)).toBe(ids.plantB);
    expect(validPlant("00000000-0000-4000-8000-0000000000ff", plants)).toBeNull();
    expect(validPlant(null, [plants[0]])).toBe(ids.plantA);
  });

  it("lists send the chosen plant where the endpoint declares unit_id, and a bad offset starts at the first page", async () => {
    expect(parseOffset("50")).toBe(50);
    expect(parseOffset("-5")).toBe(0);
    expect(parseOffset("2.5")).toBe(0);
    expect(parseOffset("99999999")).toBe(0);
    const fx = mockFetch(on("GET", "/api/v1/org/stores", () => json({ items: [{ store_id: "s1", code: "RM", name: "Raw" }], total: 1, limit: 50, offset: 0 })));
    renderWith(<ListPage title="Stores" path="/org/stores" columns={[{ key: "code" }]} />, { path: "/?offset=abc" });
    await screen.findByText("RM");
    expect(fx.calls[0].query).toMatchObject({ unit_id: ids.plantA, offset: "0", limit: "50" });
  });

  it("a record outside the person's plants shows the API's 404 safely", async () => {
    mockFetch(on("GET", /\/api\/v1\/procurement\/indents\/.+/, () => json({ detail: "Indent not found" }, 404)));
    renderWith(<DetailPage path="/procurement/indents/{indent_id}" idParam="indent_id" crumbs={[]} title={(r) => String(r.indent_no)} />,
      { path: "/x/00000000-0000-4000-8000-000000000999", route: "/x/:id" });
    expect(await screen.findByText("Indent not found")).toBeInTheDocument();
    expect(screen.getByText("Not available")).toBeInTheDocument();
  });

  it("switching plant clears an open draft so nothing from the old plant is sent", async () => {
    const fx = mockFetch(
      on("GET", "/api/v1/org/units", () => json({ items: [{ unit_id: ids.plantA, code: "PA", name: "A" }, { unit_id: ids.plantB, code: "PB", name: "B" }], total: 2, limit: 200, offset: 0 })),
      on("POST", "/api/v1/org/stores", (req) => json(req.body, 201)),
    );
    const onSubmit = vi.fn();
    function Harness() {
      const [s, setS] = useState(makeSession());
      return (
        <SessionContext.Provider value={s}>
          <button type="button" onClick={() => setS({ ...s, plantId: ids.plantB, plant: s.plants[1], scopeVersion: s.scopeVersion + 1 })}>switch plant</button>
          <SchemaForm method="POST" path="/org/stores" onSubmit={onSubmit} />
        </SessionContext.Provider>
      );
    }
    renderWith(<Harness />);
    const code = await screen.findByLabelText(/^Code/);
    await userEvent.type(code, "RM9");
    await waitFor(() => expect(screen.getByLabelText(/^Plant/)).toHaveValue(ids.plantA));
    await userEvent.click(screen.getByRole("button", { name: "switch plant" }));
    expect(await screen.findByText(/You switched the plant to PB/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Code/)).toHaveValue("");
    await waitFor(() => expect(screen.getByLabelText(/^Plant/)).toHaveValue(ids.plantB));
    expect(fx.writes()).toHaveLength(0);
  });
});

describe("FE-P0-008 action contracts", () => {
  it("classifies loading, unavailable, no-body and body separately", () => {
    expect(contractState({ isPending: true, error: null, data: undefined })).toBe("pending");
    expect(contractState({ isPending: false, error: new Error("x"), data: undefined })).toBe("unavailable");
    expect(contractState({ isPending: false, error: null, data: null })).toBe("no-body");
    expect(contractState({ isPending: false, error: null, data: [f({})] })).toBe("body");
    expect(missingPathParams("/product/items/{item_id}/policies/{unit_id}", { item_id: "i" })).toEqual(["unit_id"]);
  });

  it("an action pointing at a missing endpoint is reported, never sent as a bodyless request", async () => {
    const fx = mockFetch();
    renderWith(<ActionButton action={{ label: "Do it", method: "POST", path: "/not/a/real/endpoint" }} record={{}} />, { session: makeSession() });
    await userEvent.click(screen.getByRole("button", { name: "Do it" }));
    expect((await screen.findAllByText(/This action is not available/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /^Do it$/, hidden: false })).toBeInTheDocument();
    expect(within(screen.getByRole("dialog", { hidden: true })).queryByRole("button", { name: "Do it" })).toBeNull();
    expect(fx.writes()).toHaveLength(0);
  });

  it("a required path value chosen in the dialog blocks the request until filled, then the exact path and body are sent", async () => {
    const fx = mockFetch(
      on("GET", "/api/v1/org/units", () => json({ items: [{ unit_id: ids.plantA, code: "PA", name: "A" }], total: 1, limit: 200, offset: 0 })),
      on("PUT", /\/api\/v1\/product\/items\/.+\/policies\/.+/, (req) => json({ ...(req.body as object) })),
    );
    renderWith(<ActionButton record={{ item_id: "item-1" }} action={{ label: "Set policy", method: "PUT", path: "/product/items/{item_id}/policies/{unit_id}", pathInputs: [{ name: "unit_id", label: "Plant" }] }} />,
      { session: makeSession({ permissions: [] }) });
    await userEvent.click(screen.getByRole("button", { name: "Set policy" }));
    const dialog = await screen.findByRole("dialog", { hidden: true });
    const submit = await within(dialog).findByRole("button", { name: "Set policy", hidden: true });
    expect(submit).toBeDisabled();
    expect(within(dialog).getByText(/Choose plant first/)).toBeInTheDocument();
    await userEvent.selectOptions(await within(dialog).findByLabelText("Plant *"), ids.plantA);
    await waitFor(() => expect(submit).not.toBeDisabled());
    await userEvent.click(submit);
    await waitFor(() => expect(fx.writes()).toHaveLength(1));
    expect(fx.writes()[0].path).toBe(`/api/v1/product/items/item-1/policies/${ids.plantA}`);
  });
});

it("enforces decimal boundaries without floating point rounding and rejects unsafe JSON integers", () => {
  const fields = [f({ name: "amount", kind: "decimal", maximum: 10000000000 }),
    f({ name: "small", kind: "decimal", exclusiveMaximum: 1e-8 }), f({ name: "sequence", kind: "integer" })];
  expect(validate(fields, { amount: "10000000000.0000000001", small: "0.00000001", sequence: "9007199254740993" })).toEqual({
    amount: "Must be at most 10000000000.", small: "Must be less than 1e-8.", sequence: "Enter a whole number within the supported range.",
  });
  const safe = { amount: "9999999999.9999999999", small: "0.0000000099999999", sequence: "10" };
  expect(validate(fields, safe)).toEqual({});
  expect(buildBody(fields, safe)).toEqual({ ...safe, sequence: 10 });
  expect(() => buildBody(fields, { ...safe, sequence: "9007199254740993" })).toThrow();
});

it("restores focus to the opener when an open dialog unmounts", () => {
  function Fixture() {
    const [open, setOpen] = useState(false);
    return <><button onClick={() => setOpen(true)}>Open editor</button>
      {open && <Dialog open title="Editor" onClose={() => setOpen(false)}><input aria-label="Draft" /></Dialog>}</>;
  }
  renderWith(<Fixture />);
  const opener = screen.getByRole("button", { name: "Open editor" });
  opener.focus();
  fireEvent.click(opener);
  screen.getByRole("textbox", { name: "Draft" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(opener).toHaveFocus();
});
