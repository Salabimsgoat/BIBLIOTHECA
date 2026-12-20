import { useMemo, useState } from "react";
import { ArrowLeft, BookOpen, FolderSync, Palette, ScrollText, ShieldAlert, Tags, Upload } from "lucide-react";
import {
  FONT_OPTIONS, THEME_PRESETS, type LibraryBook, type LibraryTheme, type LogEntry,
} from "../lib/library";

export interface DriveStatus {
  configured: boolean;
  missing?: string[];
  adminConfigured?: boolean;
  connected?: boolean;
  account?: { name?: string; email?: string } | null;
  selectedFolder?: { id: string; name: string } | null;
  lastSyncAt?: string | null;
  bookCount?: number;
  pending?: string[];
}
export interface DriveFolder { id: string; name: string }

export interface AdminActions {
  onUpload: (files: FileList, category: string) => Promise<void>;
  onEditBook: (book: LibraryBook, patch: Partial<LibraryBook>) => void;
  onDeleteBook: (book: LibraryBook) => void;
  onRestoreBook: (id: string) => void;
  onAddCategory: (name: string) => void;
  onRenameCategory: (oldName: string, newName: string) => void;
  onDeleteCategory: (name: string) => void;
  onThemeChange: (theme: LibraryTheme) => void;
  onClearLogs: () => void;
  drive: {
    status: DriveStatus | null;
    backendError: string | null;
    busy: string | null;
    folders: DriveFolder[];
    adminToken: string;
    setAdminToken: (token: string) => void;
    refresh: () => Promise<void>;
    connect: () => Promise<void>;
    listFolders: () => Promise<void>;
    selectFolder: (folder: DriveFolder) => Promise<void>;
    sync: () => Promise<void>;
    disconnect: () => Promise<void>;
  };
}

const inputCls =
  "w-full rounded border border-[var(--border)] bg-black/30 px-3 py-2 text-sm outline-none focus:border-[var(--gold)]";
const btnCls =
  "cursor-pointer rounded border border-[var(--gold)] px-3 py-1.5 text-sm text-[var(--gold)] transition hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40";
const sectionCls = "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]/70 p-4 sm:p-6";

function SectionTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <h2 className="mb-4 flex items-center gap-2 font-display text-base tracking-[0.18em] text-[var(--gold)] uppercase">
      {icon} {children}
    </h2>
  );
}

