import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { Button } from './primitives';

export type DrawerProps = {
  open: boolean;
  onClose: () => void;
  eyebrow?: string;
  title: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'md' | 'lg' | 'xl';
  children: React.ReactNode;
};

export function Drawer({
  open,
  onClose,
  eyebrow,
  title,
  subtitle,
  actions,
  footer,
  size = 'lg',
  children,
}: DrawerProps) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="drawer-portal" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" className="drawer-backdrop" aria-label="关闭抽屉" onClick={onClose} />
      <aside className={`drawer-panel drawer-panel-${size}`}>
        <header className="drawer-panel-header">
          <div className="drawer-panel-titles">
            {eyebrow && <div className="eyebrow">{eyebrow}</div>}
            <h2>{title}</h2>
            {subtitle && <p className="drawer-subtitle">{subtitle}</p>}
          </div>
          <div className="drawer-header-actions">
            {actions}
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭面板" title="关闭 (Esc)">
              <X size={18} />
            </Button>
          </div>
        </header>
        <div className="drawer-panel-body">{children}</div>
        {footer && <footer className="drawer-panel-footer">{footer}</footer>}
      </aside>
    </div>
  );
}
