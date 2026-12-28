// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1Store } from '../cloudflare/d1-store.ts';
import { D1Shim } from '../cloudflare/testing/d1-shim.ts';
import { FakeAdapter, FIXED_NOW_ISO, makeSubscription, okPoll } from '../testing/fakes.ts';
import { makeHarness, type Harness } from '../testing/harness.ts';
import { TICK_BUDGET } from './constants.ts';
import { runTick } from './tick.ts';

const IDS = ['thunderstore:valheim', 'hexium:valheim', 'nexus:valheim'];
const at = (tick: number): number => tick * 300_000;

function setup(): { h: Harness; adapters: FakeAdapter[] } {
  const adapters = IDS.map((id) => new FakeAdapter({ id }));
  const h = makeHarness({ adapters, subscriptions: [makeSubscription({ mode: 'immediate' })] });
  for (const id of IDS) h.store.sources.set(id, { id, cursor: null, etag: null, bootstrapped: true, lastOkAt: FIXED_NOW_ISO });
  return { h, adapters };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('runTick: reads at the start of a run', () => {
  it('reads subscriptions, source states and the stored degradation in one store call', async () => {
    const { h, adapters } = setup();
    for (const a of adapters) a.enqueue(okPoll([]));
    const load = vi.spyOn(h.store, 'loadRunState');
    await runTick(h.deps, at(10));
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(IDS, ['d1:degradation']);
  });

  it('issues one query for each of subscriptions, source states and alert states against D1, and none per source', async () => {
    const { h, adapters } = setup();
    const shim = new D1Shim();
    shim.db.exec(readFileSync(join(import.meta.dirname, '../../schema.sql'), 'utf8'));
    for (const id of IDS) shim.db.prepare('INSERT INTO sources (id, cursor, etag, bootstrapped, last_ok_at) VALUES (?, NULL, NULL, 1, ?)').run(id, FIXED_NOW_ISO);
    h.deps.store = new D1Store(shim.asD1());
    for (const a of adapters) a.enqueue({ status: 'not-modified', etag: null });

    await runTick(h.deps, at(10));

    const issued = shim.preparedSql.map((sql) => sql.replace(/\s+/g, ' '));
    const count = (needle: RegExp): number => issued.filter((sql) => needle.test(sql)).length;
    expect(count(/FROM subscriptions/)).toBe(1);
    expect(count(/FROM sources/)).toBe(1);
    expect(count(/FROM sources WHERE id = \?/)).toBe(0);
    expect(count(/FROM alert_state/)).toBe(1);
  });

  it('polls at most maxListingFetches sources per tick and reaches every source within three ticks', async () => {
    const { h, adapters } = setup();
    for (const a of adapters) a.enqueue(okPoll([]), okPoll([]), okPoll([]));
    const polled: number[] = [];
    for (const tick of [30, 31, 32]) {
      const before = adapters.map((a) => a.pollCalls.length);
      const report = await runTick(h.deps, at(tick));
      const now = adapters.map((a) => a.pollCalls.length - before[adapters.indexOf(a)]!);
      expect(now.reduce((sum, n) => sum + n, 0)).toBe(TICK_BUDGET.maxListingFetches);
      expect(Object.values(report.sources).filter((s) => s.status === 'deferred')).toHaveLength(IDS.length - TICK_BUDGET.maxListingFetches);
      polled.push(...now.map((n, i) => (n > 0 ? i : -1)).filter((i) => i >= 0));
    }
    expect(new Set(polled).size).toBe(IDS.length);
  });
});
