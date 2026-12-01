// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { useState } from 'react';
import { Select, type SelectOption } from '../src/components/Select.tsx';

afterEach(cleanup);

const OPTS: SelectOption[] = [
  { value: '', label: 'Default' },
  { value: 'low', label: 'low', title: 'cheap' },
  { value: 'locked', label: 'locked', disabled: true },
  { value: 'high', label: 'high' },
];

function Harness({ onChange = () => {}, disabled }: { onChange?(v: string): void; disabled?: boolean }) {
  const [v, setV] = useState('');
  return <Select data-testid="sel" aria-label="Effort" value={v} options={OPTS} disabled={disabled} onChange={(n) => { setV(n); onChange(n); }} />;
}
const trigger = () => screen.getByRole('combobox');
const native = () => screen.getByTestId('sel') as HTMLSelectElement;

describe('Select', () => {
  it('shows the selected label on a combobox trigger and mirrors value/options in the hidden native select', () => {
    render(<Harness />);
    expect(trigger()).toHaveTextContent('Default');
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(native()).toHaveValue('');
    expect([...native().options].map((o) => o.value)).toEqual(['', 'low', 'locked', 'high']);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens a listbox on click and commits the clicked option', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(trigger());
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    const opts = screen.getAllByRole('option');
    expect(opts.map((o) => o.textContent)).toEqual(['✓Default', 'low', 'locked', 'high']);
    expect(opts[0]).toHaveAttribute('aria-selected', 'true');
    expect(opts[1]).toHaveAttribute('title', 'cheap');
    fireEvent.click(opts[3]);
    expect(onChange).toHaveBeenCalledWith('high');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger()).toHaveTextContent('high');
    expect(native()).toHaveValue('high');
  });

  it('ignores clicks on a disabled option', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole('option', { name: 'locked' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('keyboard: arrows move (skipping disabled), Enter commits, Escape closes without change', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' }); // opens on the selected option
    expect(trigger()).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[0].id);
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' }); // → low
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' }); // → high (skips locked)
    expect(trigger()).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[3].id);
    fireEvent.keyDown(trigger(), { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('high');

    fireEvent.keyDown(trigger(), { key: 'Enter' });
    fireEvent.keyDown(trigger(), { key: 'Home' });
    fireEvent.keyDown(trigger(), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(trigger()).toHaveTextContent('high');
  });

  it('typing a letter while closed picks the next matching option', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.keyDown(trigger(), { key: 'h' });
    expect(onChange).toHaveBeenCalledWith('high');
  });

  it('closes on an outside pointerdown', () => {
    render(<><Harness /><button type="button">elsewhere</button></>);
    fireEvent.click(trigger());
    fireEvent.pointerDown(screen.getByText('elsewhere'));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('a disabled select does not open', () => {
    render(<Harness disabled />);
    expect(trigger()).toBeDisabled();
    expect(native()).toBeDisabled();
    fireEvent.click(trigger());
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
