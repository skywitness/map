import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useT } from '../i18n';
import { useDismiss } from './useDismiss';
import { usePopoverFit } from './usePopoverFit';
import './OptionPicker.css';

export interface PickerOption {
  id: string;
  label: string;
  /** 右邊淡色的字：指標的單位 */
  hint?: string;
}

/** 超過這麼多項才放搜尋框、（寬螢幕）分兩欄 */
const SEARCH_FROM = 9;
const TWO_COLUMNS_FROM = 14;
/** 手機、平板：打開時不把游標放進搜尋框，免得鍵盤蓋住一半的選項 */
const TOUCH = window.matchMedia('(hover: none) and (pointer: coarse)').matches;

const normal = (s: string) => s.toLowerCase().replaceAll('臺', '台').replace(/\s+/g, ''); // i18n-ignore

/**
 * 控制列的選項面板（2026-12-23，取代瀏覽器內建的下拉選單）：指標、子項目（商品、國家…）共用。
 * 按鈕寫目前的選項；打開是一個面板：分組、單位，項目多時可以搜尋。↑↓ 移動、Enter 選、Esc 關閉，直接打字也會搜尋
 */
export function OptionPicker({
  label,
  className = '',
  value,
  groups,
  onChange,
  onPeek,
}: {
  label: string;
  className?: string;
  value: string;
  /** groupOptions() 的結果：沒有分組名稱的排在前面 */
  groups: [string | undefined, PickerOption[]][];
  onChange: (id: string) => void;
  /** 滑到、移到某一項（先下載那個指標的資料） */
  onPeek?: (id: string) => void;
}) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(value);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const inside = useMemo(() => [root], []);
  useDismiss(open, useCallback(() => setOpen(false), []), inside, button);
  usePopoverFit(open, popover);

  const all = useMemo(() => groups.flatMap(([, options]) => options), [groups]);
  const current = all.find((o) => o.id === value);
  const searchable = all.length >= SEARCH_FROM;
  // 每個字都要對到（名稱、分組、單位都算），例如「出口 金額」
  const shown = useMemo(() => {
    const words = query.trim().split(/\s+/).filter(Boolean).map(normal);
    if (!words.length) return groups;
    return groups
      .map(([group, options]): [string | undefined, PickerOption[]] => [
        group,
        options.filter((o) => {
          const text = normal(`${o.label} ${group ?? ''} ${o.hint ?? ''}`);
          return words.every((w) => text.includes(w));
        }),
      ])
      .filter(([, options]) => options.length > 0);
  }, [groups, query]);
  const flat = shown.flatMap(([, options]) => options);
  const activeId = flat.some((o) => o.id === active) ? active : flat[0]?.id;
  const optionId = (o: string) => `${id}-${all.findIndex((x) => x.id === o)}`;

  // 打開時游標放進搜尋框（沒有搜尋框或觸控時放在清單），捲到目前的那一項
  useEffect(() => {
    if (!open) return;
    (searchable && !TOUCH ? search.current : list.current)?.focus({ preventScroll: true });
  }, [open, searchable]);
  useEffect(() => {
    if (open && activeId) list.current?.querySelector(`#${CSS.escape(optionId(activeId))}`)?.scrollIntoView({ block: 'nearest' });
  });

  const toggle = () => {
    setQuery('');
    setActive(value);
    setOpen((o) => !o);
  };
  const choose = (o: string) => {
    setOpen(false);
    button.current?.focus();
    if (o !== value) onChange(o);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return; // 注音、拼音選字中
    const at = flat.findIndex((o) => o.id === activeId);
    const move = (i: number) => {
      const next = flat[Math.max(0, Math.min(flat.length - 1, i))];
      if (!next) return;
      setActive(next.id);
      onPeek?.(next.id);
    };
    if (e.key === 'ArrowDown') move(at + 1);
    else if (e.key === 'ArrowUp') move(at - 1);
    else if (e.key === 'PageDown') move(at + 8);
    else if (e.key === 'PageUp') move(at - 8);
    else if (e.key === 'Enter' && activeId) choose(activeId);
    else if (e.key === 'Tab') {
      setOpen(false);
      return;
    } else {
      // 焦點在清單上時直接打字也能搜尋
      if (searchable && e.target !== search.current && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) search.current?.focus();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div ref={root} className={`option-picker ${className}`}>
      <span id={`${id}-label`} className="option-picker-label">
        {label}
      </span>
      <button
        ref={button}
        type="button"
        className="option-picker-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${id}-label ${id}-value`}
        onClick={toggle}
        onKeyDown={(e) => {
          if (open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
          e.preventDefault();
          e.stopPropagation();
          toggle();
        }}
      >
        <span id={`${id}-value`}>{current?.label ?? value}</span>
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div ref={popover} className={`option-picker-popover${all.length >= TWO_COLUMNS_FROM ? ' is-wide' : ''}`} onKeyDown={onKeyDown}>
          {searchable && (
            <input
              ref={search}
              className="option-picker-search"
              type="text"
              role="combobox"
              aria-expanded={true}
              aria-controls={`${id}-list`}
              aria-activedescendant={activeId ? optionId(activeId) : undefined}
              aria-label={t.pickerSearch(label)}
              placeholder={t.pickerSearch(label)}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive('');
              }}
            />
          )}
          <div
            ref={list}
            id={`${id}-list`}
            className="option-picker-list"
            role="listbox"
            tabIndex={-1}
            aria-label={label}
            aria-activedescendant={activeId ? optionId(activeId) : undefined}
          >
            {shown.map(([group, options]) => (
              <div key={group ?? ''} className="option-picker-group" role="group" aria-label={group}>
                {group && <div className="option-picker-heading">{group}</div>}
                {options.map((o) => (
                  <div
                    key={o.id}
                    id={optionId(o.id)}
                    role="option"
                    data-id={o.id}
                    aria-selected={o.id === value}
                    className={`option-picker-option${o.id === activeId ? ' is-active' : ''}`}
                    onPointerMove={(e) => {
                      if (e.pointerType !== 'mouse' || o.id === activeId) return;
                      setActive(o.id);
                      onPeek?.(o.id);
                    }}
                    onClick={() => choose(o.id)}
                  >
                    <span>{o.label}</span>
                    {o.hint && <span className="option-picker-hint">{o.hint}</span>}
                  </div>
                ))}
              </div>
            ))}
            {!flat.length && <p className="option-picker-empty">{t.pickerEmpty}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
