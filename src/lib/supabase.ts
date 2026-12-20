/**
 * Bibliotheca × Supabase — caminho principal (sem backend próprio).
 *
 * - Auth: login Discord via Supabase Auth (OAuth).
 * - Postgres: catálogo (books), admins e biblioteca pessoal
 *   (favorites / reading_progress / bookmarks), tudo com RLS.
 * - Arquivos: PDFs e capas vivem no Cloudflare R2 (bucket privado), com
 *   URLs assinadas pelo Worker em worker/ — ver src/lib/r2.ts e docs/R2.md.
 *   (Supabase Storage fica só como alternativa documentada no SQL.)
 *
 * Só a URL e a anon key (públicas) chegam ao frontend, via variáveis de
 * build VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. A service_role NUNCA
 * entra aqui — quem protege os dados é o RLS (ver supabase/schema.sql).
 * Sem as variáveis, `supabaseConfigured` é false e o site abre no estado
 * honesto de configuração pendente, com a estante vazia.
 */
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { colorForSeed, type LibraryBook, type ReadingProgress } from "./library";
import {
  deleteObject, importCoverToR2, putToR2, r2Configured, signedReadUrl,
  R2_PENDING_MESSAGE,
} from "./r2";
import { coverExtension, type CoverChoice } from "./covers";

const SUPABASE_URL = (import.meta.env?.VITE_SUPABASE_URL as string | undefined)
  ?.trim().replace(/\/+$/, "");
const SUPABASE_ANON_KEY = (import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

export const supabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
export { r2Configured };

let client: SupabaseClient | null = null;
export function getSupabase(): SupabaseClient {
  if (!supabaseConfigured) {
    throw new Error(
      "Supabase não configurado neste build (faltam VITE_SUPABASE_URL / " +
      "VITE_SUPABASE_ANON_KEY). Ver docs/SUPABASE.md.",
    );
  }
  client ??= createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  return client;
}

/* ---------------- tipos das tabelas ---------------- */

export interface BookRow {
  id: string;
  title: string;
  author: string;
  category: string;
  year: number | null;
  description: string | null;
  pages: number | null;
  storage_path: string;
  cover_path: string | null;
  cover_color: string | null;
  isbn: string | null;
  openlibrary_work_key: string | null;
  openlibrary_edition_key: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface SessionProfile {
  userId: string; // auth.users.id (uuid)
  discordId: string | null;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  isAdmin: boolean;
}

/** Linha da tabela books → livro da estante. Puro e testável. */
export function mapBookRow(row: BookRow, coverUrl?: string | null): LibraryBook {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    category: row.category || "Acervo da Comunidade",
    year: row.year ?? undefined,
    description: row.description ?? undefined,
    pages: row.pages ?? undefined,
    source: "supabase",
    storagePath: row.storage_path,
    coverPath: row.cover_path,
    coverImage: coverUrl ?? null,
    coverColor: row.cover_color || colorForSeed(row.id),
    isbn: row.isbn ?? undefined,
    openLibraryWorkKey: row.openlibrary_work_key ?? undefined,
    openLibraryEditionKey: row.openlibrary_edition_key ?? undefined,
    addedAt: row.created_at,
    provenance: "Acervo da comunidade (Cloudflare R2 privado)",
  };
}

/**
 * Id do Discord a partir do usuário do Supabase Auth. No provedor Discord,
 * o id vem em user_metadata.provider_id (e no identity_data.sub). É esse id
 * que vai para a tabela `admins` e que a função is_admin() confere no RLS.
 */
export function discordIdFromUser(user: {
  user_metadata?: Record<string, unknown> | null;
  identities?: Array<{ provider?: string; identity_data?: Record<string, unknown> | null }> | null;
}): string | null {
  const meta = user.user_metadata ?? {};
  for (const key of ["provider_id", "sub"]) {
    const value = meta[key];
    if (typeof value === "string" && /^\d{5,}$/.test(value)) return value;
  }
  const identity = user.identities?.find((i) => i.provider === "discord");
  const sub = identity?.identity_data?.sub;
  return typeof sub === "string" && /^\d{5,}$/.test(sub) ? sub : null;
}

export function profileFromUser(user: User, isAdmin: boolean): SessionProfile {
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  const str = (key: string) => (typeof meta[key] === "string" ? (meta[key] as string) : null);
  const username = str("user_name") ?? str("preferred_username") ?? str("name") ?? "leitor";
  return {
    userId: user.id,
    discordId: discordIdFromUser(user),
    username,
    displayName: str("full_name") ?? str("name") ?? username,
    avatarUrl: str("avatar_url") ?? str("picture"),
    isAdmin,
  };
}

/** Caminho seguro no bucket a partir do nome do arquivo. Puro e testável. */
export function storagePathFor(fileName: string, id: string): string {
  const slug = fileName
    .replace(/\.pdf$/i, "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, 60) || "livro";
  return `pdfs/${id}-${slug}.pdf`;
}

export const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/* ---------------- auth ---------------- */

export async function signInWithDiscord(): Promise<void> {
  const supabase = getSupabase();
  // Volta para a própria página (hash routing continua funcionando depois).
  const redirectTo = window.location.origin + window.location.pathname;
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "discord",
    options: { redirectTo, scopes: "identify" },
  });
  if (error) throw new Error(`Não consegui iniciar o login Discord: ${error.message}`);
}

