"use strict";

/**
 * HTTP surface for the owner's corrections and the public "report a problem".
 *
 *   GET  /owner                               the owner's desk (frontend/dist/owner)
 *   GET  /api/owner/session                   { owner, reports } (both booleans)
 *   POST /api/owner/session                   { key } → session cookie
 *   POST /api/owner/session/end               sign out
 *   GET  /api/owner/corrections               active corrections        (owner)
 *   POST /api/owner/corrections               add one                   (owner)
 *   POST /api/owner/corrections/:id/revoke    undo one                  (owner)
 *   GET  /api/owner/reports                   open reports, grouped     (owner)
 *   POST /api/owner/reports/resolve           dismiss a group           (owner)
 *   POST /api/place-reports                   anyone: report a problem
 *
 * Nothing here exists unless the owner key and the corrections directory are
 * both set: every route then falls through to the app's own 404. The limits
 * here are always on, unlike the share-profile guard: sign-in tries are a
 * secret's defence, not a politeness budget.
 */

const fs = require("node:fs");
const { createHash } = require("node:crypto");
const express = require("express");
const { createFixedWindowLimiter, clientKey, guardSettings } = require("../lib/public-access-guard");
const { isSameOrigin } = require("./owner-auth");
const { KINDS } = require("./place-reports");

const SIGN_IN_WINDOW_MS = 15 * 60 * 1000;
const SIGN_IN_MAX = 5;
const REPORT_WINDOW_MS = 60 * 60 * 1000;
const REPORT_MAX = 10;
// The same answer for a stored report, a rate-limited one, a honeypot hit and
// a full day: a spammer learns nothing from it.
const RECEIVED = Object.freeze({ status: "received" });

// The owner's desk is the frontend's /owner page (frontend/src/pages/owner.astro),
// built into frontend/dist. Its few inline scripts (the theme before first
// paint, Astro's island loader) are allowed by their hashes, read from the
// built file itself, so the policy needs no 'unsafe-inline' for scripts and a
// rebuild never needs this file to change.
const INLINE_SCRIPT = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

function inlineScriptHashes(html) {
  const hashes = new Set();
  for (const match of html.matchAll(INLINE_SCRIPT)) {
    hashes.add(`'sha256-${createHash("sha256").update(match[1], "utf8").digest("base64")}'`);
  }
  return [...hashes];
}

