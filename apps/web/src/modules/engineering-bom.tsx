import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/client";
import type { components } from "../api/schema";
import { useDraft } from "../app/drafts";
import { useSession } from "../app/session";
import { Card, Dialog, ErrorAlert, Spinner, useToast } from "../components/ui";
import { AutoTable, AutoView } from "../kit/AutoView";
import { call } from "../kit/http";
import { useRecord } from "../kit/Resource";
import { buildBody, RefPicker, SchemaForm, useBodyFields, validate, type Errors, type Values } from "../kit/SchemaForm";

type Bom = components["schemas"]["BomOut"];
type Line = Bom["lines"][number];
type LineDraft = Pick<Line, "component_item_id" | "quantity_per" | "scrap_factor">;
type LineField = keyof LineDraft;
const lineLabels: Record<LineField, string> = {
  component_item_id: "Component", quantity_per: "Quantity per", scrap_factor: "Scrap factor",
};
const emptyLine: LineDraft = { component_item_id: "", quantity_per: "", scrap_factor: "0" };
const bomPath = "/product/boms/{bom_id}";
const linesPath = "/product/boms/{bom_id}/lines";
const phoneQuery = "(max-width: 767px)";

function subscribePhone(change: () => void) {
  const media = window.matchMedia?.(phoneQuery);
  media?.addEventListener("change", change);
  return () => media?.removeEventListener("change", change);
}

export function useEngineeringPhone() {
  return useSyncExternalStore(subscribePhone, () => window.matchMedia?.(phoneQuery).matches ?? false, () => false);
}

export function BomComponents({ bom }: { bom: Bom }) {
  const lines = bom.lines ?? [];
  const phone = useEngineeringPhone();
  const { can } = useSession();
  const editable = bom.status === "DRAFT" && can("bom.manage");
  const [editor, setEditor] = useState<"desktop" | "phone" | null>(null);
  const saving = useRef(false);
  const toast = useToast();
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: (body: Values) => call<Bom>("PUT", linesPath, { params: { bom_id: bom.bom_id }, body }),
  });

  const open = () => {
    mutation.reset();
    setEditor(phone ? "phone" : "desktop");
  };
  const close = () => {
    if (!saving.current) setEditor(null);
  };
  // SchemaForm and the phone editor clear their draft guards before calling the completion callback.
  const save = async (body: Values) => {
    if (!editable || saving.current) return;
    saving.current = true;
    try {
      const result = await mutation.mutateAsync(body);
      return () => {
        setEditor(null);
        client.setQueryData(["record", bomPath, bom.bom_id], result);
        void client.invalidateQueries({ queryKey: ["list", "/product/boms"] });
        toast("BOM lines saved.");
      };
    } finally {
      saving.current = false;
    }
  };

  return <>
    <AutoView data={bom} omit={["lines"]} />
    <Card title={`Components (${lines.length})`} bodyless
      actions={editable && <button type="button" className="btn" onClick={open}>Edit lines</button>}>
      {phone ? <ComponentCards lines={lines} original={lines} /> :
        <AutoTable label="BOM components" rows={lines} columns={["line_no", "component_code", "component_name", "uom_code", "quantity_per", "scrap_factor"]}
          empty="No components yet." />}
    </Card>
    <div className={editor === "phone" ? "engineering-bom-sheet" : undefined}>
      <style>{bomStyles}</style>
      <Dialog open={editable && editor !== null} title={editor === "phone" ? "Edit BOM components" : "Edit lines"} onClose={close}>
        {editor === "phone"
          ? <PhoneBomEditor original={lines} busy={mutation.isPending} error={mutation.error}
            onSave={save} onClose={close} onChange={() => mutation.reset()} />
          : <SchemaForm method="PUT" path={linesPath} initial={{ lines }} plantField={false}
            submitLabel="Edit lines" busy={mutation.isPending} error={mutation.error} onCancel={close} onSubmit={save} />}
      </Dialog>
    </div>
  </>;
}

function ComponentIdentity({ id, known }: { id: string; known?: Line }) {
  const { data } = useRecord("/product/items/{item_id}", "item_id", known ? undefined : id);
  const code = known?.component_code ?? data?.code;
  const name = known?.component_name ?? data?.name;
  const uom = known?.uom_code ?? data?.uom_code;
  return <div className="strong">{code && name ? `${code} · ${name}` : "Selected component"}{uom ? ` (${uom})` : ""}</div>;
}

