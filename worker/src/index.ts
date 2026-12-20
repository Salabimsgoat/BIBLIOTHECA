/**
 * Bibliotheca — Worker assinador do Cloudflare R2.
 *
 * O bucket R2 (PDFs e capas) é privado e a chave secreta nunca chega ao
 * navegador. Este Worker é a única ponte:
 *
 *   POST /sign-download  { path }                 -> URL GET assinada (30 min)
 *   POST /sign-upload    { path, contentType }    -> URL PUT assinada (15 min) [admin]
 *   POST /delete-object  { path }                 -> apaga o objeto          [admin]
 *   POST /import-cover   { url, path }            -> baixa imagem pública e
 *                                                    grava no R2             [admin]
 *
 * Toda rota exige o JWT do Supabase Auth (login Discord) no header
 * Authorization. O JWT é validado de verdade: assinatura conferida contra
 * o JWKS do projeto (ES256/RS256) ou, em projetos legados, HMAC com
 * SUPABASE_JWT_SECRET. Upload/delete/import exigem admin: o Discord ID do
 * token é conferido na tabela `admins` via REST do Supabase usando o
 * próprio JWT do usuário (a policy de leitura de admins permite; não é
 * preciso service_role aqui — se preferir, SUPABASE_SERVICE_ROLE_KEY pode
 * ser configurada como secret do Worker e passa a ser usada).
 *
 * CORS restrito às origens de ALLOWED_ORIGINS (site + localhost em dev).
 * Segredos só via `wrangler secret put` — nunca no repo. Ver docs/R2.md.
 */

export interface Env {
  BOOKS: R2Bucket;
  R2_ACCOUNT_ID: string;
  R2_BUCKET: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_JWT_SECRET?: string;
  ALLOWED_ORIGINS?: string;
}

interface R2Bucket {
  delete(key: string): Promise<void>;
  put(key: string, value: ArrayBuffer | Uint8Array, options?: {
    httpMetadata?: { contentType?: string };
  }): Promise<unknown>;
}

const DEFAULT_ORIGINS = [
  "https://salabimsgoat.github.io",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];

const DOWNLOAD_TTL_SECONDS = 30 * 60;
const UPLOAD_TTL_SECONDS = 15 * 60;
const MAX_COVER_BYTES = 5 * 1024 * 1024;

/* ---------------- utilidades puras (testáveis) ---------------- */

export function allowedOrigins(env: Partial<Env>): string[] {
  const raw = env.ALLOWED_ORIGINS?.trim();
  return raw ? raw.split(",").map((o) => o.trim()).filter(Boolean) : DEFAULT_ORIGINS;
}

export function corsHeaders(origin: string | null, env: Partial<Env>): Record<string, string> {
  if (!origin || !allowedOrigins(env).includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

/** Só chaves do acervo: pdfs/*.pdf e covers/*.(jpg|jpeg|png|webp). */
export function isValidObjectPath(path: unknown): path is string {
  return typeof path === "string" &&
    /^(pdfs\/[A-Za-z0-9._-]+\.pdf|covers\/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp))$/i.test(path) &&
    !path.includes("..");
}

export function isValidContentType(path: string, contentType: unknown): contentType is string {
  if (typeof contentType !== "string") return false;
  if (path.startsWith("pdfs/")) return contentType === "application/pdf";
  return ["image/jpeg", "image/png", "image/webp"].includes(contentType);
}

/** Proteção SSRF: só http/https público, sem IPs privados/metadata. */
export function isPublicHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || host === "metadata.google.internal") {
    return false;
  }
  // IPv4 literal: bloqueia faixas privadas/reservadas/metadata.
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false; // link-local + metadata 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
    return true;
  }
  // IPv6 literal: só aceita global unicast simples (sem loopback/ULA/link-local).
  if (host.includes(":")) {
    const h = host.replace(/^\[|\]$/g, "");
    if (h === "::1" || h.startsWith("fe8") || h.startsWith("fe9") ||
        h.startsWith("fea") || h.startsWith("feb") ||
        h.startsWith("fc") || h.startsWith("fd") || h.startsWith("::ffff:")) {
      return false;
    }
    return /^[0-9a-f:]+$/i.test(h);
  }
  return host.includes(".");
}

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const json = atob(parts[1]!.replace(/-/g, "+").replace(/_/g, "/"));
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function discordIdFromClaims(claims: Record<string, unknown>): string | null {
  const meta = (claims.user_metadata ?? {}) as Record<string, unknown>;
  for (const key of ["provider_id", "sub"]) {
    const value = meta[key];
    if (typeof value === "string" && /^\d{5,}$/.test(value)) return value;
  }
  return null;
}

