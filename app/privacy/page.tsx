import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What data Ravible collects, why, and how you control it.",
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" updated="October 1, 2026">
      <p>
        Ravible is a small social listening app made by an independent team. This
        page explains what personal information the app collects, why it needs
        it, how it is stored, and the choices you have. If anything here is
        unclear, write to us at{" "}
        <a href="mailto:mohammadhadimohammadi2007@gmail.com">
          mohammadhadimohammadi2007@gmail.com
        </a>
        .
      </p>

      <h2>1. What we collect</h2>
      <p>We keep the smallest set of data that lets the product work.</p>
      <ul>
        <li>
          <strong>Account information.</strong> Your email address, chosen ID,
          display name and a securely hashed password (Argon2id). If you sign in
          with Google, we also store your Google account identifier (the opaque
          <code>sub</code> claim) and rely on Google&apos;s verification of your
          email — we never see or store your Google password.
        </li>
        <li>
          <strong>Content you create.</strong> Rooms you host or join, chat
          messages, liked songs, playlists, and follows. These are visible
          according to their scope (public rooms are public; direct messages are
          only visible to the participants).
        </li>
        <li>
          <strong>Session data.</strong> A signed session cookie
          (<code>httpOnly</code>, <code>sameSite=lax</code>) and a matching row
          in our database so we can revoke a session server-side. We record the
          IP address and user-agent of each active session for the same reason
          your bank does — so you can spot a login that isn&apos;t yours.
        </li>
        <li>
          <strong>Audit log.</strong> Sign-ups, sign-ins (successful and
          failed), password resets, and moderation actions. This helps us
          investigate abuse and recover accounts, and is kept for up to 12
          months.
        </li>
        <li>
          <strong>Server logs.</strong> Standard HTTP logs — the URL requested,
          response status, byte size, and the source IP — kept for up to 30
          days to diagnose errors and keep the service reliable.
        </li>
      </ul>

      <h2>2. What we don&apos;t collect</h2>
      <ul>
        <li>No third-party analytics or tracking scripts.</li>
        <li>No advertising cookies. We do not sell any data to anyone.</li>
        <li>
          No listening history is shared with third parties. What songs you
          play stays inside Ravible.
        </li>
        <li>No microphone or camera access unless you explicitly opt in.</li>
      </ul>

      <h2>3. Cookies</h2>
      <p>
        Ravible uses one essential cookie: <code>ravible_session</code>. It stores
        an encrypted, signed session token so you don&apos;t have to sign in on
        every page. It is set only after you sign in, expires after 30 days of
        inactivity, and is removed when you sign out. We do not use analytics
        or advertising cookies.
      </p>

      <h2>4. Google sign-in</h2>
      <p>
        If you press <em>Continue with Google</em>, Google shares your basic
        profile information with Ravible: email address, name, and profile
        picture URL. This is limited to the <code>openid</code>,{" "}
        <code>email</code> and <code>profile</code> scopes. Ravible does not
        request access to your Gmail, Drive, Calendar or any other Google
        service. You can revoke Ravible&apos;s access at any time from{" "}
        <a
          href="https://myaccount.google.com/permissions"
          target="_blank"
          rel="noopener"
        >
          Google Account &rarr; Third-party access
        </a>
        .
      </p>

      <h2>Android app</h2>
      <p>
        The Ravible Android app displays calixam.ir, so everything above applies
        to it too. It asks for these permissions, and uses them only for this:
      </p>
      <ul>
        <li>
          <strong>Internet</strong> — to load the site and stream music.
        </li>
        <li>
          <strong>Notifications</strong> (Android 13+) — for the playback
          notification with play/pause/next/previous. If you decline, the app
          still works, just without notification and lock-screen controls.
        </li>
        <li>
          <strong>Media-playback foreground service</strong> and{" "}
          <strong>wake lock</strong> — so music keeps playing with the screen
          off or while you use another app. Active only while something plays.
        </li>
      </ul>
      <p>
        The app does not read anything else from your device (installed apps,
        files, contacts, device identifiers). It only reads a photo when you pick
        one for your profile. The sign-in cookie stays inside the app and is
        excluded from Android cloud backup. Google sign-in happens in Chrome, so
        the app never sees your Google password. Uninstalling the app removes all
        of its local data. A Persian version of this policy is at{" "}
        <Link href="/privacy/fa">/privacy/fa</Link>.
      </p>

      <h2>5. Where the data lives</h2>
      <p>
        Ravible runs on a single virtual server we rent. The database
        (PostgreSQL), session store (Redis), and audio cache all live on the
        same machine. Nothing personal is sent to third parties for storage or
        processing.
      </p>

      <h2>6. How long we keep it</h2>
      <ul>
        <li>Account and content: until you ask us to delete it.</li>
        <li>Session rows: 30 days from last use, then removed.</li>
        <li>Audit log: up to 12 months.</li>
        <li>Server logs: up to 30 days.</li>
      </ul>

      <h2>7. Your rights</h2>
      <p>
        You can, at any time, ask us to:
      </p>
      <ul>
        <li>Show you every piece of data we hold about you.</li>
        <li>Correct anything that is wrong.</li>
        <li>
          Delete your account, which removes your profile, rooms you own, likes
          and playlists, and clears your personal fields from chat messages.
        </li>
        <li>Export your playlists and liked songs in a portable format.</li>
      </ul>
      <p>
        Send any of these requests to{" "}
        <a href="mailto:mohammadhadimohammadi2007@gmail.com">
          mohammadhadimohammadi2007@gmail.com
        </a>{" "}
        from the email address on your account and we&apos;ll handle it within
        30 days.
      </p>

      <h2>8. Children</h2>
      <p>
        Ravible is not directed at children under 13. If we learn that we have
        collected data from a child under 13, we will delete it.
      </p>

      <h2>9. Security</h2>
      <p>
        Passwords are hashed with Argon2id and never stored in plain text.
        Every request runs over HTTPS. CSRF tokens protect state-changing
        requests. The session cookie is <code>httpOnly</code> and cannot be
        read from JavaScript. Rate limits protect the login, registration, and
        password reset endpoints from brute-force attacks.
      </p>

      <h2>10. Changes to this policy</h2>
      <p>
        If we make a material change, we will update the &quot;last
        updated&quot; date above and, if the change affects you directly (for
        example, a new use of your data), tell you in the app before it takes
        effect.
      </p>

      <h2>11. Contact</h2>
      <p>
        Questions, requests, or concerns:{" "}
        <a href="mailto:mohammadhadimohammadi2007@gmail.com">
          mohammadhadimohammadi2007@gmail.com
        </a>
      </p>
    </LegalPage>
  );
}
