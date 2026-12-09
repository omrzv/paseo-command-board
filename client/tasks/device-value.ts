import { NativeModules, Platform, TurboModuleRegistry } from "react-native";
import { readDevicePreference, writeDevicePreference } from "../web";

/**
 * One value kept on this device under `key`: `localStorage` on the web, the
 * app's AsyncStorage on iOS and Android (Hermes has no `localStorage`).
 */
export interface DeviceStore {
  read(): string | null | Promise<string | null>;
  write(value: string): void | Promise<void>;
}

interface NativeStorage {
  multiGet(keys: string[], done: (errors?: unknown[] | null, values?: [string, string | null][]) => void): void;
  multiSet(values: [string, string][], done: (errors?: unknown[] | null) => void): void;
}

export function deviceStore(key: string): DeviceStore {
  if (Platform.OS === "web") return { read: () => readDevicePreference(key), write: (value) => writeDevicePreference(key, value) };
  const native = () => {
    const storage = (TurboModuleRegistry.get("RNCAsyncStorage") ?? NativeModules.RNCAsyncStorage) as NativeStorage | null;
    if (!storage?.multiGet || !storage.multiSet) throw new Error("Device storage is unavailable");
    return storage;
  };
  return {
    read: () => new Promise((resolve, reject) => native().multiGet([key], (errors, values) => (errors?.length ? reject(new Error("read failed")) : resolve(values?.[0]?.[1] ?? null)))),
    write: (value) => new Promise((resolve, reject) => native().multiSet([[key, value]], (errors) => (errors?.length ? reject(new Error("write failed")) : resolve()))),
  };
}

/** Reads `key` once, safely: null when there is no value or no storage. */
export async function readDeviceValue(key: string): Promise<string | null> {
  try { return await deviceStore(key).read(); } catch { return null; }
}

/** Writes `key`, never throwing: a device without storage keeps the value in memory only. */
export function writeDeviceValue(key: string, value: string): void {
  try { void Promise.resolve(deviceStore(key).write(value)).catch(() => undefined); } catch { /* storage unavailable */ }
}