function ComponentCards({ lines, original, onEdit, onRemove }: {
  lines: LineDraft[]; original: Line[]; onEdit?: (index: number) => void; onRemove?: (index: number) => void;
}) {
  if (!lines.length) return <div className="card-body muted">No components yet.</div>;
  return <ol className="engineering-component-cards" aria-label="BOM components" role="list">
    {lines.map((line, index) => <li key={line.component_item_id}>
      <ComponentIdentity id={line.component_item_id} known={original.find((item) => item.component_item_id === line.component_item_id)} />
      <dl className="facts">
        <div><dt>Quantity per</dt><dd>{line.quantity_per}</dd></div>
        <div><dt>Scrap factor</dt><dd>{line.scrap_factor || "0"}</dd></div>
      </dl>
      {onEdit && <div className="row">
        <button type="button" className="btn" data-line-focus={index} aria-label={`Edit line ${index + 1}`} onClick={() => onEdit(index)}>Edit</button>
        <button type="button" className="btn btn-ghost" aria-label={`Remove line ${index + 1}`} onClick={() => onRemove?.(index)}>Remove</button>
      </div>}
    </li>)}
  </ol>;
}

function PhoneBomEditor({ original, busy, error, onSave, onClose, onChange }: {
  original: Line[]; busy: boolean; error: unknown; onClose: () => void; onChange: () => void;
  onSave: (body: Values) => Promise<(() => void) | undefined>;
}) {
  const [initial] = useState(() => original.map(({ component_item_id, quantity_per, scrap_factor }) => ({ component_item_id, quantity_per, scrap_factor })));
  const [lines, setLines] = useState(initial);
  const [edit, setEdit] = useState<{ index: number; line: LineDraft } | null>(null);
  const [problems, setProblems] = useState<Errors>({});
  const form = useRef<HTMLFormElement>(null);
  const fieldIds = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const nextFocus = useRef<string | null>(null);
  const changedLine = !!edit && JSON.stringify(edit.line) !== JSON.stringify(lines[edit.index] ?? emptyLine);
  const draft = useDraft(form, changedLine || JSON.stringify(lines) !== JSON.stringify(initial));
  const contract = useBodyFields("PUT", linesPath);
  const lineSpec = contract.data?.find((field) => field.name === "lines");
  const max = lineSpec?.maxItems;
  const focusField = (field: string) => document.getElementById(`${fieldIds}-${field}`)?.focus();

  useLayoutEffect(() => {
    const target = nextFocus.current;
    if (target === null) return;
    nextFocus.current = null;
    if (target === "heading") heading.current?.focus();
    else if (edit) document.getElementById(`${fieldIds}-${target}`)?.focus();
    else (form.current?.querySelector<HTMLElement>(`[data-line-focus="${target}"]`)
      ?? form.current?.querySelector<HTMLElement>("[data-add-line]"))?.focus();
  }, [edit, lines, fieldIds]);

  const openLine = (index: number, field?: LineField, message?: string) => {
    setProblems(field && message ? { [field]: message } : {});
    nextFocus.current = field ?? "heading";
    setEdit({ index, line: lines[index] ?? emptyLine });
  };
  const returnToList = (index: number) => {
    nextFocus.current = String(index);
    setEdit(null);
  };
  const updateLine = (field: LineField, value: string) => {
    setEdit((current) => current && { ...current, line: { ...current.line, [field]: value } });
    setProblems((current) => ({ ...current, [field]: "" }));
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !contract.data || !lineSpec?.fields) return;
    if (edit) {
      const line = { ...edit.line, quantity_per: edit.line.quantity_per.trim(), scrap_factor: edit.line.scrap_factor.trim() };
      const errors = validate(lineSpec.fields, line, { component_item_id: { label: "Component" } });
      if (line.component_item_id && lines.some((entry, index) => index !== edit.index && entry.component_item_id === line.component_item_id)) {
        errors.component_item_id = "Each component may appear only once.";
      }
      setProblems(errors);
      const first = Object.keys(errors)[0];
      if (first) {
        focusField(first);
        return;
      }
      setLines((entries) => [...entries.slice(0, edit.index), line, ...entries.slice(edit.index + 1)]);
      onChange();
      returnToList(edit.index);
      return;
    }
    try {
      const finish = await onSave(buildBody(contract.data, { lines }, { method: "PUT" }));
      if (finish && form.current?.isConnected) {
        draft.markClean();
        finish();
      }
    } catch {
      // The mutation error stays visible alongside the draft.
    }
  };
  const cancelLine = () => {
    if (edit && (!changedLine || window.confirm("Discard changes to this line?"))) returnToList(edit.index);
  };
  const removeLine = (index: number) => {
    onChange();
    nextFocus.current = String(Math.min(index, lines.length - 2));
    setLines((entries) => entries.filter((_, i) => i !== index));
  };
  const problemAttrs = (field: LineField) => ({
    id: `${fieldIds}-${field}`,
    "aria-invalid": !!problems[field] || undefined,
    "aria-describedby": problems[field] ? `${fieldIds}-${field}-error` : undefined,
  });
  const inputError = (field: LineField) => problems[field] &&
    <span className="error" id={`${fieldIds}-${field}-error`} role="alert">{problems[field]}</span>;
  const fieldLinks = error instanceof ApiError ? error.fieldErrors.flatMap(({ loc, msg }) => {
    const start = loc.indexOf("lines");
    const index = loc[start + 1];
    const field = loc[start + 2] as LineField;
    return start >= 0 && typeof index === "number" && lines[index] && Object.hasOwn(lineLabels, field)
      ? [{ index, field, msg }] : [];
  }) : [];

  if (contract.isPending) return <Spinner label="Loading the line editor" />;
  if (contract.error || !lineSpec?.fields) return <ErrorAlert error={contract.error ?? new Error("The line editor is unavailable.")}
    onRetry={() => void contract.refetch()} />;
  return <form ref={form} className="engineering-bom-form" onSubmit={submit} noValidate>
    <div className="engineering-bom-fields stack">
      {!edit && <ErrorAlert error={error} />}
      {!edit && fieldLinks.length > 0 && <ul className="field-error-list">
        {fieldLinks.map(({ index, field, msg }, i) => <li key={i}>
          <button type="button" className="text-link" onClick={() => openLine(index, field, msg)}>
            Line {index + 1} · {lineLabels[field]}
          </button>
        </li>)}
      </ul>}
      {edit ? <>
        <h3 ref={heading} tabIndex={-1}>{edit.index === lines.length ? "Add line" : `Edit line ${edit.index + 1}`}</h3>
        {edit.line.component_item_id && <ComponentIdentity id={edit.line.component_item_id}
          known={original.find((line) => line.component_item_id === edit.line.component_item_id)} />}
        <div className="field">
          <label className="label" htmlFor={problemAttrs("component_item_id").id}>Component</label>
          <RefPicker id={problemAttrs("component_item_id").id} name="component_item_id" value={edit.line.component_item_id}
            required ariaLabel="Component" invalid={!!problems.component_item_id} describedBy={problemAttrs("component_item_id")["aria-describedby"]}
            onChange={(value) => updateLine("component_item_id", value)} />
          {inputError("component_item_id")}
        </div>
        {(["quantity_per", "scrap_factor"] as const).map((field) => <div key={field} className="field">
          <label className="label" htmlFor={problemAttrs(field).id}>{lineLabels[field]}</label>
          <input {...problemAttrs(field)} className="input num" inputMode="decimal" required={field === "quantity_per"}
            value={edit.line[field]} onChange={(event) => updateLine(field, event.target.value)} />
          {inputError(field)}
        </div>)}
      </> : <>
        <fieldset className="schema-form-fields" disabled={busy}>
          <ComponentCards lines={lines} original={original} onEdit={openLine} onRemove={removeLine} />
          <button type="button" className="btn" data-add-line="" disabled={max !== undefined && lines.length >= max}
            onClick={() => openLine(lines.length)}>Add line</button>
        </fieldset>
      </>}
    </div>
    <div className="dialog-foot">
      <button type="button" className="btn" disabled={busy} onClick={edit ? cancelLine : () => {
        if (draft.confirmDiscard()) onClose();
      }}>{edit ? "Back to lines" : "Cancel"}</button>
      <button type="submit" className="btn btn-primary" disabled={busy}>{edit ? "Apply line" : busy ? "Saving…" : "Save lines"}</button>
    </div>
  </form>;
}

