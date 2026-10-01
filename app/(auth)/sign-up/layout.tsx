import type { Metadata } from "next";

// Title only — the page itself is a client component and can't export
// metadata, so without this the tab showed the site-wide home title.
export const metadata: Metadata = {
  title: "Create account",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
