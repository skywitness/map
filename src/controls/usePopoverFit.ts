import { useLayoutEffect, type RefObject } from 'react';

/** 靠按鈕左緣打開的面板（position: absolute）：右邊放不下就往左移，不超出畫面（指標說明、選項面板） */
export function usePopoverFit(open: boolean, ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    const fit = () => {
      el.style.left = '0';
      const over = el.getBoundingClientRect().right - (document.documentElement.clientWidth - 16);
      if (over > 0) el.style.left = `${-Math.ceil(over)}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open, ref]);
}
