/**
 * Erro de retorno do login (Supabase Auth / Discord OAuth).
 *
 * Quando o login falha, o Supabase devolve o usuário para o site com
 * parâmetros como:
 *   ?error=server_error&error_code=unexpected_failure&error_description=...
 * (às vezes duplicados no fragmento #error=...). Sem tratamento, o site
 * voltava deslogado e em silêncio. Aqui traduzimos isso para uma mensagem
 * amigável em português e limpamos os parâmetros da URL.
 */

export interface AuthErrorInfo {
  /** Mensagem principal, amigável, para a tela de entrada. */
  message: string;
  /** Resumo curto e sanitizado do detalhe, quando ajuda a diagnosticar. */
  detail?: string;
}

const ERROR_KEYS = ["error", "error_code", "error_description", "auth"] as const;

function paramsFrom(search: string, hash: string): URLSearchParams {
  const merged = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  // O fragmento pode ser rota do app (#/admin) — nesse caso não é erro.
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  if (fragment && !fragment.startsWith("/")) {
    for (const [key, value] of new URLSearchParams(fragment)) {
      if (!merged.has(key)) merged.set(key, value);
    }
  }
  return merged;
}

/** Resume a descrição técnica sem expor o texto cru inteiro. */
function summarize(description: string | null): string | undefined {
  if (!description) return undefined;
  const clean = description
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return undefined;
  if (/exchange external code|invalid_grant|invalid_client/i.test(clean)) {
    return "O Discord não confirmou a autorização (configuração do login).";
  }
  if (/email.*(confirm|verif)|confirm.*email/i.test(clean)) {
    return "O e-mail da conta ainda não foi confirmado.";
  }
  return clean.length > 140 ? `${clean.slice(0, 137)}…` : clean;
}

/**
 * Lê os parâmetros de erro de autenticação da query/fragmento.
 * Retorna null quando não há erro (retorno normal do login).
 */
export function parseAuthError(search: string, hash: string): AuthErrorInfo | null {
  const params = paramsFrom(search, hash);
  const legacy = params.get("auth");
  if (legacy === "not-member") {
    return {
      message:
        "Sua conta Discord não é membro do servidor da comunidade. " +
        "Peça um convite ao bibliotecário.",
    };
  }
  if (legacy === "denied") {
    return { message: "O login foi cancelado no Discord. Quando quiser, tente de novo." };
  }
  if (legacy === "failed" || legacy === "invalid-state") {
    return { message: "O login não se completou. Tente novamente." };
  }

  const error = params.get("error");
  const code = params.get("error_code");
  if (!error && !code) return null;

  const detail = summarize(params.get("error_description"));
  if (error === "access_denied" || code === "access_denied") {
    return {
      message: "O login foi cancelado no Discord. Quando quiser, tente de novo.",
      detail,
    };
  }
  return {
    message:
      "Não consegui concluir o login com o Discord. " +
      "Tente novamente em instantes; se continuar, avise o bibliotecário.",
    detail,
  };
}

/** URL sem os parâmetros de erro (preserva rota no fragmento e o resto). */
export function cleanAuthErrorUrl(url: string): string {
  const parsed = new URL(url);
  for (const key of ERROR_KEYS) parsed.searchParams.delete(key);
  const fragment = parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash;
  if (fragment && !fragment.startsWith("/")) {
    const fragmentParams = new URLSearchParams(fragment);
    let touched = false;
    for (const key of ERROR_KEYS) {
      if (fragmentParams.has(key)) {
        fragmentParams.delete(key);
        touched = true;
      }
    }
    if (touched) {
      const rest = fragmentParams.toString();
      parsed.hash = rest ? `#${rest}` : "";
    }
  }
  return parsed.pathname + parsed.search + parsed.hash;
}

let captured: AuthErrorInfo | null | undefined;

/**
 * Captura o erro da URL atual uma única vez e limpa os parâmetros com
 * history.replaceState, para o erro não reaparecer a cada reload.
 */
export function captureAuthErrorFromUrl(): AuthErrorInfo | null {
  if (captured !== undefined) return captured;
  captured = parseAuthError(window.location.search, window.location.hash);
  if (captured) {
    window.history.replaceState(
      null,
      "",
      cleanAuthErrorUrl(window.location.href),
    );
  }
  return captured;
}
