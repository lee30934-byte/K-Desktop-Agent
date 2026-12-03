import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export interface MobileState { enabled: boolean; port: number; origin: string; pairingCode: string; pairingExpires: number; clients: number }
export async function mobileControl<T = MobileState>(action: string, params: Record<string, unknown> = {}): Promise<T> {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    let off: (() => void) | undefined, settled = false;
    const timer = setTimeout(() => { settled = true; off?.(); reject(Error('휴대폰 연결 응답 시간 초과')); }, 8000);
    void listen<any>('sidecar-event', event => {
      if (event.payload.type !== 'mobile_control_result' || event.payload.id !== id) return;
      if (settled) return; settled = true;
      clearTimeout(timer); off?.();
      if (event.payload.error) reject(Error(event.payload.error)); else resolve(event.payload.result);
    }).then(unlisten => {
      off = unlisten;
      if (settled) { off(); return; }
      void invoke('mobile_control', { action, id, ...params }).catch(error => { clearTimeout(timer); off?.(); reject(error); });
    }).catch(error => { clearTimeout(timer); reject(error); });
  });
}

/** v0.7.92 — 휴대폰 연결 링크. 꺼져 있으면 저장된 주소로 켜고, 켜져 있으면 새 코드를 발급한다.
 *  코드는 URL fragment(#code=)에 넣어 서버·프록시 로그에 남지 않게 한다. */
export function phoneLinkUrl(origin: string, code: string): string {
  const url = new URL(origin);
  if (url.pathname !== "/" || url.search || url.hash) throw Error("휴대폰 접속 주소 형식 오류");
  return `${url.origin}/#code=${encodeURIComponent(code)}`;
}
export async function issuePhoneLink(control = mobileControl, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): Promise<{ url: string; expires: number }> {
  let state = await control("status");
  if (!state.enabled) {
    const origin = (storage.getItem("kda_mobile_origin") || "").trim();
    if (!origin) throw Error("휴대폰 접속 주소가 없습니다. PC의 KDA 설정 → 연결에서 한 번 켜 주세요.");
    state = await control("enable", { origin, port: 17677 });
    storage.setItem("kda_mobile_origin", state.origin);
  } else {
    state = await control("rotate");
  }
  if (!state.pairingCode) throw Error("연결 코드를 발급하지 못했습니다.");
  return { url: phoneLinkUrl(state.origin, state.pairingCode), expires: state.pairingExpires };
}
