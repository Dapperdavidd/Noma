import { useEffect, useId, useRef, useState } from "react";
import { MapPin, Crosshair, Search as SearchIcon } from "lucide-react";
import {
  mapkitReady,
  mapsUnavailableReason,
  searchPlaces,
  describeCoordinate,
  currentPosition,
  type Coordinate,
  type MapRegion,
  type MapKitAnnotation,
  type MapKitMap,
  type PlaceResult,
} from "./maps";
import { coordinatesOf, money, type Property } from "./api";
import { Notice } from "./components";

/// Centre of Nigeria, used until there is something better to show.
const FALLBACK_CENTER: Coordinate = { latitude: 9.082, longitude: 8.6753 };

function regionOf(map: MapKitMap): MapRegion | null {
  // `region` is a CoordinateRegion; its bounding region gives the four edges.
  const region = map.region as
    | {
        toBoundingRegion?: () => {
          northLatitude: number;
          southLatitude: number;
          eastLongitude: number;
          westLongitude: number;
        };
      }
    | undefined;
  const bounds = region?.toBoundingRegion?.();
  if (!bounds) return null;
  return {
    north: bounds.northLatitude,
    south: bounds.southLatitude,
    east: bounds.eastLongitude,
    west: bounds.westLongitude,
  };
}

