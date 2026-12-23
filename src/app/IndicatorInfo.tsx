import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDismiss } from '../controls/useDismiss';
import { useT } from '../i18n';

/**
 * 控制列裡的指標說明（2026-12-23）：指標右邊的空位寫一行，放不下的截掉（手機只剩圖示），按了打開整段。
 * 原本自己占控制列下面一行，把地圖往下擠。換指標時由呼叫端用 key 重設成收起
 */
export function IndicatorInfo({ text }: { text: string }) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const inside = useMemo(() => [root], []);
  useDismiss(open, useCallback(() => setOpen(false), []), inside, button);
  // 說明框靠按鈕的左緣；右邊放不下就往左移，不超出畫面
  const popover = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = popover.current;
    if (!open || !el) return;
    const fit = () => {
      el.style.left = '0';
      const over = el.getBoundingClientRect().right - (document.documentElement.clientWidth - 16);
      if (over > 0) el.style.left = `${-Math.ceil(over)}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open]);
  if (!text) return null;
  return (
    <div ref={root} className="indicator-info">
      <button
        ref={button}
        type="button"
        className="indicator-info-button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={t.indicatorInfo}
        onClick={() => setOpen((o) => !o)}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6.2" />
          <path d="M8 7.4v3.6M8 5v.01" />
        </svg>
        <span className="indicator-info-text">{text}</span>
      </button>
      {open && (
        <div ref={popover} id={id} className="indicator-info-popover" role="note">
          {text}
        </div>
      )}
    </div>
  );
}
