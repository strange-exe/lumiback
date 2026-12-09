"use client";

import type { ReactNode } from "react";

/**
 * Opens the browser's print dialog for this page. The print layout (globals.css, @media print)
 * drops the navigation, forms and buttons, this one included, and adds who printed it and when.
 */
export function PrintButton({ label = "Print" }: { label?: string }): ReactNode {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="press min-h-11 rounded-control px-4 font-bold text-accent ring-1 ring-line hover:bg-accent-soft"
    >
      {label}
    </button>
  );
}
