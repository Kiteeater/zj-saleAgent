import type { PersonRoleType } from "@cangting/shared";
import { Check, ChevronDown, Search } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { EASE_OUT, TRANSITION_POPOVER } from "./MotionPrimitives";

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  group?: string;
  badge?: string;
  tone?: "default" | "danger";
  disabled?: boolean;
}

export const PERSON_ROLE_LABELS: Record<PersonRoleType, string> = {
  owner_decision: "业主决策",
  owner_ops: "业主一线",
  channel_partner: "渠道代理",
  internal: "内部团队",
  sales: "我方销售",
};

interface FloatingPos {
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
  placement: "bottom" | "top";
}

function useFloatingPosition(
  open: boolean,
  anchorRef: React.RefObject<HTMLElement | null>,
  menuMinWidth?: number,
) {
  const [pos, setPos] = useState<FloatingPos | null>(null);

  const update = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;
    const gap = 4;
    const spaceBelow = vh - rect.bottom - pad - gap;
    const spaceAbove = rect.top - pad - gap;
    const placeTop = spaceBelow < 220 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(300, placeTop ? spaceAbove : spaceBelow));
    const maxWidth = Math.max(120, Math.min(360, vw - pad * 2));
    const minWidth = Math.min(Math.max(rect.width, menuMinWidth ?? 160), maxWidth);
    const estWidth = Math.max(minWidth, Math.min(maxWidth, rect.width));
    const left = Math.max(pad, Math.min(rect.left, vw - estWidth - pad));

    setPos(
      placeTop
        ? {
            bottom: vh - rect.top + gap,
            left,
            minWidth,
            maxWidth,
            maxHeight,
            placement: "top",
          }
        : {
            top: rect.bottom + gap,
            left,
            minWidth,
            maxWidth,
            maxHeight,
            placement: "bottom",
          },
    );
  }, [anchorRef, menuMinWidth]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    update();
    const handle = () => update();
    window.addEventListener("resize", handle);
    window.addEventListener("scroll", handle, true);
    return () => {
      window.removeEventListener("resize", handle);
      window.removeEventListener("scroll", handle, true);
    };
  }, [open, update]);

  return pos;
}

function buildGroupedOptions(options: SelectOption[]) {
  const sections: Array<{
    group: string | null;
    items: Array<{ option: SelectOption; idx: number }>;
  }> = [];
  let current: (typeof sections)[number] | null = null;
  for (let i = 0; i < options.length; i++) {
    const opt = options[i];
    const g = opt.group ?? null;
    if (!current || current.group !== g) {
      current = { group: g, items: [] };
      sections.push(current);
    }
    current.items.push({ option: opt, idx: i });
  }
  return sections;
}

function findNextEnabled(options: SelectOption[], start: number, step: 1 | -1): number {
  if (!options.length) return -1;
  let idx = start;
  for (let i = 0; i < options.length; i++) {
    idx = (idx + step + options.length) % options.length;
    if (!options[idx].disabled) return idx;
  }
  return -1;
}

function findFirstEnabled(options: SelectOption[]): number {
  return options.findIndex((o) => !o.disabled);
}

function findLastEnabled(options: SelectOption[]): number {
  for (let i = options.length - 1; i >= 0; i--) {
    if (!options[i].disabled) return i;
  }
  return -1;
}

export interface SelectProps {
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  ariaLabel?: string;
  size?: "sm" | "md";
  leadingIcon?: ReactNode;
  searchable?: boolean;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  menuMinWidth?: number;
}

