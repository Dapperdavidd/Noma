import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowUpRight,
  Plus,
  Building2,
  MessageCircle,
  CalendarCheck,
  Star,
  Sparkles,
  ShieldCheck,
  MapPin,
  Navigation,
  Radio,
  CheckCircle2,
  Clock,
} from "lucide-react";
import { api, label, money, whatsappUrl, type Property } from "../api";
import { directionsUrl, currentPosition } from "../maps";
import { usePageMeta } from "../meta";
import { hero } from "../demo";
import { useAuth } from "../auth";
import { Notice } from "../components";

type Lead = {
  id: string;
  name: string;
  email: string;
  whatsapp: string | null;
  phone: string | null;
  message: string;
  property: string;
  property_slug: string;
  status: string;
  channel: string;
  owner_note: string | null;
  updated_at: string;
  events: number;
};
type LeadEvent = {
  id: string;
  status: string;
  channel: string | null;
  note: string | null;
  created_at: string;
  actor: string | null;
};
type Page<T> = { data: T[]; next_cursor: string | null };
type Summary = {
  total_properties: number;
  active_properties: number;
  inquiries: number;
};
type Inspection = {
  id: string;
  status: "requested" | "confirmed" | "completed" | "cancelled";
  proposed_at: string;
  note: string;
  role: "host" | "guest";
  reviewed: boolean;
  meeting_point: string | null;
  meeting_note: string | null;
  has_meeting_pin: boolean;
  sharing_location: boolean;
  property: { id: string; title: string; slug: string; address: string | null };
  other_party: { id: string; name: string };
};
type LocationShare = {
  user_id: string;
  name: string;
  is_you: boolean;
  latitude: string | number | null;
  longitude: string | number | null;
  accuracy_m: number | null;
  position_updated_at: string | null;
  started_at: string;
  expires_at: string;
};
export function Dashboard() {
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  usePageMeta({
    title: "Your properties | NOMA",
    description: undefined,
    noindex: true,
  });
  const [items, setItems] = useState<Property[]>([]);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [inspections, setInspections] = useState<Inspection[]>([]);
  const [propertyCursor, setPropertyCursor] = useState<string | null>(null);
  const [leadCursor, setLeadCursor] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary>({
    total_properties: 0,
    active_properties: 0,
    inquiries: 0,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const requestedTab = params.get("tab") || "";
  const tab = ["properties", "inquiries", "inspections"].includes(requestedTab)
    ? requestedTab
    : "properties";
  function selectTab(value: string) {
    const next = new URLSearchParams(params);
    next.set("tab", value);
    setParams(next, { replace: true });
  }
  async function load() {
    setError("");
    try {
      const [p, l, totals, visits] = await Promise.all([
        api<Page<Property>>("/dashboard/properties"),
        api<Page<Lead>>("/dashboard/inquiries"),
        api<Summary>("/dashboard/summary"),
        api<Inspection[]>("/dashboard/inspections"),
      ]);
      setItems(p.data);
      setPropertyCursor(p.next_cursor);
      setLeads(l.data);
      setLeadCursor(l.next_cursor);
      setSummary(totals);
      setInspections(visits);
      setLoaded(true);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function showMore(kind: "properties" | "inquiries") {
    const cursor = kind === "properties" ? propertyCursor : leadCursor;
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      if (kind === "properties") {
        const page = await api<Page<Property>>(
          `/dashboard/properties?cursor=${encodeURIComponent(cursor)}`,
        );
        setItems((current) => [...current, ...page.data]);
        setPropertyCursor(page.next_cursor);
      } else {
        const page = await api<Page<Lead>>(
          `/dashboard/inquiries?cursor=${encodeURIComponent(cursor)}`,
        );
        setLeads((current) => [...current, ...page.data]);
        setLeadCursor(page.next_cursor);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function status(p: Property, value: string) {
    try {
      await api(`/properties/${p.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: value }),
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function confirmAvailability(p: Property) {
    setError("");
    try {
      await api(`/properties/${p.id}/availability`, { method: "POST" });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function closeListing(p: Property, value: string) {
    const reason = window.prompt(
      `Mark “${p.title}” as ${value}. Add a short note for your own records (3–500 characters):`,
      value === "rented" ? "Rented out" : "No longer available",
    );
    if (reason === null) return;
    setError("");
    try {
      await api(`/properties/${p.id}/closure`, {
        method: "POST",
        body: JSON.stringify({ status: value, reason }),
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function inspectionStatus(id: string, value: string) {
    setError("");
    try {
      await api(`/inspections/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: value }),
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <>
      <div className="section-heading">
        <div>
          <div className="eyebrow">YOUR PROPERTY SPACE</div>
          <h1>A little overview.</h1>
        </div>
        <Link className="button olive" to="/dashboard/new">
          <Plus size={18} /> New property
        </Link>
      </div>
      <div className="dashboard-links">
        <Link className="text-link" to="/billing">
          Plans and promotion <ArrowUpRight size={15} />
        </Link>
        {(user?.role === "agent" || user?.role === "admin") && (
          <Link className="text-link" to="/dashboard/profile">
            Edit agent profile <ArrowUpRight size={15} />
          </Link>
        )}
      </div>
      <div className="metrics">
        <div>
          <span>Total properties</span>
          <strong>{summary.total_properties}</strong>
        </div>
        <div>
          <span>Active listings</span>
          <strong>{summary.active_properties}</strong>
        </div>
        <div>
          <span>Inquiries</span>
          <strong>{summary.inquiries}</strong>
        </div>
      </div>
      <div className="dashboard-tabs">
        <button
          className={tab === "properties" ? "active" : ""}
          onClick={() => selectTab("properties")}
        >
          Your properties
        </button>
        <button
          className={tab === "inquiries" ? "active" : ""}
          onClick={() => selectTab("inquiries")}
        >
          Inquiries
        </button>
        <button
          className={tab === "inspections" ? "active" : ""}
          onClick={() => selectTab("inspections")}
        >
          Inspections
        </button>
      </div>
      {error && <Notice error>{error}</Notice>}
      {!loaded ? (
        !error && <div className="skeleton" />
      ) : tab === "properties" ? (
        items.length ? (
          <>
            <div className="management-list">
              {items.map((p) => (
                <article key={p.id}>
                  <img src={p.cover_image || hero} alt={p.title} />
                  <div>
                    <Link to={`/properties/${p.slug}`}>
                      <h3>{p.title}</h3>
                    </Link>
                    <p>
                      {money(p.price)} · {p.city}
                    </p>
                    <span className="status-pill">{p.status}</span>
                    {p.status === "active" && (
                      <AvailabilityState
                        property={p}
                        onConfirm={() => void confirmAvailability(p)}
                      />
                    )}
                    {p.status === "active" && !p.latitude && (
                      <p className="fine-print warn">
                        <MapPin size={12} /> No map pin — add one so people
                        searching the map can find it.
                      </p>
                    )}
                  </div>
                  <Link className="text-link" to={`/dashboard/edit/${p.slug}`}>
                    Edit <ArrowUpRight size={15} />
                  </Link>
                  {p.status === "active" && (
                    <div className="management-actions">
                      <Link
                        className="text-link"
                        to={`/dashboard/properties/${p.id}/verification`}
                      >
                        {p.is_verified
                          ? "Verified"
                          : p.verification_status === "pending"
                            ? "Under review"
                            : "Get verified"}{" "}
                        <ShieldCheck size={15} />
                      </Link>
                      <Link
                        className="text-link"
                        to={`/billing?property=${p.id}`}
                      >
                        Promote <Sparkles size={15} />
                      </Link>
                    </div>
                  )}
                  <select
                    aria-label={`Status of ${p.title}`}
                    value={p.status}
                    onChange={(e) => {
                      const value = e.target.value;
                      // Taking a listing down asks for a reason, which is kept
                      // in that listing's history.
                      if (["sold", "rented", "expired"].includes(value))
                        void closeListing(p, value);
                      else void status(p, value);
                    }}
                    disabled={p.status === "suspended"}
                  >
                    {[
                      "draft",
                      "active",
                      "sold",
                      "rented",
                      "expired",
                      ...(p.status === "suspended" ? ["suspended"] : []),
                    ].map((s) => (
                      <option key={s} value={s}>
                        {label(s)}
                      </option>
                    ))}
                  </select>
                </article>
              ))}
            </div>
            {propertyCursor && (
              <button
                className="button ghost load-more"
                onClick={() => void showMore("properties")}
                disabled={loadingMore}
              >
                {loadingMore ? "Loading…" : "Show more properties"}
              </button>
            )}
          </>
        ) : (
          <div className="empty">
            <Building2 size={40} />
            <h2>Your first listing starts here.</h2>
            <p>
              Add the details, show the space, and publish when you’re ready.
            </p>
            <Link className="button olive" to="/dashboard/new">
              Create a property <Plus size={16} />
            </Link>
          </div>
        )
      ) : tab === "inquiries" ? (
        leads.length ? (
          <>
            <div className="leads">
              {leads.map((l) => (
                <LeadRow
                  key={l.id}
                  lead={l}
                  onChanged={load}
                  onError={setError}
                />
              ))}
            </div>
            {leadCursor && (
              <button
                className="button ghost load-more"
                onClick={() => void showMore("inquiries")}
                disabled={loadingMore}
              >
                {loadingMore ? "Loading…" : "Show more inquiries"}
              </button>
            )}
          </>
        ) : (
          <div className="empty">
            <MessageCircle size={40} />
            <h2>Good conversations start here.</h2>
            <p>Inquiries about your properties will appear in this space.</p>
          </div>
        )
      ) : inspections.length ? (
        <div className="inspection-list">
          {inspections.map((inspection) => (
            <article key={inspection.id}>
              <div className="inspection-heading">
                <div>
                  <span className="status-pill">{inspection.status}</span>
                  <h3>{inspection.property.title}</h3>
                  <p className="muted">
                    {inspection.role === "host" ? "Customer" : "Agent"}:{" "}
                    {inspection.other_party.name}
                  </p>
                </div>
                <CalendarCheck size={25} />
              </div>
              <p>
                {new Date(inspection.proposed_at).toLocaleString("en-NG", {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </p>
              <p>{inspection.note}</p>
              <div className="inspection-actions">
                <Link
                  className="text-link"
                  to={`/properties/${inspection.property.slug}`}
                >
                  View property <ArrowUpRight size={14} />
                </Link>
                {inspection.role === "host" &&
                  inspection.status === "requested" && (
                    <>
                      <button
                        className="button olive"
                        onClick={() =>
                          void inspectionStatus(inspection.id, "confirmed")
                        }
                      >
                        Confirm
                      </button>
                      <button
                        className="button ghost"
                        onClick={() =>
                          void inspectionStatus(inspection.id, "cancelled")
                        }
                      >
                        Decline
                      </button>
                    </>
                  )}
                {inspection.role === "host" &&
                  inspection.status === "confirmed" && (
                    <>
                      <button
                        className="button olive"
                        onClick={() =>
                          void inspectionStatus(inspection.id, "completed")
                        }
                      >
                        Mark completed
                      </button>
                      <button
                        className="button ghost"
                        onClick={() =>
                          void inspectionStatus(inspection.id, "cancelled")
                        }
                      >
                        Cancel
                      </button>
                    </>
                  )}
                {inspection.role === "guest" &&
                  ["requested", "confirmed"].includes(inspection.status) && (
                    <button
                      className="button ghost"
                      onClick={() =>
                        void inspectionStatus(inspection.id, "cancelled")
                      }
                    >
                      Cancel request
                    </button>
                  )}
              </div>
              {["requested", "confirmed"].includes(inspection.status) && (
                <Meeting
                  inspection={inspection}
                  onChanged={load}
                  onError={setError}
                />
              )}
              {inspection.status === "confirmed" && (
                <LocationSharing inspection={inspection} onError={setError} />
              )}
              {inspection.role === "guest" &&
                inspection.status === "completed" &&
                !inspection.reviewed && (
                  <ReviewForm
                    inspectionId={inspection.id}
                    onSaved={load}
                    onError={setError}
                  />
                )}
              {inspection.reviewed && (
                <p className="verified">
                  <Star size={15} fill="currentColor" /> Review submitted
                </p>
              )}
            </article>
          ))}
        </div>
      ) : (
        <div className="empty">
          <CalendarCheck size={40} />
          <h2>No inspections yet.</h2>
          <p>Inspection requests and completed visits will appear here.</p>
        </div>
      )}
    </>
  );
}

/// How recently the lister confirmed the listing is still available, and the
/// one-press way to confirm it again.
function AvailabilityState({
  property,
  onConfirm,
}: {
  property: Property;
  onConfirm: () => void;
}) {
  const confirmed = property.availability_confirmed_at
    ? new Date(property.availability_confirmed_at)
    : null;
  const days = confirmed
    ? Math.floor((Date.now() - confirmed.getTime()) / 86_400_000)
    : null;
  const due = days === null || days > 30;
  return (
    <p className={`fine-print availability-state ${due ? "warn" : ""}`}>
      {due ? <Clock size={12} /> : <CheckCircle2 size={12} />}
      {days === null
        ? "Availability not confirmed. "
        : days === 0
          ? "Confirmed available today. "
          : `Confirmed available ${days} day${days === 1 ? "" : "s"} ago. `}
      {due && (
        <button type="button" className="text-link" onClick={onConfirm}>
          Still available — confirm
        </button>
      )}
    </p>
  );
}

const CHANNELS: [string, string][] = [
  ["on_platform", "On NOMA"],
  ["whatsapp", "WhatsApp"],
  ["phone", "Phone call"],
  ["telegram", "Telegram"],
  ["instagram", "Instagram"],
];

/// One inquiry, with the channel the conversation moved to and its history.
///
/// The channel records only where the lister says they continued. NOMA cannot
/// see a WhatsApp or phone conversation and the interface does not pretend
/// otherwise.
function LeadRow({
  lead,
  onChanged,
  onError,
}: {
  lead: Lead;
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<LeadEvent[] | null>(null);
  const [note, setNote] = useState("");
  const [channel, setChannel] = useState(lead.channel);
  const [busy, setBusy] = useState(false);

  async function update(status: string) {
    setBusy(true);
    onError("");
    try {
      await api(`/dashboard/inquiries/${lead.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          status,
          channel,
          note: note.trim() || null,
        }),
      });
      setNote("");
      setEvents(null);
      await onChanged();
    } catch (reason) {
      onError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function showHistory() {
    setOpen((value) => !value);
    if (events) return;
    try {
      const body = await api<{ data: LeadEvent[] }>(
        `/dashboard/inquiries/${lead.id}/timeline`,
      );
      setEvents(body.data);
    } catch (reason) {
      onError((reason as Error).message);
    }
  }

  return (
    <article>
      <select
        aria-label={`Inquiry status for ${lead.name}`}
        value={lead.status}
        disabled={busy}
        onChange={(event) => void update(event.target.value)}
      >
        {["new", "contacted", "closed"].map((value) => (
          <option key={value} value={value}>
            {label(value)}
          </option>
        ))}
      </select>
      <h3>{lead.name}</h3>
      <p className="muted">{lead.property}</p>
      <p>{lead.message}</p>
      {lead.owner_note && (
        <p className="lead-note">Your note: {lead.owner_note}</p>
      )}
      <label className="lead-channel">
        Where you are talking
        <select
          value={channel}
          onChange={(event) => setChannel(event.target.value)}
        >
          {CHANNELS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="lead-channel">
        Add a note to the history (only you see this)
        <input
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={2000}
          placeholder="e.g. Sent photos and agreed to inspect on Saturday"
        />
      </label>
      <div className="lead-actions">
        <button
          type="button"
          className="button outline small"
          disabled={busy}
          onClick={() => void update(lead.status)}
        >
          Save to history
        </button>
        <a className="text-link" href={`mailto:${lead.email}`}>
          Email <ArrowUpRight size={14} />
        </a>
        {lead.whatsapp && (
          <a
            className="text-link"
            href={whatsappUrl(lead.whatsapp)}
            target="_blank"
            rel="noreferrer"
          >
            WhatsApp <ArrowUpRight size={14} />
          </a>
        )}
        <button
          type="button"
          className="text-link"
          onClick={() => void showHistory()}
        >
          {open ? "Hide history" : `History (${lead.events})`}
        </button>
      </div>
      {open && (
        <ol className="lead-timeline">
          {(events || []).map((event) => (
            <li key={event.id}>
              <strong>{label(event.status)}</strong>
              <span className="muted">
                {" "}
                {new Date(event.created_at).toLocaleString("en-NG", {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
                {event.channel ? ` · ${event.channel.replace(/_/g, " ")}` : ""}
              </span>
              {event.note && <p>{event.note}</p>}
            </li>
          ))}
          {events?.length === 0 && (
            <li className="muted">Nothing recorded yet.</li>
          )}
        </ol>
      )}
    </article>
  );
}

/// Where to meet for an inspection. Set by the lister, visible only to the two
/// people attending, and never shown on the public listing.
function Meeting({
  inspection,
  onChanged,
  onError,
}: {
  inspection: Inspection;
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pin, setPin] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);
  const host = inspection.role === "host";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    onError("");
    try {
      await api(`/inspections/${inspection.id}/meeting`, {
        method: "PUT",
        body: JSON.stringify({
          meeting_point: String(values.meeting_point || ""),
          note: String(values.note || "") || null,
          latitude: pin?.latitude ?? null,
          longitude: pin?.longitude ?? null,
        }),
      });
      setEditing(false);
      await onChanged();
    } catch (reason) {
      onError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Kept off the public listing, and given to a guest once the lister confirms.
  const address = inspection.property.address && (
    <p>
      <MapPin size={14} /> <strong>Address:</strong>{" "}
      {inspection.property.address}
    </p>
  );
  if (!host)
    return inspection.meeting_point ? (
      <div className="meeting-point">
        {address}
        <p>
          <MapPin size={14} /> <strong>Meeting point:</strong>{" "}
          {inspection.meeting_point}
        </p>
        {inspection.meeting_note && (
          <p className="muted">{inspection.meeting_note}</p>
        )}
        <p className="fine-print">
          Only you and the lister can see this. Tell someone where you are going
          before you travel.
        </p>
      </div>
    ) : address ? (
      <div className="meeting-point">
        {address}
        <p className="fine-print">
          The lister has not set a meeting point yet. Tell someone where you are
          going before you travel.
        </p>
      </div>
    ) : (
      <p className="fine-print">
        The lister has not set a meeting point yet. You will see the exact
        address here once they confirm.
      </p>
    );

  return (
    <div className="meeting-point">
      {inspection.meeting_point && !editing ? (
        <>
          <p>
            <MapPin size={14} /> <strong>Meeting point:</strong>{" "}
            {inspection.meeting_point}
          </p>
          {inspection.meeting_note && (
            <p className="muted">{inspection.meeting_note}</p>
          )}
          <button
            type="button"
            className="text-link"
            onClick={() => setEditing(true)}
          >
            Change it
          </button>
        </>
      ) : (
        <form onSubmit={save} className="meeting-form">
          <label>
            Where will you meet them?
            <input
              name="meeting_point"
              required
              minLength={3}
              maxLength={300}
              defaultValue={inspection.meeting_point || ""}
              placeholder="e.g. The estate gate on Admiralty Way, by the security post"
            />
          </label>
          <label>
            Anything else they need to know
            <input
              name="note"
              maxLength={1000}
              defaultValue={inspection.meeting_note || ""}
              placeholder="e.g. Ask for Mr Bello at the gate. Parking is on the left."
            />
          </label>
          <div className="meeting-actions">
            <button
              type="button"
              className="button outline small"
              onClick={async () => {
                onError("");
                try {
                  setPin(await currentPosition());
                } catch (reason) {
                  onError((reason as Error).message);
                }
              }}
            >
              <MapPin size={14} />
              {pin ? "Pin set to where you are" : "Pin where you are now"}
            </button>
            <button className="button olive small" disabled={busy}>
              {busy ? "Saving…" : "Save the meeting point"}
            </button>
            {inspection.meeting_point && (
              <button
                type="button"
                className="text-link"
                onClick={() => setEditing(false)}
              >
                Cancel
              </button>
            )}
          </div>
          <p className="fine-print">
            Only the person attending this inspection sees this. It is never
            added to the public listing.
          </p>
        </form>
      )}
    </div>
  );
}

/// Opt-in, participant-only, expiring location sharing for one inspection.
function LocationSharing({
  inspection,
  onError,
}: {
  inspection: Inspection;
  onError: (message: string) => void;
}) {
  const [shares, setShares] = useState<LocationShare[]>([]);
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      const body = await api<{ data: LocationShare[] }>(
        `/inspections/${inspection.id}/locations`,
      );
      setShares(body.data);
      setSharing(body.data.some((share) => share.is_you));
    } catch {
      // Sharing is a convenience; a failure here must not break the page.
    }
  };

  useEffect(() => {
    void refresh();
    // Poll only while this inspection is on screen, and only every 20 seconds.
    const timer = window.setInterval(() => void refresh(), 20_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspection.id]);

  // Report a position only while the person has sharing turned on.
  useEffect(() => {
    if (!sharing) return;
    let stopped = false;
    const send = async () => {
      try {
        const position = await currentPosition();
        if (stopped) return;
        await api(`/inspections/${inspection.id}/location`, {
          method: "PUT",
          body: JSON.stringify({
            latitude: position.latitude,
            longitude: position.longitude,
          }),
        });
      } catch {
        // A declined permission or a stopped share simply stops updates.
      }
    };
    void send();
    const timer = window.setInterval(() => void send(), 30_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [sharing, inspection.id]);

  async function start() {
    setBusy(true);
    onError("");
    try {
      await api(`/inspections/${inspection.id}/location`, {
        method: "POST",
        body: JSON.stringify({ minutes: 60 }),
      });
      setSharing(true);
      await refresh();
    } catch (reason) {
      onError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    setBusy(true);
    onError("");
    try {
      await api(`/inspections/${inspection.id}/location`, { method: "DELETE" });
      setSharing(false);
      await refresh();
    } catch (reason) {
      onError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const theirs = shares.find((share) => !share.is_you);
  const theirPin =
    theirs && theirs.latitude !== null && theirs.longitude !== null
      ? {
          latitude: Number(theirs.latitude),
          longitude: Number(theirs.longitude),
        }
      : null;

  return (
    <div className="location-sharing">
      <h4>
        <Radio size={15} /> Live location
      </h4>
      <p className="fine-print">
        Optional, and only for this inspection. Only the other person attending
        can see it, it stops by itself after an hour, and you can stop it at any
        moment. NOMA keeps your latest position only while it is running.
      </p>
      {sharing ? (
        <button
          className="button danger small"
          disabled={busy}
          onClick={() => void stop()}
        >
          {busy ? "Stopping…" : "Stop sharing my location"}
        </button>
      ) : (
        <button
          className="button outline small"
          disabled={busy}
          onClick={() => void start()}
        >
          {busy ? "Starting…" : "Share my location for an hour"}
        </button>
      )}
      {theirs && (
        <p className="shared-with-you">
          {theirPin ? (
            <>
              {theirs.name} is sharing their location
              {theirs.position_updated_at
                ? `, updated ${new Date(theirs.position_updated_at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}`
                : ""}
              .{" "}
              <a
                className="text-link"
                href={directionsUrl(theirPin, theirs.name)}
                target="_blank"
                rel="noreferrer"
              >
                Directions to them <Navigation size={13} />
              </a>
            </>
          ) : (
            `${theirs.name} has started sharing but has not sent a position yet.`
          )}
        </p>
      )}
    </div>
  );
}

function ReviewForm({
  inspectionId,
  onSaved,
  onError,
}: {
  inspectionId: string;
  onSaved: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    onError("");
    const values = Object.fromEntries(new FormData(e.currentTarget));
    try {
      await api(`/inspections/${inspectionId}/review`, {
        method: "POST",
        body: JSON.stringify({
          ...values,
          rating: Number(values.rating),
          communication: Number(values.communication),
          punctuality: Number(values.punctuality),
          property_accuracy: Number(values.property_accuracy),
          professionalism: Number(values.professionalism),
        }),
      });
      await onSaved();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="review-form" onSubmit={submit}>
      <h4>Rate this agent</h4>
      <div className="review-scores">
        {[
          ["rating", "Overall"],
          ["communication", "Communication"],
          ["punctuality", "Punctuality"],
          ["property_accuracy", "Property accuracy"],
          ["professionalism", "Professionalism"],
        ].map(([name, label]) => (
          <label key={name}>
            {label}
            <select name={name} defaultValue="5">
              {[5, 4, 3, 2, 1].map((score) => (
                <option key={score} value={score}>
                  {score} / 5
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <label>
        Your review
        <textarea
          name="comment"
          minLength={10}
          maxLength={1500}
          required
          placeholder="Share what happened during the inspection."
        />
      </label>
      <button className="button olive" disabled={busy}>
        {busy ? "Submitting…" : "Submit verified review"}
      </button>
    </form>
  );
}
