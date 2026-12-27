import { ArrowRight, CheckCircle2, Circle, Compass, Trophy, X } from "lucide-react";
import { DEFAULT_PROJECT_ID, useWorkspaceStore } from "../store/useWorkspaceStore";

export function OnboardingQuestBar({ compact = false }: { compact?: boolean }) {
  const { onboarding, projectsList, project, dismissOnboarding, openProjectDetail, setProjectTab } =
    useWorkspaceStore();

  if (onboarding.dismissed) return null;

  const targetProjectId =
    project?.id ?? projectsList.find((p) => p.id === DEFAULT_PROJECT_ID)?.id ?? projectsList[0]?.id;

  const steps = [
    {
      key: "inspectedProgress" as const,
      title: "看清项目关卡",
      hint: "3 秒定位当前阶段与最近 DDL",
      done: onboarding.inspectedProgress,
      onAction: () => {
        if (targetProjectId) {
          void openProjectDetail(targetProjectId, "overview");
        }
      },
    },
    {
      key: "resolvedParam" as const,
      title: "补齐 1 项卡点",
      hint: "填入实测值，进度条实时推进（支持撤销）",
      done: onboarding.resolvedParam,
      onAction: () => {
        if (targetProjectId) {
          void openProjectDetail(targetProjectId, "overview").then(() => {
            window.setTimeout(() => {
              document
                .getElementById("project-missing-params")
                ?.scrollIntoView({ behavior: "smooth", block: "center" });
            }, 120);
          });
        }
      },
    },
    {
      key: "copiedSafeDraft" as const,
      title: "体验安全盾发消息",
      hint: "检查合规口径并安全复制草稿",
      done: onboarding.copiedSafeDraft,
      onAction: () => {
        if (targetProjectId) {
          void openProjectDetail(targetProjectId, "drafts");
        } else {
          setProjectTab("drafts");
        }
      },
    },
  ];

  const doneCount = steps.filter((s) => s.done).length;
  const allDone = doneCount === steps.length;

  return (
    <section
      className={`onboarding-quest-bar ${compact ? "is-compact" : ""} ${allDone ? "is-complete" : ""}`}
      aria-label="新手快速上手任务"
    >
      <div className="quest-bar-head">
        <div className="quest-bar-title-group">
          <span className="quest-bar-icon" aria-hidden="true">
            {allDone ? <Trophy size={15} /> : <Compass size={15} />}
          </span>
          <strong className="quest-bar-title">
            {allDone ? "上手完成！你已掌握沧汀核心推进闭环" : "30 秒上手指南"}
          </strong>
          <span className="quest-progress-pill num-tabular">
            {doneCount} / {steps.length}
          </span>
        </div>

        <button
          type="button"
          className="btn btn-ghost btn-sm btn-icon"
          aria-label="关闭新手上手指南"
          title="收起指南（随时可从右上角问号重开）"
          onClick={dismissOnboarding}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      {!allDone && (
        <div className="quest-steps-grid">
          {steps.map((step, idx) => (
            <button
              key={step.key}
              type="button"
              className={`quest-step-card ${step.done ? "is-done" : ""}`}
              onClick={step.onAction}
            >
              <span className="quest-step-check" aria-hidden="true">
                {step.done ? <CheckCircle2 size={15} className="text-ok" /> : <Circle size={15} />}
              </span>
              <span className="quest-step-copy">
                <span className="quest-step-title">
                  {idx + 1}. {step.title}
                </span>
                <span className="quest-step-hint">{step.hint}</span>
              </span>
              {!step.done && (
                <ArrowRight size={13} className="quest-step-arrow" aria-hidden="true" />
              )}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
