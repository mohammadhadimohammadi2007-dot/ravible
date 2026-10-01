"use client";

/**
 * Live password-strength preview shared by sign-up and reset flows.
 * Deliberately mirrors the shape of `lib/auth/password.ts#passwordStrength`
 * (length ≥10, ≥3 character classes, no obvious common substring) so the
 * meter tracks what the server will actually accept. The score is derived
 * on top for the UI so users get momentum as they type, not a binary
 * pass/fail. The bar shows four segments because a two-state bar reads as
 * "wrong / right" and a five-state bar reads as noise.
 */
export type PasswordStrength = {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  hint: string;
  tone: "empty" | "weak" | "fair" | "good" | "great";
};

export function ratePasswordStrength(pw: string): PasswordStrength {
  if (!pw)
    return { score: 0, label: "", hint: "At least 10 characters.", tone: "empty" };
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  const commons = ["password", "12345", "qwerty", "letmein", "iloveyou", "admin"];
  const isCommon = commons.some((c) => pw.toLowerCase().includes(c));
  if (pw.length < 10) {
    return {
      score: 1,
      label: "Too short",
      hint: `Add ${10 - pw.length} more character${10 - pw.length === 1 ? "" : "s"}.`,
      tone: "weak",
    };
  }
  if (isCommon) {
    return {
      score: 1,
      label: "Too obvious",
      hint: "This contains a common word or sequence.",
      tone: "weak",
    };
  }
  if (classes < 3) {
    return {
      score: 2,
      label: "Getting there",
      hint: "Mix in another kind of character.",
      tone: "fair",
    };
  }
  if (pw.length < 14) {
    return { score: 3, label: "Good", hint: "A little longer is even better.", tone: "good" };
  }
  return { score: 4, label: "Great", hint: "Solid.", tone: "great" };
}

export function StrengthBar({ strength }: { strength: PasswordStrength }) {
  const colors = {
    empty: "bg-white/[0.08]",
    weak: "bg-blush-500/70",
    fair: "bg-amber-500/70",
    good: "bg-mint-500/70",
    great: "bg-mint-400",
  } as const;
  const labelTone = {
    empty: "text-pearl-500",
    weak: "text-blush-300",
    fair: "text-amber-300",
    good: "text-mint-300",
    great: "text-mint-300",
  } as const;
  return (
    <div className="mt-2">
      <div className="flex gap-1" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className={`h-1 flex-1 rounded-full transition-colors ${
              i < strength.score ? colors[strength.tone] : "bg-white/[0.06]"
            }`}
          />
        ))}
      </div>
      {(strength.label || strength.hint) && (
        <div
          className="mt-1.5 flex items-center justify-between text-[11px]"
          aria-live="polite"
        >
          <span className={labelTone[strength.tone]}>{strength.label || " "}</span>
          <span className="text-pearl-500">{strength.hint}</span>
        </div>
      )}
    </div>
  );
}
