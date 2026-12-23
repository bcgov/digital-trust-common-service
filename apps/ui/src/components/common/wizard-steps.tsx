import { CheckIcon } from '@/components/common/icons';
import { cn } from '@/lib/utils';

interface WizardStepsProps {
  steps: readonly string[];
  currentStep: number;
  label: string;
}

export function WizardSteps({ steps, currentStep, label }: WizardStepsProps) {
  return (
    <nav aria-label={label} className="w-full">
      <ol className="flex items-stretch gap-medium">
        {steps.map((label, index) => {
          const current = index === currentStep;
          const active = index <= currentStep;
          return (
            <li
              key={label}
              aria-current={current ? 'step' : undefined}
              className="flex min-w-0 flex-1 flex-col gap-medium"
            >
              <div className="flex min-w-0 items-center gap-small">
                {index < currentStep ? (
                  <span
                    className="flex size-6 shrink-0 items-center justify-center rounded-full bg-(--icons-color-primary) text-(--icons-color-primary-invert)"
                    aria-hidden="true"
                  >
                    <CheckIcon className="size-[14px]" />
                  </span>
                ) : (
                  <span
                    className={cn(
                      'flex size-6 shrink-0 items-center justify-center rounded-full border-2 text-[14px] leading-[14px] font-bold',
                      active
                        ? 'border-(--icons-color-primary) text-(--typography-color-primary)'
                        : 'border-(--typography-color-disabled) text-(--typography-color-disabled)',
                    )}
                  >
                    {index + 1}
                  </span>
                )}
                <span
                  className={cn(
                    'min-w-0 text-body font-bold',
                    active
                      ? 'text-(--typography-color-primary)'
                      : 'text-(--typography-color-disabled)',
                  )}
                >
                  {label}
                </span>
              </div>
              <div
                aria-hidden="true"
                className={cn(
                  'mt-auto h-1 w-full rounded-[16px]',
                  active
                    ? 'bg-(--typography-color-primary)'
                    : 'bg-(--surface-color-border-default)',
                )}
              />
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
