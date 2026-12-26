/**
 * What is on around the day's place, asked for once per place and range, and
 * only when the reader comes within a couple of screens of it: a day that is
 * merely opened, saved or shared asks for nothing. While the server still reads
 * calendars the page asks again with growing pauses: for about two minutes it
 * says so, for some minutes more it only asks. It asks nothing while the tab is
 * hidden, and starts over when the reader comes back without a whole answer.
 * Once the city is read, hours and streets from the events' own pages still
 * come in: a few quiet questions fetch them, and nothing says so.
 * No answer, "off" or nothing found leaves the day's own Live as it was. A
 * reader who opened many cities in a few minutes is told so, and is asked for
 * again when the server said it may be.
 */
import { useEffect, useRef, useState } from "react";
import { POLL_DELAYS_MS, readWhatsOn, REFINE_DELAYS_MS, RETRY_DELAYS_MS, SLOW_POLL_DELAYS_MS, type WhatsOnAnswer, type WhatsOnAsk } from "../../lib/whats-on.mjs";

/** Longer than a collecting answer takes, short enough to try again. */
const ANSWER_WAIT_MS = 20000;

/** Two screens ahead, so the reading has begun when the reader gets there. */
const NEAR = "200% 0px";

const PAUSES = [...POLL_DELAYS_MS, ...SLOW_POLL_DELAYS_MS];

/** `settled`: the server is done, and is not asked again. */
type Held = { key: string; answer: WhatsOnAnswer; settled: boolean; searching: boolean };

/** True once the element has been near the screen. */
export function useComesNear(element: Element | null): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setNear(true); }, { rootMargin: NEAR });
    observer.observe(element);
    return () => observer.disconnect();
  }, [near, element]);
  return near;
}

export function useWhatsOn(ask: WhatsOnAsk | null): {
  /** Something to show, or null. */
  answer: WhatsOnAnswer | null;
  /** The server says that calendars are still being read. */
  searching: boolean;
  /** Many cities in a few minutes: this one's calendars are read in a while. */
  queued: boolean;
} {
  const key = ask ? JSON.stringify(ask) : null;
  const [held, setHeld] = useState<Held | null>(null);
  const heldRef = useRef(held);
  const [queuedKey, setQueuedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!key || (heldRef.current?.key === key && heldRef.current.settled)) return;
    let timer: number | undefined;
    let active: AbortController | null = null;
    let pauses = 0, retries = 0, refines = 0;
    let answer = heldRef.current?.key === key ? heldRef.current.answer : null;

    const later = (delay: number | undefined) => { if (delay !== undefined) timer = window.setTimeout(read, delay); };
    async function read() {
      const controller = new AbortController();
      active = controller;
      const wait = window.setTimeout(() => controller.abort(), ANSWER_WAIT_MS);
      let askAgainIn = 0;
      const next = await fetch("/api/whats-on", { method: "POST", headers: { "Content-Type": "application/json" }, body: key, signal: controller.signal })
        .then(async (response) => {
          if (response.status === 429) askAgainIn = Number((await response.json())?.retry_after_seconds) || 0;
          return response.ok ? readWhatsOn(await response.json()) : null;
        }).catch(() => null);
      window.clearTimeout(wait);
      // Left, or hidden, while it was on its way.
      if (active !== controller) return;
      active = null;
      // One that fails once calendars are being read only waits its turn.
      if (next) answer = next;
      setQueuedKey(askAgainIn > 0 && !answer ? key : null);
      if (askAgainIn > 0 && !answer) { later(Math.min(askAgainIn, 600) * 1000 + 1000); return; }
      if (!answer) { later(RETRY_DELAYS_MS[retries++]); return; }
      const collecting = answer.status === "collecting";
      const settled = !collecting && !(answer.refining && refines < REFINE_DELAYS_MS.length);
      heldRef.current = { key: key!, answer, settled, searching: collecting && pauses < POLL_DELAYS_MS.length };
      setHeld(heldRef.current);
      if (!settled) later(collecting ? PAUSES[pauses++] : REFINE_DELAYS_MS[refines++]);
    }
    const stop = () => { window.clearTimeout(timer); const controller = active; active = null; controller?.abort(); };
    const onVisibility = () => {
      stop();
      if (document.visibilityState === "hidden" || (heldRef.current?.key === key && heldRef.current.settled)) return;
      pauses = 0;
      retries = 0;
      refines = 0;
      read();
    };
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => { document.removeEventListener("visibilitychange", onVisibility); stop(); };
  }, [key]);

  const current = held?.key === key ? held : null;
  return {
    answer: current?.answer.events.length ? current.answer : null,
    searching: Boolean(current?.searching),
    queued: key !== null && queuedKey === key,
  };
}
