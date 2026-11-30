import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ApiError, api, unwrap, type Schemas } from "../api/client";
import { useCanOpen, useSession } from "../app/session";
import { Badge, Card, Dialog, EmptyState, ErrorAlert, Field, Notice, Spinner, StatusBadge } from "../components/ui";
import { ActionButton } from "../kit/Resource";
import { dateTime } from "../lib/format";

function matches(search: string, values: (string | null)[]) {
  const term = search.trim().toLowerCase();
  return !term || values.some((value) => value?.toLowerCase().includes(term));
}

const errorStyle = { minWidth: "12ch", maxWidth: "34ch", overflowWrap: "anywhere" } as const;
const denied = (error: unknown) => error instanceof ApiError && error.status === 403;
type GspJob = Schemas["GspJobOut"];

export function AdminJobMonitor() {
  const notifications = useQuery({
    queryKey: ["admin", "jobs", "notifications"],
    queryFn: () => unwrap(api.GET("/api/v1/admin/jobs")),
    retry: false,
  });
  const gsp = useQuery({
    queryKey: ["admin", "jobs", "gsp"],
    queryFn: () => unwrap(api.GET("/api/v1/admin/gsp-jobs")),
    retry: false,
  });
  const canOpen = useCanOpen();
  const { can } = useSession();
  const cache = useQueryClient();
  const [noticeSearch, setNoticeSearch] = useState("");
  const [gspSearch, setGspSearch] = useState("");
  const [retryJob, setRetryJob] = useState<GspJob | null>(null);
  const [feedback, setFeedback] = useState<{ job: GspJob; outcome: string | null } | null>(null);
  const retryInFlight = useRef(false);
  const retry = useMutation({
    mutationFn: (job: GspJob) => unwrap(api.POST("/api/v1/admin/gsp-jobs/{job_id}/retry", {
      params: { path: { job_id: job.job_id } },
    })),
    retry: false,
    onSuccess: (response, job) => {
      const outcome = typeof response?.outcome === "string" ? response.outcome.trim() : "";
      setFeedback({ job, outcome: outcome || null });
      setRetryJob(null);
      void gsp.refetch();
      void cache.invalidateQueries({ queryKey: ["einvoice", job.invoice_id] });
      void cache.invalidateQueries({ queryKey: ["record", "/sales/invoices/{invoice_id}", job.invoice_id] });
      void cache.invalidateQueries({ queryKey: ["list", "/sales/invoices"] });
    },
    onError: (error) => {
      if (error instanceof ApiError && (error.status === 0 || error.status === 409 || error.status >= 500)) void gsp.refetch();
    },
    onSettled: () => { retryInFlight.current = false; },
  });
  const eligible = !!retryJob && can("admin") && !gsp.error && !gsp.isFetching &&
    gsp.data?.some((row) => row.job_id === retryJob.job_id && row.status === "FAILED");
  const closeRetry = () => { if (!retryInFlight.current && !retry.isPending) setRetryJob(null); };
  const busy = notifications.isFetching || gsp.isFetching;
  const queue = notifications.data;
  const listedNotices = queue?.failures.filter((row) => matches(noticeSearch, [row.channel, row.status, row.template_code, row.recipient, row.last_error])) ?? [];
  const listedJobs = gsp.data?.filter((row) => matches(gspSearch, [row.invoice_no, row.operation, row.status, row.last_error])) ?? [];

  return (
    <>
      <div className="row">
        <button type="button" className="btn" disabled={busy} onClick={() => {
          void notifications.refetch();
          void gsp.refetch();
        }}>Refresh jobs</button>
        {busy && <span className="small muted" role="status">Refreshing job lists…</span>}
        <ActionButton action={{ label: "Run the whole queue now", method: "POST", path: "/admin/jobs/run", permission: "admin", confirm: "Run one cycle of the company's jobs now (the worker also does this on its own)? To put one failed message back in the queue, use Retry on its row." }} record={{}} />
        <ActionButton action={{ label: "SLA sweep", method: "POST", path: "/approvals/sla-sweep", permission: "admin", confirm: "Send approval reminders and escalate overdue steps now?" }} record={{}} />
      </div>
      {!denied(notifications.error) && <Card title="Notification queue" bodyless>
        {notifications.isPending ? <div className="card-body"><Spinner label="Loading notification queue" /></div>
          : notifications.error ? <div className="card-body"><ErrorAlert error={notifications.error} title="Could not load the notification queue" onRetry={() => void notifications.refetch()} /></div>
          : queue && <>
            <div className="card-body stack">
              <div className="row">
                <Badge tone="info">Outbox waiting: {queue.outbox_waiting}</Badge>
                <Badge tone={queue.outbox_failed ? "bad" : "ok"}>Outbox failed: {queue.outbox_failed}</Badge>
              </div>
              {Object.keys(queue.queue ?? {}).length > 0 && <dl className="facts">
                {Object.entries(queue.queue).map(([state, count]) => <div key={state}><dt>{state}</dt><dd>{count}</dd></div>)}
              </dl>}
              {queue.failures.length > 0 && <>
                <div className="filters">
                  <Field label="Search notification issues"><input className="input" type="search" value={noticeSearch} onChange={(event) => setNoticeSearch(event.target.value)} /></Field>
                </div>
                <span className="small muted" role="status">{listedNotices.length} of {queue.failures.length} returned notification issues</span>
              </>}
            </div>
            {listedNotices.length === 0 ? <EmptyState title={queue.failures.length ? "No notification issues match this search" : "No notification issues reported"} /> : (
              <div className="table-wrap" role="region" aria-label="Notification issues" tabIndex={0}>
                <table className="table">
                  <thead><tr><th scope="col">Notification</th><th scope="col">Status</th><th scope="col" className="num">Attempts</th><th scope="col">Last error</th><th scope="col">Created</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                  <tbody>{listedNotices.map((row) => (
                    <tr key={row.notification_id}>
                      <td><span className="strong">{row.template_code}</span><span className="sub">{[row.channel, row.recipient].filter(Boolean).join(" · ")}</span></td>
                      <td><StatusBadge status={row.status} /></td>
                      <td className="num">{row.attempt_count}</td>
                      <td style={errorStyle}>{row.last_error ?? "—"}</td>
                      <td>{dateTime(row.created_at)}</td>
                      <td>{row.channel !== "IN_APP" && (row.status === "FAILED" || row.status === "SKIPPED") && (
                        <ActionButton action={{
                          label: "Retry", method: "POST", path: "/admin/notifications/{notification_id}/retry", permission: "admin",
                          confirm: `Put ${row.template_code} (${row.channel}${row.recipient ? ` · ${row.recipient}` : ""}) back in the notification queue?`,
                        }} record={row} />
                      )}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </>}
      </Card>}
      {!denied(gsp.error) && <Card title="E-invoice / e-way bill jobs" bodyless>
        <div role="status" aria-atomic="true">
          {feedback && <div className="card-body">
            <Notice tone={feedback.outcome === "DONE" ? "ok" : feedback.outcome === "FAILED" ? "warn" : "info"}>
              Retry outcome for {feedback.job.invoice_no ?? feedback.job.job_id} ({feedback.job.operation.replaceAll("_", " ")}): {feedback.outcome ??
                "the provider outcome was not confirmed."}
            </Notice>
          </div>}
        </div>
        {gsp.isPending ? <div className="card-body"><Spinner label="Loading GST portal jobs" /></div>
          : gsp.error ? <div className="card-body"><ErrorAlert error={gsp.error} title="Could not load GST portal jobs" onRetry={() => void gsp.refetch()} /></div>
          : <>
            {gsp.data.length > 0 && <div className="card-body stack">
              <div className="filters">
                <Field label="Search GST portal jobs"><input className="input" type="search" value={gspSearch} onChange={(event) => setGspSearch(event.target.value)} /></Field>
              </div>
              <span className="small muted" role="status">{listedJobs.length} of {gsp.data.length} returned GST portal jobs</span>
            </div>}
            {listedJobs.length === 0 ? <EmptyState title={gsp.data.length ? "No GST portal jobs match this search" : "No GST portal jobs"} /> : (
              <div className="table-wrap" role="region" aria-label="GST portal jobs" tabIndex={0}>
                <table className="table">
                  <thead><tr><th scope="col">Invoice / operation</th><th scope="col">Status</th><th scope="col" className="num">Attempts</th><th scope="col">Last error</th><th scope="col">Timing</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                  <tbody>{listedJobs.map((row) => {
                    const invoice = `/sales/invoices/${row.invoice_id}`;
                    return (
                      <tr key={row.job_id}>
                        <td>
                          {row.invoice_id && canOpen(invoice)
                            ? <Link to={invoice} className="strong">{row.invoice_no ?? "Open invoice"}</Link>
                            : <span className="strong">{row.invoice_no ?? "—"}</span>}
                          <span className="sub">{row.operation.replaceAll("_", " ")}</span>
                        </td>
                        <td><StatusBadge status={row.status} /></td>
                        <td className="num">{row.attempt_count}</td>
                        <td style={errorStyle}>{row.last_error ?? "—"}</td>
                        <td>
                          {dateTime(row.created_at)}
                          {row.next_attempt_at && <span className="sub">Next attempt {dateTime(row.next_attempt_at)}</span>}
                        </td>
                        <td>{row.status === "FAILED" && can("admin") && <button type="button" className="btn" disabled={gsp.isFetching || retry.isPending}
                          onClick={() => { retry.reset(); setRetryJob(row); }}>Retry</button>}</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            )}
          </>}
      </Card>}
      <Dialog open={retryJob !== null} title="Retry" onClose={closeRetry} footer={
        <>
          <button type="button" className="btn" disabled={retry.isPending} onClick={closeRetry}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!eligible || retry.isPending || retry.isError}
            onClick={() => {
              if (!retryJob || !eligible || retryInFlight.current || retry.isPending || retry.isError) return;
              retryInFlight.current = true;
              setFeedback(null);
              retry.mutate(retryJob);
            }}>{retry.isPending ? "Retrying…" : "Retry"}</button>
        </>
      }>
        {retryJob && <div className="stack" style={{ overflowWrap: "anywhere" }}>
          <p>Try {retryJob.operation.replaceAll("_", " ").toLowerCase()} again now{retryJob.invoice_no ? ` for invoice ${retryJob.invoice_no}` : ""}?</p>
          {retryJob.last_error && <p>Last error: {retryJob.last_error}</p>}
          <ErrorAlert error={retry.error} title="Could not retry the GST portal job" />
          {!eligible && !gsp.isFetching && !retry.error && <Notice tone="warn">This job is no longer available to retry. Refresh the job list to check its status.</Notice>}
        </div>}
      </Dialog>
    </>
  );
}
