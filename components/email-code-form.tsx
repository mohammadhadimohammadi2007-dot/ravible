"use client";

import { useState } from "react";

export function EmailCodeForm({ onCode }: { onCode: (code: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <form className="mt-5 space-y-3" onSubmit={(event) => {
      event.preventDefault();
      const input = value.trim();
      const copiedLinkCode = input.match(/[?&]token=([A-Za-z0-9_-]+)/)?.[1];
      if (input) onCode(copiedLinkCode ?? input);
    }}>
      <label className="block text-left text-sm text-pearl-200">
        Code from your email
        <input required value={value} onChange={(event) => setValue(event.target.value)}
          autoComplete="one-time-code" autoCapitalize="none" spellCheck={false}
          className="mt-2 block w-full rounded-lg border border-white/15 bg-white/5 px-3 py-2" />
      </label>
      <button className="btn btn-primary w-full" disabled={!value.trim()} type="submit">Continue</button>
    </form>
  );
}
