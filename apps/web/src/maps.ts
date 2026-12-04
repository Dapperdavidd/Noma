// Apple Maps (MapKit JS).
//
// The browser draws the maps and resolves addresses, so a visitor's search text
// goes to Apple rather than through NOMA, and NOMA holds no map vendor key in
// the page. The API issues a short-lived signed token; this module loads MapKit
// JS once, hands it the token, and refreshes it before it expires.

const SCRIPT_URL = "https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.core.js";
const LIBRARIES = "map,annotations,services,geojson";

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

// A deliberately small surface for the parts of MapKit JS this app uses, so a
// missing upstream type package cannot silently turn everything into `any`.
type MapKitAnnotation = {
  coordinate: unknown;
  title: string;
  subtitle?: string;
  clusteringIdentifier?: string | null;
  color?: string;
  glyphText?: string;
  data?: unknown;
  addEventListener?: (name: string, handler: () => void) => void;
};

type MapKitMap = {
  region: unknown;
  center: unknown;
  showsUserLocationControl: boolean;
  showsCompass: string;
  showsScale: string;
  isRotationAvailable: boolean;
  colorScheme: string;
  addAnnotations: (annotations: MapKitAnnotation[]) => void;
  removeAnnotations: (annotations: MapKitAnnotation[]) => void;
  annotations: MapKitAnnotation[];
  addEventListener: (name: string, handler: (event: unknown) => void) => void;
  removeEventListener: (
    name: string,
    handler: (event: unknown) => void,
  ) => void;
  setRegionAnimated: (region: unknown, animate?: boolean) => void;
  showItems: (items: MapKitAnnotation[], options?: unknown) => void;
  destroy: () => void;
  element: HTMLElement;
};

type MapKit = {
  init: (options: {
    authorizationCallback: (done: (token: string) => void) => void;
    language?: string;
  }) => void;
  Map: new (element: HTMLElement, options?: unknown) => MapKitMap;
  Coordinate: new (latitude: number, longitude: number) => unknown;
  CoordinateRegion: new (center: unknown, span: unknown) => unknown;
  CoordinateSpan: new (
    latitudeDelta: number,
    longitudeDelta: number,
  ) => unknown;
  BoundingRegion: new (
    northLatitude: number,
    eastLongitude: number,
    southLatitude: number,
    westLongitude: number,
  ) => { toCoordinateRegion: () => unknown };
  MarkerAnnotation: new (
    coordinate: unknown,
    options?: unknown,
  ) => MapKitAnnotation;
  Geocoder: new (options?: unknown) => {
    lookup: (
      place: string,
      callback: (error: unknown, data: { results?: RawPlace[] }) => void,
      options?: unknown,
    ) => void;
    reverseLookup: (
      coordinate: unknown,
      callback: (error: unknown, data: { results?: RawPlace[] }) => void,
    ) => void;
  };
  Search: new (options?: unknown) => {
    search: (
      query: string,
      callback: (error: unknown, data: { places?: RawPlace[] }) => void,
      options?: unknown,
    ) => void;
  };
  FeatureVisibility: { Hidden: string; Adaptive: string; Visible: string };
  ColorSchemes?: { Light: string; Dark: string };
};

type RawPlace = {
  name?: string;
  formattedAddress?: string;
  fullThoroughfare?: string;
  locality?: string;
  administrativeArea?: string;
  coordinate: { latitude: number; longitude: number };
};

declare global {
  interface Window {
    mapkit?: MapKit;
  }
}

type TokenResponse = {
  configured: boolean;
  token?: string;
  expires_in?: number;
  reason?: string;
};

let loading: Promise<MapKit | null> | null = null;
let cachedToken: { value: string; expiresAt: number } | null = null;
/// Set once the API says Apple Maps is not configured, so the app stops asking
/// and shows its fallback instead of retrying on every map it renders.
let unavailableReason: string | null = null;

