// 시험의 임시 폴더 (조각 5 4단계 정리): 시험마다 mkdtemp로 만든 폴더가 /tmp에 남아 쌓였다(한 번에 약 90개).
// 시험 실행 전체의 임시 폴더를 하나 만들어 TMPDIR로 두고(일꾼 프로세스와 그 자식 git·node가 물려받음), 끝나면 통째로 지운다.
// 시험 파일이 따로 지우지 않아도 남지 않는다.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export default function setup(): () => void {
  const prev = process.env.TMPDIR;
  const base = mkdtempSync(join(tmpdir(), "4dd-vitest-"));
  process.env.TMPDIR = base;
  return () => {
    rmSync(base, { recursive: true, force: true });
    if (prev === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prev;
  };
}
