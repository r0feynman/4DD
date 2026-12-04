// 조각 6 시안 (2026-12-04 오너 결정): 원장만 보고 시안 차례를 정한다 (route가 쓰는 순수한 부분).
//
// 화면이 있는 프로젝트는 제품 목표(N00) 뒤, 검토 대기 전에 N00F의 부분 차례를 돈다:
//   research  레퍼런스 차례: 서로 다른 세 방향의 레퍼런스를 웹에서 모음 (네트워크)
//   drafts    시안 차례: 방향마다 시안 하나 (브랜드 방향, 계산한 팔레트, 부품 견본, 화면 예시 2장), 관문, 시안 리뷰
// PO가 검토 페이지에서 「새 시안 3개 다시」(human drafts, draft 없음)나 「이 시안 다듬기」(human drafts, draft)를 고르면 새 차례가 열린다.
// PO가 시안을 고르며 제품 목표를 승인하면(human approve, draft) 시안 차례는 끝난다.

import type { LedgerEvent } from "./ledger.ts";

type NodeEnd = Extract<LedgerEvent, { type: "node_end" }>;
type Human = Extract<LedgerEvent, { type: "human" }>;

export const DRAFT_LETTERS = ["A", "B", "C"] as const;

export interface DraftPlan {
  /** 지금 차례 번호 (design/drafts/r<번호>/) */
  round: number;
  /** full: 시안 3개 · refine: 시안 하나 다듬기 */
  kind: "full" | "refine";
  /** 다듬을 시안 (r1/B) */
  from?: string;
  /** 이 차례를 연 PO의 말 (human ID, 차례 중에 더한 말이 있으면 그 마지막). 첫 차례는 없음 */
  request?: string;
  /** 이 차례에 든 PO의 말 모두 (연 말과 차례 중에 더한 말, 받은 순서) */
  requests?: string[];
  /** 차례 중에 PO가 말을 더해 이 차례를 처음부터 다시 함 (전에 만든 이 차례의 파일은 버림) */
  restart?: boolean;
  /** 다음에 돌 부분. null이면 이 차례는 끝남 (PO를 기다림) */
  next: "research" | "drafts" | null;
}

const partEnds = (events: LedgerEvent[]) => events.filter((e): e is NodeEnd => e.type === "node_end" && e.node === "N00F" && (e.part === "research" || e.part === "drafts"));

/** PO가 시안을 골랐나 (제품 목표 승인과 함께). 고른 시안 (r2/B) */
export function chosenDraft(events: LedgerEvent[]): string | null {
  return events.filter((e): e is Human => e.type === "human" && e.kind === "approve" && !!e.draft).at(-1)?.draft ?? null;
}

/**
 * 지금 시안 차례: 번호, 종류, 다음에 돌 부분. 차례마다 레퍼런스(full만) → 시안 순서이고, 실패하면 같은 부분을 다시 한다.
 * 마지막 차례가 끝난 뒤 PO가 다시·다듬기를 요청하면 새 차례가 열린다
 */
export function draftPlan(events: LedgerEvent[]): DraftPlan {
  const ends = partEnds(events);
  const requests = events.filter((e): e is Human => e.type === "human" && e.kind === "drafts");
  const at = (e: LedgerEvent) => events.indexOf(e);
  const last = ends.at(-1);
  const round = last?.round ?? 0;
  const roundEnds = ends.filter((e) => e.round === round);
  const roundDone = roundEnds.some((e) => e.part === "drafts" && e.result === "pass");
  const lastIdx = last ? events.lastIndexOf(last) : -1;
  const pending = requests.filter((r) => at(r) > lastIdx);
  const ids = (rs: Human[]) => (rs.length ? { requests: rs.map((r) => r.id) } : {});
  // 새 차례: 아직 차례가 없거나, 끝난 차례 뒤에 PO가 다시·다듬기를 요청함 (여러 번 보냈으면 마지막 말이 종류를 정하고, 말은 모두 넘김)
  if (!last || (roundDone && pending.length)) {
    const req = !last ? undefined : pending.at(-1);
    return { round: round + 1, kind: req?.draft ? "refine" : "full", ...(req?.draft ? { from: req.draft } : {}), ...(req ? { request: req.id } : {}), ...ids(last ? pending : []), next: req?.draft ? "drafts" : "research" };
  }
  // 이 차례의 말: 앞 차례가 끝난 뒤에 받은 말 모두 (차례를 연 말과, 차례 중에 더한 말)
  const prevRoundLast = ends.filter((e) => (e.round ?? 0) < round).at(-1);
  const startIdx = prevRoundLast ? events.lastIndexOf(prevRoundLast) : -1;
  const roundReqs = round > 1 ? requests.filter((r) => at(r) > startIdx) : [];
  const latest = roundReqs.at(-1);
  const kind: DraftPlan["kind"] = latest?.draft ? "refine" : "full";
  const base = { round, kind, ...(kind === "refine" ? { from: latest!.draft! } : {}), ...(latest ? { request: latest.id } : {}), ...ids(roundReqs) };
  if (roundDone) return { ...base, next: null };
  // 차례 중에 PO가 말을 더함: 그 말 뒤의 기록만 이 차례의 진행으로 센다 (레퍼런스부터 다시)
  const latestIdx = latest ? at(latest) : -1;
  const since = roundEnds.filter((e) => at(e) > latestIdx);
  const restart = roundEnds.some((e) => at(e) < latestIdx);
  const researched = kind === "refine" || since.some((e) => e.part === "research" && e.result === "pass");
  return { ...base, ...(restart && !since.length ? { restart: true } : {}), next: researched ? "drafts" : "research" };
}

/** 시안 차례를 돌아야 하나: 화면이 있는 프로젝트이고 아직 시안을 고르지 않았으며, 지금 차례가 끝나지 않았거나 새 요청이 있음 */
export function draftsPending(events: LedgerEvent[]): boolean {
  if (chosenDraft(events)) return false;
  return draftPlan(events).next !== null;
}
