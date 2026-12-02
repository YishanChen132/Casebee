import * as DialogPrimitive from '@radix-ui/react-dialog';
import {forwardRef} from 'react';
import {cn} from './utils';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export const DialogContent = forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({className, children, ...props}, ref) => (
  <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay className="ui-dialog__overlay" />
    <DialogPrimitive.Content ref={ref} className={cn('ui-dialog__content', className)} {...props}>
      {children}
      <DialogPrimitive.Close className="ui-dialog__close" aria-label="關閉">
        ×
      </DialogPrimitive.Close>
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
));
DialogContent.displayName = DialogPrimitive.Content.displayName;

export const DialogHeader = ({className, ...props}: React.HTMLAttributes<HTMLDivElement>) => <div className={cn('ui-dialog__header', className)} {...props} />;
export const DialogTitle = DialogPrimitive.Title;
export const DialogDescription = DialogPrimitive.Description;
