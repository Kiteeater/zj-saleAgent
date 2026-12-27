import {
  ActionRoadmapPayloadSchema,
  type AgentTraceEvent,
  IsolatedDraftsPayloadSchema,
  type KnowledgeVault,
  StakeholderProtocolPayloadSchema,
  TechBoundaryPayloadSchema,
  TruthReconciliationPayloadSchema,
} from "@cangting/shared";
import { type ToolDefinition, defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import type { MaterialRow, ProjectRow } from "../db/schema.js";
import { CANGTING_HANDBOOK, verifyDraftsAgainstPolicy } from "./cangting-skill.js";

export interface VaultBuilderState {
  truthReconciliation?: KnowledgeVault["truthReconciliation"];
  stakeholderProtocol?: KnowledgeVault["stakeholderProtocol"];
  techBoundary?: KnowledgeVault["techBoundary"];
  actionRoadmap?: KnowledgeVault["actionRoadmap"];
  isolatedDrafts?: KnowledgeVault["isolatedDrafts"];
  policyViolationsIntercepted: number;
  draftRevisionAttempts: number;
  lastViolations: string[];
}

export function createSalesDomainTools(params: {
  project: ProjectRow;
  materials: MaterialRow[];
  state: VaultBuilderState;
  onTrace: (event: AgentTraceEvent) => void;
}): ToolDefinition[] {
  const { project, materials, state, onTrace } = params;

  const getCangtingHandbookTool = defineTool({
    name: "get_cangting_handbook",
    description:
      "查询沧汀水下科技的产品手册（「汐眼 S2」标准包 vs 选配项）、内部协同边界（工程排期、研发评估、商务口径隔离）及行业术语对照表。",
    parameters: {},
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "get_cangting_handbook",
        summary: "加载沧汀「汐眼 S2」产品边界规则与行业术语库",
        timestamp: Date.now(),
      });
      const result = {
        ...CANGTING_HANDBOOK,
        projectBackground: project.companyBackground,
      };
      onTrace({
        type: "tool_result",
        toolName: "get_cangting_handbook",
        summary: "已获取标准包配置、4条内部边界规范与行业词汇表",
        timestamp: Date.now(),
      });
      return result;
    },
  });

  const listProjectMaterialsTool = defineTool({
    name: "list_project_materials",
    description:
      "读取当前项目已同步的全部多源原始材料（原项目卡、录音转写、随记、多方微信聊天、用户补充信息）及精确的 materialId，用于证据溯源。",
    parameters: {},
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "list_project_materials",
        summary: `读取 ${materials.length} 份已同步的现场与多方沟通材料`,
        timestamp: Date.now(),
      });
      const result = {
        project: {
          id: project.id,
          code: project.code,
          name: project.name,
          ownerOrg: project.ownerOrg,
          channelOrg: project.channelOrg,
          salesRep: project.salesRep,
          oldStage: project.currentStage,
          oldEstimatedAmount: project.estimatedAmount,
        },
        materials: materials.map((m) => ({
          materialId: m.id,
          type: m.type,
          title: m.title,
          sourceAuthor: m.sourceAuthor,
          recordedAt: m.recordedAt,
          isUserAdded: m.isUserAdded,
          content: m.content,
        })),
      };
      onTrace({
        type: "tool_result",
        toolName: "list_project_materials",
        summary: `已载入 ${materials.length} 份原始证据源（含 ${materials.filter((m) => m.isUserAdded).length} 份用户动态补充）`,
        timestamp: Date.now(),
      });
      return result;
    },
  });

  const commitTruthAndStakeholdersTool = defineTool({
    name: "commit_truth_and_stakeholders",
    description:
      "提交【卡片1：项目真相与冲突对账卡】和【卡片2：人物立场与口径红线卡】到知识卡片仓库。必须严格遵循 JSON Schema 并附带真实 materialId 与原文逐字引用。",
    parameters: {
      truthReconciliation: {
        type: "json",
        required: true,
        description:
          "对象：{ summary, projectStage, budgetStatus, timelineOverview, conflicts: [{ id, field, oldValue, newValue, severity('high'|'medium'|'low'), explanation, evidence: [{ materialId, materialTitle, quote, speaker?, timestamp? }] }], crossProjectNoise: [{ id, title, relatedProject, actionNote, evidence }] }",
      },
      stakeholderProtocol: {
        type: "json",
        required: true,
        description:
          "对象：{ stakeholders: [{ id, name, speakerAlias?, org, roleType('owner_decision'|'owner_ops'|'channel_partner'|'internal'|'sales'), stance, coreConcerns: string[], evidence }], communicationRedlines: [{ id, targetAudience('owner'|'channel_partner'|'internal'|'all'), rule, mustNotMention: string[], mustDo: string[], reason, severity('critical'|'high'), evidence }] }",
      },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "commit_truth_and_stakeholders",
        summary: "写入【项目真相卡】与【人物口径红线卡】并执行 Schema 校验",
        timestamp: Date.now(),
      });

      const truthParsed = TruthReconciliationPayloadSchema.safeParse(args.truthReconciliation);
      const stParsed = StakeholderProtocolPayloadSchema.safeParse(args.stakeholderProtocol);

      if (!truthParsed.success || !stParsed.success) {
        const errors = [
          ...(truthParsed.success
            ? []
            : truthParsed.error.issues.map(
                (i) => `truthReconciliation.${i.path.join(".")}: ${i.message}`,
              )),
          ...(stParsed.success
            ? []
            : stParsed.error.issues.map(
                (i) => `stakeholderProtocol.${i.path.join(".")}: ${i.message}`,
              )),
        ];
        onTrace({
          type: "tool_result",
          toolName: "commit_truth_and_stakeholders",
          summary: `Schema 校验未通过（${errors.length}处），打回模型自修正`,
          timestamp: Date.now(),
        });
        return { ok: false, errors, instruction: "请修复以上字段格式错误并重新调用。" };
      }

      state.truthReconciliation = truthParsed.data;
      state.stakeholderProtocol = stParsed.data;

      onTrace({
        type: "stage",
        stage: "reconcile",
        title: "真相对账与人物口径还原",
        status: "done",
        detail: `识别 ${truthParsed.data.conflicts.length} 项冲突、${truthParsed.data.crossProjectNoise.length} 条跨项目噪声、${stParsed.data.stakeholders.length} 位干系人、${stParsed.data.communicationRedlines.length} 条口径红线`,
        timestamp: Date.now(),
      });

      return {
        ok: true,
        committed: {
          conflicts: truthParsed.data.conflicts.length,
          crossProjectNoise: truthParsed.data.crossProjectNoise.length,
          stakeholders: stParsed.data.stakeholders.length,
          redlines: stParsed.data.communicationRedlines.length,
        },
      };
    },
  });

  const commitTechAndRoadmapTool = defineTool({
    name: "commit_tech_and_roadmap",
    description: "提交【卡片3：技术转译与能力边界卡】和【卡片4：分阶段推进路线卡】到知识卡片仓库。",
    parameters: {
      techBoundary: {
        type: "json",
        required: true,
        description:
          "对象：{ asrCorrections: [{ wrongTerm, correctTerm, context, evidence }], capabilityItems: [{ id, customerPhrase, plainTranslation, boundaryStatus('standard_s2'|'engineering_schedule'|'rd_evaluation'|'out_of_scope'), ownerDept, explanation, evidence }], missingParameters: [{ id, paramName, whyCritical, askWhom, blockingStep, evidence }] }",
      },
      actionRoadmap: {
        type: "json",
        required: true,
        description:
          "对象：{ actions: [{ id, title, owner, targetParty, side(我方|客户|内部|待确认), deadline(保留原话，人名或时间不明确填待确认), urgency('urgent'|'high'|'normal'), dependsOn?, category('internal_align'|'owner_delivery'|'channel_sync'|'cross_project'), details, completed: false, evidence }] }",
      },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "commit_tech_and_roadmap",
        summary: "写入【技术转译与边界卡】与【分阶段推进路线卡】",
        timestamp: Date.now(),
      });

      const techParsed = TechBoundaryPayloadSchema.safeParse(args.techBoundary);
      const roadParsed = ActionRoadmapPayloadSchema.safeParse(args.actionRoadmap);

      if (!techParsed.success || !roadParsed.success) {
        const errors = [
          ...(techParsed.success
            ? []
            : techParsed.error.issues.map((i) => `techBoundary.${i.path.join(".")}: ${i.message}`)),
          ...(roadParsed.success
            ? []
            : roadParsed.error.issues.map(
                (i) => `actionRoadmap.${i.path.join(".")}: ${i.message}`,
              )),
        ];
        onTrace({
          type: "tool_result",
          toolName: "commit_tech_and_roadmap",
          summary: `Schema 校验未通过（${errors.length}处），打回模型自修正`,
          timestamp: Date.now(),
        });
        return { ok: false, errors, instruction: "请修复以上字段格式错误并重新调用。" };
      }

      state.techBoundary = techParsed.data;
      state.actionRoadmap = roadParsed.data;

      onTrace({
        type: "stage",
        stage: "tech_and_roadmap",
        title: "技术转译、能力边界与推进路线沉淀",
        status: "done",
        detail: `纠偏 ${techParsed.data.asrCorrections.length} 处术语，标定 ${techParsed.data.capabilityItems.length} 项能力边界、${techParsed.data.missingParameters.length} 项缺失参数、${roadParsed.data.actions.length} 项推进动作`,
        timestamp: Date.now(),
      });

      return {
        ok: true,
        committed: {
          asrCorrections: techParsed.data.asrCorrections.length,
          capabilityItems: techParsed.data.capabilityItems.length,
          missingParameters: techParsed.data.missingParameters.length,
          actions: roadParsed.data.actions.length,
        },
      };
    },
  });

  const commitAndVerifyDraftsTool = defineTool({
    name: "commit_and_verify_drafts",
    description:
      "提交【卡片5：分口径沟通与交付草稿卡】并自动运行【口径红线自检 Verifier】。如果任何草稿触发红线违规，本工具将拒绝提交并返回违规清单，你必须修改草稿后重新调用直至全部通过！",
    parameters: {
      drafts: {
        type: "json",
        required: true,
        description:
          "数组：[{ id, audienceType('owner'|'channel_partner'|'internal_rd'|'internal_eng'|'internal_biz'), recipient, channel('wechat'|'email'|'document'), title, purpose, content }]",
      },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      state.draftRevisionAttempts += 1;

      onTrace({
        type: "tool_call",
        toolName: "commit_and_verify_drafts",
        summary: `执行第 ${state.draftRevisionAttempts} 次分口径草稿合规红线自检`,
        timestamp: Date.now(),
      });

      const rawDrafts = Array.isArray(args.drafts) ? args.drafts : [];
      const normalized = rawDrafts.map((rawItem, idx) => {
        const item =
          rawItem && typeof rawItem === "object" && !Array.isArray(rawItem)
            ? (rawItem as Record<string, unknown>)
            : {};
        return {
          id: String(item.id ?? `draft-${idx + 1}`),
          audienceType: item.audienceType ?? "owner",
          recipient: String(item.recipient ?? "未命名对象"),
          channel: item.channel ?? "wechat",
          title: String(item.title ?? "沟通草稿"),
          purpose: String(item.purpose ?? ""),
          content: String(item.content ?? ""),
          policyCheck: {
            passed: true,
            checkedRules: [],
            violationsFound: [],
            autoRevised: state.draftRevisionAttempts > 1,
          },
        };
      });

      const parsed = IsolatedDraftsPayloadSchema.safeParse({ drafts: normalized });
      if (!parsed.success) {
        return {
          ok: false,
          errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
          instruction: "请检查 drafts 数组结构并重新调用。",
        };
      }

      const audit = verifyDraftsAgainstPolicy({
        drafts: parsed.data.drafts,
        stakeholderProtocol: state.stakeholderProtocol,
        truthReconciliation: state.truthReconciliation,
      });

      const enrichedDrafts = parsed.data.drafts.map((d) => {
        const res = audit.draftResults.find((r) => r.draftId === d.id);
        const wasRevised = state.draftRevisionAttempts > 1 && state.lastViolations.length > 0;
        return {
          ...d,
          policyCheck: {
            passed: res?.passed ?? true,
            checkedRules: res?.checkedRules ?? [],
            violationsFound: res?.violations ?? [],
            autoRevised: wasRevised && (res?.passed ?? true),
            ...(wasRevised && (res?.passed ?? true)
              ? {
                  revisionNote: `已自动拦截并修正此前检出的 ${state.lastViolations.length} 项口径违规`,
                }
              : {}),
          },
        };
      });

      for (const r of audit.draftResults) {
        onTrace({
          type: "policy_check",
          draftId: r.draftId,
          recipient: r.recipient,
          passed: r.passed,
          violations: r.violations,
          autoRevised:
            state.draftRevisionAttempts > 1 && r.passed && state.lastViolations.length > 0,
          timestamp: Date.now(),
        });
      }

      // If violations exist and we haven't exceeded 2 self-revision loops, block commit and force rewrite!
      if (!audit.passed && state.draftRevisionAttempts <= 2) {
        state.policyViolationsIntercepted += audit.allViolations.length;
        state.lastViolations = audit.allViolations;
        onTrace({
          type: "tool_result",
          toolName: "commit_and_verify_drafts",
          summary: `红线自检拦截 ${audit.allViolations.length} 项违规，已打回 Agent 自动改写`,
          timestamp: Date.now(),
        });
        return {
          ok: false,
          passed: false,
          violations: audit.allViolations,
          instruction:
            "红线自检未通过！请严格消除上述每一条违规表述，保持口径隔离，然后立即重新调用 commit_and_verify_drafts 提交修正版。",
        };
      }

      state.isolatedDrafts = { drafts: enrichedDrafts };
      onTrace({
        type: "stage",
        stage: "verify",
        title: "口径红线自检 Verifier",
        status: "done",
        detail: audit.passed
          ? `${enrichedDrafts.length} 份隔离草稿全部通过合规红线自检${state.policyViolationsIntercepted > 0 ? `（累计拦截并自动修正 ${state.policyViolationsIntercepted} 处违规）` : ""}`
          : `已完成自检，残留 ${audit.allViolations.length} 条告警已标注在草稿卡`,
        timestamp: Date.now(),
      });

      return {
        ok: true,
        passed: audit.passed,
        draftsCommitted: enrichedDrafts.length,
        violationsIntercepted: state.policyViolationsIntercepted,
      };
    },
  });

  return [
    getCangtingHandbookTool,
    listProjectMaterialsTool,
    commitTruthAndStakeholdersTool,
    commitTechAndRoadmapTool,
    commitAndVerifyDraftsTool,
  ];
}
