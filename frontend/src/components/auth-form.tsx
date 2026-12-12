"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Alert, Button, Card, Field } from "@/components/ui";
import { ApiError, authApi } from "@/lib/api";

type Mode = "login" | "signup";

/** Only allow redirects to our own pages (prevents open-redirect via ?next=https://evil.com). */
function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
}

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);

  const isSignup = mode === "signup";

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setFieldErrors({});

    const form = new FormData(e.currentTarget);
    const name = String(form.get("name") ?? "");
    const email = String(form.get("email") ?? "");
    const password = String(form.get("password") ?? "");

    if (isSignup && password !== String(form.get("confirmPassword") ?? "")) {
      setFieldErrors({ confirmPassword: "Passwords don't match" });
      return;
    }

    setLoading(true);
    try {
      if (isSignup) await authApi.signup({ name, email, password });
      else await authApi.login({ email, password });
      router.replace(safeNext(searchParams.get("next")));
      router.refresh();
      // This form stays mounted (hidden) after navigating away, so don't leave it stuck on "loading" for the next visit.
      setLoading(false);
    } catch (err) {
      if (err instanceof ApiError) {
        setFieldErrors(err.fieldErrors);
        if (!Object.keys(err.fieldErrors).length) setError(err.message);
      } else {
        setError("Something went wrong. Please try again.");
      }
      setLoading(false);
    }
  }

  return (
    <Card className="w-full max-w-sm">
      <h1 className="text-xl font-semibold tracking-tight">{isSignup ? "Create your account" : "Welcome back"}</h1>
      <p className="mt-1 text-sm text-zinc-500">
        {isSignup ? "Your documents stay private to your account." : "Log in to chat with your documents."}
      </p>

      <form onSubmit={onSubmit} className="mt-6 space-y-4" noValidate>
        {error && <Alert>{error}</Alert>}
        {isSignup && <Field id="name" label="Name" autoComplete="name" required error={fieldErrors.name} />}
        <Field id="email" label="Email" type="email" autoComplete="email" required error={fieldErrors.email} />
        <Field
          id="password"
          label="Password"
          type="password"
          autoComplete={isSignup ? "new-password" : "current-password"}
          required
          minLength={isSignup ? 8 : undefined}
          placeholder={isSignup ? "At least 8 characters" : undefined}
          error={fieldErrors.password}
        />
        {isSignup && (
          <Field
            id="confirmPassword"
            label="Confirm password"
            type="password"
            autoComplete="new-password"
            required
            error={fieldErrors.confirmPassword}
          />
        )}
        <Button type="submit" loading={loading} className="w-full">
          {isSignup ? "Create account" : "Log in"}
        </Button>
      </form>

      <p className="mt-6 text-center text-sm text-zinc-500">
        {isSignup ? "Already have an account? " : "New here? "}
        <Link
          href={isSignup ? "/login" : "/signup"}
          className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
        >
          {isSignup ? "Log in" : "Create an account"}
        </Link>
      </p>
    </Card>
  );
}
