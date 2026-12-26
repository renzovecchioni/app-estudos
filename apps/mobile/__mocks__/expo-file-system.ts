/** Dublê do pouco que o app usa do `expo-file-system` (`File` e `Paths`): um disco de mentira na memória. */
export const mockDisk = {
  files: new Set<string>(),
  /** Como no módulo real, `delete()` lança quando o sistema recusa. */
  deleteError: null as Error | null,
  deleted: [] as string[],
  mockReset() {
    mockDisk.files.clear();
    mockDisk.deleteError = null;
    mockDisk.deleted = [];
  },
};

const join = (parts: string[]) => parts.map((p, i) => (i === 0 ? p.replace(/\/$/, "") : p)).join("/");

export const Paths = { cache: { uri: "file:///cache/" }, document: { uri: "file:///document/" } };

export class File {
  uri: string;
  constructor(...parts: (string | { uri: string })[]) {
    this.uri = join(parts.map((p) => (typeof p === "string" ? p : p.uri)));
  }
  get exists() {
    return mockDisk.files.has(this.uri);
  }
  delete() {
    if (!this.exists) throw new Error("path does not exist");
    if (mockDisk.deleteError) throw mockDisk.deleteError;
    mockDisk.files.delete(this.uri);
    mockDisk.deleted.push(this.uri);
  }
}
