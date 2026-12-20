import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Heart, LogIn, LogOut, Search, Settings, Upload } from "lucide-react";
import {
  BriefingBookshelf, type BriefingBookshelfHandle,
} from "./components/BriefingBookshelf";
import { BriefingOpenOverlay, ReaderErrorBoundary } from "./components/BriefingOpenOverlay";
import type {
  AdminActions, DriveFolder, DriveStatus,
} from "./components/AdminPanel";

// Leitor PDF e painel admin em chunks separados: a estante abre leve.
const AdminPanel = lazy(() =>
  import("./components/AdminPanel").then((m) => ({ default: m.AdminPanel })),
);
const PdfReader = lazy(() =>
  import("./reader/PdfReader").then((m) => ({ default: m.PdfReader })),
);
const SupabaseAdmin = lazy(() =>
  import("./components/SupabaseAdmin").then((m) => ({ default: m.SupabaseAdmin })),
);
import {
  DEFAULT_CATEGORIES, SEED_BOOKS, THEME_PRESETS, filterBooks, loadLocal, saveLocal,
  type LibraryBook, type LibraryTheme, type LogEntry, type ReadingProgress, type SortMode,
} from "./lib/library";
import {
  deleteUploadedBook, getUploadedFile, listUploadedBooks, saveUploadedBook, updateUploadedBook,
} from "./lib/store";
import { colorForSeed, titleFromFilename } from "./lib/library";
import {
  checkIsAdmin, fetchCatalog, fetchPersonalLibrary, getSupabase, profileFromUser,
  signInWithDiscord, signOutSupabase, signedPdfUrl, supabaseConfigured,
  syncPersonalLibrary, type SessionProfile,
} from "./lib/supabase";
import { captureAuthErrorFromUrl } from "./lib/auth-error";
import { OPEN_TIMEOUTS, isRetryableDownloadStatus } from "./reader/open-volume";
import type { BookOpenTransition, ShelfMode } from "./shelf/BriefingShelfEngine";

// Backend (login Discord + Drive universal). Em dev, o padrão é o servidor
// local. Em produção sem VITE_API_URL — ex.: GitHub Pages, que só serve o
// frontend estático — não há backend: API_URL fica vazia e o site abre em
// demonstração rotulada, sem tentar falar com o localhost do visitante.
const API_URL = (
  (import.meta.env.VITE_API_URL as string | undefined)?.trim().replace(/\/+$/, "") ||
  (import.meta.env.DEV ? "http://localhost:8787" : "")
);
const COMMUNITY_SHELF = "Acervo da Comunidade";

interface AuthStatus {
  configured: boolean;
  missing?: string[];
  required: boolean;
  guildRestricted?: boolean;
  devAuthEnabled?: boolean;
  adminConfigured?: boolean;
}
interface SessionUser {
  discordId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  isDev?: boolean;
  isAdmin?: boolean;
}

type Overrides = Record<string, Partial<LibraryBook>>;

