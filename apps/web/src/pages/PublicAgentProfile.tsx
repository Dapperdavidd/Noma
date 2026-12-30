import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ArrowLeft,
  BadgeCheck,
  Building2,
  CalendarCheck,
  Star,
} from "lucide-react";
import { api, ApiError } from "../api";
import { Footer, Header, Notice } from "../components";
import { usePageMeta } from "../meta";

type AgentReview = {
  id: string;
  rating: number;
  communication: number;
  punctuality: number;
  property_accuracy: number;
  professionalism: number;
  comment: string;
  reviewer_name: string;
  created_at: string;
};

type PublicProfile = {
  id: string;
  first_name: string;
  last_name: string;
  agency_name: string | null;
  bio: string | null;
  profile_image_url: string | null;
  license_number: string | null;
  years_experience: number | null;
  service_areas: string[];
  website_url: string | null;
  verification_status: string;
  rating: number;
  review_count: number;
  completed_inspections: number;
  active_properties: number;
  member_since: string;
  reviews: AgentReview[];
};

function Stars({ value }: { value: number }) {
  return (
    <span className="stars" aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Star
          key={star}
          size={16}
          fill={star <= Math.round(value) ? "currentColor" : "none"}
        />
      ))}
    </span>
  );
}

export function PublicAgentProfile() {
  const { id } = useParams();
  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState(false);
  usePageMeta({
    title: profile
      ? `${profile.first_name} ${profile.last_name} | NOMA`
      : "Agent profile | NOMA",
  });
  useEffect(() => {
    setProfile(null);
    setError("");
    setMissing(false);
    api<PublicProfile>(`/agents/${id}`)
      .then(setProfile)
      .catch((e: ApiError) =>
        // A mistyped address is refused as malformed rather than not found.
        [400, 404].includes(e.status) ? setMissing(true) : setError(e.message),
      );
  }, [id]);
  return (
    <>
      <Header />
      <main id="main" className="section public-agent-page">
        <Link className="text-link" to="/discover">
          <ArrowLeft size={15} /> Back to discover
        </Link>
        {error && <Notice error>{error}</Notice>}
        {missing && (
          <div className="empty">
            <h1>This agent isn’t here.</h1>
            <p>The link may be wrong, or the agent may have left NOMA.</p>
            <Link className="button olive" to="/discover">
              Discover properties
            </Link>
          </div>
        )}
        {profile ? (
          <>
            <section className="agent-hero-card">
              <div className="agent-avatar-large">
                {profile.profile_image_url ? (
                  <img
                    src={profile.profile_image_url}
                    alt={`${profile.first_name} ${profile.last_name}`}
                  />
                ) : (
                  <>
                    {profile.first_name[0]}
                    {profile.last_name[0]}
                  </>
                )}
              </div>
              <div>
                <div className="eyebrow">NOMA AGENT PROFILE</div>
                <h1>
                  {profile.first_name} {profile.last_name}
                </h1>
                <p>{profile.agency_name || "Independent property agent"}</p>
                <div className="agent-trust-line">
                  {profile.verification_status === "verified" && (
                    <span>
                      <BadgeCheck size={16} /> NOMA verified agent
                    </span>
                  )}
                  <span>
                    <Stars value={profile.rating} /> {profile.rating || "New"} (
                    {profile.review_count}{" "}
                    {profile.review_count === 1 ? "review" : "reviews"})
                  </span>
                </div>
              </div>
            </section>
            <div className="agent-metrics">
              <div>
                <Building2 />
                <strong>{profile.active_properties}</strong>
                <span>Active properties</span>
              </div>
              <div>
                <CalendarCheck />
                <strong>{profile.completed_inspections}</strong>
                <span>Completed inspections</span>
              </div>
              <div>
                <Star />
                <strong>{profile.rating || "—"}</strong>
                <span>Customer rating</span>
              </div>
            </div>
            <section className="agent-about">
              <div className="eyebrow">ABOUT THE AGENT</div>
              <h2>Experience you can understand.</h2>
              <p>
                {profile.bio || "This agent has not added a biography yet."}
              </p>
              <dl className="agent-credentials">
                {profile.years_experience !== null && (
                  <div>
                    <dt>Experience</dt>
                    <dd>{profile.years_experience} years</dd>
                  </div>
                )}
                {!!profile.service_areas.length && (
                  <div>
                    <dt>Service areas</dt>
                    <dd>{profile.service_areas.join(" · ")}</dd>
                  </div>
                )}
                {profile.verification_status === "verified" &&
                  profile.license_number && (
                    <div>
                      <dt>Registration</dt>
                      <dd>{profile.license_number}</dd>
                    </div>
                  )}
                {profile.website_url && (
                  <div>
                    <dt>Website</dt>
                    <dd>
                      <a
                        href={profile.website_url}
                        rel="noreferrer"
                        target="_blank"
                      >
                        Visit professional website
                      </a>
                    </dd>
                  </div>
                )}
              </dl>
            </section>
            <section className="agent-reviews">
              <div className="section-heading">
                <div>
                  <div className="eyebrow">VERIFIED INSPECTION REVIEWS</div>
                  <h2>What customers experienced.</h2>
                </div>
              </div>
              {profile.reviews.length ? (
                <div className="review-grid">
                  {profile.reviews.map((review) => (
                    <article key={review.id}>
                      <Stars value={review.rating} />
                      <p>{review.comment}</p>
                      <strong>{review.reviewer_name}</strong>
                      <small>
                        {new Date(review.created_at).toLocaleDateString(
                          "en-NG",
                          { dateStyle: "medium" },
                        )}
                      </small>
                      <dl>
                        <div>
                          <dt>Communication</dt>
                          <dd>{review.communication}/5</dd>
                        </div>
                        <div>
                          <dt>Punctuality</dt>
                          <dd>{review.punctuality}/5</dd>
                        </div>
                        <div>
                          <dt>Property accuracy</dt>
                          <dd>{review.property_accuracy}/5</dd>
                        </div>
                        <div>
                          <dt>Professionalism</dt>
                          <dd>{review.professionalism}/5</dd>
                        </div>
                      </dl>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="empty compact-empty">
                  <Star size={34} />
                  <h3>No reviews yet.</h3>
                  <p>
                    Only customers with completed NOMA inspections can leave a
                    review.
                  </p>
                </div>
              )}
            </section>
          </>
        ) : !error && !missing ? (
          <div className="skeleton" />
        ) : null}
      </main>
      <Footer />
    </>
  );
}
