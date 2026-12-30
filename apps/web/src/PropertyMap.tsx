import { useEffect, useId, useRef, useState } from "react";
import { MapPin, Crosshair, Search as SearchIcon } from "lucide-react";
import {
  mapsReady,
  mapsUnavailableReason,
  createMap,
  regionOf,
  searchPlaces,
  describeCoordinate,
  currentPosition,
  type Coordinate,
  type MapRegion,
  type MapLibreMap,
  type Marker,
  type GeoJSONSource,
  type MapsRuntime,
  type PlaceResult,
} from "./maps";
import { coordinatesOf, money, type Property } from "./api";
import { Notice } from "./components";

/// Centre of Nigeria, used until there is something better to show.
const FALLBACK_CENTER: Coordinate = { latitude: 9.082, longitude: 8.6753 };
/// Whole-country view, a city, and a street.
const COUNTRY_ZOOM = 5.4;
const CITY_ZOOM = 12.5;
const STREET_ZOOM = 15.5;

const SELECTED_COLOUR = "#8a9a5b";
const PIN_COLOUR = "#333822";

const SOURCE = "noma-properties";

type PointProperties = {
  id: string;
  title: string;
  subtitle: string;
  selected: boolean;
};

function collection(properties: Property[], selectedId?: string | null) {
  const features = properties
    .map((property) => ({ property, pin: coordinatesOf(property) }))
    .filter(
      (entry): entry is { property: Property; pin: Coordinate } =>
        entry.pin !== null,
    )
    .map(({ property, pin }) => ({
      type: "Feature" as const,
      geometry: {
        type: "Point" as const,
        coordinates: [pin.longitude, pin.latitude],
      },
      properties: {
        id: property.id,
        title: property.title,
        subtitle: `${money(property.price)}${
          property.rental_period ? ` / ${property.rental_period}` : ""
        }`,
        selected: property.id === selectedId,
      } satisfies PointProperties,
    }));
  return { type: "FeatureCollection" as const, features };
}

