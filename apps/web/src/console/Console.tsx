import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, NavLink, Route, Routes, useNavigate } from "react-router-dom";
import { ArrowLeft, Lock, ShieldCheck, LogOut } from "lucide-react";
import { api } from "../api";
import { useAuth } from "../auth";
import { Notice } from "../components";
import { usePageMeta } from "../meta";
import { consoleApi, isHidden, LEVEL_LABELS, type ConsoleSession } from "./api";
import { Overview, Queues, Finance, Audit } from "./panels";
import {
  Administrators,
  Security,
  Enrolment,
  AcceptInvitation,
} from "./access";

/// The console shell.
///
/// The gate below is for the person, not for security: the server already
/// refuses every console request from a non-member and every request from a
/// session whose second factor is not confirmed. This decides what to show.
export function Console() {
  const { user, loading } = useAuth();
  const [session, setSession] = useState<ConsoleSession | null>(null);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(true);
  usePageMeta({
    title: "NOMA console",
    description: undefined,
    noindex: true,
  });

  const refresh = useCallback(async () => {
    setChecking(true);
    setError("");
    try {
      setSession(await consoleApi<ConsoleSession>("/session"));
      setHidden(false);
    } catch (reason) {
      setSession(null);
      // Not a member: show the same page a stranger would see.
      if (isHidden(reason)) setHidden(true);
      else setError((reason as Error).message);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (loading) return;
    void refresh();
  }, [loading, refresh, user?.id]);

  // Neutral wording: a stranger sees this too, before the not-found page.
  if (loading || checking) return <div className="console-boot">Loading…</div>;

  if (hidden || !user) return <NotFound />;
  if (error)
    return (
      <div className="console-boot">
        <Notice>{error}</Notice>
        <button className="button outline" onClick={() => void refresh()}>
          Try again
        </button>
      </div>
    );
  if (!session) return <NotFound />;

  if (!session.second_factor_enrolled)
    return (
      <ConsoleFrame session={session} minimal>
        <Enrolment onDone={refresh} email={session.user.email} />
      </ConsoleFrame>
    );
  if (!session.second_factor_confirmed)
    return (
      <ConsoleFrame session={session} minimal>
        <Unlock onDone={refresh} />
      </ConsoleFrame>
    );

  return (
    <ConsoleFrame session={session}>
      <Routes>
        <Route index element={<Overview session={session} />} />
        <Route path="queues" element={<Queues session={session} />} />
        <Route
          path="administrators"
          element={<Administrators session={session} />}
        />
        <Route
          path="security"
          element={<Security session={session} onChanged={refresh} />}
        />
        <Route path="finance" element={<Finance session={session} />} />
        <Route path="audit" element={<Audit session={session} />} />
        <Route
          path="*"
          element={
            <div className="console-empty">
              <h2>Nothing here.</h2>
              <Link className="text-link" to="/console">
                Back to the overview
              </Link>
            </div>
          }
        />
      </Routes>
    </ConsoleFrame>
  );
}

/// What anyone who is not a current administrator sees, whatever they typed.
function NotFound() {
  return (
    <main id="main" className="section empty">
      <h1>This door leads somewhere else.</h1>
      <p>The page you asked for does not exist.</p>
      <Link to="/" className="button olive">
        Back home
      </Link>
    </main>
  );
}

function ConsoleFrame({
  session,
  children,
  minimal = false,
}: {
  session: ConsoleSession;
  children: React.ReactNode;
  minimal?: boolean;
}) {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const { capabilities } = session;
  return (
    <div className="console">
      <header className="console-header">
        <div>
          <span className="console-mark">NOMA console</span>
          <span className="console-level">{LEVEL_LABELS[session.level]}</span>
        </div>
        <div className="console-identity">
          <span>{session.user.email}</span>
          <button
            className="text-link"
            onClick={async () => {
              // Close the console without signing out of NOMA itself.
              await consoleApi("/lock", { method: "POST" }).catch(() => {});
              navigate("/");
            }}
          >
            <Lock size={14} /> Lock
          </button>
          <button
            className="text-link"
            onClick={async () => {
              await api("/auth/logout", { method: "POST" });
              await refresh();
              navigate("/");
            }}
          >
            <LogOut size={14} /> Sign out
          </button>
        </div>
      </header>
      {!minimal && (
        <nav className="console-nav" aria-label="Console sections">
          <NavLink to="/console" end>
            Overview
          </NavLink>
          <NavLink to="/console/queues">Review queues</NavLink>
          {capabilities.view_finance && (
            <NavLink to="/console/finance">Payments</NavLink>
          )}
          {capabilities.manage_admins && (
            <NavLink to="/console/administrators">Administrators</NavLink>
          )}
          <NavLink to="/console/audit">History</NavLink>
          <NavLink to="/console/security">Your security</NavLink>
        </nav>
      )}
      <main id="main" className="console-main">
        {children}
      </main>
      <footer className="console-footer">
        <Link className="text-link" to="/">
          <ArrowLeft size={14} /> Back to the public site
        </Link>
        <span>
          Administrative actions on this site are recorded with your account.
        </span>
      </footer>
    </div>
  );
}

/// Confirm the second factor for this session.
function Unlock({ onDone }: { onDone: () => Promise<void> }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await consoleApi("/second-factor", {
        method: "POST",
        body: JSON.stringify({ code }),
      });
      await onDone();
    } catch (reason) {
      setError((reason as Error).message);
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="console-gate">
      <ShieldCheck size={28} />
      <h1>Confirm it is you.</h1>
      <p>
        Enter the current six-digit code from your authenticator app. The
        console stays open for twelve hours, then asks again.
      </p>
      <form onSubmit={submit}>
        <label>
          Authenticator code
          <input
            value={code}
            onChange={(event) => setCode(event.target.value)}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
            placeholder="123456"
          />
        </label>
        {error && <Notice>{error}</Notice>}
        <button className="button olive full" disabled={busy || !code.trim()}>
          {busy ? "Checking…" : "Open the console"}
        </button>
      </form>
      <p className="fine-print">
        Lost your phone? Enter your recovery code here instead. It works once,
        and you should set up a new authenticator immediately afterwards.
      </p>
    </div>
  );
}

export { AcceptInvitation };