export function Select({
  id,
  name,
  value,
  defaultValue = "",
  onChange,
  options,
  placeholder = "请选择",
  ariaLabel,
  size = "md",
  leadingIcon,
  searchable,
  required,
  disabled = false,
  className = "",
  menuMinWidth,
}: SelectProps) {
  const reduced = useReducedMotion();
  const isControlled = value !== undefined;
  const [innerValue, setInnerValue] = useState(defaultValue);
  const selectedValue = isControlled ? value : innerValue;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const [invalid, setInvalid] = useState(false);

  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const portalRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const showSearch = searchable ?? options.length >= 8;
  const pos = useFloatingPosition(open, triggerRef, menuMinWidth);

  const selectedOption = useMemo(
    () => options.find((o) => o.value === selectedValue),
    [options, selectedValue],
  );

  const visibleOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!showSearch || !q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        (o.description?.toLowerCase().includes(q) ?? false) ||
        (o.group?.toLowerCase().includes(q) ?? false),
    );
  }, [options, query, showSearch]);

  const sections = useMemo(() => buildGroupedOptions(visibleOptions), [visibleOptions]);

  const closeMenu = useCallback((returnFocus = false) => {
    setOpen(false);
    setQuery("");
    if (returnFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  const commit = useCallback(
    (nextValue: string) => {
      if (!isControlled) setInnerValue(nextValue);
      setInvalid(false);
      onChange?.(nextValue);
      closeMenu(true);
    },
    [isControlled, onChange, closeMenu],
  );

  const openMenu = useCallback(() => {
    if (disabled) return;
    setQuery("");
    const selIdx = options.findIndex((o) => o.value === selectedValue && !o.disabled);
    setActiveIndex(selIdx >= 0 ? selIdx : findFirstEnabled(options));
    setOpen(true);
  }, [disabled, options, selectedValue]);

  useEffect(() => {
    if (!open) return;
    if (showSearch) {
      requestAnimationFrame(() => searchRef.current?.focus());
    } else {
      requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    }
  }, [open, showSearch]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || portalRef.current?.contains(target)) return;
      closeMenu(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open, closeMenu]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-opt-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  useEffect(() => {
    if (!required || disabled) return;
    const form = triggerRef.current?.closest("form");
    if (!form) return;
    const onSubmit = (e: Event) => {
      if (!selectedValue) {
        e.preventDefault();
        e.stopPropagation();
        setInvalid(true);
        triggerRef.current?.focus();
        openMenu();
      }
    };
    form.addEventListener("submit", onSubmit, true);
    return () => form.removeEventListener("submit", onSubmit, true);
  }, [required, disabled, selectedValue, openMenu]);

  useEffect(() => {
    if (selectedValue) setInvalid(false);
  }, [selectedValue]);

  const handleKeyDown = (e: ReactKeyboardEvent, inSearch = false) => {
    if (e.nativeEvent.isComposing) return;
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openMenu();
      }
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
      return;
    }
    if (e.key === "Tab") {
      closeMenu(false);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => findNextEnabled(visibleOptions, prev, 1));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => findNextEnabled(visibleOptions, prev < 0 ? 0 : prev, -1));
      return;
    }
    if (e.key === "Home" && !inSearch) {
      e.preventDefault();
      setActiveIndex(findFirstEnabled(visibleOptions));
      return;
    }
    if (e.key === "End" && !inSearch) {
      e.preventDefault();
      setActiveIndex(findLastEnabled(visibleOptions));
      return;
    }
    if (e.key === "Enter" || (!inSearch && e.key === " ")) {
      e.preventDefault();
      const hit = visibleOptions[activeIndex];
      if (hit && !hit.disabled) commit(hit.value);
    }
  };

  const displayLabel = selectedOption?.label ?? "";
  const isPlaceholder = !selectedOption;

  return (
    <div className={`ui-select ${className}`.trim()}>
      {name && <input type="hidden" name={name} value={selectedValue} />}
      <button
        ref={triggerRef}
        id={id}
        type="button"
        // biome-ignore lint/a11y/useSemanticElements: 自定义浮层下拉必须保留按钮触发器以替代系统原生菜单
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        aria-required={required || undefined}
        disabled={disabled}
        className={[
          "ui-select-trigger",
          `ui-select-trigger--${size}`,
          open ? "is-open" : "",
          invalid ? "is-invalid" : "",
          isPlaceholder ? "is-placeholder" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={(e) => handleKeyDown(e, false)}
      >
        {leadingIcon && <span className="ui-select-leading">{leadingIcon}</span>}
        <span className="ui-select-value">{isPlaceholder ? placeholder : displayLabel}</span>
        {selectedOption?.badge && (
          <span className="ui-select-trigger-badge num-tabular">{selectedOption.badge}</span>
        )}
        <ChevronDown
          size={14}
          className={`ui-select-chevron ${open ? "is-open" : ""}`}
          aria-hidden="true"
        />
      </button>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open && pos && (
              <motion.div
                ref={portalRef}
                className="ui-dropdown-portal"
                style={{
                  top: pos.top,
                  bottom: pos.bottom,
                  left: pos.left,
                  minWidth: pos.minWidth,
                  maxWidth: pos.maxWidth,
                  transformOrigin: pos.placement === "top" ? "bottom left" : "top left",
                }}
                initial={
                  reduced
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: pos.placement === "top" ? 4 : -4 }
                }
                animate={{ opacity: 1, scale: 1, y: 0, transition: TRANSITION_POPOVER }}
                exit={
                  reduced
                    ? { opacity: 0, transition: { duration: 0.1 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        y: pos.placement === "top" ? 2 : -2,
                        transition: { duration: 0.12, ease: EASE_OUT },
                      }
                }
              >
                {showSearch && (
                  <div className="ui-dropdown-search">
                    <Search size={13} className="ui-dropdown-search-icon" aria-hidden="true" />
                    <input
                      ref={searchRef}
                      type="text"
                      className="ui-dropdown-search-input"
                      placeholder="筛选选项…"
                      aria-label="筛选选项"
                      value={query}
                      onChange={(e) => {
                        const nextQ = e.target.value;
                        setQuery(nextQ);
                        const lower = nextQ.trim().toLowerCase();
                        const nextOpts = lower
                          ? options.filter(
                              (o) =>
                                o.label.toLowerCase().includes(lower) ||
                                (o.description?.toLowerCase().includes(lower) ?? false) ||
                                (o.group?.toLowerCase().includes(lower) ?? false),
                            )
                          : options;
                        setActiveIndex(findFirstEnabled(nextOpts));
                      }}
                      onKeyDown={(e) => handleKeyDown(e, true)}
                    />
                  </div>
                )}

                <div
                  ref={listRef}
                  id={listboxId}
                  // biome-ignore lint/a11y/useSemanticElements: 自定义 Portal 选项列表容器
                  role="listbox"
                  tabIndex={-1}
                  aria-label={ariaLabel || placeholder || "选项列表"}
                  className="ui-dropdown-list"
                  style={{ maxHeight: pos.maxHeight }}
                  onKeyDown={(e) => handleKeyDown(e, false)}
                >
                  {visibleOptions.length === 0 ? (
                    <div className="ui-dropdown-empty">没有匹配选项</div>
                  ) : (
                    sections.map((sec, sIdx) => (
                      <div key={sec.group ?? `g-${sIdx}`} className="ui-dropdown-section">
                        {sec.group && <div className="ui-dropdown-group">{sec.group}</div>}
                        {sec.items.map(({ option: opt, idx }) => {
                          const isSelected = opt.value === selectedValue;
                          const isActive = idx === activeIndex;
                          return (
                            <button
                              key={`${opt.group ?? ""}:${opt.value}:${idx}`}
                              type="button"
                              // biome-ignore lint/a11y/useSemanticElements: 自定义浮层选项按钮
                              role="option"
                              data-value={opt.value}
                              data-opt-idx={idx}
                              aria-selected={isSelected}
                              disabled={opt.disabled}
                              className={[
                                "ui-dropdown-option",
                                isActive ? "is-active" : "",
                                isSelected ? "is-selected" : "",
                                opt.tone === "danger" ? "is-danger" : "",
                              ]
                                .filter(Boolean)
                                .join(" ")}
                              onMouseEnter={() => {
                                if (!opt.disabled) setActiveIndex(idx);
                              }}
                              onClick={() => {
                                if (!opt.disabled) commit(opt.value);
                              }}
                            >
                              <span className="ui-dropdown-option-text">
                                <span className="ui-dropdown-option-label">{opt.label}</span>
                                {opt.description && (
                                  <span className="ui-dropdown-option-desc">{opt.description}</span>
                                )}
                              </span>
                              {opt.badge && (
                                <span className="ui-dropdown-badge num-tabular">{opt.badge}</span>
                              )}
                              <span className="ui-dropdown-check" aria-hidden="true">
                                {isSelected && <Check size={14} />}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ))
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </div>
  );
}

export interface ComboboxProps {
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  ariaLabel?: string;
  size?: "sm" | "md";
  required?: boolean;
  disabled?: boolean;
  className?: string;
  menuMinWidth?: number;
}

export function Combobox({
  id,
  name,
  value,
  defaultValue = "",
  onChange,
  options,
  placeholder = "选择或输入",
  ariaLabel,
  size = "sm",
  required,
  disabled = false,
  className = "",
  menuMinWidth,
}: ComboboxProps) {
  const reduced = useReducedMotion();
  const isControlled = value !== undefined;
  const [innerText, setInnerText] = useState(defaultValue);
  const text = isControlled ? value : innerText;

  const [open, setOpen] = useState(false);
  const [isFiltering, setIsFiltering] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const listboxId = useId();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const portalRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const pos = useFloatingPosition(open, wrapRef, menuMinWidth ?? 180);

  const visibleOptions = useMemo(() => {
    const q = text.trim().toLowerCase();
    if (!isFiltering || !q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        (o.description?.toLowerCase().includes(q) ?? false),
    );
  }, [options, text, isFiltering]);

  const exactMatch = useMemo(
    () =>
      options.some(
        (o) =>
          o.value.toLowerCase() === text.trim().toLowerCase() ||
          o.label.toLowerCase() === text.trim().toLowerCase(),
      ),
    [options, text],
  );

  const setTextValue = useCallback(
    (next: string) => {
      if (!isControlled) setInnerText(next);
      onChange?.(next);
    },
    [isControlled, onChange],
  );

  const openAll = useCallback(() => {
    if (disabled) return;
    setIsFiltering(false);
    const matchIdx = options.findIndex((o) => o.value === text && !o.disabled);
    setActiveIndex(matchIdx >= 0 ? matchIdx : -1);
    setOpen(true);
  }, [disabled, options, text]);

  const commit = useCallback(
    (opt: SelectOption) => {
      setTextValue(opt.value);
      setIsFiltering(false);
      setOpen(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    },
    [setTextValue],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || portalRef.current?.contains(target)) return;
      setOpen(false);
      setIsFiltering(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-opt-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        openAll();
      }
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setIsFiltering(false);
      return;
    }
    if (e.key === "Tab") {
      setOpen(false);
      setIsFiltering(false);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => findNextEnabled(visibleOptions, prev, 1));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => findNextEnabled(visibleOptions, prev < 0 ? 0 : prev, -1));
      return;
    }
    if (e.key === "Enter" && activeIndex >= 0) {
      const hit = visibleOptions[activeIndex];
      if (hit && !hit.disabled) {
        e.preventDefault();
        commit(hit);
      }
    }
  };

  return (
    <div
      ref={wrapRef}
      className={[
        "ui-combobox",
        `ui-combobox--${size}`,
        open ? "is-open" : "",
        disabled ? "is-disabled" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <input
        ref={inputRef}
        id={id}
        name={name}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        autoComplete="off"
        className="ui-combobox-input"
        value={text}
        onClick={() => {
          if (!open) openAll();
        }}
        onChange={(e) => {
          setTextValue(e.target.value);
          setIsFiltering(true);
          setActiveIndex(-1);
          if (!open) setOpen(true);
        }}
        onKeyDown={handleKeyDown}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="展开候选项"
        disabled={disabled}
        className="ui-combobox-toggle"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (open) {
            setOpen(false);
            setIsFiltering(false);
          } else {
            openAll();
            inputRef.current?.focus();
          }
        }}
      >
        <ChevronDown
          size={14}
          className={`ui-select-chevron ${open ? "is-open" : ""}`}
          aria-hidden="true"
        />
      </button>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open && pos && (
              <motion.div
                ref={portalRef}
                className="ui-dropdown-portal"
                style={{
                  top: pos.top,
                  bottom: pos.bottom,
                  left: pos.left,
                  minWidth: pos.minWidth,
                  maxWidth: pos.maxWidth,
                  transformOrigin: pos.placement === "top" ? "bottom left" : "top left",
                }}
                initial={
                  reduced
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: pos.placement === "top" ? 4 : -4 }
                }
                animate={{ opacity: 1, scale: 1, y: 0, transition: TRANSITION_POPOVER }}
                exit={
                  reduced
                    ? { opacity: 0, transition: { duration: 0.1 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        y: pos.placement === "top" ? 2 : -2,
                        transition: { duration: 0.12, ease: EASE_OUT },
                      }
                }
              >
                <div
                  ref={listRef}
                  id={listboxId}
                  // biome-ignore lint/a11y/useSemanticElements: 自定义 Portal 候选列表容器
                  role="listbox"
                  tabIndex={-1}
                  aria-label={ariaLabel || placeholder || "候选项"}
                  className="ui-dropdown-list"
                  style={{ maxHeight: pos.maxHeight }}
                >
                  {visibleOptions.length === 0 ? (
                    <div className="ui-dropdown-empty">
                      {text.trim() ? `直接填入「${text.trim()}」` : "可直接输入"}
                    </div>
                  ) : (
                    <>
                      {visibleOptions.map((opt, idx) => {
                        const isSelected = opt.value === text.trim();
                        const isActive = idx === activeIndex;
                        return (
                          <button
                            key={`${opt.value}:${idx}`}
                            type="button"
                            // biome-ignore lint/a11y/useSemanticElements: 自定义候选选项按钮
                            role="option"
                            data-value={opt.value}
                            data-opt-idx={idx}
                            aria-selected={isSelected}
                            disabled={opt.disabled}
                            className={[
                              "ui-dropdown-option",
                              isActive ? "is-active" : "",
                              isSelected ? "is-selected" : "",
                              opt.tone === "danger" ? "is-danger" : "",
                            ]
                              .filter(Boolean)
                              .join(" ")}
                            onMouseDown={(e) => e.preventDefault()}
                            onMouseEnter={() => {
                              if (!opt.disabled) setActiveIndex(idx);
                            }}
                            onClick={() => {
                              if (!opt.disabled) commit(opt);
                            }}
                          >
                            <span className="ui-dropdown-option-text">
                              <span className="ui-dropdown-option-label">{opt.label}</span>
                              {opt.description && (
                                <span className="ui-dropdown-option-desc">{opt.description}</span>
                              )}
                            </span>
                            {opt.badge && (
                              <span className="ui-dropdown-badge num-tabular">{opt.badge}</span>
                            )}
                            <span className="ui-dropdown-check" aria-hidden="true">
                              {isSelected && <Check size={14} />}
                            </span>
                          </button>
                        );
                      })}
                      {text.trim() && !exactMatch && (
                        <div className="ui-dropdown-custom-hint">直接填入「{text.trim()}」</div>
                      )}
                    </>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </div>
  );
}
