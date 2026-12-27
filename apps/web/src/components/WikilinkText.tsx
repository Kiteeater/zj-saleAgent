import { FileText, User } from "lucide-react";
import { Fragment } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

function isPersonTarget(target: string): boolean {
  if (target.endsWith(".md")) return target.startsWith("people/");
  if (target.startsWith("people/")) return true;
  const state = useWorkspaceStore.getState();
  const candidates = [...(state.peopleGraph?.people ?? []), ...(state.vaultOverview?.people ?? [])];
  return candidates.some(
    (p) => p.id === target || p.slug === target || p.name === target || p.aliases.includes(target),
  );
}

function renderInlineRich(text: string, keyPrefix: string) {
  const { jumpToPerson, jumpToVaultNote } = useWorkspaceStore.getState();
  const tokenRegex = /(\[\[[^\]|]+(?:\|[^\]]+)?\]\]|\*\*[^*]+\*\*|`[^`]+`)/g;
  const parts = text.split(tokenRegex);

  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (!part) return null;

    if (part.startsWith("[[") && part.endsWith("]]")) {
      const inner = part.slice(2, -2);
      const [rawTarget = "", rawLabel] = inner.split("|");
      const target = rawTarget.trim();
      const label = (rawLabel ?? rawTarget).trim();
      const person = isPersonTarget(target);

      return (
        <button
          key={key}
          type="button"
          className={`wikilink-chip ${person ? "is-person" : "is-note"}`}
          onClick={() => {
            if (person) {
              void jumpToPerson(target);
            } else {
              void jumpToVaultNote(target);
            }
          }}
        >
          {person ? (
            <User size={11} aria-hidden="true" />
          ) : (
            <FileText size={11} aria-hidden="true" />
          )}
          <span>{label}</span>
        </button>
      );
    }

    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }

    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={key} className="inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }

    return <Fragment key={key}>{part}</Fragment>;
  });
}

export function WikilinkText({ text, multiline = false }: { text: string; multiline?: boolean }) {
  if (!multiline) {
    return <>{renderInlineRich(text, "inline")}</>;
  }

  const lines = text.split("\n");
  return (
    <div className="rich-text-block">
      {lines.map((line, lineIdx) => {
        const trimmed = line.trim();
        const key = `ln-${lineIdx}`;
        if (!trimmed) {
          return <div key={key} className="rich-text-spacer" aria-hidden="true" />;
        }
        if (trimmed.startsWith(">")) {
          return (
            <blockquote key={key} className="rich-text-quote">
              {renderInlineRich(trimmed.replace(/^>\s?/, ""), key)}
            </blockquote>
          );
        }
        if (/^[-*]\s+/.test(trimmed)) {
          return (
            <div key={key} className="rich-text-li">
              <span className="rich-text-bullet" aria-hidden="true">
                ·
              </span>
              <span>{renderInlineRich(trimmed.replace(/^[-*]\s+/, ""), key)}</span>
            </div>
          );
        }
        return (
          <p key={key} className="rich-text-p">
            {renderInlineRich(line, key)}
          </p>
        );
      })}
    </div>
  );
}