/* ---------------- assinatura SigV4 (URLs pré-assinadas do R2/S3) ---------------- */

const encoder = new TextEncoder();

async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(data));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function presignR2Url(
  env: Env,
  method: "GET" | "PUT",
  key: string,
  expiresSeconds: number,
  now = new Date(),
): Promise<string> {
  const host = `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  const region = "auto";
  const service = "s3";
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const canonicalUri = `/${env.R2_BUCKET}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const params = new URLSearchParams({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${env.R2_ACCESS_KEY_ID}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresSeconds),
    "X-Amz-SignedHeaders": "host",
  });
  const canonicalRequest = [
    method,
    canonicalUri,
    params.toString(),
    `host:${host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");
  let signingKey = await hmac(encoder.encode(`AWS4${env.R2_SECRET_ACCESS_KEY}`), dateStamp);
  signingKey = await hmac(signingKey, region);
  signingKey = await hmac(signingKey, service);
  signingKey = await hmac(signingKey, "aws4_request");
  const signature = toHex(await hmac(signingKey, stringToSign));
  params.set("X-Amz-Signature", signature);
  return `https://${host}${canonicalUri}?${params.toString()}`;
}

/* ---------------- validação do JWT do Supabase ---------------- */

interface Jwk { kid?: string; kty?: string; crv?: string; x?: string; y?: string; n?: string; e?: string; alg?: string }
let jwksCache: { at: number; keys: Jwk[] } | null = null;

