import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OpenTimeoutError, friendlyOpenError, isRetryableDownloadStatus, withTimeout,
} from "./open-volume";

test("withTimeout resolve quando a etapa responde a tempo", async () => {
  assert.equal(await withTimeout(Promise.resolve(42), 1000, "baixar o PDF"), 42);
});

test("withTimeout rejeita etapa travada em vez de esperar para sempre", async () => {
  const never = new Promise<number>(() => { /* fetch/worker pendurado */ });
  await assert.rejects(withTimeout(never, 20, "baixar o PDF"), OpenTimeoutError);
});

test("withTimeout propaga o erro original da etapa", async () => {
  await assert.rejects(
    withTimeout(Promise.reject(new Error("boom")), 1000, "abrir o PDF"),
    /boom/,
  );
});

test("signed URL expirada e falhas transitórias merecem nova tentativa", () => {
  for (const status of [400, 401, 403, 408, 429, 500, 503]) {
    assert.equal(isRetryableDownloadStatus(status), true, String(status));
  }
  for (const status of [404, 410, 416]) {
    assert.equal(isRetryableDownloadStatus(status), false, String(status));
  }
});

test("erros viram mensagem amigável em português", () => {
  assert.match(friendlyOpenError(new OpenTimeoutError("baixar o PDF", 60000)), /demorou demais/);
  assert.match(friendlyOpenError(new Error("Failed to fetch")), /Falha de rede/);
  assert.match(friendlyOpenError(new Error("Invalid PDF structure")), /não pôde ser lido/);
  assert.match(friendlyOpenError(new Error("No password given")), /senha/);
  assert.equal(friendlyOpenError(new Error("outro problema")), "outro problema");
  assert.match(friendlyOpenError(null), /Não foi possível/);
});
