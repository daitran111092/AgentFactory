// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { NewSession } from '../src/components/NewSession.tsx';

afterEach(cleanup);

describe('NewSession', () => {
  it('sends the trimmed-non-empty first message, cancels, shows an error', () => {
    const onSend = vi.fn(); const onCancel = vi.fn();
    const { rerender } = render(<NewSession projectName="agent-factory" onSend={onSend} onCancel={onCancel} />);
    expect(screen.getByText('agent-factory')).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'build X' } });
    fireEvent.click(send);
    expect(onSend).toHaveBeenCalledWith('build X');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
    rerender(<NewSession projectName="agent-factory" onSend={onSend} onCancel={onCancel} pending error="Mac offline" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Mac offline');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });
  it('offline: Send disabled and says so', () => {
    render(<NewSession projectName="p" onSend={vi.fn()} onCancel={vi.fn()} offline />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x' } });
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Connection lost');
  });
});
