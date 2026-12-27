import type { EvidenceQuote, TechBoundaryPayload } from "@cangting/shared";
import { ArrowUpRight, BookOpen, ChevronDown, ChevronRight, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { S2_PRODUCT_BASELINE, getProjectSalesKnowledge } from "../lib/salesKnowledgeBriefing";
import type { ProjectDTO } from "../store/useWorkspaceStore";

const BOUNDARY_LABELS: Record<string, { label: string; cls: string }> = {
  standard_s2: { label: "S2 标配", cls: "badge-ok" },
  engineering_schedule: { label: "工程排期", cls: "badge-owner" },
  rd_evaluation: { label: "研发评估", cls: "badge-warn" },
  out_of_scope: { label: "超范围", cls: "badge-danger" },
};

export function CapabilityBoundaryPanel({
  capabilityItems,
  onJumpQuote,
}: {
  capabilityItems: TechBoundaryPayload["capabilityItems"];
  onJumpQuote: (quote: EvidenceQuote, labelHint?: string) => void;
}) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [baselineOpen, setBaselineOpen] = useState(false);

  const toggle = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="doc-paper reference-paper">
      <section className="paper-section">
        <div className="paper-section-head">
          <h2 className="paper-h2">需求边界与归口</h2>
          <span className="section-count num-tabular">{capabilityItems.length} 项</span>
        </div>

        {capabilityItems.length === 0 ? (
          <p className="muted-copy">导入沟通记录后自动标定能力边界。</p>
        ) : (
          <div className="compact-list-rows">
            {capabilityItems.map((item) => {
              const boundary = BOUNDARY_LABELS[item.boundaryStatus] ?? {
                label: item.boundaryStatus,
                cls: "badge-neutral",
              };
              const expanded = expandedIds.has(item.id);
              const firstEvidence = item.evidence[0];

              return (
                <article
                  key={item.id}
                  className={`compact-expand-row ${expanded ? "is-open" : ""}`}
                >
                  <div className="compact-row-bar">
                    <button
                      type="button"
                      className="compact-row-trigger"
                      aria-expanded={expanded}
                      onClick={() => toggle(item.id)}
                    >
                      <ChevronRight
                        size={14}
                        className={`disclosure-caret ${expanded ? "is-open" : ""}`}
                        aria-hidden="true"
                      />
                      <span className={`badge shrink-0 ${boundary.cls}`}>{boundary.label}</span>
                      <span className="compact-row-title">{item.customerPhrase}</span>
                      <span className="muted-copy shrink-0">{item.ownerDept}</span>
                    </button>
                    {firstEvidence && (
                      <button
                        type="button"
                        className="anchor-jump-btn shrink-0"
                        onClick={() => onJumpQuote(firstEvidence, item.customerPhrase)}
                      >
                        <span>原话</span>
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  {expanded && (
                    <div className="compact-row-detail">
                      <p className="verify-detail-line">
                        <span className="verify-detail-label">转译：</span>
                        <span>{item.plainTranslation}</span>
                      </p>
                      <p className="verify-detail-line">
                        <span className="verify-detail-label">边界：</span>
                        <span>{item.explanation}</span>
                      </p>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <div className="knowledge-drawer-card">
        <button
          type="button"
          className="knowledge-drawer-toggle"
          aria-expanded={baselineOpen}
          onClick={() => setBaselineOpen((v) => !v)}
        >
          <span className="knowledge-drawer-left">
            <ShieldCheck size={15} aria-hidden="true" />
            <strong>{S2_PRODUCT_BASELINE.productName} · 通用基准</strong>
            <span className="badge badge-neutral num-tabular">
              {S2_PRODUCT_BASELINE.items.length} 条
            </span>
          </span>
          <span className="knowledge-drawer-cta">
            {baselineOpen ? (
              <ChevronDown size={14} aria-hidden="true" />
            ) : (
              <ChevronRight size={14} aria-hidden="true" />
            )}
          </span>
        </button>

        {baselineOpen && (
          <div className="knowledge-drawer-body">
            <div className="s2-baseline-grid">
              {S2_PRODUCT_BASELINE.items.map((rule) => (
                <article key={rule.id} className="s2-baseline-card">
                  <div className="s2-baseline-head">
                    <h3 className="s2-baseline-title">{rule.title}</h3>
                    <span className={`badge ${rule.badgeClass}`}>{rule.tag}</span>
                  </div>
                  <p className="s2-baseline-desc">{rule.description}</p>
                </article>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function SalesTechKnowledgePanel({
  project,
  asrCorrections,
  onJumpQuote,
}: {
  project: ProjectDTO | null;
  asrCorrections: TechBoundaryPayload["asrCorrections"];
  onJumpQuote: (quote: EvidenceQuote, labelHint?: string) => void;
}) {
  const { sceneLabel, cards } = getProjectSalesKnowledge(project);

  return (
    <div className="doc-paper reference-paper">
      {asrCorrections.length > 0 && (
        <section className="paper-section">
          <div className="paper-section-head">
            <h2 className="paper-h2">错词纠正</h2>
            <span className="section-count num-tabular">{asrCorrections.length} 条</span>
          </div>

          <div className="asr-correction-list">
            {asrCorrections.map((asr) => {
              const firstEvidence = asr.evidence[0];
              const labelHint = `${asr.wrongTerm} → ${asr.correctTerm}`;
              return (
                <article key={asr.wrongTerm} className="asr-correction-row">
                  <div className="asr-correction-head">
                    <div className="asr-term-pair">
                      <span className="asr-term-wrong">{asr.wrongTerm}</span>
                      <span className="asr-term-arrow" aria-hidden="true">
                        →
                      </span>
                      <strong className="asr-term-correct">{asr.correctTerm}</strong>
                    </div>
                    {firstEvidence && (
                      <button
                        type="button"
                        className="anchor-jump-btn shrink-0"
                        onClick={() => onJumpQuote(firstEvidence, labelHint)}
                      >
                        <span>原话</span>
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <p className="muted-copy">{asr.context}</p>
                </article>
              );
            })}
          </div>
        </section>
      )}

      <section className="paper-section">
        <div className="paper-section-head">
          <h2 className="paper-h2">
            <BookOpen size={15} aria-hidden="true" />
            <span>场景速查</span>
          </h2>
          <span className="badge badge-neutral">{sceneLabel}</span>
        </div>

        <div className="knowledge-brief-grid">
          {cards.map((card) => (
            <article key={card.id} className="knowledge-brief-card">
              <span className="knowledge-cat-label">{card.category}</span>
              <h3 className="knowledge-card-title">{card.title}</h3>
              <ul className="compact-list knowledge-point-list">
                {card.keyPoints.map((pt) => (
                  <li key={pt}>{pt}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
