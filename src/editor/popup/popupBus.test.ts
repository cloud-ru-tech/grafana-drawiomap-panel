import { locationService } from '@grafana/runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentAddress, requestOpen, subscribe } from './popupBus';

const address = { pathname: '/d/abc/demo', editPanel: '2' };

describe('popupBus', () => {
  const stops: Array<() => void> = [];
  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    locationService.push('/');
  });

  it('delivers a request to the subscriber of the same address', () => {
    const listener = vi.fn();
    stops.push(subscribe(address, listener));
    expect(requestOpen({ ...address })).toBe(true);
    expect(listener).toHaveBeenCalledWith();
  });

  it('drops a request for another panel or another dashboard', () => {
    const listener = vi.fn();
    stops.push(subscribe(address, listener));
    expect(requestOpen({ ...address, editPanel: '3' })).toBe(false);
    expect(requestOpen({ ...address, pathname: '/d/other/demo' })).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('returns false without a subscriber', () => {
    expect(requestOpen(address)).toBe(false);
  });

  it('stops delivering after cleanup', () => {
    const listener = vi.fn();
    const stop = subscribe(address, listener);
    stop();
    expect(requestOpen(address)).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps the other subscribers of an address when one stops', () => {
    const first = vi.fn();
    const second = vi.fn();
    const stop = subscribe(address, first);
    stops.push(subscribe(address, second));
    stop();
    expect(requestOpen(address)).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith();
  });

  it('reads the address from the Grafana location', () => {
    locationService.push('/d/abc/demo?editPanel=2');
    expect(currentAddress()).toEqual(address);
    locationService.push('/d/abc/demo');
    expect(currentAddress()).toEqual({ pathname: '/d/abc/demo', editPanel: '' });
  });
});