async function fetchToken(): Promise<string | null> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000)
    return cachedToken.value;
  const response = await fetch("/api/v1/maps/token", {
    credentials: "include",
  });
  if (!response.ok) throw new Error("Maps are unavailable right now.");
  const body = (await response.json()) as TokenResponse;
  if (!body.configured || !body.token) {
    unavailableReason =
      body.reason || "Maps are not configured for this deployment.";
    return null;
  }
  cachedToken = {
    value: body.token,
    // Refresh a little before the real expiry so a long session never shows a
    // map that silently stops loading tiles.
    expiresAt: Date.now() + (body.expires_in ?? 1800) * 1000 - 120_000,
  };
  return cachedToken.value;
}

function loadScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[data-noma-mapkit]`,
    );
    if (existing) {
      if (window.mapkit) return resolve();
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () =>
        reject(new Error("Maps could not be loaded.")),
      );
      return;
    }
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.crossOrigin = "anonymous";
    script.async = true;
    script.dataset.nomaMapkit = "true";
    script.dataset.libraries = LIBRARIES;
    script.addEventListener("load", () => resolve());
    script.addEventListener("error", () =>
      reject(new Error("Maps could not be loaded.")),
    );
    document.head.appendChild(script);
  });
}

/// Load and initialise MapKit JS once per page. Returns null when Apple Maps
/// is not configured on the server, which callers treat as "show the fallback",
/// not as an error.
export function mapkitReady(): Promise<MapKit | null> {
  if (unavailableReason) return Promise.resolve(null);
  if (!loading) {
    loading = (async () => {
      const token = await fetchToken();
      if (!token) return null;
      await loadScript();
      const mapkit = window.mapkit;
      if (!mapkit) throw new Error("Maps could not be loaded.");
      mapkit.init({
        authorizationCallback: (done) => {
          // Called again whenever MapKit needs a fresh token.
          fetchToken()
            .then((next) => done(next ?? token))
            .catch(() => done(token));
        },
        language: "en-NG",
      });
      return mapkit;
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

function normalise(place: RawPlace): PlaceResult {
  const parts = [
    place.fullThoroughfare,
    place.locality,
    place.administrativeArea,
  ].filter(Boolean);
  return {
    name: place.name || parts[0] || "Selected location",
    address: place.formattedAddress || parts.join(", "),
    coordinate: {
      latitude: place.coordinate.latitude,
      longitude: place.coordinate.longitude,
    },
  };
}

/// Find candidate places for a typed address. Biased to Nigeria, because that
/// is where NOMA operates and an unbiased search returns the wrong Ikeja.
export async function searchPlaces(query: string): Promise<PlaceResult[]> {
  const trimmed = query.trim();
  if (trimmed.length < 3) return [];
  const mapkit = await mapkitReady();
  if (!mapkit) return [];
  const search = new mapkit.Search({
    region: new mapkit.CoordinateRegion(
      new mapkit.Coordinate(9.082, 8.6753),
      new mapkit.CoordinateSpan(12, 12),
    ),
  });
  return new Promise((resolve) => {
    search.search(trimmed, (error, data) => {
      if (error || !data?.places) return resolve([]);
      resolve(data.places.slice(0, 6).map(normalise));
    });
  });
}

/// Describe a dropped pin in words, so a lister can confirm they put it on the
/// right street.
export async function describeCoordinate(
  coordinate: Coordinate,
): Promise<string | null> {
  const mapkit = await mapkitReady();
  if (!mapkit) return null;
  const geocoder = new mapkit.Geocoder({ getsUserLocation: false });
  return new Promise((resolve) => {
    geocoder.reverseLookup(
      new mapkit.Coordinate(coordinate.latitude, coordinate.longitude),
      (error, data) => {
        const first = data?.results?.[0];
        resolve(error || !first ? null : normalise(first).address);
      },
    );
  });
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

/// A link that opens Apple Maps with directions to a point, which works on
/// iPhone, iPad and Mac and falls back to the Apple Maps website elsewhere.
export function directionsUrl(coordinate: Coordinate, label?: string) {
  const query = new URLSearchParams({
    daddr: `${coordinate.latitude},${coordinate.longitude}`,
    dirflg: "d",
  });
  if (label) query.set("q", label);
  return `https://maps.apple.com/?${query}`;
}

export type { MapKit, MapKitMap, MapKitAnnotation };