/// A map of search results.
///
/// Pins come from the published coordinates the API returns, which are
/// approximate for any home somebody lives in. The component never has the
/// precise location, so it cannot leak one.
///
/// Dense results are grouped into counted clusters rather than drawn as a pile
/// of overlapping pins; pressing a cluster zooms into it.
export function ResultsMap({
  properties,
  selectedId,
  onSelect,
  onRegionChange,
  center,
}: {
  properties: Property[];
  selectedId?: string | null;
  onSelect?: (property: Property) => void;
  onRegionChange?: (region: MapRegion) => void;
  center?: Coordinate | null;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const regionHandler = useRef(onRegionChange);
  const selectHandler = useRef(onSelect);
  const latest = useRef({ properties, selectedId });
  const runtime = useRef<MapsRuntime | null>(null);
  /// Set once the view has been framed around the first results, so later
  /// pages do not yank the map back from wherever the person moved it.
  const framed = useRef(false);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  regionHandler.current = onRegionChange;
  selectHandler.current = onSelect;
  latest.current = { properties, selectedId };

  useEffect(() => {
    let cancelled = false;
    let instance: MapLibreMap | null = null;
    mapsReady()
      .then((maps) => {
        if (cancelled || !container.current) return;
        if (!maps) {
          setError(
            mapsUnavailableReason() || "Maps are not available right now.",
          );
          return;
        }
        runtime.current = maps;
        instance = createMap(maps, container.current, {
          center: center ?? FALLBACK_CENTER,
          zoom: center ? CITY_ZOOM : COUNTRY_ZOOM,
        });
        instance.addControl(
          new maps.maplibre.NavigationControl({ showCompass: false }),
          "top-right",
        );
        instance.addControl(
          new maps.maplibre.GeolocateControl({ showAccuracyCircle: false }),
          "top-right",
        );
        instance.on("load", () => {
          if (cancelled || !instance) return;
          instance.addSource(SOURCE, {
            type: "geojson",
            data: collection(
              latest.current.properties,
              latest.current.selectedId,
            ),
            cluster: true,
            clusterRadius: 48,
            // Past this, pins separate so an individual listing can be chosen.
            clusterMaxZoom: 14,
          });
          instance.addLayer({
            id: "clusters",
            type: "circle",
            source: SOURCE,
            filter: ["has", "point_count"],
            paint: {
              "circle-color": PIN_COLOUR,
              "circle-opacity": 0.9,
              "circle-stroke-width": 2,
              "circle-stroke-color": "#ffffff",
              "circle-radius": [
                "step",
                ["get", "point_count"],
                16,
                10,
                21,
                50,
                27,
              ],
            },
          });
          instance.addLayer({
            id: "cluster-count",
            type: "symbol",
            source: SOURCE,
            filter: ["has", "point_count"],
            layout: {
              "text-field": ["get", "point_count_abbreviated"],
              "text-size": 12,
              "text-font": ["Noto Sans Bold", "Open Sans Bold"],
            },
            paint: { "text-color": "#ffffff" },
          });
          instance.addLayer({
            id: "points",
            type: "circle",
            source: SOURCE,
            filter: ["!", ["has", "point_count"]],
            paint: {
              "circle-color": [
                "case",
                ["get", "selected"],
                SELECTED_COLOUR,
                PIN_COLOUR,
              ],
              "circle-radius": ["case", ["get", "selected"], 11, 8],
              "circle-stroke-width": 2,
              "circle-stroke-color": "#ffffff",
            },
          });

          // Pressing a cluster opens it rather than selecting anything.
          instance.on("click", "clusters", (event) => {
            const feature = event.features?.[0];
            const id = feature?.properties?.cluster_id;
            if (!instance || id === undefined) return;
            const source = instance.getSource<GeoJSONSource>(SOURCE);
            if (!source) return;
            void source
              .getClusterExpansionZoom(Number(id))
              .then((zoom) => {
                const geometry = feature?.geometry;
                if (!instance || geometry?.type !== "Point") return;
                instance.easeTo({
                  center: geometry.coordinates as [number, number],
                  zoom,
                });
              })
              .catch(() => {});
          });
          instance.on("click", "points", (event) => {
            const id = event.features?.[0]?.properties?.id;
            if (!id) return;
            const found = latest.current.properties.find(
              (property) => property.id === id,
            );
            if (found) selectHandler.current?.(found);
          });
          for (const layer of ["clusters", "points"]) {
            instance.on("mouseenter", layer, () => {
              if (instance) instance.getCanvas().style.cursor = "pointer";
            });
            instance.on("mouseleave", layer, () => {
              if (instance) instance.getCanvas().style.cursor = "";
            });
          }
          setReady(true);
        });
        // Report the visible area only once the person stops moving the map, so
        // panning does not fire a search on every frame.
        instance.on("moveend", () => {
          if (!instance) return;
          const region = regionOf(instance);
          if (region) regionHandler.current?.(region);
        });
        map.current = instance;
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError((reason as Error).message);
      });
    return () => {
      cancelled = true;
      instance?.remove();
      map.current = null;
    };
    // The map is created once; markers and centring are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push the current results into the existing source rather than rebuilding
  // the map, so a new page of results does not reset the view.
  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready) return;
    const source = instance.getSource<GeoJSONSource>(SOURCE);
    source?.setData(collection(properties, selectedId));
  }, [properties, selectedId, ready]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready || !center) return;
    instance.easeTo({
      center: [center.longitude, center.latitude],
      zoom: CITY_ZOOM,
    });
  }, [center, ready]);

  // Frame the results the first time they arrive. Opening on the whole country
  // when every result is in one city means the person's first action is always
  // to zoom in. Only done once, and never when the person has chosen a point
  // to search from or has already moved the map, because overriding a view
  // somebody deliberately set is worse than a bad default.
  useEffect(() => {
    const instance = map.current;
    const maps = runtime.current;
    if (!instance || !maps || !ready || center || framed.current) return;
    const points = properties
      .map(coordinatesOf)
      .filter((pin): pin is Coordinate => pin !== null);
    if (!points.length) return;
    framed.current = true;
    if (points.length === 1) {
      instance.easeTo({
        center: [points[0].longitude, points[0].latitude],
        zoom: CITY_ZOOM,
      });
      return;
    }
    const bounds = new maps.maplibre.LngLatBounds();
    for (const pin of points) bounds.extend([pin.longitude, pin.latitude]);
    instance.fitBounds(bounds, {
      padding: 64,
      maxZoom: CITY_ZOOM,
      duration: 600,
    });
  }, [properties, ready, center]);

  const mappedCount = properties.filter(
    (property) => coordinatesOf(property) !== null,
  ).length;

  if (error)
    return (
      <div className="map-fallback">
        <MapPin size={24} />
        <p>{error}</p>
        <p className="fine-print">
          The list of properties below is complete either way.
        </p>
      </div>
    );
  return (
    <div className="results-map">
      <div
        ref={container}
        className="map-canvas"
        role="application"
        aria-label="Map of properties. The full list of results is also below."
      />
      {ready && mappedCount < properties.length && (
        <p className="fine-print map-note">
          {properties.length - mappedCount} of {properties.length} results do
          not have a location yet and are not shown on the map.
        </p>
      )}
    </div>
  );
}