export function AdminPanel({
  books, hiddenBooks, categories, theme, logs, actions, onBack,
}: {
  books: LibraryBook[];
  hiddenBooks: LibraryBook[];
  categories: string[];
  theme: LibraryTheme;
  logs: LogEntry[];
  actions: AdminActions;
  onBack: () => void;
}) {
  const [editingId, setEditingId] = useState<string>("");
  const [uploadCategory, setUploadCategory] = useState(categories[0] ?? "Acervo da Comunidade");
  const [newCategory, setNewCategory] = useState("");
  const [rename, setRename] = useState<Record<string, string>>({});
  const editing = useMemo(
    () => books.find((b) => b.id === editingId) ?? books[0],
    [books, editingId],
  );
  const drive = actions.drive;
  const stats = useMemo(() => ({
    total: books.length,
    seed: books.filter((b) => b.source === "seed").length,
    uploads: books.filter((b) => b.source === "upload").length,
    drive: books.filter((b) => b.source === "drive").length,
    pages: books.reduce((sum, b) => sum + (b.pages ?? 0), 0),
  }), [books]);

  const patchTheme = (patch: Partial<LibraryTheme>) =>
    actions.onThemeChange({ ...theme, ...patch, id: "personalizado", name: "Personalizado" });

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-4 py-6 sm:py-10">
        <button type="button" onClick={onBack}
          className="mb-6 flex cursor-pointer items-center gap-2 text-sm text-[var(--gold)] opacity-80 transition hover:opacity-100">
          <ArrowLeft className="size-4" /> Voltar à estante
        </button>
        <header className="mb-8 text-center">
          <p className="text-xs tracking-[0.4em] text-[var(--gold)] uppercase">Sala do Bibliotecário</p>
          <h1 className="mt-2 font-display text-3xl tracking-[0.12em] sm:text-4xl">ADMINISTRAÇÃO</h1>
          <p className="mx-auto mt-3 max-w-2xl text-sm opacity-70">
            O acervo da comunidade vive numa <strong>única conta do Google Drive</strong> (a conta
            universal), conectada uma só vez aqui pelo bibliotecário. A comunidade entra com
            <strong> login Discord</strong> e vê os livros identificados, em ordem alfabética —
            ninguém conecta Drive próprio. Temas/uploads locais vivem neste navegador; nada é
            simulado: o que depende de credenciais aparece como pendência.
          </p>
        </header>

        <div className="grid gap-6">
          {/* visão geral */}
          <section className={sectionCls}>
            <SectionTitle icon={<BookOpen className="size-5" />}>Visão geral</SectionTitle>
            <div className="grid grid-cols-2 gap-3 text-center sm:grid-cols-5">
              {[
                ["Volumes", stats.total], ["Domínio público", stats.seed],
                ["Enviados aqui", stats.uploads], ["Google Drive", stats.drive],
                ["Páginas", stats.pages.toLocaleString("pt-BR")],
              ].map(([label, value]) => (
                <div key={label} className="rounded border border-[var(--border)] px-2 py-4">
                  <p className="font-display text-2xl text-[var(--gold)]">{value}</p>
                  <p className="mt-1 text-xs tracking-widest uppercase opacity-60">{label}</p>
                </div>
              ))}
            </div>
          </section>

          {/* livros */}
          <section className={sectionCls}>
            <SectionTitle icon={<Upload className="size-5" />}>Livros</SectionTitle>
            <div className="flex flex-wrap items-end gap-3">
              <label className="min-w-52 flex-1 text-sm">
                <span className="mb-1 block opacity-70">Categoria dos novos envios</span>
                <select className={inputCls} value={uploadCategory}
                  onChange={(e) => setUploadCategory(e.target.value)}>
                  {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
              <label className={`${btnCls} inline-block`}>
                Enviar PDFs
                <input type="file" accept="application/pdf" multiple className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void actions.onUpload(e.target.files, uploadCategory);
                    e.target.value = "";
                  }} />
              </label>
            </div>
            <p className="mt-2 text-xs opacity-60">
              Título, autor, nº de páginas e capa são extraídos do PDF (PDF.js). O arquivo fica
              guardado no IndexedDB deste navegador.
            </p>

            {editing ? (
              <div className="mt-6 grid gap-3">
                <label className="text-sm">
                  <span className="mb-1 block opacity-70">Editar volume</span>
                  <select className={inputCls} value={editing.id}
                    onChange={(e) => setEditingId(e.target.value)}>
                    {books.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.title} — {b.author} ({b.source === "seed" ? "domínio público" : b.source === "drive" ? "Drive" : "enviado"})
                      </option>
                    ))}
                  </select>
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-sm">Título
                    <input className={inputCls} value={editing.title}
                      onChange={(e) => actions.onEditBook(editing, { title: e.target.value })} /></label>
                  <label className="text-sm">Autor
                    <input className={inputCls} value={editing.author}
                      onChange={(e) => actions.onEditBook(editing, { author: e.target.value })} /></label>
                  <label className="text-sm">Categoria
                    <select className={inputCls} value={editing.category}
                      onChange={(e) => actions.onEditBook(editing, { category: e.target.value })}>
                      {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select></label>
                  <label className="text-sm">Ano
                    <input className={inputCls} type="number" value={editing.year ?? ""}
                      onChange={(e) => actions.onEditBook(editing, { year: parseInt(e.target.value, 10) || undefined })} /></label>
                  <label className="text-sm sm:col-span-2">Descrição
                    <textarea className={inputCls} rows={2} value={editing.description ?? ""}
                      onChange={(e) => actions.onEditBook(editing, { description: e.target.value })} /></label>
                  <label className="text-sm">Cor da capa (sem imagem)
                    <input className={`${inputCls} h-10`} type="color" value={editing.coverColor}
                      onChange={(e) => actions.onEditBook(editing, { coverColor: e.target.value })} /></label>
                  <label className="text-sm">URL da capa (opcional)
                    <input className={inputCls} placeholder="https://…"
                      value={editing.coverImage?.startsWith("http") ? editing.coverImage : ""}
                      onChange={(e) => actions.onEditBook(editing, { coverImage: e.target.value || null })} /></label>
                </div>
                {editing.provenance ? <p className="text-xs opacity-60">{editing.provenance}</p> : null}
                {editing.source === "drive" ? (
                  <p className="text-xs opacity-60">
                    Correções num livro do Drive universal são salvas no servidor como override
                    e sobrevivem às próximas sincronizações.
                  </p>
                ) : null}
                <div>
                  <button type="button" className="cursor-pointer rounded border border-red-900 px-3 py-1.5 text-sm text-red-300 transition hover:bg-red-950/40"
                    onClick={() => actions.onDeleteBook(editing)}>
                    {editing.source === "upload" ? "Excluir volume enviado" : "Retirar da estante"}
                  </button>
                </div>
              </div>
            ) : null}

            {hiddenBooks.length ? (
              <div className="mt-6">
                <h3 className="mb-2 text-sm tracking-widest uppercase opacity-70">Retirados da estante</h3>
                {hiddenBooks.map((b) => (
                  <div key={b.id} className="flex items-center justify-between gap-3 py-1 text-sm">
                    <span className="truncate opacity-70">{b.title} — {b.author}</span>
                    <button type="button" className={btnCls} onClick={() => actions.onRestoreBook(b.id)}>
                      Restaurar
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          {/* categorias */}
          <section className={sectionCls}>
            <SectionTitle icon={<Tags className="size-5" />}>Categorias (estantes)</SectionTitle>
            <form className="flex gap-2" onSubmit={(e) => {
              e.preventDefault();
              if (newCategory.trim()) { actions.onAddCategory(newCategory.trim()); setNewCategory(""); }
            }}>
              <input className={inputCls} placeholder="Nova categoria…" value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)} />
              <button type="submit" className={btnCls}>Adicionar</button>
            </form>
            <div className="mt-4 grid gap-2">
              {categories.map((category) => (
                <div key={category} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="min-w-44 flex-1">
                    {category}
                    <span className="opacity-50"> · {books.filter((b) => b.category === category).length} volumes</span>
                  </span>
                  <input className="w-44 rounded border border-[var(--border)] bg-black/30 px-2 py-1 outline-none focus:border-[var(--gold)]"
                    placeholder="Renomear para…"
                    value={rename[category] ?? ""}
                    onChange={(e) => setRename({ ...rename, [category]: e.target.value })} />
                  <button type="button" className={btnCls}
                    disabled={!rename[category]?.trim()}
                    onClick={() => actions.onRenameCategory(category, rename[category]!.trim())}>
                    Renomear
                  </button>
                  <button type="button" className="cursor-pointer rounded border border-red-900 px-3 py-1.5 text-red-300 transition hover:bg-red-950/40"
                    onClick={() => actions.onDeleteCategory(category)}>
                    Excluir
                  </button>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs opacity-60">
              Excluir uma categoria move seus volumes para “Acervo da Comunidade”.
            </p>
          </section>

          {/* temas */}
          <section className={sectionCls}>
            <SectionTitle icon={<Palette className="size-5" />}>Editor de temas</SectionTitle>
            <div className="flex flex-wrap gap-2">
              {THEME_PRESETS.map((preset) => (
                <button key={preset.id} type="button"
                  onClick={() => actions.onThemeChange(preset)}
                  className={`cursor-pointer rounded border px-3 py-2 text-sm transition ${theme.id === preset.id ? "border-[var(--gold)] text-[var(--gold)]" : "border-[var(--border)] opacity-80 hover:opacity-100"}`}
                  style={{ background: preset.surface, color: theme.id === preset.id ? undefined : preset.text }}>
                  <span className="mr-2 inline-block size-3 rounded-full align-middle" style={{ background: preset.gold }} />
                  {preset.name}
                </button>
              ))}
            </div>
            <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {([
                ["bg", "Fundo"], ["surface", "Superfícies"], ["gold", "Dourado / destaque"],
                ["text", "Texto"], ["border", "Bordas"], ["shelf", "Madeira da estante 3D"],
              ] as const).map(([key, label]) => (
                <label key={key} className="text-sm">{label}
                  <span className="mt-1 flex items-center gap-2">
                    <input type="color" value={theme[key]} className="h-9 w-12 cursor-pointer bg-transparent"
                      onChange={(e) => patchTheme({ [key]: e.target.value })} />
                    <code className="text-xs opacity-60">{theme[key]}</code>
                  </span>
                </label>
              ))}
              <label className="text-sm">Fonte dos títulos
                <select className={inputCls} value={theme.fontDisplay}
                  onChange={(e) => patchTheme({ fontDisplay: e.target.value })}>
                  {FONT_OPTIONS.map((f) => <option key={f} value={f}>{f.split(",")[0]!.replace(/'/g, "")}</option>)}
                </select></label>
              <label className="text-sm">Fonte do texto
                <select className={inputCls} value={theme.fontBody}
                  onChange={(e) => patchTheme({ fontBody: e.target.value })}>
                  {FONT_OPTIONS.map((f) => <option key={f} value={f}>{f.split(",")[0]!.replace(/'/g, "")}</option>)}
                </select></label>
              <label className="text-sm">Cantos (raio): {theme.radius}px
                <input type="range" min={0} max={16} value={theme.radius} className="mt-2 w-full accent-[var(--gold)]"
                  onChange={(e) => patchTheme({ radius: parseInt(e.target.value, 10) })} /></label>
            </div>
            <label className="mt-4 flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={theme.reducedPerformance} className="accent-[var(--gold)]"
                onChange={(e) => patchTheme({ reducedPerformance: e.target.checked })} />
              Modo de desempenho reduzido (pixel ratio 1, sem sombras na cena 3D)
            </label>
            <p className="mt-3 text-xs opacity-60">
              O tema é aplicado em tempo real, persiste após recarregar e tinge também a cena 3D
              (fundo, madeira e luz de destaque). Por enquanto ele vale para este navegador;
              tema único para toda a comunidade é um passo futuro no backend (ver README).
            </p>
          </section>

          {/* Google Drive */}
          <section className={sectionCls}>
            <SectionTitle icon={<FolderSync className="size-5" />}>Drive universal (acervo de todos)</SectionTitle>
            {drive.backendError ? (
              <div className="rounded border border-[var(--border)] bg-black/25 p-4 text-sm">
                <p className="text-[var(--gold)]">Backend não alcançado.</p>
                <p className="mt-1 opacity-70">{drive.backendError}</p>
                <p className="mt-2 opacity-70">
                  Suba o servidor com <code>npm run server:dev</code> (porta 8787) e configure as
                  credenciais seguindo <code>docs/DISCORD_E_DRIVE.md</code>. Sem isso, nenhum dado é
                  inventado aqui: a estante mostra apenas a demonstração local de domínio público.
                </p>
                <button type="button" className={`${btnCls} mt-3`} onClick={() => void drive.refresh()}>
                  Tentar de novo
                </button>
              </div>
            ) : drive.status ? (
              <div className="grid gap-3 text-sm">
                <p>
                  Estado:{" "}
                  <strong className="text-[var(--gold)]">
                    {!drive.status.configured ? "aguardando credenciais do Google"
                      : drive.status.connected ? `conectado${drive.status.account?.email ? ` (${drive.status.account.email})` : ""}`
                      : "credenciais ok, conta ainda não conectada"}
                  </strong>
                </p>
                {drive.status.pending?.length ? (
                  <ul className="list-inside list-disc opacity-80">
                    {drive.status.pending.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                ) : null}
                {drive.status.selectedFolder ? (
                  <p>Pasta publicada: <strong>{drive.status.selectedFolder.name}</strong>
                    {drive.status.lastSyncAt ? ` · última sincronização ${new Date(drive.status.lastSyncAt).toLocaleString("pt-BR")}` : ""}
                    {typeof drive.status.bookCount === "number" ? ` · ${drive.status.bookCount} PDFs no catálogo` : ""}
                  </p>
                ) : null}
                <label className="max-w-md">Token de administrador (fica só nesta sessão do navegador)
                  <input type="password" className={inputCls} value={drive.adminToken}
                    placeholder="ADMIN_TOKEN definido no servidor"
                    onChange={(e) => drive.setAdminToken(e.target.value)} />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={btnCls} disabled={!drive.status.configured || !!drive.busy}
                    onClick={() => void drive.connect()}>
                    {drive.busy === "connect" ? "Abrindo…" : "Conectar conta Google"}
                  </button>
                  <button type="button" className={btnCls} disabled={!drive.status.connected || !!drive.busy}
                    onClick={() => void drive.listFolders()}>
                    {drive.busy === "folders" ? "Listando…" : "Listar pastas"}
                  </button>
                  <button type="button" className={btnCls} disabled={!drive.status.selectedFolder || !!drive.busy}
                    onClick={() => void drive.sync()}>
                    {drive.busy === "sync" ? "Sincronizando…" : "Sincronizar agora"}
                  </button>
                  <button type="button" className={btnCls} disabled={!!drive.busy}
                    onClick={() => void drive.refresh()}>Atualizar estado</button>
                  {drive.status.connected ? (
                    <button type="button"
                      className="cursor-pointer rounded border border-red-900 px-3 py-1.5 text-red-300 transition hover:bg-red-950/40"
                      disabled={!!drive.busy} onClick={() => void drive.disconnect()}>
                      Desconectar
                    </button>
                  ) : null}
                </div>
                {drive.folders.length ? (
                  <div>
                    <p className="mb-2 opacity-70">Escolha a pasta principal (subpastas viram categorias):</p>
                    <div className="flex flex-wrap gap-2">
                      {drive.folders.map((folder) => (
                        <button key={folder.id} type="button" className={btnCls}
                          disabled={!!drive.busy}
                          onClick={() => void drive.selectFolder(folder)}>
                          {folder.name}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
                <p className="text-xs opacity-60">
                  Só PDFs dentro da pasta escolhida são publicados para a comunidade logada no
                  Discord; título/autor/ano são identificados pelo nome do arquivo e metadados,
                  em ordem alfabética. O leitor busca o arquivo pelo backend, sem expor tokens.
                </p>
              </div>
            ) : (
              <p className="text-sm opacity-70">Consultando o backend…</p>
            )}
          </section>

          {/* usuários e permissões */}
          <section className={sectionCls}>
            <SectionTitle icon={<ShieldAlert className="size-5" />}>Usuários e permissões</SectionTitle>
            <p className="text-sm opacity-80">
              A comunidade entra com <strong>login Discord</strong> (OAuth2 oficial no backend,
              sessão httpOnly). Logado, cada pessoa vê o acervo do Drive universal identificado e
              em ordem alfabética, e seus favoritos, progresso e marcadores ficam salvos por
              usuário no servidor (SQLite). Opcionalmente, <code>DISCORD_GUILD_ID</code> restringe
              a entrada a membros do servidor da comunidade.
            </p>
            <p className="mt-2 text-sm opacity-80">
              Bibliotecário/admin: <code>ADMIN_TOKEN</code> (campo acima) e/ou ids em
              <code> DISCORD_ADMIN_IDS</code>. Sem credenciais Discord configuradas, a tela de
              entrada mostra a pendência — nenhum login é fingido. Configuração completa em
              <code> docs/DISCORD_E_DRIVE.md</code>; quem já entrou pode ser listado em
              <code> GET /api/admin/users</code>.
            </p>
          </section>

          {/* logs */}
          <section className={sectionCls}>
            <SectionTitle icon={<ScrollText className="size-5" />}>Registros</SectionTitle>
            {logs.length === 0 ? (
              <p className="text-sm opacity-60">Nenhum registro ainda.</p>
            ) : (
              <ul className="grid max-h-64 gap-1 overflow-y-auto text-sm">
                {[...logs].reverse().map((log, i) => (
                  <li key={i} className="flex gap-3">
                    <time className="shrink-0 opacity-50">
                      {new Date(log.at).toLocaleString("pt-BR")}
                    </time>
                    <span><span className="text-[var(--gold)]">{log.kind}</span> — {log.message}</span>
                  </li>
                ))}
              </ul>
            )}
            {logs.length ? (
              <button type="button" className={`${btnCls} mt-3`} onClick={actions.onClearLogs}>
                Limpar registros
              </button>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
