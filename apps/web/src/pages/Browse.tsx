import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowRight,
  BookmarkPlus,
  Building2,
  ChevronDown,
  Crosshair,
  List,
  Map as MapIcon,
  SlidersHorizontal,
} from "lucide-react";
import { api, type Property } from "../api";
import {
  Header,
  Footer,
  MAP_KEYS,
  Notice,
  SearchBar,
  PropertyCard,
} from "../components";
import { useFavorites } from "../favorites";
import { useAuth } from "../auth";
import { PropertyFilters } from "../filters";
import { ResultsMap } from "../PropertyMap";
import { currentPosition, type Coordinate, type MapRegion } from "../maps";
import { usePageMeta } from "../meta";

/// Save the search currently on screen, so its owner can be told when
/// something new matches it.
///
/// Only offered to a signed-in person, because a saved search belongs to an
/// account. Map bounds are dropped: a saved search should mean "two-bedroom
/// flats in Lekki", not "whatever was inside the rectangle on my screen at the
/// time", which would never match anything again once the map moved.
function SaveSearch({ params }: { params: URLSearchParams }) {
  const [state, setState] = useState<"idle" | "naming" | "saving" | "saved">(
    "idle",
  );
  const [name, setName] = useState("");
  const [alerts, setAlerts] = useState(true);
  const [error, setError] = useState("");

  const query = (() => {
    const copy = new URLSearchParams(params);
    for (const key of [...MAP_KEYS, "cursor", "limit", "sort"])
      copy.delete(key);
    return copy.toString();
  })();

  async function save() {
    setState("saving");
    setError("");
    try {
      await api("/saved-searches", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          query,
          alerts_enabled: alerts,
          frequency: "daily",
        }),
      });
      setState("saved");
    } catch (reason) {
      setError((reason as Error).message);
      setState("naming");
    }
  }

  if (state === "saved")
    return (
      <p className="save-search-done fine-print">
        Saved.{" "}
        <Link className="text-link" to="/saved-searches">
          Manage saved searches
        </Link>
      </p>
    );

  if (state === "idle")
    return (
      <button
        type="button"
        className="button outline"
        onClick={() => {
          setState("naming");
          setName(suggestName(params));
        }}
      >
        <BookmarkPlus size={15} /> Save this search
      </button>
    );

  return (
    <form
      className="save-search-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) void save();
      }}
    >
      <label>
        Name this search
        <input
          value={name}
          autoFocus
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          placeholder="2 bed in Lekki"
        />
      </label>
      <label className="inline-check">
        <input
          type="checkbox"
          checked={alerts}
          onChange={(event) => setAlerts(event.target.checked)}
        />
        Tell me when something new matches
      </label>
      {error && <Notice>{error}</Notice>}
      <div className="save-search-buttons">
        <button
          type="submit"
          className="button small"
          disabled={state === "saving" || !name.trim()}
        >
          {state === "saving" ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          className="text-link"
          onClick={() => setState("idle")}
        >
          Cancel
        </button>
      </div>
      <p className="fine-print">
        Checked once a day to begin with; you can change that, or stop it, from
        your saved searches.
      </p>
    </form>
  );
}