function ownerPagePolicy(html) {
  return [
    "default-src 'none'",
    ["script-src 'self'", ...inlineScriptHashes(html)].join(" "),
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ");
}

// The request's language on <html lang>, as the other pages get it.
function withLanguage(html, lang) {
  const value = lang === "sv" ? "sv" : "en";
  return html.replace(/<html\b([^>]*)>/i, (_match, attrs = "") => (/\blang\s*=/.test(attrs)
    ? `<html${attrs.replace(/\blang\s*=\s*("[^"]*"|'[^']*'|[^\s>]*)/i, `lang="${value}"`)}>`
    : `<html${attrs} lang="${value}">`));
}

function createOwnerRoutes({ auth, corrections, reports, pageFile = null, env = process.env, now = () => Date.now(), logger = console } = {}) {
  const router = express.Router();
  if (!auth || !corrections) return router; // no owner: every path falls through to 404

  const settings = guardSettings(env);
  const identity = { mode: settings.identityMode, trustedHops: settings.trustedHops };
  const signInLimiter = createFixedWindowLimiter({ windowMs: SIGN_IN_WINDOW_MS, max: SIGN_IN_MAX, now });
  const reportLimiter = createFixedWindowLimiter({ windowMs: REPORT_WINDOW_MS, max: REPORT_MAX, now });

  const noStore = (_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  };
  const sameOrigin = (request, response, next) => {
    if (!isSameOrigin(request)) return response.status(403).json({ error: "cross_origin" });
    next();
  };
  const ownerOnly = (request, response, next) => {
    if (!auth.isOwner(request)) return response.status(401).json({ error: "not_signed_in" });
    next();
  };
  const refused = (response, error) => {
    if (error?.reason) return response.status(400).json({ error: error.reason });
    logger?.error?.(`[owner] ${error?.message || error}`);
    return response.status(500).json({ error: "write_failed" });
  };

  // A missing build fails loudly, as / and /anywhere do: never a wrong page.
  router.get("/owner", noStore, (request, response) => {
    let html = null;
    try { html = pageFile ? fs.readFileSync(pageFile, "utf8") : null; } catch (_) { html = null; }
    if (!html) {
      return response.status(503).type("text/plain")
        .send("Frontend build missing (frontend/dist). Run: npm --prefix frontend run build");
    }
    response
      .set("Content-Security-Policy", ownerPagePolicy(html))
      .set("X-Frame-Options", "DENY")
      .set("Referrer-Policy", "no-referrer")
      .type("html")
      .send(withLanguage(html, request.query?.lang));
  });

  // Also tells the day view whether "Something wrong with this place?" can
  // be offered: only when there is a queue to take the report.
  router.get("/api/owner/session", noStore, (request, response) => {
    const owner = auth.isOwner(request);
    if (owner) auth.renew(request, response);
    response.json({ owner, reports: Boolean(reports) });
  });

  router.post("/api/owner/session", noStore, sameOrigin, (request, response) => {
    const verdict = signInLimiter.check(clientKey(request, identity));
    if (!verdict.allowed) {
      return response.status(429).set("Retry-After", String(verdict.retryAfterSec))
        .json({ error: "rate_limited", retry_after_seconds: verdict.retryAfterSec });
    }
    if (!auth.verifyKey(request.body?.key)) return response.status(401).json({ error: "wrong_key" });
    auth.signIn(request, response);
    response.json({ owner: true });
  });

  router.post("/api/owner/session/end", noStore, sameOrigin, (request, response) => {
    auth.signOut(request, response);
    response.json({ owner: false });
  });

  router.get("/api/owner/corrections", noStore, ownerOnly, (_request, response) => {
    response.json({ corrections: corrections.list(), skipped_lines: corrections.skippedLines() });
  });

  router.post("/api/owner/corrections", noStore, sameOrigin, ownerOnly, (request, response) => {
    const body = request.body || {};
    let correction;
    try {
      correction = corrections.append({
        event: "add", action: body.action, target: body.target, value: body.value ?? null, reason: body.reason,
      });
    } catch (error) {
      return refused(response, error);
    }
    // "Make it a correction" from the queue closes the reports it answers.
    let resolvedReports = 0;
    const from = body.from_report;
    if (reports && from && typeof from === "object" && KINDS.includes(from.kind)) {
      try {
        resolvedReports = reports.resolveGroup({ targetId: correction.target.id, kind: from.kind,
          resolution: "corrected", correctionId: correction.id });
      } catch (error) {
        if (error?.reason !== "unknown_group") logger?.error?.(`[owner] ${error?.message || error}`);
      }
    }
    response.status(201).json({ correction, resolved_reports: resolvedReports });
  });

  router.post("/api/owner/corrections/:id/revoke", noStore, sameOrigin, ownerOnly, (request, response) => {
    try {
      const reason = request.body?.reason;
      const event = corrections.append({ event: "revoke", id: request.params.id, ...(reason ? { reason } : {}) });
      response.json({ revoked: event });
    } catch (error) {
      if (error?.reason === "unknown_correction") return response.status(404).json({ error: error.reason });
      refused(response, error);
    }
  });

  if (reports) {
    router.get("/api/owner/reports", noStore, ownerOnly, (_request, response) => {
      response.json({ queue: reports.queue(), skipped_lines: reports.skippedLines() });
    });

    router.post("/api/owner/reports/resolve", noStore, sameOrigin, ownerOnly, (request, response) => {
      const body = request.body || {};
      if (body.resolution !== "dismissed") return response.status(400).json({ error: "unknown_resolution" });
      try {
        const resolved = reports.resolveGroup({ targetId: body.target_id, kind: body.kind, resolution: "dismissed" });
        response.json({ resolved });
      } catch (error) {
        if (error?.reason === "unknown_group") return response.status(404).json({ error: error.reason });
        refused(response, error);
      }
    });

    router.post("/api/place-reports", noStore, (request, response) => {
      const body = request.body || {};
      // A hidden field people never see; simple bots fill every field.
      if (typeof body.website === "string" && body.website.trim()) return response.status(202).json(RECEIVED);
      if (!reportLimiter.check(clientKey(request, identity)).allowed) return response.status(202).json(RECEIVED);
      try {
        reports.submit({ target: body.target, kind: body.kind, comment: body.comment, hours: body.hours });
      } catch (error) {
        return refused(response, error);
      }
      response.status(202).json(RECEIVED);
    });
  }

  return router;
}

module.exports = { createOwnerRoutes, ownerPagePolicy, SIGN_IN_MAX, REPORT_MAX };
