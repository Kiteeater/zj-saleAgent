import { RotateCcw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

export function SettingsModal() {
  const {
    showSettingsModal,
    setShowSettingsModal,
    health,
    llmOverride,
    setLlmOverride,
    project,
    resetDemoProject,
    pushToast,
  } = useWorkspaceStore();

  const [baseURL, setBaseURL] = useState(
    llmOverride.baseURL || health?.baseURL || "https://api.deepseek.com",
  );
  const [model, setModel] = useState(llmOverride.model || health?.model || "deepseek-chat");
  const [apiKey, setApiKey] = useState(llmOverride.apiKey || "");

  useEffect(() => {
    if (!showSettingsModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowSettingsModal(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showSettingsModal, setShowSettingsModal]);

  if (!showSettingsModal) return null;

  const handleSave = () => {
    setLlmOverride({
      apiKey: apiKey.trim() || undefined,
      baseURL: baseURL.trim() || undefined,
      model: model.trim() || undefined,
    });
    setShowSettingsModal(false);
    pushToast("success", "模型配置已更新（仅当前会话生效）");
  };

  return (
    <div className="backdrop">
      <button
        type="button"
        tabIndex={-1}
        aria-label="关闭弹窗"
        className="backdrop-dismiss"
        onClick={() => setShowSettingsModal(false)}
      />
      <dialog open className="modal" aria-label="模型与工作区设置">
        <div className="overlay-header">
          <div>
            <h2>模型与工作区设置</h2>
            <div className="overlay-sub">
              支持任意 OpenAI 兼容接口，临时 Key 仅存于当前浏览器会话。
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-icon"
            aria-label="关闭设置窗口"
            onClick={() => setShowSettingsModal(false)}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="overlay-body">
          <div className={health?.llmConfigured ? "info-box" : "warning-box"}>
            {health?.llmConfigured
              ? `服务端已配置默认模型（${health.model}）。如需临时切换其他模型，可在下方覆盖。`
              : "服务端尚未检测到 LLM_API_KEY。文件解析、项目管理、人物关系与红线校验均可离线运行；配置 Key 后可启用 Agent 自由问答与自动改稿。"}
          </div>

          <div className="inline-row">
            <span className="field-hint">快捷预设：</span>
            <button
              type="button"
              className="chip"
              onClick={() => {
                setBaseURL("https://api.deepseek.com");
                setModel("deepseek-chat");
              }}
            >
              DeepSeek Chat
            </button>
            <button
              type="button"
              className="chip"
              onClick={() => {
                setBaseURL("https://dashscope.aliyuncs.com/compatible-mode/v1");
                setModel("qwen-plus");
              }}
            >
              通义千问 Qwen
            </button>
            <button
              type="button"
              className="chip"
              onClick={() => {
                setBaseURL("https://api.openai.com/v1");
                setModel("gpt-4o");
              }}
            >
              OpenAI GPT-4o
            </button>
          </div>

          <div className="form-section">
            <div className="grid-2">
              <label className="field">
                <span className="field-label">API Base URL</span>
                <input
                  className="input"
                  value={baseURL}
                  onChange={(e) => setBaseURL(e.target.value)}
                  placeholder="https://api.deepseek.com"
                />
              </label>

              <label className="field">
                <span className="field-label">模型名称（Model ID）</span>
                <input
                  className="input"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="deepseek-chat"
                />
              </label>
            </div>

            <label className="field">
              <span className="field-label">
                <span>API Key</span>
                <span className="field-hint">留空则沿用服务端默认配置</span>
              </span>
              <input
                type="password"
                className="input"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-..."
              />
            </label>
          </div>

          {project && ["scene-c-yanhu", "scene-a-wanyu", "cross-ct-26110"].includes(project.id) && (
            <div className="settings-danger-zone">
              <div>
                <strong className="settings-danger-title">重置演示数据</strong>
                <p className="muted-copy">恢复砚湖水库、望桐桥、湾屿理工等预置项目至初始状态。</p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  if (window.confirm("确定将预置演示项目与人物状态恢复到初始数据吗？")) {
                    void resetDemoProject();
                    setShowSettingsModal(false);
                  }
                }}
              >
                <RotateCcw size={13} aria-hidden="true" />
                重置演示
              </button>
            </div>
          )}
        </div>

        <div className="overlay-footer">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setApiKey("");
              setLlmOverride({});
              setShowSettingsModal(false);
              pushToast("info", "已恢复服务端默认模型配置");
            }}
          >
            恢复默认模型
          </button>
          <div className="inline-row">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowSettingsModal(false)}
            >
              取消
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleSave}>
              保存设置
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
