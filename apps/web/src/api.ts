export type User = {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  whatsapp: string | null;
  telegram: string | null;
  instagram: string | null;
  role: "user" | "agent" | "admin";
  is_verified: boolean;
  has_password: boolean;
};
export type Coordinates = { latitude: number; longitude: number };

export type Property = {
  id: string;
  slug: string;
  title: string;
  price: number;
  /// Price plus every fee and deposit the lister declared.
  move_in_total?: number;
  service_charge?: number | null;
  caution_deposit?: number | null;
  agency_fee?: number | null;
  legal_fee?: number | null;
  other_fees?: number | null;
  fees_note?: string | null;
  available_from?: string | null;
  availability_confirmed_at?: string | null;
  closed_reason?: string | null;
  /// The *published* coordinates. For a home somebody lives in these are
  /// deliberately approximate, and the exact pin is never sent to the public.
  latitude?: number | null;
  longitude?: number | null;
  location_precision?: "exact" | "approximate";
  /// Present only in the lister's or an administrator's own view.
  exact_latitude?: number | null;
  exact_longitude?: number | null;
  distance_km?: number | string | null;
  listing_type: string;
  lister_relationship?: "owner" | "authorized_agent";
  property_type: string;
  /// For a sale: the title papers the lister says they hold, unchecked.
  title_document?: string | null;
  rental_period: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  size_sqm: number | null;
  city: string;
  state: string;
  area: string | null;
  cover_image: string | null;
  is_featured?: boolean;
  has_video?: boolean;
  is_verified: boolean;
  verification_status?:
    "unsubmitted" | "pending" | "approved" | "rejected" | "withdrawn";
  status: string;
  created_at: string;
  description?: string;
  address?: string;
  images?: {
    id?: string;
    url: string;
    public_id?: string | null;
    upload_id?: string | null;
  }[];
  videos?: {
    id?: string;
    url: string;
    kind: "upload" | "youtube" | "external";
    public_id?: string | null;
    upload_id?: string | null;
  }[];
  amenities?: string[];
  amenity_ids?: string[];
  agent?: {
    id: string;
    first_name: string;
    last_name: string;
    agency_name: string | null;
    role: "user" | "agent" | "admin";
    verification_status: string;
    rating: number;
    review_count: number;
    phone: string | null;
    whatsapp: string | null;
    telegram: string | null;
    instagram: string | null;
  };
  state_id?: string;
  city_id?: string;
  area_id?: string;
};
export type Location = {
  id: string;
  name: string;
  cities: { id: string; name: string; areas: { id: string; name: string }[] }[];
};
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    credentials: "include",
    ...options,
    headers: { "Content-Type": "application/json", ...options?.headers },
  }).catch(() => {
    // The browser's own wording is "Failed to fetch" or "Load failed".
    throw new ApiError(
      "NOMA could not be reached. Check your connection and try again.",
      0,
    );
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(
      body.error || "Something went wrong. Please try again.",
      response.status,
    );
  }
  if (response.status === 204 || response.headers.get("content-length") === "0")
    return undefined as T;
  const text = await response.text();
  return text ? (JSON.parse(text) as T) : (undefined as T);
}
/// Postgres sends `numeric` as a JSON string, so a coordinate or distance can
/// arrive either way.
export function asNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function coordinatesOf(property: Property): Coordinates | null {
  const latitude = asNumber(property.latitude);
  const longitude = asNumber(property.longitude);
  return latitude === null || longitude === null
    ? null
    : { latitude, longitude };
}

/// "short_let" as "Short let".
export function label(value: string) {
  const words = value.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/// The rooms and size worth showing. Land has no rooms, a studio has no
/// separate bedroom, and a detail nobody filled in is left out rather than
/// shown as a dash.
export function propertyFacts(property: Property) {
  const count = (value: number, word: string) =>
    `${value} ${word}${value === 1 ? "" : "s"}`;
  const rooms = property.property_type !== "land";
  const homely = ["apartment", "house", "duplex"].includes(
    property.property_type,
  );
  const { bedrooms, bathrooms, size_sqm: size } = property;
  return {
    bedrooms:
      !rooms || bedrooms === null || (bedrooms === 0 && !homely)
        ? null
        : bedrooms === 0
          ? "Studio"
          : count(bedrooms, "bedroom"),
    bathrooms: !rooms || !bathrooms ? null : count(bathrooms, "bathroom"),
    size: size === null ? null : `${size.toLocaleString("en-NG")} sqm`,
  };
}

/// A WhatsApp link needs the number with its country code. Most people here
/// write 0803…, which WhatsApp cannot open, so that becomes 234803….
export function whatsappUrl(number: string, text?: string) {
  let digits = number.replace(/\D/g, "").replace(/^00/, "");
  if (/^0\d{10}$/.test(digits)) digits = `234${digits.slice(1)}`;
  else if (/^2340\d{10}$/.test(digits)) digits = `234${digits.slice(4)}`;
  return `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}

export const money = (price: number) =>
  new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    maximumFractionDigits: 0,
  }).format(price);
