/**
 * Identificação de livros a partir do nome do arquivo
 * (+ metadados opcionais). Usado no upload do admin para montar a busca
 * na Open Library; cópia da lógica original do backend legado
 * (server/src/identify.ts), que continua servindo o caminho Drive.
 *
 * Convenções reconhecidas (as mais comuns em acervos compartilhados):
 *   "Autor - Título.pdf"            "Título - Autor.pdf"
 *   "Sobrenome, Nome - Título.pdf"  "Título - Sobrenome, Nome.pdf"
 *   "Autor_-_Título_(1899).pdf"     "01 - Autor - Título [1899].pdf"
 *   "Autor - Título - 1899.pdf"     "Título (Autor).pdf"
 *   "Título por Autor.pdf" / "Title by Author.pdf"
 *
 * Ambiguidade "A - B": se um lado parece nome de pessoa (2–4 palavras
 * capitalizadas/iniciais, ou "Sobrenome, Nome") e o outro não, o lado-pessoa
 * é o autor. Se os dois lados parecem pessoa/título igualmente, vale a
 * convenção mais comum em bibliotecas digitais: **Autor - Título**.
 * O bibliotecário pode corrigir qualquer campo no admin; a correção vira
 * override persistente (ver db.ts) e sobrevive às sincronizações.
 */

export interface IdentifiedBook {
  title: string;
  author: string;
  year?: number;
  /** Como título/autor foram obtidos (transparência p/ o admin). */
  identification: "metadata" | "filename" | "filename-title-only";
}

export interface DriveMetadataHints {
  description?: string | null;
  properties?: Record<string, string> | null;
  appProperties?: Record<string, string> | null;
}

export const UNKNOWN_AUTHOR = "Autor desconhecido";

const PARTICLES = new Set([
  "de", "da", "do", "das", "dos", "e", "di", "del", "della", "von", "van",
  "der", "den", "la", "le", "the", "of", "and", "y", "i",
]);

/** Remove acentos p/ comparações (ordenação/busca), sem alterar o original. */
export function stripAccents(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

function isAllCaps(text: string): boolean {
  const letters = text.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ]/g, "");
  return letters.length > 2 && letters === letters.toUpperCase();
}

/** "MACHADO DE ASSIS" -> "Machado de Assis"; preserva caixa mista. */
export function smartTitleCase(text: string): string {
  if (!isAllCaps(text) && !/^[a-zà-öø-ÿ]/.test(text.trim())) return text.trim();
  return text
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((word, i) => {
      const bare = stripAccents(word);
      if (i > 0 && PARTICLES.has(bare)) return word;
      return word.replace(/^([a-zà-öø-ÿ])/, (c) => c.toUpperCase());
    })
    .join(" ");
}

/** "Assis, Machado de" -> "Machado de Assis". */
function invertSurname(name: string): string {
  const match = name.match(/^([^,]{2,}),\s*(.+)$/);
  if (!match) return name;
  return `${match[2]!.trim()} ${match[1]!.trim()}`;
}

function cleanAuthor(raw: string): string {
  return smartTitleCase(invertSurname(raw.replace(/\s+/g, " ").trim()));
}

function cleanTitle(raw: string): string {
  return smartTitleCase(raw.replace(/\s+/g, " ").trim());
}

const TITLE_STARTERS = new Set([
  "o", "a", "os", "as", "um", "uma", "uns", "umas", "the", "an", "el", "la",
  "los", "las", "il", "le", "der", "die", "das",
]);

/** Heurística: o trecho parece nome de pessoa? */
export function looksLikePersonName(text: string): boolean {
  const t = text.trim();
  if (!t || /\d/.test(t)) return false;
  if (/^[^,]{2,},\s*\S+/.test(t)) return true; // "Sobrenome, Nome"
  const words = t.split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  if (TITLE_STARTERS.has(stripAccents(words[0]!).toLowerCase())) return false;
  return words.every((word) => {
    const bare = stripAccents(word).toLowerCase().replace(/\.$/, "");
    if (PARTICLES.has(bare)) return true;
    // Inicial ("J.") ou palavra capitalizada (incl. CAIXA ALTA)
    return /^[A-ZÀ-ÖØ-Þ]\.?$/.test(word) || /^[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'’-]*$/.test(word) || isAllCaps(word);
  });
}

function extractYear(text: string): { text: string; year?: number } {
  let year: number | undefined;
  let out = text.replace(/[([]\s*(1[0-9]{3}|20[0-9]{2})\s*[)\]]/g, (_m, y: string) => {
    year = Number(y);
    return " ";
  });
  if (year === undefined) {
    out = out.replace(/\s+[-–—]\s*(1[0-9]{3}|20[0-9]{2})\s*$/, (_m, y: string) => {
      year = Number(y);
      return "";
    });
  }
  return { text: out.replace(/\s+/g, " ").trim(), year };
}

/** Remove tags de arquivo: [ebook], (PT-BR), {scan}, etc. no início/fim. */
function stripFileTags(text: string): string {
  let out = text;
  for (let i = 0; i < 3; i++) {
    const next = out
      .replace(/^\s*[([{][^)\]}]{1,30}[)\]}]\s*[-–—:]?\s*/, "")
      // Tag final sai, exceto "(Autor)" — isso é identificação, não tag.
      .replace(/\s*[-–—:]?\s*[([{]([^)\]}]{1,60})[)\]}]\s*$/, (match, inner: string) =>
        looksLikePersonName(inner.trim()) ? match : "",
      )
      .trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

