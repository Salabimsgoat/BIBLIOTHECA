/**
 * Bibliotheca × Supabase Storage — PDFs e capas no bucket privado "books".
 *
 * É o armazenamento atual do acervo (1 GB grátis no plano Free). O bucket
 * é privado: leitura só com signed URL curta após login Discord, e escrita
 * só para admin — quem barra é o RLS em storage.objects (supabase/storage.sql),
 * não a tela. Nenhuma chave secreta chega ao navegador: só URL + anon key
 * públicas e o JWT da sessão.
 *
 * (Cloudflare R2 + Worker em worker/ ficou como legado/opcional para uma
 * migração futura de armazenamento maior — fora do caminho do site.)
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const BOOKS_BUCKET = "books";

const SUPABASE_URL = (import.meta.env?.VITE_SUPABASE_URL as string | undefined)
  ?.trim().replace(/\/+$/, "");
const SUPABASE_ANON_KEY = (import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

const MAX_COVER_BYTES = 5 * 1024 * 1024;

/**
 * Upload direto ao Storage com progresso real (XHR sobre a API REST do
 * Storage; o supabase-js não expõe progresso). A policy de insert em
 * storage.objects exige admin — recusa vira erro claro aqui.
 */
export async function uploadToStorage(
  supabase: SupabaseClient,
  path: string,
  body: Blob,
  contentType: string,
  onProgress?: (percent: number) => void,
): Promise<void> {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw new Error("Supabase não configurado neste build. Ver docs/SUPABASE.md.");
  }
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Sessão expirada. Entre de novo com o Discord.");
  const url = `${SUPABASE_URL}/storage/v1/object/${BOOKS_BUCKET}/${path}`;
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.setRequestHeader("apikey", SUPABASE_ANON_KEY);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.setRequestHeader("x-upsert", "true");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let detail = "";
      try {
        const payload = JSON.parse(xhr.responseText) as { message?: string; error?: string };
        detail = payload.message ?? payload.error ?? "";
      } catch { /* corpo não-JSON */ }
      if (xhr.status === 400 && /bucket not found/i.test(detail)) {
        return reject(new Error(
          "Bucket \"books\" ainda não existe no Supabase Storage. Rode " +
          "supabase/storage.sql no SQL Editor (docs/SUPABASE.md) e tente de novo.",
        ));
      }
      if (xhr.status === 401 || xhr.status === 403) {
        return reject(new Error(
          `Upload recusado pelo Storage (${xhr.status})${detail ? `: ${detail}` : ""}. ` +
          "Confira se o seu Discord ID está na tabela admins e se as policies " +
          "de supabase/storage.sql foram rodadas.",
        ));
      }
      reject(new Error(`Upload falhou (${xhr.status})${detail ? `: ${detail}` : ""}. Tente de novo.`));
    };
    xhr.onerror = () => reject(new Error("Falha de rede no upload para o Supabase Storage. Tente de novo."));
    xhr.send(body);
  });
}

/** Signed URL curta de leitura (PDF ou capa). Exige login (policy select). */
export async function signedStorageUrl(
  supabase: SupabaseClient,
  path: string,
  expiresInSeconds = 1800,
): Promise<string> {
  const { data, error } = await supabase.storage
    .from(BOOKS_BUCKET)
    .createSignedUrl(path, expiresInSeconds);
  if (error || !data?.signedUrl) {
    throw new Error(
      `Não consegui gerar o link de leitura: ${error?.message ?? "sem URL"}. ` +
      "Confira se o bucket \"books\" e as policies (supabase/storage.sql) existem.",
    );
  }
  return data.signedUrl;
}

/** Signed URLs de várias capas de uma vez; falhas individuais são ignoradas. */
export async function signedStorageUrls(
  supabase: SupabaseClient,
  paths: string[],
  expiresInSeconds = 1800,
): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  if (!paths.length) return urls;
  const { data, error } = await supabase.storage
    .from(BOOKS_BUCKET)
    .createSignedUrls(paths, expiresInSeconds);
  if (error || !data) return urls;
  for (const item of data) {
    if (item.path && item.signedUrl && !item.error) urls.set(item.path, item.signedUrl);
  }
  return urls;
}

/** Apaga objetos do bucket. Exige admin (policy delete). */
export async function deleteFromStorage(
  supabase: SupabaseClient,
  paths: string[],
): Promise<void> {
  if (!paths.length) return;
  const { error } = await supabase.storage.from(BOOKS_BUCKET).remove(paths);
  if (error) {
    throw new Error(
      `Não consegui apagar do Storage: ${error.message}. ` +
      "Confira se o seu Discord ID está na tabela admins.",
    );
  }
}

/**
 * Valida a URL de uma capa da internet antes de buscar. Puro e testável.
 * Só http/https público — sem localhost/IP privado/metadata (o navegador
 * já limita bastante, mas a checagem evita pedir endereço interno).
 */
export function validateRemoteCoverUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("URL da capa inválida.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("A capa da internet precisa ser um link http/https.");
  }
  const host = url.hostname.toLowerCase();
  const privateHost =
    host === "localhost" || host.endsWith(".local") || host === "::1" ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host) ||
    host === "metadata.google.internal";
  if (privateHost) throw new Error("Esse endereço de capa não é público.");
  return url;
}

/**
 * Baixa a capa da internet pelo navegador para importar ao bucket (sem
 * hotlink). Se o site de origem bloquear CORS, o erro diz para enviar a
 * imagem do computador — nada é fingido.
 */
export async function fetchRemoteCover(rawUrl: string): Promise<Blob> {
  const url = validateRemoteCoverUrl(rawUrl);
  let res: Response;
  try {
    res = await fetch(url.toString(), { mode: "cors", credentials: "omit" });
  } catch {
    throw new Error(
      "O site da capa não permitiu baixar a imagem pelo navegador (CORS). " +
      "Baixe a imagem e use \"enviar imagem do computador\", ou escolha outra capa.",
    );
  }
  if (!res.ok) throw new Error(`A capa da internet respondeu ${res.status}. Escolha outra capa.`);
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!type.startsWith("image/")) {
    throw new Error("O link escolhido não é uma imagem. Escolha outra capa ou envie a imagem.");
  }
  const blob = await res.blob();
  if (blob.size > MAX_COVER_BYTES) {
    throw new Error("A capa da internet passa de 5 MB. Escolha uma imagem menor.");
  }
  return blob.type ? blob : new Blob([blob], { type });
}
