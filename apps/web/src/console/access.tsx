import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Copy, KeyRound, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { Notice } from "../components";
import { useAuth } from "../auth";
import { usePageMeta } from "../meta";
import {
  consoleApi,
  LEVEL_DESCRIPTIONS,
  LEVEL_LABELS,
  needsReauthentication,
  relative,
  when,
  type ConsoleSession,
  type Device,
  type Invitation,
  type Level,
  type Member,
} from "./api";
import { api } from "../api";

const LEVELS: Level[] = ["owner", "moderation", "finance", "read_only"];

/// First-run enrolment of a second factor.
///
/// Until this is finished the console answers nothing else, so a newly invited
/// administrator cannot act before their account has a second factor.
export function Enrolment({
  email,
  onDone,
}: {
  email: string;
  onDone: () => Promise<void>;
}) {
  const [secret, setSecret] = useState<string | null>(null);
  const [otpauth, setOtpauth] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function begin() {
    setBusy(true);
    setError("");
    try {
      const body = await consoleApi<{ secret: string; otpauth_url: string }>(
        "/second-factor/setup",
        { method: "POST" },
      );
      setSecret(body.secret);
      setOtpauth(body.otpauth_url);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const body = await consoleApi<{ recovery_code: string }>(
        "/second-factor/confirm",
        { method: "POST", body: JSON.stringify({ code }) },
      );
      setRecovery(body.recovery_code);
    } catch (reason) {
      setError((reason as Error).message);
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  if (recovery)
    return (
      <div className="console-gate">
        <KeyRound size={28} />
        <h1>Keep this recovery code.</h1>
        <p>
          It is shown once and nowhere else. It replaces your authenticator code
          if you lose your phone, and it works once.
        </p>
        <RecoveryCode code={recovery} />
        <button className="button olive full" onClick={() => void onDone()}>
          I have saved it — open the console
        </button>
      </div>
    );

  return (
    <div className="console-gate wide">
      <ShieldCheck size={28} />
      <h1>Set up your second factor.</h1>
      <p>
        An administrator account needs a code from an authenticator app as well
        as a password. This is the one step that stops a stolen password from
        becoming access to everybody's records.
      </p>
      {!secret ? (
        <>
          {error && <Notice>{error}</Notice>}
          <button className="button olive full" disabled={busy} onClick={begin}>
            {busy ? "Preparing…" : "Begin setup"}
          </button>
        </>
      ) : (
        <>
          <ol className="enrolment-steps">
            <li>
              Open your authenticator app and add an account for{" "}
              <strong>{email}</strong>.
            </li>
            <li>
              Paste this setup key:
              <CopyField value={secret} label="Setup key" />
              <span className="fine-print">
                Or open this link on the device with the app:{" "}
                {otpauth && (
                  <a href={otpauth} className="text-link">
                    add to authenticator
                  </a>
                )}
              </span>
            </li>
            <li>Enter the six-digit code the app shows.</li>
          </ol>
          <form onSubmit={confirm}>
            <label>
              Authenticator code
              <input
                value={code}
                onChange={(event) => setCode(event.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                placeholder="123456"
              />
            </label>
            {error && <Notice>{error}</Notice>}
            <button
              className="button olive full"
              disabled={busy || !code.trim()}
            >
              {busy ? "Checking…" : "Confirm and finish"}
            </button>
          </form>
        </>
      )}
    </div>
  );
}

function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="copy-field">
      <code>{value}</code>
      <button
        type="button"
        className="text-link"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            // Clipboard access can be refused; the value is on screen anyway.
            setCopied(false);
          }
        }}
        aria-label={`Copy ${label}`}
      >
        <Copy size={13} /> {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

function RecoveryCode({ code }: { code: string }) {
  return (
    <div className="recovery-code">
      <CopyField value={code} label="recovery code" />
      <p className="fine-print">
        Store it somewhere only you can reach — a password manager, or paper
        somewhere private. Not in this project, and not in a shared chat.
      </p>
    </div>
  );
}

/// Your own console security: devices, and the recovery code.
export function Security({
  session,
  onChanged,
}: {
  session: ConsoleSession;
  onChanged: () => Promise<void>;
}) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [recovery, setRecovery] = useState<string | null>(null);

  const load = useCallback(() => {
    setError("");
    consoleApi<{ data: Device[] }>("/devices")
      .then((body) => setDevices(body.data))
      .catch((reason) => setError((reason as Error).message));
  }, []);

  useEffect(load, [load]);

  async function run(action: () => Promise<void>, success: string) {
    setError("");
    setNote("");
    try {
      await action();
      setNote(success);
      load();
    } catch (reason) {
      setError(
        needsReauthentication(reason)
          ? "That needs a fresh second factor. Lock the console, open it again, then retry."
          : (reason as Error).message,
      );
    }
  }

  return (
    <>
      <div className="console-heading">
        <div>
          <h1>Your security</h1>
          <p className="muted">
            {LEVEL_LABELS[session.level]} · second factor confirmed{" "}
            {relative(session.second_factor_at)}
          </p>
        </div>
      </div>
      {note && <Notice>{note}</Notice>}
      {error && <Notice>{error}</Notice>}

      <section className="console-metrics">
        <h2>
          <Smartphone size={16} /> Signed-in devices
        </h2>
        <p className="muted">
          Every session on your account. Revoking one signs that browser out
          immediately.
        </p>
        <div className="device-list">
          {devices.map((device) => (
            <article
              key={device.handle}
              className={`device ${device.current ? "current" : ""}`}
            >
              <div>
                <strong>
                  {device.current ? "This device" : "Another device"}
                </strong>
                <p className="muted">
                  {device.user_agent || "Unknown browser"}
                </p>
                <p className="fine-print">
                  {device.ip_prefix || "Unknown network"} · last used{" "}
                  {relative(device.last_seen_at)} · second factor{" "}
                  {device.second_factor_at
                    ? relative(device.second_factor_at)
                    : "never confirmed"}
                </p>
              </div>
              {!device.current && (
                <button
                  className="button outline small"
                  onClick={() =>
                    void run(
                      () =>
                        consoleApi(`/devices/${device.handle}`, {
                          method: "DELETE",
                        }),
                      "That device has been signed out.",
                    )
                  }
                >
                  <Trash2 size={14} /> Revoke
                </button>
              )}
            </article>
          ))}
        </div>
        {devices.length > 1 && (
          <button
            className="button danger"
            onClick={() =>
              void run(
                () => consoleApi("/devices", { method: "DELETE" }),
                "Every other device has been signed out.",
              )
            }
          >
            Sign out everywhere else
          </button>
        )}
      </section>

      <section className="console-metrics">
        <h2>
          <KeyRound size={16} /> Recovery code
        </h2>
        <p className="muted">
          Replacing the code invalidates the previous one. Do this if you have
          used it, or if you are not certain it is still private.
        </p>
        {recovery ? (
          <RecoveryCode code={recovery} />
        ) : (
          <button
            className="button outline"
            onClick={() =>
              void run(async () => {
                const body = await consoleApi<{ recovery_code: string }>(
                  "/recovery-code",
                  { method: "POST" },
                );
                setRecovery(body.recovery_code);
              }, "A new recovery code has been issued.")
            }
          >
            Issue a new recovery code
          </button>
        )}
      </section>

      <section className="console-metrics">
        <h2>Close the console</h2>
        <p className="muted">
          Locking asks for your authenticator code again without signing you out
          of NOMA.
        </p>
        <button
          className="button outline"
          onClick={() =>
            void run(async () => {
              await consoleApi("/lock", { method: "POST" });
              await onChanged();
            }, "The console is locked.")
          }
        >
          Lock the console now
        </button>
      </section>
    </>
  );
}

/// Owner-only: who has access, and who has been invited.
export function Administrators({ session }: { session: ConsoleSession }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [issued, setIssued] = useState<{
    email: string;
    token: string;
    emailed: boolean;
  } | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [reason, setReason] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    setError("");
    Promise.all([
      consoleApi<{ data: Member[] }>("/members"),
      consoleApi<{ data: Invitation[] }>("/invitations"),
    ])
      .then(([nextMembers, nextInvitations]) => {
        setMembers(nextMembers.data);
        setInvitations(nextInvitations.data);
      })
      .catch((reason) => setError((reason as Error).message));
  }, []);

  useEffect(load, [load]);

  async function run(action: () => Promise<void>, success: string) {
    setError("");
    setNote("");
    try {
      await action();
      setNote(success);
      load();
    } catch (reason) {
      setError(
        needsReauthentication(reason)
          ? "Changing administrator access needs a fresh second factor. Lock the console, open it again, then retry."
          : (reason as Error).message,
      );
    }
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const target = event.currentTarget;
    await run(async () => {
      const body = await consoleApi<{
        email: string;
        token: string;
        emailed: boolean;
      }>("/invitations", {
        method: "POST",
        body: JSON.stringify({
          email: String(form.get("email") || ""),
          level: String(form.get("level") || "read_only"),
          note: String(form.get("note") || "") || null,
        }),
      });
      setIssued(body);
      target.reset();
    }, "Invitation issued.");
  }

  return (
    <>
      <div className="console-heading">
        <div>
          <h1>Administrators</h1>
          <p className="muted">
            Access belongs to a named person, never to a link. Each invitation
            is tied to one email address, expires in 72 hours, and can only be
            claimed by a signed-in account with that verified address.
          </p>
        </div>
      </div>
      {note && <Notice>{note}</Notice>}
      {error && <Notice>{error}</Notice>}

      <section className="console-metrics">
        <h2>Invite someone</h2>
        <form className="invite-form" onSubmit={invite}>
          <label>
            Their email address
            <input type="email" name="email" required maxLength={254} />
          </label>
          <label>
            Access level
            <select name="level" defaultValue="read_only">
              {LEVELS.map((level) => (
                <option key={level} value={level}>
                  {LEVEL_LABELS[level]}
                </option>
              ))}
            </select>
          </label>
          <label>
            What they are responsible for (recorded)
            <input
              name="note"
              maxLength={500}
              placeholder="e.g. Weekend support and report triage"
            />
          </label>
          <button className="button olive">Send the invitation</button>
        </form>
        <ul className="level-key">
          {LEVELS.map((level) => (
            <li key={level}>
              <strong>{LEVEL_LABELS[level]}</strong> —{" "}
              {LEVEL_DESCRIPTIONS[level]}
            </li>
          ))}
        </ul>
        {issued && (
          <div className="issued-invitation">
            <p>
              Invitation for <strong>{issued.email}</strong>.{" "}
              {issued.emailed
                ? "An email has been sent to them."
                : "Email delivery is not configured, so send them this link yourself."}
            </p>
            <CopyField
              value={`${window.location.origin}/console/accept?token=${issued.token}`}
              label="invitation link"
            />
            <p className="fine-print">
              Shown once. The link alone grants nothing: they must be signed in
              to NOMA with that exact email address, it must be verified, and
              they must then set up their own second factor.
            </p>
          </div>
        )}
      </section>

      <section className="console-metrics">
        <h2>Who has access</h2>
        <div className="member-list">
          {members.map((member) => (
            <article
              key={member.user_id}
              className={`member ${member.revoked_at ? "revoked" : ""}`}
            >
              <div>
                <strong>
                  {member.name}
                  {member.is_you && " (you)"}
                </strong>
                <p className="muted">{member.email}</p>
                <p className="fine-print">
                  {LEVEL_LABELS[member.level]} ·{" "}
                  {member.second_factor_enrolled
                    ? "second factor set up"
                    : "no second factor yet"}{" "}
                  · {member.active_sessions} live session
                  {member.active_sessions === 1 ? "" : "s"} · last seen{" "}
                  {relative(member.last_seen_at)}
                  {member.invited_by
                    ? ` · invited by ${member.invited_by}`
                    : ""}
                  {member.revoked_at
                    ? ` · revoked ${when(member.revoked_at)}`
                    : ""}
                </p>
              </div>
              {!member.is_you && (
                <div className="member-actions">
                  <input
                    value={reason[member.user_id] || ""}
                    onChange={(event) =>
                      setReason((old) => ({
                        ...old,
                        [member.user_id]: event.target.value,
                      }))
                    }
                    placeholder="Reason (recorded)"
                    aria-label={`Reason for changing ${member.email}`}
                  />
                  {member.revoked_at ? (
                    <select
                      defaultValue=""
                      aria-label={`Restore ${member.email}`}
                      onChange={(event) => {
                        if (!event.target.value) return;
                        const level = event.target.value;
                        event.target.value = "";
                        void run(
                          () =>
                            consoleApi(`/members/${member.user_id}`, {
                              method: "PATCH",
                              body: JSON.stringify({
                                action: "restore",
                                level,
                                reason: reason[member.user_id] || "",
                              }),
                            }),
                          "Access restored.",
                        );
                      }}
                    >
                      <option value="">Restore as…</option>
                      {LEVELS.map((level) => (
                        <option key={level} value={level}>
                          {LEVEL_LABELS[level]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <>
                      <select
                        value={member.level}
                        aria-label={`Access level for ${member.email}`}
                        onChange={(event) =>
                          void run(
                            () =>
                              consoleApi(`/members/${member.user_id}`, {
                                method: "PATCH",
                                body: JSON.stringify({
                                  action: "level",
                                  level: event.target.value,
                                  reason: reason[member.user_id] || "",
                                }),
                              }),
                            "Access level changed.",
                          )
                        }
                      >
                        {LEVELS.map((level) => (
                          <option key={level} value={level}>
                            {LEVEL_LABELS[level]}
                          </option>
                        ))}
                      </select>
                      <button
                        className="button danger small"
                        disabled={
                          (reason[member.user_id] || "").trim().length < 5
                        }
                        onClick={() =>
                          void run(
                            () =>
                              consoleApi(`/members/${member.user_id}`, {
                                method: "PATCH",
                                body: JSON.stringify({
                                  action: "revoke",
                                  reason: reason[member.user_id] || "",
                                }),
                              }),
                            "Access revoked and their sessions ended.",
                          )
                        }
                      >
                        Revoke access
                      </button>
                    </>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
        <p className="fine-print">
          You cannot change or revoke your own access here, and NOMA will not
          let the last owner be removed. Ask another owner.
        </p>
      </section>

      <section className="console-metrics">
        <h2>Invitations</h2>
        {invitations.length === 0 ? (
          <p className="muted">No invitations have been issued.</p>
        ) : (
          <table className="console-table">
            <thead>
              <tr>
                <th>Email</th>
                <th>Level</th>
                <th>State</th>
                <th>Expires</th>
                <th>Invited by</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {invitations.map((invitation) => (
                <tr key={invitation.id}>
                  <td>{invitation.email}</td>
                  <td>{LEVEL_LABELS[invitation.level]}</td>
                  <td>
                    <span className={`pill ${invitation.state}`}>
                      {invitation.state}
                    </span>
                  </td>
                  <td>{when(invitation.expires_at)}</td>
                  <td>{invitation.invited_by || "—"}</td>
                  <td>
                    {invitation.state === "open" && (
                      <button
                        className="button outline small"
                        onClick={() =>
                          void run(
                            () =>
                              consoleApi(`/invitations/${invitation.id}`, {
                                method: "DELETE",
                              }),
                            "Invitation revoked.",
                          )
                        }
                      >
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {!session.capabilities.manage_admins && (
        <Notice>Only an owner can manage administrators.</Notice>
      )}
    </>
  );
}

/// Claim an invitation. Reached from the link in the invitation email.
export function AcceptInvitation() {
  const [params] = useSearchParams();
  const token = params.get("token") || "";
  const { user, loading, refresh } = useAuth();
  const [state, setState] = useState<"idle" | "working" | "done">("idle");
  const [level, setLevel] = useState<Level | null>(null);
  const [error, setError] = useState("");
  const navigate = useNavigate();
  usePageMeta({ title: "Administrator invitation | NOMA", noindex: true });

  async function accept() {
    setState("working");
    setError("");
    try {
      const body = await consoleApi<{ level: Level }>("/invitations/accept", {
        method: "POST",
        body: JSON.stringify({ token }),
      });
      setLevel(body.level);
      // The new membership changes what the account can reach.
      await api("/auth/me").catch(() => {});
      await refresh();
      setState("done");
    } catch (reason) {
      setError((reason as Error).message);
      setState("idle");
    }
  }

  if (loading) return <div className="console-boot">Loading…</div>;

  return (
    <div className="console">
      <main id="main" className="console-main">
        <div className="console-gate">
          <ShieldCheck size={28} />
          <h1>Administrator invitation</h1>
          {!token ? (
            <Notice>
              This link is incomplete. Ask whoever invited you to send it again.
            </Notice>
          ) : !user ? (
            <>
              <p>
                Sign in to NOMA with the email address the invitation was sent
                to, then open this link again.
              </p>
              <Link
                className="button olive full"
                to={`/login?next=${encodeURIComponent(
                  `/console/accept?token=${token}`,
                )}`}
              >
                Sign in
              </Link>
            </>
          ) : state === "done" ? (
            <>
              <p>
                You now have <strong>{level && LEVEL_LABELS[level]}</strong>{" "}
                access. The next step is setting up your second factor.
              </p>
              <button
                className="button olive full"
                onClick={() => navigate("/console")}
              >
                Open the console
              </button>
            </>
          ) : (
            <>
              <p>
                You are signed in as <strong>{user.email}</strong>. Accepting
                gives this account administrator access to NOMA, and every
                action you take will be recorded against it.
              </p>
              {!user.is_verified && (
                <Notice>
                  Verify your email address from your account page first.
                </Notice>
              )}
              {error && <Notice>{error}</Notice>}
              <button
                className="button olive full"
                disabled={state === "working" || !user.is_verified}
                onClick={() => void accept()}
              >
                {state === "working" ? "Accepting…" : "Accept the invitation"}
              </button>
            </>
          )}
          <Link className="text-link" to="/">
            Back to the public site
          </Link>
        </div>
      </main>
    </div>
  );
}
