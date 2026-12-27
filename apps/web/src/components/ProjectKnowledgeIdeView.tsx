import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  MapPin,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Save,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { fetchVaultNote, patchVaultNote } from "../lib/api";
import {
  DEFAULT_PROJECT_ID,
  type MaterialDTO,
  findProjectModuleNote,
  getProjectNotePaths,
  useWorkspaceStore,
} from "../store/useWorkspaceStore";
import {
  MATERIAL_TYPE_LABELS,
  MarkdownDocViewer,
  MaterialMarkdownViewer,
  buildIndustryKnowledgeDocs,
  buildMaterialMarkdownDoc,
  sanitizeFileName,
} from "./MarkdownDocViewer";

type FolderId = "archive" | "materials" | "industry";

interface KnowledgeTreeDoc {
  id: string;
  folder: FolderId;
  folderLabel: string;
  kind: "vault_note" | "material" | "industry";
  fileName: string;
  title: string;
  metaText: string;
  badgeText?: string;
  searchableText: string;
  notePath?: string;
  noteVersion?: number;
  material?: MaterialDTO;
  rawMarkdown: string;
}

interface ResolvedParamUndo {
  id: string;
  projectId: string;
  paramName: string;
  whyCritical: string;
  askWhom: string;
  blockingStep: string;
  confirmedValue?: string;
}

