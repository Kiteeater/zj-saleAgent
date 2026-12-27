import { FolderPlus, X } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

export function CreateProjectModal() {
  const { showCreateProjectModal, setShowCreateProjectModal, createProject } = useWorkspaceStore();

  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [ownerOrg, setOwnerOrg] = useState("");
  const [channelOrg, setChannelOrg] = useState("");
  const [currentStage, setCurrentStage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (!showCreateProjectModal) return;
    setErrorText(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowCreateProjectModal(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showCreateProjectModal, setShowCreateProjectModal]);

  if (!showCreateProjectModal) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || submitting) return;
    setSubmitting(true);
    setErrorText(null);
    try {
      await createProject({
        name: name.trim(),
        code: code.trim(),
        ownerOrg: ownerOrg.trim(),
        channelOrg: channelOrg.trim() || null,
        currentStage: currentStage.trim() || undefined,
      });
      setName("");
      setCode("");
      setOwnerOrg("");
      setChannelOrg("");
      setCurrentStage("");
      setShowCreateProjectModal(false);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="backdrop">
      <button
        type="button"
        tabIndex={-1}
        aria-label="关闭新建项目弹窗"
        className="backdrop-dismiss"
        onClick={() => setShowCreateProjectModal(false)}
      />
      <dialog open className="modal" aria-label="新建项目知识库">
        <div className="overlay-header">
          <div>
            <h2>新建项目知识库</h2>
            <div className="overlay-sub">
              创建空白项目容器，后续可在聊天室粘贴会话原话自动整理归档。
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-icon"
            aria-label="关闭弹窗"
            onClick={() => setShowCreateProjectModal(false)}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="overlay-body">
            {errorText && (
              <div className="warning-box" role="alert">
                {errorText}
              </div>
            )}

            <div className="wb-entry-card">
              <div className="grid-2">
                <label className="field">
                  <span className="field-label">项目名称 *</span>
                  <input
                    className="input"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：青岚泵站"
                  />
                </label>

                <label className="field">
                  <span className="field-label">项目代号</span>
                  <input
                    className="input"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="例如：QL-01"
                  />
                </label>
              </div>

              <div className="grid-2">
                <label className="field">
                  <span className="field-label">业主单位</span>
                  <input
                    className="input"
                    value={ownerOrg}
                    onChange={(e) => setOwnerOrg(e.target.value)}
                    placeholder="选填"
                  />
                </label>

                <label className="field">
                  <span className="field-label">渠道 / 协作方</span>
                  <input
                    className="input"
                    value={channelOrg}
                    onChange={(e) => setChannelOrg(e.target.value)}
                    placeholder="选填"
                  />
                </label>
              </div>

              <label className="field">
                <span className="field-label">当前阶段</span>
                <input
                  className="input"
                  value={currentStage}
                  onChange={(e) => setCurrentStage(e.target.value)}
                  placeholder="例如：前期勘测 / 方案评估"
                />
              </label>
            </div>
          </div>

          <div className="overlay-footer">
            <span className="field-hint">创建后仅生成该项目独立上下文，不写入任何预设数据</span>
            <div className="inline-row">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowCreateProjectModal(false)}
              >
                取消
              </button>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={submitting || !name.trim()}
              >
                <FolderPlus size={14} aria-hidden="true" />
                {submitting ? "创建中…" : "确认创建"}
              </button>
            </div>
          </div>
        </form>
      </dialog>
    </div>
  );
}