/// Mount a map only once it is actually scrolled into view.
///
/// The renderer is a third of a megabyte compressed. Most people reading a
/// listing never reach the map, and mobile data in Nigeria is not free, so it
/// is not downloaded until it is about to be looked at. `rootMargin` starts the
/// load slightly before it appears, so scrolling does not wait for it.
function useInView<T extends HTMLElement>(ref: React.RefObject<T | null>) {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (inView || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setInView(true);
      },
      { rootMargin: "300px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, inView]);
  return inView;
}

/// A single-property map, used on a listing page.
export function LocationMap({
  coordinate,
  title,
  approximate,
}: {
  coordinate: Coordinate;
  title: string;
  approximate: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const visible = useInView(container);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let instance: MapLibreMap | null = null;
    mapsReady()
      .then((maps) => {
        if (cancelled || !container.current) return;
        if (!maps) {
          setError(
            mapsUnavailableReason() || "Maps are not available right now.",
          );
          return;
        }
        instance = createMap(maps, container.current, {
          center: coordinate,
          // An approximate pin is shown at a wider zoom, because zooming into a
          // snapped coordinate would imply a precision it does not have.
          zoom: approximate ? 13.5 : 16,
        });
        instance.addControl(
          new maps.maplibre.NavigationControl({ showCompass: false }),
          "top-right",
        );
        new maps.maplibre.Marker({ color: PIN_COLOUR })
          .setLngLat([coordinate.longitude, coordinate.latitude])
          .addTo(instance);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError((reason as Error).message);
      });
    return () => {
      cancelled = true;
      instance?.remove();
    };
  }, [coordinate.latitude, coordinate.longitude, title, approximate, visible]);

  if (error)
    return (
      <div className="map-fallback">
        <MapPin size={20} />
        <p>{error}</p>
      </div>
    );
  return (
    <div
      ref={container}
      className="map-canvas detail-map"
      role="application"
      aria-label={`Map showing ${title}`}
    />
  );
}