// Scoped to the BOM component list and phone dialog.
const bomStyles = `
  .engineering-component-cards { list-style: none; margin: 0; padding: 0; }
  .engineering-component-cards li { display: grid; gap: 10px; padding: 12px 16px; overflow-wrap: anywhere; }
  .engineering-component-cards li + li { border-top: 1px solid var(--line-soft); }
  .engineering-component-cards .facts { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .engineering-component-cards dd { font-variant-numeric: tabular-nums; }
  .engineering-bom-fields { padding: 16px; overflow: auto; min-height: 0; overflow-wrap: anywhere; }
  .engineering-bom-fields .engineering-component-cards li { padding-inline: 0; }
  .engineering-bom-sheet .btn, .engineering-bom-sheet .input, .engineering-bom-sheet .select { min-height: 44px; }
  .engineering-bom-sheet .dialog-body { padding: 0; min-height: 0; }
  .engineering-bom-form { display: flex; flex-direction: column; min-height: 0; flex: 1; }
  .engineering-bom-form .dialog-foot { border-top: 1px solid var(--line-soft); flex-shrink: 0; }
  @media (max-width: 767px) {
    .engineering-bom-sheet .dialog[open] {
      position: fixed; inset: 0; display: flex; flex-direction: column;
      width: 100%; height: 100dvh; max-width: none; max-height: none; margin: 0; border-radius: 0;
    }
    .engineering-bom-sheet .dialog-head { padding: max(10px, env(safe-area-inset-top)) 16px 8px; border-bottom: 1px solid var(--line-soft); }
    .engineering-bom-sheet .dialog-body { flex: 1; }
    .engineering-bom-sheet .dialog-foot { padding: 12px 16px max(12px, env(safe-area-inset-bottom)); }
    .engineering-bom-sheet .dialog-foot .btn { flex: 1; }
  }
`;