/// A map of search results.
///
/// Pins come from the published coordinates the API returns, which are
/// approximate for any home somebody lives in. The component never has the
/// precise location, so it cannot leak one.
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
  const map = useRef<MapKitMap | null>(null);
  const annotations = useRef<MapKitAnnotation[]>([]);
  const regionHandler = useRef(onRegionChange);
  const selectHandler = useRef(onSelect);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  regionHandler.current = onRegionChange;
  selectHandler.current = onSelect;

  useEffect(() => {
    let cancelled = false;
    let instance: MapKitMap | null = null;
    mapkitReady()
      .then((mapkit) => {
        if (cancelled || !container.current) return;
        if (!mapkit) {
          setError(
            mapsUnavailableReason() || "Maps are not available right now.",
          );
          return;
        }
        instance = new mapkit.Map(container.current, {
          showsUserLocationControl: true,
          showsCompass: mapkit.FeatureVisibility.Adaptive,
          showsScale: mapkit.FeatureVisibility.Adaptive,
          isRotationAvailable: false,
        });
        instance.region = new mapkit.CoordinateRegion(
          new mapkit.Coordinate(
            (center ?? FALLBACK_CENTER).latitude,
            (center ?? FALLBACK_CENTER).longitude,
          ),
          new mapkit.CoordinateSpan(center ? 0.08 : 8, center ? 0.08 : 8),
        );
        // Report the visible area only once the person stops moving the map,
        // so panning does not fire a search on every frame.
        instance.addEventListener("region-change-end", () => {
          if (!instance) return;
          const region = regionOf(instance);
          if (region) regionHandler.current?.(region);
        });
        map.current = instance;
        setReady(true);
      })
      .catch((reason) => {
        if (!cancelled) setError((reason as Error).message);
      });
    return () => {
      cancelled = true;
      instance?.destroy();
      map.current = null;
    };
    // The map is created once; markers and centring are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Draw one marker per mapped property, grouped by area so a dense city does
  // not become an unreadable pile of pins.
  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready) return;
    void mapkitReady().then((mapkit) => {
      if (!mapkit || map.current !== instance) return;
      if (annotations.current.length) {
        instance.removeAnnotations(annotations.current);
        annotations.current = [];
      }
      const mapped = properties
        .map((property) => ({ property, pin: coordinatesOf(property) }))
        .filter(
          (entry): entry is { property: Property; pin: Coordinate } =>
            entry.pin !== null,
        );
      const created = mapped.map(({ property, pin }) => {
        const marker = new mapkit.MarkerAnnotation(
          new mapkit.Coordinate(pin.latitude, pin.longitude),
          {
            title: property.title,
            subtitle: `${money(property.price)}${
              property.rental_period ? ` / ${property.rental_period}` : ""
            }`,
            color: property.id === selectedId ? "#8a9a5b" : "#333822",
            clusteringIdentifier: `${property.area || property.city}`,
          },
        );
        marker.data = { id: property.id };
        marker.addEventListener?.("select", () =>
          selectHandler.current?.(property),
        );
        return marker;
      });
      if (created.length) instance.addAnnotations(created);
      annotations.current = created;
    });
  }, [properties, selectedId, ready]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready || !center) return;
    void mapkitReady().then((mapkit) => {
      if (!mapkit || map.current !== instance) return;
      instance.setRegionAnimated(
        new mapkit.CoordinateRegion(
          new mapkit.Coordinate(center.latitude, center.longitude),
          new mapkit.CoordinateSpan(0.08, 0.08),
        ),
        true,
      );
    });
  }, [center, ready]);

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
        aria-label="Map of properties"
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

  useEffect(() => {
    let cancelled = false;
    let instance: MapKitMap | null = null;
    mapkitReady()
      .then((mapkit) => {
        if (cancelled || !container.current) return;
        if (!mapkit) {
          setError(
            mapsUnavailableReason() || "Maps are not available right now.",
          );
          return;
        }
        const point = new mapkit.Coordinate(
          coordinate.latitude,
          coordinate.longitude,
        );
        instance = new mapkit.Map(container.current, {
          showsCompass: mapkit.FeatureVisibility.Hidden,
          showsScale: mapkit.FeatureVisibility.Adaptive,
          isRotationAvailable: false,
        });
        // An approximate pin is shown at a wider zoom, because zooming into a
        // snapped coordinate would imply a precision it does not have.
        instance.region = new mapkit.CoordinateRegion(
          point,
          new mapkit.CoordinateSpan(
            approximate ? 0.02 : 0.005,
            approximate ? 0.02 : 0.005,
          ),
        );
        const marker = new mapkit.MarkerAnnotation(point, {
          title,
          color: "#333822",
        });
        instance.addAnnotations([marker]);
      })
      .catch((reason) => {
        if (!cancelled) setError((reason as Error).message);
      });
    return () => {
      cancelled = true;
      instance?.destroy();
    };
  }, [coordinate.latitude, coordinate.longitude, title, approximate]);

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
  const map = useRef<MapKitMap | null>(null);
  const marker = useRef<MapKitAnnotation | null>(null);
  const change = useRef(onChange);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PlaceResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [described, setDescribed] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [manual, setManual] = useState({ latitude: "", longitude: "" });
  const listId = useId();
  change.current = onChange;

  useEffect(() => {
    let cancelled = false;
    let instance: MapKitMap | null = null;
    mapkitReady()
      .then((mapkit) => {
        if (cancelled || !container.current) return;
        if (!mapkit) {
          setUnavailable(
            mapsUnavailableReason() || "Maps are not available right now.",
          );
          return;
        }
        const start = value ?? FALLBACK_CENTER;
        instance = new mapkit.Map(container.current, {
          showsUserLocationControl: true,
          showsCompass: mapkit.FeatureVisibility.Hidden,
          isRotationAvailable: false,
        });
        instance.region = new mapkit.CoordinateRegion(
          new mapkit.Coordinate(start.latitude, start.longitude),
          new mapkit.CoordinateSpan(value ? 0.01 : 6, value ? 0.01 : 6),
        );
        // Tapping the map moves the pin, which is the gesture people try first.
        instance.addEventListener("single-tap", (event) => {
          const point = (event as { pointOnPage?: { x: number; y: number } })
            .pointOnPage;
          if (!point || !instance) return;
          const converted = (
            instance as unknown as {
              convertPointOnPageToCoordinate: (point: {
                x: number;
                y: number;
              }) => { latitude: number; longitude: number };
            }
          ).convertPointOnPageToCoordinate(point);
          change.current({
            latitude: converted.latitude,
            longitude: converted.longitude,
          });
        });
        map.current = instance;
        setReady(true);
      })
      .catch((reason) => {
        if (!cancelled) setUnavailable((reason as Error).message);
      });
    return () => {
      cancelled = true;
      instance?.destroy();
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
    if (!instance || !ready) return;
    void mapkitReady().then((mapkit) => {
      if (!mapkit || map.current !== instance) return;
      if (marker.current) {
        instance.removeAnnotations([marker.current]);
        marker.current = null;
      }
      if (!value) return;
      const point = new mapkit.Coordinate(value.latitude, value.longitude);
      const created = new mapkit.MarkerAnnotation(point, {
        title: "This property",
        color: "#8a9a5b",
        draggable: true,
      });
      // Dragging is the other gesture people try, so both are supported.
      (
        created as unknown as {
          addEventListener?: (name: string, handler: () => void) => void;
        }
      ).addEventListener?.("drag-end", () => {
        const moved = created.coordinate as {
          latitude: number;
          longitude: number;
        };
        change.current({
          latitude: moved.latitude,
          longitude: moved.longitude,
        });
      });
      instance.addAnnotations([created]);
      marker.current = created;
    });
  }, [value, ready]);

  useEffect(() => {
    if (!value) {
      setDescribed(null);
      return;
    }
    let cancelled = false;
    void describeCoordinate(value).then((description) => {
      if (!cancelled) setDescribed(description);
    });
    return () => {
      cancelled = true;
    };
  }, [value]);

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

  // Searching needs Apple Maps; the browser's own location and typed
  // coordinates do not. When the map cannot load, the ways that still work stay
  // available and the manual entry opens by itself, so a lister is never
  // blocked from publishing because a map provider is unreachable.
  const mapAvailable = !unavailable;
  return (
    <div className="pin-picker">
      <div className="pin-search">
        <label>
          {mapAvailable
            ? "Find the address on the map"
            : "Find the address (search needs maps, which are unavailable)"}
          <div className="pin-search-row">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={addressHint || "e.g. 12 Admiralty Way, Lekki"}
              aria-describedby={listId}
              disabled={!mapAvailable}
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
              disabled={!mapAvailable || searching || query.trim().length < 3}
              onClick={() => void find(query)}
            >
              <SearchIcon size={15} /> {searching ? "Searching…" : "Search"}
            </button>
            <button
              type="button"
              className="button outline"
              onClick={() => void useMyLocation()}
            >
              <Crosshair size={15} /> Use my location
            </button>
          </div>
        </label>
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
      {error && <Notice>{error}</Notice>}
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
              ? "Search for the address, press \u201cUse my location\u201d, or tap the map to drop the pin. Drag the pin to adjust it."
              : "Press \u201cUse my location\u201d while you are at the property, or enter its coordinates."}
          </p>
        )}
      </div>
    </div>
  );
}