function cleanSnippet(content: string, query: string): string {
  const q = query.trim().toLowerCase();
  if (!q) return "";
  const idx = content.toLowerCase().indexOf(q);
  if (idx === -1) return "";
  const start = Math.max(0, idx - 18);
  const end = Math.min(content.length, idx + q.length + 34);
  const raw = content.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${raw}${end < content.length ? "…" : ""}`;
}

function countOccurrences(haystack: string, needle: string): number {
  const q = needle.trim().toLowerCase();
  if (!q) return 0;
  const lower = haystack.toLowerCase();
  let count = 0;
  let pos = lower.indexOf(q);
  while (pos !== -1) {
    count++;
    pos = lower.indexOf(q, pos + q.length);
  }
  return count;
}

export function ProjectKnowledgeIdeView() {
  const {
    project,
    materials: storeMaterials,
    vaultOverview,
    selectedKnowledgeDocId,
    setSelectedKnowledgeDocId,
    selectedMaterialId,
    setSelectedMaterialId,
    focusedAnchor,
    clearFocusedAnchor,
    getStakeholderCard,
    getTechCard,
    openAgentFloat,
    loadProjectsList,
    loadProject,
    loadVaultOverview,
    pushToast,
  } = useWorkspaceStore();

  const [searchQuery, setSearchQuery] = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState<Record<FolderId, boolean>>({
    archive: true,
    materials: true,
    industry: true,
  });
  const [viewMode, setViewMode] = useState<"render" | "source">("render");
  const [openTabIds, setOpenTabIds] = useState<string[]>([]);
  const [activeDocId, setActiveDocId] = useState<string>("");

  // Cache full text of vault notes for instant search & rendering
  const [noteCache, setNoteCache] = useState<Record<string, { content: string; version: number }>>(
    {},
  );
  const [editingText, setEditingText] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [copiedSource, setCopiedSource] = useState(false);

  // Optional missing parameter confirmation strip (preserves SA-03 capability)
  const [submittingParam, setSubmittingParam] = useState(false);
  const [lastResolvedUndo, setLastResolvedUndo] = useState<ResolvedParamUndo | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const tech = getTechCard()?.payload;
  const stakeholder = getStakeholderCard()?.payload;
  const notes = vaultOverview?.notes ?? [];
  const materials = useMemo(() => {
    const byId = new Map<string, (typeof storeMaterials)[number]>();
    for (const m of vaultOverview?.materials ?? []) {
      byId.set(m.id, m);
    }
    for (const m of storeMaterials) {
      if (project?.id && m.projectId !== project.id) continue;
      byId.set(m.id, m);
    }
    return Array.from(byId.values());
  }, [vaultOverview?.materials, storeMaterials, project?.id]);

  const projectNotes = useMemo(
    () =>
      notes
        .filter((n) => n.category === "projects" && n.projectId === project?.id)
        .sort((a, b) => a.path.localeCompare(b.path)),
    [notes, project?.id],
  );

  const ruleNotes = useMemo(
    () => notes.filter((n) => n.category === "rules").sort((a, b) => a.path.localeCompare(b.path)),
    [notes],
  );

  // Lazily load all project & rule markdown files into local cache so search covers full text
  useEffect(() => {
    const allTargets = [...projectNotes, ...ruleNotes];
    if (allTargets.length === 0) return;
    let cancelled = false;
    void Promise.all(
      allTargets.map(async (meta) => {
        try {
          const detail = await fetchVaultNote(meta.path);
          return [meta.path, { content: detail.content, version: detail.version }] as const;
        } catch {
          return null;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setNoteCache((prev) => {
        const next = { ...prev };
        for (const entry of entries) {
          if (entry) next[entry[0]] = entry[1];
        }
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [projectNotes, ruleNotes]);

  const industryDocs = useMemo(() => buildIndustryKnowledgeDocs(project, tech), [project, tech]);

  const allDocs = useMemo<KnowledgeTreeDoc[]>(() => {
    const list: KnowledgeTreeDoc[] = [];

    for (const meta of projectNotes) {
      const fileName = meta.path.split("/").pop() ?? meta.path;
      const cached = noteCache[meta.path];
      const rawMarkdown = cached?.content ?? `# ${meta.title}\n\n正在读取档案…`;
      list.push({
        id: `note:${meta.path}`,
        folder: "archive",
        folderLabel: "项目档案",
        kind: "vault_note",
        fileName,
        title: meta.title,
        metaText: `v${cached?.version ?? meta.version}`,
        searchableText: `${fileName} ${meta.title} ${rawMarkdown}`,
        notePath: meta.path,
        noteVersion: cached?.version ?? meta.version,
        rawMarkdown,
      });
    }

    for (const mat of materials) {
      const md = buildMaterialMarkdownDoc(mat);
      list.push({
        id: `material:${mat.id}`,
        folder: "materials",
        folderLabel: "对话源文件",
        kind: "material",
        fileName: sanitizeFileName(mat.title),
        title: mat.title,
        metaText: `${MATERIAL_TYPE_LABELS[mat.type] ?? mat.type} · ${mat.recordedAt} · ${mat.content.length} 字`,
        badgeText: mat.isUserAdded ? "新" : undefined,
        searchableText: `${mat.title} ${mat.sourceAuthor} ${mat.recordedAt} ${mat.content}`,
        material: mat,
        rawMarkdown: md,
      });
    }

    for (const meta of ruleNotes) {
      const fileName = meta.path.split("/").pop() ?? meta.path;
      const cached = noteCache[meta.path];
      const rawMarkdown = cached?.content ?? `# ${meta.title}\n\n正在读取规范…`;
      list.push({
        id: `note:${meta.path}`,
        folder: "industry",
        folderLabel: "业内知识与产品规范",
        kind: "vault_note",
        fileName,
        title: meta.title,
        metaText: "公司规范",
        searchableText: `${fileName} ${meta.title} ${rawMarkdown}`,
        notePath: meta.path,
        noteVersion: cached?.version ?? meta.version,
        rawMarkdown,
      });
    }

    for (const doc of industryDocs) {
      list.push({
        id: doc.id,
        folder: "industry",
        folderLabel: "业内知识与产品规范",
        kind: "industry",
        fileName: doc.fileName,
        title: doc.title,
        metaText: doc.category,
        searchableText: `${doc.fileName} ${doc.title} ${doc.category} ${doc.markdown}`,
        rawMarkdown: doc.markdown,
      });
    }

    return list;
  }, [projectNotes, noteCache, materials, ruleNotes, industryDocs]);

  const docMap = useMemo(() => new Map(allDocs.map((d) => [d.id, d])), [allDocs]);

  // Reset open tabs when switching project
  const projectId = project?.id ?? "";
  const prevProjectIdRef = useRef(projectId);
  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    setOpenTabIds([]);
    setActiveDocId("");
    setSearchQuery("");
    setViewMode("render");
    setSaveFeedback(null);
    setLastResolvedUndo(null);
  }, [projectId]);

  // Pick initial doc and handle external jumps via selectedKnowledgeDocId or selectedMaterialId
  useEffect(() => {
    if (allDocs.length === 0) return;

    const requested = selectedKnowledgeDocId;
    if (requested && docMap.has(requested)) {
      setOpenTabIds((prev) => (prev.includes(requested) ? prev : [...prev, requested]));
      setActiveDocId(requested);
      setViewMode("render");
      const doc = docMap.get(requested);
      if (doc?.kind === "material" && doc.material) {
        setSelectedMaterialId(doc.material.id);
      }
      setSelectedKnowledgeDocId(null);
      return;
    }

    if (activeDocId && docMap.has(activeDocId)) return;

    // Default tab: first dialogue material if user came from anchor jump, else first project archive note
    const defaultId =
      focusedAnchor && docMap.has(`material:${focusedAnchor.materialId}`)
        ? `material:${focusedAnchor.materialId}`
        : selectedMaterialId && focusedAnchor && docMap.has(`material:${selectedMaterialId}`)
          ? `material:${selectedMaterialId}`
          : (allDocs.find((d) => d.kind === "material")?.id ?? allDocs[0]?.id ?? "");

    if (defaultId) {
      setOpenTabIds((prev) => (prev.includes(defaultId) ? prev : [...prev, defaultId]));
      setActiveDocId(defaultId);
    }
  }, [
    allDocs,
    docMap,
    selectedKnowledgeDocId,
    selectedMaterialId,
    focusedAnchor,
    activeDocId,
    setSelectedKnowledgeDocId,
    setSelectedMaterialId,
  ]);

  const activeDoc = docMap.get(activeDocId) ?? null;

  const activeDocIdVal = activeDoc?.id;
  const activeDocMarkdown = activeDoc?.rawMarkdown;

  // Sync editable textarea when active note or its content changes
  useEffect(() => {
    if (!activeDocIdVal) {
      setEditingText("");
      return;
    }
    setEditingText(activeDocMarkdown ?? "");
    setSaveFeedback(null);
    setCopiedSource(false);
  }, [activeDocIdVal, activeDocMarkdown]);

  // Scroll anchored quote into view when active doc is the anchored material
  useEffect(() => {
    if (
      !focusedAnchor ||
      !activeDoc ||
      activeDoc.kind !== "material" ||
      activeDoc.material?.id !== focusedAnchor.materialId ||
      viewMode !== "render"
    ) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      const markEl = document.getElementById("vault-active-anchor");
      if (markEl) {
        markEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusedAnchor, activeDoc, viewMode]);

  const openDoc = (docId: string) => {
    if (!docMap.has(docId)) return;
    setOpenTabIds((prev) => (prev.includes(docId) ? prev : [...prev, docId]));
    setActiveDocId(docId);
    const doc = docMap.get(docId);
    if (doc?.kind === "material" && doc.material) {
      setSelectedMaterialId(doc.material.id);
    }
  };

  const closeTab = (docId: string) => {
    setOpenTabIds((prev) => {
      if (prev.length <= 1) return prev;
      const idx = prev.indexOf(docId);
      const next = prev.filter((id) => id !== docId);
      if (activeDocId === docId) {
        const fallback = next[Math.max(0, idx - 1)] ?? next[0] ?? "";
        setActiveDocId(fallback);
      }
      return next;
    });
  };

  const trimmedQuery = searchQuery.trim();
  const filteredFolders = useMemo(() => {
    const folders: Array<{
      id: FolderId;
      label: string;
      docs: Array<KnowledgeTreeDoc & { hitCount: number; snippet: string }>;
    }> = [
      { id: "archive", label: "项目档案", docs: [] },
      { id: "materials", label: "对话源文件", docs: [] },
      { id: "industry", label: "业内知识与产品规范", docs: [] },
    ];
    for (const doc of allDocs) {
      const bucket = folders.find((f) => f.id === doc.folder);
      if (!bucket) continue;
      if (!trimmedQuery) {
        bucket.docs.push({ ...doc, hitCount: 0, snippet: "" });
        continue;
      }
      const hitCount = countOccurrences(doc.searchableText, trimmedQuery);
      if (hitCount > 0) {
        bucket.docs.push({
          ...doc,
          hitCount,
          snippet: cleanSnippet(doc.rawMarkdown, trimmedQuery),
        });
      }
    }
    return folders;
  }, [allDocs, trimmedQuery]);

  const totalSearchMatches = trimmedQuery
    ? filteredFolders.reduce((sum, f) => sum + f.docs.length, 0)
    : allDocs.length;

  const handleOpenAnchorFromMarkdown = (
    materialId: string,
    lineStart: number | null,
    quoteHint?: string,
  ) => {
    const mat = materials.find((m) => m.id === materialId);
    if (!mat) return;
    const docId = `material:${mat.id}`;
    openDoc(docId);
    setViewMode("render");

    let startOffset: number | null = null;
    let endOffset: number | null = null;
    const q = quoteHint?.trim();
    if (q) {
      const idx = mat.content.indexOf(q);
      if (idx !== -1) {
        startOffset = idx;
        endOffset = idx + q.length;
      }
    }
    if (startOffset === null && lineStart && lineStart > 0) {
      const lines = mat.content.split("\n");
      let offset = 0;
      for (let i = 0; i < Math.min(lineStart - 1, lines.length); i++) {
        offset += (lines[i]?.length ?? 0) + 1;
      }
      const targetLine = lines[lineStart - 1] ?? "";
      startOffset = offset;
      endOffset = offset + targetLine.length;
    }

    useWorkspaceStore.setState({
      selectedMaterialId: mat.id,
      focusedAnchor: {
        factId: "md-anchor",
        factTitle: quoteHint?.slice(0, 28) || mat.title,
        materialId: mat.id,
        quote: q || mat.title,
        startOffset,
        endOffset,
        lineStart,
      },
    });
  };

  const handleOpenNoteFromMarkdown = (target: string) => {
    const clean = target.trim();
    const match = allDocs.find(
      (d) =>
        d.notePath === clean ||
        d.fileName === clean ||
        d.title.includes(clean) ||
        d.notePath?.includes(clean),
    );
    if (match) {
      openDoc(match.id);
      setViewMode("render");
    }
  };

  const handleSaveVaultNote = async () => {
    if (!activeDoc || activeDoc.kind !== "vault_note" || !activeDoc.notePath) return;
    setSavingNote(true);
    setSaveFeedback(null);
    try {
      const res = await patchVaultNote({
        projectId: project?.id ?? DEFAULT_PROJECT_ID,
        path: activeDoc.notePath,
        expectedVersion: activeDoc.noteVersion,
        operation: "overwrite_full",
        newText: editingText,
        reason: `在知识库编辑「${activeDoc.title}」`,
      });
      if (res.policyBlocked) {
        setSaveFeedback({
          kind: "error",
          text: `红线拦截：${res.violations.join("；")}`,
        });
        pushToast("error", "保存被口径红线拦截");
      } else {
        setSaveFeedback({ kind: "ok", text: "已保存" });
        pushToast("success", `已保存「${activeDoc.fileName}」`);
        const latest = await fetchVaultNote(activeDoc.notePath);
        setNoteCache((prev) => ({
          ...prev,
          [activeDoc.notePath as string]: { content: latest.content, version: latest.version },
        }));
        await loadVaultOverview(project?.id ?? DEFAULT_PROJECT_ID);
      }
    } catch (err) {
      setSaveFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingNote(false);
    }
  };

  const handleCopySource = async () => {
    if (!activeDoc) return;
    try {
      await navigator.clipboard.writeText(activeDoc.rawMarkdown);
      setCopiedSource(true);
      pushToast("success", "已复制 Markdown 内容");
      window.setTimeout(() => setCopiedSource(false), 1600);
    } catch {
      pushToast("info", "请手动全选复制");
    }
  };

  const bgPaths = getProjectNotePaths(project);
  const backgroundPath =
    findProjectModuleNote(vaultOverview?.notes, project?.id ?? null, "background")?.path ??
    bgPaths.background;

  const handleConfirmMissingParam = async (mp: {
    id: string;
    paramName: string;
    whyCritical: string;
    askWhom: string;
    blockingStep: string;
  }) => {
    const value = window.prompt(`补充${mp.paramName}（可不填数值）`);
    if (value === null) return;
    setSubmittingParam(true);
    try {
      const confirmedValue = value.trim();
      await patchVaultNote({
        projectId: project?.id ?? DEFAULT_PROJECT_ID,
        path: backgroundPath,
        expectedVersion: vaultOverview?.notes.find((n) => n.path === backgroundPath)?.version,
        structuredPatch: {
          resolveMissingParam: { id: mp.id, paramName: mp.paramName, confirmedValue },
        },
        reason: confirmedValue
          ? `补齐关键参数「${mp.paramName}」：${confirmedValue}`
          : `标记关键参数「${mp.paramName}」已确认`,
      });
      setLastResolvedUndo({
        id: mp.id,
        projectId: project?.id ?? DEFAULT_PROJECT_ID,
        paramName: mp.paramName,
        whyCritical: mp.whyCritical,
        askWhom: mp.askWhom,
        blockingStep: mp.blockingStep,
        confirmedValue: confirmedValue || undefined,
      });
      pushToast(
        "success",
        confirmedValue
          ? `已补齐「${mp.paramName}」：${confirmedValue}`
          : `已确认「${mp.paramName}」`,
      );
      await Promise.all([
        loadProjectsList(),
        loadProject(project?.id ?? DEFAULT_PROJECT_ID),
        loadVaultOverview(project?.id ?? DEFAULT_PROJECT_ID),
      ]);
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "补齐参数失败");
    } finally {
      setSubmittingParam(false);
    }
  };

  const handleUndoResolvedParam = async () => {
    if (!lastResolvedUndo || lastResolvedUndo.projectId !== project?.id) return;
    const item = lastResolvedUndo;
    setSubmittingParam(true);
    try {
      await patchVaultNote({
        projectId: project?.id ?? DEFAULT_PROJECT_ID,
        path: backgroundPath,
        expectedVersion: vaultOverview?.notes.find((n) => n.path === backgroundPath)?.version,
        structuredPatch: {
          upsertMissingParam: {
            id: item.id,
            paramName: item.paramName,
            whyCritical: item.whyCritical,
            askWhom: item.askWhom,
            blockingStep: item.blockingStep,
          },
        },
        reason: `撤销恢复待补参数「${item.paramName}」`,
      });
      setLastResolvedUndo(null);
      pushToast("info", `已恢复待补参数「${item.paramName}」`);
      await Promise.all([
        loadProjectsList(),
        loadProject(project?.id ?? DEFAULT_PROJECT_ID),
        loadVaultOverview(project?.id ?? DEFAULT_PROJECT_ID),
      ]);
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "撤销失败");
    } finally {
      setSubmittingParam(false);
    }
  };

  const isVaultNoteDirty =
    activeDoc?.kind === "vault_note" && editingText !== activeDoc.rawMarkdown;
  const anchorOnCurrentDoc = Boolean(
    focusedAnchor &&
      activeDoc?.kind === "material" &&
      activeDoc.material?.id === focusedAnchor.materialId,
  );

  return (
    <div className="kb-ide-outer">
      {vaultOverview?.attentionEnabled &&
        vaultOverview.project.id === project?.id &&
        ((tech?.missingParameters.length ?? 0) > 0 ||
          lastResolvedUndo?.projectId === project?.id) && (
          <section className="kb-optional-param-bar" aria-label="可补充的信息">
            <strong className="kb-optional-param-label">可补充的信息</strong>
            <div className="kb-optional-param-list">
              {tech?.missingParameters.map((mp) => (
                <div className="kb-optional-param-item" key={mp.id}>
                  <span>
                    {mp.site ? `${mp.site} ` : ""}
                    {mp.paramName}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={submittingParam}
                    onClick={() => void handleConfirmMissingParam(mp)}
                  >
                    确认
                  </button>
                </div>
              ))}
              {lastResolvedUndo && lastResolvedUndo.projectId === project?.id && (
                <button
                  type="button"
                  disabled={submittingParam}
                  className="btn btn-ghost btn-sm"
                  onClick={() => void handleUndoResolvedParam()}
                >
                  撤销确认「{lastResolvedUndo.paramName}」
                </button>
              )}
            </div>
          </section>
        )}

      <div className={`kb-ide-workspace ${sidebarCollapsed ? "is-sidebar-collapsed" : ""}`}>
        {/* Left IDEA Project Explorer + Live Search */}
        {!sidebarCollapsed && (
          <aside className="kb-ide-sidebar" aria-label="知识库目录与搜索">
            <div className="kb-ide-search-wrap">
              <Search size={13} className="kb-ide-search-icon" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                className="kb-ide-search-input"
                aria-label="搜索项目知识库"
                placeholder="搜文件名、原话或业内知识…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="kb-ide-search-clear"
                  aria-label="清空知识库搜索"
                  onClick={() => setSearchQuery("")}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>

            {trimmedQuery && (
              <div className="kb-ide-search-meta num-tabular">匹配 {totalSearchMatches} 份文件</div>
            )}

            <div className="kb-ide-tree" role="tree" aria-label="项目知识库文件树">
              {filteredFolders.map((folder) => {
                if (trimmedQuery && folder.docs.length === 0) return null;
                const isOpen = trimmedQuery ? true : expandedFolders[folder.id];
                return (
                  <div key={folder.id} className="kb-tree-folder">
                    <button
                      type="button"
                      className="kb-tree-folder-btn"
                      aria-expanded={isOpen}
                      onClick={() =>
                        setExpandedFolders((prev) => ({ ...prev, [folder.id]: !prev[folder.id] }))
                      }
                    >
                      {isOpen ? (
                        <ChevronDown size={13} className="shrink-0" aria-hidden="true" />
                      ) : (
                        <ChevronRight size={13} className="shrink-0" aria-hidden="true" />
                      )}
                      {isOpen ? (
                        <FolderOpen
                          size={14}
                          className="kb-folder-icon shrink-0"
                          aria-hidden="true"
                        />
                      ) : (
                        <Folder size={14} className="kb-folder-icon shrink-0" aria-hidden="true" />
                      )}
                      <span className="kb-tree-folder-name">{folder.label}</span>
                      <span className="kb-tree-count num-tabular">{folder.docs.length}</span>
                    </button>

                    {isOpen && (
                      <div className="kb-tree-children">
                        {folder.docs.length === 0 ? (
                          <p className="kb-tree-empty">暂无文件</p>
                        ) : (
                          folder.docs.map((doc) => {
                            const active = doc.id === activeDocId;
                            return (
                              <button
                                key={doc.id}
                                type="button"
                                className={`kb-tree-file-btn ${active ? "is-active" : ""}`}
                                onClick={() => openDoc(doc.id)}
                                title={doc.fileName}
                              >
                                <div className="kb-tree-file-row">
                                  {doc.kind === "material" ? (
                                    <MessageSquareText
                                      size={13}
                                      className="kb-file-icon is-material shrink-0"
                                      aria-hidden="true"
                                    />
                                  ) : doc.kind === "industry" ? (
                                    <BookOpen
                                      size={13}
                                      className="kb-file-icon is-industry shrink-0"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <FileText
                                      size={13}
                                      className="kb-file-icon shrink-0"
                                      aria-hidden="true"
                                    />
                                  )}
                                  <span className="kb-tree-file-name">{doc.fileName}</span>
                                  {doc.badgeText && (
                                    <span className="kb-new-pill">{doc.badgeText}</span>
                                  )}
                                  {doc.hitCount > 0 && (
                                    <span className="kb-hit-count num-tabular">{doc.hitCount}</span>
                                  )}
                                </div>
                                {doc.snippet && (
                                  <span className="kb-tree-file-snippet">{doc.snippet}</span>
                                )}
                              </button>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {trimmedQuery && totalSearchMatches === 0 && (
                <p className="kb-tree-empty is-global">没搜到包含「{trimmedQuery}」的文件</p>
              )}
            </div>
          </aside>
        )}

        {/* Right IDEA Multi-tab Editor Pane */}
        <section className="kb-ide-editor" aria-label="Markdown 文档阅读区">
          {/* Multi-tab bar */}
          <div className="kb-ide-tabbar" aria-label="已打开文档">
            <button
              type="button"
              className="kb-sidebar-toggle"
              title={sidebarCollapsed ? "展开目录" : "收起目录"}
              aria-label={sidebarCollapsed ? "展开目录" : "收起目录"}
              onClick={() => setSidebarCollapsed((v) => !v)}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen size={14} aria-hidden="true" />
              ) : (
                <PanelLeftClose size={14} aria-hidden="true" />
              )}
            </button>

            <div className="kb-tabbar-scroll">
              {openTabIds.map((id) => {
                const doc = docMap.get(id);
                if (!doc) return null;
                const active = id === activeDocId;
                return (
                  <div key={id} className={`kb-editor-tab ${active ? "is-active" : ""}`}>
                    <button
                      type="button"
                      className="kb-editor-tab-main"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveDocId(id)}
                      title={doc.fileName}
                    >
                      {doc.kind === "material" ? (
                        <MessageSquareText size={12} className="shrink-0" aria-hidden="true" />
                      ) : doc.kind === "industry" ? (
                        <BookOpen size={12} className="shrink-0" aria-hidden="true" />
                      ) : (
                        <FileText size={12} className="shrink-0" aria-hidden="true" />
                      )}
                      <span>{doc.fileName}</span>
                    </button>
                    {openTabIds.length > 1 && (
                      <button
                        type="button"
                        className="kb-editor-tab-close"
                        aria-label={`关闭 ${doc.fileName}`}
                        onClick={() => closeTab(id)}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Breadcrumb + Toolbar */}
          {activeDoc && (
            <div className="kb-ide-toolbar">
              <div className="kb-ide-breadcrumb">
                <span className="kb-crumb-folder">{activeDoc.folderLabel}</span>
                <span className="kb-crumb-sep" aria-hidden="true">
                  /
                </span>
                <span className="kb-crumb-file">{activeDoc.fileName}</span>
                <span className="kb-crumb-meta num-tabular">{activeDoc.metaText}</span>
              </div>

              <div className="kb-ide-tools">
                <fieldset className="kb-mode-switch" aria-label="视图模式">
                  <button
                    type="button"
                    className={`kb-mode-btn ${viewMode === "render" ? "is-active" : ""}`}
                    onClick={() => setViewMode("render")}
                  >
                    阅读
                  </button>
                  <button
                    type="button"
                    className={`kb-mode-btn ${viewMode === "source" ? "is-active" : ""}`}
                    onClick={() => setViewMode("source")}
                  >
                    <FileCode2 size={12} aria-hidden="true" />
                    源码
                  </button>
                </fieldset>

                {viewMode === "source" && activeDoc.kind === "vault_note" ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={savingNote || !isVaultNoteDirty}
                    onClick={() => void handleSaveVaultNote()}
                  >
                    <Save size={12} aria-hidden="true" />
                    {savingNote ? "保存中…" : "保存"}
                  </button>
                ) : viewMode === "source" ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleCopySource()}
                  >
                    {copiedSource ? (
                      <Check size={12} aria-hidden="true" />
                    ) : (
                      <ClipboardCopy size={12} aria-hidden="true" />
                    )}
                    {copiedSource ? "已复制" : "复制"}
                  </button>
                ) : null}

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    openAgentFloat({
                      context: {
                        docId: activeDoc.id,
                        docTitle: activeDoc.fileName,
                        excerpt: activeDoc.rawMarkdown.slice(0, 3200),
                      },
                    })
                  }
                >
                  <Sparkles size={12} aria-hidden="true" />问 Agent
                </button>
              </div>
            </div>
          )}

          {/* Anchor hit banner */}
          {anchorOnCurrentDoc && focusedAnchor && (
            <div className="anchor-active-banner">
              <div className="anchor-banner-text">
                <MapPin size={13} aria-hidden="true" />
                <span>
                  已定位原话：<strong>{focusedAnchor.factTitle}</strong>
                  {focusedAnchor.lineStart ? `（第 ${focusedAnchor.lineStart} 行）` : ""}
                </span>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={clearFocusedAnchor}>
                <X size={12} aria-hidden="true" />
                清除
              </button>
            </div>
          )}

          {saveFeedback && viewMode === "source" && (
            <div
              className={`guardrail-banner kb-save-banner ${
                saveFeedback.kind === "error" ? "is-blocked" : "is-passed"
              }`}
            >
              {saveFeedback.text}
            </div>
          )}

          {/* Document Body */}
          <div ref={bodyRef} className="kb-ide-body">
            {!activeDoc ? (
              <div className="kb-empty-pane">
                <p className="muted-copy">从左侧选择项目档案、对话源文件或业内知识开始阅读。</p>
              </div>
            ) : viewMode === "source" ? (
              activeDoc.kind === "vault_note" ? (
                <textarea
                  className="kb-source-editor"
                  aria-label={`编辑 ${activeDoc.fileName}`}
                  value={editingText}
                  onChange={(e) => setEditingText(e.target.value)}
                />
              ) : (
                <pre className="kb-source-readonly">
                  <code>{activeDoc.rawMarkdown}</code>
                </pre>
              )
            ) : activeDoc.kind === "material" && activeDoc.material ? (
              <MaterialMarkdownViewer
                material={activeDoc.material}
                stakeholders={stakeholder?.stakeholders}
                focusedAnchor={focusedAnchor}
                highlightQuery={trimmedQuery || undefined}
              />
            ) : (
              <MarkdownDocViewer
                content={activeDoc.rawMarkdown}
                highlightQuery={trimmedQuery || undefined}
                onOpenAnchor={handleOpenAnchorFromMarkdown}
                onOpenNote={handleOpenNoteFromMarkdown}
              />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
