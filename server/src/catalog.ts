/**
 * Lógica pura do catálogo sincronizado do Drive universal (a conta única
 * conectada pelo bibliotecário; o acervo é o mesmo para toda a comunidade).
 *
 * Este módulo não faz rede nem I/O: recebe os metadados já listados da
 * Drive API, identifica título/autor/ano (identify.ts), categoriza cada
 * PDF pelo caminho de subpastas, aplica as correções manuais do
 * bibliotecário (overrides, que sobrevivem ao sync) e ordena o acervo
 * em ordem alfabética de título por padrão. Comparável com o catálogo
 * anterior (novos / alterados / removidos). Puro e testável sem
 * credenciais (ver catalog.test.ts).
 */
import {
  compareAlphabetical,
  identifyBook,
  type DriveMetadataHints,
} from "./identify.js";
import type { BookOverride } from "./db.js";

/** Metadados de um PDF como vêm da Drive API v3 (files.list). */
export interface DrivePdfInput {
  id: string;
  name: string;
  /** Tamanho em bytes; a Drive API devolve como string. */
  size?: string | number | null;
  modifiedTime?: string | null;
  md5Checksum?: string | null;
  webViewLink?: string | null;
  /**
   * Caminho de subpastas relativo à pasta selecionada, sem incluir a
   * própria pasta selecionada. Ex.: ["Ficção", "Clássicos"] para um PDF
   * em <pasta selecionada>/Ficção/Clássicos/livro.pdf.
   * Array vazio (ou ausente) = PDF direto na pasta selecionada.
   */
  categoryPath?: readonly string[] | string | null;
  /** Metadados opcionais da Drive API p/ identificação (description etc.). */
  description?: string | null;
  properties?: Record<string, string> | null;
  appProperties?: Record<string, string> | null;
}

