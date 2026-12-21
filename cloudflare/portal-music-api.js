/**
 * Portal Music API — Cloudflare Worker
 * DBByte S3-compatible presigned URLs + Firebase ID-token verification.
 *
 * Required Worker Secrets:
 *   DBBYTE_ACCESS_KEY_ID
 *   DBBYTE_API_KEY   (used as the S3 secret access key)
 *
 * Optional plain variables:
 *   FIREBASE_PROJECT_ID = yoshi132-sc  (falls back to yoshi132-sc)
 *   ADMIN_UIDS = <uid>,<uid>           (comma-separated; these users may
 *                                       delete other users' audio objects)
 *
 * Bucket: portal-music
 * Site origin: https://yoshi132-gs.github.io
 */

const SITE_ORIGIN = "https://yoshi132-gs.github.io";
const DBBYTE_ENDPOINT = "https://s3.dbbyte.com";
const DBBYTE_BUCKET = "portal-music";
// DBByte's S3-compatible API expects region "auto".
// Verify presigned PUT/GET/DELETE against a test object before deploying.
const AWS_REGION = "auto";
const URL_TTL_SECONDS = 900;
const MAX_OBJECT_BYTES = 100 * 1024 * 1024;
const ALLOWED_AUDIO = {
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/opus": "opus"
};

let cachedJwks = null;
let cachedJwksUntil = 0;

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin === SITE_ORIGIN ? SITE_ORIGIN : "null",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function json(data, status = 200, origin = SITE_ORIGIN) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function b64urlToBytes(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return bytesToHex(await crypto.subtle.digest("SHA-256", bytes));
}

async function hmac(key, value) {
  const cryptoKey = await crypto.subtle.importKey(
    "raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(value)));
}

async function getFirebaseJwks(forceRefresh = false) {
  if (!forceRefresh && cachedJwks && Date.now() < cachedJwksUntil) return cachedJwks;
  const response = await fetch(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
  );
  if (!response.ok) throw new Error("FIREBASE_CERT_FETCH_FAILED");
  const data = await response.json();
  cachedJwks = data.keys || [];
  cachedJwksUntil = Date.now() + 50 * 60 * 1000;
  return cachedJwks;
}

async function verifyFirebaseToken(request, projectId) {
  const authHeader = request.headers.get("Authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new Error("AUTH_REQUIRED");

  const parts = match[1].split(".");
  if (parts.length !== 3) throw new Error("INVALID_TOKEN");

  let header, claims;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  } catch {
    throw new Error("INVALID_TOKEN");
  }
  if (header.alg !== "RS256" || !header.kid) throw new Error("INVALID_TOKEN");

  const now = Math.floor(Date.now() / 1000);
  if (claims.aud !== projectId ||
      claims.iss !== `https://securetoken.google.com/${projectId}` ||
      typeof claims.sub !== "string" || !claims.sub ||
      claims.sub.length > 128 ||
      typeof claims.exp !== "number" || claims.exp <= now ||
      typeof claims.iat !== "number" || claims.iat > now + 60) {
    throw new Error("INVALID_TOKEN");
  }

  let keys = await getFirebaseJwks();
  let jwk = keys.find(key => key.kid === header.kid);
  if (!jwk) {
    // Key rotation: refresh the JWKS once and retry before rejecting.
    keys = await getFirebaseJwks(true);
    jwk = keys.find(key => key.kid === header.kid);
  }
  if (!jwk) throw new Error("INVALID_TOKEN");

  const publicKey = await crypto.subtle.importKey(
    "jwk", jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false, ["verify"]
  );
  let signature;
  try {
    signature = b64urlToBytes(parts[2]);
  } catch {
    throw new Error("INVALID_TOKEN");
  }
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    signature,
    new TextEncoder().encode(parts[0] + "." + parts[1])
  );
  if (!valid) throw new Error("INVALID_TOKEN");
  return { uid: claims.sub };
}

function awsEncode(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, c =>
    "%" + c.charCodeAt(0).toString(16).toUpperCase()
  );
}

