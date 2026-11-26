import React, { Children, cloneElement, createContext, isValidElement, useContext } from 'react';
import { ChevronDown } from 'lucide-react';
import { getStatusMeta } from '../lib/status';

export const classes = (...values: Array<string | undefined | false | null>) => values.filter(Boolean).join(' ');

type ButtonVariant = 'default' | 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive' | 'link';
type ButtonSize = 'default' | 'xs' | 'sm' | 'lg' | 'icon' | 'icon-xs';

export function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  children,
  type = 'button',
  ...props
}: React.ComponentProps<'button'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  asChild?: boolean;
}) {
  const variantClass =
    variant === 'default' || variant === 'primary'
      ? 'button-primary'
      : variant === 'secondary' || variant === 'outline'
        ? 'button-secondary'
        : variant === 'destructive'
          ? 'button-danger'
          : variant === 'link'
            ? 'button-link'
            : 'button-ghost';
  const sizeClass =
    size === 'xs'
      ? 'button-xs'
      : size === 'sm'
        ? 'button-small'
        : size === 'lg'
          ? 'button-large'
          : size === 'icon'
            ? 'button-icon'
            : size === 'icon-xs'
              ? 'button-icon button-icon-small'
              : '';
  const buttonClass = classes('button', variantClass, sizeClass, className);

  if (asChild && isValidElement(children)) {
    const child = children as React.ReactElement<Record<string, unknown>>;
    const childProps = {
      ...props,
      className: classes(buttonClass, String(child.props.className || '')),
      'data-slot': 'button',
    };
    return cloneElement(child, childProps);
  }

  return (
    <button {...props} type={type} data-slot="button" className={buttonClass}>
      {children}
    </button>
  );
}

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline' | 'ghost' | 'link';
export function Badge({ className, variant = 'default', ...props }: React.ComponentProps<'span'> & { variant?: BadgeVariant }) {
  return <span data-slot="badge" data-variant={variant} className={classes('ui-badge', `ui-badge-${variant}`, className)} {...props} />;
}

export function StatusBadge({ value, className }: { value: unknown; className?: string }) {
  const meta = getStatusMeta(value);
  return (
    <span className={classes('status-pill', `status-pill-${meta.tone}`, meta.pulse && 'is-pulsing', className)}>
      <i className="status-dot" />
      <span>{meta.label}</span>
    </span>
  );
}

export function Card({ className, size, ...props }: React.ComponentProps<'div'> & { size?: 'default' | 'sm' }) {
  return <div data-slot="card" data-size={size} className={classes('factory-card', className)} {...props} />;
}
export function CardHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-header" className={classes('panel-header', className)} {...props} />;
}
export function CardTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-title" className={classes('card-title', className)} {...props} />;
}
export function CardDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-description" className={classes('card-description', className)} {...props} />;
}
export function CardContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-content" className={className} {...props} />;
}
export function CardFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-footer" className={classes('card-footer', className)} {...props} />;
}

export function Input({ className, ...props }: React.ComponentProps<'input'>) {
  return <input data-slot="input" className={classes('ui-input', className)} {...props} />;
}

type SelectOption = { value: string; label: React.ReactNode; disabled?: boolean };
type SelectState = { value: string; onValueChange: (value: string) => void; disabled: boolean; label?: string; options: SelectOption[] };
const SelectContext = createContext<SelectState | null>(null);

type SelectItemProps = { value: string; disabled?: boolean; children: React.ReactNode };
function collectOptions(children: React.ReactNode, output: SelectOption[]) {
  Children.forEach(children, (child) => {
    if (!isValidElement<{ children?: React.ReactNode }>(child)) return;
    if (child.type === SelectItem) {
      const item = child.props as SelectItemProps;
      output.push({ value: item.value, label: item.children, disabled: item.disabled });
    } else collectOptions(child.props.children, output);
  });
}

export function Select({
  value,
  onValueChange,
  disabled = false,
  children,
  'aria-label': label,
}: {
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  children: React.ReactNode;
  'aria-label'?: string;
}) {
  const options: SelectOption[] = [];
  collectOptions(children, options);
  return <SelectContext.Provider value={{ value, onValueChange, disabled, label, options }}>{children}</SelectContext.Provider>;
}

export function SelectTrigger({ className, children, ...props }: React.ComponentProps<'select'>) {
  const select = useContext(SelectContext);
  if (!select) return null;
  const options =
    select.value && !select.options.some((option) => option.value === select.value)
      ? [{ value: select.value, label: select.value, disabled: true }, ...select.options]
      : select.options;
  return (
    <span className={classes('select-shell', className)}>
      <select
        {...props}
        data-slot="select"
        aria-label={props['aria-label'] || select.label}
        disabled={select.disabled || props.disabled}
        value={select.value}
        className="factory-select"
        onChange={(event) => select.onValueChange(event.target.value)}
      >
        {options.map((option) => (
          <option value={option.value} disabled={option.disabled} key={option.value}>
            {option.label}
          </option>
        ))}
        {children}
      </select>
      <ChevronDown size={14} className="select-chevron" aria-hidden="true" />
    </span>
  );
}
export function SelectValue(_props: { placeholder?: string }) {
  return null;
}
export function SelectContent(_props: { children?: React.ReactNode }) {
  return null;
}
export function SelectItem(_props: SelectItemProps) {
  return null;
}

export function Table({ className, children, ...props }: React.ComponentProps<'table'>) {
  return (
    <div data-slot="table-container" className="table-wrap">
      <table {...props} data-slot="table" className={classes('factory-data-table', className)}>
        {children}
      </table>
    </div>
  );
}
export function TableHeader(props: React.ComponentProps<'thead'>) {
  return <thead {...props} data-slot="table-header" />;
}
export function TableBody(props: React.ComponentProps<'tbody'>) {
  return <tbody {...props} data-slot="table-body" />;
}
export function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return <tr {...props} data-slot="table-row" className={className} />;
}
export function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return <th {...props} data-slot="table-head" className={className} />;
}
export function TableCell({ className, ...props }: React.ComponentProps<'td'>) {
  return <td {...props} data-slot="table-cell" className={className} />;
}

export function Alert({ className, children, ...props }: React.ComponentProps<'div'>) {
  return (
    <div {...props} role={props.role || 'alert'} data-slot="alert" className={classes('factory-alert', className)}>
      {children}
    </div>
  );
}
export function AlertDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-description" className={classes('factory-alert-description', className)} {...props} />;
}

export function Avatar({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="avatar" className={classes('factory-avatar', className)} {...props} />;
}
export function AvatarFallback({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="avatar-fallback" className={classes('factory-avatar-fallback', className)} {...props} />;
}
