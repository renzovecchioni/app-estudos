import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

export type Tokens = { access: string; refresh: string };

const KEY = "renzotheus.tokens";
let memory: Tokens | null = null; // na web não há armazenamento seguro: só em memória

export const tokens = {
  async get(): Promise<Tokens | null> {
    if (Platform.OS === "web") return memory;
    const raw = await SecureStore.getItemAsync(KEY);
    return raw ? (JSON.parse(raw) as Tokens) : null;
  },
  async set(t: Tokens): Promise<void> {
    if (Platform.OS === "web") memory = t;
    else await SecureStore.setItemAsync(KEY, JSON.stringify(t));
  },
  async clear(): Promise<void> {
    memory = null;
    if (Platform.OS !== "web") await SecureStore.deleteItemAsync(KEY);
  },
};
