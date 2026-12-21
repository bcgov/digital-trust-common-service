import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { TenantStatusTag } from './tenant-status-badge';

describe('TenantStatusTag', () => {
  it.each([
    ['active', 'green', 'Active'],
    ['suspended', 'bc-gold', 'Suspended'],
  ] as const)('uses the %s status colour and label', (status, color, label) => {
    const { container } = render(<TenantStatusTag status={status} />);
    const tag = container.querySelector('.bcds-react-aria-Tag');

    expect(tag).toHaveClass(color);
    expect(tag).toHaveTextContent(label);
  });
});
