import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Activity, AlertTriangle, RefreshCw } from "lucide-react";
import { Notice } from "../components";
import {
  consoleApi,
  fromKobo,
  needsReauthentication,
  relative,
  when,
  type AuditEvent,
  type ConsoleSession,
  type Health,
  type Metrics,
  type Payment,
} from "./api";

const METRIC_GROUPS: {
  heading: string;
  entries: [string, string][];
}[] = [
  {
    heading: "People",
    entries: [
      ["accounts_seekers", "Seekers"],
      ["accounts_agents", "Agents"],
      ["accounts_new_today", "New today"],
      ["signed_in_accounts", "Accounts with a live session"],
    ],
  },
  {
    heading: "Listings",
    entries: [
      ["properties_published", "Published"],
      ["properties_draft", "Drafts"],
      ["properties_suspended", "Suspended"],
      ["properties_without_pin", "Without a map pin"],
      ["properties_unconfirmed_30d", "Unconfirmed for 30 days"],
      ["properties_edited_today", "Edited today"],
    ],
  },
  {
    heading: "Demand",
    entries: [
      ["inquiries_new", "New inquiries"],
      ["inquiries_total", "Inquiries in total"],
      ["inspections_upcoming", "Upcoming inspections"],
      ["location_shares_live", "Locations being shared now"],
    ],
  },
  {
    heading: "Queues",
    entries: [
      ["queue_reports_open", "Open reports"],
      ["queue_reports_overdue_48h", "Reports older than 48 hours"],
      ["queue_property_verifications", "Property verifications"],
      ["queue_agent_verifications", "Agent verifications"],
    ],
  },
  {
    heading: "Media and access",
    entries: [
      ["photos_uploaded_today", "Photos today"],
      ["videos_uploaded_today", "Videos today"],
      ["uploads_awaiting_cleanup", "Uploads awaiting cleanup"],
      ["administrators_active", "Administrators"],
      ["administrators_without_second_factor", "Without a second factor"],
    ],
  },
];

/// The figures an owner opens the console for, above everything else. Money is
/// shown only to a level that may read payments; the server leaves it out of
/// the response for everyone else.
function Totals({
  metrics,
  finance,
  paymentsOpen,
}: {
  metrics: Metrics;
  finance: boolean;
  paymentsOpen: boolean;
}) {
  const value = (key: string) => Number(metrics.metrics[key] ?? 0);
  const count = (total: number, noun: string) =>
    `${total.toLocaleString("en-NG")} ${noun}${total === 1 ? "" : "s"}`;
  const users = value("accounts_total");
  const seekers = value("accounts_seekers");
  const agents = value("accounts_agents");
  return (
    <section className="console-totals" aria-label="Totals">
      <div className="metric-grid">
        <div className="metric">
          <span className="metric-label">Total users</span>
          <span className="metric-value">{users.toLocaleString("en-NG")}</span>
          <span className="metric-note">
            {count(seekers, "seeker")}, {count(agents, "agent")},{" "}
            {count(users - seekers - agents, "administrator")}. Closed and
            suspended accounts are not counted.
          </span>
        </div>
        {finance && (
          <>
            <div className="metric">
              <span className="metric-label">Total inflow</span>
              <span className="metric-value">
                {fromKobo(value("gross_succeeded_kobo"))}
              </span>
              <span className="metric-note">
                Everything customers have paid NOMA, before refunds.
              </span>
            </div>
            <div className="metric">
              <span className="metric-label">Total outflow</span>
              <span className="metric-value">
                {fromKobo(value("refunded_kobo"))}
              </span>
              <span className="metric-note">
                Refunds to customers. NOMA makes no other payouts.
              </span>
            </div>
            <div className="metric">
              <span className="metric-label">Net</span>
              <span className="metric-value">
                {fromKobo(value("net_recorded_kobo"))}
              </span>
              <span className="metric-note">
                {metrics.notes.net_recorded_kobo}
              </span>
            </div>
          </>
        )}
      </div>
      {finance && (
        <p className="fine-print">
          {!paymentsOpen && "Payments are not switched on yet. "}
          Rent, deposits and purchase money pass directly between people, so
          they never appear here.
        </p>
      )}
    </section>
  );
}