/// A first guess at a name, so the common case is one press and a confirm.
function suggestName(params: URLSearchParams) {
  const bedrooms = params.get("min_bedrooms");
  const words = params.get("q");
  const type = params.get("listing_type");
  const parts = [
    bedrooms ? `${bedrooms} bed` : null,
    words || null,
    type === "rent" ? "to rent" : type === "sale" ? "for sale" : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : "My search";
}

export function Browse({ discover = false }: { discover?: boolean }) {
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const [items, setItems] = useState<Property[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [view, setView] = useState<"list" | "map">("list");
  const [selected, setSelected] = useState<string | null>(null);
  const [mapCenter, setMapCenter] = useState<Coordinate | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState("");
  // The area the map is currently showing, held until the person asks to
  // search it. Panning the map does not silently change the results.
  const pendingRegion = useRef<MapRegion | null>(null);
  const [regionDirty, setRegionDirty] = useState(false);
  const favorites = useFavorites();
  const key = params.toString();
  usePageMeta({
    title: discover
      ? "Discover properties across Nigeria | NOMA"
      : "Find a place to rent or buy | NOMA",
    description: discover
      ? "New, featured and verified homes, apartments and spaces listed by real people across Nigeria."
      : "Search homes, apartments and spaces for sale, rent and short let across Nigeria on a map or as a list.",
  });
  const nearby = params.has("near_latitude");
  const areaSearch = params.has("north");
  const requestKey =
    discover && !params.has("sort") && !nearby
      ? `${key}${key ? "&" : ""}sort=featured`
      : key;
  // Asking for mapped results only would hide listings without a pin, so the
  // list stays complete and the map simply shows fewer of them.
  const radius = params.get("radius_km") || "5";
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError("");
    api<{ data: Property[]; next_cursor: string | null }>(
      `/properties?${requestKey}`,
    )
      .then((v) => {
        if (active) {
          setItems(v.data);
          setCursor(v.next_cursor);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [requestKey]);
  const searchThisArea = useCallback(() => {
    const region = pendingRegion.current;
    if (!region) return;
    const next = new URLSearchParams(params);
    for (const mapKey of MAP_KEYS) next.delete(mapKey);
    next.set("north", region.north.toFixed(6));
    next.set("south", region.south.toFixed(6));
    next.set("east", region.east.toFixed(6));
    next.set("west", region.west.toFixed(6));
    next.delete("cursor");
    setRegionDirty(false);
    setParams(next);
  }, [params, setParams]);

  function clearMapArea() {
    const next = new URLSearchParams(params);
    for (const mapKey of MAP_KEYS) next.delete(mapKey);
    next.delete("cursor");
    if (next.get("sort") === "distance") next.delete("sort");
    setRegionDirty(false);
    setMapCenter(null);
    setParams(next);
  }

  async function searchNearMe() {
    setLocating(true);
    setLocationError("");
    try {
      const position = await currentPosition();
      const next = new URLSearchParams(params);
      for (const mapKey of MAP_KEYS) next.delete(mapKey);
      next.set("near_latitude", position.latitude.toFixed(6));
      next.set("near_longitude", position.longitude.toFixed(6));
      next.set("radius_km", params.get("radius_km") || "5");
      next.set("sort", "distance");
      next.delete("cursor");
      setMapCenter(position);
      setView("map");
      setParams(next);
    } catch (reason) {
      // A declined permission is a normal outcome, not a failure of the page.
      setLocationError((reason as Error).message);
    } finally {
      setLocating(false);
    }
  }

  async function more() {
    setLoadingMore(true);
    try {
      const p = new URLSearchParams(requestKey);
      if (cursor) p.set("cursor", cursor);
      const v = await api<{ data: Property[]; next_cursor: string | null }>(
        `/properties?${p}`,
      );
      setItems((old) => [...old, ...v.data]);
      setCursor(v.next_cursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }
  return (
    <>
      <Header />
      <main id="main" className="section browse">
        <div className="eyebrow">
          {discover ? "DISCOVER REAL SPACES" : "MAKE YOURSELF AT HOME"}
        </div>
        <h1>
          {discover
            ? "Explore every published property."
            : "Find your next chapter."}
        </h1>
        {discover && (
          <p className="intro">
            New, featured and verified properties from people across Nigeria.
          </p>
        )}
        <SearchBar key={key} />
        <div className="results-toolbar">
          <span className="result-count">
            {busy
              ? "Searching…"
              : `${items.length} ${items.length === 1 ? "property" : "properties"}${cursor ? " and more" : ""}`}
          </span>
          <div className="result-controls">
            <div className="view-switch" role="group" aria-label="Result view">
              <button
                type="button"
                className={view === "list" ? "active" : ""}
                aria-pressed={view === "list"}
                onClick={() => setView("list")}
              >
                <List size={15} /> List
              </button>
              <button
                type="button"
                className={view === "map" ? "active" : ""}
                aria-pressed={view === "map"}
                onClick={() => setView("map")}
              >
                <MapIcon size={15} /> Map
              </button>
            </div>
            {user && <SaveSearch params={params} />}
            <button
              type="button"
              className="button outline nearby"
              disabled={locating}
              onClick={() => void searchNearMe()}
            >
              <Crosshair size={15} />
              {locating ? "Finding you…" : "Near me"}
            </button>
            <PropertyFilters />
            <label className="sort">
              <SlidersHorizontal size={16} />
              <select
                aria-label="Sort properties"
                value={
                  params.get("sort") ||
                  (nearby ? "distance" : discover ? "featured" : "newest")
                }
                onChange={(e) => {
                  const next = new URLSearchParams(params);
                  next.set("sort", e.target.value);
                  next.delete("cursor");
                  setParams(next);
                }}
              >
                {nearby && <option value="distance">Nearest first</option>}
                <option value="newest">Newest first</option>
                <option value="featured">Featured and verified</option>
                <option value="price_asc">Price: low to high</option>
                <option value="price_desc">Price: high to low</option>
              </select>
            </label>
          </div>
        </div>
        {error && <Notice error>{error}</Notice>}
        {locationError && <Notice error>{locationError}</Notice>}
        {favorites.error && <Notice error>{favorites.error}</Notice>}
        {(areaSearch || nearby) && (
          <div className="map-area-notice">
            <span>
              {nearby
                ? `Showing properties within ${radius} km of where you are${
                    (params.get("sort") || "distance") === "distance"
                      ? ", nearest first"
                      : ""
                  }.`
                : "Showing properties inside the map area you searched."}
            </span>
            {nearby && (
              <label className="radius">
                Distance
                <select
                  value={radius}
                  onChange={(event) => {
                    const next = new URLSearchParams(params);
                    next.set("radius_km", event.target.value);
                    next.delete("cursor");
                    setParams(next);
                  }}
                >
                  {["1", "2", "5", "10", "25", "50"].map((value) => (
                    <option key={value} value={value}>
                      {value} km
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className="text-link" onClick={clearMapArea}>
              Search everywhere again
            </button>
          </div>
        )}
        {view === "map" && (
          <div className="map-panel">
            <ResultsMap
              properties={items}
              selectedId={selected}
              center={mapCenter}
              onSelect={(property) => setSelected(property.id)}
              onRegionChange={(region) => {
                pendingRegion.current = region;
                setRegionDirty(true);
              }}
            />
            {regionDirty && (
              <button
                type="button"
                className="button olive search-area"
                onClick={searchThisArea}
              >
                Search this area
              </button>
            )}
          </div>
        )}
        {busy ? (
          <div className="skeleton-grid">
            {[1, 2, 3, 4].map((i) => (
              <div className="skeleton" key={i} />
            ))}
          </div>
        ) : (
          <div className="property-grid">
            {items.map((p) => (
              <PropertyCard
                key={p.id}
                property={p}
                saved={favorites.ids.includes(p.id)}
                onSave={favorites.toggle}
                highlighted={p.id === selected}
              />
            ))}
          </div>
        )}
        {!busy && !error && !items.length && (
          <div className="empty">
            <Building2 size={42} />
            <h2>A little room for possibility.</h2>
            <p>
              {params.size
                ? "No published properties match this search yet. Try another location or broaden your filters."
                : "No published properties are available yet. Check back soon as new homes are added."}
            </p>
            {params.size > 0 && (
              <Link
                className="button olive"
                to={discover ? "/discover" : "/properties"}
              >
                Clear filters <ArrowRight size={16} />
              </Link>
            )}
          </div>
        )}
        {cursor && (
          <button
            className="button outline load-more"
            disabled={loadingMore}
            onClick={more}
          >
            {loadingMore ? "Loading…" : "Show more properties"}
            <ChevronDown size={16} />
          </button>
        )}
      </main>
      <Footer />
    </>
  );
}
