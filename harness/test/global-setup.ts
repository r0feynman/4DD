// 시험의 임시 폴더 (조각 5 4단계 정리): 시험마다 mkdtemp로 만든 폴더가 /tmp에 남아 쌓였다(한 번에 약 90개).
// 시험 실행 전체의 임시 폴더를 하나 만들어 TMPDIR로 두고(일꾼 프로세스와 그 자식 git·node가 물려받음), 끝나면 통째로 지운다.
// 시험 파일이 따로 지우지 않아도 남지 않는다.
// 공통 층 (조각 5 9단계): 하네스 저장소의 공통 층(learnings.yaml)에 실제 항목(LC1)이 생기자, 그 층을 읽는 시험의 맥락과 시험 세트가
// 달라져 깨졌다. 시험은 기본으로 빈 공통 층을 읽는다(FOURDD_COMMON). 공통 층을 다루는 시험은 자기 파일로 다시 바꿔 끼운다.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export default function setup(): () => void {
  const prev = process.env.TMPDIR;
  const base = mkdtempSync(join(tmpdir(), "4dd-vitest-"));
  process.env.TMPDIR = base;
  const prevCommon = process.env.FOURDD_COMMON;
  const common = join(base, "common-learnings.yaml");
  writeFileSync(common, "[]\n");
  process.env.FOURDD_COMMON = common;
  return () => {
    if (prevCommon === undefined) delete process.env.FOURDD_COMMON;
    else process.env.FOURDD_COMMON = prevCommon;
    rmSync(base, { recursive: true, force: true });
    if (prev === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prev;
  };
}
