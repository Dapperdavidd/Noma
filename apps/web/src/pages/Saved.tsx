import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Heart } from "lucide-react";
import { api, type Property } from "../api";
import { Notice, PropertyCard } from "../components";
import { useFavorites } from "../favorites";
import { usePageMeta } from "../meta";

export function Saved() {
  const favorites = useFavorites();
  const [items, setItems] = useState<Property[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  usePageMeta({ title: "Saved homes | NOMA", noindex: true });
  useEffect(() => {
    let active = true;
    async function load() {
      const found = await api<{
        data: Property[];
        next_cursor: string | null;
      }>("/favorites/properties");
      if (active) {
        setItems(found.data);
        setCursor(found.next_cursor);
      }
    }
    if (!favorites.ready) return;
    if (favorites.ids.length)
      void load()
        .catch((e) => setError(e.message))
        .finally(() => {
          if (active) setLoaded(true);
        });
    else {
      setItems([]);
      setCursor(null);
      setLoaded(true);
    }
    return () => {
      active = false;
    };
  }, [favorites.ids, favorites.ready]);
  async function showMore() {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const page = await api<{
        data: Property[];
        next_cursor: string | null;
      }>(`/favorites/properties?cursor=${encodeURIComponent(cursor)}`);
      setItems((current) => [...current, ...page.data]);
      setCursor(page.next_cursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }
  return (
    <>
      <div className="eyebrow">KEEP THE POSSIBILITIES CLOSE</div>
      <h1>Your saved spaces.</h1>
      <p className="lede">
        Properties you have kept.{" "}
        <Link className="text-link" to="/saved-searches">
          Saved searches
        </Link>{" "}
        are where you ask to hear about new ones.
      </p>
      {(error || favorites.error) && (
        <Notice error>{error || favorites.error}</Notice>
      )}
      {!loaded && (
        <div className="skeleton-grid">
          {[1, 2, 3, 4].map((i) => (
            <div className="skeleton" key={i} />
          ))}
        </div>
      )}
      <div className="property-grid">
        {items.map((p) => (
          <PropertyCard
            key={p.id}
            property={p}
            saved
            onSave={favorites.toggle}
          />
        ))}
      </div>
      {cursor && (
        <button
          className="button ghost load-more"
          onClick={() => void showMore()}
          disabled={loadingMore}
        >
          {loadingMore ? "Loading…" : "Show more saved properties"}
        </button>
      )}
      {loaded && !items.length && !error && !favorites.error && (
        <div className="empty">
          <Heart size={40} />
          <h2>Something will feel right.</h2>
          <p>
            {favorites.ids.length
              ? "The homes you saved are no longer available. Tap the heart on another to keep it here."
              : "Tap the heart on a property to keep it here."}
          </p>
          <Link to="/properties" className="button olive">
            Explore properties <ArrowRight size={16} />
          </Link>
        </div>
      )}
    </>
  );
}
