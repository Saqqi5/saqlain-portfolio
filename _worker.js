// Saqlyn portfolio (Cloudflare Workers Static Assets).
// The contact form posts to /api/lead on this same site. This Worker
// forwards it to the n8n leads webhook running on the Oracle VM.
//
// Why a proxy: the site is HTTPS, the n8n webhook is plain HTTP on the
// VM's public IP. A browser may NOT fetch an HTTP URL from an HTTPS page
// (mixed content is blocked), so the form would always fail. The Worker
// runs server-side on the same HTTPS origin and forwards the POST to n8n,
// so the browser only ever talks to this site.
//
// n8n webhook via Cloudflare Quick Tunnel (trycloudflare.com).
// Cloudflare's edge blocks direct fetch to the VM's raw IP:5678 (403),
// so n8n is reached through this tunnel URL instead. The tunnel is a
// `cloudflared tunnel --url http://localhost:5678` process on micro-1.
// NOTE: a Quick Tunnel URL is random and changes if cloudflared restarts
// — if the form ever stops working, check the current URL in
// /tmp/cloudflared-quick.log on micro-1 and update it here.
//
// Security hardening (2026-11-28, vibe-code security audit):
// - /api/lead has a per-IP rate limit (5 POSTs / 10 min). This is a
//   SOFT limit: it lives in Worker-isolate memory, so a flood spread
//   across many isolates can still partly get through. The strong
//   version is a Cloudflare dashboard Rate Limiting rule on /api/lead
//   (WAF > Rate limiting rules) — free tier includes it.
// - The honeypot field (_honey) is checked SERVER-SIDE here, not just
//   in the browser. Bots that POST directly to /api/lead used to bypass
//   the browser check entirely; now a filled honeypot is dropped
//   silently (fake {ok:true} so the bot cannot tell it was caught).
// - Required fields are validated here too (name >= 2 chars, valid
//   email, message >= 10 chars). Invalid submissions never reach n8n.
// - Bodies over 64 KB are rejected (the form is a few hundred bytes).
// - /api/diag was REMOVED (2026-11-28): it was a public endpoint that
//   exposed the VM/tunnel status to anyone. If the form ever stops
//   working, check the tunnel log on micro-1 instead:
//   /tmp/cloudflared-quick.log
// The webhook URL must live in a Cloudflare RUNTIME secret
// (N8N_WEBHOOK) so it is not visible in the public repo. NOTE
// (2026-12-30): a secret added under Settings > Build does NOT reach
// the live Worker (verified: form 502) — it must be under
// Settings > Variables and Secrets (runtime). The hardcoded fallback
// below stays until the runtime secret is confirmed working.
const N8N_WEBHOOK_FALLBACK = 'https://exit-boating-searched-grants.trycloudflare.com/webhook/saqlyn-lead';

// ---- Per-IP rate limit (soft, in-isolate memory) -------------------
const RATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const RATE_MAX = 5; // POSTs per IP per window
const rateHits = new Map(); // ip -> [timestamps]

function rateLimited(ip) {
  const now = Date.now();
  const hits = (rateHits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= RATE_MAX) {
    rateHits.set(ip, hits);
    return true;
  }
  hits.push(now);
  rateHits.set(ip, hits);
  // Keep the map small: drop entries older than the window.
  if (rateHits.size > 1000) {
    for (const [k, v] of rateHits) {
      if (v.length === 0 || now - v[v.length - 1] > RATE_WINDOW_MS) rateHits.delete(k);
    }
  }
  return false;
}

// ---- Form parsing (for validation only; raw body is forwarded) -----
// Returns { fields: Map, honeypotFilled: boolean }.
function parseFormFields(contentType, bytes) {
  const fields = new Map();
  const text = new TextDecoder().decode(bytes);
  if ((contentType || '').includes('application/x-www-form-urlencoded')) {
    for (const [k, v] of new URLSearchParams(text)) fields.set(k, v);
    return { fields, honeypotFilled: (fields.get('_honey') || '').trim() !== '' };
  }
  if ((contentType || '').includes('multipart/form-data')) {
    const m = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType);
    if (!m) return { fields, honeypotFilled: false };
    const boundary = '--' + (m[1] || m[2]).trim();
    for (const part of text.split(boundary)) {
      const headerEnd = part.indexOf('\r\n\r\n');
      if (headerEnd === -1) continue;
      const nameMatch = /name="([^"]+)"/.exec(part.slice(0, headerEnd));
      if (!nameMatch) continue;
      let value = part.slice(headerEnd + 4);
      // Strip the trailing CRLF that precedes the next boundary.
      if (value.endsWith('\r\n')) value = value.slice(0, -2);
      fields.set(nameMatch[1], value);
    }
    return { fields, honeypotFilled: (fields.get('_honey') || '').trim() !== '' };
  }
  return { fields, honeypotFilled: false };
}

