// Household settings and timezone capture (lib/settings.ts) on D1 (npm test) and node:sqlite (npm run test:node).
import { closeDb, resetData, startDb, T, W } from "../helpers/db";
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { bindEnv, getEnv } from "../../lib/db";
import { captureTimezoneIfUnset, prefs, setSetting, timezoneIsSet, validTimezone } from "../../lib/settings";

before(startDb);
after(closeDb);
beforeEach(async () => { await resetData(); });

describe("validTimezone", () => {
  test("accepts valid IANA zones and rejects invalid inputs", () => {
    for (const ok of ["America/New_York", "UTC", "Etc/GMT+5"]) {
      assert.equal(validTimezone(ok), true, ok);
    }
    const sixtyFive = "America/" + "a".repeat(57);
    assert.equal(sixtyFive.length, 65);
    for (const bad of ["", "Not/AZone", sixtyFive, "../x", 123, null, undefined]) {
      assert.equal(validTimezone(bad), false, String(bad));
    }
  });
});

describe("timezoneIsSet and captureTimezoneIfUnset", () => {
  test("timezoneIsSet transitions from false to true", async () => {
    assert.equal(await timezoneIsSet(), false);
    await W`insert into fin_settings (key, value) values ('timezone', ${JSON.stringify("")})`;
    assert.equal(await timezoneIsSet(), false, "empty string does not count as set");
    await setSetting("timezone", "America/New_York");
    assert.equal(await timezoneIsSet(), true);
  });

  test("captureTimezoneIfUnset stores when unset and does not overwrite an existing value", async () => {
    assert.equal(await captureTimezoneIfUnset("Not/AZone"), false);
    assert.equal(await timezoneIsSet(), false);

    assert.equal(await captureTimezoneIfUnset("America/New_York"), true);
    assert.equal(await timezoneIsSet(), true);
    assert.equal((await prefs()).timezone, "America/New_York");

    assert.equal(await captureTimezoneIfUnset("Europe/London"), false);
    assert.equal((await prefs()).timezone, "America/New_York");
  });

  test("concurrent write between check and insert does not overwrite existing timezone", async () => {
    const env = getEnv();
    const origDb = env.DB;
    let raced = false;
    const hookedDb = new Proxy(origDb, {
      get(target, prop) {
        if (prop === "prepare") {
          return (query: string) => {
            const stmt = origDb.prepare(query);
            if (!query.includes("insert into fin_settings")) return stmt;
            return new Proxy(stmt, {
              get(t, p) {
                if (p === "bind") {
                  return (...args: unknown[]) => {
                    const bound = t.bind(...args);
                    return new Proxy(bound, {
                      get(bt, bp) {
                        if (bp === "run") {
                          return async () => {
                            if (!raced) {
                              raced = true;
                              await origDb.prepare("insert into fin_settings (key, value) values ('timezone', ?1)")
                                .bind(JSON.stringify("Europe/London")).run();
                            }
                            return bt.run();
                          };
                        }
                        const bv = (bt as unknown as Record<string | symbol, unknown>)[bp];
                        return typeof bv === "function" ? (bv as (...a: unknown[]) => unknown).bind(bt) : bv;
                      },
                    });
                  };
                }
                const sv = (t as unknown as Record<string | symbol, unknown>)[p];
                return typeof sv === "function" ? (sv as (...a: unknown[]) => unknown).bind(t) : sv;
              },
            });
          };
        }
        const v = (target as unknown as Record<string | symbol, unknown>)[prop];
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    bindEnv({ ...env, DB: hookedDb });
    try {
      assert.equal(await captureTimezoneIfUnset("America/New_York"), false);
    } finally {
      bindEnv(env);
    }
    assert.equal(raced, true);
    assert.equal((await prefs()).timezone, "Europe/London");
    assert.equal((await T`select value from fin_settings where key = 'timezone'`)[0].value, JSON.stringify("Europe/London"));
  });

  test("captureTimezoneIfUnset never throws on database failure", async () => {
    const brokenDb = {
      prepare() { throw new Error("db unavailable"); },
      batch() { throw new Error("db unavailable"); },
    };
    assert.equal(await captureTimezoneIfUnset("America/New_York", brokenDb as never), false);
  });
});