function amzTimestamp(date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

async function createPresignedUrl(method, objectKey, env, expires = URL_TTL_SECONDS) {
  const accessKeyId = env.DBBYTE_ACCESS_KEY_ID;
  const secretAccessKey = env.DBBYTE_API_KEY;
  if (!accessKeyId || !secretAccessKey) throw new Error("DBBYTE_SECRETS_MISSING");

  const now = new Date();
  const amzDate = amzTimestamp(now);
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${AWS_REGION}/s3/aws4_request`;
  const credential = `${accessKeyId}/${scope}`;
  const encodedKey = objectKey.split("/").map(awsEncode).join("/");
  const canonicalUri = `/${DBBYTE_BUCKET}/${encodedKey}`;

  const query = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", credential],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expires)],
    ["X-Amz-SignedHeaders", "host"]
  ].map(([k, v]) => [awsEncode(k), awsEncode(v)])
   .sort((a, b) => a[0].localeCompare(b[0]))
   .map(([k, v]) => `${k}=${v}`)
   .join("&");

  const canonicalRequest = [
    method,
    canonicalUri,
    query,
    "host:s3.dbbyte.com\n",
    "host",
    "UNSIGNED-PAYLOAD"
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    await sha256Hex(canonicalRequest)
  ].join("\n");

  const kDate = await hmac(new TextEncoder().encode("AWS4" + secretAccessKey), dateStamp);
  const kRegion = await hmac(kDate, AWS_REGION);
  const kService = await hmac(kRegion, "s3");
  const kSigning = await hmac(kService, "aws4_request");
  const signature = bytesToHex(await hmac(kSigning, stringToSign));

  return `${DBBYTE_ENDPOINT}${canonicalUri}?${query}&X-Amz-Signature=${signature}`;
}

function safeFilename(name) {
  const base = String(name || "audio").split(/[\\/]/).pop();
  return base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-80) || "audio";
}

async function handle(request, env) {
  const origin = request.headers.get("Origin") || "";
  const url = new URL(request.url);

  // Public health check: safe to open directly in a browser.
  if (request.method === "GET" && url.pathname === "/health") {
    return Response.json({ ok: true, service: "portal-music-api" }, {
      headers: { "Cache-Control": "no-store" }
    });
  }

  if (origin !== SITE_ORIGIN) return json({ error: "ORIGIN_NOT_ALLOWED" }, 403, origin);
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }

  let user;
  try {
    user = await verifyFirebaseToken(request, env.FIREBASE_PROJECT_ID || "yoshi132-sc");
  } catch (error) {
    // Return fixed error codes only; never echo exception messages.
    const known = ["AUTH_REQUIRED", "INVALID_TOKEN", "FIREBASE_CERT_FETCH_FAILED"];
    const errorCode = known.includes(error.message) ? error.message : "AUTH_FAILED";
    return json({ error: errorCode }, errorCode === "AUTH_REQUIRED" ? 401 : 403, origin);
  }

  if (request.method === "POST" && url.pathname === "/api/upload-url") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "INVALID_JSON" }, 400, origin); }
    const mimeType = String(body.contentType || "").toLowerCase();
    const extension = ALLOWED_AUDIO[mimeType];
    const size = Number(body.size);
    if (!extension || !Number.isFinite(size) || size <= 0 || size > MAX_OBJECT_BYTES) {
      return json({ error: "UNSUPPORTED_FILE_OR_SIZE" }, 400, origin);
    }
    const originalName = safeFilename(body.name);
    const key = `tracks/${user.uid}/${crypto.randomUUID()}-${originalName.replace(/\.[^.]+$/, "")}.${extension}`;
    try {
      const uploadUrl = await createPresignedUrl("PUT", key, env);
      return json({
        uploadUrl,
        key,
        method: "PUT",
        headers: { "Content-Type": mimeType },
        expiresIn: URL_TTL_SECONDS,
        maxBytes: MAX_OBJECT_BYTES
      }, 200, origin);
    } catch (error) {
      return json({ error: error.message === "DBBYTE_SECRETS_MISSING" ? error.message : "SIGNING_FAILED" }, 500, origin);
    }
  }

  if (request.method === "POST" && url.pathname === "/api/download-url") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "INVALID_JSON" }, 400, origin); }
    const key = String(body.key || "");
    if (!/^tracks\/[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9._-]{1,180}$/.test(key)) {
      return json({ error: "INVALID_KEY" }, 400, origin);
    }
    try {
      const downloadUrl = await createPresignedUrl("GET", key, env);
      return json({ downloadUrl, expiresIn: URL_TTL_SECONDS }, 200, origin);
    } catch (error) {
      return json({ error: error.message === "DBBYTE_SECRETS_MISSING" ? error.message : "SIGNING_FAILED" }, 500, origin);
    }
  }

  if (request.method === "POST" && url.pathname === "/api/delete") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "INVALID_JSON" }, 400, origin); }
    const key = String(body.key || "");
    const ownerPrefix = `tracks/${user.uid}/`;
    const adminUids = String(env.ADMIN_UIDS || "")
      .split(",").map(value => value.trim()).filter(Boolean);
    const isAdmin = adminUids.includes(user.uid);
    const keyIsValid = /^tracks\/[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9._-]{1,180}$/.test(key);
    if (!keyIsValid || (!key.startsWith(ownerPrefix) && !isAdmin)) {
      return json({ error: "NOT_OWNER_OR_INVALID_KEY" }, 403, origin);
    }
    try {
      const deleteUrl = await createPresignedUrl("DELETE", key, env);
      return json({ deleteUrl, method: "DELETE", expiresIn: URL_TTL_SECONDS }, 200, origin);
    } catch (error) {
      return json({ error: error.message === "DBBYTE_SECRETS_MISSING" ? error.message : "SIGNING_FAILED" }, 500, origin);
    }
  }

  return json({ error: "NOT_FOUND" }, 404, origin);
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (error) {
      return json({ error: "INTERNAL_ERROR" }, 500, request.headers.get("Origin") || "");
    }
  }
};
