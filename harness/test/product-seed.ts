// 시험 도우미: 승인된 제품 목표를 미리 넣는다 (조각 4 2단계).
//
// 조각 4부터는 제품 목표(specs/product.md)가 없으면 스토리를 받지 않는다. 제품 목표가 시험 대상이 아닌
// 조각 2·3의 시험은 N00을 돌지 않고, 검토 페이지와 패킷 product만 원장에 남겨 승인된 것으로 둔다.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { git } from "../src/git.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { computeBaseline, writeBaseline } from "../src/lock.ts";
import { loadNodes } from "../src/nodes.ts";
import { hashFiles } from "../src/plan.ts";
import { PRODUCT_FILE } from "../src/product.ts";

export const SEED_PRODUCT = (links: string) =>
  `# 제품 목표\n\n## 목표\n사용자가 로그인하고 계정을 스스로 관리할 수 있다.\n\n## 완성 조건\n- P1 [요구사항] 사용자가 로그인할 수 있다\n- P2 [요구사항] 사용자가 계정을 되찾고 관리할 수 있다\n\n## 이미 있는 요구사항\n${links}\n\n## 브랜드 방향\n- 없음\n\n## 범위 밖\n- 없음\n\n## 물을 것\n- 없음\n`;

export function seedProduct(root: string, links = "- P1: R1, R2, R3"): void {
  const nodes = loadNodes();
  const H = nodes.version;
  mkdirSync(join(root, "specs"), { recursive: true });
  writeFileSync(join(root, PRODUCT_FILE), SEED_PRODUCT(links));
  // 검토 페이지 ID는 시험의 RV 번호를 밀지 않게 RV0으로 둔다 (검토 이벤트 없이 패킷만)
  const files = hashFiles(root, [PRODUCT_FILE]);
  appendEvent(root, H, { type: "packet", id: nextId(readEvents(root).events, "PK"), boundary: "product", files, refs: ["P1", "P2"], review: "RV0" });
  writeBaseline(root, computeBaseline(root, loadConfig(root)));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "N00: 제품 목표 (시험 도우미)\n\n4DD-Node: N00"], { FOURDD_NODE: "N00" });
}
