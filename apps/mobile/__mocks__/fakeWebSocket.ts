/**
 * WebSocket falso dirigido pelo teste: guarda a URL e os quadros enviados, e o teste decide quando
 * abre, o que o servidor manda e com que código fecha. Instale com `installFakeWebSocket()`.
 */
export class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static last = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1];

  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  sent: { type: string; [k: string]: unknown }[] = [];
  /** O app fechou a conexão. */
  closedByApp = false;

  constructor(public url: string, public protocols?: string | string[]) {
    FakeWebSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closedByApp = true;
  }

  // --- o lado do servidor ---
  open() {
    this.onopen?.();
  }
  message(frame: unknown) {
    this.onmessage?.({ data: typeof frame === "string" ? frame : JSON.stringify(frame) });
  }
  serverClose(code: number) {
    this.onerror?.();
    this.onclose?.({ code });
  }
}

/** Troca o `WebSocket` global (`undefined` = plataforma sem suporte). Devolve como desfazer. */
export function installFakeWebSocket(impl: unknown = FakeWebSocket): () => void {
  const real = globalThis.WebSocket;
  FakeWebSocket.instances = [];
  globalThis.WebSocket = impl as typeof WebSocket;
  return () => {
    globalThis.WebSocket = real;
  };
}
