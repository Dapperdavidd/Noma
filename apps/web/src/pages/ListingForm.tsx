import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowRight, ArrowLeft, X } from "lucide-react";
import {
  api,
  asNumber,
  label as capitalised,
  money,
  type Property,
  type Location,
} from "../api";
import { uploadPhoto, uploadVideo, type ManagedUpload } from "../uploads";
import { Notice } from "../components";
import { usePageMeta } from "../meta";
import { useAuth } from "../auth";
import { PinPicker } from "../PropertyMap";
import type { Coordinate } from "../maps";
import { TITLE_DOCUMENTS } from "../titles";

/// Categories a person lives in. These may only publish an approximate pin,
/// which the server also enforces.
const RESIDENTIAL = ["apartment", "house", "duplex"];

const FEE_FIELDS = [
  ["service_charge", "Service charge", "Yearly building or estate charge"],
  [
    "caution_deposit",
    "Caution deposit",
    "Refundable deposit held by the lister",
  ],
  ["agency_fee", "Agency fee", "What the agent charges the tenant or buyer"],
  ["legal_fee", "Legal or agreement fee", "Documentation and agreement costs"],
  ["other_fees", "Other fees", "Anything else payable before moving in"],
] as const;

export function ListingForm() {
  const { user } = useAuth();
  const { slug } = useParams();
  usePageMeta({
    title: `${slug ? "Edit your listing" : "New listing"} | NOMA`,
    noindex: true,
  });
  const [amenities, setAmenities] = useState<{ id: string; name: string }[]>(
    [],
  );
  const [selectedAmenities, setSelectedAmenities] = useState<string[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [p, setP] = useState<Property | null>(null);
  const [state, setState] = useState("");
  const [city, setCity] = useState("");
  const [type, setType] = useState("rent");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [imageUrls, setImageUrls] = useState("");
  const [managedImages, setManagedImages] = useState<ManagedUpload[]>([]);
  const [videoUrls, setVideoUrls] = useState("");
  const [managedVideos, setManagedVideos] = useState<ManagedUpload[]>([]);
  const [uploading, setUploading] = useState(false);
  const [pin, setPin] = useState<Coordinate | null>(null);
  const [precision, setPrecision] = useState<"exact" | "approximate">(
    "approximate",
  );
  const [propertyType, setPropertyType] = useState("apartment");
  const [fees, setFees] = useState<Record<string, string>>({});
  const pendingUploads = useRef(new Set<string>());
  const navigate = useNavigate();
  useEffect(() => {
    api<{ id: string; name: string }[]>("/amenities")
      .then(setAmenities)
      .catch((e) => setError(e.message));
    api<Location[]>("/locations")
      .then(setLocations)
      .catch((e) => setError(e.message));
    if (slug)
      api<Property>(`/properties/${slug}`)
        .then((v) => {
          setP(v);
          setSelectedAmenities(v.amenity_ids || []);
          setImageUrls(v.images?.map((i) => i.url).join("\n") || "");
          setManagedImages(
            v.images
              ?.filter((image) => image.upload_id && image.public_id)
              .map((image) => ({
                upload_id: image.upload_id!,
                public_id: image.public_id!,
                url: image.url,
              })) || [],
          );
          setVideoUrls(v.videos?.map((video) => video.url).join("\n") || "");
          setManagedVideos(
            v.videos
              ?.filter((video) => video.upload_id && video.public_id)
              .map((video) => ({
                upload_id: video.upload_id!,
                public_id: video.public_id!,
                url: video.url,
              })) || [],
          );
          setState(v.state_id || "");
          setCity(v.city_id || "");
          setType(v.listing_type);
          setPropertyType(v.property_type);
          setPrecision(
            v.location_precision === "exact" ? "exact" : "approximate",
          );
          // The lister's own view carries the precise pin; the published one is
          // only ever approximate, so editing must start from the precise one.
          const latitude = asNumber(v.exact_latitude ?? v.latitude);
          const longitude = asNumber(v.exact_longitude ?? v.longitude);
          setPin(
            latitude === null || longitude === null
              ? null
              : { latitude, longitude },
          );
          setFees({
            price: v.price.toString(),
            service_charge: v.service_charge?.toString() || "",
            caution_deposit: v.caution_deposit?.toString() || "",
            agency_fee: v.agency_fee?.toString() || "",
            legal_fee: v.legal_fee?.toString() || "",
            other_fees: v.other_fees?.toString() || "",
          });
        })
        .catch((e) => setError(e.message));
  }, [slug]);
  useEffect(
    () => () => {
      for (const uploadId of pendingUploads.current) {
        void fetch(`/api/v1/images/uploads/${uploadId}`, {
          method: "DELETE",
          credentials: "include",
          keepalive: true,
        });
      }
    },
    [],
  );
  async function photos(files: FileList | null) {
    if (!files) return;
    const existing = imageUrls.split("\n").filter(Boolean);
    if (existing.length + files.length > 20) {
      setError("A listing can have up to 20 photos.");
      return;
    }
    setUploading(true);
    setError("");
    try {
      for (const file of Array.from(files)) {
        const image = await uploadPhoto(file);
        pendingUploads.current.add(image.upload_id);
        setManagedImages((old) => [...old, image]);
        setImageUrls((old) => (old ? `${old}\n${image.url}` : image.url));
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }
  async function videos(files: FileList | null) {
    if (!files) return;
    const existing = videoUrls.split("\n").filter(Boolean);
    if (existing.length + files.length > 8) {
      setError("A listing can have up to 8 videos.");
      return;
    }
    setUploading(true);
    setError("");
    try {
      for (const file of Array.from(files)) {
        const video = await uploadVideo(file);
        pendingUploads.current.add(video.upload_id);
        setManagedVideos((old) => [...old, video]);
        setVideoUrls((old) => (old ? `${old}\n${video.url}` : video.url));
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const values = Object.fromEntries(new FormData(e.currentTarget));
    const imageValues = String(values.images)
      .split("\n")
      .map((value) => value.trim())
      .filter(Boolean)
      .map((url) => {
        const managed = managedImages.find((image) => image.url === url);
        return managed ? { upload_id: managed.upload_id, url } : url;
      });
    const videoValues = String(values.videos || "")
      .split("\n")
      .map((value) => value.trim())
      .filter(Boolean)
      .map((url) => {
        const managed = managedVideos.find((video) => video.url === url);
        return managed ? { upload_id: managed.upload_id, url } : url;
      });
    const amount = (name: string) => {
      const raw = String(values[name] ?? "").trim();
      if (!raw) return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
    };
    const body = {
      ...values,
      amenity_ids: selectedAmenities,
      price: Number(values.price),
      service_charge: amount("service_charge"),
      caution_deposit: amount("caution_deposit"),
      agency_fee: amount("agency_fee"),
      legal_fee: amount("legal_fee"),
      other_fees: amount("other_fees"),
      fees_note: String(values.fees_note || "").trim() || null,
      available_from: String(values.available_from || "") || null,
      bedrooms: values.bedrooms ? Number(values.bedrooms) : null,
      bathrooms: values.bathrooms ? Number(values.bathrooms) : null,
      size_sqm: values.size_sqm ? Number(values.size_sqm) : null,
      area_id: values.area_id || null,
      title_document:
        type === "sale" ? String(values.title_document || "") || null : null,
      rental_period: type === "sale" ? null : values.rental_period,
      latitude: pin?.latitude ?? null,
      longitude: pin?.longitude ?? null,
      location_precision: residential ? "approximate" : precision,
      images: imageValues,
      videos: videoValues,
    };
    try {
      await api(p ? `/properties/${p.id}` : "/properties", {
        method: p ? "PUT" : "POST",
        body: JSON.stringify(body),
      });
      const attached = new Set(
        [...imageValues, ...videoValues]
          .filter(
            (image): image is { upload_id: string; url: string } =>
              typeof image !== "string",
          )
          .map((image) => image.upload_id),
      );
      pendingUploads.current = new Set(
        [...pendingUploads.current].filter(
          (uploadId) => !attached.has(uploadId),
        ),
      );
      navigate("/dashboard");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const residential = RESIDENTIAL.includes(propertyType);
  const moveInTotal = [
    Number(fees.price || 0),
    ...FEE_FIELDS.map(([name]) => Number(fees[name] || 0)),
  ].reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);
  const selectedState = locations.find((s) => s.id === state);
  const selectedCity = selectedState?.cities.find((c) => c.id === city);
  const imageList = imageUrls
    .split("\n")
    .map((url) => url.trim())
    .filter(Boolean);
  const videoList = videoUrls
    .split("\n")
    .map((url) => url.trim())
    .filter(Boolean);
  // The area list has to exist before the form mounts, or the saved area is
  // not among the options, falls back to blank, and is lost on the next save.
  if (slug && (!p || !locations.length))
    return <Notice>{error || "Loading property…"}</Notice>;
  return (
    <>
      <Link to="/dashboard" className="text-link">
        <ArrowLeft size={15} /> Your dashboard
      </Link>
      <div className="form-intro">
        <div className="eyebrow">MAKE A GREAT FIRST IMPRESSION</div>
        <h1>{p ? "Refine your listing." : "Let’s open some doors."}</h1>
        <p className="muted">
          New properties are saved as drafts. You can publish them from your
          dashboard.
        </p>
      </div>
      <form className="listing-form" onSubmit={submit}>
        <section>
          <h2>
            01 <span>The essentials</span>
          </h2>
          <label>
            Property title
            <input
              name="title"
              minLength={5}
              maxLength={200}
              required
              defaultValue={p?.title}
              placeholder="e.g. A bright 3-bedroom apartment in Ikoyi"
            />
          </label>
          <div className="form-row">
            <label>
              Listing type
              <select
                name="listing_type"
                value={type}
                onChange={(e) => setType(e.target.value)}
              >
                <option value="sale">For sale</option>
                <option value="rent">For rent</option>
                <option value="short_let">Short let</option>
              </select>
            </label>
            <label>
              Property type
              <select
                name="property_type"
                value={propertyType}
                onChange={(e) => setPropertyType(e.target.value)}
              >
                {[
                  "apartment",
                  "house",
                  "duplex",
                  "land",
                  "commercial",
                  "office",
                ].map((s) => (
                  <option key={s} value={s}>
                    {capitalised(s)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {user?.role === "agent" || user?.role === "admin" ? (
            <label>
              Your relationship to this property
              <select
                name="lister_relationship"
                defaultValue={p?.lister_relationship || "authorized_agent"}
              >
                <option value="authorized_agent">
                  I am an agent authorized by the owner
                </option>
                <option value="owner">I own this property</option>
              </select>
              <span className="field-help">
                By publishing, you confirm you have permission to advertise this
                property.
              </span>
            </label>
          ) : (
            <input type="hidden" name="lister_relationship" value="owner" />
          )}
          {type === "sale" && (
            <label>
              Title document you can show a buyer
              <select
                name="title_document"
                required
                defaultValue={p?.title_document || ""}
              >
                <option value="">Select a document</option>
                {Object.entries(TITLE_DOCUMENTS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <span className="field-help">
                Buyers will see this and be told to inspect the original before
                paying. If you have none of these, do not list the property for
                sale.
              </span>
            </label>
          )}
          <label>
            Description
            <textarea
              name="description"
              rows={6}
              minLength={30}
              maxLength={20000}
              required
              defaultValue={p?.description}
              placeholder="Tell people what makes this space special. Include important details about condition, access and fees."
            />
          </label>
          <div className="form-row">
            <label>
              Price (₦)
              <input
                type="number"
                name="price"
                min="1"
                max="9007199254740991"
                step="1"
                required
                defaultValue={p?.price}
                onChange={(e) =>
                  setFees((old) => ({ ...old, price: e.target.value }))
                }
              />
            </label>
            {type !== "sale" && (
              <label>
                Rental period
                <select
                  name="rental_period"
                  key={type}
                  defaultValue={
                    p?.rental_period || (type === "short_let" ? "day" : "year")
                  }
                >
                  <option value="year">Per year</option>
                  <option value="month">Per month</option>
                  <option value="day">Per day</option>
                </select>
              </label>
            )}
          </div>
          <div className="form-row three">
            {[
              ["bedrooms", "Bedrooms"],
              ["bathrooms", "Bathrooms"],
              ["size_sqm", "Size (sqm)"],
            ]
              // Land has no rooms to count.
              .filter(
                ([name]) => name === "size_sqm" || propertyType !== "land",
              )
              .map(([name, label]) => (
                <label key={name}>
                  {label}
                  <input
                    name={name}
                    type="number"
                    min={name === "size_sqm" ? 1 : 0}
                    max={name === "size_sqm" ? 10000000 : 100}
                    defaultValue={
                      p?.[name as "bedrooms" | "bathrooms" | "size_sqm"] ?? ""
                    }
                  />
                </label>
              ))}
          </div>
        </section>
        <section>
          <h2>
            02 <span>The whole cost</span>
          </h2>
          <p className="muted">
            People leave a listing when the real cost appears later. Enter every
            amount payable before moving in, and NOMA will show the total on the
            listing. Leave a field empty if it does not apply.
          </p>
          <div className="form-row three">
            {FEE_FIELDS.map(([name, label, help]) => (
              <label key={name}>
                {label} (₦)
                <input
                  type="number"
                  name={name}
                  min="0"
                  step="1"
                  inputMode="numeric"
                  value={fees[name] ?? ""}
                  onChange={(e) =>
                    setFees((old) => ({ ...old, [name]: e.target.value }))
                  }
                />
                <span className="field-help">{help}</span>
              </label>
            ))}
          </div>
          {moveInTotal > 0 && (
            <p className="move-in-preview">
              Shown on the listing as <strong>{money(moveInTotal)}</strong> to
              move in.
            </p>
          )}
          <label>
            Anything else people should know about costs
            <textarea
              name="fees_note"
              rows={2}
              maxLength={1000}
              defaultValue={p?.fees_note || ""}
              placeholder="e.g. Service charge covers security, waste and the estate generator. Caution deposit is refundable at the end of the tenancy."
            />
          </label>
          <label>
            Available from
            <input
              type="date"
              name="available_from"
              defaultValue={p?.available_from?.slice(0, 10) || ""}
            />
            <span className="field-help">
              Leave empty if it is available now.
            </span>
          </label>
        </section>
        <section>
          <h2>
            03 <span>A place on the map</span>
          </h2>
          <div className="form-row">
            <label>
              State
              <select
                name="state_id"
                required
                value={state}
                onChange={(e) => {
                  setState(e.target.value);
                  setCity("");
                }}
              >
                <option value="">Select state</option>
                {locations.map((s) => (
                  <option value={s.id} key={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              City
              <select
                name="city_id"
                required
                value={city}
                onChange={(e) => setCity(e.target.value)}
              >
                <option value="">Select city</option>
                {selectedState?.cities.map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Area
            <select name="area_id" key={city} defaultValue={p?.area_id || ""}>
              <option value="">Select area (optional)</option>
              {selectedCity?.areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Street address
            <input
              name="address"
              required
              maxLength={500}
              defaultValue={p?.address}
            />
          </label>
          <h3>Put it on the map</h3>
          <p className="muted">
            A property without a pin cannot be published, because people search
            by area and on the map.
          </p>
          <PinPicker value={pin} onChange={setPin} addressHint={p?.address} />
          {residential ? (
            <p className="field-help privacy-note">
              Because people live here, the public listing shows an approximate
              pin — the right street and neighbourhood, not the front door. You
              and NOMA keep the exact pin, and you give the exact address and a
              meeting point once you confirm an inspection.
            </p>
          ) : (
            <label>
              How precisely should the location be published?
              <select
                value={precision}
                onChange={(e) =>
                  setPrecision(
                    e.target.value === "exact" ? "exact" : "approximate",
                  )
                }
              >
                <option value="approximate">
                  Approximate — show the general area
                </option>
                <option value="exact">Exact — show the precise location</option>
              </select>
              <span className="field-help">
                Land, offices and commercial spaces can usually show an exact
                location. Choose approximate if anyone is living on the
                property.
              </span>
            </label>
          )}
        </section>
        <section>
          <h2>
            04 <span>Show the space</span>
          </h2>
          <p className="muted">
            Show what makes the space special. The first photo becomes the
            cover. Add up to 20 photos.
          </p>
          <label className="upload-zone">
            {uploading ? "Uploading photos…" : "Upload property photos"}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/avif"
              multiple
              disabled={uploading}
              onChange={(e) => void photos(e.target.files)}
            />
            <span>JPEG, PNG, WebP or AVIF · Up to 10 MB each</span>
          </label>
          <label>
            Photo links, one per line
            <textarea
              name="images"
              rows={5}
              required
              value={imageUrls}
              onChange={(e) => setImageUrls(e.target.value)}
              placeholder="https://your-image-provider.com/property-front.jpg"
            />
          </label>
          {imageList.length > 0 && (
            <div
              className="listing-image-previews"
              aria-label="Property photos"
            >
              {imageList.map((url, index) => (
                <div key={`${url}-${index}`}>
                  <img src={url} alt={`Property preview ${index + 1}`} />
                  {index === 0 && <span>Cover photo</span>}
                  <button
                    type="button"
                    aria-label={`Remove property photo ${index + 1}`}
                    onClick={() =>
                      setImageUrls(
                        imageList
                          .filter((_, item) => item !== index)
                          .join("\n"),
                      )
                    }
                  >
                    <X size={15} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <p className="fine-print">
            Uploaded photos are added here for you. You can also paste links to
            photos that are already online.
          </p>
          <h2>Property videos</h2>
          <p className="muted">
            Upload walkthroughs or paste YouTube links. Add up to 8 videos.
          </p>
          <label className="upload-zone">
            {uploading ? "Uploading media…" : "Upload property videos"}
            <input
              type="file"
              accept="video/mp4,video/webm,video/quicktime"
              multiple
              disabled={uploading}
              onChange={(e) => void videos(e.target.files)}
            />
            <span>MP4, WebM or MOV · Up to 100 MB each</span>
          </label>
          <label>
            Video or YouTube links, one per line
            <textarea
              name="videos"
              rows={4}
              value={videoUrls}
              onChange={(e) => setVideoUrls(e.target.value)}
              placeholder="https://www.youtube.com/watch?v=..."
            />
          </label>
          {videoList.length > 0 && (
            <div
              className="listing-video-previews"
              aria-label="Property videos"
            >
              {videoList.map((url, index) => (
                <div key={`${url}-${index}`}>
                  <VideoPreview
                    url={url}
                    title={`Property video ${index + 1}`}
                  />
                  <button
                    type="button"
                    aria-label={`Remove property video ${index + 1}`}
                    onClick={() =>
                      setVideoUrls(
                        videoList
                          .filter((_, item) => item !== index)
                          .join("\n"),
                      )
                    }
                  >
                    <X size={15} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <h2>Amenities</h2>
          <div className="amenity-picker">
            {amenities.map((a) => (
              <label key={a.id}>
                <input
                  type="checkbox"
                  checked={selectedAmenities.includes(a.id)}
                  onChange={(e) =>
                    setSelectedAmenities((old) =>
                      e.target.checked
                        ? [...old, a.id]
                        : old.filter((id) => id !== a.id),
                    )
                  }
                />
                {a.name}
              </label>
            ))}
          </div>
        </section>
        {error && <Notice error>{error}</Notice>}
        <div className="form-actions">
          <Link className="button outline" to="/dashboard">
            Cancel
          </Link>
          <button className="button olive" disabled={busy || uploading}>
            {busy ? "Saving…" : p ? "Save changes" : "Save draft"}
            <ArrowRight size={16} />
          </button>
        </div>
      </form>
    </>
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

function VideoPreview({ url, title }: { url: string; title: string }) {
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
