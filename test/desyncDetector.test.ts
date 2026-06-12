import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { setupDesyncDetector, type DesyncState, type DesyncDeps } from "../src/activation/desyncDetector";

const DETECTOR_INTERVAL = 30_000;
const SILENCE_MS = 300_000;
const STABLE_SYNC_MS = 60_000;

function makeDeps(overrides: Partial<DesyncDeps> = {}): DesyncDeps {
  return {
    ccActivityAgeMs: () => 1_000,
    healthy: () => true,
    hardReassert: vi.fn(),
    ...overrides,
  };
}

function setupDesynced() {
  const state: DesyncState = { lastApplyAt: 0, lastBlockStartAt: 0 };
  const deps = makeDeps();
  const timers: NodeJS.Timeout[] = [];

  setupDesyncDetector(state, timers, deps);

  // Patch applied right at setup, overlay never rendered
  state.lastApplyAt = Date.now();

  return { state, deps, timers };
}

function advancePastSilence() {
  vi.advanceTimersByTime(SILENCE_MS + DETECTOR_INTERVAL);
}

describe("setupDesyncDetector — sustained recovery before ladder reset", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("escalates to cycle on first desync detection", () => {
    const { deps } = setupDesynced();
    advancePastSilence();
    expect(deps.hardReassert).toHaveBeenCalledTimes(1);
  });

  it("does not reset ladder on a single transient in-sync tick", () => {
    const { state, deps } = setupDesynced();
    advancePastSilence();
    expect(deps.hardReassert).toHaveBeenCalledTimes(1);

    // Simulate transient recovery: overlay renders
    state.lastBlockStartAt = Date.now();

    // One in-sync tick (not enough for stable recovery)
    vi.advanceTimersByTime(DETECTOR_INTERVAL);

    // Desync again: a new apply happened but overlay went silent
    state.lastApplyAt = Date.now();

    // Wait past silence window for potential re-escalation
    advancePastSilence();

    // Ladder was NOT reset (recovery was < 60s), so cycle should not
    // fire again — cyclePatchTried is still true from the first time.
    // Instead the detector should escalate to reload (tier 2).
    expect(deps.hardReassert).toHaveBeenCalledTimes(1);
  });

  it("resets ladder after sustained in-sync (>= 60s)", () => {
    const { state, deps } = setupDesynced();
    advancePastSilence();
    expect(deps.hardReassert).toHaveBeenCalledTimes(1);

    // Simulate stable recovery: overlay keeps rendering
    state.lastBlockStartAt = Date.now();

    // Stay in-sync for longer than STABLE_SYNC_MS
    vi.advanceTimersByTime(STABLE_SYNC_MS + DETECTOR_INTERVAL);

    // Now a NEW desync
    state.lastApplyAt = Date.now();
    advancePastSilence();

    // Ladder WAS reset, so it fires cycle again (tier 1)
    expect(deps.hardReassert).toHaveBeenCalledTimes(2);
  });

  it("resets in-sync tracker when a non-in-sync tick interrupts", () => {
    const { state, deps } = setupDesynced();
    advancePastSilence();
    expect(deps.hardReassert).toHaveBeenCalledTimes(1);

    // Brief recovery
    state.lastBlockStartAt = Date.now();
    vi.advanceTimersByTime(DETECTOR_INTERVAL);

    // Interruption: new apply makes it look desynced again (even briefly)
    state.lastApplyAt = Date.now();
    vi.advanceTimersByTime(DETECTOR_INTERVAL);

    // Recover again
    state.lastBlockStartAt = Date.now();

    // Another 30s of in-sync — but total sustained is only 30s
    // (the previous 30s was interrupted)
    vi.advanceTimersByTime(DETECTOR_INTERVAL);

    // New desync
    state.lastApplyAt = Date.now();
    advancePastSilence();

    // Ladder should NOT have been reset (never got 60s sustained)
    expect(deps.hardReassert).toHaveBeenCalledTimes(1);
  });
});