/// The lister's pin picker: search for the address, or drag the map and drop
/// the pin where the property actually is.
export function PinPicker({
  value,
  onChange,
  addressHint,
}: {
  value: Coordinate | null;
  onChange: (coordinate: Coordinate | null) => void;
  addressHint?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const marker = useRef<Marker | null>(null);
  const runtime = useRef<MapsRuntime | null>(null);
  const change = useRef(onChange);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PlaceResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [described, setDescribed] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [searchable, setSearchable] = useState(false);
  const [manual, setManual] = useState({ latitude: "", longitude: "" });
  const listId = useId();
  change.current = onChange;

  useEffect(() => {
    let cancelled = false;
    let instance: MapLibreMap | null = null;
    mapsReady()
      .then((maps) => {
        if (cancelled || !container.current) return;
        if (!maps) {
          setUnavailable(
            mapsUnavailableReason() || "Maps are not available right now.",
          );
          return;
        }
        runtime.current = maps;
        setSearchable(maps.search);
        const start = value ?? FALLBACK_CENTER;
        instance = createMap(maps, container.current, {
          center: start,
          zoom: value ? STREET_ZOOM : COUNTRY_ZOOM,
        });
        instance.addControl(
          new maps.maplibre.NavigationControl({ showCompass: false }),
          "top-right",
        );
        // Tapping the map moves the pin, which is the gesture people try first.
        instance.on("click", (event) => {
          change.current({
            latitude: event.lngLat.lat,
            longitude: event.lngLat.lng,
          });
        });
        map.current = instance;
        setReady(true);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setUnavailable((reason as Error).message);
      });
    return () => {
      cancelled = true;
      marker.current?.remove();
      marker.current = null;
      instance?.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the manual fields showing the current pin, however it was placed.
  useEffect(() => {
    setManual(
      value
        ? {
            latitude: value.latitude.toFixed(6),
            longitude: value.longitude.toFixed(6),
          }
        : { latitude: "", longitude: "" },
    );
  }, [value?.latitude, value?.longitude]);

  useEffect(() => {
    const instance = map.current;
    const maps = runtime.current;
    if (!instance || !maps || !ready) return;
    if (!value) {
      marker.current?.remove();
      marker.current = null;
      return;
    }
    if (marker.current) {
      marker.current.setLngLat([value.longitude, value.latitude]);
      return;
    }
    // Dragging is the other gesture people try, so both are supported.
    const created = new maps.maplibre.Marker({
      color: SELECTED_COLOUR,
      draggable: true,
    })
      .setLngLat([value.longitude, value.latitude])
      .addTo(instance);
    created.on("dragend", () => {
      const moved = created.getLngLat();
      change.current({ latitude: moved.lat, longitude: moved.lng });
    });
    marker.current = created;
  }, [value, ready]);

  useEffect(() => {
    if (!value) {
      setDescribed(null);
      return;
    }
    // Naming the street needs the same service as address search.
    if (!searchable) return;
    let cancelled = false;
    void describeCoordinate(value).then((description) => {
      if (!cancelled) setDescribed(description);
    });
    return () => {
      cancelled = true;
    };
  }, [value, searchable]);

  async function find(term: string) {
    setSearching(true);
    setError("");
    try {
      const found = await searchPlaces(term);
      setResults(found);
      if (!found.length) setError("No place matched that search.");
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setSearching(false);
    }
  }

  async function useMyLocation() {
    setError("");
    try {
      onChange(await currentPosition());
    } catch (reason) {
      setError((reason as Error).message);
    }
  }

  // Searching needs the geocoder; the browser's own location, tapping the map
  // and typed coordinates do not. When either the map or the geocoder is
  // unavailable, the ways that still work stay available and the manual entry
  // opens by itself, so a lister is never blocked from publishing because a
  // third party is unreachable.
  const mapAvailable = !unavailable;
  return (
    <div className="pin-picker">
      <div className="pin-search">
        {searchable && (
          <label>
            Find the address on the map
            <div className="pin-search-row">
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={addressHint || "e.g. 12 Admiralty Way, Lekki"}
                aria-describedby={listId}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void find(query);
                  }
                }}
              />
              <button
                type="button"
                className="button outline"
                disabled={searching || query.trim().length < 3}
                onClick={() => void find(query)}
              >
                <SearchIcon size={15} /> {searching ? "Searching…" : "Search"}
              </button>
            </div>
          </label>
        )}
        <button
          type="button"
          className="button outline small"
          onClick={() => void useMyLocation()}
        >
          <Crosshair size={15} /> Use my location
        </button>
        {results.length > 0 && (
          <ul className="pin-results" id={listId}>
            {results.map((place) => (
              <li
                key={`${place.coordinate.latitude},${place.coordinate.longitude}`}
              >
                <button
                  type="button"
                  onClick={() => {
                    onChange(place.coordinate);
                    setResults([]);
                    setQuery(place.address || place.name);
                  }}
                >
                  <strong>{place.name}</strong>
                  <span>{place.address}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {error && <Notice error>{error}</Notice>}
      {mapAvailable ? (
        <div
          ref={container}
          className="map-canvas pin-canvas"
          role="application"
          aria-label="Place the property pin"
        />
      ) : (
        <div className="map-fallback">
          <MapPin size={20} />
          <p>{unavailable}</p>
          <p className="fine-print">
            You can still place the property using your current location, or by
            entering its coordinates below.
          </p>
        </div>
      )}
      <details className="manual-pin" open={!mapAvailable || undefined}>
        <summary>Enter coordinates instead</summary>
        <div className="form-row">
          <label>
            Latitude
            <input
              type="number"
              step="0.000001"
              min="-90"
              max="90"
              inputMode="decimal"
              value={manual.latitude}
              onChange={(event) =>
                setManual((old) => ({ ...old, latitude: event.target.value }))
              }
              placeholder="6.441234"
            />
          </label>
          <label>
            Longitude
            <input
              type="number"
              step="0.000001"
              min="-180"
              max="180"
              inputMode="decimal"
              value={manual.longitude}
              onChange={(event) =>
                setManual((old) => ({ ...old, longitude: event.target.value }))
              }
              placeholder="3.471234"
            />
          </label>
        </div>
        <button
          type="button"
          className="button outline small"
          onClick={() => {
            const latitude = Number(manual.latitude);
            const longitude = Number(manual.longitude);
            if (
              !Number.isFinite(latitude) ||
              !Number.isFinite(longitude) ||
              Math.abs(latitude) > 90 ||
              Math.abs(longitude) > 180 ||
              (latitude === 0 && longitude === 0)
            ) {
              setError("Enter a latitude and longitude for the property.");
              return;
            }
            setError("");
            onChange({ latitude, longitude });
          }}
        >
          Use these coordinates
        </button>
        <p className="fine-print">
          Latitude then longitude, in decimal degrees. Somewhere in Lagos looks
          like 6.4412, 3.4712.
        </p>
      </details>
      <div className="pin-state">
        {value ? (
          <>
            <p>
              <MapPin size={14} /> Pin placed
              {described ? ` near ${described}` : ""}.
            </p>
            <button
              type="button"
              className="text-link"
              onClick={() => onChange(null)}
            >
              Remove the pin
            </button>
          </>
        ) : (
          <p className="fine-print">
            {mapAvailable
              ? `${searchable ? "Search for the address, press" : "Press"} “Use my location”, or tap the map to drop the pin. Drag the pin to adjust it.`
              : "Press “Use my location” while you are at the property, or enter its coordinates."}
          </p>
        )}
      </div>
    </div>
  );
}
