import type { Metadata } from "next";

// Title only — the root layout owns the shell. Without a metadata export the
// segment inherits the site-wide default and every tab reads the same.
export const metadata: Metadata = {
  title: "Your rooms",
  description: "Rooms you host or have joined.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
