"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import type { Role } from "@prisma/client";
import { api, fetcher } from "@/lib/client";
import { ROLE_LABEL } from "@/lib/labels";
import { Avatar, ErrorNote, Field, Spinner } from "@/components/ui";

type Me = { user: { id: string; name: string; email: string; role: Role } | null };
type Profile = {
  user: { id: string; name: string; email: string; phone: string | null; avatarColor: string };
};

/**
 * Everybody's own page: cleaners and maintenance staff included, who have no
 * other settings screen. Name and phone save straight away; the sign-in email
 * and the password ask for the current password first.
 */
export default function ProfilePage() {
  const { data: me } = useSWR<Me>("/api/auth/me", fetcher);
  const id = me?.user?.id;
  const { data, error, mutate } = useSWR<Profile>(id ? `/api/users/${id}` : null, fetcher);

  if (error) return <ErrorNote error={error} />;
  if (!me?.user || !data) return <Spinner />;

  const user = data.user;

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="flex items-center gap-3">
        <Avatar name={user.name} color={user.avatarColor} size={48} />
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold text-ink-900">My profile</h1>
          <p className="text-sm text-ink-500">
            {ROLE_LABEL[me.user.role]} · signs in as {user.email}
          </p>
        </div>
      </div>

      <DetailsForm user={user} onSaved={() => mutate()} />
      <PasswordForm userId={user.id} />
    </div>
  );
}

function Saved({ text }: { text: string | null }) {
  return text ? (
    <p role="status" className="rounded-lg bg-moss-50 px-3 py-2 text-sm text-moss-900">
      {text}
    </p>
  ) : null;
}

function DetailsForm({ user, onSaved }: { user: Profile["user"]; onSaved: () => void }) {
  const router = useRouter();
  const { mutate: mutateAny } = useSWRConfig();
  // What is saved right now. Kept here rather than read from the page's data,
  // so a refresh arriving late cannot wipe something typed just after a save.
  const [base, setBase] = useState({
    name: user.name,
    email: user.email,
    phone: user.phone ?? "",
  });
  const [form, setForm] = useState({ ...base, currentPassword: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const set = (key: keyof typeof form, value: string) => {
    setSaved(null);
    setForm((current) => ({ ...current, [key]: value }));
  };

  const next = {
    name: form.name.trim(),
    email: form.email.trim().toLowerCase(),
    phone: form.phone.trim(),
  };
  const emailChanged = next.email !== base.email;
  const changed = emailChanged || next.name !== base.name || next.phone !== base.phone;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      await api(`/api/users/${user.id}`, {
        method: "PATCH",
        json: {
          name: next.name,
          phone: next.phone || null,
          ...(emailChanged ? { email: next.email, currentPassword: form.currentPassword } : {}),
        },
      });
      setBase(next);
      setForm((current) => ({ ...current, currentPassword: "" }));
      setSaved(emailChanged ? `Saved. From now on, sign in with ${next.email}.` : "Saved.");
      onSaved();
      // The menu shows the name too.
      mutateAny("/api/auth/me");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="card card-pad space-y-3" aria-label="Your details">
      <h2 className="section-title">Your details</h2>
      <Field label="Name">
        <input
          className="input"
          name="name"
          autoComplete="name"
          required
          value={form.name}
          onChange={(event) => set("name", event.target.value)}
        />
      </Field>
      <Field label="Phone number">
        <input
          className="input"
          name="phone"
          type="tel"
          autoComplete="tel"
          value={form.phone}
          onChange={(event) => set("phone", event.target.value)}
        />
      </Field>
      <Field label="Email" hint="This is what you sign in with, and where job invites are sent.">
        <input
          className="input"
          name="email"
          type="email"
          autoComplete="email"
          required
          value={form.email}
          onChange={(event) => set("email", event.target.value)}
        />
      </Field>
      {emailChanged ? (
        <Field label="Current password" hint="Needed to change the email you sign in with.">
          <input
            className="input"
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            required
            value={form.currentPassword}
            onChange={(event) => set("currentPassword", event.target.value)}
          />
        </Field>
      ) : null}

      <ErrorNote error={error} />
      <Saved text={saved} />
      <div className="flex justify-end">
        <button type="submit" className="btn-primary" disabled={busy || !changed}>
          {busy ? "Saving…" : "Save details"}
        </button>
      </div>
    </form>
  );
}

function PasswordForm({ userId }: { userId: string }) {
  const empty = { current: "", next: "", again: "" };
  const [form, setForm] = useState(empty);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const set = (key: keyof typeof form, value: string) => {
    setSaved(null);
    setForm((current) => ({ ...current, [key]: value }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaved(null);
    if (form.next !== form.again) {
      setError("The two new passwords don't match");
      return;
    }
    setBusy(true);
    try {
      await api(`/api/users/${userId}`, {
        method: "PATCH",
        json: { password: form.next, currentPassword: form.current },
      });
      setForm(empty);
      setSaved("Password changed. Use the new one next time you sign in.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not change the password");
    } finally {
      setBusy(false);
    }
  };

  const type = show ? "text" : "password";

  return (
    <form onSubmit={submit} className="card card-pad space-y-3" aria-label="Change password">
      <h2 className="section-title">Change password</h2>
      <Field label="Current password">
        <input
          className="input"
          name="current"
          type={type}
          autoComplete="current-password"
          required
          value={form.current}
          onChange={(event) => set("current", event.target.value)}
        />
      </Field>
      <Field label="New password" hint="At least 8 characters.">
        <input
          className="input"
          name="next"
          type={type}
          autoComplete="new-password"
          required
          minLength={8}
          value={form.next}
          onChange={(event) => set("next", event.target.value)}
        />
      </Field>
      <Field label="New password again">
        <input
          className="input"
          name="again"
          type={type}
          autoComplete="new-password"
          required
          minLength={8}
          value={form.again}
          onChange={(event) => set("again", event.target.value)}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm text-ink-600">
        <input type="checkbox" checked={show} onChange={(event) => setShow(event.target.checked)} />
        Show passwords
      </label>

      <ErrorNote error={error} />
      <Saved text={saved} />
      <div className="flex justify-end">
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Change password"}
        </button>
      </div>
    </form>
  );
}
