/**
 * Bibliotheca × Cloudflare R2 (PDFs e capas) via Worker assinador.
 *
 * O bucket R2 é privado e a chave secreta nunca chega ao navegador: o
 * Worker (pasta worker/) valida o JWT do Supabase, confere admin para
 * upload/delete e devolve URLs assinadas de curta duração. O upload vai
 * direto do navegador para o R2 (PUT assinado, com progresso) e a leitura
 * usa GET assinado. Sem VITE_R2_WORKER_URL, `r2Configured` é false e a UI
 * mostra configuração pendente — nenhum upload é fingido.
 */
import { getSupabase } from "./supabase";

const WORKER_URL = (import.meta.env?.VITE_R2_WORKER_URL as string | undefined)
  ?.trim().replace(/\/+$/, "");

export const r2Configured = Boolean(WORKER_URL);

export const R2_PENDING_MESSAGE =
  "Armazenamento (Cloudflare R2) ainda não conectado: falta o Worker " +
  "assinador (VITE_R2_WORKER_URL). Passo a passo em docs/R2.md.";

async function workerFetch(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!WORKER_URL) throw new Error(R2_PENDING_MESSAGE);
  const { data } = await getSupabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Sessão expirada. Entre de novo com o Discord.");
  const res = await fetch(`${WORKER_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const detail = typeof payload.error === "string" ? payload.error : `Worker respondeu ${res.status}.`;
    throw new Error(
      res.status === 403
        ? `Recusado pelo Worker (403): ${detail} Confira se o seu Discord ID está na tabela admins.`
        : detail,
    );
  }
  return payload;
}

/** URL assinada de leitura (GET) para um objeto do R2. Exige login. */
export async function signedReadUrl(path: string): Promise<string> {
  const payload = await workerFetch("/sign-download", { path });
  if (typeof payload.url !== "string") throw new Error("Worker não devolveu URL de leitura.");
  return payload.url;
}

/** URL assinada de upload (PUT direto ao R2). Exige admin. */
export async function signedUploadUrl(path: string, contentType: string): Promise<string> {
  const payload = await workerFetch("/sign-upload", { path, contentType });
  if (typeof payload.url !== "string") throw new Error("Worker não devolveu URL de upload.");
  return payload.url;
}

/** Apaga um objeto do R2 (via Worker). Exige admin. */
export async function deleteObject(path: string): Promise<void> {
  await workerFetch("/delete-object", { path });
}

/** PUT direto ao R2 com progresso real (XHR). */
export async function putToR2(
  path: string,
  body: Blob,
  contentType: string,
  onProgress?: (percent: number) => void,
): Promise<void> {
  const url = await signedUploadUrl(path, contentType);
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(
        `Upload para o R2 falhou (${xhr.status}). Confira o CORS do bucket ` +
        "(docs/R2.md) e tente de novo.",
      ));
    };
    xhr.onerror = () => reject(new Error(
      "Falha de rede/CORS no upload para o R2. Confira o CORS do bucket (docs/R2.md).",
    ));
    xhr.send(body);
  });
}

/** Importa uma capa da internet para o R2 via Worker (anti-SSRF). Admin. */
export async function importCoverToR2(url: string, path: string): Promise<void> {
  await workerFetch("/import-cover", { url, path });
}