export default function App() {
  const [view, setView] = useState<"library" | "admin">(
    () => (window.location.hash.startsWith("#/admin") ? "admin" : "library"),
  );
  const [theme, setTheme] = useState<LibraryTheme>(() => loadLocal("theme", THEME_PRESETS[0]!));
  const [uploads, setUploads] = useState<LibraryBook[]>([]);
  const [driveBooks, setDriveBooks] = useState<LibraryBook[]>([]);
  const [supabaseBooks, setSupabaseBooks] = useState<LibraryBook[]>([]);
  const [profile, setProfile] = useState<SessionProfile | null>(null);
  const [overrides, setOverrides] = useState<Overrides>(() => loadLocal("overrides", {}));
  const [hidden, setHidden] = useState<string[]>(() => loadLocal("hidden", []));
  const [categories, setCategories] = useState<string[]>(
    () => loadLocal("categories", [...DEFAULT_CATEGORIES, COMMUNITY_SHELF]),
  );
  const [favorites, setFavorites] = useState<string[]>(() => loadLocal("favorites", []));
  const [progress, setProgress] = useState<Record<string, ReadingProgress>>(
    () => loadLocal("progress", {}),
  );
  const [bookmarks, setBookmarks] = useState<Record<string, number[]>>(
    () => loadLocal("bookmarks", {}),
  );
  const [logs, setLogs] = useState<LogEntry[]>(() => loadLocal("logs", []));
  const [toast, setToast] = useState<string | null>(null);

  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [sort, setSort] = useState<SortMode>("title"); // padrão: ordem alfabética
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [mode, setMode] = useState<ShelfMode>("browse");
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [transition, setTransition] = useState<BookOpenTransition | null>(null);
  const shelfRef = useRef<BriefingBookshelfHandle>(null);

  /* Drive */
  const [driveStatus, setDriveStatus] = useState<DriveStatus | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [driveBusy, setDriveBusy] = useState<string | null>(null);
  const [folders, setFolders] = useState<DriveFolder[]>([]);
  const [adminToken, setAdminTokenState] = useState(
    () => sessionStorage.getItem("bibliotheca:admin-token") ?? "",
  );

  /* login Discord + catálogo compartilhado do Drive universal */
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [sessionUser, setSessionUser] = useState<SessionUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const librarySyncedFor = useRef<string | null>(null);
  const overrideTimers = useRef<Record<string, number>>({});

  const log = useCallback((kind: string, message: string) => {
    setLogs((prev) => {
      const next = [...prev, { at: new Date().toISOString(), kind, message }].slice(-200);
      saveLocal("logs", next);
      return next;
    });
  }, []);

  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 4200);
  }, []);

  /* rota por hash */
  useEffect(() => {
    const onHash = () =>
      setView(window.location.hash.startsWith("#/admin") ? "admin" : "library");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  /* persistências */
  useEffect(() => saveLocal("theme", theme), [theme]);
  useEffect(() => saveLocal("overrides", overrides), [overrides]);
  useEffect(() => saveLocal("hidden", hidden), [hidden]);
  useEffect(() => saveLocal("categories", categories), [categories]);
  useEffect(() => saveLocal("favorites", favorites), [favorites]);
  useEffect(() => saveLocal("progress", progress), [progress]);
  useEffect(() => saveLocal("bookmarks", bookmarks), [bookmarks]);

  /* busca com debounce (evita remontar a cena 3D a cada tecla) */
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(queryInput), 350);
    return () => window.clearTimeout(t);
  }, [queryInput]);

  useEffect(() => { setActiveIndex(0); }, [query, category, sort, favoritesOnly]);

  /* uploads locais */
  useEffect(() => {
    void listUploadedBooks().then(setUploads);
  }, []);

  const applyOverrides = useCallback(
    (book: LibraryBook): LibraryBook => ({ ...book, ...overrides[book.id] }),
    [overrides],
  );

  // Acervo compartilhado (Drive universal) substitui o acervo-semente de
  // demonstração. Logado sem sync ainda = estante vazia honesta, sem seed.
  const sharedMode = driveBooks.length > 0 || Boolean(sessionUser) || supabaseConfigured;
  const allBooks = useMemo(
    () => [...(sharedMode ? [] : SEED_BOOKS), ...uploads, ...driveBooks, ...supabaseBooks]
      .map(applyOverrides),
    [sharedMode, uploads, driveBooks, supabaseBooks, applyOverrides],
  );
  const visibleBooks = useMemo(
    () => allBooks.filter((b) => !hidden.includes(b.id)),
    [allBooks, hidden],
  );
  const hiddenBooks = useMemo(
    () => allBooks.filter((b) => hidden.includes(b.id)),
    [allBooks, hidden],
  );
  const allCategories = useMemo(() => {
    const set = new Set(categories);
    visibleBooks.forEach((b) => set.add(b.category));
    return [...set];
  }, [categories, visibleBooks]);

  const filtered = useMemo(
    () => filterBooks(
      visibleBooks,
      { query, category, favoritesOnly, sort },
      new Set(favorites),
    ),
    [visibleBooks, query, category, favoritesOnly, sort, favorites],
  );
  const activeBook = filtered[Math.min(activeIndex, Math.max(filtered.length - 1, 0))];
  const openBook = openIndex !== null ? filtered[openIndex] : undefined;
  const isReading = mode === "open" || mode === "focusing" || mode === "returning";

  const handleModeChange = useCallback((next: ShelfMode, selected: number | null) => {
    setMode(next);
    if (next === "open" && selected !== null) setOpenIndex(selected);
    if (next === "focusing" && selected !== null) setOpenIndex(selected);
    if (next === "browse") {
      setOpenIndex(null);
      setTransition(null);
    }
  }, []);

  /* ---------- catálogo: upload/edição/categorias ---------- */

  const handleUpload = useCallback(async (files: FileList, targetCategory: string) => {
    let added = 0;
    for (const file of Array.from(files)) {
      if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
        notify(`“${file.name}” não é um PDF.`);
        continue;
      }
      try {
        const { extractPdfMeta } = await import("./lib/pdf");
        const meta = await extractPdfMeta(file);
        const book: LibraryBook = {
          id: `upload-${crypto.randomUUID()}`,
          title: meta.title ?? titleFromFilename(file.name),
          author: meta.author ?? "Autor desconhecido",
          category: targetCategory,
          pages: meta.pages,
          source: "upload",
          coverImage: meta.coverDataUrl,
          coverColor: colorForSeed(file.name),
          addedAt: new Date().toISOString(),
          provenance: `Enviado localmente (${file.name}) — guardado neste navegador`,
        };
        await saveUploadedBook(book, file);
        setUploads((prev) => [...prev, book]);
        added++;
        log("upload", `“${book.title}” (${meta.pages} págs.) entrou para ${targetCategory}.`);
      } catch (e) {
        notify(`Não consegui ler “${file.name}”: ${e instanceof Error ? e.message : "erro"}`);
        log("erro", `Falha no upload de ${file.name}.`);
      }
    }
    if (added) notify(added === 1 ? "Volume adicionado à estante." : `${added} volumes adicionados à estante.`);
  }, [log, notify]);

  const editBook = useCallback((book: LibraryBook, patch: Partial<LibraryBook>) => {
    if (book.source === "drive" && book.driveId) {
      // Correção do bibliotecário: aplica já na tela e persiste como
      // override no backend (sobrevive à próxima sincronização do Drive).
      const updated = { ...book, ...patch };
      setDriveBooks((prev) => prev.map((b) => (b.id === book.id ? updated : b)));
      window.clearTimeout(overrideTimers.current[book.id]);
      overrideTimers.current[book.id] = window.setTimeout(() => {
        void fetch(`${API_URL}/api/admin/books/${encodeURIComponent(book.driveId!)}/override`, {
          method: "PUT",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(adminToken ? { "x-admin-token": adminToken } : {}),
          },
          body: JSON.stringify({
            title: updated.title, author: updated.author, category: updated.category,
            year: updated.year, description: updated.description,
            coverImage: updated.coverImage ?? null,
          }),
        }).then((res) => {
          if (!res.ok) {
            notify("Correção aplicada só nesta tela: o backend recusou o override (admin?).");
          }
        }).catch(() => notify("Correção aplicada só nesta tela: backend não alcançado."));
      }, 800);
    } else if (book.source === "upload") {
      const updated = { ...book, ...patch };
      setUploads((prev) => prev.map((b) => (b.id === book.id ? updated : b)));
      void updateUploadedBook(updated);
    } else {
      setOverrides((prev) => ({ ...prev, [book.id]: { ...prev[book.id], ...patch } }));
    }
  }, [adminToken, notify]);

  const deleteBook = useCallback((book: LibraryBook) => {
    if (book.source === "upload") {
      void deleteUploadedBook(book.id);
      setUploads((prev) => prev.filter((b) => b.id !== book.id));
      notify(`“${book.title}” foi excluído deste navegador.`);
    } else {
      setHidden((prev) => [...new Set([...prev, book.id])]);
      notify(`“${book.title}” foi retirado da estante (restaurável no admin).`);
    }
    log("acervo", `Volume retirado: ${book.title}.`);
  }, [log, notify]);

  const renameCategory = useCallback((oldName: string, newName: string) => {
    setCategories((prev) => prev.map((c) => (c === oldName ? newName : c)));
    visibleBooks.filter((b) => b.category === oldName)
      .forEach((b) => editBook(b, { category: newName }));
    if (category === oldName) setCategory(newName);
    log("categorias", `“${oldName}” virou “${newName}”.`);
  }, [visibleBooks, editBook, category, log]);

  const deleteCategory = useCallback((name: string) => {
    if (name === COMMUNITY_SHELF) { notify("A estante da comunidade não pode ser excluída."); return; }
    setCategories((prev) => {
      const next = prev.filter((c) => c !== name);
      return next.includes(COMMUNITY_SHELF) ? next : [...next, COMMUNITY_SHELF];
    });
    visibleBooks.filter((b) => b.category === name)
      .forEach((b) => editBook(b, { category: COMMUNITY_SHELF }));
    if (category === name) setCategory("all");
    log("categorias", `Categoria “${name}” excluída; volumes movidos para ${COMMUNITY_SHELF}.`);
  }, [visibleBooks, editBook, category, log, notify]);

  /* ---------- Google Drive (backend) ---------- */

  const api = useCallback(async (path: string, init?: RequestInit) => {
    if (!API_URL) {
      throw new Error(
        "Sem backend nesta publicação (frontend estático). Login Discord e " +
        "acervo do Drive exigem o servidor Node hospedado — ver README, seção Deploy.",
      );
    }
    const res = await fetch(`${API_URL}${path}`, {
      credentials: "include",
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(adminToken ? { "x-admin-token": adminToken } : {}),
        ...init?.headers,
      },
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(
        typeof data.message === "string" ? data.message : `Backend respondeu ${res.status}.`,
      );
    }
    return data;
  }, [adminToken]);

  const refreshDrive = useCallback(async () => {
    if (supabaseConfigured) {
      // Caminho principal: Supabase (Auth Discord + Postgres + Storage).
      // Sessão/catálogo são cuidados pelo efeito do Supabase abaixo.
      setBackendError(null);
      return;
    }
    if (!API_URL) {
      // Publicação estática (ex.: GitHub Pages): demonstração honesta com o
      // acervo de domínio público, sem chamadas a um backend inexistente e
      // sem fingir login Discord/Drive.
      setAuthStatus(null);
      setSessionUser(null);
      setDriveStatus(null);
      setDriveBooks([]);
      setBackendError(
        "Banco ainda não conectado nesta publicação: a estante começa vazia, " +
        "aguardando a configuração do Supabase (login Discord + acervo). " +
        "Passo a passo em docs/SUPABASE.md — nenhum login é simulado.",
      );
      setAuthLoading(false);
      setCatalogLoading(false);
      return;
    }
    setCatalogLoading(true);
    try {
      const [auth, me, status] = await Promise.all([
        api("/api/auth/status") as Promise<unknown> as Promise<AuthStatus>,
        fetch(`${API_URL}/api/auth/me`, { credentials: "include" })
          .then(async (res) => (res.ok ? ((await res.json()) as { user: SessionUser }).user : null))
          .catch(() => null),
        api("/api/drive/status") as Promise<unknown> as Promise<DriveStatus>,
      ]);
      setAuthStatus(auth);
      setSessionUser(me);
      setDriveStatus(status);
      setBackendError(null);

      if (auth.required && !me) {
        // Acervo protegido: a tela de entrada pede o login Discord.
        setDriveBooks([]);
        return;
      }
      const catalog = await api("/api/catalog");
      const books = (catalog.books as Array<Record<string, unknown>> | undefined) ?? [];
      setDriveBooks(books.map((b) => ({
        id: `drive:${String(b.driveId)}`,
        driveId: String(b.driveId),
        title: String(b.title ?? "Sem título"),
        author: String(b.author ?? "Autor desconhecido"),
        category: String(b.category ?? COMMUNITY_SHELF),
        year: typeof b.year === "number" ? b.year : undefined,
        description: typeof b.description === "string" ? b.description : undefined,
        coverImage: typeof b.coverImage === "string" ? b.coverImage : null,
        source: "drive" as const,
        pdfUrl: `${API_URL}${String(b.contentUrl ?? `/api/books/${String(b.driveId)}/content`)}`,
        coverColor: colorForSeed(String(b.driveId)),
        addedAt: String(b.firstSeenAt ?? new Date().toISOString()),
        provenance: "Drive universal da comunidade (conta única do bibliotecário)",
      })));
    } catch {
      setAuthStatus(null);
      setSessionUser(null);
      setDriveStatus(null);
      setDriveBooks([]);
      setBackendError(
        `Sem resposta de ${API_URL}. A estante fica vazia até o banco ser ` +
        "conectado (Supabase, docs/SUPABASE.md) ou o backend legado subir " +
        "(`npm run server:dev`, docs/DISCORD_E_DRIVE.md).",
      );
    } finally {
      setAuthLoading(false);
      setCatalogLoading(false);
    }
  }, [api]);

  useEffect(() => { void refreshDrive(); }, [refreshDrive]);

  /* ---------- Supabase: sessão Discord, catálogo e biblioteca pessoal ---------- */
  const loadSupabaseCatalog = useCallback(async () => {
    setCatalogLoading(true);
    try {
      setSupabaseBooks(await fetchCatalog());
      setBackendError(null);
    } catch (e) {
      setSupabaseBooks([]);
      setBackendError(e instanceof Error ? e.message : "Não consegui ler o catálogo.");
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!supabaseConfigured) return;
    const supabase = getSupabase();
    let cancelled = false;
    const applySession = async (user: Parameters<typeof profileFromUser>[0] | null) => {
      if (cancelled) return;
      if (!user) {
        setProfile(null);
        setSessionUser(null);
        setSupabaseBooks([]);
        setAuthStatus({ configured: true, required: true });
        setAuthLoading(false);
        setCatalogLoading(false);
        return;
      }
      const isAdmin = await checkIsAdmin().catch(() => false);
      if (cancelled) return;
      const nextProfile = profileFromUser(user, isAdmin);
      setProfile(nextProfile);
      setSessionUser({
        discordId: nextProfile.discordId ?? nextProfile.userId,
        username: nextProfile.username,
        displayName: nextProfile.displayName,
        avatarUrl: nextProfile.avatarUrl,
        isAdmin,
      });
      setAuthStatus({ configured: true, required: true, adminConfigured: true });
      setAuthLoading(false);
      await loadSupabaseCatalog();
      try {
        const remote = await fetchPersonalLibrary();
        if (cancelled) return;
        setFavorites((prev) => [...new Set([...prev, ...remote.favorites])]);
        setProgress((prev) => {
          const merged = { ...prev };
          for (const [id, entry] of Object.entries(remote.progress)) {
            if (!merged[id] || entry.updatedAt > merged[id]!.updatedAt) merged[id] = entry;
          }
          return merged;
        });
        setBookmarks((prev) => {
          const merged = { ...prev };
          for (const [id, pages] of Object.entries(remote.bookmarks)) {
            merged[id] = [...new Set([...(merged[id] ?? []), ...pages])];
          }
          return merged;
        });
      } catch { /* biblioteca pessoal é opcional; catálogo já carregou */ }
    };
    void supabase.auth.getSession()
      .then(({ data }) => applySession(data.session?.user ?? null))
      .catch(() => { if (!cancelled) { setAuthLoading(false); setCatalogLoading(false); } });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      void applySession(session?.user ?? null);
    });
    return () => { cancelled = true; listener.subscription.unsubscribe(); };
  }, [loadSupabaseCatalog]);

  /* espelha favoritos/progresso/marcadores no Supabase (RLS: só os seus) */
  useEffect(() => {
    if (!supabaseConfigured || !profile) return;
    const t = window.setTimeout(() => {
      void syncPersonalLibrary(profile.userId, { favorites, progress, bookmarks })
        .catch(() => undefined);
    }, 800);
    return () => window.clearTimeout(t);
  }, [profile, favorites, progress, bookmarks]);

  const loginDiscord = useCallback(() => {
    if (supabaseConfigured) {
      void signInWithDiscord().catch((e: unknown) =>
        notify(e instanceof Error ? e.message : "Não consegui iniciar o login."));
    }
  }, [notify]);

  /* biblioteca pessoal (favoritos/progresso/marcadores) por usuário Discord */
  useEffect(() => {
    if (!sessionUser || librarySyncedFor.current === sessionUser.discordId) return;
    librarySyncedFor.current = sessionUser.discordId;
    void fetch(`${API_URL}/api/me/library`, { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((remote: {
        favorites?: string[];
        progress?: Record<string, ReadingProgress>;
        bookmarks?: Record<string, number[]>;
      } | null) => {
        if (!remote) return;
        setFavorites((prev) => [...new Set([...prev, ...(remote.favorites ?? [])])]);
        setProgress((prev) => {
          const merged = { ...prev };
          for (const [id, entry] of Object.entries(remote.progress ?? {})) {
            if (!merged[id] || entry.updatedAt > merged[id]!.updatedAt) merged[id] = entry;
          }
          return merged;
        });
        setBookmarks((prev) => {
          const merged = { ...prev };
          for (const [id, pages] of Object.entries(remote.bookmarks ?? {})) {
            merged[id] = [...new Set([...(merged[id] ?? []), ...pages])];
          }
          return merged;
        });
      })
      .catch(() => undefined); // sem backend, segue o fallback local honesto
  }, [sessionUser]);

  useEffect(() => {
    if (!sessionUser || librarySyncedFor.current !== sessionUser.discordId) return;
    const t = window.setTimeout(() => {
      void fetch(`${API_URL}/api/me/library`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorites, progress, bookmarks }),
      }).catch(() => undefined);
    }, 700);
    return () => window.clearTimeout(t);
  }, [sessionUser, favorites, progress, bookmarks]);

  const logout = useCallback(async () => {
    if (supabaseConfigured) {
      await signOutSupabase().catch(() => undefined);
      setProfile(null);
      setSessionUser(null);
      setSupabaseBooks([]);
      notify("Você saiu. Até a próxima leitura.");
      return;
    }
    await fetch(`${API_URL}/api/auth/logout`, { method: "POST", credentials: "include" })
      .catch(() => undefined);
    librarySyncedFor.current = null;
    setSessionUser(null);
    notify("Você saiu. Até a próxima leitura.");
    await refreshDrive();
  }, [notify, refreshDrive]);

  const devLogin = useCallback(async () => {
    const res = await fetch(`${API_URL}/api/auth/dev-login`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Leitor" }),
    }).catch(() => null);
    if (res?.ok) {
      notify("Sessão de desenvolvimento ativa (bypass rotulado, só local).");
      await refreshDrive();
    } else {
      notify("Login de desenvolvimento não está habilitado no servidor.");
    }
  }, [notify, refreshDrive]);

  const driveAction = useCallback(async (busy: string, run: () => Promise<void>) => {
    setDriveBusy(busy);
    try {
      await run();
    } catch (e) {
      notify(e instanceof Error ? e.message : "Erro ao falar com o backend.");
      log("drive", `Erro: ${e instanceof Error ? e.message : "desconhecido"}`);
    } finally {
      setDriveBusy(null);
    }
  }, [log, notify]);

  const adminActions: AdminActions = {
    onUpload: handleUpload,
    onEditBook: editBook,
    onDeleteBook: deleteBook,
    onRestoreBook: (id) => setHidden((prev) => prev.filter((h) => h !== id)),
    onAddCategory: (name) => {
      setCategories((prev) => (prev.includes(name) ? prev : [...prev, name]));
      log("categorias", `Nova categoria: ${name}.`);
    },
    onRenameCategory: renameCategory,
    onDeleteCategory: deleteCategory,
    onThemeChange: setTheme,
    onClearLogs: () => { setLogs([]); saveLocal("logs", []); },
    drive: {
      status: driveStatus,
      backendError,
      busy: driveBusy,
      folders,
      adminToken,
      setAdminToken: (token) => {
        setAdminTokenState(token);
        sessionStorage.setItem("bibliotheca:admin-token", token);
      },
      refresh: refreshDrive,
      connect: () => driveAction("connect", async () => {
        const data = await api("/api/drive/auth-url");
        window.open(String(data.url), "_blank", "noopener");
        notify("Conclua o consentimento no Google e depois clique em “Atualizar estado”.");
        log("drive", "Fluxo de conexão com o Google iniciado.");
      }),
      listFolders: () => driveAction("folders", async () => {
        const data = await api("/api/drive/folders");
        setFolders((data.folders as DriveFolder[] | undefined) ?? []);
      }),
      selectFolder: (folder) => driveAction("folder", async () => {
        await api("/api/drive/folder", {
          method: "POST", body: JSON.stringify({ folderId: folder.id }),
        });
        notify(`Pasta “${folder.name}” selecionada. Agora sincronize.`);
        log("drive", `Pasta publicada: ${folder.name}.`);
        await refreshDrive();
      }),
      sync: () => driveAction("sync", async () => {
        const data = await api("/api/drive/sync", { method: "POST" });
        const counts = data.counts as Record<string, number> | undefined;
        notify(counts
          ? `Sincronizado: ${counts.total} PDFs (+${counts.added} novos, ${counts.updated} atualizados, −${counts.removed} removidos).`
          : "Sincronização concluída.");
        log("drive", `Sincronização: ${JSON.stringify(counts ?? {})}.`);
        await refreshDrive();
      }),
      disconnect: () => driveAction("disconnect", async () => {
        await api("/api/drive/disconnect", { method: "POST" });
        setFolders([]);
        notify("Conta Google desconectada e catálogo do Drive limpo.");
        log("drive", "Conta desconectada.");
        await refreshDrive();
      }),
    },
  };

  /* ---------- leitura ---------- */

  const loadBookData = useCallback(async (book: LibraryBook): Promise<ArrayBuffer> => {
    if (book.source === "upload") {
      const blob = await getUploadedFile(book.id);
      if (!blob) throw new Error("Arquivo não encontrado no IndexedDB deste navegador.");
      return blob.arrayBuffer();
    }
    const fetchPdf = async (url: string, init?: RequestInit) => {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), OPEN_TIMEOUTS.download);
      try {
        return await fetch(url, { ...init, signal: controller.signal });
      } finally {
        window.clearTimeout(timer);
      }
    };
    if (book.source === "supabase" && book.storagePath) {
      // Link assinado pode expirar/ser recusado: gera outro e tenta 1x mais.
      for (let attempt = 0; attempt < 2; attempt++) {
        const url = await signedPdfUrl(book.storagePath);
        const res = await fetchPdf(url);
        if (res.ok) return res.arrayBuffer();
        if (attempt === 0 && isRetryableDownloadStatus(res.status)) continue;
        throw new Error(`Falha ao baixar o PDF (${res.status}).`);
      }
      throw new Error("Falha ao baixar o PDF.");
    }
    if (!book.pdfUrl) throw new Error("Este volume não tem arquivo associado.");
    const res = await fetchPdf(book.pdfUrl, { credentials: "include" });
    if (!res.ok) throw new Error(`Falha ao baixar o PDF (${res.status}).`);
    return res.arrayBuffer();
  }, []);

  const toggleFavorite = useCallback((id: string) => {
    setFavorites((prev) => (prev.includes(id) ? prev.filter((f) => f !== id) : [...prev, id]));
  }, []);

  // Esc sempre devolve à estante, mesmo durante a transição ou se o
  // chunk do leitor ainda estiver baixando (antes, só o leitor ouvia).
  useEffect(() => {
    if (!isReading) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") shelfRef.current?.returnToShelf();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isReading]);

  const themeVars = {
    "--bg": theme.bg,
    "--surface": theme.surface,
    "--gold": theme.gold,
    "--text": theme.text,
    "--border": theme.border,
    "--radius": `${theme.radius}px`,
    fontFamily: theme.fontBody,
  } as React.CSSProperties;

  const controlCls =
    "rounded border border-[var(--border)] bg-black/35 px-2.5 py-1.5 text-sm outline-none focus:border-[var(--gold)]";

  // Erro de retorno do login (Supabase/Discord): capturado uma vez e os
  // parâmetros são limpos da URL — nada de voltar deslogado em silêncio.
  const authError = captureAuthErrorFromUrl();

  // Enquanto consulta sessão/catálogo, não monta a estante (evita flash
  // do acervo-semente antes de saber se o acervo compartilhado exige login).
  if (view === "library" && authLoading) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center bg-[var(--bg)] px-6 text-center text-[var(--text)]" style={themeVars}>
        <style>{`.font-display { font-family: ${theme.fontDisplay}; }`}</style>
        <h1 className="font-display text-3xl tracking-[0.28em] text-[var(--gold)] sm:text-5xl">BIBLIOTHECA</h1>
        <p className="mt-3 tracking-[0.25em] italic opacity-70">In Libris, Lux.</p>
        <p className="mt-8 text-sm tracking-widest opacity-60" role="status">Abrindo as portas da biblioteca…</p>
      </div>
    );
  }

  // Porta da biblioteca: com login Discord exigido e sem sessão, a
  // comunidade vê a tela de entrada — nunca um login simulado.
  if (view === "library" && !authLoading && authStatus?.required && !sessionUser) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center overflow-y-auto bg-[var(--bg)] px-6 py-10 text-center text-[var(--text)]" style={themeVars}>
        <style>{`.font-display { font-family: ${theme.fontDisplay}; }`}</style>
        <p className="text-xs tracking-[0.45em] text-[var(--gold)] uppercase">A biblioteca da comunidade</p>
        <h1 className="mt-4 font-display text-4xl tracking-[0.28em] text-[var(--gold)] sm:text-6xl">BIBLIOTHECA</h1>
        <p className="mt-3 tracking-[0.25em] italic opacity-70">In Libris, Lux.</p>
        <div className="my-8 h-px w-56 bg-[var(--border)]" />
        <p className="max-w-md leading-relaxed opacity-85">
          {supabaseConfigured
            ? "O acervo vive no banco da comunidade, cuidado pelo bibliotecário. " +
              "Entre com o seu Discord e os livros já aparecem identificados, em ordem alfabética."
            : "O acervo vive numa única conta do Google Drive, cuidada pelo bibliotecário. " +
              "Entre com o seu Discord e os livros já aparecem identificados, em ordem alfabética — " +
              "você nunca precisa conectar Drive nenhum."}
        </p>
        {authError ? (
          <div role="alert" className="mt-5 max-w-md rounded border border-[var(--gold)] bg-[var(--surface)] px-4 py-3 text-sm">
            <p>{authError.message}</p>
            {authError.detail ? (
              <p className="mt-1.5 text-xs opacity-70">{authError.detail}</p>
            ) : null}
          </div>
        ) : null}
        {authStatus.configured ? (
          supabaseConfigured ? (
            <button type="button" onClick={loginDiscord}
              className="mt-8 flex cursor-pointer items-center gap-2.5 rounded border border-[var(--gold)] bg-[var(--gold)]/10 px-6 py-3 font-display tracking-[0.2em] text-[var(--gold)] uppercase transition hover:bg-[var(--gold)]/20">
              <LogIn className="size-5" /> Entrar com Discord
            </button>
          ) : (
          <a href={`${API_URL}/api/auth/discord`}
            className="mt-8 flex items-center gap-2.5 rounded border border-[var(--gold)] bg-[var(--gold)]/10 px-6 py-3 font-display tracking-[0.2em] text-[var(--gold)] uppercase transition hover:bg-[var(--gold)]/20">
            <LogIn className="size-5" /> Entrar com Discord
          </a>
          )
        ) : (
          <div className="mt-8 max-w-md rounded border border-[var(--border)] bg-[var(--surface)]/80 px-5 py-4 text-left text-sm">
            <p className="text-[var(--gold)]">Login Discord ainda não configurado no servidor.</p>
            <p className="mt-1.5 opacity-75">
              Faltam: {(authStatus.missing ?? []).join(", ") || "credenciais do Discord"}.
              O passo a passo está em <code>docs/DISCORD_E_DRIVE.md</code> — nenhum acesso é simulado.
            </p>
          </div>
        )}
        {authStatus.devAuthEnabled ? (
          <button type="button" onClick={() => void devLogin()}
            className="mt-4 cursor-pointer rounded border border-dashed border-[var(--border)] px-4 py-2 text-sm opacity-80 transition hover:border-[var(--gold)] hover:text-[var(--gold)]">
            Entrar como usuário de desenvolvimento (bypass local rotulado)
          </button>
        ) : null}
        {!supabaseConfigured ? (
          <a href="#/admin" className="mt-10 text-sm opacity-60 underline-offset-4 transition hover:text-[var(--gold)] hover:underline">
            Sala do bibliotecário
          </a>
        ) : null}
        {toast ? <div role="status" className="fixed bottom-5 left-1/2 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded border border-[var(--gold)] bg-[var(--surface)] px-4 py-3 text-sm shadow-2xl">{toast}</div> : null}
      </div>
    );
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]" style={themeVars}>
      <style>{`.font-display { font-family: ${theme.fontDisplay}; }`}</style>

      {view === "admin" ? (
        supabaseConfigured ? (
          profile?.isAdmin ? (
            <Suspense fallback={<p className="p-10 text-center tracking-widest text-[var(--gold)]">Abrindo a sala do bibliotecário…</p>}>
              <SupabaseAdmin
                profile={profile}
                books={supabaseBooks}
                categories={allCategories}
                onCatalogChange={loadSupabaseCatalog}
                onBack={() => { window.location.hash = "#/"; }}
                notify={notify}
              />
            </Suspense>
          ) : (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <p className="font-display text-2xl tracking-widest text-[var(--gold)]">SALA DO BIBLIOTECÁRIO</p>
              <p className="mt-3 max-w-md opacity-80">
                {profile
                  ? "Sua conta Discord não é admin do acervo. O painel de upload é só do bibliotecário — e a trava é o banco (RLS), não só esta tela."
                  : "Entre com o Discord do bibliotecário para upar livros. Conta comum não vê nem usa este painel."}
              </p>
              {!profile ? (
                <button type="button" onClick={loginDiscord}
                  className="mt-5 flex cursor-pointer items-center gap-2 rounded border border-[var(--gold)] px-4 py-2 text-[var(--gold)]">
                  <LogIn className="size-4" /> Entrar com Discord
                </button>
              ) : null}
              <a href="#/" className="mt-5 text-sm opacity-70 underline-offset-4 hover:text-[var(--gold)] hover:underline">
                Voltar à estante
              </a>
            </div>
          )
        ) : (
        <Suspense fallback={<p className="p-10 text-center tracking-widest text-[var(--gold)]">Abrindo a sala do bibliotecário…</p>}>
        <AdminPanel
          books={visibleBooks}
          hiddenBooks={hiddenBooks}
          categories={allCategories}
          theme={theme}
          logs={logs}
          actions={adminActions}
          onBack={() => { window.location.hash = "#/"; }}
        />
        </Suspense>
        )
      ) : (
        <>
          <header className="relative z-20 border-b border-[var(--border)] bg-[var(--bg)]/92 px-4 pt-4 pb-3 backdrop-blur sm:px-6">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="font-display text-[26px] leading-none tracking-[0.28em] text-[var(--gold)] sm:text-4xl">
                  BIBLIOTHECA
                </h1>
                <p className="mt-1.5 text-sm tracking-[0.22em] italic opacity-70">
                  In Libris, Lux. <span className="hidden sm:inline">· a biblioteca da comunidade</span>
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {sessionUser ? (
                  <span className="flex items-center gap-2 rounded border border-[var(--border)] py-1 pr-1.5 pl-1 text-sm">
                    {sessionUser.avatarUrl ? (
                      <img src={sessionUser.avatarUrl} alt="" className="size-7 rounded-full" />
                    ) : (
                      <span className="flex size-7 items-center justify-center rounded-full bg-[var(--gold)]/20 font-display text-[var(--gold)]">
                        {sessionUser.displayName.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <span className="hidden max-w-36 truncate sm:inline">
                      {sessionUser.displayName}
                      {sessionUser.isDev ? <span className="ml-1 text-xs text-[var(--gold)]">(dev)</span> : null}
                    </span>
                    <button type="button" onClick={() => void logout()} aria-label="Sair"
                      className="cursor-pointer rounded p-1 transition hover:text-[var(--gold)]">
                      <LogOut className="size-4" />
                    </button>
                  </span>
                ) : supabaseConfigured ? (
                  <button type="button" onClick={loginDiscord}
                    className="flex cursor-pointer items-center gap-1.5 rounded border border-[var(--gold)] px-2.5 py-1.5 text-sm text-[var(--gold)] transition hover:bg-[var(--gold)]/10">
                    <LogIn className="size-4" /> <span className="hidden sm:inline">Entrar com Discord</span>
                  </button>
                ) : authStatus?.configured ? (
                  <a href={`${API_URL}/api/auth/discord`}
                    className="flex items-center gap-1.5 rounded border border-[var(--gold)] px-2.5 py-1.5 text-sm text-[var(--gold)] transition hover:bg-[var(--gold)]/10">
                    <LogIn className="size-4" /> <span className="hidden sm:inline">Entrar com Discord</span>
                  </a>
                ) : null}
                {!supabaseConfigured ? (
                <label className="flex cursor-pointer items-center gap-1.5 rounded border border-[var(--border)] px-2.5 py-1.5 text-sm transition hover:border-[var(--gold)] hover:text-[var(--gold)]">
                  <Upload className="size-4" /> <span className="hidden sm:inline">Enviar PDF</span>
                  <input type="file" accept="application/pdf" multiple className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void handleUpload(
                          e.target.files,
                          category !== "all" ? category : COMMUNITY_SHELF,
                        );
                      }
                      e.target.value = "";
                    }} />
                </label>
                ) : null}
                {!supabaseConfigured || profile?.isAdmin ? (
                <a href="#/admin"
                  className="flex items-center gap-1.5 rounded border border-[var(--border)] px-2.5 py-1.5 text-sm transition hover:border-[var(--gold)] hover:text-[var(--gold)]">
                  <Settings className="size-4" /> <span className="hidden sm:inline">Bibliotecário</span>
                </a>
                ) : null}
              </div>
            </div>
            <p className="mt-2.5 text-xs tracking-wide opacity-65" role="status">
              {authLoading || catalogLoading
                ? "Consultando o acervo da comunidade…"
                : supabaseConfigured
                  ? supabaseBooks.length > 0
                    ? `Acervo da comunidade · ${supabaseBooks.length} volumes, em ordem alfabética`
                    : profile?.isAdmin
                      ? "Acervo vazio por enquanto — upe os primeiros PDFs na sala do bibliotecário."
                      : "O acervo ainda está sendo organizado pelo bibliotecário."
                  : driveBooks.length > 0
                    ? `Acervo compartilhado do Drive universal · ${driveBooks.length} volumes identificados, em ordem alfabética`
                    : sessionUser
                      ? "Você entrou, mas o acervo ainda está vazio: aguardando o bibliotecário conectar o Drive universal e sincronizar."
                      : backendError
                        ? "Banco ainda não conectado nesta publicação — a estante começa vazia, sem livros de demonstração."
                        : "Estante vazia. O acervo da comunidade aparece após conectar o banco (docs/SUPABASE.md)."}
            </p>
            <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
              <label className="relative min-w-44 flex-1 sm:max-w-72">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 opacity-50" />
                <input value={queryInput} onChange={(e) => setQueryInput(e.target.value)}
                  placeholder="Buscar título, autor, categoria…"
                  className={`${controlCls} w-full pl-9`} aria-label="Buscar livros" />
              </label>
              <select value={category} onChange={(e) => setCategory(e.target.value)}
                className={controlCls} aria-label="Categoria">
                <option value="all">Todas as estantes</option>
                {allCategories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <select value={sort} onChange={(e) => setSort(e.target.value as SortMode)}
                className={controlCls} aria-label="Ordenar por">
                <option value="title">Alfabética (título)</option>
                <option value="category">Por categoria</option>
                <option value="author">Por autor</option>
                <option value="year">Por ano</option>
                <option value="recent">Mais recentes</option>
              </select>
              <button type="button" onClick={() => setFavoritesOnly((f) => !f)}
                aria-pressed={favoritesOnly}
                className={`${controlCls} flex shrink-0 cursor-pointer items-center gap-1.5 ${favoritesOnly ? "border-[var(--gold)] text-[var(--gold)]" : ""}`}>
                <Heart className="size-4" fill={favoritesOnly ? "currentColor" : "none"} /> Favoritos
              </button>
            </div>
          </header>

          <main className="relative min-h-0 flex-1">
            {filtered.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                <p className="text-xs tracking-[0.4em] text-[var(--gold)] uppercase">In Libris, Lux.</p>
                <p className="mt-3 font-display text-xl tracking-widest text-[var(--gold)] sm:text-2xl">A ESTANTE AGUARDA OS PRIMEIROS VOLUMES</p>
                <div className="my-5 h-px w-44 bg-[var(--border)]" />
                <p className="max-w-md leading-relaxed opacity-75">
                  {query || category !== "all" || favoritesOnly
                    ? "Nenhum volume corresponde à busca. Limpe os filtros para ver a estante inteira."
                    : profile?.isAdmin
                      ? "O acervo começa do zero: upe os primeiros PDFs na sala do bibliotecário e eles aparecem aqui para toda a comunidade, em ordem alfabética."
                      : supabaseConfigured
                        ? "O acervo ainda está sendo organizado pelo bibliotecário. Assim que os primeiros livros forem upados, eles aparecem aqui identificados e em ordem alfabética."
                        : "O banco ainda não foi conectado nesta publicação, então a estante começa vazia — sem livros de demonstração. O passo a passo está em docs/SUPABASE.md."}
                </p>
                {profile?.isAdmin && !query && category === "all" && !favoritesOnly ? (
                  <a href="#/admin"
                    className="mt-5 flex items-center gap-2 rounded border border-[var(--gold)] bg-[var(--gold)]/10 px-4 py-2 font-display text-sm tracking-widest text-[var(--gold)] uppercase transition hover:bg-[var(--gold)]/20">
                    <Upload className="size-4" /> Upar os primeiros PDFs
                  </a>
                ) : null}
                <button type="button"
                  className="mt-5 cursor-pointer rounded border border-[var(--gold)] px-4 py-2 text-[var(--gold)]"
                  onClick={() => {
                    setQueryInput(""); setCategory("all"); setFavoritesOnly(false);
                  }}>
                  Limpar filtros
                </button>
              </div>
            ) : (
              <>
                <BriefingBookshelf
                  ref={shelfRef}
                  books={filtered}
                  sort={sort}
                  activeIndex={activeIndex}
                  onActiveIndexChange={setActiveIndex}
                  onModeChange={handleModeChange}
                  onTransition={(next) =>
                    setTransition((prev) =>
                      prev && prev.expand >= 1 && next.expand >= 1 ? prev : next,
                    )}
                  scene={{ background: theme.bg, shelf: theme.shelf, accent: theme.gold }}
                  reducedPerformance={theme.reducedPerformance}
                  className="absolute inset-0"
                />
                {activeBook && !isReading ? (
                  <section
                    aria-live="polite"
                    className="absolute right-3 bottom-3 left-3 z-20 mx-auto max-w-xl rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]/88 px-3.5 py-3 shadow-2xl backdrop-blur sm:right-6 sm:bottom-4 sm:left-6 sm:px-4 sm:py-3.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[10px] tracking-[0.24em] text-[var(--gold)] uppercase">
                          {activeBook.category}
                          {activeBook.year ? ` · ${activeBook.year}` : ""}
                          {activeBook.pages ? ` · ${activeBook.pages} págs.` : ""}
                        </p>
                        <h2 className="mt-0.5 truncate font-display text-[clamp(0.95rem,2.4vw,1.2rem)] leading-tight">{activeBook.title}</h2>
                        <p className="truncate text-sm italic opacity-75">{activeBook.author}</p>
                      </div>
                      <button type="button" aria-label="Favoritar"
                        aria-pressed={favorites.includes(activeBook.id)}
                        onClick={() => toggleFavorite(activeBook.id)}
                        className="shrink-0 cursor-pointer rounded-full border border-[var(--border)] p-1.5 transition hover:border-[var(--gold)] hover:text-[var(--gold)]">
                        <Heart className="size-4"
                          fill={favorites.includes(activeBook.id) ? "currentColor" : "none"} />
                      </button>
                    </div>
                    {activeBook.description ? (
                      <p className="mt-1.5 line-clamp-2 hidden text-sm leading-snug opacity-80 sm:block">
                        {activeBook.description}
                      </p>
                    ) : null}
                    <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
                      <button type="button"
                        onClick={() => shelfRef.current?.focusBook(activeIndex)}
                        className="flex cursor-pointer items-center gap-1.5 rounded border border-[var(--gold)] bg-[var(--gold)]/10 px-3 py-1.5 font-display text-xs tracking-widest text-[var(--gold)] uppercase transition hover:bg-[var(--gold)]/20">
                        <BookOpen className="size-3.5" />
                        {progress[activeBook.id] && progress[activeBook.id]!.page > 1
                          ? `Continuar · pág. ${progress[activeBook.id]!.page}`
                          : "Ler"}
                      </button>
                      <span className="text-[11px] opacity-55">
                        {Math.min(activeIndex + 1, filtered.length)} de {filtered.length} volumes ·
                        arraste, role ou use ← → · clique no livro para abrir
                      </span>
                    </div>
                  </section>
                ) : null}
                {openBook && isReading ? (
                  <BriefingOpenOverlay mode={mode} transition={transition}>
                    <ReaderErrorBoundary onClose={() => shelfRef.current?.returnToShelf()}>
                    <Suspense fallback={(
                      <div role="status" className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                        <p className="animate-pulse font-display tracking-widest text-[var(--gold)]">Abrindo volume…</p>
                        <button type="button" onClick={() => shelfRef.current?.returnToShelf()}
                          className="mt-4 cursor-pointer rounded border border-[var(--border)] px-4 py-2 text-sm">
                          Voltar à estante
                        </button>
                      </div>
                    )}>
                    <PdfReader
                      book={openBook}
                      loadData={() => loadBookData(openBook)}
                      initialPage={progress[openBook.id]?.page ?? 1}
                      bookmarks={bookmarks[openBook.id] ?? []}
                      onToggleBookmark={(page) =>
                        setBookmarks((prev) => {
                          const list = prev[openBook.id] ?? [];
                          return {
                            ...prev,
                            [openBook.id]: list.includes(page)
                              ? list.filter((p) => p !== page)
                              : [...list, page],
                          };
                        })}
                      onProgress={(page, total) =>
                        setProgress((prev) => {
                          const current = prev[openBook.id];
                          if (current?.page === page && current?.total === total) return prev;
                          return {
                            ...prev,
                            [openBook.id]: { page, total, updatedAt: new Date().toISOString() },
                          };
                        })}
                      onClose={() => shelfRef.current?.returnToShelf()}
                    />
                    </Suspense>
                    </ReaderErrorBoundary>
                  </BriefingOpenOverlay>
                ) : null}
              </>
            )}
          </main>
        </>
      )}

      {toast ? (
        <div role="status"
          className="fixed bottom-5 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded border border-[var(--gold)] bg-[var(--surface)] px-4 py-3 text-center text-sm shadow-2xl">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
