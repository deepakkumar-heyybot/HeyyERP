import { Link } from "react-router-dom";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import {
  ClipboardList, Factory, FileText, PackageCheck, Receipt, ShieldCheck, ShoppingCart, Truck, Warehouse,
  type LucideIcon,
} from "lucide-react";
import { call, rowsOf } from "../../kit/http";
import { useCanOpen, useSession } from "../../app/session";
import { Card, EmptyState } from "../ui";
import { DashboardStatus } from "./DashboardWidgets";
import {
  FLOW_STAGES, WORK_QUEUES, ignoresPlant, listCountKey, listCountQuery,
  type FlowStage, type ListCount, type WorkQueue,
} from "../../lib/workQueues";

type CountState = { value: number | null; pending: boolean; error: boolean; refetch: () => void };

const FLOW_STAGE_ICONS: Record<FlowStage["id"], LucideIcon> = {
  indent: ClipboardList,
  po: ShoppingCart,
  grn: PackageCheck,
  stores: Warehouse,
  production: Factory,
  quality: ShieldCheck,
  dispatch: Truck,
  invoice: FileText,
  receipt: Receipt,
};

/** Fetch the server totals for a set of list counts, de-duplicated by query key. */
function useListTotals(counts: ListCount[], plantId: string | null): Map<string, UseQueryResult<number>> {
  const unique = new Map<string, ListCount>();
  for (const count of counts) unique.set(JSON.stringify(listCountKey(count, plantId)), count);
  const entries = [...unique.entries()];
  const results = useQueries({
    queries: entries.map(([, count]) => ({
      queryKey: listCountKey(count, plantId),
      queryFn: async () => {
        const { total } = rowsOf(await call("GET", count.path, { query: listCountQuery(count, plantId) }));
        if (total === null) throw new Error("The list did not return a total.");
        return total;
      },
    })),
  });
  return new Map(entries.map(([key], index) => [key, results[index]]));
}

function sumTotals(counts: ListCount[], plantId: string | null, totals: Map<string, UseQueryResult<number>>): CountState {
  const results = counts.map((count) => totals.get(JSON.stringify(listCountKey(count, plantId))));
  const pending = results.some((result) => !result || result.isPending);
  const error = results.some((result) => result?.isError);
  const value = pending || error ? null : results.reduce((sum, result) => sum + (result?.data ?? 0), 0);
  return { value, pending, error, refetch: () => results.forEach((result) => void result?.refetch()) };
}

/**
 * "Work waiting in your areas": permission-derived record counts, not personal assignments.
 * A queue is shown only when the person has the module to read it, the permission to act on it,
 * and can open the destination screen.
 */
export function WorkQueuesCard() {
  const { hasModule, can, plantId } = useSession();
  const canOpen = useCanOpen();
  const visible = WORK_QUEUES.filter((queue) => hasModule(queue.module) && can(queue.permission) && canOpen(queue.to));
  const totals = useListTotals(visible.flatMap((queue) => queue.counts), plantId);
  const rows = visible.map((queue) => ({ queue, state: sumTotals(queue.counts, plantId, totals) }));
  // Records needing action first; failed loads stay visible so the person can retry.
  const ordered = [...rows].sort((a, b) => rank(b) - rank(a));
  const clear = rows.filter((row) => row.state.value === 0).length;

  return (
    <Card title="Work waiting in your areas" className="dashboard-queue-card" bodyless
      actions={<span className="small muted">Record counts in your plant scope · not personal assignments</span>}>
      {!visible.length ? <div className="card-body"><EmptyState title="No work queues for your permissions">Queues appear for records your role can act on, such as receipts, dispatches or bills.</EmptyState></div> : (
        <ul className="dashboard-queue-list" aria-label="Work queues">
          {ordered.map(({ queue, state }) => <QueueRow key={queue.id} queue={queue} state={state} plantId={plantId} />)}
        </ul>
      )}
      {visible.length > 0 && clear === visible.length && <p className="dashboard-queue-footnote" role="status">Every queue is clear right now.</p>}
    </Card>
  );
}

