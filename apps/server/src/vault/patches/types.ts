import type { ChatPersonAlertChange, VaultNoteDetail, VaultRevisionItem } from "@cangting/shared";

export interface StructuredVaultPatch {
  updateDraft?: {
    credential?: string;
    recheck?: boolean;
    draftIdOrRecipient: string;
    newContent: string;
    newTitle?: string;
  };
  resolveMissingParam?:
    | string
    | {
        id?: string;
        paramName: string;
        confirmedValue?: string;
      };
  upsertMissingParam?: {
    id?: string;
    paramName: string;
    whyCritical: string;
    askWhom: string;
    blockingStep: string;
  };
  updateProjectStage?: string;
  updateBudgetStatus?: string;
  updatePerson?: {
    nameOrSlug: string;
    stance?: string;
    addConcern?: string;
    addRedline?: string;
  };
}

export interface ApplyVaultPatchParams {
  projectId: string;
  notePath: string;
  operation?: "replace_text" | "append_section" | "overwrite_full";
  oldText?: string;
  newText?: string;
  heading?: string;
  structuredPatch?: StructuredVaultPatch;
  source: "agent_patch" | "user_edit";
  reason: string;
}

export interface ApplyVaultPatchResult {
  ok: boolean;
  policyBlocked: boolean;
  violations: string[];
  error?: string;
  note?: VaultNoteDetail;
  revision?: VaultRevisionItem;
  affectedPeople: ChatPersonAlertChange[];
  resolvedParam?: {
    paramName: string;
    whyCritical: string;
    askWhom: string;
    blockingStep: string;
    confirmedValue?: string;
  };
}
