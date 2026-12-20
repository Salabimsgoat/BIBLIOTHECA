/**
 * Capas de livro: padrão é a capa extraída do próprio PDF; a alternativa
 * é buscar na internet (Open Library Covers e Google Books, fontes
 * públicas sem chave), colar URL ou enviar imagem do computador. A imagem
 * escolhida é sempre IMPORTADA para o Supabase Storage pelo navegador
 * (tipo/tamanho validados; CORS bloqueado vira erro claro pedindo enviar
 * a imagem) — nunca hotlink, para a capa não quebrar depois.
 */

export type CoverChoice =
  | { kind: "extracted"; dataUrl: string }
  | { kind: "remote"; url: string }
  | { kind: "file"; blob: Blob; previewUrl: string }
  | { kind: "none" };

export interface CoverCandidate {
  url: string;
  thumbUrl: string;
  source: "Open Library" | "Google Books";
  label: string;
}

interface OpenLibraryDoc {
  title?: string;
  author_name?: string[];
  cover_i?: number;
}

interface GoogleBooksVolume {
  volumeInfo?: {
    title?: string;
    authors?: string[];
    imageLinks?: { thumbnail?: string; smallThumbnail?: string };
  };
}

/** Falha de uma fonte de capas, com o status HTTP quando houver. */
export class CoverSearchError extends Error {
  constructor(
    readonly source: CoverCandidate["source"],
    readonly status: number | null,
  ) {
    super(status ? `${source} respondeu ${status}.` : `${source} não respondeu.`);
    this.name = "CoverSearchError";
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GET com um retry curto em 429 (rate limit, comum no Google Books sem
 * chave) e 5xx transitório. Respeita Retry-After até 2s; senão ~800ms.
 */
async function fetchSource(
  source: CoverCandidate["source"], url: string,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url);
    } catch {
      throw new CoverSearchError(source, null);
    }
    if (res.ok) return res;
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= 1) throw new CoverSearchError(source, res.status);
    const retryAfter = Number(res.headers.get("retry-after"));
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 2000)
      : 800);
  }
}

export async function searchOpenLibraryCovers(
  title: string, author: string,
): Promise<CoverCandidate[]> {
  const params = new URLSearchParams({
    title, limit: "12", fields: "title,author_name,cover_i",
  });
  if (author.trim()) params.set("author", author.trim());
  const res = await fetchSource("Open Library", `https://openlibrary.org/search.json?${params}`);
  const data = (await res.json()) as { docs?: OpenLibraryDoc[] };
  return (data.docs ?? [])
    .filter((doc) => typeof doc.cover_i === "number")
    .map((doc) => ({
      url: `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`,
      thumbUrl: `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`,
      source: "Open Library" as const,
      label: [doc.title, doc.author_name?.[0]].filter(Boolean).join(" — "),
    }));
}

export async function searchGoogleBooksCovers(
  title: string, author: string,
): Promise<CoverCandidate[]> {
  const q = [`intitle:${title}`, author.trim() ? `inauthor:${author.trim()}` : ""]
    .filter(Boolean).join(" ");
  const params = new URLSearchParams({ q, maxResults: "12", printType: "books" });
  const res = await fetchSource("Google Books", `https://www.googleapis.com/books/v1/volumes?${params}`);
  const data = (await res.json()) as { items?: GoogleBooksVolume[] };
  const out: CoverCandidate[] = [];
  for (const item of data.items ?? []) {
    const link = item.volumeInfo?.imageLinks?.thumbnail
      ?? item.volumeInfo?.imageLinks?.smallThumbnail;
    if (!link) continue;
    const url = link.replace(/^http:/, "https:").replace(/&edge=curl/, "");
    out.push({
      url,
      thumbUrl: url,
      source: "Google Books",
      label: [item.volumeInfo?.title, item.volumeInfo?.authors?.[0]]
        .filter(Boolean).join(" — "),
    });
  }
  return out;
}

export interface CoverSearchResult {
  candidates: CoverCandidate[];
  /** Só quando TODAS as fontes falham — aí sim é erro para mostrar. */
  errors: string[];
  /**
   * Falha parcial (ex.: Google Books 429 com Open Library ok): aviso
   * discreto, sem assustar — os resultados da outra fonte estão aí.
   */
  notices: string[];
}

function partialNotice(failure: CoverSearchError, okSource: string): string {
  return failure.status === 429
    ? `${failure.source} limitou as buscas agora; mostrando resultados da ${okSource}.`
    : `${failure.source} não respondeu agora; mostrando resultados da ${okSource}.`;
}

/** Busca nas duas fontes; uma falhar não derruba a outra. */
export async function searchCovers(
  title: string, author: string,
): Promise<CoverSearchResult> {
  const sources = ["Open Library", "Google Books"] as const;
  const results = await Promise.allSettled([
    searchOpenLibraryCovers(title, author),
    searchGoogleBooksCovers(title, author),
  ]);
  const candidates: CoverCandidate[] = [];
  const failures: CoverSearchError[] = [];
  const seen = new Set<string>();
  let okSource: string | null = null;
  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      okSource = sources[i]!;
      for (const candidate of result.value) {
        if (!seen.has(candidate.url)) {
          seen.add(candidate.url);
          candidates.push(candidate);
        }
      }
    } else {
      failures.push(result.reason instanceof CoverSearchError
        ? result.reason
        : new CoverSearchError(sources[i]!, null));
    }
  });
  if (okSource) {
    return {
      candidates,
      errors: [],
      notices: failures.map((failure) => partialNotice(failure, okSource!)),
    };
  }
  return { candidates, errors: failures.map((failure) => failure.message), notices: [] };
}

/** Extensão segura para a chave da capa no Storage a partir da escolha. */
export function coverExtension(choice: CoverChoice): string {
  if (choice.kind === "file") {
    if (choice.blob.type === "image/png") return "png";
    if (choice.blob.type === "image/webp") return "webp";
    return "jpg";
  }
  if (choice.kind === "remote") {
    const match = /\.(jpe?g|png|webp)(?:[?#]|$)/i.exec(choice.url);
    if (match) return match[1]!.toLowerCase().replace("jpeg", "jpg");
  }
  return "jpg";
}

export function coverPreviewUrl(choice: CoverChoice): string | null {
  switch (choice.kind) {
    case "extracted": return choice.dataUrl;
    case "remote": return choice.url;
    case "file": return choice.previewUrl;
    default: return null;
  }
}