function jsonResponse(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extraHeaders,
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/lead' && request.method === 'POST') {
      const ip =
        request.headers.get('cf-connecting-ip') ||
        (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() ||
        'unknown';
      if (rateLimited(ip)) {
        return jsonResponse(
          { ok: false, error: 'Too many submissions. Please try again in a few minutes.' },
          429,
          { 'Retry-After': '600' },
        );
      }

      const contentType = request.headers.get('Content-Type') || '';
      let raw;
      try {
        raw = await request.arrayBuffer();
      } catch {
        return jsonResponse({ ok: false, error: 'Could not read the submission.' }, 400);
      }
      if (raw.byteLength > 64 * 1024) {
        return jsonResponse({ ok: false, error: 'Submission too large.' }, 413);
      }

      // Server-side honeypot + field validation (before anything reaches n8n).
      const { fields, honeypotFilled } = parseFormFields(contentType, raw);
      if (honeypotFilled) {
        // Fake success: do not forward, do not tell the bot it was caught.
        return jsonResponse({ ok: true });
      }
      const name = (fields.get('Full Name') || '').trim();
      const email = (fields.get('Email Address') || '').trim();
      const message = (fields.get('Message') || '').trim();
      const service = (fields.get('Service Required') || '').trim();
      if (name.length < 2) {
        return jsonResponse({ ok: false, error: 'Please enter your full name.' }, 400);
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return jsonResponse({ ok: false, error: 'Please enter a valid email address.' }, 400);
      }
      if (!service) {
        return jsonResponse({ ok: false, error: 'Please choose a service.' }, 400);
      }
      if (message.length < 10) {
        return jsonResponse({ ok: false, error: 'Please write a short message (10+ characters).' }, 400);
      }

      try {
        const res = await fetch(env.N8N_WEBHOOK || N8N_WEBHOOK_FALLBACK, {
          method: 'POST',
          headers: { 'Content-Type': contentType || 'application/x-www-form-urlencoded' },
          body: raw,
          // n8n via the Quick Tunnel can be slow on a cold first hit
          // (tunnel + n8n wake-up); 8s was too tight and made the form
          // fail with a 502 even though n8n was fine. 25s still fits
          // inside the Worker's request limit.
          signal: AbortSignal.timeout(25000),
        });
        if (!res.ok) throw new Error('n8n webhook returned ' + res.status);
        return jsonResponse({ ok: true });
      } catch (err) {
        return jsonResponse(
          { ok: false, error: String(err && err.name ? err.name : err) },
          502,
        );
      }
    }

    // Stable APK URL for the Saqlyn Downloader app + download page.
    // The file itself lives as a GitHub Release asset (fixed tag
    // "downloader", fixed filename) because the APK is too large for
    // Workers static assets. The Worker STREAMS it through instead of
    // redirecting (2026-12-30, Saqlain's order) so visitors only ever
    // see portfolio.saqlyn.com, never github.com. Updating the app =
    // replace the release asset + bump /version.json. Nothing here
    // changes unless the hosting moves.
    if (url.pathname === '/download/SaqlynDownloader.apk') {
      try {
        const upstream = await fetch(
          'https://github.com/Saqqi5/saqlain-portfolio/releases/download/downloader/SaqlynDownloader.apk',
          { redirect: 'follow' },
        );
        if (!upstream.ok || !upstream.body) {
          return new Response('Download temporarily unavailable.', { status: 502 });
        }
        const headers = new Headers();
        headers.set('Content-Type', 'application/vnd.android.package-archive');
        headers.set('Content-Disposition', 'attachment; filename="SaqlynDownloader.apk"');
        const len = upstream.headers.get('content-length');
        if (len) headers.set('Content-Length', len);
        headers.set('Cache-Control', 'no-store');
        return new Response(upstream.body, { status: 200, headers });
      } catch {
        return new Response('Download temporarily unavailable.', { status: 502 });
      }
    }

    return env.ASSETS.fetch(request);
  },
};
