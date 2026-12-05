// 하네스가 띄운 프로세스의 뒷정리 (2026-12-05, 조각 6 7단계에서 찾음: replay가 띄운 후보 백엔드 서버가 끝난 뒤에도 남아
// 16개가 23시간 돌았고 그 폴더는 이미 지워져 있었음).
// 띄울 때 환경 변수에 표식(FOURDD_PROC_GROUP)을 붙이면 그 자식과 손주가 물려받는다. 끝나면(성공·실패·시간 초과 모두) 표식이 같은
// 프로세스를 찾아 끈다. 리눅스의 /proc을 읽으므로 다른 운영 체제에서는 아무것도 끄지 않는다.

import { readdirSync, readFileSync } from "node:fs";

export const PROC_MARKER = "FOURDD_PROC_GROUP";

export function markerEnv(id: string): Record<string, string> {
  return { [PROC_MARKER]: id };
}

/** 표식이 id인 프로세스 (이 프로세스는 뺌) */
export function markedPids(id: string): number[] {
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return [];
  }
  const want = `${PROC_MARKER}=${id}`;
  const out: number[] = [];
  for (const e of entries) {
    if (!/^\d+$/.test(e) || Number(e) === process.pid) continue;
    try {
      const env = readFileSync(`/proc/${e}/environ`, "latin1").split("\0");
      if (env.includes(want)) out.push(Number(e));
    } catch {
      // 다른 사용자의 프로세스나 이미 끝난 프로세스
    }
  }
  return out;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** 표식이 id인 프로세스를 끈다: 먼저 SIGTERM, 2초 안에 안 꺼지면 SIGKILL. 끈 프로세스 수 */
export function killMarked(id: string, graceMs = 2000): number {
  const pids = markedPids(id);
  for (const p of pids) {
    try {
      process.kill(p, "SIGTERM");
    } catch {
      // 이미 끝남
    }
  }
  for (let waited = 0; waited < graceMs && pids.some(alive); waited += 100) sleep(100);
  for (const p of pids.filter(alive)) {
    try {
      process.kill(p, "SIGKILL");
    } catch {
      // 이미 끝남
    }
  }
  return pids.length;
}
