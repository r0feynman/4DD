// 시험 도우미: 스프린트 리뷰(N33)에 각본 PO가 답한다 (조각 4 5단계).
// 스프린트 리뷰 페이지를 만들고 PO의 말을 피드백으로 남긴다. 그다음 4dd run이 분류 세션을 돌려 스프린트를 닫는다.

import { approveReview, buildReview, recordFeedback, type FeedbackOptions } from "../src/po.ts";

const ENV = {} as NodeJS.ProcessEnv;

export function answerSprintReview(root: string, quote = "의견 없음", opts: FeedbackOptions = {}): string {
  const rv = buildReview(root, ENV);
  recordFeedback(root, rv.id, quote, { by: "script", channel: "terminal", ...opts }, ENV);
  return rv.id;
}

/** 서비스 완성 검토(N44)를 각본 PO가 승인한다 (조각 4 6단계) */
export function approveService(root: string, quote = "승인"): string {
  const rv = buildReview(root, ENV);
  approveReview(root, rv.id, quote, { by: "script", channel: "terminal" }, ENV);
  return rv.id;
}
