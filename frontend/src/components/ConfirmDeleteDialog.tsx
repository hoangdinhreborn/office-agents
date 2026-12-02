import { useRef, useState } from 'react';
import { AlertDialog } from 'radix-ui';
import { Button } from './ui/button';

interface ConfirmDeleteDialogProps {
  open: boolean;
  title: string;
  description: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<boolean>;
  confirmLabel?: string;
  busyLabel?: string;
  restoreFocus?: () => void;
}

export function SafetyConfirmDialog({ open, title, description, onOpenChange, onConfirm,
  confirmLabel = 'Xóa vĩnh viễn', busyLabel = 'Đang xóa…', restoreFocus }: ConfirmDeleteDialogProps) {
  const [busy, setBusy] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  return (
    <AlertDialog.Root open={open} onOpenChange={(value) => { if (!busy) onOpenChange(value); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <AlertDialog.Content
          onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
          onCloseAutoFocus={(event) => { event.preventDefault(); if (restoreFocus) restoreFocus(); else opener.current?.focus(); }}
          className="fixed left-1/2 top-1/2 z-50 w-[calc(100%_-_2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl bg-[var(--surface-panel)] p-6 elevated-container flex flex-col gap-4">
          <AlertDialog.Title className="text-lg font-semibold text-[var(--text)]">{title}</AlertDialog.Title>
          <AlertDialog.Description className="text-sm text-[var(--text-muted)]">{description}</AlertDialog.Description>
          <div className="flex justify-end gap-2.5">
            <AlertDialog.Action asChild>
              <Button variant="ghost" className="text-[var(--destroy-fg)] hover:bg-[var(--destroy-bg)] hover:text-[var(--destroy-fg)]" disabled={busy} onClick={async (event) => {
                event.preventDefault();
                if (busy) return;
                setBusy(true);
                try { if (await onConfirm()) onOpenChange(false); }
                finally { setBusy(false); }
              }}>{busy ? busyLabel : confirmLabel}</Button>
            </AlertDialog.Action>
            <AlertDialog.Cancel asChild><Button disabled={busy}>Hủy</Button></AlertDialog.Cancel>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export const ConfirmDeleteDialog = SafetyConfirmDialog;
