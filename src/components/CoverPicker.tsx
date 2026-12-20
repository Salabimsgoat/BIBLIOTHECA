import { useState } from "react";
import { BookOpen, Globe, ImageUp, RotateCcw, Search } from "lucide-react";
import {
  coverPreviewUrl, searchCovers,
  type CoverCandidate, type CoverChoice,
} from "../lib/covers";

/**
 * Escolha da capa no painel admin.
 * Padrão: capa extraída da 1ª página do PDF. Alternativas: buscar na
 * internet (Open Library / Google Books), colar URL ou enviar imagem.
 * A escolhida é importada para o Supabase Storage ao publicar/salvar — sem hotlink.
 */
export function CoverPicker({
  title, author, extractedDataUrl, choice, onChange, disabled,
}: {
  title: string;
  author: string;
  extractedDataUrl: string | null;
  choice: CoverChoice;
  onChange: (choice: CoverChoice) => void;
  disabled?: boolean;
}) {
  const [candidates, setCandidates] = useState<CoverCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [pastedUrl, setPastedUrl] = useState("");
  const preview = coverPreviewUrl(choice);

  const runSearch = async () => {
    setSearching(true);
    setSearchError(null);
    setSearchNotice(null);
    try {
      const { candidates: found, errors, notices } = await searchCovers(title, author);
      setCandidates(found);
      // Falha de UMA fonte (ex.: Google Books 429) é só aviso discreto;
      // erro mesmo, só se todas as fontes falharem.
      if (notices.length) setSearchNotice(notices.join(" "));
      if (!found.length) {
        setSearchError(
          errors.length
            ? `Busca falhou: ${errors.join(" · ")} Tente de novo em instantes, cole uma URL ou envie uma imagem.`
            : "Nenhuma capa encontrada para esse título/autor. Tente colar uma URL ou enviar uma imagem.",
        );
      }
    } catch (e) {
      setSearchError(e instanceof Error ? e.message : "Erro na busca de capas.");
    } finally {
      setSearching(false);
    }
  };

  const sourceLabel =
    choice.kind === "extracted" ? "Capa extraída do PDF"
    : choice.kind === "remote" ? "Capa da internet (será importada para o Storage)"
    : choice.kind === "file" ? "Imagem enviada do computador (vai para o Storage)"
    : "Sem capa — cor procedural da estante";

  return (
    <div className="rounded border border-[var(--border)] bg-black/20 p-3">
      <div className="flex gap-3">
        {preview ? (
          <img src={preview} alt="Prévia da capa escolhida"
            className="h-32 w-24 shrink-0 rounded object-cover" />
        ) : (
          <div className="flex h-32 w-24 shrink-0 flex-col items-center justify-center gap-1 rounded bg-[var(--surface)] px-1 text-center">
            <BookOpen className="size-6 text-[var(--gold)]" />
            <span className="text-[10px] opacity-60">sem capa</span>
          </div>
        )}
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-display tracking-widest text-[var(--gold)] uppercase">Capa do livro</p>
          <p className="mt-1 opacity-80">{sourceLabel}</p>
          {!extractedDataUrl ? (
            <p className="mt-1 text-xs opacity-65">
              Não consegui extrair a capa deste PDF (página não renderizável).
              Busque uma na internet, cole uma URL, envie uma imagem — ou deixe a
              capa procedural.
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={disabled || searching || !title.trim()}
              onClick={() => void runSearch()}
              className="flex cursor-pointer items-center gap-1.5 rounded border border-[var(--gold)] px-2.5 py-1.5 text-xs text-[var(--gold)] transition hover:bg-white/5 disabled:opacity-40">
              <Search className="size-3.5" />
              {searching ? "Buscando…" : "Buscar capa na internet"}
            </button>
            <label className="flex cursor-pointer items-center gap-1.5 rounded border border-[var(--border)] px-2.5 py-1.5 text-xs transition hover:border-[var(--gold)]">
              <ImageUp className="size-3.5" /> Enviar imagem
              <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden"
                disabled={disabled}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  if (file.size > 5 * 1024 * 1024) {
                    setSearchError("Imagem maior que 5 MB.");
                    return;
                  }
                  onChange({ kind: "file", blob: file, previewUrl: URL.createObjectURL(file) });
                }} />
            </label>
            {extractedDataUrl && choice.kind !== "extracted" ? (
              <button type="button" disabled={disabled}
                onClick={() => onChange({ kind: "extracted", dataUrl: extractedDataUrl })}
                className="flex cursor-pointer items-center gap-1.5 rounded border border-[var(--border)] px-2.5 py-1.5 text-xs transition hover:border-[var(--gold)] disabled:opacity-40">
                <RotateCcw className="size-3.5" /> Voltar à capa do PDF
              </button>
            ) : null}
            {choice.kind !== "none" ? (
              <button type="button" disabled={disabled}
                onClick={() => onChange({ kind: "none" })}
                className="cursor-pointer rounded border border-[var(--border)] px-2.5 py-1.5 text-xs opacity-80 transition hover:opacity-100 disabled:opacity-40">
                Sem capa
              </button>
            ) : null}
          </div>
          <form className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const url = pastedUrl.trim();
              if (/^https?:\/\//i.test(url)) {
                onChange({ kind: "remote", url });
                setSearchError(null);
              } else {
                setSearchError("Cole uma URL http/https de imagem válida.");
              }
            }}>
            <input value={pastedUrl} onChange={(e) => setPastedUrl(e.target.value)}
              placeholder="…ou cole a URL de uma capa da internet"
              aria-label="URL da capa"
              className="min-w-0 flex-1 rounded border border-[var(--border)] bg-black/30 px-2 py-1.5 text-xs outline-none focus:border-[var(--gold)]" />
            <button type="submit" disabled={disabled || !pastedUrl.trim()}
              className="flex shrink-0 cursor-pointer items-center gap-1 rounded border border-[var(--border)] px-2.5 py-1.5 text-xs transition hover:border-[var(--gold)] disabled:opacity-40">
              <Globe className="size-3.5" /> Usar URL
            </button>
          </form>
        </div>
      </div>

      {searchError ? (
        <p role="alert" className="mt-2 text-xs text-red-200">{searchError}</p>
      ) : null}
      {searchNotice ? (
        <p className="mt-2 text-xs opacity-60">{searchNotice}</p>
      ) : null}

      {candidates.length ? (
        <div className="mt-3">
          <p className="text-xs tracking-widest uppercase opacity-60">
            Capas encontradas — clique para escolher
          </p>
          <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
            {candidates.map((candidate) => {
              const selected = choice.kind === "remote" && choice.url === candidate.url;
              return (
                <button key={candidate.url} type="button" disabled={disabled}
                  title={`${candidate.label} (${candidate.source})`}
                  aria-label={`Usar capa de ${candidate.label} (${candidate.source})`}
                  aria-pressed={selected}
                  onClick={() => onChange({ kind: "remote", url: candidate.url })}
                  className={`shrink-0 cursor-pointer rounded border-2 p-0.5 transition ${
                    selected ? "border-[var(--gold)]" : "border-transparent hover:border-[var(--border)]"
                  }`}>
                  <img src={candidate.thumbUrl} alt="" loading="lazy"
                    className="h-28 w-20 rounded object-cover" />
                  <span className="mt-0.5 block max-w-20 truncate text-[10px] opacity-60">
                    {candidate.source}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