function hintsFromMetadata(hints?: DriveMetadataHints): Partial<IdentifiedBook> {
  const out: Partial<IdentifiedBook> = {};
  const props = { ...(hints?.properties ?? {}), ...(hints?.appProperties ?? {}) };
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = props[key]?.trim();
      if (value) return value;
    }
    return undefined;
  };
  out.title = pick("title", "titulo", "título");
  out.author = pick("author", "autor");
  const yearRaw = pick("year", "ano");
  if (yearRaw && /^\d{3,4}$/.test(yearRaw)) out.year = Number(yearRaw);

  // description do Drive em linhas "Autor: X" / "Título: Y" / "Ano: 1899"
  for (const line of (hints?.description ?? "").split(/\r?\n/)) {
    const match = line.match(/^\s*(t[ií]tulo|title|autor|author|ano|year)\s*:\s*(.+)$/i);
    if (!match) continue;
    const key = stripAccents(match[1]!).toLowerCase();
    const value = match[2]!.trim();
    if (!value) continue;
    if ((key === "titulo" || key === "title") && !out.title) out.title = value;
    if ((key === "autor" || key === "author") && !out.author) out.author = value;
    if ((key === "ano" || key === "year") && out.year === undefined && /^\d{3,4}$/.test(value)) {
      out.year = Number(value);
    }
  }
  return out;
}

/** Identifica título/autor/ano de um PDF do Drive universal. */
export function identifyBook(fileName: string, hints?: DriveMetadataHints): IdentifiedBook {
  const meta = hintsFromMetadata(hints);

  let base = fileName.trim().replace(/\.pdf$/i, "");
  // Underscores viram espaço; pontos entre palavras também ("Dom.Casmurro"),
  // mas iniciais ("J. R. R. Tolkien") são preservadas.
  base = base
    .replace(/_+/g, " ")
    .replace(/([a-zà-öø-ÿ]{2})\.([a-zà-öø-ÿ])/gi, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  // Numeração inicial: "01 - ", "01. ", "#01 ", "1) "
  base = base.replace(/^#?\d{1,3}\s*(?:[-–—.)\]]\s*)+/, "").trim();

  const withYear = extractYear(base);
  base = stripFileTags(withYear.text);
  const year = meta.year ?? withYear.year;

  let title: string | undefined;
  let author: string | undefined;

  // "Título (Autor)" / "Título [Autor]"
  const parenAuthor = base.match(/^(.{3,}?)\s*[([]([^)\]]{3,60})[)\]]$/);
  if (parenAuthor && looksLikePersonName(parenAuthor[2]!)) {
    title = parenAuthor[1]!.trim();
    author = parenAuthor[2]!.trim();
  }

  // "Título por Autor" / "Title by Author"
  if (!author) {
    const byMatch = base.match(/^(.{3,}?)\s+(?:por|by)\s+(.{3,})$/i);
    if (byMatch && looksLikePersonName(byMatch[2]!)) {
      title = byMatch[1]!.trim();
      author = byMatch[2]!.trim();
    }
  }

  if (!author) {
    const parts = base
      .split(/\s+[-–—]\s+/)
      .map((p) => stripFileTags(p.trim()))
      .filter(Boolean);
    if (parts.length >= 2) {
      const first = parts[0]!;
      const last = parts[parts.length - 1]!;
      const middle = parts.slice(1, -1);
      if (looksLikePersonName(first) && !looksLikePersonName(last)) {
        author = first;
        title = parts.slice(1).join(" — ");
      } else if (looksLikePersonName(last) && !looksLikePersonName(first)) {
        author = last;
        title = parts.slice(0, -1).join(" — ");
      } else if (parts.length === 2) {
        // Ambíguo: convenção "Autor - Título".
        author = first;
        title = last;
      } else {
        // "Autor - Série - Título": autor primeiro, resto compõe o título.
        author = first;
        title = [...middle, last].join(" — ");
      }
    } else {
      title = base;
    }
  }

  const finalTitle = cleanTitle(meta.title ?? title ?? base) || "Sem título";
  const finalAuthor = meta.author
    ? cleanAuthor(meta.author)
    : author
      ? cleanAuthor(author)
      : UNKNOWN_AUTHOR;
  return {
    title: finalTitle,
    author: finalAuthor,
    ...(year !== undefined ? { year } : {}),
    identification: meta.title || meta.author
      ? "metadata"
      : author
        ? "filename"
        : "filename-title-only",
  };
}

/* ---------------- Ordenação alfabética (pt-BR) ---------------- */

const LEADING_ARTICLES = /^(o|a|os|as|um|uma|uns|umas|the|an|el|la|los|las|il|le)\s+/i;

/**
 * Chave de ordenação alfabética: ignora acentos/caixa e o artigo inicial
 * ("O Cortiço" ordena em C, "A Hora da Estrela" em H) — prática comum de
 * catálogos de biblioteca. O título exibido nunca é alterado.
 */
export function alphabeticalKey(title: string): string {
  return stripAccents(title.trim().toLowerCase()).replace(LEADING_ARTICLES, "");
}

const collator = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });

/** Comparador alfabético pt-BR (acentos ignorados, números naturais). */
export function compareAlphabetical(a: string, b: string): number {
  return collator.compare(alphabeticalKey(a), alphabeticalKey(b)) || collator.compare(a, b);
}
