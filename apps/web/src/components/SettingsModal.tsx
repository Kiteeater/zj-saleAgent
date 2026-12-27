import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

export function SettingsModal() {
  const {
    showSettingsModal,
    setShowSettingsModal,
    health,
    llmOverride,
    setLlmOverride,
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
      <dialog open className="modal" aria-label="OpenAI 兼容模型 API 设置">
        <div className="overlay-header">
          <div>
            <h2>模型与 Harness 接口设置</h2>
            <div className="overlay-sub">
              支持任意 OpenAI Chat Completions 兼容接口，临时 Key 仅存于当前浏览器会话。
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
              ? `服务端 .env 已配置默认模型（${health.model}）。如需临时切换其他 OpenAI 兼容模型，可在下方覆盖。`
              : "服务端 .env 尚未检测到 LLM_API_KEY。文件解析、蓝点提醒、人物组织网和实时红线校验均可离线运行；配置 Key 后可启用自由问答与自动改稿。"}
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

          <div className="wb-entry-card">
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
                <span className="field-hint">留空则沿用服务端 .env</span>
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
        </div>

        <div className="overlay-footer">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setApiKey("");
              setLlmOverride({});
              setShowSettingsModal(false);
              pushToast("info", "已恢复服务端默认模型配置");
            }}
          >
            恢复服务端默认
          </button>
          <div className="inline-row">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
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
