import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ArrowRight,
  ArrowLeft,
  Heart,
  MapPin,
  BedDouble,
  Bath,
  Maximize,
  ShieldCheck,
  MessageCircle,
  AlertTriangle,
  Check,
  PlayCircle,
  Send,
  Star,
  CalendarDays,
  Navigation,
  CircleDollarSign,
  CalendarCheck,
} from "lucide-react";
import { api, coordinatesOf, money, type Property } from "../api";
import { hero } from "../demo";
import { Header, Footer, Notice } from "../components";
import { useAuth } from "../auth";
import { useFavorites } from "../favorites";
import { LocationMap } from "../PropertyMap";
import { directionsUrl } from "../maps";
import { usePageMeta } from "../meta";
import { TITLE_DOCUMENTS } from "../titles";

export function Detail() {
  const { slug } = useParams();
  const [p, setP] = useState<Property | null>(null);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [reported, setReported] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [inspectionRequested, setInspectionRequested] = useState(false);
  const [requestingInspection, setRequestingInspection] = useState(false);
  const [selected, setSelected] = useState(0);
  const { user } = useAuth();
  const favorites = useFavorites();
  usePageMeta({
    title: p ? `${p.title} — ${money(p.price)} | NOMA` : "Property | NOMA",
    description: p
      ? `${p.property_type} in ${[p.area, p.city].filter(Boolean).join(", ")}. ${
          p.description?.slice(0, 150) || ""
        }`
      : undefined,
  });
  useEffect(() => {
    setP(null);
    setError("");
    api<Property>(`/properties/${slug}`)
      .then(setP)
      .catch((e) => setError(e.message));
  }, [slug]);
  async function inquire(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSending(true);
    try {
      await api(`/properties/${p!.id}/inquiries`, {
        method: "POST",
        body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))),
      });
      setSent(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }
  async function report(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setReporting(true);
    try {
      await api(`/properties/${p!.id}/reports`, {
        method: "POST",
        body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))),
      });
      setReported(true);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReporting(false);
    }
  }
  async function requestInspection(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setRequestingInspection(true);
    setError("");
    const values = Object.fromEntries(new FormData(e.currentTarget));
    try {
      await api(`/properties/${p!.id}/inspections`, {
        method: "POST",
        body: JSON.stringify({
          note: values.note,
          proposed_at: new Date(String(values.proposed_at)).toISOString(),
        }),
      });
      setInspectionRequested(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRequestingInspection(false);
    }
  }
  return (
    <>
      <Header />
      <main id="main" className="section detail">
        <Link to="/properties" className="text-link">
          <ArrowLeft size={16} /> Back to properties
        </Link>
        {error && <Notice>{error}</Notice>}
        {p ? (
          <>
            <div className="detail-heading">
              <div>
                <div className="eyebrow">
                  {p.listing_type === "sale"
                    ? "FOR SALE"
                    : p.listing_type === "rent"
                      ? "FOR RENT"
                      : "SHORT LET"}{" "}
                  · {p.property_type}
                </div>
                <h1>{p.title}</h1>
                <p className="muted">
                  <MapPin size={15} /> {place(p)}
                </p>
              </div>
              <button
                className="button outline"
                onClick={() => favorites.toggle(p)}
              >
                <Heart
                  size={18}
                  fill={favorites.ids.includes(p.id) ? "currentColor" : "none"}
                />
                Save property
              </button>
            </div>
            {favorites.error && <Notice>{favorites.error}</Notice>}
            <div className="gallery">
              <img
                className="main-photo"
                src={p.images?.[selected]?.url || hero}
                alt={p.title}
              />
              {p.images && p.images.length > 1 && (
                <div className="thumbnails">
                  {p.images.map((image, i) => (
                    <button
                      key={image.url}
                      onClick={() => setSelected(i)}
                      aria-label={`View photo ${i + 1}`}
                      aria-pressed={selected === i}
                    >
                      <img src={image.url} alt={`Property view ${i + 1}`} />
                    </button>
                  ))}
                </div>
              )}
            </div>
            {p.videos && p.videos.length > 0 && (
              <section className="property-videos">
                <div className="section-heading">
                  <div>
                    <div className="eyebrow">WATCH THE WALKTHROUGH</div>
                    <h2>See the space in motion.</h2>
                  </div>
                  <PlayCircle size={28} />
                </div>
                <div className="video-grid">
                  {p.videos.map((video, index) => (
                    <PropertyVideo
                      key={video.id || video.url}
                      url={video.url}
                      title={`${p.title} video ${index + 1}`}
                    />
                  ))}
                </div>
              </section>
            )}
            <div className="detail-columns">
              <div>
                <div className="detail-stats">
                  <span>
                    <BedDouble />
                    {p.bedrooms ?? "—"} bedrooms
                  </span>
                  <span>
                    <Bath />
                    {p.bathrooms ?? "—"} bathrooms
                  </span>
                  <span>
                    <Maximize />
                    {p.size_sqm ?? "—"} sqm
                  </span>
                </div>
                <h2>A closer look.</h2>
                <p className="description">{p.description}</p>
                {p.amenities && p.amenities.length > 0 && (
                  <>
                    <h2>The little extras.</h2>
                    <div className="amenities">
                      {p.amenities.map((a) => (
                        <span key={a}>
                          <Check size={16} />
                          {a}
                        </span>
                      ))}
                    </div>
                  </>
                )}
                <h2>Location</h2>
                {p.address && <p>{p.address}</p>}
                <p className="muted">{place(p)}</p>
                <PropertyLocation property={p} />
                <p className="listing-relationship">
                  {p.lister_relationship === "authorized_agent"
                    ? "Listed by an agent who confirmed they are authorized by the owner."
                    : "Listed directly by the property owner."}
                </p>
              </div>
              <aside className="contact-panel">
                <div className="card-price">
                  {money(p.price)}
                  {p.rental_period && <span> / {p.rental_period}</span>}
                </div>
                <MoveInCost property={p} />
                <Availability property={p} />
                <PaymentWarning property={p} />
                {p.is_verified && (
                  <p className="verified">
                    <ShieldCheck size={16} /> Property verified
                  </p>
                )}
                <hr />
                <div className="agent">
                  <div className="avatar">{p.agent?.first_name[0]}</div>
                  <div>
                    {p.agent?.role === "agent" ? (
                      <Link to={`/agents/${p.agent.id}`}>
                        <strong>
                          {p.agent.first_name} {p.agent.last_name}
                        </strong>
                      </Link>
                    ) : (
                      <strong>
                        {p.agent?.first_name} {p.agent?.last_name}
                      </strong>
                    )}
                    <p>
                      {p.agent?.agency_name ||
                        (p.lister_relationship === "authorized_agent"
                          ? "Property agent"
                          : "Property owner")}
                    </p>
                    {p.agent?.verification_status === "verified" && (
                      <small>Verified agent</small>
                    )}
                    {p.agent?.role === "agent" && (
                      <small className="agent-rating">
                        <Star size={13} fill="currentColor" />{" "}
                        {p.agent.rating || "New"}
                        {p.agent.review_count > 0 &&
                          ` · ${p.agent.review_count} reviews`}
                      </small>
                    )}
                  </div>
                </div>
                {p.agent?.whatsapp && (
                  <a
                    className="button whatsapp full"
                    href={`https://wa.me/${p.agent.whatsapp.replace(/\D/g, "")}?text=${encodeURIComponent(`Hello, I’m interested in ${p.title} on NOMA.`)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Contact on WhatsApp <MessageCircle size={17} />
                  </a>
                )}
                <div className="social-contact-links">
                  {p.agent?.telegram && (
                    <a
                      className="text-link"
                      href={`https://t.me/${p.agent.telegram.replace(/^@/, "")}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Telegram <Send size={14} />
                    </a>
                  )}
                  {p.agent?.instagram && (
                    <a
                      className="text-link"
                      href={`https://instagram.com/${p.agent.instagram.replace(/^@/, "")}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Instagram <ArrowRight size={14} />
                    </a>
                  )}
                </div>
                {p.agent?.role === "agent" && user?.id !== p.agent.id && (
                  <div className="inspection-request">
                    <h3>
                      <CalendarDays size={18} /> Request an inspection
                    </h3>
                    {inspectionRequested ? (
                      <Notice>
                        Inspection requested. Track it from your property
                        dashboard.
                      </Notice>
                    ) : user ? (
                      <form onSubmit={requestInspection}>
                        <label>
                          Preferred date and time
                          <input
                            name="proposed_at"
                            type="datetime-local"
                            required
                          />
                        </label>
                        <label>
                          Note for the agent
                          <textarea
                            name="note"
                            minLength={10}
                            maxLength={1000}
                            required
                            defaultValue="I would like to inspect this property. Please confirm if this time works."
                          />
                        </label>
                        <button
                          className="button outline full"
                          disabled={requestingInspection}
                        >
                          {requestingInspection
                            ? "Requesting…"
                            : "Request inspection"}
                        </button>
                      </form>
                    ) : (
                      <Link
                        className="button outline full"
                        to={`/login?next=${encodeURIComponent(`/properties/${p.slug}`)}`}
                      >
                        Sign in to request an inspection
                      </Link>
                    )}
                  </div>
                )}
                {sent ? (
                  <Notice>
                    Your inquiry has been sent. The agent can now respond using
                    your account email.
                  </Notice>
                ) : user ? (
                  <form onSubmit={inquire}>
                    <label>
                      Your message
                      <textarea
                        name="message"
                        minLength={10}
                        maxLength={3000}
                        required
                        defaultValue="Hello, I’m interested in this property. Could we arrange a viewing?"
                      />
                    </label>
                    <button className="button olive full" disabled={sending}>
                      {sending ? "Sending…" : "Contact agent"}
                      <MessageCircle size={17} />
                    </button>
                  </form>
                ) : (
                  <Link
                    className="button olive full"
                    to={`/login?next=${encodeURIComponent(`/properties/${p.slug}`)}`}
                  >
                    Sign in to contact agent <ArrowRight size={16} />
                  </Link>
                )}
                {user && user.id !== p.agent?.id && (
                  <details className="report-property">
                    <summary>
                      <AlertTriangle size={14} /> Report this listing
                    </summary>
                    {reported ? (
                      <Notice>
                        Report received. An administrator will review it.
                      </Notice>
                    ) : (
                      <form onSubmit={report}>
                        <label>
                          What seems wrong?
                          <select name="category" defaultValue="inaccurate">
                            <option value="suspected_scam">
                              Suspected scam
                            </option>
                            <option value="duplicate">Duplicate listing</option>
                            <option value="inaccurate">
                              Inaccurate information
                            </option>
                            <option value="unavailable">
                              Property is unavailable
                            </option>
                            <option value="other">Something else</option>
                          </select>
                        </label>
                        <label>
                          Details
                          <textarea
                            name="details"
                            required
                            minLength={10}
                            maxLength={2000}
                            placeholder="Tell the review team what you noticed."
                          />
                        </label>
                        <button
                          className="button outline full"
                          disabled={reporting}
                        >
                          {reporting ? "Sending…" : "Send report"}
                        </button>
                      </form>
                    )}
                  </details>
                )}
              </aside>
            </div>
          </>
        ) : (
          !error && <div className="skeleton" />
        )}
      </main>
      <Footer />
    </>
  );
}

/// The area is optional, and some cities share their state's name.
function place(p: Property) {
  return [...new Set([p.area, p.city, p.state].filter(Boolean))].join(", ");
}

/// The map for one listing, plus the plain statement of how precise the pin is.
///
/// A seeker needs to know whether they are looking at the building or the
/// neighbourhood, so the page says which it is rather than leaving them to
/// guess from the zoom level.
function PropertyLocation({ property }: { property: Property }) {
  const pin = coordinatesOf(property);
  const approximate = property.location_precision !== "exact";
  if (!pin)
    return (
      <p className="fine-print">
        This listing does not have a map location yet. Ask the lister to confirm
        exactly where the property is before you travel to it.
      </p>
    );
  return (
    <div className="property-location">
      <LocationMap
        coordinate={pin}
        title={property.title}
        approximate={approximate}
      />
      <p className="fine-print">
        {approximate
          ? "This pin shows the general area, not the exact address. Homes that people live in are shown approximately so the occupants are not exposed. The lister will give you the exact address and a meeting point when an inspection is confirmed."
          : "This pin shows the exact location the lister provided."}
      </p>
      <a
        className="button outline"
        href={directionsUrl(pin, property.title)}
        target="_blank"
        rel="noreferrer"
      >
        <Navigation size={16} />
        {approximate ? "Directions to this area" : "Directions"}
      </a>
    </div>
  );
}

/// The whole amount needed to move in, itemised.
///
/// Showing only the headline rent is the single most common way a listing
/// misleads somebody, so every fee the lister declared is listed with its own
/// name and the total is stated.
function MoveInCost({ property }: { property: Property }) {
  const lines = (
    [
      ["Rent or price", property.price],
      ["Service charge", property.service_charge],
      ["Caution deposit", property.caution_deposit],
      ["Agency fee", property.agency_fee],
      ["Legal fee", property.legal_fee],
      ["Other fees", property.other_fees],
    ] as [string, number | null | undefined][]
  ).filter(([, amount]) => typeof amount === "number" && amount > 0) as [
    string,
    number,
  ][];
  const total = property.move_in_total;
  if (lines.length <= 1 && typeof total !== "number")
    return (
      <p className="fine-print">
        This lister has not itemised deposits or fees. Ask what else is payable
        before you commit to anything.
      </p>
    );
  return (
    <details className="move-in-cost" open={lines.length > 1}>
      <summary>
        <CircleDollarSign size={15} />
        {typeof total === "number"
          ? `${money(total)} to move in`
          : "Cost breakdown"}
      </summary>
      <ul>
        {lines.map(([label, amount]) => (
          <li key={label}>
            <span>{label}</span>
            <span>{money(amount)}</span>
          </li>
        ))}
        {typeof total === "number" && (
          <li className="total">
            <span>Total to move in</span>
            <span>{money(total)}</span>
          </li>
        )}
      </ul>
      {property.fees_note && <p className="fine-print">{property.fees_note}</p>}
      <p className="fine-print">
        These amounts are what the lister entered. Confirm them in writing
        before paying anything.
      </p>
    </details>
  );
}

/// When the place is free, and how recently that was confirmed.
/// A sale carries far more risk than a tenancy, so it gets the stronger warning
/// and names the papers. It stays even when the listing has a verified badge.
function PaymentWarning({ property }: { property: Property }) {
  if (property.listing_type !== "sale")
    return (
      <section className="payment-warning" aria-label="Before you pay">
        <h2>Before you pay</h2>
        <p>
          See inside the property, confirm the person is the owner or has the
          owner's permission, and get a signed agreement and a receipt.
        </p>
        <Link to="/help/safety">How to stay safe</Link>
      </section>
    );
  const declared = property.title_document
    ? TITLE_DOCUMENTS[property.title_document]
    : null;
  return (
    <section className="payment-warning sale" aria-label="Before you pay">
      <h2>
        <AlertTriangle size={17} /> Do not pay until you have seen the deed
      </h2>
      <p>
        {declared ? (
          <>
            The lister says they hold: <strong>{declared}</strong>. This is
            their claim, not a check by NOMA.
          </>
        ) : (
          <strong>
            The lister has not said which title document they hold.
          </strong>
        )}
      </p>
      {property.title_document === "unregistered_papers" && (
        <p>
          <strong>
            Unregistered papers are high risk. The land may have other claimants
            that no registry search will show.
          </strong>
        </p>
      )}
      <p>
        See the original papers, then have your own lawyer search the state land
        registry before you pay anything, including a deposit.
      </p>
      <Link to="/help/safety">What to check before buying</Link>
    </section>
  );
}

function Availability({ property }: { property: Property }) {
  const confirmed = property.availability_confirmed_at
    ? new Date(property.availability_confirmed_at)
    : null;
  const days = confirmed
    ? Math.floor((Date.now() - confirmed.getTime()) / 86_400_000)
    : null;
  const stale = days === null || days > 30;
  return (
    <p className={`availability ${stale ? "stale" : ""}`}>
      <CalendarCheck size={15} />
      {property.available_from
        ? `Available from ${new Date(
            property.available_from,
          ).toLocaleDateString("en-NG", {
            day: "numeric",
            month: "long",
            year: "numeric",
          })}. `
        : ""}
      {days === null
        ? "Availability has not been confirmed by the lister."
        : days === 0
          ? "Availability confirmed today."
          : days === 1
            ? "Availability confirmed yesterday."
            : `Availability last confirmed ${days} days ago.`}
    </p>
  );
}

function youtubeId(url: string) {
  try {
    const parsed = new URL(url);
    const id =
      parsed.hostname === "youtu.be"
        ? parsed.pathname.slice(1)
        : parsed.searchParams.get("v") || parsed.pathname.split("/embed/")[1];
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function PropertyVideo({ url, title }: { url: string; title: string }) {
  const id = youtubeId(url);
  return id ? (
    <iframe
      src={`https://www.youtube-nocookie.com/embed/${id}`}
      title={title}
      loading="lazy"
      allow="accelerometer; encrypted-media; gyroscope; picture-in-picture"
      allowFullScreen
    />
  ) : (
    <video src={url} controls preload="metadata" aria-label={title} />
  );
}