export async function signOutSupabase(): Promise<void> {
  await getSupabase().auth.signOut();
}

/** Admin de verdade = linha na tabela admins (o RLS usa a mesma regra). */
export async function checkIsAdmin(): Promise<boolean> {
  const supabase = getSupabase();
  const { data, error } = await supabase.rpc("is_admin");
  if (!error && typeof data === "boolean") return data;
  // Fallback: a tabela admins é legível por autenticados (policy no SQL).
  const { data: session } = await supabase.auth.getSession();
  const discordId = session.session?.user ? discordIdFromUser(session.session.user) : null;
  if (!discordId) return false;
  const { data: rows } = await supabase
    .from("admins").select("discord_id").eq("discord_id", discordId).limit(1);
  return Boolean(rows?.length);
}

/* ---------------- catálogo e leitura ---------------- */

export async function fetchCatalog(): Promise<LibraryBook[]> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from("books")
    .select("*")
    .order("title", { ascending: true });
  if (error) throw new Error(`Não consegui ler o catálogo: ${error.message}`);
  const rows = (data ?? []) as BookRow[];

  // Capas (quando existem) via URLs assinadas do Worker/R2; sem Worker ou
  // sem capa, a capa procedural assume — o catálogo não quebra por isso.
  const coverUrls = new Map<string, string>();
  if (r2Configured) {
    await Promise.all(rows.map(async (row) => {
      if (!row.cover_path) return;
      try {
        coverUrls.set(row.cover_path, await signedReadUrl(row.cover_path));
      } catch { /* capa opcional */ }
    }));
  }
  return rows.map((row) =>
    mapBookRow(row, row.cover_path ? coverUrls.get(row.cover_path) : null));
}

/** URL assinada curta de leitura do PDF no R2 (Worker valida o login). */
export async function signedPdfUrl(storagePath: string): Promise<string> {
  if (!r2Configured) {
    throw new Error(
      "Este livro está cadastrado, mas o armazenamento (R2/Worker) não está " +
      `conectado nesta publicação. ${R2_PENDING_MESSAGE}`,
    );
  }
  return signedReadUrl(storagePath);
}

/* ---------------- biblioteca pessoal ---------------- */

export interface PersonalLibrary {
  favorites: string[];
  progress: Record<string, ReadingProgress>;
  bookmarks: Record<string, number[]>;
}

