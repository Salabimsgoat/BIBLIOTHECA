/**
 * Identificação automática via Open Library (Search API, sem chave).
 *
 * No upload do admin: metadados do PDF + nome do arquivo (identify.ts)
 * montam a busca; o melhor resultado (similaridade de título/autor,
 * preferindo edição com capa) preenche título, autor, ano, descrição,
 * ISBN e categoria sugerida — tudo editável, com a origem mostrada e a
 * opção de escolher outro resultado ou ignorar. Sem match confiável,
 * nada é inventado: ficam os metadados do PDF/arquivo e a capa extraída.
 * Timeout/erro da Open Library nunca trava o upload.
 */
import { stripAccents } from "./identify";

export interface OpenLibraryMatch {
  workKey: string; // ex.: /works/OL123W
  editionKey?: string; // ex.: OL456M
  title: string;
  author: string;
  year?: number;
  isbn?: string;
  subjects: string[];
  coverUrl?: string; // capa grande (L)
  coverThumbUrl?: string;
  description?: string;
  score: number; // 0..1
}

interface SearchDoc {
  key?: string;
  title?: string;
  author_name?: string[];
  first_publish_year?: number;
  cover_i?: number;
  isbn?: string[];
  subject?: string[];
  edition_key?: string[];
}

const SEARCH_TIMEOUT_MS = 6000;

function tokens(text: string): Set<string> {
  return new Set(
    stripAccents(text.toLowerCase())
      .replace(/[^a-z0-9 ]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 1),
  );
}

/** Similaridade 0..1 por sobreposição de palavras (título pesa mais). */
export function similarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return 0;
  let hit = 0;
  for (const token of ta) if (tb.has(token)) hit++;
  return hit / Math.max(ta.size, tb.size);
}

export function scoreMatch(
  queryTitle: string,
  queryAuthor: string,
  doc: { title?: string; author_name?: string[]; cover_i?: number },
): number {
  const titleScore = similarity(queryTitle, doc.title ?? "");
  const authorScore = queryAuthor.trim()
    ? Math.max(0, ...(doc.author_name ?? []).map((a) => similarity(queryAuthor, a)))
    : 0.5; // sem autor na busca, não penaliza nem premia
  const coverBonus = typeof doc.cover_i === "number" ? 0.08 : 0;
  return Math.min(1, titleScore * 0.72 + authorScore * 0.28 + coverBonus);
}

/** Match confiável o bastante para pré-preencher sem o admin pedir. */
export const CONFIDENT_SCORE = 0.62;

const CATEGORY_HINTS: Array<[RegExp, string]> = [
  [/gothic|horror|terror|vampire|ghost/i, "Clássicos Góticos"],
  [/fantasy|adventure|aventura|fantasia/i, "Fantasia & Aventura"],
  [/philosoph|filosof|essay|ensaio/i, "Filosofia & Ensaios"],
  [/poetry|poesia|poem|epic|épico/i, "Poesia & Épico"],
  [/romance|mystery|mistério|detective|crime/i, "Romance & Mistério"],
  [/brazil|brasil|portuguese literature|literatura brasileira/i, "Literatura Brasileira"],
];

export function suggestCategory(subjects: string[], fallback: string): string {
  for (const subject of subjects) {
    for (const [pattern, category] of CATEGORY_HINTS) {
      if (pattern.test(subject)) return category;
    }
  }
  const first = subjects.find((s) => s.length >= 3 && s.length <= 42);
  return first
    ? first.replace(/\b\w/g, (c) => c.toUpperCase())
    : fallback;
}

function pickIsbn(isbns: string[] | undefined): string | undefined {
  if (!isbns?.length) return undefined;
  return isbns.find((i) => i.replace(/-/g, "").length === 13) ?? isbns[0];
}

export function docToMatch(
  doc: SearchDoc,
  queryTitle: string,
  queryAuthor: string,
): OpenLibraryMatch | null {
  if (!doc.key || !doc.title) return null;
  return {
    workKey: doc.key,
    editionKey: doc.edition_key?.[0],
    title: doc.title,
    author: doc.author_name?.[0] ?? "",
    year: doc.first_publish_year,
    isbn: pickIsbn(doc.isbn),
    subjects: (doc.subject ?? []).slice(0, 12),
    coverUrl: typeof doc.cover_i === "number"
      ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`
      : undefined,
    coverThumbUrl: typeof doc.cover_i === "number"
      ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`
      : undefined,
    score: scoreMatch(queryTitle, queryAuthor, doc),
  };
}

async function fetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`Open Library respondeu ${res.status}.`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Busca candidatos ordenados por score. Lança em timeout/erro de rede —
 * quem chama trata sem travar o upload.
 */
export async function searchOpenLibrary(
  title: string,
  author: string,
): Promise<OpenLibraryMatch[]> {
  const params = new URLSearchParams({
    title,
    limit: "10",
    fields: "key,title,author_name,first_publish_year,cover_i,isbn,subject,edition_key",
  });
  if (author.trim() && author !== "Autor desconhecido") params.set("author", author.trim());
  const data = (await fetchJson(
    `https://openlibrary.org/search.json?${params}`,
    SEARCH_TIMEOUT_MS,
  )) as { docs?: SearchDoc[] };
  return (data.docs ?? [])
    .map((doc) => docToMatch(doc, title, author))
    .filter((m): m is OpenLibraryMatch => m !== null)
    .sort((a, b) => b.score - a.score);
}

/** Sinopse da obra (best-effort; ausência não é erro). */
export async function fetchWorkDescription(workKey: string): Promise<string | undefined> {
  try {
    const data = (await fetchJson(
      `https://openlibrary.org${workKey}.json`,
      SEARCH_TIMEOUT_MS,
    )) as { description?: string | { value?: string } };
    const raw = typeof data.description === "string"
      ? data.description
      : data.description?.value;
    const clean = raw?.replace(/\s+/g, " ").trim();
    return clean ? clean.slice(0, 900) : undefined;
  } catch {
    return undefined;
  }
}
