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
        style={{ position: "static", margin: 0, border: "none", padding: 20 }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <strong style={{ fontSize: 15, display: "inline-flex", alignItems: "center", gap: 7 }}>
            <Settings size={16} />
            OpenAI 兼容模型 API 设置
          </strong>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setShowSettingsModal(false)}
          >
            <X size={15} />
          </button>
        </div>

        <div
          style={{
            padding: "10px 12px",
            borderRadius: 8,
            background: health?.llmConfigured ? "#ecfdf5" : "#fffbeb",
            border: `1px solid ${health?.llmConfigured ? "#a7f3d0" : "#fde68a"}`,
            fontSize: 12.5,
            color: health?.llmConfigured ? "#065f46" : "#92400e",
          }}
        >
          {health?.llmConfigured
            ? `服务端 .env 已配置默认模型（${health.model}）。如需临时切换其他 OpenAI 兼容模型，可在下方覆盖（仅保存在当前浏览器会话）。`
            : "服务端 .env 尚未检测到 LLM_API_KEY。你可以直接在项目根目录 .env 配置，或在下方临时填入本次测试用 Key。"}
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
          <span>API Base URL（支持任意 OpenAI 兼容接口）</span>
          <input
            className="input-field"
            value={baseURL}
            onChange={(e) => setBaseURL(e.target.value)}
            placeholder="https://api.deepseek.com 或 https://dashscope.aliyuncs.com/compatible-mode/v1"
          />
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
          <span>模型名称（Model ID）</span>
          <input
            className="input-field"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="deepseek-chat / qwen-plus / gpt-4o"
          />
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
          <span>API Key（留空则使用服务端 .env 默认值）</span>
          <input
            type="password"
            className="input-field"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="sk-..."
          />
        </label>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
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
