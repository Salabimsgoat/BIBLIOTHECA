/** Bibliotheca — tipos do catálogo, acervo-semente, temas e lógica pura
 *  de busca/ordenação/agrupamento (testável sem navegador). */

export type BookSource = "seed" | "upload" | "drive";

export interface LibraryBook {
  id: string;
  title: string;
  author: string;
  category: string;
  year?: number;
  description?: string;
  pages?: number;
  language?: string;
  source: BookSource;
  /** URL do PDF (seed/drive). Uploads locais vivem no IndexedDB. */
  pdfUrl?: string;
  /** Id do arquivo no Google Drive (source === "drive"). */
  driveId?: string;
  /** Capa extraída da 1ª página do PDF ou URL definida pelo admin. */
  coverImage?: string | null;
  coverColor: string;
  addedAt: string; // ISO
  /** Fonte/licença, ex.: "Project Gutenberg nº 55752 — domínio público". */
  provenance?: string;
}

export type SortMode = "category" | "title" | "author" | "year" | "recent";

export interface CatalogFilter {
  query: string;
  category: string; // "all" ou nome
  favoritesOnly: boolean;
  sort: SortMode;
}

const seed = (
  id: string, title: string, author: string, category: string, year: number,
  pages: number, coverColor: string, gutenbergId: number, description: string,
  language = "Português",
): LibraryBook => ({
  id: `seed-${id}`,
  title, author, category, year, pages, coverColor, description, language,
  source: "seed",
  pdfUrl: `${import.meta.env?.BASE_URL ?? "/"}books/${id}.pdf`,
  addedAt: "2026-01-01T00:00:00.000Z",
  provenance: `Project Gutenberg nº ${gutenbergId} — texto de domínio público, edição digital da Bibliotheca`,
});

/** Acervo inicial: obras reais de domínio público (PDFs em public/books,
 *  gerados por scripts/generate-seed-pdfs.py a partir do Project Gutenberg). */
const ALL_SEED_BOOKS: LibraryBook[] = [
  seed("dom-casmurro", "Dom Casmurro", "Machado de Assis", "Literatura Brasileira", 1899, 295, "#3a2418", 55752, "Bentinho narra, já velho e casmurro, a história do seu amor por Capitu — e da dúvida que o corrói. Traiu ou não traiu?"),
  seed("memorias-postumas", "Memórias Póstumas de Brás Cubas", "Machado de Assis", "Literatura Brasileira", 1881, 281, "#2c1e33", 54829, "Um defunto autor conta a própria vida com a pena da galhofa e a tinta da melancolia. O marco do realismo brasileiro."),
  seed("quincas-borba", "Quincas Borba", "Machado de Assis", "Literatura Brasileira", 1891, 350, "#1f2d24", 55682, "Rubião herda a fortuna e a filosofia do Humanitismo: 'ao vencedor, as batatas'."),
  seed("frankenstein", "Frankenstein", "Mary Shelley", "Clássicos Góticos", 1818, 279, "#16202b", 84, "Victor Frankenstein dá vida a uma criatura — e foge dela. O romance que fundou a ficção científica e o terror moderno.", "Inglês"),
  seed("dracula", "Dracula", "Bram Stoker", "Clássicos Góticos", 1897, 569, "#33141a", 345, "Cartas, diários e recortes de jornal contam a vinda do Conde Drácula da Transilvânia para Londres.", "Inglês"),
  seed("dorian-gray", "The Picture of Dorian Gray", "Oscar Wilde", "Clássicos Góticos", 1890, 303, "#2e2440", 174, "Um retrato envelhece no lugar do modelo. Beleza, vaidade e decadência na Londres vitoriana.", "Inglês"),
  seed("pride-and-prejudice", "Pride and Prejudice", "Jane Austen", "Romance & Mistério", 1813, 502, "#40301c", 1342, "Elizabeth Bennet e Mr. Darcy entre orgulho, preconceito e a comédia de costumes da Inglaterra rural.", "Inglês"),
  seed("sherlock-holmes", "The Adventures of Sherlock Holmes", "Arthur Conan Doyle", "Romance & Mistério", 1892, 413, "#1d2b2b", 1661, "Doze casos do detetive de Baker Street, incluindo 'Um Escândalo na Boêmia' e 'A Liga dos Cabeças Vermelhas'.", "Inglês"),
  seed("alice-wonderland", "Alice's Adventures in Wonderland", "Lewis Carroll", "Fantasia & Aventura", 1865, 113, "#243447", 11, "Alice segue o Coelho Branco e cai num mundo de lógica invertida, chás malucos e Rainhas de Copas.", "Inglês"),
  seed("treasure-island", "Treasure Island", "Robert Louis Stevenson", "Fantasia & Aventura", 1883, 262, "#33270f", 120, "Mapa do tesouro, piratas e Long John Silver: a aventura marítima definitiva.", "Inglês"),
  seed("time-machine", "The Time Machine", "H. G. Wells", "Fantasia & Aventura", 1895, 120, "#1c2433", 35, "Um inventor viaja ao ano 802.701 e encontra Eloi e Morlocks. Nasce a máquina do tempo.", "Inglês"),
  seed("meditations", "Meditations", "Marcus Aurelius", "Filosofia & Ensaios", 180, 261, "#2b2118", 2680, "As anotações privadas do imperador-filósofo: estoicismo prático sobre morte, dever e serenidade.", "Inglês (tradução)"),
  seed("zarathustra", "Thus Spake Zarathustra", "Friedrich Nietzsche", "Filosofia & Ensaios", 1883, 523, "#26182e", 1998, "Zaratustra desce da montanha para anunciar o além-do-homem e a morte de Deus.", "Inglês (tradução)"),
  seed("leaves-of-grass", "Leaves of Grass", "Walt Whitman", "Poesia & Épico", 1855, 623, "#20301e", 1322, "O canto de si mesmo: a poesia democrática e corporal de Whitman, em verso livre.", "Inglês"),
  seed("beowulf", "Beowulf", "Anônimo (trad. J. Lesslie Hall)", "Poesia & Épico", 1000, 209, "#2f1f16", 16328, "O herói geata enfrenta Grendel, sua mãe e um dragão. O grande épico do inglês antigo.", "Inglês (tradução)"),
];