export function Overview({ session }: { session: ConsoleSession }) {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    setError("");
    Promise.all([
      consoleApi<Metrics>("/metrics"),
      consoleApi<Health>("/health"),
    ])
      .then(([nextMetrics, nextHealth]) => {
        setMetrics(nextMetrics);
        setHealth(nextHealth);
      })
      .catch((reason) => setError((reason as Error).message));
  }, []);

  useEffect(load, [load]);

  const value = (key: string) => metrics?.metrics?.[key] ?? 0;

  return (
    <>
      <div className="console-heading">
        <div>
          <h1>Overview</h1>
          <p className="muted">
            What is happening on NOMA right now, counted exactly as labelled.
          </p>
        </div>
        <button className="button outline" onClick={load}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>
      {error && <Notice>{error}</Notice>}
      {metrics && health && (
        <Totals
          metrics={metrics}
          finance={session.capabilities.view_finance}
          paymentsOpen={health.payments_enabled}
        />
      )}
      {health && <HealthStrip health={health} />}
      {metrics &&
        METRIC_GROUPS.map((group) => (
          <section key={group.heading} className="console-metrics">
            <h2>{group.heading}</h2>
            <div className="metric-grid">
              {group.entries.map(([key, label]) => (
                <div className="metric" key={key}>
                  <span className="metric-value">
                    {Number(value(key)).toLocaleString("en-NG")}
                  </span>
                  <span className="metric-label">{label}</span>
                  {metrics.notes[key] && (
                    <span className="metric-note">{metrics.notes[key]}</span>
                  )}
                </div>
              ))}
            </div>
          </section>
        ))}
    </>
  );
}

function HealthStrip({ health }: { health: Health }) {
  const items: [string, boolean, string][] = [
    ["Database", health.database, "Reachable"],
    ["Email delivery", health.email_configured, "Configured"],
    ["Maps", health.maps_configured, "Configured"],
    ["Payments", health.payments_enabled, "Open"],
  ];
  return (
    <section className="health-strip">
      <h2>
        <Activity size={16} /> Service
      </h2>
      <div className="health-items">
        {items.map(([label, ok, suffix]) => (
          <span key={label} className={ok ? "ok" : "off"}>
            {label}: {ok ? suffix : "not configured"}
          </span>
        ))}
      </div>
      {health.queues.oldest_open_report && (
        <p className="fine-print">
          Oldest open report:{" "}
          {relative(String(health.queues.oldest_open_report))}.
        </p>
      )}
      <SavedSearchAlerts upkeep={health.upkeep} />
    </section>
  );
}

/// Saved-search alerts run on a timer. This shows whether they are moving and
/// lets an operator run the pass at the moment they notice they are not,
/// rather than wait an hour to find out whether the timer recovers.
function SavedSearchAlerts({ upkeep }: { upkeep: Record<string, number> }) {
  const watching = upkeep.saved_searches_with_alerts ?? 0;
  const due = upkeep.saved_search_alerts_due ?? 0;
  const [state, setState] = useState<"idle" | "running">("idle");
  const [result, setResult] = useState("");

  async function run() {
    setState("running");
    setResult("");
    try {
      const response = await consoleApi<{ searches_alerted: number }>(
        "/maintenance/saved-search-alerts",
        { method: "POST" },
      );
      setResult(
        response.searches_alerted === 0
          ? "Nothing new matched any saved search."
          : `${response.searches_alerted} saved ${response.searches_alerted === 1 ? "search" : "searches"} alerted.`,
      );
    } catch (reason) {
      setResult((reason as Error).message);
    } finally {
      setState("idle");
    }
  }

  return (
    <div className="upkeep-row">
      <p className="fine-print">
        Saved-search alerts: {watching} watching, {due} due a check.
      </p>
      <button
        type="button"
        className="button outline small"
        disabled={state === "running"}
        onClick={() => void run()}
      >
        {state === "running" ? "Running\u2026" : "Run the alert pass now"}
      </button>
      {result && <p className="fine-print">{result}</p>}
    </div>
  );
}

type QueueKind =
  | "reports"
  | "property-verifications"
  | "agents"
  | "properties"
  | "unconfirmed"
  | "missing-pins"
  | "users";

