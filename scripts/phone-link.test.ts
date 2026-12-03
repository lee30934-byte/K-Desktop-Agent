// v0.7.92 — 휴대폰 연결 링크 발급 (telegram /폰연결)
import { test } from "node:test";
import assert from "node:assert/strict";
import { issuePhoneLink, phoneLinkUrl, type MobileState } from "../src/mobileControl.ts";

const ORIGIN = "https://smm.example.ts.net:8443";
function fake(initial: Partial<MobileState>) {
  const calls: Array<{ action: string; params: any }> = [];
  let state: MobileState = { enabled: false, port: 0, origin: "", pairingCode: "", pairingExpires: 0, clients: 0, ...initial };
  const control = async (action: string, params: Record<string, unknown> = {}): Promise<any> => {
    calls.push({ action, params });
    if (action === "enable") state = { ...state, enabled: true, port: 17677, origin: String(params.origin).replace(/\/$/, ""), pairingCode: "NEW+/=", pairingExpires: 1000 };
    if (action === "rotate") state = { ...state, pairingCode: "ROT", pairingExpires: 2000 };
    return state;
  };
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  return { control, calls, store, storage };
}

test("꺼져 있으면 저장된 주소로 켜고, 코드는 fragment 로 인코딩", async () => {
  const f = fake({});
  f.store.set("kda_mobile_origin", ORIGIN);
  const r = await issuePhoneLink(f.control as any, f.storage);
  assert.deepEqual(f.calls.map(c => c.action), ["status", "enable"]);
  assert.deepEqual(f.calls[1].params, { origin: ORIGIN, port: 17677 });
  assert.equal(r.url, `${ORIGIN}/#code=NEW%2B%2F%3D`);
  assert.equal(r.expires, 1000);
});

test("켜져 있으면 새 코드 발급(rotate)", async () => {
  const f = fake({ enabled: true, origin: ORIGIN, pairingCode: "OLD" });
  const r = await issuePhoneLink(f.control as any, f.storage);
  assert.deepEqual(f.calls.map(c => c.action), ["status", "rotate"]);
  assert.equal(r.url, `${ORIGIN}/#code=ROT`);
});

test("주소가 저장돼 있지 않으면 켜지 않고 안내", async () => {
  const f = fake({});
  await assert.rejects(issuePhoneLink(f.control as any, f.storage), /휴대폰 접속 주소가 없습니다/);
  assert.deepEqual(f.calls.map(c => c.action), ["status"]);
});

test("링크 주소는 경로·쿼리 없는 origin 만 허용", () => {
  assert.equal(phoneLinkUrl(ORIGIN, "a b"), `${ORIGIN}/#code=a%20b`);
  assert.throws(() => phoneLinkUrl(`${ORIGIN}/x`, "c"));
  assert.throws(() => phoneLinkUrl(`${ORIGIN}/?q=1`, "c"));
});
