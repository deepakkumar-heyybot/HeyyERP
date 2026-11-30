import { useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError } from "../api/client";
import type { components } from "../api/schema";
import { useDraft } from "../app/drafts";
import { useSession } from "../app/session";
import { Card, Dialog, ErrorAlert, Field, Spinner } from "../components/ui";
import { call } from "../kit/http";
import { useWriteGuard } from "../kit/useWriteGuard";
import { decimalUnits } from "../lib/decimal";

type StandardIn = components["schemas"]["StandardIn"];
type StandardOut = components["schemas"]["StandardOut"];

export function StandardCostSection({ itemId, itemCode }: { itemId: string; itemCode: string }) {
  const [mode, setMode] = useState<"set" | "clear" | null>(null);
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState("");
  const [lastUpdate, setLastUpdate] = useState<StandardOut>();
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const fieldErrorId = useId();
  const draft = useDraft(form, mode === "set" && value !== "");
  const write = useWriteGuard("finance:standard-cost:" + itemId);
  const mutation = useMutation({
    mutationFn: (body: StandardIn) => write.save(() => call<StandardOut>(
      "PUT", "/finance/costing/standard/{item_id}", { params: { item_id: itemId }, body },
    )),
  });

  const open = (next: "set" | "clear") => {
    mutation.reset();
    setValue("");
    setProblem("");
    setMode(next);
  };
  const close = () => {
    if (!saving.current) setMode(null);
  };
  const save = async (body: StandardIn) => {
    if (saving.current || write.attempt) return;
    saving.current = true;
    try {
      const result = await mutation.mutateAsync(body);
      draft.markClean();
      setLastUpdate(result);
      setMode(null);
    } catch {
      // Keep the confirmation or entered value open for recovery.
    } finally {
      saving.current = false;
    }
  };
  const setCost = (event: FormEvent) => {
    event.preventDefault();
    if (mode !== "set") return;
    const cost = value.trim();
    if (!/^-?\d+(\.\d+)?$/.test(cost)) {
      setProblem(cost ? "Enter a decimal amount." : "Enter a standard cost.");
      input.current?.focus();
      return;
    }
    const units = decimalUnits(cost, 6);
    if (units === null || units < 0n || units > 1_000_000_000_000n) {
      setProblem("Enter a cost from ₹0 to ₹10,00,000 with up to six decimal places.");
      input.current?.focus();
      return;
    }
    void save({ standard_cost: cost });
  };
  const busy = mutation.isPending;
  const verify = write.attempt === "verify";
  const mayWrite = !write.attempt && !busy;
  const verifyNotice = verify && <p role="alert">The update may have been saved. Close this dialog and verify the current cost with Finance.</p>;
  const cancel = () => { if (!saving.current && draft.confirmDiscard()) close(); };

  return <Card title="Standard cost">
    <div className="row">
      <button type="button" className="btn" disabled={!mayWrite} onClick={() => open("set")}>Set standard cost</button>
      <button type="button" className="btn" disabled={!mayWrite} onClick={() => open("clear")}>Clear standard cost</button>
    </div>
    {verify && !mode && <div className="stack"><p role="alert">The update may have been saved. Check the current cost with Finance before sending another update.</p>
      <div><button type="button" className="btn" onClick={write.acknowledge}>I verified the current cost</button></div>
    </div>}
    <div role="status">
      {lastUpdate && <p className="small" style={{ marginBottom: 0 }}>
        {lastUpdate.standard_cost === null ? "Standard cost cleared." : `Standard cost set to ₹${lastUpdate.standard_cost}.`}
      </p>}
    </div>
    <Dialog title="Set standard cost" open={mode === "set"} onClose={close}>
      <ErrorAlert error={mutation.error} />
      {verifyNotice}
      <form className="stack" ref={form} onSubmit={setCost} noValidate>
        <Field label="Standard cost (₹)">
          <input ref={input} className="input num" value={value} inputMode="decimal" required disabled={busy}
            aria-invalid={!!problem || undefined} aria-describedby={problem ? fieldErrorId : undefined}
            onChange={(event) => { setValue(event.target.value); setProblem(""); }} />
        </Field>
        {problem && <p className="error" id={fieldErrorId} role="alert">{problem}</p>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={cancel} disabled={busy}>{verify ? "Close" : "Cancel"}</button>
          <button type="submit" className="btn btn-primary" disabled={!mayWrite}>{busy ? "Setting cost…" : "Set standard cost"}</button>
        </div>
      </form>
    </Dialog>
    <Dialog title="Clear standard cost" open={mode === "clear"} onClose={close} footer={<>
      <button type="button" className="btn" onClick={close} disabled={busy} autoFocus>Cancel</button>
      <button type="button" className="btn btn-danger" disabled={!mayWrite}
        onClick={() => { if (mode === "clear") void save({ standard_cost: null }); }}>
        {busy ? "Clearing cost…" : "Confirm clear"}
      </button>
    </>}>
      <p style={{ margin: 0 }}>Clear the configured standard cost for <strong>{itemCode}</strong>?</p>
      <ErrorAlert error={mutation.error} />
      {verifyNotice}
    </Dialog>
  </Card>;
}

export function LotCostSection({ lotId }: { lotId: string }) {
  const { hasModule, plantId } = useSession();
  const allowed = hasModule("finance");
  const cost = useQuery({
    queryKey: ["lot-cost", lotId, plantId],
    queryFn: () => call<components["schemas"]["LotCost"]>("GET", "/finance/costing/lots/{prod_lot_id}", {
      params: { prod_lot_id: lotId },
    }),
    enabled: allowed && !!lotId,
    retry: false,
  });
  const status = cost.error instanceof ApiError ? cost.error.status : null;
  if (!allowed || !lotId || status === 403) return null;
  const data = cost.data;
  return <Card title="Cost of this lot">
    {cost.isPending ? <Spinner label="Loading lot cost" />
      : status === 404 ? <p className="muted">Not costed yet.</p>
      : cost.error ? <ErrorAlert error={cost.error} onRetry={() => void cost.refetch()} />
      : data && <dl className="facts" style={{ overflowWrap: "anywhere", fontVariantNumeric: "tabular-nums" }}>
        <div><dt>Lot</dt><dd className="mono">{data.lot_no}</dd></div>
        <div><dt>Quantity</dt><dd>{data.quantity}</dd></div>
        <div><dt>Material cost</dt><dd>{exactCost(data.material_cost)}</dd></div>
        <div><dt>Conversion cost</dt><dd>{exactCost(data.conversion_cost)}</dd></div>
        <div><dt>Total cost</dt><dd className="strong">{exactCost(data.total_cost)}</dd></div>
        <div><dt>Unit cost</dt><dd>{exactCost(data.unit_cost)}</dd></div>
        <div><dt>Cost basis</dt><dd>{data.cost_basis === "ACTUAL" ? "Actual" : data.cost_basis === "STANDARD" ? "Standard" : data.cost_basis ?? "—"}</dd></div>
        <div><dt>Variance</dt><dd>{exactCost(data.variance)}</dd></div>
      </dl>}
  </Card>;
}

function exactCost(value: string | null) {
  if (value === null) return "—";
  return value.startsWith("-") ? `−₹${value.slice(1)}` : `₹${value}`;
}