function rank({ state, queue }: { state: CountState; queue: WorkQueue }) {
  if (state.error) return 3;
  if (state.value && queue.tone === "critical") return 2;
  if (state.value) return 1;
  return 0;
}

function QueueRow({ queue, state, plantId }: { queue: WorkQueue; state: CountState; plantId: string | null }) {
  const allPlants = ignoresPlant(queue.counts, plantId);
  const tone = state.value ? queue.tone : "good";
  const badge = state.value ? (queue.tone === "critical" ? "Act now" : queue.tone === "brand" ? "In progress" : "Open") : "Clear";
  return (
    <li className={`dashboard-queue-row${state.value === 0 ? " is-clear" : ""}`}>
      {state.pending ? <span className="skeleton dashboard-queue-skeleton" role="status" aria-label="Loading work queue" />
        : state.error ? <DashboardStatus tone="neutral">Unavailable</DashboardStatus>
          : <DashboardStatus tone={tone}>{badge}</DashboardStatus>}
      <span className="dashboard-queue-copy">
        {state.error ? <span>Could not load: {queue.label(2)}</span>
          : <Link to={queue.to}><strong>{state.value ?? "…"}</strong> {queue.label(state.value ?? 2)}</Link>}
        {allPlants && <small>All plants in your access; this list cannot be filtered by plant.</small>}
      </span>
      {state.error && <button type="button" className="btn btn-sm" onClick={state.refetch} aria-label={`Retry ${queue.label(2)}`}>Retry</button>}
    </li>
  );
}

/** Values computed in Home.tsx from datasets it already loads. */
export type FlowDatasets = Partial<Record<NonNullable<FlowStage["dataset"]>, CountState>>;

/**
 * Plant flow from indent to receipt (BRD §2, §4). Only stages with a countable API and a module grant
 * are drawn; a stage with no supported figure (finished-goods value) is left out rather than estimated.
 */
export function OrderToCashFlow({ datasets }: { datasets: FlowDatasets }) {
  const { hasModule, plantId } = useSession();
  const canOpen = useCanOpen();
  const stages = FLOW_STAGES.filter((stage) => hasModule(stage.module) && canOpen(stage.to));
  const totals = useListTotals(stages.flatMap((stage) => stage.counts ?? []), plantId);
  if (stages.length < 3) return null;
  const mixedScope = stages.some((stage) => ignoresPlant(stage.counts, plantId));

  return (
    <Card title="Plant flow · order to cash" className="dashboard-flow-card"
      actions={<span className="small muted">Select a stage to open its list</span>}>
      <ol className="dashboard-flow" aria-label="Plant flow stages">
        {stages.map((stage) => {
          const state = stage.counts ? sumTotals(stage.counts, plantId, totals) : datasets[stage.dataset!];
          const value = state?.value ?? null;
          const tone = state?.error || value === null ? "neutral" : value > 0 ? "attention" : "good";
          const StageIcon = FLOW_STAGE_ICONS[stage.id];
          return (
            <li key={stage.id} className={`dashboard-flow-stage dashboard-flow-${tone}`}>
              <Link to={stage.to} className="dashboard-flow-link" aria-label={`${stage.label}: ${state?.pending ? "loading" : state?.error || value === null ? "unavailable" : `${value} ${stage.note}`}`}>
                <span className="dashboard-flow-index" aria-hidden="true"><StageIcon size={18} strokeWidth={2} /></span>
                <span className="dashboard-flow-label">{stage.label}</span>
                <span className="dashboard-flow-value">{state?.pending ? "…" : state?.error || value === null ? "—" : value}</span>
                <span className="dashboard-flow-note">{state?.error ? "could not load" : stage.note}</span>
              </Link>
            </li>
          );
        })}
      </ol>
      <p className="dashboard-chart-note dashboard-flow-footnote">
        Counts come from the live lists behind each stage. Finished-goods value is not shown because no supported total exists.
        {mixedScope ? " Some stages cover all plants in your access because their lists cannot be filtered by plant." : ""}
      </p>
    </Card>
  );
}