export async function fetchPersonalLibrary(): Promise<PersonalLibrary> {
  const supabase = getSupabase();
  const [favs, prog, marks] = await Promise.all([
    supabase.from("favorites").select("book_id"),
    supabase.from("reading_progress").select("book_id, page, total, updated_at"),
    supabase.from("bookmarks").select("book_id, page"),
  ]);
  const progress: Record<string, ReadingProgress> = {};
  for (const row of prog.data ?? []) {
    progress[row.book_id as string] = {
      page: row.page as number,
      total: (row.total as number) ?? 0,
      updatedAt: (row.updated_at as string) ?? new Date().toISOString(),
    };
  }
  const bookmarks: Record<string, number[]> = {};
  for (const row of marks.data ?? []) {
    (bookmarks[row.book_id as string] ??= []).push(row.page as number);
  }
  return {
    favorites: (favs.data ?? []).map((r) => r.book_id as string),
    progress,
    bookmarks,
  };
}

/**
 * Espelha favoritos/progresso/marcadores dos livros do Supabase nas tabelas
 * do usuário. Só ids uuid (livros do catálogo) são enviados; uploads locais
 * e afins ficam só neste navegador. RLS garante que cada um escreve o seu.
 */
export async function syncPersonalLibrary(
  userId: string,
  library: PersonalLibrary,
): Promise<void> {
  const supabase = getSupabase();
  const favIds = library.favorites.filter(isUuid);
  const progressRows = Object.entries(library.progress)
    .filter(([id]) => isUuid(id))
    .map(([book_id, entry]) => ({
      user_id: userId, book_id, page: entry.page, total: entry.total,
      updated_at: entry.updatedAt,
    }));
  const bookmarkRows = Object.entries(library.bookmarks)
    .filter(([id]) => isUuid(id))
    .flatMap(([book_id, pages]) =>
      [...new Set(pages)].map((page) => ({ user_id: userId, book_id, page })));

  const ops: Array<PromiseLike<{ error: { message: string } | null }>> = [];
  if (favIds.length) {
    ops.push(supabase.from("favorites").upsert(
      favIds.map((book_id) => ({ user_id: userId, book_id })),
      { onConflict: "user_id,book_id", ignoreDuplicates: true },
    ));
  }
  // Remoções: apaga o que não está mais na lista local.
  ops.push(
    favIds.length
      ? supabase.from("favorites").delete().eq("user_id", userId)
          .not("book_id", "in", `(${favIds.join(",")})`)
      : supabase.from("favorites").delete().eq("user_id", userId),
  );
  if (progressRows.length) {
    ops.push(supabase.from("reading_progress").upsert(progressRows, {
      onConflict: "user_id,book_id",
    }));
  }
  ops.push(supabase.from("bookmarks").delete().eq("user_id", userId));
  if (bookmarkRows.length) {
    ops.push(supabase.from("bookmarks").insert(bookmarkRows));
  }
  const results = await Promise.all(ops);
  const failed = results.find((r) => r.error);
  if (failed?.error) throw new Error(failed.error.message);
}

/* ---------------- admin: upload / edição / exclusão ---------------- */

