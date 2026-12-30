import { useCallback, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { api, type User } from "../api";
import { hero } from "../demo";
import { Header, Notice } from "../components";
import { useAuth } from "../auth";
import { GoogleButton } from "../GoogleButton";
import { usePageMeta } from "../meta";

export function Authentication() {
  const [params] = useSearchParams();
  const isJoin = location.pathname === "/join";
  const { user: currentUser, loading, refresh } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Held here rather than read from the form on submit, because the Google
  // button creates an account too and has to use the same choice.
  const [role, setRole] = useState<"user" | "agent">(
    params.get("role") === "agent" ? "agent" : "user",
  );
  const requested = params.get("next");
  const next =
    requested?.startsWith("/") && !requested.startsWith("//")
      ? requested
      : "/discover";
  const signedIn = useCallback(
    async (_user: User) => {
      await refresh();
      navigate(next, { replace: true });
    },
    [navigate, next, refresh],
  );
  const googleError = useCallback((message: string) => setError(message), []);
  usePageMeta({
    title: isJoin ? "Join NOMA \u2014 create your account" : "Sign in to NOMA",
    description: isJoin
      ? "Create a NOMA account to save properties, save searches and contact agents."
      : "Sign in to NOMA to pick up where you left off.",
    // Neither page is useful in search results, and the sign-in form in
    // particular should not be indexed.
    noindex: true,
  });
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const user = await api<User>(isJoin ? "/auth/register" : "/auth/login", {
        method: "POST",
        body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))),
      });
      await signedIn(user);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!loading && currentUser) return <Navigate to={next} replace />;
  return (
    <>
      <Header />
      <main id="main" className="auth-layout">
        <div
          className="auth-photo"
          style={{
            backgroundImage: `linear-gradient(0deg,rgba(0,0,0,.55),transparent),url(${hero})`,
          }}
        >
          <div className="eyebrow">YOUR NEXT CHAPTER STARTS HERE</div>
          {/* Decoration, not the heading of this page: the page's one
              first-level heading belongs to the form beside it. */}
          <p className="display-line" aria-hidden="true">
            Good spaces.
            <br />
            Great beginnings.
          </p>
          <p>Real people. Real spaces. NOMA.</p>
        </div>
        <div className="auth-form">
          <div className="eyebrow">WELCOME TO NOMA</div>
          <h1>{isJoin ? "Find your place." : "Welcome home."}</h1>
          <p className="muted">
            {isJoin
              ? "A home, an opportunity, a fresh start. Let’s find yours."
              : "Sign in to pick up where you left off."}
          </p>
          <form onSubmit={submit}>
            {isJoin && (
              <div className="form-row">
                <label>
                  First name
                  <input
                    name="first_name"
                    autoComplete="given-name"
                    required
                    maxLength={100}
                  />
                </label>
                <label>
                  Last name
                  <input
                    name="last_name"
                    autoComplete="family-name"
                    required
                    maxLength={100}
                  />
                </label>
              </div>
            )}
            <label>
              Email address
              <input type="email" name="email" autoComplete="email" required />
            </label>
            <label>
              Password
              <input
                type="password"
                name="password"
                autoComplete={isJoin ? "new-password" : "current-password"}
                minLength={isJoin ? 12 : 1}
                maxLength={128}
                required
                placeholder={isJoin ? "At least 12 characters" : ""}
              />
            </label>
            {isJoin && (
              <label>
                I’m here to
                <select
                  name="role"
                  value={role}
                  onChange={(event) =>
                    setRole(event.target.value === "agent" ? "agent" : "user")
                  }
                >
                  <option value="user">Find a home</option>
                  <option value="agent">List and manage properties</option>
                </select>
              </label>
            )}
            {error && <Notice error>{error}</Notice>}
            <button disabled={busy} className="button olive full">
              {busy ? "One moment…" : isJoin ? "Create account" : "Sign in"}
              <ArrowRight size={18} />
            </button>
          </form>
          <GoogleButton
            role={role}
            onSignedIn={signedIn}
            onError={googleError}
          />
          {!isJoin && (
            <p className="auth-switch">
              <Link to="/forgot-password">Forgot your password?</Link>
            </p>
          )}
          <p className="auth-switch">
            {isJoin ? "Already have an account?" : "New to NOMA?"}{" "}
            <Link
              to={`${isJoin ? "/login" : "/join"}${requested ? `?next=${encodeURIComponent(next)}` : ""}`}
            >
              {isJoin ? "Sign in" : "Create an account"}
            </Link>
          </p>
        </div>
      </main>
    </>
  );
}
