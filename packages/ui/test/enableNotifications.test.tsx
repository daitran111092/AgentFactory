// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { EnableNotifications } from '../src/components/EnableNotifications.tsx';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('EnableNotifications', () => {
  it('shows while permission is default; clicking requests it and hides after the answer', async () => {
    const requestPermission = vi.fn(async () => 'granted');
    vi.stubGlobal('Notification', { permission: 'default', requestPermission });
    render(<EnableNotifications />);
    fireEvent.click(screen.getByTestId('enable-notifications'));
    expect(requestPermission).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByTestId('enable-notifications')).toBeNull());
  });

  it('is absent when permission is granted', () => {
    vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() });
    render(<EnableNotifications />);
    expect(screen.queryByTestId('enable-notifications')).toBeNull();
  });
});
