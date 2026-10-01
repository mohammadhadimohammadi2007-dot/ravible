import type { Metadata } from "next";
import { LegalPage } from "@/components/legal-page";

export const metadata: Metadata = {
  title: "Terms",
  description: "The rules for using Ravible — plain-language terms of service.",
};

export default function TermsPage() {
  return (
    <LegalPage title="Terms of Service" updated="September 12, 2026">
      <p>
        By creating a Ravible account or using the service, you agree to these
        terms. They are meant to be readable — no walls of capital letters. If
        anything is unclear, write to us at{" "}
        <a href="mailto:mohammadhadimohammadi2007@gmail.com">
          mohammadhadimohammadi2007@gmail.com
        </a>
        .
      </p>

      <h2>1. What Ravible is</h2>
      <p>
        Ravible is a social listening app. It lets you and other people press
        play at the same time, chat while a song is playing, share playlists,
        and discover music together. It is not a music download service and it
        does not store master recordings.
      </p>

      <h2>2. Your account</h2>
      <ul>
        <li>You must be 13 or older to create an account.</li>
        <li>
          One person, one account. Don&apos;t pretend to be someone else or
          impersonate a real artist, brand, or organisation.
        </li>
        <li>
          Keep your password to yourself. You are responsible for what happens
          under your account.
        </li>
        <li>
          If you sign in with Google, the terms of that Google account also
          apply to how you use Ravible.
        </li>
      </ul>

      <h2>3. Being kind in rooms</h2>
      <p>
        Rooms are shared spaces. What you type, name, or queue is visible to
        everyone in the room, and, in public rooms, indexed on the room list.
        The following will get content removed and the account behind it
        warned, muted, or banned:
      </p>
      <ul>
        <li>Harassment, threats, or targeted abuse.</li>
        <li>Hate speech or slurs directed at any person or group.</li>
        <li>
          Sexual content involving minors — reported to the appropriate
          authorities and grounds for immediate account termination.
        </li>
        <li>
          Sharing personal information about someone without their permission
          (&ldquo;doxxing&rdquo;).
        </li>
        <li>Spam, scams, phishing, or advertising unrelated to music.</li>
        <li>
          Attempts to disrupt the service — automated abuse, DoS, vulnerability
          scanning without authorisation.
        </li>
      </ul>

      <h2>4. Music and copyright</h2>
      <p>
        Ravible plays audio through licensed providers and public sources. You
        don&apos;t own the recordings you listen to on Ravible, and you may not
        use the app to re-broadcast, download, or otherwise redistribute those
        recordings. Playlists you build are stored as references to tracks, not
        the recordings themselves. If you are a rights holder and believe
        content on Ravible infringes your rights, contact us and we will act on
        a good-faith complaint.
      </p>

      <h2>5. Content you post</h2>
      <p>
        Anything you post (chat messages, playlist names, avatar images) stays
        yours. By posting it, you grant Ravible a non-exclusive licence to
        display it inside the app to the people you posted it to. If you delete
        your account, this licence ends and we remove the content within a
        reasonable time.
      </p>

      <h2>6. Service availability</h2>
      <p>
        Ravible is provided as-is. We work hard to keep it up, but we don&apos;t
        guarantee it will be available every second of every day, or that a
        specific song will always resolve to a playable stream. We may pause
        the service for maintenance, incidents, or force-majeure events.
      </p>

      <h2>7. Suspension and termination</h2>
      <p>
        We may suspend or terminate an account that violates these terms.
        You can delete your account at any time from the account settings, or
        by writing to us. Some data (for example, an anonymised audit trail) may
        be retained after termination to prevent abuse and comply with law.
      </p>

      <h2>8. Changes to these terms</h2>
      <p>
        If we make a material change, we will update the &quot;last
        updated&quot; date and, when the change affects your rights or
        obligations, tell you in the app before it takes effect.
      </p>

      <h2>9. Limitation of liability</h2>
      <p>
        To the extent permitted by law, Ravible is not liable for indirect,
        incidental, or consequential damages arising from your use of the
        service. Nothing in these terms excludes liability for anything that
        cannot legally be excluded (for example, willful misconduct or
        statutory consumer rights).
      </p>

      <h2>10. Contact</h2>
      <p>
        Questions or notices about these terms:{" "}
        <a href="mailto:mohammadhadimohammadi2007@gmail.com">
          mohammadhadimohammadi2007@gmail.com
        </a>
      </p>
    </LegalPage>
  );
}