export interface BookDraft {
  title: string;
  author: string;
  category: string;
  year?: number;
  description?: string;
  pages?: number;
  isbn?: string;
  openLibraryWorkKey?: string;
  openLibraryEditionKey?: string;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(",");
  const mime = /data:([^;]+)/.exec(header ?? "")?.[1] ?? "image/jpeg";
  const binary = atob(base64 ?? "");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/** Envia/importa a capa escolhida para o R2. Retorna a chave ou null. */
export async function uploadCoverChoice(
  choice: CoverChoice,
  bookId: string,
): Promise<string | null> {
  if (choice.kind === "none") return null;
  const coverPath = `covers/${bookId}.${coverExtension(choice)}`;
  if (choice.kind === "remote") {
    // Importada pelo Worker (anti-SSRF, tipo/tamanho validados) — sem hotlink.
    await importCoverToR2(choice.url, coverPath);
    return coverPath;
  }
  const blob = choice.kind === "file" ? choice.blob : dataUrlToBlob(choice.dataUrl);
  await putToR2(coverPath, blob, blob.type || "image/jpeg");
  return coverPath;
}

export async function publishBook(
  file: File,
  draft: BookDraft,
  cover: CoverChoice,
  createdBy: string,
  onProgress?: (percent: number) => void,
): Promise<LibraryBook> {
  const supabase = getSupabase();
  const id = crypto.randomUUID();
  if (!r2Configured) throw new Error(R2_PENDING_MESSAGE);
  const storagePath = storagePathFor(file.name, id);
  await putToR2(storagePath, file, "application/pdf", onProgress);

  let coverPath: string | null = null;
  try {
    coverPath = await uploadCoverChoice(cover, id);
  } catch (e) {
    // Capa escolhida da internet/arquivo que falhou: avisa em vez de
    // publicar sem a capa que o admin escolheu. Extraída do PDF é opcional.
    if (cover.kind === "remote" || cover.kind === "file") {
      await deleteObject(storagePath).catch(() => undefined);
      throw new Error(
        `Não consegui importar a capa escolhida: ${e instanceof Error ? e.message : "erro"}. ` +
        "O livro não foi publicado; tente outra capa.",
      );
    }
    coverPath = null;
  }

  const { data, error } = await supabase
    .from("books")
    .insert({
      id,
      title: draft.title.trim() || "Sem título",
      author: draft.author.trim() || "Autor desconhecido",
      category: draft.category.trim() || "Acervo da Comunidade",
      year: draft.year ?? null,
      description: draft.description?.trim() || null,
      pages: draft.pages ?? null,
      storage_path: storagePath,
      cover_path: coverPath,
      cover_color: colorForSeed(file.name),
      isbn: draft.isbn ?? null,
      openlibrary_work_key: draft.openLibraryWorkKey ?? null,
      openlibrary_edition_key: draft.openLibraryEditionKey ?? null,
      created_by: createdBy,
    })
    .select("*")
    .single();
  if (error) {
    // Não deixa PDF órfão no R2 se o insert for recusado (ex.: RLS).
    await Promise.allSettled([
      deleteObject(storagePath),
      ...(coverPath ? [deleteObject(coverPath)] : []),
    ]);
    throw new Error(
      `O PDF subiu, mas o cadastro foi recusado: ${error.message}. ` +
      "Confira se o seu Discord ID está na tabela admins (docs/SUPABASE.md).",
    );
  }
  return mapBookRow(data as BookRow);
}

export async function updateBookRow(
  id: string,
  patch: Partial<BookDraft> & { coverColor?: string },
): Promise<void> {
  const { error } = await getSupabase().from("books").update({
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.author !== undefined ? { author: patch.author } : {}),
    ...(patch.category !== undefined ? { category: patch.category } : {}),
    ...(patch.year !== undefined ? { year: patch.year ?? null } : {}),
    ...(patch.description !== undefined ? { description: patch.description ?? null } : {}),
    ...(patch.coverColor !== undefined ? { cover_color: patch.coverColor } : {}),
  }).eq("id", id);
  if (error) throw new Error(`Não consegui salvar: ${error.message}`);
}

export async function deleteBookRow(book: LibraryBook): Promise<void> {
  const supabase = getSupabase();
  const paths = [book.storagePath, book.coverPath].filter((p): p is string => Boolean(p));
  for (const path of paths) {
    await deleteObject(path); // Worker confere admin; erro sobe com mensagem clara
  }
  const { error } = await supabase.from("books").delete().eq("id", book.id);
  if (error) throw new Error(`Não consegui excluir o cadastro: ${error.message}`);
}

/** Troca a capa de um livro já publicado (extraída/internet/arquivo/nenhuma). */
export async function updateBookCover(
  book: LibraryBook,
  cover: CoverChoice,
): Promise<void> {
  if (!r2Configured) throw new Error(R2_PENDING_MESSAGE);
  const stamp = Date.now().toString(36);
  const newPath = cover.kind === "none"
    ? null
    : await uploadCoverChoice(cover, `${book.id}-${stamp}`);
  const { error } = await getSupabase()
    .from("books").update({ cover_path: newPath }).eq("id", book.id);
  if (error) {
    if (newPath) await deleteObject(newPath).catch(() => undefined);
    throw new Error(`Não consegui salvar a capa: ${error.message}`);
  }
  if (book.coverPath && book.coverPath !== newPath) {
    await deleteObject(book.coverPath).catch(() => undefined);
  }
}