/** Livro já normalizado, como fica salvo em server/data/catalog.json. */
export interface CatalogBook {
  driveId: string;
  /** Nome original do arquivo no Drive, ex.: "Dom Casmurro.pdf". */
  name: string;
  /** Título identificado (metadados, nome do arquivo ou override). */
  title: string;
  /** Autor identificado; "Autor desconhecido" quando não dá p/ saber. */
  author: string;
  year?: number;
  description?: string;
  coverImage?: string | null;
  /** Origem da identificação: metadata | filename | filename-title-only | override. */
  identification: string;
  /** Categoria legível: "Ficção / Clássicos" ou "Sem categoria". */
  category: string;
  categoryPath: string[];
  size: number | null;
  modifiedTime: string | null;
  md5Checksum: string | null;
  webViewLink: string | null;
  /** URL (relativa ao backend) de onde o leitor baixa o PDF. */
  contentUrl: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface CatalogDiff {
  added: CatalogBook[];
  updated: CatalogBook[];
  removed: CatalogBook[];
  unchanged: CatalogBook[];
}

export const ROOT_CATEGORY = "Sem categoria";
export const PDF_MIME_TYPE = "application/pdf";
export const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";

/** Normaliza o caminho de categoria: aceita array ou "A/B/C", remove vazios. */
export function normalizeCategoryPath(
  input: readonly string[] | string | null | undefined,
): string[] {
  if (!input) return [];
  const parts = typeof input === "string" ? input.split("/") : [...input];
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

export function categoryLabel(categoryPath: readonly string[]): string {
  return categoryPath.length > 0 ? categoryPath.join(" / ") : ROOT_CATEGORY;
}

/** "Dom Casmurro.PDF" -> "Dom Casmurro"; nomes sem .pdf ficam intactos. */
export function titleFromFileName(name: string): string {
  const trimmed = name.trim();
  const withoutExt = trimmed.replace(/\.pdf$/i, "").trim();
  return withoutExt.length > 0 ? withoutExt : trimmed;
}

function parseSize(size: string | number | null | undefined): number | null {
  if (size === null || size === undefined || size === "") return null;
  const value = typeof size === "number" ? size : Number(size);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Constrói o novo catálogo a partir dos PDFs listados no Drive.
 * - Deduplica por id (o mesmo arquivo pode aparecer em mais de uma
 *   subpasta se tiver múltiplos parents; fica a primeira ocorrência).
 * - Identifica título/autor/ano e aplica overrides do bibliotecário.
 * - Preserva firstSeenAt de livros que já estavam no catálogo anterior.
 * - Ordena alfabeticamente por título (pt-BR, sem acento/artigo inicial):
 *   é a ordem padrão que a comunidade vê ao entrar.
 */
export function buildCatalog(
  inputs: readonly DrivePdfInput[],
  previous: readonly CatalogBook[],
  nowIso: string,
  overrides: ReadonlyMap<string, BookOverride> = new Map(),
): CatalogBook[] {
  const previousById = new Map(previous.map((book) => [book.driveId, book]));
  const seen = new Set<string>();
  const books: CatalogBook[] = [];

  for (const input of inputs) {
    if (!input.id || seen.has(input.id)) continue;
    seen.add(input.id);
    const categoryPath = normalizeCategoryPath(input.categoryPath);
    const prior = previousById.get(input.id);
    const hints: DriveMetadataHints = {
      description: input.description,
      properties: input.properties,
      appProperties: input.appProperties,
    };
    const identified = identifyBook(input.name, hints);
    const override = overrides.get(input.id);
    const category = override?.category?.trim() || categoryLabel(categoryPath);
    books.push({
      driveId: input.id,
      name: input.name,
      title: override?.title?.trim() || identified.title,
      author: override?.author?.trim() || identified.author,
      ...((override?.year ?? identified.year) !== undefined
        ? { year: override?.year ?? identified.year }
        : {}),
      ...(override?.description ? { description: override.description } : {}),
      ...(override?.coverImage !== undefined ? { coverImage: override.coverImage } : {}),
      identification: override ? "override" : identified.identification,
      category,
      categoryPath: override?.category?.trim() ? [category] : categoryPath,
      size: parseSize(input.size),
      modifiedTime: input.modifiedTime ?? null,
      md5Checksum: input.md5Checksum ?? null,
      webViewLink: input.webViewLink ?? null,
      contentUrl: `/api/books/${encodeURIComponent(input.id)}/content`,
      firstSeenAt: prior?.firstSeenAt ?? nowIso,
      lastSeenAt: nowIso,
    });
  }

  books.sort(
    (a, b) =>
      compareAlphabetical(a.title, b.title) ||
      compareAlphabetical(a.author, b.author) ||
      compareAlphabetical(a.category, b.category),
  );
  return books;
}

/**
 * Um livro conta como alterado se mudou de nome/categoria ou se o
 * conteúdo mudou. md5Checksum é o sinal mais confiável de conteúdo;
 * sem ele, caímos para modifiedTime e size.
 */
export function isBookChanged(before: CatalogBook, after: CatalogBook): boolean {
  if (before.name !== after.name) return true;
  if (before.category !== after.category) return true;
  if (before.title !== after.title || before.author !== after.author) return true;
  if (before.md5Checksum && after.md5Checksum) {
    return before.md5Checksum !== after.md5Checksum;
  }
  if (before.modifiedTime !== after.modifiedTime) return true;
  if (before.size !== after.size) return true;
  return false;
}

/** Compara o catálogo anterior com o recém-sincronizado. */
export function diffCatalog(
  previous: readonly CatalogBook[],
  next: readonly CatalogBook[],
): CatalogDiff {
  const previousById = new Map(previous.map((book) => [book.driveId, book]));
  const nextIds = new Set(next.map((book) => book.driveId));
  const diff: CatalogDiff = { added: [], updated: [], removed: [], unchanged: [] };

  for (const book of next) {
    const prior = previousById.get(book.driveId);
    if (!prior) diff.added.push(book);
    else if (isBookChanged(prior, book)) diff.updated.push(book);
    else diff.unchanged.push(book);
  }
  for (const book of previous) {
    if (!nextIds.has(book.driveId)) diff.removed.push(book);
  }
  return diff;
}

/**
 * Escapa um valor para uso dentro de uma query da Drive API
 * (q = "name contains '...'"): barra invertida e aspas simples.
 */
export function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}
