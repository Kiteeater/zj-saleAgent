import type { DraftReview, IsolatedDraftItem } from "@cangting/shared";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { checkDraftRedlines, prepareCopy } from "./api";

export function useDraftReview(
  projectId: string | undefined,
  draft: IsolatedDraftItem | undefined,
  content: string,
) {
  const [attempt, setAttempt] = useState<{ key: string; seq: number }>({ key: "", seq: 0 });
  const key = JSON.stringify([projectId, draft, content]);
  const recheck = attempt.key === key;
  const input = useMemo(
    () =>
      projectId && draft
        ? {
            projectId,
            draftId: draft.id,
            audienceType: draft.audienceType,
            recipient: draft.recipient,
            title: draft.title,
            content,
            recheck,
          }
        : null,
    [projectId, draft, content, recheck],
  );
  const [state, setState] = useState<{
    input: typeof input;
    seq: number;
    result: DraftReview | null;
  }>();
  const generation = useRef(0);
  const seq = attempt.seq;
  useLayoutEffect(() => {
    if (!input) return;
    generation.current++;
    return () => {
      generation.current++;
    };
  }, [input]);
  useEffect(() => {
    if (!input) return;
    const id = generation.current;
    let expiry = 0;
    const timer = window.setTimeout(async () => {
      try {
        const result = await checkDraftRedlines(input);
        if (generation.current !== id) return;
        setState({ input, seq, result });
        if (result.expiresAt)
          expiry = window.setTimeout(
            () => setState({ input, seq, result: null }),
            Math.max(0, result.expiresAt - Date.now()),
          );
      } catch {
        if (generation.current === id) setState({ input, seq, result: null });
      }
    }, 160);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(expiry);
    };
  }, [input, seq]);
  const checking = state?.input !== input || state?.seq !== seq;
  const checkResult = checking ? null : state.result;
  const credential =
    checkResult?.passed &&
    checkResult.checkedRules.length &&
    !checkResult.violations.length &&
    Number(checkResult.expiresAt) > Date.now()
      ? checkResult.credential
      : undefined;
  const reset = () => setState({ input, seq, result: null });
  const retry = () => {
    generation.current++;
    setAttempt({ key, seq: seq + 1 });
  };
  const copy = async () => {
    const id = generation.current;
    if (!input || !credential) throw new Error("未审核");
    const text = await prepareCopy(input, credential);
    if (generation.current !== id) return false;
    if (Date.now() >= Number(checkResult?.expiresAt)) throw new Error("稿件已变化");
    await navigator.clipboard.writeText(text);
    return true;
  };
  return { checkResult, checking, credential, recheck, retry, copy, reset };
}
