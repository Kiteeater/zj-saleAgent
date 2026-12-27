import { Settings, X } from "lucide-react";
import { useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

export function SettingsModal() {
  const { showSettingsModal, setShowSettingsModal, health, llmOverride, setLlmOverride } =
    useWorkspaceStore();

  const [baseURL, setBaseURL] = useState(
    llmOverride.baseURL || health?.baseURL || "https://api.deepseek.com",
  );
  const [model, setModel] = useState(llmOverride.model || health?.model || "deepseek-chat");
  const [apiKey, setApiKey] = useState(llmOverride.apiKey || "");

  if (!showSettingsModal) return null;

  const handleSave = () => {
    setLlmOverride({
      apiKey: apiKey.trim() || undefined,
      baseURL: baseURL.trim() || undefined,
      model: model.trim() || undefined,
    });
    setShowSettingsModal(false);
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={() => setShowSettingsModal(false)}
      onKeyDown={(e) => {
        if (e.key === "Escape") setShowSettingsModal(false);
      }}
    >
      <dialog
        open
        className="modal-card"
        aria-label="OpenAI 兼容模型 API 设置"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <strong className="modal-title">
            <Settings size={16} aria-hidden="true" />
            OpenAI 兼容模型 API 设置
          </strong>
          <button
            type="button"
            className="btn btn-ghost btn-sm icon-btn"
            aria-label="关闭设置窗口"
            title="关闭"
            onClick={() => setShowSettingsModal(false)}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className={`modal-status-box ${health?.llmConfigured ? "is-ok" : "is-warn"}`}>
          {health?.llmConfigured
            ? `服务端 .env 已配置默认模型（${health.model}）。如需临时切换其他 OpenAI 兼容模型，可在下方覆盖（仅保存在当前浏览器会话）。`
            : "服务端 .env 尚未检测到 LLM_API_KEY。文件解析、蓝点提醒、人物组织网和实时红线校验均可离线运行；配置 Key 后可启用自由问答与自动改稿。"}
        </div>

        <label className="modal-field">
          <span>API Base URL（支持任意 OpenAI 兼容接口）</span>
          <input
            className="input-field"
            value={baseURL}
            onChange={(e) => setBaseURL(e.target.value)}
            placeholder="https://api.deepseek.com 或 https://dashscope.aliyuncs.com/compatible-mode/v1"
          />
        </label>

        <label className="modal-field">
          <span>模型名称（Model ID）</span>
          <input
            className="input-field"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="deepseek-chat / qwen-plus / gpt-4o"
          />
        </label>

        <label className="modal-field">
          <span>API Key（留空则使用服务端 .env 默认值）</span>
          <input
            type="password"
            className="input-field"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="sk-..."
          />
        </label>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setApiKey("");
              setLlmOverride({});
              setShowSettingsModal(false);
            }}
          >
            恢复服务端默认
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleSave}>
            保存设置
          </button>
        </div>
      </dialog>
    </div>
  );
}
