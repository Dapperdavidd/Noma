import { createContext, useContext, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import type { User } from "./api";
import { usePageMeta } from "./meta";

export const Auth = createContext<{
  user: User | null;
  loading: boolean;
  refresh: () => Promise<void>;
}>({ user: null, loading: true, refresh: async () => {} });
export function useAuth() {
  return useContext(Auth);
}
function PageTitle({ title }: { title: string }) {
  usePageMeta({ title, noindex: true });
  return null;
}
export function Protected({
  children,
  agent = false,
}: {
  children: ReactNode;
  agent?: boolean;
}) {
  const { user, loading } = useAuth();
  const location = useLocation();
  const next = `${location.pathname}${location.search}`;
  if (loading)
    return (
      <main id="main" className="section">
        Loading your account…
      </main>
    );
  if (!user)
    return (
      <main id="main" className="section empty">
        <PageTitle title="Sign in to continue | NOMA" />
        <h1>Make yourself at home.</h1>
        <p>Sign in to access this part of NOMA.</p>
        <Link
          className="button olive"
          to={`/login?next=${encodeURIComponent(next)}`}
        >
          Sign in <ArrowRight size={16} />
        </Link>
      </main>
    );
  if (agent && user.role === "user")
    return (
      <main id="main" className="section empty">
        <PageTitle title="Your NOMA account | NOMA" />
        <h1>Your NOMA account</h1>
        <p>You’re signed in as a property seeker.</p>
        <Link className="button olive" to="/saved">
          View saved properties
        </Link>
      </main>
    );
  return <>{children}</>;
}
