/**
 * OM TRADERS — Quicko GSP integration scaffold
 *
 * Deploy as a Cloudflare Worker. This intentionally does not call Quicko yet:
 * Quicko's approved ASP onboarding must provide the current API specification,
 * authentication scheme, sandbox base URL and credentials first.
 *
 * Configure allowed origins with ALLOWED_ORIGINS (comma-separated).
 * Never expose GSP credentials to the browser or commit them to Git.
 */

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
  });

function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin") || "";
  const configured = (env.ALLOWED_ORIGINS || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  return configured.includes(origin) ? origin : "";
}

function corsHeaders(request, env) {
  const origin = allowedOrigin(request, env);
  return {
    ...(origin ? { "access-control-allow-origin": origin, "vary": "Origin" } : {}),
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "Content-Type, Authorization",
    "access-control-max-age": "86400"
  };
}

function credentialsPresent(env) {
  // Names are placeholders until Quicko confirms its approved credential model.
  return Boolean(env.QUICKO_GSP_BASE_URL && env.QUICKO_GSP_CLIENT_ID &&
    env.QUICKO_GSP_CLIENT_SECRET);
}

export default {
  async fetch(request, env) {
    const headers = corsHeaders(request, env);
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ status: "OM TRADERS GST integration worker ready" }, 200, headers);
    }

    if (url.pathname === "/api/gsp/status" && request.method === "GET") {
      return json({
        provider: "Quicko GSP",
        integration: "scaffold",
        credentialsConfigured: credentialsPresent(env),
        apiEnabled: false,
        message: "Quicko ASP onboarding and approved API specification are required before sandbox calls can be enabled."
      }, 200, headers);
    }

    if (url.pathname.startsWith("/api/gsp/")) {
      return json({
        error: "GSP_API_NOT_CONFIGURED",
        message: "No GST data was sent. Complete Quicko ASP onboarding and implement the approved API contract before enabling this route."
      }, 503, headers);
    }

    return json({ error: "NOT_FOUND" }, 404, headers);
  }
};
