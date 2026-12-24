import type { KnowledgeCardType } from "@cangting/shared";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Cpu,
  GitCompareArrows,
  HelpCircle,
  ListChecks,
  Mail,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Split,
  Terminal,
  Users,
} from "lucide-react";
import { useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { EvidenceChips } from "./EvidenceChips";

function ChangePill({
  status,
  summary,
}: {
  status: "added" | "updated" | "resolved" | "unchanged";
  summary: string | null;
}) {
  if (status === "unchanged") return null;
  const map = {
    added: { cls: "badge-brand", text: "NEW" },
    updated: { cls: "badge-warn", text: "UPDATED" },
    resolved: { cls: "badge-ok", text: "RESOLVED" },
  } as const;
  return (
    <span className={`badge ${map[status].cls}`} title={summary ?? undefined}>
      {map[status].text}
    </span>
  );
}

const ROLE_LABELS = {
  owner_decision: { text: "业主决策人", cls: "badge-owner" },
  owner_ops: { text: "业主一线实操", cls: "badge-owner" },
  channel_partner: { text: "渠道代理", cls: "badge-channel" },
  internal: { text: "沧汀内部", cls: "badge-internal" },
  sales: { text: "销售", cls: "badge-neutral" },
} as const;

const AUDIENCE_LABELS = {
  owner: { text: "仅限业主口径", cls: "badge-owner" },
  channel_partner: { text: "仅限代理口径", cls: "badge-channel" },
  internal_rd: { text: "内部 · 研发", cls: "badge-internal" },
  internal_eng: { text: "内部 · 工程", cls: "badge-internal" },
  internal_biz: { text: "内部 · 商务", cls: "badge-internal" },
  internal: { text: "内部协同", cls: "badge-internal" },
  all: { text: "全局红线", cls: "badge-danger" },
} as const;

const BOUNDARY_META = {
  standard_s2: { text: "S2 标准包支持", cls: "badge-ok" },
  engineering_schedule: { text: "需工程排期", cls: "badge-warn" },
  rd_evaluation: { text: "超标配 · 需研发评估", cls: "badge-danger" },
  out_of_scope: { text: "明确超出范围", cls: "badge-danger" },
} as const;

const URGENCY_META = {
  urgent: { text: "紧急", cls: "badge-danger" },
  high: { text: "高优", cls: "badge-warn" },
  normal: { text: "常规", cls: "badge-neutral" },
} as const;

const CATEGORY_LABELS = {
  owner_delivery: "对业主交付",
  internal_align: "对内拉通",
  channel_sync: "对代理同步",
  cross_project: "跨项目分流",
} as const;

export function KnowledgeCardsView() {
  const {
    activeTab,
    isRunningAgent,
    liveTrace,
    agentRunError,
    latestDiff,
    getTruthCard,
    getStakeholderCard,
    getTechCard,
    getRoadmapCard,
    getDraftsCard,
    toggleActionItem,
  } = useWorkspaceStore();

  const [selectedDraftIndex, setSelectedDraftIndex] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showTraceLog, setShowTraceLog] = useState(false);

  const truth = getTruthCard();
  const stakeholder = getStakeholderCard();
  const tech = getTechCard();
  const roadmap = getRoadmapCard();
  const drafts = getDraftsCard();

  const showCard = (type: KnowledgeCardType) => activeTab === "all" || activeTab === type;
  const meaningfulDiffs = latestDiff.filter((d) => d.changeType !== "unchanged");

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // fallback ignored
    }
  };

  return (
    <>
      {/* Live DeepSeek Harness Trace Panel */}
      {(isRunningAgent || showTraceLog || agentRunError) && (
        <div className="trace-panel">
          <div className="trace-header">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <Terminal size={14} />
              {isRunningAgent
                ? "DeepSeek Harness 正在实时整理知识卡片仓库（POST SSE）..."
                : "最近一次 DeepSeek Harness 执行轨迹"}
            </span>
            {!isRunningAgent && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ background: "#1e293b", color: "#e2e8f0", borderColor: "#334155" }}
                onClick={() => setShowTraceLog(false)}
              >
                收起轨迹
              </button>
            )}
          </div>
          {agentRunError && (
            <div style={{ color: "#fca5a5", marginBottom: 8 }}>❌ 运行报错：{agentRunError}</div>
          )}
          <div className="trace-list">
            {liveTrace.map((ev, idx) => (
              <div key={`${ev.timestamp}-${idx}`} className="trace-item">
                {ev.type === "stage" && (
                  <>
                    <span style={{ color: ev.status === "done" ? "#34d399" : "#38bdf8" }}>
                      [{ev.status === "done" ? "DONE" : "STEP"}]
                    </span>
                    <span>
                      {ev.title}
                      {ev.detail ? ` — ${ev.detail}` : ""}
                    </span>
                  </>
                )}
                {ev.type === "tool_call" && (
                  <>
                    <span style={{ color: "#fbbf24" }}>[TOOL→]</span>
                    <span>
                      {ev.toolName}: {ev.summary}
                    </span>
                  </>
                )}
                {ev.type === "tool_result" && (
                  <>
                    <span style={{ color: "#a78bfa" }}>[←RES]</span>
                    <span>
                      {ev.toolName}: {ev.summary}
                    </span>
                  </>
                )}
                {ev.type === "policy_check" && (
                  <>
                    <span style={{ color: ev.passed ? "#34d399" : "#f87171" }}>
                      [{ev.passed ? "PASS" : "BLOCK"}]
                    </span>
                    <span>
                      红线自检 ({ev.recipient}):{" "}
                      {ev.passed
                        ? ev.autoRevised
                          ? "违规已拦截并自动改写通过"
                          : "全部红线通过"
                        : ev.violations.join("；")}
                    </span>
                  </>
                )}
                {ev.type === "complete" && (
                  <>
                    <span style={{ color: "#34d399" }}>[COMPLETE]</span>
                    <span>整理完成，耗时 {(ev.durationMs / 1000).toFixed(1)}s</span>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Diff Summary Banner after a Re-run */}
      {meaningfulDiffs.length > 0 && !isRunningAgent && (
        <div className="diff-panel">
          <div className="diff-title">
            <GitCompareArrows size={15} />
            动态重跑变更对比（本次刷新了 {meaningfulDiffs.length} 类知识卡片）
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ marginLeft: "auto" }}
              onClick={() => setShowTraceLog((v) => !v)}
            >
              {showTraceLog ? "隐藏运行轨迹" : "查看 Harness 执行轨迹"}
            </button>
          </div>
          <div className="diff-list">
            {meaningfulDiffs.map((d) => (
              <div key={d.cardType}>
                <strong>{d.cardTitle}</strong>：{d.summary}
              </div>
            ))}
          </div>
        </div>
      )}

      {!isRunningAgent && meaningfulDiffs.length === 0 && !showTraceLog && liveTrace.length > 0 && (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setShowTraceLog(true)}
          >
            <Terminal size={13} />
            查看 Agent 执行轨迹 ({liveTrace.length} 步)
          </button>
        </div>
      )}

      {/* CARD 1: 项目真相与冲突对账卡 */}
      {truth && showCard("truth_reconciliation") && (
        <section className="k-card">
          <div className="k-card-header">
            <h3 className="k-card-title">
              <Sparkles size={17} color="#0b6e7c" />
              1. 项目真相与冲突对账卡
              <ChangePill status={truth.card.changeStatus} summary={truth.card.changeSummary} />
            </h3>
            <span className="badge badge-danger">
              检出 {truth.payload.conflicts.length} 项新旧冲突
            </span>
          </div>
          <div className="k-card-body">
            <div
              style={{
                padding: "11px 14px",
                background: "#f0fdfa",
                border: "1px solid #99f6e4",
                borderRadius: 10,
                fontSize: 13.5,
                color: "#115e59",
                fontWeight: 500,
              }}
            >
              {truth.payload.summary}
            </div>

            <div className="kpi-grid">
              <div className="kpi-box">
                <div className="kpi-label">纠偏后项目阶段</div>
                <div className="kpi-value">{truth.payload.projectStage}</div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">真实预算/报价口径</div>
                <div className="kpi-value">{truth.payload.budgetStatus}</div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">关键时间节奏</div>
                <div className="kpi-value">{truth.payload.timelineOverview}</div>
              </div>
            </div>

            <div className="section-label">新旧信息冲突对账（点击证据在左侧定位原文）</div>
            {truth.payload.conflicts.map((conf) => (
              <div key={conf.id} className="conflict-item">
                <div
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
                >
                  <strong
                    style={{ fontSize: 13.5, display: "inline-flex", alignItems: "center", gap: 6 }}
                  >
                    <AlertTriangle size={14} color="#b91c1c" />
                    {conf.field}
                  </strong>
                  <span
                    className={`badge ${conf.severity === "high" ? "badge-danger" : "badge-warn"}`}
                  >
                    {conf.severity === "high" ? "高风险冲突" : "状态更新"}
                  </span>
                </div>
                <div className="conflict-compare">
                  <div className="conflict-old">旧账：{conf.oldValue}</div>
                  <div className="conflict-new">最新真相：{conf.newValue}</div>
                </div>
                <div style={{ fontSize: 12.5, color: "#475569" }}>{conf.explanation}</div>
                <EvidenceChips evidence={conf.evidence} />
              </div>
            ))}

            {truth.payload.crossProjectNoise.length > 0 && (
              <>
                <div className="section-label">跨项目串台剥离区（已隔离，防混入本项目）</div>
                {truth.payload.crossProjectNoise.map((noise) => (
                  <div key={noise.id} className="noise-box">
                    <div
                      style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
                    >
                      <Split size={14} color="#57534e" />
                      <strong>{noise.title}</strong>
                      <span className="badge badge-neutral">归属：{noise.relatedProject}</span>
                    </div>
                    <div style={{ fontSize: 12.5, color: "#57534e" }}>{noise.actionNote}</div>
                    <EvidenceChips evidence={noise.evidence} />
                  </div>
                ))}
              </>
            )}
          </div>
        </section>
      )}

      {/* CARD 2: 人物立场与口径红线卡 */}
      {stakeholder && showCard("stakeholder_protocol") && (
        <section className="k-card">
          <div className="k-card-header">
            <h3 className="k-card-title">
              <Users size={17} color="#1d4ed8" />
              2. 人物立场与口径红线卡
              <ChangePill
                status={stakeholder.card.changeStatus}
                summary={stakeholder.card.changeSummary}
              />
            </h3>
            <span className="badge badge-danger">
              {stakeholder.payload.communicationRedlines.length} 条硬性红线
            </span>
          </div>
          <div className="k-card-body">
            <div className="section-label">录音说话人还原与各方立场</div>
            <div className="stakeholder-grid">
              {stakeholder.payload.stakeholders.map((st) => {
                const roleMeta = ROLE_LABELS[st.roleType] ?? ROLE_LABELS.sales;
                return (
                  <div key={st.id} className="stakeholder-card">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                      }}
                    >
                      <strong>
                        {st.name}
                        {st.speakerAlias && (
                          <span
                            style={{
                              fontWeight: 500,
                              fontSize: 12,
                              color: "#64748b",
                              marginLeft: 6,
                              fontFamily: "var(--font-mono)",
                            }}
                          >
                            ({st.speakerAlias})
                          </span>
                        )}
                      </strong>
                      <span className={`badge ${roleMeta.cls}`}>{roleMeta.text}</span>
                    </div>
                    <div style={{ fontSize: 12, color: "#64748b" }}>{st.org}</div>
                    <div style={{ fontSize: 12.5, color: "#1e293b", fontWeight: 500 }}>
                      {st.stance}
                    </div>
                    <ul
                      style={{
                        margin: "2px 0 0",
                        paddingLeft: 16,
                        fontSize: 12.5,
                        color: "#334155",
                      }}
                    >
                      {st.coreConcerns.map((c) => (
                        <li key={`${st.id}-${c}`}>{c}</li>
                      ))}
                    </ul>
                    <EvidenceChips evidence={st.evidence} />
                  </div>
                );
              })}
            </div>

            <div className="section-label">口径隔离与保密红线（自动喂入下方草稿自检器）</div>
            {stakeholder.payload.communicationRedlines.map((red) => {
              const aud = AUDIENCE_LABELS[red.targetAudience] ?? AUDIENCE_LABELS.all;
              return (
                <div key={red.id} className="redline-item">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <ShieldAlert size={15} color="#b91c1c" />
                    <strong style={{ fontSize: 13.5, color: "#7f1d1d" }}>{red.rule}</strong>
                    <span className={`badge ${aud.cls}`}>{aud.text}</span>
                  </div>
                  <div style={{ fontSize: 12.5, color: "#7f1d1d" }}>{red.reason}</div>
                  <div className="pill-list">
                    {red.mustNotMention.map((w) => (
                      <span key={`${red.id}-no-${w}`} className="badge badge-danger">
                        禁提：{w}
                      </span>
                    ))}
                    {red.mustDo.map((w) => (
                      <span key={`${red.id}-do-${w}`} className="badge badge-ok">
                        必做：{w}
                      </span>
                    ))}
                  </div>
                  <EvidenceChips evidence={red.evidence} />
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* CARD 3: 技术转译与能力边界卡 */}
      {tech && showCard("tech_boundary") && (
        <section className="k-card">
          <div className="k-card-header">
            <h3 className="k-card-title">
              <Cpu size={17} color="#0f766e" />
              3. 技术转译与「汐眼 S2」能力边界卡
              <ChangePill status={tech.card.changeStatus} summary={tech.card.changeSummary} />
            </h3>
            <span className="badge badge-warn">
              {tech.payload.missingParameters.length} 项待补关键参数
            </span>
          </div>
          <div className="k-card-body">
            {tech.payload.asrCorrections.length > 0 && (
              <>
                <div className="section-label">录音 ASR 错词与传话失真纠偏</div>
                <div className="asr-grid">
                  {tech.payload.asrCorrections.map((item) => (
                    <div
                      key={`${item.wrongTerm}-${item.correctTerm}`}
                      className="asr-pill"
                      title={item.context}
                    >
                      <span style={{ textDecoration: "line-through", color: "#94a3b8" }}>
                        {item.wrongTerm}
                      </span>
                      <ArrowRight size={12} color="#0b6e7c" />
                      <strong style={{ color: "#0f172a" }}>{item.correctTerm}</strong>
                    </div>
                  ))}
                </div>
              </>
            )}

            <div className="section-label">复杂技术诉求大白话转译 × 沧汀产品能力边界</div>
            {tech.payload.capabilityItems.map((cap) => {
              const meta = BOUNDARY_META[cap.boundaryStatus] ?? BOUNDARY_META.rd_evaluation;
              return (
                <div key={cap.id} className="cap-item">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <strong style={{ fontSize: 13.5 }}>客户原话：{cap.customerPhrase}</strong>
                    <div style={{ display: "flex", gap: 6 }}>
                      <span className={`badge ${meta.cls}`}>{meta.text}</span>
                      <span className="badge badge-neutral">归口：{cap.ownerDept}</span>
                    </div>
                  </div>
                  <div style={{ fontSize: 13, color: "#0f172a" }}>
                    <strong>大白话转译：</strong>
                    {cap.plainTranslation}
                  </div>
                  <div style={{ fontSize: 12.5, color: "#475569" }}>{cap.explanation}</div>
                  <EvidenceChips evidence={cap.evidence} />
                </div>
              );
            })}

            <div className="section-label">阻塞报价与评估的缺失参数（还没问清的坑）</div>
            {tech.payload.missingParameters.length === 0 ? (
              <div className="badge badge-ok" style={{ alignSelf: "flex-start" }}>
                <CheckCircle2 size={14} /> 关键现场参数已全部补齐！
              </div>
            ) : (
              <div className="missing-grid">
                {tech.payload.missingParameters.map((mp) => (
                  <div key={mp.id} className="missing-card">
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <HelpCircle size={14} color="#b45309" />
                      <strong style={{ fontSize: 13, color: "#78350f" }}>{mp.paramName}</strong>
                    </div>
                    <div style={{ fontSize: 12.5, color: "#92400e" }}>{mp.whyCritical}</div>
                    <div style={{ fontSize: 12, color: "#78350f" }}>
                      <strong>找谁问：</strong>
                      {mp.askWhom}
                    </div>
                    <div style={{ fontSize: 12, color: "#78350f" }}>
                      <strong>阻塞环节：</strong>
                      {mp.blockingStep}
                    </div>
                    <EvidenceChips evidence={mp.evidence} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* CARD 4: 分阶段推进路线卡 */}
      {roadmap && showCard("action_roadmap") && (
        <section className="k-card">
          <div className="k-card-header">
            <h3 className="k-card-title">
              <ListChecks size={17} color="#0b6e7c" />
              4. 分阶段推进路线卡（按 DDL 与依赖排序）
              <ChangePill status={roadmap.card.changeStatus} summary={roadmap.card.changeSummary} />
            </h3>
            <span className="badge badge-brand">
              已完成 {roadmap.payload.actions.filter((a) => a.completed).length} /{" "}
              {roadmap.payload.actions.length}
            </span>
          </div>
          <div className="k-card-body">
            {roadmap.payload.actions.map((act) => {
              const urg = URGENCY_META[act.urgency] ?? URGENCY_META.normal;
              return (
                <div key={act.id} className={`action-item ${act.completed ? "done" : ""}`}>
                  <input
                    type="checkbox"
                    className="action-checkbox"
                    checked={Boolean(act.completed)}
                    onChange={(e) => void toggleActionItem(act.id, e.target.checked)}
                  />
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 5 }}>
                    <div
                      style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}
                    >
                      <strong
                        style={{
                          fontSize: 13.5,
                          textDecoration: act.completed ? "line-through" : "none",
                        }}
                      >
                        {act.title}
                      </strong>
                      <span className={`badge ${urg.cls}`}>{urg.text}</span>
                      <span className="badge badge-brand">DDL：{act.deadline}</span>
                      <span className="badge badge-neutral">
                        {CATEGORY_LABELS[act.category] ?? act.category}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, color: "#475569" }}>
                      <strong>对象：</strong>
                      {act.targetParty}
                      {act.dependsOn && (
                        <>
                          {" "}
                          · <strong style={{ color: "#b45309" }}>前置依赖：</strong>
                          {act.dependsOn}
                        </>
                      )}
                    </div>
                    <div style={{ fontSize: 12.5, color: "#334155" }}>{act.details}</div>
                    <EvidenceChips evidence={act.evidence} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* CARD 5: 分口径沟通与交付草稿卡 */}
      {drafts && showCard("isolated_drafts") && drafts.payload.drafts.length > 0 && (
        <section className="k-card">
          <div className="k-card-header">
            <h3 className="k-card-title">
              <Mail size={17} color="#6d28d9" />
              5. 分口径沟通与交付草稿卡（内置红线自检）
              <ChangePill status={drafts.card.changeStatus} summary={drafts.card.changeSummary} />
            </h3>
            <span className="badge badge-ok">
              <ShieldCheck size={13} />
              物理隔离 · {drafts.payload.drafts.length} 套口径
            </span>
          </div>
          <div className="k-card-body">
            <div className="draft-tabs">
              {drafts.payload.drafts.map((d, idx) => {
                const active =
                  idx === Math.min(selectedDraftIndex, drafts.payload.drafts.length - 1);
                const aud = AUDIENCE_LABELS[d.audienceType] ?? AUDIENCE_LABELS.owner;
                return (
                  <button
                    key={d.id}
                    type="button"
                    className={`draft-tab ${active ? "active" : ""}`}
                    onClick={() => setSelectedDraftIndex(idx)}
                  >
                    <span>{d.recipient}</span>
                    {!active && <span className={`badge ${aud.cls}`}>{aud.text}</span>}
                  </button>
                );
              })}
            </div>

            {(() => {
              const currentDraft =
                drafts.payload.drafts[
                  Math.min(selectedDraftIndex, drafts.payload.drafts.length - 1)
                ];
              if (!currentDraft) return null;
              const aud = AUDIENCE_LABELS[currentDraft.audienceType] ?? AUDIENCE_LABELS.owner;
              return (
                <>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <strong style={{ fontSize: 14 }}>{currentDraft.title}</strong>
                        <span className={`badge ${aud.cls}`}>{aud.text}</span>
                      </div>
                      <div style={{ fontSize: 12.5, color: "#64748b", marginTop: 2 }}>
                        发送目标：{currentDraft.purpose}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void handleCopy(currentDraft.id, currentDraft.content)}
                    >
                      {copiedId === currentDraft.id ? (
                        <>
                          <Check size={13} color="#047857" /> 已复制
                        </>
                      ) : (
                        <>
                          <ClipboardCopy size={13} /> 复制草稿
                        </>
                      )}
                    </button>
                  </div>

                  <div className="draft-content-box">{currentDraft.content}</div>

                  <div
                    className={`policy-audit-box ${currentDraft.policyCheck.passed ? "" : "failed"}`}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
                      {currentDraft.policyCheck.passed ? (
                        <ShieldCheck size={15} color="#047857" />
                      ) : (
                        <ShieldAlert size={15} color="#b91c1c" />
                      )}
                      <span>
                        {currentDraft.policyCheck.passed
                          ? `红线自检 Verifier 通过（已核验 ${currentDraft.policyCheck.checkedRules.length} 条口径规则）`
                          : `红线自检发现 ${currentDraft.policyCheck.violationsFound.length} 条风险提示`}
                      </span>
                      {currentDraft.policyCheck.autoRevised && (
                        <span className="badge badge-brand">🛡️ Agent 已自动拦截并重写修正</span>
                      )}
                    </div>
                    {currentDraft.policyCheck.revisionNote && (
                      <div style={{ color: "#0b6e7c" }}>
                        {currentDraft.policyCheck.revisionNote}
                      </div>
                    )}
                    {currentDraft.policyCheck.violationsFound.length > 0 && (
                      <ul style={{ margin: 0, paddingLeft: 18, color: "#b91c1c" }}>
                        {currentDraft.policyCheck.violationsFound.map((v) => (
                          <li key={v}>{v}</li>
                        ))}
                      </ul>
                    )}
                    <div className="pill-list">
                      {currentDraft.policyCheck.checkedRules.map((rule) => (
                        <span key={rule} className="badge badge-ok">
                          ✓ {rule}
                        </span>
                      ))}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        </section>
      )}
    </>
  );
}
