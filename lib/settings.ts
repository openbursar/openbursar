import { db } from "./db";
import { decrypt, encrypt } from "./crypto";

export async function getSetting<T = unknown>(key: string): Promise<T | undefined> {
  const [row] = await db()`select value from fin.settings where key = ${key}`;
  return (row?.value ?? undefined) as T | undefined;
}

export async function setSetting(key: string, value: unknown) {
  const sql = db();
  await sql`
    insert into fin.settings (key, value) values (${key}, ${sql.json(value as never)})
    on conflict (key) do update set value = excluded.value, updated_at = now()`;
}

/** Encrypted settings (provider credentials). Returns undefined if unset or undecryptable. */
export async function getSecret<T = unknown>(key: string): Promise<T | undefined> {
  const [row] = await db()`select secret_enc from fin.settings where key = ${key}`;
  if (!row?.secret_enc) return undefined;
  try {
    return JSON.parse(decrypt(String(row.secret_enc))) as T;
  } catch {
    return undefined; // master secret rotated; setup page reports this
  }
}

export async function setSecret(key: string, value: unknown) {
  await db()`
    insert into fin.settings (key, secret_enc) values (${key}, ${encrypt(JSON.stringify(value))})
    on conflict (key) do update set secret_enc = excluded.secret_enc, updated_at = now()`;
}

export async function deleteSetting(key: string) {
  await db()`delete from fin.settings where key = ${key}`;
}

export type Prefs = { timezone: string; baseCurrency: string };

export async function prefs(): Promise<Prefs> {
  const rows = await db()`select key, value from fin.settings where key in ('timezone', 'base_currency')`;
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { timezone: (m.timezone as string) ?? "UTC", baseCurrency: (m.base_currency as string) ?? "USD" };
}

/** Today's date (YYYY-MM-DD) in the household's timezone. */
export function localDate(timezone: string, offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
