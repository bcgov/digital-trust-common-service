import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { WizardSteps } from '@/components/common/wizard-steps';

describe('WizardSteps', () => {
  it('shows numbered progress segments and marks the active step', () => {
    render(
      <WizardSteps
        steps={['Details', 'Attributes', 'Review']}
        currentStep={1}
        label="Setup progress"
      />,
    );

    expect(
      screen.getByRole('navigation', { name: 'Setup progress' }),
    ).toBeInTheDocument();

    const [complete, current, upcoming] = screen.getAllByRole('listitem');
    expect(complete).not.toHaveAttribute('aria-current');
    expect(current).toHaveAttribute('aria-current', 'step');
    expect(upcoming).not.toHaveAttribute('aria-current');

    const completeIcon = complete.querySelector('svg');
    expect(completeIcon).toHaveAttribute('aria-hidden', 'true');
    expect(completeIcon).toHaveClass('size-[14px]');
    expect(completeIcon?.parentElement).toHaveClass(
      'size-6',
      'bg-(--icons-color-primary)',
    );
    expect(complete.querySelector('img')).not.toBeInTheDocument();
    expect(within(current).getByText('2')).toHaveClass(
      'border-(--icons-color-primary)',
      'text-(--typography-color-primary)',
    );
    for (const item of [complete, current]) {
      expect(item.lastElementChild).toHaveClass(
        'bg-(--typography-color-primary)',
      );
    }

    expect(within(upcoming).getByText('3')).toHaveClass(
      'text-(--typography-color-disabled)',
    );
    expect(upcoming.lastElementChild).toHaveClass(
      'bg-(--surface-color-border-default)',
    );
    expect(within(upcoming).getByText('Review')).toHaveClass(
      'text-(--typography-color-disabled)',
    );
  });
});
