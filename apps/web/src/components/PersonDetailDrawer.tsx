import type { PersonProfile, PersonRoleType } from "@cangting/shared";
import {
  ArrowUpRight,
  CalendarClock,
  Circle,
  FileCode2,
  LayoutList,
  MessageSquarePlus,
  MessagesSquare,
  Network,
  Send,
  ShieldAlert,
  Sparkles,
  UserCheck,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import { patchVaultNote } from "../lib/api";
import { DEFAULT_PROJECT_ID, useWorkspaceStore } from "../store/useWorkspaceStore";
import { ContactPrep } from "./ContactPrep";
import {
  EASE_OUT,
  SPRING_PILL,
  TRANSITION_DRAWER_IN,
  TRANSITION_DRAWER_OUT,
} from "./MotionPrimitives";
import { WikilinkText } from "./WikilinkText";

const ROLE_LABELS: Record<PersonRoleType, string> = {
  owner_decision: "业主决策",
  owner_ops: "一线实操",
  channel_partner: "渠道代理",
  internal: "内部协同",
  sales: "我方销售",
};

function roleBadgeClass(roleType: PersonRoleType): string {
  if (roleType === "owner_decision" || roleType === "owner_ops") return "badge-owner";
  if (roleType === "channel_partner") return "badge-channel";
  return "badge-internal";
}

function formatUpdateTime(ts: number): string {
  if (!ts) return "刚刚更新";
  const diffMs = Date.now() - ts;
  if (diffMs >= 0 && diffMs < 60_000) return "刚刚更新";
  if (diffMs >= 60_000 && diffMs < 3_600_000) {
    return `${Math.floor(diffMs / 60_000)} 分钟前更新`;
  }
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `今日 ${hh}:${mm} 更新`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm} 更新`;
}

export function PersonDetailDrawer() {
  const {
    activeNav,
    prepProject,
    selectedPersonId,
    selectedPersonDetail,
    localPersonFallback,
    loadingPersonDetail,
    projectsList,
    project,
    selectPerson,
    markPersonRead,
    openProjectDetail,
    openPeopleGraphForProject,
    jumpToVaultNote,
    pushToast,
  } = useWorkspaceStore();

  const [drawerTab, setDrawerTab] = useState<"overview" | "markdown" | "prep">("overview");
  const [memoInput, setMemoInput] = useState("");
  const [memoStatus, setMemoStatus] = useState<string | null>(null);
  const [savingMemo, setSavingMemo] = useState(false);
  const reduced = useReducedMotion();

  useEffect(() => {
    if (selectedPersonId === undefined) return;
    setDrawerTab(prepProject ? "prep" : "overview");
    setMemoInput("");
    setMemoStatus(null);
  }, [selectedPersonId, prepProject]);

  useEffect(() => {
    if (!selectedPersonId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        void selectPerson(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedPersonId, selectPerson]);

  const isLocalOnly = Boolean(selectedPersonId?.startsWith("local:") && localPersonFallback);
  const selectedPerson: PersonProfile | null =
    !selectedPersonId || isLocalOnly || selectedPersonDetail?.person.id !== selectedPersonId
      ? null
      : (selectedPersonDetail?.person ?? null);

  const handleAppendMemo = async () => {
    if (!selectedPerson || !memoInput.trim()) return;
    setSavingMemo(true);
    setMemoStatus(null);
    try {
      const stamp = new Date().toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
      const res = await patchVaultNote({
        projectId:
          selectedPersonDetail?.note?.projectId ??
          selectedPerson.linkedProjects.find((p) => !p.isCrossProject)?.projectId ??
          project?.id ??
          DEFAULT_PROJECT_ID,
        expectedVersion: selectedPersonDetail?.note?.version,
        path: selectedPerson.notePath,
        operation: "append_section",
        heading: "手动补充批注",
        newText: `- [${stamp}] ${memoInput.trim()}`,
        reason: `用户为人物「${selectedPerson.name}」补充备注`,
      });
      if (res.policyBlocked) {
        setMemoStatus(`红线拦截：${res.violations.join("；")}`);
        pushToast("error", `红线拦截：${res.violations.join("；")}`);
      } else {
        setMemoInput("");
        setMemoStatus("已保存并同步到概览");
        pushToast("success", `已为「${selectedPerson.name}」追加一条批注`);
        await selectPerson(selectedPerson.id);
      }
    } catch (err) {
      setMemoStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingMemo(false);
    }
  };

  const titleName = isLocalOnly
    ? (localPersonFallback?.name ?? "相关人员")
    : (selectedPerson?.name ?? "加载中…");
  const titleRole = isLocalOnly ? localPersonFallback?.roleType : selectedPerson?.roleType;
  const titleOrg = isLocalOnly ? localPersonFallback?.org : selectedPerson?.org;
  const primaryProjectId =
    selectedPerson?.linkedProjects.find((p) => !p.isCrossProject)?.projectId ??
    project?.id ??
    DEFAULT_PROJECT_ID;

  const manualMemos = selectedPersonDetail?.manualMemos ?? [];
  const relatedActions = selectedPersonDetail?.relatedActions ?? [];
  const recentMentions = selectedPersonDetail?.recentMentions ?? [];

  return (
    <AnimatePresence>
      {selectedPersonId && (
        <motion.div
          key="person-drawer-backdrop"
          className="person-drawer-backdrop"
          aria-hidden="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: 0.16, ease: EASE_OUT } }}
          exit={{ opacity: 0, transition: { duration: 0.14, ease: EASE_OUT } }}
          onClick={() => void selectPerson(null)}
        />
      )}
      {selectedPersonId && (
        <motion.aside
          key="person-drawer"
          className="person-drawer"
          aria-label="人物详情档案"
          initial={reduced ? { opacity: 0 } : { x: "100%", opacity: 0.7 }}
          animate={{ x: 0, opacity: 1, transition: TRANSITION_DRAWER_IN }}
          exit={
            reduced
              ? { opacity: 0, transition: TRANSITION_DRAWER_OUT }
              : { x: "100%", opacity: 0.7, transition: TRANSITION_DRAWER_OUT }
          }
        >
          <div className="drawer-header">
            <div className="drawer-header-text">
              <h2 className="drawer-title">
                {titleName}
                {titleRole && (
                  <span className={`badge ${roleBadgeClass(titleRole)}`}>
                    {ROLE_LABELS[titleRole]}
                  </span>
                )}
                {selectedPerson?.hasUnreadUpdate && (
                  <span className="badge badge-unread-solid">
                    <span className="unread-pulse-dot-white" aria-hidden="true" />
                    新信息
                  </span>
                )}
              </h2>
              {titleOrg && <span className="drawer-org">{titleOrg}</span>}
            </div>

            <div className="drawer-header-actions">
              {!isLocalOnly && selectedPerson && activeNav !== "people" && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  title="在单项目阵营关系网中查看"
                  onClick={() => void openPeopleGraphForProject(primaryProjectId)}
                >
                  <Network size={13} aria-hidden="true" />
                  关系网
                </button>
              )}
              {!isLocalOnly && selectedPerson && (
                <button
                  type="button"
                  className={`btn btn-ghost btn-sm btn-icon ${drawerTab === "markdown" ? "is-active-icon" : ""}`}
                  aria-label={drawerTab === "markdown" ? "返回档案概览" : "查看 Markdown 源码"}
                  title={drawerTab === "markdown" ? "返回档案概览" : "查看 Markdown 源码"}
                  onClick={() =>
                    setDrawerTab((cur) => (cur === "markdown" ? "overview" : "markdown"))
                  }
                >
                  {drawerTab === "markdown" ? (
                    <LayoutList size={15} aria-hidden="true" />
                  ) : (
                    <FileCode2 size={15} aria-hidden="true" />
                  )}
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                aria-label="关闭人物卡片"
                title="关闭人物卡片"
                onClick={() => void selectPerson(null)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          </div>

          {!isLocalOnly && selectedPerson && (
            <div className="drawer-tabs-bar person-view-tabs">
              <div className="seg-group" role="tablist" aria-label="人物卡片视图">
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === "overview"}
                  className={`seg-tab has-motion-pill ${drawerTab === "overview" ? "seg-tab--active" : ""}`}
                  onClick={() => setDrawerTab("overview")}
                >
                  {drawerTab === "overview" && (
                    <motion.span
                      layoutId="drawer-tab-pill"
                      className="seg-tab-pill"
                      transition={SPRING_PILL}
                      aria-hidden="true"
                    />
                  )}
                  <span className="seg-tab-content">档案</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === "prep"}
                  className={`seg-tab has-motion-pill ${drawerTab === "prep" ? "seg-tab--active" : ""}`}
                  onClick={() => setDrawerTab("prep")}
                >
                  {drawerTab === "prep" && (
                    <motion.span
                      layoutId="drawer-tab-pill"
                      className="seg-tab-pill"
                      transition={SPRING_PILL}
                      aria-hidden="true"
                    />
                  )}
                  <span className="seg-tab-content">
                    <MessagesSquare size={13} aria-hidden="true" />
                    沟通准备
                  </span>
                </button>
              </div>
            </div>
          )}

          <motion.div
            className="drawer-body"
            key={drawerTab}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0, transition: { duration: 0.16, ease: EASE_OUT } }}
          >
            {isLocalOnly && localPersonFallback ? (
              <>
                <section className="drawer-section">
                  <h3 className="drawer-section-title">立场与核心诉求</h3>
                  <p className="body-copy">{localPersonFallback.stance}</p>
                  {localPersonFallback.coreConcerns.length > 0 && (
                    <ul className="compact-list">
                      {localPersonFallback.coreConcerns.map((concern) => (
                        <li key={concern}>{concern}</li>
                      ))}
                    </ul>
                  )}
                </section>

                {(localPersonFallback.redlines.length > 0 ||
                  localPersonFallback.mustNotMention.length > 0) && (
                  <section className="drawer-section">
                    <h3 className="drawer-section-title section-title-alert">
                      <ShieldAlert size={14} aria-hidden="true" />
                      口径红线与禁词
                    </h3>
                    {localPersonFallback.redlines.length > 0 && (
                      <ul className="compact-list alert-list">
                        {localPersonFallback.redlines.map((rule) => (
                          <li key={rule}>{rule}</li>
                        ))}
                      </ul>
                    )}
                    {localPersonFallback.mustNotMention.length > 0 && (
                      <div className="chip-wrap">
                        {localPersonFallback.mustNotMention.map((term) => (
                          <span key={term} className="badge badge-danger">
                            禁用：{term}
                          </span>
                        ))}
                      </div>
                    )}
                  </section>
                )}

                {localPersonFallback.projectCode && (
                  <section className="drawer-section">
                    <h3 className="drawer-section-title">所属项目</h3>
                    <div className="linked-project-row">
                      <div className="linked-project-main">
                        <span className="project-code num-tabular">
                          {localPersonFallback.projectCode}
                        </span>
                        <span className="linked-project-name">
                          {localPersonFallback.projectName}
                        </span>
                      </div>
                      <span className="linked-project-rel">本项目人员</span>
                    </div>
                  </section>
                )}
              </>
            ) : loadingPersonDetail && !selectedPerson ? (
              <p className="muted-copy">正在读取人物档案…</p>
            ) : selectedPerson ? (
              drawerTab === "prep" ? (
                <ContactPrep key={selectedPerson.id} person={selectedPerson} />
              ) : drawerTab === "markdown" ? (
                <div className="md-preview-box">
                  {selectedPersonDetail?.note ? (
                    <WikilinkText text={selectedPersonDetail.note.content} multiline />
                  ) : (
                    <p className="muted-copy">暂无 Markdown 源码。</p>
                  )}
                </div>
              ) : (
                <>
                  {selectedPerson.hasUnreadUpdate && (
                    <output className="unread-callout">
                      <div className="unread-callout-head">
                        <div className="unread-callout-label">
                          <span className="unread-pulse-dot" aria-hidden="true" />
                          <strong>
                            <Sparkles size={13} aria-hidden="true" />
                            新信息更新
                          </strong>
                          <span className="unread-callout-time num-tabular">
                            {formatUpdateTime(selectedPerson.updatedAt)}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void markPersonRead(selectedPerson.id)}
                        >
                          <UserCheck size={13} aria-hidden="true" />
                          确认已读
                        </button>
                      </div>
                      <p className="unread-callout-summary">
                        {selectedPerson.unreadSummary ??
                          "刚导入相关材料，请核对最新人物信息与口径红线。"}
                      </p>
                    </output>
                  )}

                  <section className="drawer-section">
                    <h3 className="drawer-section-title">立场</h3>
                    <p className="body-copy">{selectedPerson.stance}</p>
                    {selectedPerson.coreConcerns.length > 0 && (
                      <details className="drawer-disclosure">
                        <summary>核心诉求 ({selectedPerson.coreConcerns.length})</summary>
                        <ul className="compact-list">
                          {selectedPerson.coreConcerns.map((concern) => (
                            <li key={concern}>{concern}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </section>

                  {(selectedPerson.redlines.length > 0 ||
                    selectedPerson.mustNotMention.length > 0) && (
                    <section className="drawer-section">
                      <h3 className="drawer-section-title section-title-alert">
                        <ShieldAlert size={14} aria-hidden="true" />
                        红线禁提
                      </h3>
                      {selectedPerson.mustNotMention.length > 0 && (
                        <div className="chip-wrap">
                          {selectedPerson.mustNotMention.map((term) => (
                            <span key={term} className="badge badge-danger">
                              {term}
                            </span>
                          ))}
                        </div>
                      )}
                      {selectedPerson.redlines.length > 0 && (
                        <details className="drawer-disclosure">
                          <summary>红线细则 ({selectedPerson.redlines.length})</summary>
                          <ul className="compact-list alert-list">
                            {selectedPerson.redlines.map((rule) => (
                              <li key={rule}>{rule}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </section>
                  )}

                  {relatedActions.filter((a) => !a.completed).length > 0 && (
                    <section className="drawer-section">
                      <h3 className="drawer-section-title">
                        <CalendarClock size={14} aria-hidden="true" />
                        待办 ({relatedActions.filter((a) => !a.completed).length})
                      </h3>
                      <div className="drawer-actions-list">
                        {relatedActions
                          .filter((a) => !a.completed)
                          .map((act) => (
                            <button
                              key={`${act.projectId}-${act.id}`}
                              type="button"
                              className="drawer-action-row"
                              onClick={() => {
                                void openProjectDetail(act.projectId, "overview");
                              }}
                            >
                              <Circle
                                size={13}
                                className="muted-icon shrink-0"
                                aria-hidden="true"
                              />
                              <div className="drawer-action-body">
                                <span className="drawer-action-title">{act.title}</span>
                                <span className="drawer-action-meta">
                                  <span className="num-tabular">{act.projectCode}</span>
                                  <span>·</span>
                                  <span className={act.urgency === "urgent" ? "text-danger" : ""}>
                                    {act.deadline}
                                  </span>
                                </span>
                              </div>
                              <ArrowUpRight size={13} className="shrink-0" aria-hidden="true" />
                            </button>
                          ))}
                      </div>
                    </section>
                  )}

                  {selectedPersonDetail?.relatedDrafts &&
                    selectedPersonDetail.relatedDrafts.length > 0 && (
                      <section className="drawer-section">
                        <h3 className="drawer-section-title">沟通草稿</h3>
                        <div className="linked-projects-list">
                          {selectedPersonDetail.relatedDrafts.map((draft) => (
                            <button
                              key={`${draft.projectId ?? ""}-${draft.id}`}
                              type="button"
                              className="linked-project-row"
                              onClick={() => {
                                const targetProjectId = draft.projectId ?? primaryProjectId;
                                void (async () => {
                                  await openProjectDetail(targetProjectId, "drafts");
                                  useWorkspaceStore.getState().openDraftForRecipient(draft.id);
                                  await selectPerson(null);
                                })();
                              }}
                            >
                              <div className="linked-project-main">
                                <span className="linked-project-name">{draft.title}</span>
                              </div>
                              <span
                                className={`badge ${draft.policyCheck.passed ? "badge-ok" : "badge-danger"}`}
                              >
                                {draft.invalidReason
                                  ? "需重审"
                                  : draft.policyCheck.passed
                                    ? "已检查"
                                    : "违规"}
                              </span>
                            </button>
                          ))}
                        </div>
                      </section>
                    )}

                  <section className="drawer-section">
                    <h3 className="drawer-section-title">关联项目</h3>
                    <div className="linked-projects-list">
                      {selectedPerson.linkedProjects.map((lp) => (
                        <button
                          key={lp.projectId}
                          type="button"
                          className={`linked-project-row ${lp.isCrossProject ? "is-cross" : ""}`}
                          onClick={() => {
                            if (projectsList.some((p) => p.id === lp.projectId)) {
                              void openProjectDetail(lp.projectId, "overview");
                            } else {
                              void jumpToVaultNote(lp.projectCode, "structured");
                            }
                          }}
                        >
                          <div className="linked-project-main">
                            <span className="project-code num-tabular">{lp.projectCode}</span>
                            <span className="linked-project-name">{lp.projectName}</span>
                          </div>
                          <span className="linked-project-rel">
                            {lp.isCrossProject ? "隔离" : lp.relationLabel}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>

                  {manualMemos.length > 0 && (
                    <details className="drawer-disclosure drawer-section">
                      <summary>
                        <MessageSquarePlus size={13} aria-hidden="true" />
                        批注 ({manualMemos.length})
                      </summary>
                      <ul className="drawer-memo-list">
                        {manualMemos.map((memo, idx) => (
                          <li
                            key={`${memo.createdAt ?? idx}-${memo.text}`}
                            className="drawer-memo-item"
                          >
                            {memo.createdAt && (
                              <span className="drawer-memo-time num-tabular">{memo.createdAt}</span>
                            )}
                            <span className="drawer-memo-text">{memo.text}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}

                  {recentMentions.length > 0 && (
                    <details className="drawer-disclosure drawer-section">
                      <summary>原话提及 ({recentMentions.length})</summary>
                      <div className="drawer-mentions-list">
                        {recentMentions.slice(0, 4).map((mention) => (
                          <div
                            className="drawer-mention-card"
                            key={`${mention.materialId}-${mention.startOffset}-${mention.quote}`}
                          >
                            <div className="drawer-mention-meta">
                              <span>{mention.materialTitle}</span>
                              {mention.timestamp && (
                                <span className="num-tabular">{mention.timestamp}</span>
                              )}
                            </div>
                            <p className="drawer-mention-quote">{mention.quote}</p>
                            <button
                              type="button"
                              className="anchor-jump-btn"
                              onClick={async () => {
                                if (project?.id !== mention.projectId) {
                                  await useWorkspaceStore
                                    .getState()
                                    .switchProject(mention.projectId);
                                }
                                if (
                                  useWorkspaceStore.getState().project?.id === mention.projectId
                                ) {
                                  await useWorkspaceStore.getState().focusChatCitation(mention);
                                }
                              }}
                            >
                              原话
                              <ArrowUpRight size={12} aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </>
              )
            ) : (
              <p className="muted-copy">未找到该人物档案。</p>
            )}
          </motion.div>

          {!isLocalOnly && selectedPerson && drawerTab !== "prep" && (
            <div className="drawer-footer">
              <div className="memo-form">
                <input
                  type="text"
                  className="input"
                  aria-label="追加人物备忘"
                  placeholder="记一条备忘…"
                  value={memoInput}
                  onChange={(e) => setMemoInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleAppendMemo();
                  }}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={savingMemo || !memoInput.trim()}
                  onClick={() => void handleAppendMemo()}
                >
                  <Send size={13} aria-hidden="true" />
                  追加
                </button>
              </div>
              {memoStatus && <p className="status-feedback">{memoStatus}</p>}
            </div>
          )}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
