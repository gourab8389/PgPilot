import { storageGrowth } from './storage-insights.service';
describe('storage growth estimates', () => {
  const samples = (values: number[]) =>
    values.map((bytes, i) => ({ at: new Date(Date.UTC(2026, 10, 20 + i)).toISOString(), bytes }));
  it('requires a day of history and never fabricates a forecast from a first sample', () => {
    expect(storageGrowth(samples([100]), 1000, 100)).toEqual({
      bytesPerDay: null,
      daysUntilLimit: null,
    });
    expect(
      storageGrowth(
        [
          { at: '2026-11-20T00:00:00Z', bytes: 100 },
          { at: '2026-11-20T01:00:00Z', bytes: 110 },
        ],
        1000,
        110,
      ).daysUntilLimit,
    ).toBeNull();
  });
  it('fits positive growth and suppresses flat or shrinking forecasts', () => {
    expect(storageGrowth(samples([100, 200, 300]), 1000, 300)).toEqual({
      bytesPerDay: 100,
      daysUntilLimit: 7,
    });
    expect(storageGrowth(samples([100, 100]), 1000, 100).daysUntilLimit).toBeNull();
    expect(storageGrowth(samples([200, 100]), 1000, 100).daysUntilLimit).toBeNull();
    expect(storageGrowth(samples([100, 200]), 200, 200).daysUntilLimit).toBe(0);
  });
});
