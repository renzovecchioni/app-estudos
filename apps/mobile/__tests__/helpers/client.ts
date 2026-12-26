/**
 * `@/api/client` com `api` falso. O envio de arquivo (`uploadWithProgress`) passa pelo mesmo `api`, como
 * `POST` com o formulário, para o servidor de mentira de cada teste ver tudo num lugar só. Uso:
 * `jest.mock("@/api/client", () => require("./helpers/client").mockClient())`.
 */
export function mockClient() {
  const api = jest.fn();
  return {
    ...jest.requireActual("@/api/client"),
    api,
    uploadWithProgress: (path: string, form: FormData) => api(path, { method: "POST", body: form }),
  };
}
