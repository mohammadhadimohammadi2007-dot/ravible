"use client";

import { useEffect } from "react";

const SUFFIX = " · Ravible";

/**
 * Set the tab title from data the page only has after it loads.
 *
 * Route metadata is produced on the server, before an album or playlist name
 * is known — the segment layout can only offer a generic label. This narrows
 * it to the real thing once the fetch lands, matching the `%s · Ravible`
 * template the root layout defines so both halves of the app agree.
 *
 * Pass `null` while loading and the server-rendered title is left alone.
 *
 * There is deliberately no cleanup. Restoring the old title on unmount looks
 * tidy and is wrong: Next writes the next route's title during navigation, and
 * the cleanup then ran afterwards and put the previous page's name back — so
 * leaving an artist for /search left "Ebi · Ravible" in the tab. Setting the
 * title forward only, and letting the framework own every other transition,
 * keeps exactly one writer per navigation.
 */
export function useDocumentTitle(title: string | null) {
  useEffect(() => {
    if (!title) return;
    document.title = title + SUFFIX;
  }, [title]);
}
