// Maps, drawn with MapLibre GL JS.
//
// Tiles come from an OpenStreetMap-based vector tile host that needs no account
// and no key, so there is nothing secret in the page and no per-view cost to
// watch. The renderer is bundled with the app and loaded as its own chunk the
// first time a map is shown, so a visitor who never opens a map never downloads
// it.
//
// Address search and reverse geocoding go through NOMA's own API rather than
// straight to a geocoder: the key stays on the server, and both endpoints
// require a signed-in account so the free daily allowance cannot be spent by
// anonymous traffic.

import type {
  GeoJSONSource,
  Map as MapLibreMap,
  Marker,
  StyleSpecification,
} from "maplibre-gl";
// The renderer finds its worker beside its own file, which the production build
// moves, so the built address is handed to it. Without this maps work in
// development and stay blank on the real site.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

export type Coordinate = { latitude: number; longitude: number };

export type MapRegion = {
  north: number;
  south: number;
  east: number;
  west: number;
};

export type PlaceResult = {
  name: string;
  address: string;
  coordinate: Coordinate;
};

/// The module, once loaded, together with the configuration the server holds.
export type MapsRuntime = {
  maplibre: typeof import("maplibre-gl");
  styleUrl: string;
  attribution: string;
  /// False when no geocoding key is set, which hides address search and leaves
  /// the other ways of placing a pin in place.
  search: boolean;
};

type ConfigResponse = {
  configured: boolean;
  style_url?: string;
  attribution?: string;
  search?: boolean;
  reason?: string;
};

let loading: Promise<MapsRuntime | null> | null = null;
/// Set once the API says maps are turned off, so the app stops asking and shows
/// its fallback instead of retrying on every map it renders.
let unavailableReason: string | null = null;
let runtime: MapsRuntime | null = null;

/// Load the renderer and the server's map configuration once per page.
///
/// Returns null when maps are turned off for the deployment, which callers
/// treat as "show the fallback", not as an error.
export function mapsReady(): Promise<MapsRuntime | null> {
  if (unavailableReason) return Promise.resolve(null);
  if (!loading) {
    loading = (async () => {
      const response = await fetch("/api/v1/maps/config", {
        credentials: "include",
      });
      if (!response.ok) throw new Error("Maps are unavailable right now.");
      const body = (await response.json()) as ConfigResponse;
      if (!body.configured || !body.style_url) {
        unavailableReason =
          body.reason || "Maps are not configured for this deployment.";
        return null;
      }
      // Loaded here rather than at the top of the module so the renderer and
      // its style sheet are a separate chunk.
      const maplibre = await import("maplibre-gl");
      await import("maplibre-gl/dist/maplibre-gl.css");
      maplibre.setWorkerUrl(workerUrl);
      runtime = {
        maplibre,
        styleUrl: body.style_url,
        attribution: body.attribution || "",
        search: body.search === true,
      };
      return runtime;
    })().catch((error) => {
      // Allow a later attempt rather than wedging maps for the whole session.
      loading = null;
      throw error;
    });
  }
  return loading;
}

export function mapsUnavailableReason(): string | null {
  return unavailableReason;
}

/// Whether address search will work, for copy that has to be written before a
/// map has been loaded. Pessimistic until the configuration is known.
export function searchAvailable(): boolean {
  return runtime?.search === true;
}

/// Build a map on an element with the settings every NOMA map shares.
export function createMap(
  maps: MapsRuntime,
  container: HTMLElement,
  options: {
    center: Coordinate;
    zoom: number;
    interactive?: boolean;
  },
): MapLibreMap {
  const map = new maps.maplibre.Map({
    container,
    style: maps.styleUrl,
    center: [options.center.longitude, options.center.latitude],
    zoom: options.zoom,
    interactive: options.interactive !== false,
    // The style declares the credit its sources require and the renderer
    // displays it, so nothing is added here unless the server was given an
    // explicit override for a style that declares none. Passing one anyway is
    // how the credit gets printed twice. `compact` keeps it to a corner button
    // on a phone, where a full line would cover the map.
    attributionControl: {
      compact: true,
      ...(maps.attribution ? { customAttribution: maps.attribution } : {}),
    },
    // Rotating a map of a city adds nothing here and makes a dragged pin harder
    // to place accurately.
    pitchWithRotate: false,
    rollEnabled: false,
    dragRotate: false,
    touchPitch: false,
    // Nigeria is comfortably inside this, and it stops a stray gesture throwing
    // the view out to an empty ocean.
    maxZoom: 19,
  });
  map.touchZoomRotate?.disableRotation();
  map.keyboard?.enable();
  return map;
}

/// The visible rectangle, in the shape the search API expects.
export function regionOf(map: MapLibreMap): MapRegion | null {
  const bounds = map.getBounds();
  if (!bounds) return null;
  return {
    north: bounds.getNorth(),
    south: bounds.getSouth(),
    east: bounds.getEast(),
    west: bounds.getWest(),
  };
}

/// Find candidate places for a typed address.
///
/// Returns an empty list rather than throwing when search is not configured,
/// because the pin picker offers other ways to place a pin.
export async function searchPlaces(query: string): Promise<PlaceResult[]> {
  const trimmed = query.trim();
  if (trimmed.length < 3) return [];
  const response = await fetch(
    `/api/v1/maps/search?q=${encodeURIComponent(trimmed)}`,
    { credentials: "include" },
  );
  if (response.status === 503) return [];
  if (!response.ok) throw new Error("That address could not be searched for.");
  const body = (await response.json()) as { data?: PlaceResult[] };
  return body.data ?? [];
}

/// Describe a dropped pin in words, so a lister can confirm they put it on the
/// right street.
export async function describeCoordinate(
  coordinate: Coordinate,
): Promise<string | null> {
  const query = new URLSearchParams({
    latitude: coordinate.latitude.toFixed(6),
    longitude: coordinate.longitude.toFixed(6),
  });
  try {
    const response = await fetch(`/api/v1/maps/describe?${query}`, {
      credentials: "include",
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { address?: string | null };
    return body.address ?? null;
  } catch {
    // A description is a convenience; failing to get one must not block a pin.
    return null;
  }
}

/// Ask the browser for the visitor's position. Always a deliberate action: this
/// is only ever called from a button the person pressed.
export function currentPosition(): Promise<Coordinate> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator))
      return reject(new Error("This browser cannot share your location."));
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        }),
      (error) =>
        reject(
          new Error(
            error.code === error.PERMISSION_DENIED
              ? "Location permission was declined. You can still search by area."
              : "Your location could not be determined. You can still search by area.",
          ),
        ),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
    );
  });
}

/// A link that opens directions to a point in whichever maps application the
/// device uses. Google Maps' universal URL needs no key and is what most people
/// in Nigeria already have installed; on iOS it opens the Google Maps app when
/// it is present and the website otherwise.
export function directionsUrl(coordinate: Coordinate, label?: string) {
  const query = new URLSearchParams({
    api: "1",
    destination: `${coordinate.latitude},${coordinate.longitude}`,
  });
  // The label is accepted so callers read naturally, but it is deliberately not
  // sent: this URL form navigates to the coordinates, and passing a name as
  // well makes some clients search for the name instead and land elsewhere.
  void label;
  return `https://www.google.com/maps/dir/?${query}`;
}

export type { GeoJSONSource, MapLibreMap, Marker, StyleSpecification };
