import { all, db, exec, first, inList, json, sql } from "./db";
import type { D1Like } from "./auth/types";
import { decrypt, encrypt } from "./crypto";
import { envVar } from "./env";

export async function getSetting<T = unknown>(key: string): Promise<T | undefined> {
  const row = await first<{ value: string | null }>(sql`select value from fin_settings where key = ${key}`);
  if (row?.value == null) return undefined;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return undefined;
  }
}

export async function setSetting(key: string, value: unknown) {
  await exec(sql`
    insert into fin_settings (key, value) values (${key}, ${json(value)})
    on conflict (key) do update set value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
}

/** Encrypted settings (provider credentials). Returns undefined if unset or undecryptable. */
export async function getSecret<T = unknown>(key: string): Promise<T | undefined> {
  const row = await first<{ secret_enc: string | null }>(sql`select secret_enc from fin_settings where key = ${key}`);
  if (!row?.secret_enc) return undefined;
  try {
    return JSON.parse(decrypt(String(row.secret_enc))) as T;
  } catch {
    return undefined; // master secret rotated; setup page reports this
  }
}

export async function setSecret(key: string, value: unknown) {
  await exec(sql`
    insert into fin_settings (key, secret_enc) values (${key}, ${encrypt(JSON.stringify(value))})
    on conflict (key) do update set secret_enc = excluded.secret_enc, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
}

export async function deleteSetting(key: string) {
  await exec(sql`delete from fin_settings where key = ${key}`);
}

export type Prefs = { timezone: string; baseCurrency: string };

const TIMEZONE_RE = /^[A-Za-z0-9_+\-/]+$/;

export function validTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length < 1 || tz.length > 64 || !TIMEZONE_RE.test(tz)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function timezoneIsSet(d?: D1Like): Promise<boolean> {
  const database = d ?? db();
  const row = await database.prepare("select value from fin_settings where key = 'timezone'").first<{ value: string | null }>();
  if (row?.value == null) return false;
  try {
    const v = JSON.parse(row.value);
    return typeof v === "string" && v.length > 0;
  } catch {
    return false;
  }
}

/** Store a valid browser timezone if none is set yet; never overwrites an existing setting and never throws. */
export async function captureTimezoneIfUnset(tz: unknown, d?: D1Like): Promise<boolean> {
  if (!validTimezone(tz)) return false;
  try {
    if (await timezoneIsSet(d)) return false;
    const database = d ?? db();
    const res = await database.prepare(
      "insert into fin_settings (key, value) values ('timezone', ?1) " +
      "on conflict (key) do update set value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
      "where fin_settings.value is null or fin_settings.value in ('', '\"\"', 'null')",
    ).bind(JSON.stringify(tz)).run();
    return (res.meta?.changes ?? 0) > 0;
  } catch (e) {
    console.error("captureTimezoneIfUnset failed:", e instanceof Error ? e.message : e);
    return false;
  }
}

export async function prefs(): Promise<Prefs> {
  const rows = await all<{ key: string; value: string | null }>(sql`select key, value from fin_settings where key in ${inList(["timezone", "base_currency"])}`);
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value == null ? undefined : (JSON.parse(r.value) as unknown)]));
  return { timezone: (m.timezone as string) ?? "UTC", baseCurrency: (m.base_currency as string) ?? "USD" };
}

/** Today's date (YYYY-MM-DD) in the household's timezone. */
export function localDate(timezone: string, offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

// ---------- public origin ----------

/**
 * The public origin of this deployment (webhook URLs, MCP URL, cron fan-out). Order: BASE_URL var > the origin the
 * app last saw in a dashboard request (remembered by rememberOrigin) > localhost.
 */
export const DEFAULT_ORIGIN = "http://localhost:3000";
export async function baseUrl(): Promise<string> {
  const v = envVar("BASE_URL");
  if (v) return v.replace(/\/$/, "");
  const saved = await getSetting<string>("base_url").catch(() => undefined);
  return saved ?? DEFAULT_ORIGIN;
}

/** Remember the origin a signed-in owner reaches the app on (cheap: writes only when it changed). */
export async function rememberOrigin(origin: string) {
  if (envVar("BASE_URL") || !/^https?:\/\//.test(origin)) return;
  if ((await getSetting<string>("base_url")) !== origin) await setSetting("base_url", origin);
}
