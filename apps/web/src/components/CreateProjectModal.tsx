import { X } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

export function CreateProjectModal() {
  const { showCreateProjectModal, setShowCreateProjectModal, createNewProject } =
    useWorkspaceStore();

  const [name, setName] = useState("");
  const [ownerOrg, setOwnerOrg] = useState("");
  const [code, setCode] = useState("");
  const [channelOrg, setChannelOrg] = useState("");
  const [currentStage, setCurrentStage] = useState("需求摸底");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!showCreateProjectModal) return;
    setName("");
    setOwnerOrg("");
    setCode("");
    setChannelOrg("");
    setCurrentStage("需求摸底");
    setFormError(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowCreateProjectModal(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showCreateProjectModal, setShowCreateProjectModal]);

  if (!showCreateProjectModal) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !ownerOrg.trim()) {
      setFormError("请填写项目名称和业主单位。");
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await createNewProject({
        name: name.trim(),
        ownerOrg: ownerOrg.trim(),
        code: code.trim() || undefined,
        channelOrg: channelOrg.trim() || undefined,
        currentStage: currentStage.trim() || "需求摸底",
      });
      setShowCreateProjectModal(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="backdrop">
      <button
        type="button"
        tabIndex={-1}
        aria-label="关闭弹窗"
        className="backdrop-dismiss"
        onClick={() => setShowCreateProjectModal(false)}
      />
      <dialog open className="modal" aria-label="新建项目">
        <div className="overlay-header">
          <div>
            <h2>新建销售项目</h2>
            <div className="overlay-sub">
              创建后会自动生成独立项目空间，可直接到 Agent 导入拜访材料。
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-icon"
            aria-label="关闭新建项目窗口"
            onClick={() => setShowCreateProjectModal(false)}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="overlay-body">
            {formError && (
              <div className="error-box" role="alert">
                {formError}
              </div>
            )}

            <label className="field">
              <span className="field-label">
                <span>项目名称</span>
                <span className="field-hint">必填</span>
              </span>
              <input
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：青岚泵站进水口水下巡查"
              />
            </label>

            <label className="field">
              <span className="field-label">
                <span>业主单位</span>
                <span className="field-hint">必填</span>
              </span>
              <input
                className="input"
                value={ownerOrg}
                onChange={(e) => setOwnerOrg(e.target.value)}
                placeholder="例如：青岚水利管理站"
              />
            </label>

            <div className="grid-2">
              <label className="field">
                <span className="field-label">
                  <span>项目编号</span>
                  <span className="field-hint">留空自动生成</span>
                </span>
                <input
                  className="input"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="如 CT-26115"
                />
              </label>

              <label className="field">
                <span className="field-label">
                  <span>当前阶段</span>
                </span>
                <select
                  className="select"
                  value={currentStage}
                  onChange={(e) => setCurrentStage(e.target.value)}
                >
                  <option value="需求摸底">需求摸底</option>
                  <option value="方案与边界确认">方案与边界确认</option>
                  <option value="报价测算">报价测算</option>
                  <option value="样机借测排期">样机借测排期</option>
                </select>
              </label>
            </div>

            <label className="field">
              <span className="field-label">
                <span>渠道代理单位</span>
                <span className="field-hint">直签项目可留空</span>
              </span>
              <input
                className="input"
                value={channelOrg}
                onChange={(e) => setChannelOrg(e.target.value)}
                placeholder="例如：沅砺工程服务有限公司"
              />
            </label>
          </div>

          <div className="overlay-footer">
            <span className="field-hint">所有数据仅保存在本地工作区</span>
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
                disabled={submitting || !name.trim() || !ownerOrg.trim()}
              >
                {submitting ? "创建中…" : "创建项目"}
              </button>
            </div>
          </div>
        </form>
      </dialog>
    </div>
  );
}
