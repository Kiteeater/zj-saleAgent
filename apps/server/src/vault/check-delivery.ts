import type { DraftReview, DraftReviewInput } from "@cangting/shared";
import { getLatestCompletedVault } from "./cards.js";
import { prepareContact } from "./contact-prep.js";
import { reviewDraft } from "./draft-review.js";
export function checkDelivery(input: DraftReviewInput, token?: string): DraftReview {
  const vault = getLatestCompletedVault(input.projectId);
  if (!input.draftId.startsWith("prep:")) return reviewDraft(vault, input, token);
  const deny = (reason: string) => ({ passed: false, violations: [reason], checkedRules: [] });
  let person: string;
  try {
    person = decodeURIComponent(input.draftId.split(":")[1]);
  } catch {
    return deny("成员不匹配");
  }
  const draft = prepareContact(person, input.projectId)?.draft;
  if (!vault || !draft || draft.id !== input.draftId)
    return deny("依据或修订已变化，请重新打开沟通准备");
  if (
    /16\s*万|十六万|望桐桥|保证清干净|整套|涉密|内部报价/.test(
      input.content.normalize("NFKC").replace(/\s/g, ""),
    )
  )
    return deny("包含报价、其他项目、敏感资料或越权承诺");
  if (!input.content.startsWith(draft.recipient)) return deny("请核对收件人称呼");
  return reviewDraft({ ...vault, isolatedDrafts: { drafts: [draft] } }, input, token);
}
