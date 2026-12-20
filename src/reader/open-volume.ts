/**
 * Abertura do volume sem tela preta muda: toda etapa (link assinado,
 * download, PDF.js) tem teto de tempo e erro amigável em português.
 * Antes, um fetch/worker travado deixava o leitor esperando para sempre
 * atrás do painel escuro da transição — sem mensagem e sem saída.
 */

export class OpenTimeoutError extends Error {
  constructor(stage: string, ms: number) {
    super(`Tempo esgotado ao ${stage} (${Math.round(ms / 1000)}s).`);
    this.name = "OpenTimeoutError";
  }
}

/** Rejeita se a promessa não resolver em `ms`; a original segue ignorada. */
export function withTimeout<T>(promise: Promise<T>, ms: number, stage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new OpenTimeoutError(stage, ms)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

/** Status em que vale gerar uma signed URL nova e tentar outra vez. */
export function isRetryableDownloadStatus(status: number): boolean {
  // 400/401/403: link assinado expirado/inválido; 408/429/5xx: transitório.
  return status === 400 || status === 401 || status === 403
    || status === 408 || status === 429 || status >= 500;
}

/** Mensagem amigável para a tela de erro do leitor (sem jargão cru). */
export function friendlyOpenError(error: unknown): string {
  if (error instanceof OpenTimeoutError) {
    return "A abertura demorou demais e foi interrompida. "
      + "Pode ser a conexão ou um PDF muito pesado — tente de novo.";
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/abort/i.test(message)) {
    return "O download do PDF foi interrompido por demora. Tente de novo.";
  }
  if (/failed to fetch|networkerror|load failed/i.test(message)) {
    return "Falha de rede ao baixar o PDF. Confira a conexão e tente de novo.";
  }
  if (/invalid pdf|missing pdf|unexpected response|not a pdf/i.test(message)) {
    return "O arquivo deste volume não pôde ser lido como PDF. "
      + "Avise o bibliotecário para conferir o upload.";
  }
  if (/password/i.test(message)) {
    return "Este PDF é protegido por senha e não abre no leitor.";
  }
  return message || "Não foi possível abrir este PDF.";
}

/** Tetos por etapa da abertura (ms). */
export const OPEN_TIMEOUTS = {
  /** signed URL + download do arquivo inteiro */
  download: 60_000,
  /** PDF.js interpretando o documento */
  parse: 30_000,
  /** aviso de "demorando" na tela de carregamento */
  slowNotice: 6_000,
} as const;
