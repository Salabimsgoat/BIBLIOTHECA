import assert from "node:assert/strict";
import test from "node:test";
import { cleanAuthErrorUrl, parseAuthError } from "./auth-error";

test("erro do Supabase na query vira mensagem amigável", () => {
  const info = parseAuthError(
    "?error=server_error&error_code=unexpected_failure" +
      "&error_description=Unable+to+exchange+external+code%3A+4%2F0AfJohXn",
    "",
  );
  assert.ok(info);
  assert.match(info.message, /Não consegui concluir o login com o Discord/);
  assert.match(info.detail ?? "", /não confirmou a autorização/);
  assert.doesNotMatch(info.detail ?? "", /4\/0AfJohXn/);
});

test("erro duplicado no fragmento também é capturado", () => {
  const info = parseAuthError(
    "",
    "#error=server_error&error_code=unexpected_failure&error_description=Database+error",
  );
  assert.ok(info);
  assert.match(info.message, /login com o Discord/);
  assert.equal(info.detail, "Database error");
});

test("cancelamento no Discord tem mensagem própria", () => {
  const info = parseAuthError("?error=access_denied&error_code=access_denied", "");
  assert.match(info?.message ?? "", /cancelado no Discord/);
});

test("parâmetro legado auth continua funcionando", () => {
  assert.match(parseAuthError("?auth=not-member", "")?.message ?? "", /não é membro/);
  assert.match(parseAuthError("?auth=denied", "")?.message ?? "", /cancelado/);
});

test("sem erro retorna null e rota no fragmento não é erro", () => {
  assert.equal(parseAuthError("", ""), null);
  assert.equal(parseAuthError("?code=abc", "#/admin"), null);
});

test("cleanAuthErrorUrl remove só os parâmetros de erro", () => {
  assert.equal(
    cleanAuthErrorUrl(
      "https://salabimsgoat.github.io/BIBLIOTHECA/?error=server_error" +
        "&error_code=unexpected_failure&error_description=x&foo=1" +
        "#error=server_error",
    ),
    "/BIBLIOTHECA/?foo=1",
  );
  assert.equal(
    cleanAuthErrorUrl("https://salabimsgoat.github.io/BIBLIOTHECA/?auth=denied#/admin"),
    "/BIBLIOTHECA/#/admin",
  );
});
