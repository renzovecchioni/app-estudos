import { elapsedSeconds, initial, newClientId, pause, resume, start } from "@/lib/stopwatch";

test("o tempo pausado não conta", () => {
  let s = start(initial(), 0);
  s = pause(s, 30_000);
  s = resume(s, 100_000);
  expect(elapsedSeconds(s, 130_000)).toBe(60);
});

test("antes de iniciar o decorrido é zero", () => {
  expect(elapsedSeconds(initial(), 5_000)).toBe(0);
});

test("durante a pausa o decorrido fica congelado", () => {
  const s = pause(start(initial(), 1_000), 11_000);
  expect(elapsedSeconds(s, 11_000)).toBe(10);
  expect(elapsedSeconds(s, 999_000)).toBe(10);
});

test("pause repetido é inócuo", () => {
  const paused = pause(start(initial(), 0), 20_000);
  expect(pause(paused, 90_000)).toEqual(paused);
});

test("resume com o relógio já rodando não reinicia a contagem", () => {
  const running = start(initial(), 0);
  expect(resume(running, 50_000)).toEqual(running);
});

test("start duas vezes mantém o início original", () => {
  const s = start(initial(), 1_000);
  expect(start(s, 9_000)).toEqual(s);
});

test("arredonda para baixo em segundos inteiros", () => {
  expect(elapsedSeconds(start(initial(), 0), 61_999)).toBe(61);
});

test("newClientId tem formato de UUID v4 e muda a cada chamada", () => {
  const a = newClientId();
  expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(newClientId()).not.toBe(a);
});

test("newClientId funciona sem crypto.randomUUID", () => {
  const original = globalThis.crypto;
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
  try {
    expect(newClientId()).toMatch(/^[0-9a-f-]{36}$/);
  } finally {
    Object.defineProperty(globalThis, "crypto", { value: original, configurable: true });
  }
});
