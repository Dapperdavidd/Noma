import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, NavLink, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowRight,
  Search,
  Heart,
  MapPin,
  BedDouble,
  Bath,
  Maximize,
  Menu,
  X,
  LogOut,
  BadgeCheck,
  Video,
  Bell,
} from "lucide-react";
import { api, asNumber, money, type Property } from "./api";
import { hero } from "./demo";
import { useAuth } from "./auth";
import { continueAsGuest, isGuest } from "./guest";

export function Notice({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <div
      className={error ? "notice error" : "notice"}
      role={error ? "alert" : "status"}
    >
      {children}
    </div>
  );
}
export function Header({ overlay = false }: { overlay?: boolean }) {
  const { user, refresh } = useAuth();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const navigate = useNavigate();
  useEffect(() => {
    if (!user) {
      setUnread(0);
      return;
    }
    api<{ unread: number }>("/notifications/unread")
      .then((value) => setUnread(value.unread))
      .catch(() => setUnread(0));
  }, [user]);
  return (
    <>
      {/* The first thing a keyboard or screen-reader user reaches on every
          page, so the navigation does not have to be walked through before
          the content. Visible only while focused. */}
      <a className="skip-link" href="#main">
        Skip to the main content
      </a>
      <header className={`header ${overlay ? "overlay" : ""}`}>
        <Link className="logo" to="/" aria-label="NOMA home">
          NOMA<span>®</span>
        </Link>
        <button
          className="icon-button mobile-menu"
          onClick={() => setOpen(!open)}
          aria-label="Toggle navigation"
          aria-expanded={open}
        >
          {open ? <X /> : <Menu />}
        </button>
        <nav className={open ? "open" : ""} onClick={() => setOpen(false)}>
          {/* The landing page never opens straight onto listings for somebody
              who has not signed in: they choose to look around first. */}
          {user || (isGuest() && !overlay) ? (
            <>
              <NavLink to="/discover">Discover</NavLink>
              <NavLink to="/properties?listing_type=rent">Rent</NavLink>
            </>
          ) : (
            <>
              <Link to="/discover" onClick={continueAsGuest}>
                Browse as a guest
              </Link>
              <NavLink to="/help">Help centre</NavLink>
            </>
          )}
          {user && <NavLink to="/dashboard/new">List property</NavLink>}
        </nav>
        <div className="header-actions">
          {user ? (
            <>
              <Link
                className="icon-button"
                to="/saved"
                aria-label="Saved properties"
              >
                <Heart size={19} />
              </Link>
              <Link
                className="icon-button notification-button"
                to="/notifications"
                aria-label={`${unread} unread notification${unread === 1 ? "" : "s"}`}
              >
                <Bell size={19} />
                {unread > 0 && (
                  <span className="notification-count">
                    {unread > 99 ? "99+" : unread}
                  </span>
                )}
              </Link>
              <Link to="/account" className="sign-in">
                Hi, {user.first_name}
              </Link>
              <button
                className="icon-button"
                aria-label="Sign out"
                onClick={async () => {
                  await api("/auth/logout", { method: "POST" });
                  await refresh();
                  navigate("/");
                }}
              >
                <LogOut size={17} />
              </button>
            </>
          ) : (
            <Link className="sign-in" to="/login">
              Sign in / Log in
            </Link>
          )}
        </div>
      </header>
    </>
  );
}
export function Footer() {
  const { user } = useAuth();
  return (
    <footer>
      <div>
        <Link className="logo" to="/">
          NOMA<span>®</span>
        </Link>
        <p>
          Real people. Real spaces.
          <br />A place to call yours.
        </p>
      </div>
      <div className="footer-links">
        {user || isGuest() ? (
          <>
            <Link to="/discover">Discover properties</Link>
            <Link to="/properties?listing_type=rent">Find a rental</Link>
          </>
        ) : (
          <Link to="/discover" onClick={continueAsGuest}>
            Browse as a guest
          </Link>
        )}
        {user && <Link to="/dashboard/new">List your property</Link>}
        {user && <Link to="/saved-searches">Saved searches</Link>}
        {user && <Link to="/account">Your profile</Link>}
      </div>
      <div className="footer-links">
        <Link to="/help">Help centre</Link>
        <Link to="/help/fees">Fees and costs</Link>
        <Link to="/help/verification">Verification</Link>
        <Link to="/help/safety">Staying safe</Link>
        <Link to="/help/privacy">Privacy</Link>
        <Link to="/help/terms">Terms</Link>
      </div>
      <div className="footer-bottom">
        <span>
          © {new Date().getFullYear()} NOMA. Made for your next chapter.
        </span>
        <span>
          Nigeria <span className="green-dot" />
        </span>
      </div>
    </footer>
  );
}
export function SearchBar() {
  const [params] = useSearchParams();
  const selected = params.get("listing_type");
  const [type, setType] = useState(
    selected === "sale" || selected === "short_let" ? selected : "rent",
  );
  const navigate = useNavigate();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const query = new URLSearchParams({ listing_type: type });
    for (const [key, value] of data)
      if (String(value)) query.set(key, String(value));
    navigate(`/properties?${query}`);
  }
  return (
    <form onSubmit={submit} className="search-wrap compact">
      <div className="search-tabs">
        {[
          ["sale", "Buy"],
          ["rent", "Rent"],
          ["short_let", "Short let"],
        ].map(([value, label]) => (
          <button
            type="button"
            className={type === value ? "active" : ""}
            aria-pressed={type === value}
            key={value}
            onClick={() => {
              setType(value);
              const next = new URLSearchParams(params);
              next.set("listing_type", value);
              next.delete("cursor");
              navigate(`/properties?${next}`);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="search-bar">
        <label className="location-input">
          <Search size={20} />
          <input
            name="q"
            aria-label="Location or property"
            placeholder="Where do you want to live?"
            defaultValue={params.get("q") || ""}
          />
        </label>
        <label>
          <span>Property type</span>
          <select
            name="property_type"
            defaultValue={params.get("property_type") || ""}
          >
            <option value="">Any type</option>
            {[
              "apartment",
              "house",
              "duplex",
              "land",
              "commercial",
              "office",
            ].map((t) => (
              <option key={t} value={t}>
                {t[0].toUpperCase() + t.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Max. price</span>
          <select name="max_price" defaultValue={params.get("max_price") || ""}>
            <option value="">Any price</option>
            {[2000000, 5000000, 10000000, 50000000, 100000000, 250000000].map(
              (p) => (
                <option value={p} key={p}>
                  {money(p)}
                </option>
              ),
            )}
          </select>
        </label>
        <label>
          <span>Bedrooms</span>
          <select
            name="min_bedrooms"
            defaultValue={params.get("min_bedrooms") || ""}
          >
            <option value="">Any</option>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n}+
              </option>
            ))}
          </select>
        </label>
        <button className="search-submit" aria-label="Search properties">
          <ArrowRight size={22} />
          <span>Search</span>
        </button>
      </div>
    </form>
  );
}
export function PropertyCard({
  property: p,
  saved = false,
  onSave,
  highlighted = false,
}: {
  property: Property;
  saved?: boolean;
  onSave?: (p: Property) => void;
  highlighted?: boolean;
}) {
  const preview = p.id.startsWith("preview");
  const distance = asNumber(p.distance_km);
  const extras =
    typeof p.move_in_total === "number" && p.move_in_total > p.price
      ? p.move_in_total
      : null;
  return (
    <article className={`property-card ${highlighted ? "highlighted" : ""}`}>
      <div className="card-image">
        <Link to={preview ? "/properties" : `/properties/${p.slug}`}>
          <img
            src={p.cover_image || p.images?.[0]?.url || hero}
            alt={p.title}
            loading="lazy"
          />
        </Link>
        <span className="listing-badge">
          {p.listing_type === "sale"
            ? "For sale"
            : p.listing_type === "rent"
              ? "For rent"
              : "Short let"}
        </span>
        <div className="media-badges">
          {p.is_featured && <span>Featured</span>}
          {p.is_verified && (
            <span>
              <BadgeCheck size={13} /> Verified
            </span>
          )}
          {p.has_video && (
            <span>
              <Video size={13} /> Video
            </span>
          )}
        </div>
        <button
          className={`save-button ${saved ? "saved" : ""}`}
          aria-label={saved ? "Remove from saved properties" : "Save property"}
          onClick={() => onSave?.(p)}
        >
          <Heart size={22} fill={saved ? "currentColor" : "none"} />
        </button>
        {preview && <span className="preview-label">Sample listing</span>}
      </div>
      <Link
        className="card-copy"
        to={preview ? "/properties" : `/properties/${p.slug}`}
      >
        <div className="card-price">
          {money(p.price)}
          {p.rental_period && <span> / {p.rental_period}</span>}
        </div>
        {extras !== null && (
          <p className="card-movein">{money(extras)} to move in</p>
        )}
        <h3>{p.title}</h3>
        <p className="card-location">
          <MapPin size={12} />
          {p.area ? `${p.area}, ` : ""}
          {p.city}
          {distance !== null && (
            <span className="card-distance">
              {" · "}
              {distance < 1
                ? `${Math.round(distance * 1000)} m away`
                : `${distance.toFixed(1)} km away`}
            </span>
          )}
        </p>
        <div className="card-stats">
          <span>
            <BedDouble />
            {p.bedrooms ?? "—"} beds
          </span>
          <span>
            <Bath />
            {p.bathrooms ?? "—"} baths
          </span>
          <span>
            <Maximize />
            {p.size_sqm ?? "—"} sqm
          </span>
        </div>
      </Link>
    </article>
  );
}