/**
 * Subconjunto opcional do acervo-semente para publicações enxutas.
 * `VITE_SEED_BOOKS=dom-casmurro,frankenstein,alice-wonderland` (slugs, sem o
 * prefixo `seed-`) faz o build mostrar só esses volumes — usado no GitHub
 * Pages, onde o deploy gera apenas esses 3 PDFs. Sem a variável (dev local,
 * testes), o acervo completo de 15 obras continua disponível. Slugs
 * desconhecidos são ignorados; se nenhum casar, cai para o acervo completo
 * em vez de publicar uma estante vazia por erro de digitação.
 */
const seedSelection = (
  (import.meta.env?.VITE_SEED_BOOKS as string | undefined) ?? ""
)
  .split(",")
  .map((slug) => slug.trim().replace(/^seed-/, ""))
  .filter(Boolean);
const selectedSeedBooks = seedSelection.length
  ? ALL_SEED_BOOKS.filter((book) => seedSelection.includes(book.id.replace(/^seed-/, "")))
  : ALL_SEED_BOOKS;

export const SEED_BOOKS: LibraryBook[] =
  selectedSeedBooks.length > 0 ? selectedSeedBooks : ALL_SEED_BOOKS;

export const DEFAULT_CATEGORIES = [...new Set(SEED_BOOKS.map((b) => b.category))];

function normalize(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const LEADING_ARTICLES = /^(o|a|os|as|um|uma|uns|umas|the|an|el|la|los|las|il|le)\s+/i;
const collator = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });

/**
 * Ordenação alfabética padrão do acervo (pt-BR): ignora acentos/caixa e o
 * artigo inicial ("O Cortiço" em C, "A Hora da Estrela" em H), números em
 * ordem natural. Mesma regra do backend (server/src/identify.ts).
 */
export function compareAlphabetical(a: string, b: string): number {
  const key = (t: string) => normalize(t.trim()).replace(LEADING_ARTICLES, "");
  return collator.compare(key(a), key(b)) || collator.compare(a, b);
}

export function filterBooks(
  books: LibraryBook[], filter: CatalogFilter, favorites: Set<string>,
): LibraryBook[] {
  const q = normalize(filter.query.trim());
  const out = books.filter((book) => {
    if (filter.category !== "all" && book.category !== filter.category) return false;
    if (filter.favoritesOnly && !favorites.has(book.id)) return false;
    if (!q) return true;
    return normalize(`${book.title} ${book.author} ${book.category}`).includes(q);
  });
  const byTitle = (a: LibraryBook, b: LibraryBook) => compareAlphabetical(a.title, b.title);
  switch (filter.sort) {
    case "title": out.sort(byTitle); break;
    case "author":
      out.sort((a, b) => compareAlphabetical(a.author, b.author) || byTitle(a, b)); break;
    case "year":
      out.sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || byTitle(a, b)); break;
    case "recent":
      out.sort((a, b) => b.addedAt.localeCompare(a.addedAt) || byTitle(a, b)); break;
    default: {
      // Ordem curada das estantes (Literatura Brasileira primeiro), depois A–Z.
      const rank = (c: string) => {
        const i = DEFAULT_CATEGORIES.indexOf(c);
        return i === -1 ? DEFAULT_CATEGORIES.length : i;
      };
      out.sort((a, b) =>
        rank(a.category) - rank(b.category) ||
        compareAlphabetical(a.category, b.category) || byTitle(a, b));
    }
  }
  return out;
}