async function fetchJwks(supabaseUrl: string): Promise<Jwk[]> {
  if (jwksCache && Date.now() - jwksCache.at < 10 * 60 * 1000) return jwksCache.keys;
  const res = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/.well-known/jwks.json`);
  if (!res.ok) throw new Error("JWKS indisponível");
  const data = (await res.json()) as { keys?: Jwk[] };
  jwksCache = { at: Date.now(), keys: data.keys ?? [] };
  return jwksCache.keys;
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export async function verifySupabaseJwt(
  token: string,
  env: Env,
): Promise<Record<string, unknown> | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0]!)));
    claims = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1]!)));
  } catch {
    return null;
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof claims.exp === "number" && claims.exp < nowSeconds) return null;
  const expectedIssuer = `${env.SUPABASE_URL.replace(/\/+$/, "")}/auth/v1`;
  if (claims.iss !== expectedIssuer) return null;
  if (claims.aud !== "authenticated") return null;

  const signed = encoder.encode(`${parts[0]}.${parts[1]}`);
  const signature = base64UrlToBytes(parts[2]!);
  const alg = header.alg;

  try {
    if (alg === "HS256") {
      if (!env.SUPABASE_JWT_SECRET) return null;
      const key = await crypto.subtle.importKey(
        "raw", encoder.encode(env.SUPABASE_JWT_SECRET),
        { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
      );
      const ok = await crypto.subtle.verify("HMAC", key, signature as BufferSource, signed);
      return ok ? claims : null;
    }
    if (alg === "ES256" || alg === "RS256") {
      const keys = await fetchJwks(env.SUPABASE_URL);
      const jwk = keys.find((k) => k.kid === header.kid) ?? keys[0];
      if (!jwk) return null;
      const algorithm = alg === "ES256"
        ? { name: "ECDSA", namedCurve: "P-256" }
        : { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
      const key = await crypto.subtle.importKey(
        "jwk", jwk as JsonWebKey, algorithm, false, ["verify"],
      );
      const verifyAlg = alg === "ES256"
        ? { name: "ECDSA", hash: "SHA-256" }
        : { name: "RSASSA-PKCS1-v1_5" };
      const ok = await crypto.subtle.verify(
        verifyAlg, key, signature as BufferSource, signed,
      );
      return ok ? claims : null;
    }
  } catch {
    return null;
  }
  return null;
}

async function isAdmin(env: Env, token: string, discordId: string | null): Promise<boolean> {
  if (!discordId) return false;
  const base = env.SUPABASE_URL.replace(/\/+$/, "");
  const apiKey = env.SUPABASE_SERVICE_ROLE_KEY ?? env.SUPABASE_ANON_KEY;
  const bearer = env.SUPABASE_SERVICE_ROLE_KEY ?? token;
  const res = await fetch(
    `${base}/rest/v1/admins?select=discord_id&discord_id=eq.${encodeURIComponent(discordId)}&limit=1`,
    { headers: { apikey: apiKey, Authorization: `Bearer ${bearer}` } },
  );
  if (!res.ok) return false;
  const rows = (await res.json().catch(() => [])) as unknown[];
  return Array.isArray(rows) && rows.length > 0;
}

/* ---------------- importação de capa da internet (anti-SSRF) ---------------- */

async function importCover(env: Env, rawUrl: string, path: string): Promise<void> {
  let current = rawUrl;
  for (let hop = 0; hop <= 3; hop++) {
    if (!isPublicHttpUrl(current)) {
      throw new Error("URL de capa recusada: só http/https público, sem endereço privado.");
    }
    const res = await fetch(current, { redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new Error("Redirecionamento sem destino na URL da capa.");
      current = new URL(location, current).toString();
      continue;
    }
    if (!res.ok) throw new Error(`Não consegui baixar a capa (HTTP ${res.status}).`);
    const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim();
    if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
      throw new Error(`A URL não devolveu uma imagem suportada (${contentType || "sem tipo"}).`);
    }
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > MAX_COVER_BYTES) throw new Error("Capa maior que 5 MB.");
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_COVER_BYTES) {
      throw new Error("Capa vazia ou maior que 5 MB.");
    }
    await env.BOOKS.put(path, bytes, { httpMetadata: { contentType } });
    return;
  }
  throw new Error("Redirecionamentos demais na URL da capa.");
}

/* ---------------- handler ---------------- */

function json(
  status: number,
  body: Record<string, unknown>,
  cors: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...cors },
  });
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get("Origin");
  const cors = corsHeaders(origin, env);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: Object.keys(cors).length ? 204 : 403, headers: cors });
  }
  if (origin && !Object.keys(cors).length) {
    return json(403, { error: "Origem não permitida." }, {});
  }
  if (request.method !== "POST") {
    return json(405, { error: "Método não permitido. Use POST." }, cors);
  }

  const routes = ["/sign-download", "/sign-upload", "/delete-object", "/import-cover"];
  const { pathname } = new URL(request.url);
  if (!routes.includes(pathname)) {
    return json(404, { error: "Rota desconhecida." }, cors);
  }

  const auth = request.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return json(401, { error: "Entre com o Discord para continuar." }, cors);
  const claims = await verifySupabaseJwt(token, env);
  if (!claims) return json(401, { error: "Sessão inválida ou expirada. Entre de novo." }, cors);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json(400, { error: "Corpo JSON inválido." }, cors);
  }

  const path = body.path;
  if (!isValidObjectPath(path)) {
    return json(400, { error: "Caminho de objeto inválido." }, cors);
  }

  const adminOnly = pathname !== "/sign-download";
  if (adminOnly) {
    const admin = await isAdmin(env, token, discordIdFromClaims(claims));
    if (!admin) {
      return json(403, { error: "Só o bibliotecário (admin) pode fazer isso." }, cors);
    }
  }

  try {
    switch (pathname) {
      case "/sign-download": {
        const url = await presignR2Url(env, "GET", path, DOWNLOAD_TTL_SECONDS);
        return json(200, { url, expiresIn: DOWNLOAD_TTL_SECONDS }, cors);
      }
      case "/sign-upload": {
        if (!isValidContentType(path, body.contentType)) {
          return json(400, { error: "Tipo de arquivo não permitido para este caminho." }, cors);
        }
        const url = await presignR2Url(env, "PUT", path, UPLOAD_TTL_SECONDS);
        return json(200, { url, expiresIn: UPLOAD_TTL_SECONDS }, cors);
      }
      case "/delete-object": {
        await env.BOOKS.delete(path);
        return json(200, { ok: true }, cors);
      }
      case "/import-cover": {
        if (!path.startsWith("covers/")) {
          return json(400, { error: "Importação só para capas (covers/*)." }, cors);
        }
        await importCover(env, String(body.url ?? ""), path);
        return json(200, { ok: true, path }, cors);
      }
      default:
        return json(404, { error: "Rota desconhecida." }, cors);
    }
  } catch (error) {
    return json(502, {
      error: error instanceof Error ? error.message : "Erro no Worker.",
    }, cors);
  }
}

export default {
  fetch: (request: Request, env: Env) => handleRequest(request, env),
};
