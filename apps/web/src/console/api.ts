// Client for the private console API.
//
// Nothing here assumes the console's address is secret. Every call is checked
// on the server against the caller's administrator membership, so this module
// only has to render what the server allows and say clearly when it refuses.

import { api, ApiError } from "../api";

export type Level = "owner" | "moderation" | "finance" | "read_only";

export const LEVEL_LABELS: Record<Level, string> = {
  owner: "Owner",
  moderation: "Moderation and support",
  finance: "Finance",
  read_only: "Read only",
};

export const LEVEL_DESCRIPTIONS: Record<Level, string> = {
  owner: "Everything, including inviting and removing administrators.",
  moderation:
    "Review listings, agents, reports and accounts, and open submitted evidence. No access to payments.",
  finance:
    "Read payments and record refunds. No access to moderation or submitted evidence.",
  read_only:
    "Read the operational overview and queues. Cannot change anything.",
};

export type Capabilities = {
  view_operations: boolean;
  moderate: boolean;
  view_evidence: boolean;
  view_finance: boolean;
  manage_finance: boolean;
  manage_admins: boolean;
  view_full_audit: boolean;
};

export type ConsoleSession = {
  user: { id: string; email: string; first_name: string; last_name: string };
  level: Level;
  capabilities: Capabilities;
  second_factor_enrolled: boolean;
  second_factor_confirmed: boolean;
  second_factor_at: string | null;
};

/// The server's own words for "you are a member but this session has not
/// confirmed the second factor". Matched so the console can offer the unlock
/// form rather than showing a bare error.
export const SECOND_FACTOR_REQUIRED = "Administrator second factor required";
export const ENROLMENT_REQUIRED =
  "Set up an administrator second factor to continue";
export const REAUTH_REQUIRED =
  "Confirm your second factor again to complete this action";

export function needsSecondFactor(error: unknown) {
  return (
    error instanceof ApiError &&
    (error.message === SECOND_FACTOR_REQUIRED ||
      error.message === ENROLMENT_REQUIRED)
  );
}

export function needsReauthentication(error: unknown) {
  return error instanceof ApiError && error.message === REAUTH_REQUIRED;
}

/// A caller who is not a current administrator is told the resource does not
/// exist, so the console never confirms its own existence to anyone else.
export function isHidden(error: unknown) {
  return error instanceof ApiError && error.status === 404;
}

export function consoleApi<T>(path: string, options?: RequestInit) {
  return api<T>(`/console${path}`, options);
}

export type Metrics = {
  level: Level;
  metrics: Record<string, number | null>;
  notes: Record<string, string>;
};

export type Member = {
  user_id: string;
  name: string;
  email: string;
  level: Level;
  second_factor_enrolled: boolean;
  invited_by: string | null;
  revoked_at: string | null;
  is_you: boolean;
  active_sessions: number;
  last_seen_at: string | null;
  created_at: string;
};

export type Invitation = {
  id: string;
  email: string;
  level: Level;
  note: string | null;
  invited_by: string | null;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  state: "open" | "accepted" | "revoked" | "expired";
  created_at: string;
};

export type Device = {
  handle: string;
  current: boolean;
  user_agent: string | null;
  ip_prefix: string | null;
  second_factor_at: string | null;
  last_seen_at: string;
  created_at: string;
  expires_at: string;
};

export type AuditEvent = {
  id: string;
  actor: string;
  level: Level | null;
  action: string;
  target_type: string;
  target_id: string | null;
  detail: Record<string, unknown>;
  ip_prefix: string | null;
  created_at: string;
};

export type Payment = {
  id: string;
  created_at: string;
  status: "initialized" | "succeeded" | "failed" | "refunded";
  reference: string;
  provider: string;
  amount_kobo: number;
  currency: string;
  paid_at: string | null;
  product: string;
  product_id: string;
  customer: string;
  property_id: string | null;
};

export type Health = {
  database: boolean;
  email_configured: boolean;
  payments_enabled: boolean;
  maps_configured: boolean;
  queues: Record<string, string | number | null>;
  upkeep: Record<string, number>;
};

/// Kobo are hundredths of a naira, so a payment amount is divided before it is
/// shown. Listing prices are whole naira and are not.
export function fromKobo(kobo: number) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
  }).format(kobo / 100);
}

export function when(value: string | null | undefined) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-NG", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function relative(value: string | null | undefined) {
  if (!value) return "never";
  const seconds = Math.round((Date.now() - new Date(value).getTime()) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}
