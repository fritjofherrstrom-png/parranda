import { useEffect, useState } from "react";
import { NO_OWNER_SESSION, ownerSession, type OwnerSession } from "../../lib/owner-session.mjs";

/**
 * What this server lets the day view offer about a place: the report link
 * (when there is a queue to take it) and, signed in, the owner's corrections.
 * Asked once per page; until it answers, and on any doubt, neither shows.
 */
export default function useOwnerSession(): OwnerSession {
  const [session, setSession] = useState<OwnerSession>(NO_OWNER_SESSION);
  useEffect(() => {
    let live = true;
    ownerSession().then((answer) => { if (live) setSession(answer); });
    return () => { live = false; };
  }, []);
  return session;
}
