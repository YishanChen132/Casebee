import type {ButtonHTMLAttributes} from 'react';

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
type ButtonSize = 'default' | 'small';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({variant = 'primary', size = 'default', className = '', ...props}: ButtonProps) {
  const classes = ['ui-button', `ui-button--${variant}`, size === 'small' ? 'ui-button--small' : '', className].filter(Boolean).join(' ');
  return <button {...props} className={classes} />;
}