/** Como os livros se distribuem pelas prateleiras 3D conforme a ordenação. */
export function shelfGroup(
  book: LibraryBook, sort: SortMode, indexInList: number,
): { groupKey: string; groupLabel: string } {
  if (sort === "author") return { groupKey: `autor:${book.author}`, groupLabel: book.author };
  if (sort === "category") return { groupKey: `cat:${book.category}`, groupLabel: book.category };
  const shelf = Math.floor(indexInList / 8) + 1;
  const label = sort === "year" ? "Ordem cronológica" : sort === "recent" ? "Chegaram há pouco" : "Acervo A–Z";
  return { groupKey: `prateleira:${shelf}`, groupLabel: `${label} · ${shelf}` };
}

/* ---------------- Temas ---------------- */

export interface LibraryTheme {
  id: string;
  name: string;
  bg: string;
  surface: string;
  gold: string;
  text: string;
  border: string;
  shelf: string;
  fontDisplay: string;
  fontBody: string;
  radius: number; // px
  reducedPerformance: boolean;
}

export const THEME_PRESETS: LibraryTheme[] = [
  { id: "gotico-dourado", name: "Gótico Dourado", bg: "#0E0D0C", surface: "#201812", gold: "#C5A572", text: "#E9DCC3", border: "#55452F", shelf: "#201812", fontDisplay: "'Cinzel', Georgia, serif", fontBody: "'Cormorant Garamond', Georgia, serif", radius: 4, reducedPerformance: false },
  { id: "classica", name: "Biblioteca Clássica", bg: "#171008", surface: "#2a1c10", gold: "#d4af6a", text: "#f0e2c4", border: "#6b4f2a", shelf: "#3a2413", fontDisplay: "'Playfair Display', Georgia, serif", fontBody: "'EB Garamond', Georgia, serif", radius: 6, reducedPerformance: false },
  { id: "dark-academia", name: "Dark Academia", bg: "#101210", surface: "#1c1f1a", gold: "#a89a6d", text: "#e3ddc8", border: "#454a3a", shelf: "#22261e", fontDisplay: "'Cormorant Garamond', Georgia, serif", fontBody: "'EB Garamond', Georgia, serif", radius: 2, reducedPerformance: false },
  { id: "minimalista", name: "Minimalista", bg: "#141414", surface: "#1f1f1f", gold: "#c9c9c9", text: "#f2f2f2", border: "#3d3d3d", shelf: "#262626", fontDisplay: "Georgia, 'Times New Roman', serif", fontBody: "system-ui, sans-serif", radius: 10, reducedPerformance: true },
  { id: "roxo-imperial", name: "Roxo Imperial", bg: "#120a1e", surface: "#221238", gold: "#c9a0e8", text: "#eadff7", border: "#4b2e6e", shelf: "#2a1845", fontDisplay: "'Cinzel', Georgia, serif", fontBody: "'Cormorant Garamond', Georgia, serif", radius: 4, reducedPerformance: false },
];

export const FONT_OPTIONS = [
  "'Cinzel', Georgia, serif",
  "'Playfair Display', Georgia, serif",
  "'Cormorant Garamond', Georgia, serif",
  "'EB Garamond', Georgia, serif",
  "Georgia, 'Times New Roman', serif",
  "system-ui, sans-serif",
];

/* ---------------- Persistência local (localStorage) ---------------- */

const LS_PREFIX = "bibliotheca:";

export function loadLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function saveLocal(key: string, value: unknown): void {
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
  } catch {
    /* armazenamento cheio/indisponível: a UI continua funcional em memória */
  }
}

export interface ReadingProgress { page: number; total: number; updatedAt: string }
export interface LogEntry { at: string; kind: string; message: string }

/** Título legível a partir do nome do arquivo (fallback sem metadados). */
export function titleFromFilename(name: string): string {
  return name
    .replace(/\.pdf$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase()) || "Sem título";
}

const COVER_COLORS = ["#3a2418", "#2c1e33", "#1f2d24", "#33141a", "#243447", "#40301c", "#1d2b2b", "#2e2440"];
export function colorForSeed(seedText: string): string {
  let hash = 0;
  for (const ch of seedText) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return COVER_COLORS[hash % COVER_COLORS.length]!;
}
