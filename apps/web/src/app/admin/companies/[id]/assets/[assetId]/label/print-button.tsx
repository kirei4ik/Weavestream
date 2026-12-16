'use client';

import React, { useEffect } from 'react';

/**
 * Print trigger for an equipment label. Browser printing only — the same page
 * is the preview, so what the operator sees is what the printer gets.
 *
 * `auto` fires once on mount when the page is opened from the card's
 * "Print QR label" action; the dialog is the browser's, so a blocked or
 * dismissed dialog still leaves a working button on screen.
 */
export function LabelPrintButton({ auto = false, disabled = false }: { auto?: boolean; disabled?: boolean }) {
  useEffect(() => {
    if (!auto || disabled) return;
    const id = window.setTimeout(() => window.print(), 300);
    return () => window.clearTimeout(id);
  }, [auto, disabled]);

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => window.print()}
      style={{
        font: 'inherit',
        padding: '8px 14px',
        borderRadius: 8,
        border: '1px solid currentColor',
        background: 'transparent',
        cursor: 'pointer',
      }}
    >
      Печать
    </button>
  );
}