const QUEUES: { kind: QueueKind; label: string; evidence?: boolean }[] = [
  { kind: "reports", label: "Reports" },
  {
    kind: "property-verifications",
    label: "Property verification",
    evidence: true,
  },
  { kind: "agents", label: "Agent verification", evidence: true },
  { kind: "unconfirmed", label: "Unconfirmed listings" },
  { kind: "missing-pins", label: "Missing map pins" },
  { kind: "properties", label: "All live listings" },
  { kind: "users", label: "Accounts" },
];

export function Queues({ session }: { session: ConsoleSession }) {
  const [kind, setKind] = useState<QueueKind>("reports");
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(() => {
    setBusy(true);
    setError("");
    consoleApi<{ data: Record<string, unknown>[] }>(`/queue/${kind}`)
      .then((body) => setRows(body.data))
      .catch((reason) => {
        setRows([]);
        setError((reason as Error).message);
      })
      .finally(() => setBusy(false));
  }, [kind]);

  useEffect(load, [load]);

  async function act(
    path: string,
    body: Record<string, unknown>,
    method = "POST",
  ) {
    setError("");
    setNote("");
    try {
      await consoleApi(path, { method, body: JSON.stringify(body) });
      setNote("Done, and recorded in the history.");
      load();
    } catch (reason) {
      setError(
        needsReauthentication(reason)
          ? "That action needs a fresh second factor. Lock the console and open it again, then retry."
          : (reason as Error).message,
      );
    }
  }

  const visible = QUEUES.filter(
    (queue) => !queue.evidence || session.capabilities.view_evidence,
  );

  return (
    <>
      <div className="console-heading">
        <div>
          <h1>Review queues</h1>
          <p className="muted">
            Opening the verification queues is recorded, because they contain
            documents people submitted about themselves.
          </p>
        </div>
        <button className="button outline" onClick={load}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>
      <div className="queue-tabs" role="tablist">
        {visible.map((queue) => (
          <button
            key={queue.kind}
            role="tab"
            aria-selected={kind === queue.kind}
            className={kind === queue.kind ? "active" : ""}
            onClick={() => setKind(queue.kind)}
          >
            {queue.label}
          </button>
        ))}
      </div>
      {note && <Notice>{note}</Notice>}
      {error && <Notice>{error}</Notice>}
      {busy ? (
        <p>Loading…</p>
      ) : rows.length === 0 ? (
        <div className="console-empty">
          <h2>Nothing waiting.</h2>
          <p className="muted">This queue is empty.</p>
        </div>
      ) : (
        <div className="queue-rows">
          {rows.map((row, index) => (
            <QueueRow
              key={String(row.id ?? index)}
              kind={kind}
              row={row}
              session={session}
              onAct={act}
            />
          ))}
        </div>
      )}
    </>
  );
}

