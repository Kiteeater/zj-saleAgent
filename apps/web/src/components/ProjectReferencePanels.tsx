import type { EvidenceQuote, TechBoundaryPayload } from "@cangting/shared";
import { ArrowUpRight, BookOpen, ShieldCheck } from "lucide-react";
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
  return (
    <div className="doc-paper reference-paper">
      <section className="paper-section">
        <div className="paper-section-head">
          <h2 className="paper-h2">本项目需求能力边界与内部归口</h2>
          <span className="section-count num-tabular">{capabilityItems.length} 项定性</span>
        </div>

        {capabilityItems.length === 0 ? (
          <p className="muted-copy">
            当前项目尚未提炼具体需求边界，导入沟通记录后将自动对照汐眼 S2
            标定归口部门；下方为沧汀通用产品与提单基准。
          </p>
        ) : (
          <div className="capability-list">
            {capabilityItems.map((item) => {
              const boundary = BOUNDARY_LABELS[item.boundaryStatus] ?? {
                label: item.boundaryStatus,
                cls: "badge-neutral",
              };
              const firstEvidence = item.evidence[0];

              return (
                <article key={item.id} className="capability-row">
                  <div className="capability-row-head">
                    <div className="capability-row-badges">
                      <span className={`badge ${boundary.cls}`}>{boundary.label}</span>
                      <span className="capability-dept">归口：{item.ownerDept}</span>
                    </div>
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

                  <h3 className="capability-phrase">{item.customerPhrase}</h3>

                  <div className="capability-details">
                    <p className="verify-detail-line">
                      <span className="verify-detail-label">专业转译：</span>
                      <span>{item.plainTranslation}</span>
                    </p>
                    <p className="verify-detail-line">
                      <span className="verify-detail-label">执行边界：</span>
                      <span>{item.explanation}</span>
                    </p>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="paper-section">
        <div className="paper-section-head">
          <h2 className="paper-h2">
            <ShieldCheck size={16} aria-hidden="true" />
            <span>{S2_PRODUCT_BASELINE.productName} · 标准包与协同基准</span>
          </h2>
          <span className="section-count">沧汀通用规则</span>
        </div>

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
      </section>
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
            <h2 className="paper-h2">现场术语与传话纠偏</h2>
            <span className="section-count num-tabular">{asrCorrections.length} 条还原</span>
          </div>

          <div className="asr-correction-list">
            {asrCorrections.map((asr) => {
              const firstEvidence = asr.evidence[0];
              const labelHint = `${asr.wrongTerm} → ${asr.correctTerm}`;
              return (
                <article key={asr.wrongTerm} className="asr-correction-row">
                  <div className="asr-correction-head">
                    <div className="asr-term-pair">
                      <span className="asr-term-wrong">「{asr.wrongTerm}」</span>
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
            <BookOpen size={16} aria-hidden="true" />
            <span>销售必备技术与行业业务知识</span>
          </h2>
          <span className="badge badge-neutral">{sceneLabel}</span>
        </div>

        <div className="knowledge-brief-grid">
          {cards.map((card) => (
            <article key={card.id} className="knowledge-brief-card">
              <span className="knowledge-cat-label">{card.category}</span>
              <h3 className="knowledge-card-title">{card.title}</h3>
              <p className="knowledge-card-summary">{card.summary}</p>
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
