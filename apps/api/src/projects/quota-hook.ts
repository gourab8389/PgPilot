let reconcile: (() => Promise<void>) | null = null;
export const setQuotaReconcile = (next: typeof reconcile) => {
  reconcile = next;
};
export const runQuotaReconcile = () => reconcile?.() ?? Promise.resolve();
