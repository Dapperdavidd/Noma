import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowRight, BellOff, BellRing, Trash2 } from "lucide-react";
import { api } from "../api";
import { Notice } from "../components";
import { usePageMeta } from "../meta";

export type SavedSearch = {
  id: string;
  name: string;
  summary: string;
  query: string;
  alerts_enabled: boolean;
  frequency: "hourly" | "daily" | "weekly";
  last_alert_at: string | null;
  last_match_count: number;
  created_at: string;
};

const CADENCE: Record<SavedSearch["frequency"], string> = {
  hourly: "As they appear (checked hourly)",
  daily: "Once a day",
  weekly: "Once a week",
};

function when(value: string | null) {
  if (!value) return "not yet";
  return new Date(value).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function SavedSearches() {
  const [items, setItems] = useState<SavedSearch[] | null>(null);
  usePageMeta({ title: "Saved searches | NOMA", noindex: true });
  const [emailEnabled, setEmailEnabled] = useState(true);
  const [limit, setLimit] = useState(25);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const found = await api<{
      data: SavedSearch[];
      email_enabled: boolean;
      limit: number;
    }>("/saved-searches");
    setItems(found.data);
    setEmailEnabled(found.email_enabled);
    setLimit(found.limit);
  }, []);

  useEffect(() => {
    void load().catch((reason) => setError((reason as Error).message));
  }, [load]);

  async function change(id: string, body: Record<string, unknown>) {
    setBusy(id);
    setError("");
    try {
      await api(`/saved-searches/${id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function remove(search: SavedSearch) {
    if (
      !window.confirm(
        `Delete the saved search “${search.name}”? Any alerts for it stop.`,
      )
    )
      return;
    setBusy(search.id);
    setError("");
    try {
      await api(`/saved-searches/${search.id}`, { method: "DELETE" });
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function changeEmail(next: boolean) {
    setError("");
    try {
      await api("/saved-searches/email", {
        method: "PUT",
        body: JSON.stringify({ email_saved_searches: next }),
      });
      setEmailEnabled(next);
    } catch (reason) {
      setError((reason as Error).message);
    }
  }

  return (
    <section className="saved-searches">
      <h1>Saved searches</h1>
      <p className="lede">
        Keep a search and NOMA will tell you when something new matches it.
        Alerts are off until you switch them on, and you can stop any of them at
        any time.
      </p>
      {error && <Notice error>{error}</Notice>}

      {!items ? (
        !error && <div className="skeleton" />
      ) : items.length === 0 ? (
        <div className="empty-state">
          <p>You have not saved a search yet.</p>
          <p className="fine-print">
            Search for what you are looking for, then press “Save this search”
            above the results.
          </p>
          <Link className="button olive" to="/properties">
            Start searching <ArrowRight size={16} />
          </Link>
        </div>
      ) : (
        <>
          <label className="switch-row">
            <input
              type="checkbox"
              checked={emailEnabled}
              onChange={(event) => void changeEmail(event.target.checked)}
            />
            <span>
              Email me about saved searches
              <span className="fine-print">
                Turning this off keeps your alerts but stops the email. You will
                still see matches in your notifications.
              </span>
            </span>
          </label>

          <ul className="saved-search-list">
            {items.map((search) => (
              <li key={search.id} className="saved-search">
                <div className="saved-search-main">
                  <h2>{search.name}</h2>
                  <p className="fine-print">{search.summary}</p>
                  <p className="fine-print">
                    {search.alerts_enabled
                      ? `Alerts on · ${CADENCE[search.frequency]} · last checked ${when(search.last_alert_at)}`
                      : "Alerts off"}
                    {search.last_match_count > 0 &&
                      ` · ${search.last_match_count} new last time`}
                  </p>
                  <Link
                    className="text-link"
                    to={
                      search.query
                        ? `/properties?${search.query}`
                        : "/properties"
                    }
                  >
                    See matches <ArrowRight size={14} />
                  </Link>
                </div>
                <div className="saved-search-actions">
                  <label
                    className="visually-hidden"
                    htmlFor={`freq-${search.id}`}
                  >
                    How often to alert for {search.name}
                  </label>
                  <select
                    id={`freq-${search.id}`}
                    value={search.frequency}
                    disabled={busy === search.id}
                    onChange={(event) =>
                      void change(search.id, { frequency: event.target.value })
                    }
                  >
                    <option value="hourly">As they appear</option>
                    <option value="daily">Once a day</option>
                    <option value="weekly">Once a week</option>
                  </select>
                  <button
                    type="button"
                    className="button outline small"
                    disabled={busy === search.id}
                    onClick={() =>
                      void change(search.id, {
                        alerts_enabled: !search.alerts_enabled,
                      })
                    }
                  >
                    {search.alerts_enabled ? (
                      <>
                        <BellOff size={15} /> Turn alerts off
                      </>
                    ) : (
                      <>
                        <BellRing size={15} /> Turn alerts on
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className="text-link danger"
                    disabled={busy === search.id}
                    onClick={() => void remove(search)}
                  >
                    <Trash2 size={14} /> Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <p className="fine-print">
            {items.length} of {limit} saved searches used.
          </p>
        </>
      )}
    </section>
  );
}

/// Stop a search's alerts from a link in an email, without signing in.
///
/// Acts on a button press rather than on page load: an email client that
/// prefetches links must not be able to unsubscribe somebody who never read
/// the message.
export function UnsubscribeSavedSearch() {
  const [parameters] = useSearchParams();
  const token = parameters.get("token") || "";
  usePageMeta({ title: "Stop search alerts | NOMA", noindex: true });
  const [state, setState] = useState<"ready" | "working" | "done">("ready");
  const [error, setError] = useState("");

  async function stop() {
    setState("working");
    setError("");
    try {
      await api("/saved-searches/unsubscribe", {
        method: "POST",
        body: JSON.stringify({ token }),
      });
      setState("done");
    } catch (reason) {
      setError((reason as Error).message);
      setState("ready");
    }
  }

  return (
    <section className="narrow-page">
      <h1>Stop these alerts</h1>
      {!token ? (
        <>
          <Notice>
            This link is missing its code, so nothing was changed.
          </Notice>
          <p className="fine-print">
            You can turn any alert off from your saved searches after signing
            in.
          </p>
        </>
      ) : state === "done" ? (
        <>
          <p>
            Those alerts are off. You will not be emailed about that search
            again.
          </p>
          <p className="fine-print">
            The search itself is still saved, so you can look at it whenever you
            want and switch alerts back on.
          </p>
          <Link className="button olive" to="/saved-searches">
            My saved searches <ArrowRight size={16} />
          </Link>
        </>
      ) : (
        <>
          <p>
            Press the button to stop email alerts for this saved search. Nothing
            has changed yet.
          </p>
          {error && <Notice error>{error}</Notice>}
          <button
            type="button"
            className="button olive"
            disabled={state === "working"}
            onClick={() => void stop()}
          >
            {state === "working" ? "Stopping…" : "Stop these alerts"}
          </button>
        </>
      )}
    </section>
  );
}