function QueueRow({
  kind,
  row,
  session,
  onAct,
}: {
  kind: QueueKind;
  row: Record<string, unknown>;
  session: ConsoleSession;
  onAct: (
    path: string,
    body: Record<string, unknown>,
    method?: string,
  ) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const text = (key: string) =>
    row[key] === null || row[key] === undefined ? "" : String(row[key]);
  const id = text("id");
  const canModerate = session.capabilities.moderate;

  return (
    <article className="queue-row">
      <header>
        <strong>
          {text("title") ||
            text("property") ||
            text("name") ||
            text("category") ||
            "Item"}
        </strong>
        <span className="muted">{when(text("created_at"))}</span>
      </header>
      <dl>
        {Object.entries(row)
          .filter(
            ([key]) =>
              !["id", "application_id", "created_at", "listings"].includes(key),
          )
          .map(([key, value]) => (
            <div key={key}>
              <dt>{key.replace(/_/g, " ")}</dt>
              <dd>
                {value === null || value === undefined || value === ""
                  ? "—"
                  : typeof value === "boolean"
                    ? value
                      ? "yes"
                      : "no"
                    : String(value)}
              </dd>
            </div>
          ))}
      </dl>
      {text("slug") && (
        <Link className="text-link" to={`/properties/${text("slug")}`}>
          Open the public listing
        </Link>
      )}
      {canModerate && (
        <div className="queue-actions">
          <label>
            Reason (recorded)
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              minLength={5}
              maxLength={2000}
              placeholder="Why you are taking this action"
            />
          </label>
          <div className="queue-buttons">
            {kind === "reports" && (
              <>
                <button
                  type="button"
                  className="button olive small"
                  disabled={reason.trim().length < 5}
                  onClick={() =>
                    void onAct(
                      `/reports/${id}`,
                      { action: "resolved", reason },
                      "PATCH",
                    )
                  }
                >
                  Resolve
                </button>
                <button
                  type="button"
                  className="button outline small"
                  disabled={reason.trim().length < 5}
                  onClick={() =>
                    void onAct(
                      `/reports/${id}`,
                      { action: "dismissed", reason },
                      "PATCH",
                    )
                  }
                >
                  Dismiss
                </button>
                {text("property_id") && (
                  <button
                    type="button"
                    className="button danger small"
                    disabled={reason.trim().length < 5}
                    onClick={() =>
                      void onAct(`/reviews/${text("property_id")}`, {
                        target_type: "property",
                        action: "suspend",
                        reason,
                      })
                    }
                  >
                    Suspend the listing
                  </button>
                )}
              </>
            )}
            {kind === "property-verifications" && (
              <>
                <button
                  type="button"
                  className="button olive small"
                  disabled={reason.trim().length < 5}
                  onClick={() =>
                    void onAct(`/reviews/${id}`, {
                      target_type: "property",
                      action: "verify",
                      reason,
                    })
                  }
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="button outline small"
                  disabled={reason.trim().length < 5}
                  onClick={() =>
                    void onAct(`/reviews/${id}`, {
                      target_type: "property",
                      action: "reject_verification",
                      reason,
                    })
                  }
                >
                  Reject
                </button>
              </>
            )}
            {kind === "agents" && (
              <>
                <button
                  type="button"
                  className="button olive small"
                  disabled={reason.trim().length < 5}
                  onClick={() =>
                    void onAct(`/reviews/${id}`, {
                      target_type: "agent",
                      action: "verify",
                      reason,
                    })
                  }
                >
                  Verify the agent
                </button>
                <button
                  type="button"
                  className="button outline small"
                  disabled={reason.trim().length < 5}
                  onClick={() =>
                    void onAct(`/reviews/${id}`, {
                      target_type: "agent",
                      action: "reject",
                      reason,
                    })
                  }
                >
                  Reject
                </button>
              </>
            )}
            {kind === "properties" && (
              <>
                <button
                  type="button"
                  className="button danger small"
                  disabled={reason.trim().length < 5}
                  onClick={() =>
                    void onAct(`/reviews/${id}`, {
                      target_type: "property",
                      action: "suspend",
                      reason,
                    })
                  }
                >
                  Suspend
                </button>
                <button
                  type="button"
                  className="button outline small"
                  disabled={reason.trim().length < 5}
                  onClick={() =>
                    void onAct(`/reviews/${id}`, {
                      target_type: "property",
                      action: "restore",
                      reason,
                    })
                  }
                >
                  Restore to draft
                </button>
              </>
            )}
            {kind === "users" && row.is_administrator !== true && (
              <>
                <button
                  type="button"
                  className="button danger small"
                  disabled={reason.trim().length < 5}
                  onClick={() =>
                    void onAct(
                      `/users/${id}`,
                      { action: "suspend", reason },
                      "PATCH",
                    )
                  }
                >
                  Suspend the account
                </button>
                <button
                  type="button"
                  className="button outline small"
                  disabled={reason.trim().length < 5}
                  onClick={() =>
                    void onAct(
                      `/users/${id}`,
                      { action: "reactivate", reason },
                      "PATCH",
                    )
                  }
                >
                  Reactivate
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {!canModerate && (
        <p className="fine-print">
          Your access level is read-only for this queue.
        </p>
      )}
    </article>
  );
}

export function Finance({ session }: { session: ConsoleSession }) {
  const [payments, setPayments] = useState<Payment[]>([]);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [reason, setReason] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    setError("");
    consoleApi<{ data: Payment[]; note: string }>("/finance")
      .then((body) => {
        setPayments(body.data);
        setNote(body.note);
      })
      .catch((reason) => setError((reason as Error).message));
  }, []);

  useEffect(load, [load]);

  async function refund(id: string) {
    setError("");
    try {
      const body = await consoleApi<{ note: string }>(`/finance/${id}/refund`, {
        method: "POST",
        body: JSON.stringify({ reason: reason[id] || "" }),
      });
      setNote(body.note);
      load();
    } catch (reason) {
      setError(
        needsReauthentication(reason)
          ? "Recording a refund needs a fresh second factor. Lock the console and open it again, then retry."
          : (reason as Error).message,
      );
    }
  }

  return (
    <>
      <div className="console-heading">
        <div>
          <h1>Payments</h1>
          <p className="muted">{note}</p>
        </div>
        <button className="button outline" onClick={load}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>
      {error && <Notice>{error}</Notice>}
      {payments.length === 0 ? (
        <div className="console-empty">
          <h2>No payments recorded.</h2>
          <p className="muted">
            Paid features are closed, so nothing has been charged. Listing a
            property and contacting a lister are free.
          </p>
        </div>
      ) : (
        <table className="console-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Customer</th>
              <th>Product</th>
              <th>Amount</th>
              <th>Status</th>
              <th>Reference</th>
              {session.capabilities.manage_finance && <th>Refund</th>}
            </tr>
          </thead>
          <tbody>
            {payments.map((payment) => (
              <tr key={payment.id}>
                <td>{when(payment.created_at)}</td>
                <td>{payment.customer}</td>
                <td>{payment.product}</td>
                <td>{fromKobo(payment.amount_kobo)}</td>
                <td>
                  <span className={`pill ${payment.status}`}>
                    {payment.status}
                  </span>
                </td>
                <td className="mono">{payment.reference}</td>
                {session.capabilities.manage_finance && (
                  <td>
                    {payment.status === "succeeded" ? (
                      <div className="refund-cell">
                        <input
                          value={reason[payment.id] || ""}
                          onChange={(event) =>
                            setReason((old) => ({
                              ...old,
                              [payment.id]: event.target.value,
                            }))
                          }
                          placeholder="Reason"
                          aria-label={`Refund reason for ${payment.reference}`}
                        />
                        <button
                          className="button outline small"
                          disabled={
                            (reason[payment.id] || "").trim().length < 5
                          }
                          onClick={() => void refund(payment.id)}
                        >
                          Record
                        </button>
                      </div>
                    ) : (
                      "—"
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {session.capabilities.manage_finance && payments.length > 0 && (
        <p className="fine-print">
          <AlertTriangle size={13} /> Recording a refund here updates NOMA's own
          record and withdraws whatever the payment bought. The money itself
          moves in the payment provider's dashboard.
        </p>
      )}
    </>
  );
}

export function Audit(_: { session: ConsoleSession }) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [scope, setScope] = useState<"all" | "own">("own");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);

  const load = useCallback(async (next?: string) => {
    setBusy(true);
    setError("");
    try {
      const body = await consoleApi<{
        data: AuditEvent[];
        next_cursor: string | null;
        scope: "all" | "own";
      }>(`/audit${next ? `?cursor=${encodeURIComponent(next)}` : ""}`);
      setEvents((old) => (next ? [...old, ...body.data] : body.data));
      setCursor(body.next_cursor);
      setScope(body.scope);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <div className="console-heading">
        <div>
          <h1>History</h1>
          <p className="muted">
            {scope === "all"
              ? "Every administrative action, including who opened submitted evidence."
              : "Your own administrative actions. Only an owner can read the whole history."}
          </p>
        </div>
      </div>
      <p className="fine-print">
        This record cannot be edited or deleted, including by an owner and
        including from this console.
      </p>
      {error && <Notice>{error}</Notice>}
      <ol className="audit-list">
        {events.map((event) => (
          <li key={event.id}>
            <div className="audit-head">
              <strong>{event.action.replace(/_/g, " ")}</strong>
              <span className="muted">{when(event.created_at)}</span>
            </div>
            <p className="muted">
              {event.actor}
              {event.level ? ` · ${event.level}` : ""} · {event.target_type}
              {event.ip_prefix ? ` · ${event.ip_prefix}` : ""}
            </p>
            {Object.keys(event.detail || {}).length > 0 && (
              <pre>{JSON.stringify(event.detail, null, 2)}</pre>
            )}
          </li>
        ))}
      </ol>
      {busy && <p>Loading…</p>}
      {cursor && !busy && (
        <button className="button outline" onClick={() => void load(cursor)}>
          Show earlier actions
        </button>
      )}
      {!busy && events.length === 0 && (
        <div className="console-empty">
          <h2>Nothing recorded yet.</h2>
        </div>
      )}
    </>
  );
}
