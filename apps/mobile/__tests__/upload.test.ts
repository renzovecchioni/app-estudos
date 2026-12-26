import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";

import { PickError, pickImage, pickPdf, pickPhoto, toFormData, uploadErrorMessage } from "@/lib/upload";

jest.mock("expo-document-picker", () => ({ getDocumentAsync: jest.fn() }));
jest.mock("expo-image-picker", () => ({
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
}));

const docPicker = DocumentPicker.getDocumentAsync as jest.Mock;
const imgPicker = ImagePicker.launchImageLibraryAsync as jest.Mock;
const camera = ImagePicker.launchCameraAsync as jest.Mock;
const cameraPermission = ImagePicker.requestCameraPermissionsAsync as jest.Mock;

afterEach(() => {
  jest.restoreAllMocks();
  docPicker.mockReset();
  imgPicker.mockReset();
  camera.mockReset();
  cameraPermission.mockReset();
});

describe("toFormData", () => {
  test("no nativo anexa { uri, name, type }", () => {
    const append = jest.spyOn(FormData.prototype, "append");
    toFormData({ uri: "file:///tmp/a.pdf", name: "a.pdf", mimeType: "application/pdf" });
    expect(append).toHaveBeenCalledWith("file", {
      uri: "file:///tmp/a.pdf",
      name: "a.pdf",
      type: "application/pdf",
    });
  });

  test("sem mimeType usa application/octet-stream", () => {
    const append = jest.spyOn(FormData.prototype, "append");
    toFormData({ uri: "file:///tmp/a", name: "a" });
    expect(append).toHaveBeenCalledWith("file", expect.objectContaining({ type: "application/octet-stream" }));
  });

  test("na web usa o objeto File", () => {
    jest.replaceProperty(Platform, "OS", "web");
    const append = jest.spyOn(FormData.prototype, "append");
    const file = { name: "a.pdf", size: 3 } as unknown as File;
    toFormData({ uri: "blob:x", name: "a.pdf", file });
    expect(append).toHaveBeenCalledWith("file", file);
  });

  test("na web sem File avisa em vez de enviar vazio", () => {
    jest.replaceProperty(Platform, "OS", "web");
    expect(() => toFormData({ uri: "blob:x", name: "a.pdf" })).toThrow();
  });
});

test.each([
  [413, "Arquivo maior que 10 MB."],
  [415, "Use PDF, PNG, JPEG ou WebP."],
  [500, "Não foi possível enviar. Tente de novo."],
  [0, "Não foi possível enviar. Tente de novo."],
])("uploadErrorMessage(%d)", (status, message) => {
  expect(uploadErrorMessage(status)).toBe(message);
});

describe("seletores", () => {
  test("pickPdf devolve o arquivo escolhido", async () => {
    docPicker.mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///a.pdf", name: "Apostila.pdf", mimeType: "application/pdf" }],
    });
    expect(await pickPdf()).toEqual({
      uri: "file:///a.pdf",
      name: "Apostila.pdf",
      mimeType: "application/pdf",
      file: undefined,
    });
    expect(docPicker).toHaveBeenCalledWith(expect.objectContaining({ type: "application/pdf" }));
  });

  test("cancelar o seletor de PDF devolve null", async () => {
    docPicker.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickPdf()).toBeNull();
  });

  test("pickImage devolve a imagem com nome padrão quando falta", async () => {
    imgPicker.mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///foto.jpg", fileName: null, mimeType: "image/jpeg" }],
    });
    const picked = await pickImage();
    expect(picked).toMatchObject({ uri: "file:///foto.jpg", name: "imagem.jpg", mimeType: "image/jpeg" });
  });

  test("pickImage usa o nome do arquivo quando existe", async () => {
    imgPicker.mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///x", fileName: "quadro.png", mimeType: "image/png" }],
    });
    expect((await pickImage())?.name).toBe("quadro.png");
  });

  test("cancelar o seletor de imagem devolve null", async () => {
    imgPicker.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickImage()).toBeNull();
  });
});

describe("tamanho e camera", () => {
  test("pickImage e pickPdf devolvem o tamanho em bytes (para barrar antes do upload)", async () => {
    imgPicker.mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///x", fileName: "a.jpg", mimeType: "image/jpeg", fileSize: 5_242_881 }],
    });
    expect((await pickImage())?.size).toBe(5_242_881);
    docPicker.mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///a.pdf", name: "a.pdf", mimeType: "application/pdf", size: 1234 }],
    });
    expect((await pickPdf())?.size).toBe(1234);
  });

  test("pickPhoto pede permissao, abre a camera e devolve a foto", async () => {
    cameraPermission.mockResolvedValue({ granted: true });
    camera.mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///cam.jpg", fileName: null, mimeType: "image/jpeg", fileSize: 900 }],
    });
    expect(await pickPhoto()).toMatchObject({ uri: "file:///cam.jpg", name: "imagem.jpg", mimeType: "image/jpeg", size: 900 });
    expect(camera).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: ["images"] }));
  });

  test("sem permissao da camera avisa com texto claro e nao abre a camera", async () => {
    cameraPermission.mockResolvedValue({ granted: false });
    await expect(pickPhoto()).rejects.toThrow(PickError);
    await expect(pickPhoto()).rejects.toThrow(/permissão da câmera/i);
    expect(camera).not.toHaveBeenCalled();
  });

  test("cancelar a camera devolve null", async () => {
    cameraPermission.mockResolvedValue({ granted: true });
    camera.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickPhoto()).toBeNull();
  });
});
