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

export async function searchOpenLibraryCovers(
  title: string, author: string,
): Promise<CoverCandidate[]> {
  const params = new URLSearchParams({
    title, limit: "12", fields: "title,author_name,cover_i",
  });
  if (author.trim()) params.set("author", author.trim());
  const res = await fetch(`https://openlibrary.org/search.json?${params}`);
  if (!res.ok) throw new Error(`Open Library respondeu ${res.status}.`);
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
  const res = await fetch(`https://www.googleapis.com/books/v1/volumes?${params}`);
  if (!res.ok) throw new Error(`Google Books respondeu ${res.status}.`);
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

/** Busca nas duas fontes; uma falhar não derruba a outra. */
export async function searchCovers(
  title: string, author: string,
): Promise<{ candidates: CoverCandidate[]; errors: string[] }> {
  const results = await Promise.allSettled([
    searchOpenLibraryCovers(title, author),
    searchGoogleBooksCovers(title, author),
  ]);
  const candidates: CoverCandidate[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    if (result.status === "fulfilled") {
      for (const candidate of result.value) {
        if (!seen.has(candidate.url)) {
          seen.add(candidate.url);
          candidates.push(candidate);
        }
      }
    } else {
      errors.push(result.reason instanceof Error ? result.reason.message : "erro na busca");
    }
  }
  return { candidates, errors };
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
