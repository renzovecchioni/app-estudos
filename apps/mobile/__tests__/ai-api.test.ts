import { ApiError } from "@/api/client";
import { aiErrorMessage } from "@/api/ai";

const err = (status: number, detail?: unknown, retryAfter?: number) =>
  new ApiError(status, `Erro ${status}`, false, detail, retryAfter);

describe("aiErrorMessage", () => {
  test("consentimento exigido leva ao código consent_required", () => {
    const m = aiErrorMessage(err(403, { code: "consent_required" }));
    expect(m.code).toBe("consent_required");
    expect(m.text).toMatch(/aceite os termos de uso da IA/i);
  });

  test("cota estourada diz o que acabou e quando renova, no fuso do usuário", () => {
    const detail = {
      code: "quota_exceeded",
      which: "daily_chat",
      used: 40,
      limit: 40,
      resets_at: "2026-12-26T03:00:00Z",
    };
    const m = aiErrorMessage(err(429, detail, 3600), { timezone: "America/Sao_Paulo" });
    expect(m.code).toBe("quota_exceeded");
    expect(m.text).toBe("Você usou 40 de 40 mensagens do Tutor de hoje. A cota renova em 26/12/2026 às 00:00.");
  });

  test.each([
    ["daily_generations", "criações de material de hoje"],
    ["monthly_tokens", "tokens deste mês"],
    ["monthly_recording_minutes", "minutos de gravação deste mês"],
  ])("cota %s", (which, noun) => {
    const m = aiErrorMessage(
      err(429, { code: "quota_exceeded", which, used: 5, limit: 5, resets_at: "2027-01-01T03:00:00Z" }),
      { timezone: "America/Sao_Paulo" },
    );
    expect(m.text).toContain(`5 de 5 ${noun}`);
    expect(m.text).toContain("01/01/2027 às 00:00");
  });

  test("cota sem data ou sem qual cota ainda dá um texto útil", () => {
    expect(aiErrorMessage(err(429, { code: "quota_exceeded" })).text).toMatch(/limite de uso da IA/i);
  });

  test("429 sem código é limite de frequência", () => {
    const m = aiErrorMessage(err(429, "Muitas requisições"));
    expect(m.code).toBe("rate_limited");
    expect(m.text).toMatch(/Muitas ações em pouco tempo/);
  });

  test.each([
    [503, "unavailable", /IA não está disponível agora.*gratuitos/],
    [504, "timeout", /demorou demais/],
    [502, "provider_error", /provedor de IA não conseguiu responder/],
    [413, "too_large", /grande demais/],
    [415, "unsupported_type", /tipo de arquivo/],
    [422, "invalid", /Confira os dados/],
  ])("status %i vira o código %s e um texto em português", (status, code, text) => {
    const m = aiErrorMessage(err(status));
    expect(m.code).toBe(code);
    expect(m.text).toMatch(text);
  });

  test("503 com Retry-After é fila cheia (busy) e diz quando tentar", () => {
    const m = aiErrorMessage(err(503, { code: "busy", message: "texto do servidor" }, 5));
    expect(m.code).toBe("busy");
    expect(m.text).toMatch(/ocupada/);
    expect(m.text).not.toContain("texto do servidor");
  });

  test.each([
    ["output_too_long", /passou do limite/],
    ["not_retryable", /não adianta tentar de novo/],
    ["duration_mismatch", /duração do áudio/],
    ["duration_unknown", /duração do áudio/],
    ["no_speech", /nenhuma fala/],
    ["job_lost", /interrompido/],
    ["encrypted", /senha/],
    ["no_text", /texto selecionável/],
    ["history_not_allowed", /maiores de 18 anos/],
    ["recording_not_allowed", /gravar aulas/],
  ])("código %s", (code, text) => {
    const m = aiErrorMessage(err(code === "not_retryable" ? 409 : 422, { code }));
    expect(m.code).toBe(code);
    expect(m.text).toMatch(text);
  });

  test("nunca repete o texto cru do servidor ou do provedor", () => {
    for (const status of [400, 404, 409, 500, 502, 503, 504]) {
      const e = new ApiError(status, "Anthropic respondeu: invalid x-api-key sk-ant-123");
      const m = aiErrorMessage(e);
      expect(m.text).not.toMatch(/Anthropic|sk-ant/);
    }
  });

  test("sem rede e erro desconhecido", () => {
    expect(aiErrorMessage(new ApiError(0, "Sem conexão", true))).toEqual({
      code: "network",
      text: "Sem conexão com a internet. Verifique e tente de novo.",
    });
    expect(aiErrorMessage(new Error("boom"))).toEqual({
      code: "unknown",
      text: "Não foi possível concluir. Tente de novo.",
    });
    expect(aiErrorMessage(err(418)).text).toBe("Não foi possível concluir. Tente de novo.");
  });
});
