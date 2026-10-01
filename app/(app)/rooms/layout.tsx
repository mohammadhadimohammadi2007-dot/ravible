import type { Metadata } from "next";

// Title only — the root layout owns the shell. Without a metadata export the
// segment inherits the site-wide default and every tab reads the same.
export const metadata: Metadata = {
  title: "Rooms",
  description: "Public listening rooms happening right now.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
