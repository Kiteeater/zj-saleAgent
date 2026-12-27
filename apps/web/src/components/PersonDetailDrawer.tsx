import type { PersonProfile, PersonRoleType } from "@cangting/shared";
import {
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  Circle,
  FileCode2,
  LayoutList,
  MessageSquarePlus,
  MessagesSquare,
  Network,
  Send,
  ShieldAlert,
  UserCheck,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { patchVaultNote } from "../lib/api";
import { DEFAULT_PROJECT_ID, useWorkspaceStore } from "../store/useWorkspaceStore";
import { ContactPrep } from "./ContactPrep";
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

export function PersonDetailDrawer() {
  const {
    activeNav,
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

  useEffect(() => {
    if (selectedPersonId === undefined) return;
    setDrawerTab("overview");
    setMemoInput("");
    setMemoStatus(null);
  }, [selectedPersonId]);

  if (!selectedPersonId) return null;

  const isLocalOnly = selectedPersonId.startsWith("local:") && Boolean(localPersonFallback);
  const selectedPerson: PersonProfile | null =
    isLocalOnly || selectedPersonDetail?.person.id !== selectedPersonId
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
    ? (localPersonFallback?.name ?? "干系人")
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
    <aside className="person-drawer" aria-label="人物详情档案">
      <div className="drawer-header">
        <div className="drawer-header-text">
          <h2 className="drawer-title">
            {titleName}
            {titleRole && (
              <span className={`badge ${roleBadgeClass(titleRole)}`}>{ROLE_LABELS[titleRole]}</span>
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
              onClick={() => setDrawerTab((cur) => (cur === "markdown" ? "overview" : "markdown"))}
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
              className={`seg-tab ${drawerTab === "overview" ? "seg-tab--active" : ""}`}
              onClick={() => setDrawerTab("overview")}
            >
              档案概览
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={drawerTab === "prep"}
              className={`seg-tab ${drawerTab === "prep" ? "seg-tab--active" : ""}`}
              onClick={() => setDrawerTab("prep")}
            >
              <MessagesSquare size={13} aria-hidden="true" />
              准备沟通
            </button>
          </div>
        </div>
      )}

      <div className="drawer-body" key={drawerTab}>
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
                    <span className="linked-project-name">{localPersonFallback.projectName}</span>
                  </div>
                  <span className="linked-project-rel">本项目干系人</span>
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
              {selectedPerson.aliases.filter((a) => a !== selectedPerson.name).length > 0 && (
                <p className="muted-copy">
                  常见称呼 / 录音代号：
                  {selectedPerson.aliases.filter((a) => a !== selectedPerson.name).join("、")}
                </p>
              )}

              {selectedPerson.hasUnreadUpdate && (
                <div className="unread-callout">
                  <div className="unread-callout-text">
                    <strong>
                      <span className="dot-indicator dot-blue" aria-hidden="true" />
                      有新同步动态待查阅
                    </strong>
                    <p>{selectedPerson.unreadSummary ?? "刚导入涉及该人物的新材料。"}</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm self-start"
                    onClick={() => void markPersonRead(selectedPerson.id)}
                  >
                    <UserCheck size={14} aria-hidden="true" />
                    标为已读
                  </button>
                </div>
              )}

              <section className="drawer-section">
                <h3 className="drawer-section-title">立场与核心诉求</h3>
                <p className="body-copy">{selectedPerson.stance}</p>
                {selectedPerson.coreConcerns.length > 0 && (
                  <ul className="compact-list">
                    {selectedPerson.coreConcerns.map((concern) => (
                      <li key={concern}>{concern}</li>
                    ))}
                  </ul>
                )}
              </section>

              {(selectedPerson.redlines.length > 0 || selectedPerson.mustNotMention.length > 0) && (
                <section className="drawer-section">
                  <h3 className="drawer-section-title section-title-alert">
                    <ShieldAlert size={14} aria-hidden="true" />
                    口径红线与禁词
                  </h3>
                  {selectedPerson.redlines.length > 0 && (
                    <ul className="compact-list alert-list">
                      {selectedPerson.redlines.map((rule) => (
                        <li key={rule}>{rule}</li>
                      ))}
                    </ul>
                  )}
                  {selectedPerson.mustNotMention.length > 0 && (
                    <div className="chip-wrap">
                      {selectedPerson.mustNotMention.map((term) => (
                        <span key={term} className="badge badge-danger">
                          禁用：{term}
                        </span>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {relatedActions.length > 0 && (
                <section className="drawer-section">
                  <h3 className="drawer-section-title">
                    <CalendarClock size={14} aria-hidden="true" />
                    关联待办（{relatedActions.filter((a) => !a.completed).length} 待完成）
                  </h3>
                  <div className="drawer-actions-list">
                    {relatedActions.map((act) => (
                      <button
                        key={`${act.projectId}-${act.id}`}
                        type="button"
                        className={`drawer-action-row ${act.completed ? "is-done" : ""}`}
                        onClick={() => {
                          void openProjectDetail(act.projectId, "overview");
                        }}
                      >
                        {act.completed ? (
                          <CheckCircle2 size={14} className="text-ok shrink-0" aria-hidden="true" />
                        ) : (
                          <Circle size={14} className="muted-icon shrink-0" aria-hidden="true" />
                        )}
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

              {manualMemos.length > 0 && (
                <section className="drawer-section">
                  <h3 className="drawer-section-title">
                    <MessageSquarePlus size={14} aria-hidden="true" />
                    手动补充批注（{manualMemos.length}）
                  </h3>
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
                </section>
              )}

              {selectedPersonDetail?.relatedDrafts &&
                selectedPersonDetail.relatedDrafts.length > 0 && (
                  <section className="drawer-section">
                    <div className="section-head-inline">
                      <h3 className="drawer-section-title">隔离沟通草稿</h3>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => {
                          const firstDraft = selectedPersonDetail.relatedDrafts[0];
                          const targetProjectId = firstDraft?.projectId ?? primaryProjectId;
                          void (async () => {
                            await openProjectDetail(targetProjectId, "drafts");
                            useWorkspaceStore
                              .getState()
                              .openDraftForRecipient(firstDraft?.id ?? null);
                            await selectPerson(null);
                          })();
                        }}
                      >
                        前往编辑
                      </button>
                    </div>
                    {selectedPersonDetail.relatedDrafts.map((draft) => (
                      <div key={`${draft.projectId ?? ""}-${draft.id}`} className="mini-draft-card">
                        <div className="mini-draft-head">
                          <strong>{draft.title}</strong>
                          <div className="mini-draft-badges">
                            {draft.projectCode && (
                              <span className="badge badge-neutral num-tabular">
                                {draft.projectCode}
                              </span>
                            )}
                            <span
                              className={`badge ${draft.policyCheck.passed ? "badge-ok" : "badge-danger"}`}
                            >
                              {draft.invalidReason
                                ? "需重审"
                                : draft.policyCheck.passed
                                  ? "已检查"
                                  : "违规"}
                            </span>
                          </div>
                        </div>
                        <p className="mini-draft-preview">{draft.content}</p>
                      </div>
                    ))}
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
                        {lp.relationLabel}
                        {lp.isCrossProject ? " · 已隔离" : ""}
                      </span>
                    </button>
                  ))}
                </div>
              </section>

              {recentMentions.length > 0 && (
                <section className="drawer-section">
                  <h3 className="drawer-section-title">原话提及（{recentMentions.length}）</h3>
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
                              await useWorkspaceStore.getState().switchProject(mention.projectId);
                            }
                            if (useWorkspaceStore.getState().project?.id === mention.projectId) {
                              await useWorkspaceStore.getState().focusChatCitation(mention);
                            }
                          }}
                        >
                          定位原话
                          <ArrowUpRight size={12} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )
        ) : (
          <p className="muted-copy">未找到该人物档案。</p>
        )}
      </div>

      {!isLocalOnly && selectedPerson && drawerTab !== "prep" && (
        <div className="drawer-footer">
          <div className="memo-form">
            <input
              type="text"
              className="input"
              aria-label="追加人物备忘"
              placeholder="补充一条拜访印象或口径提醒…"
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
    </aside>
  );
}
