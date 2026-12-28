/**
 * Smoke test service: runs the load generator child process, tracks live
 * progress, monitors API memory/event-loop lag and stores result records in
 * logs/smoke-tests.json (shown in Admin -> Analytics -> Smoke test).
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { env } from '../../config/env';
import { AppError } from '../../lib/errors';
import { logger } from '../../lib/logger';

const ROOT = path.resolve(import.meta.dir, '../../../..'); // panel root
const LOGS_DIR = path.join(ROOT, 'logs');
const HISTORY_FILE = path.join(LOGS_DIR, 'smoke-tests.json');
const ACTIVE_FILE = path.join(LOGS_DIR, 'smoke-active.json');
const SCRIPT_FILE = path.join(ROOT, 'scripts', 'smoke-test.ts');
const MAX_HISTORY = 25;
const MONITOR_INTERVAL_MS = 500;
const MAX_MONITOR_SAMPLES = 1200;

export type SmokeScenarioDef = {
  id: string;
  name: string;
  description: string;
  auth: boolean;
  endpoints: string[];
};

/** 5 scenarios x 4 endpoints = 20 distinct endpoints (public, user, admin, heavy). */
export const SMOKE_SCENARIOS: SmokeScenarioDef[] = [
  {
    id: 'public-fast',
    name: 'Public · lightweight',
    description: 'Unauthenticated checks that should answer fastest.',
    auth: false,
    endpoints: ['/api/health', '/api/v1/ping', '/api/auth/me', '/api/auth/registration-status'],
  },
  {
    id: 'public-settings',
    name: 'Public · settings & docs',
    description: 'Unauthenticated settings, setup state and OpenAPI document.',
    auth: false,
    endpoints: ['/api/settings/public', '/api/settings/appearance', '/api/setup/status', '/api/openapi.json'],
  },
  {
    id: 'user',
    name: 'User · dashboard reads',
    description: 'Authenticated user endpoints used by the dashboard.',
    auth: true,
    endpoints: ['/api/servers', '/api/servers/catalog', '/api/folders', '/api/websites'],
  },
  {
    id: 'admin',
    name: 'Admin · management reads',
    description: 'Admin-only list endpoints.',
    auth: true,
    endpoints: ['/api/users', '/api/nodes', '/api/images', '/api/keys'],
  },
  {
    id: 'heavy',
    name: 'Heavy & slow',
    description: 'Heavier handlers: analytics aggregation, node health checks, GitHub update check and search.',
    auth: true,
    endpoints: ['/api/admin/analytics/summary', '/api/system/status', '/api/system/update', '/api/search?q=smoke'],
  },
];

export type SmokeStopReason = 'errors' | 'capacity' | 'latency' | 'max-level' | 'stopped' | null;

export type SmokeLatency = { avg: number; p50: number; p95: number; p99: number; max: number; count: number };

export type SmokeEndpointResult = {
  path: string;
  requests: number;
  completed: number;
  success: number;
  errors: number;
  achievedRps: number;
  statusCounts: Record<string, number>;
  errorKinds: Record<string, number>;
  latency: SmokeLatency;
};

export type SmokeLevelResult = {
  targetRps: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  launched: number;
  completed: number;
  success: number;
  errors: number;
  missed: number;
  errorRate: number;
  achievedRps: number;
  statusCounts: Record<string, number>;
  errorKinds: Record<string, number>;
  latency: SmokeLatency;
  endpoints: SmokeEndpointResult[];
  sampleErrors: string[];
  failed: boolean;
  stopReason: 'errors' | 'capacity' | 'latency' | null;
  failureReasons: string[];
};

export type SmokeScenarioResult = {
  id: string;
  name: string;
  description: string;
  auth: boolean;
  endpoints: string[];
  preflight: Record<string, string>;
  levels: SmokeLevelResult[];
  maxHealthyTargetRps: number | null;
  maxHealthyAchievedRps: number | null;
  failedAt: number | null;
  stopReason: SmokeStopReason;
  reachedMaxLevel: boolean;
  startedAt: string;
  endedAt: string;
  analysis: string[];
  summary: string;
};

export type SmokeMonitorSample = { t: number; rssMb: number; heapMb: number; lagMs: number };

export type SmokeRunConfig = {
  durationMs: number;
  timeoutMs: number;
  drainMs: number;
  maxInFlight: number;
  errorRateThreshold: number;
  minAchievedRatio: number;
};

export type SmokeTestRecord = {
  id: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  state: 'done' | 'stopped' | 'error';
  stateMessage: string | null;
  selectedScenarios: string[];
  levels: number[];
  config: SmokeRunConfig;
  maxHealthyRps: number | null;
  maxHealthyTargetRps: number | null;
  firstFailure: {
    scenarioId: string;
    scenarioName: string;
    targetRps: number;
    achievedRps: number;
    errorRate: number;
    reasons: string[];
  } | null;
  insights: string[];
  resources: {
    startRssMb: number;
    peakRssMb: number;
    growthMb: number;
    peakHeapMb: number;
    avgLoopLagMs: number;
    maxLoopLagMs: number;
    samples: SmokeMonitorSample[];
  } | null;
  scenarios: SmokeScenarioResult[];
};

export type SmokeActiveCurrent = {
  scenarioId: string;
  scenarioName: string;
  scenarioIndex: number;
  scenarioCount: number;
  levelIndex: number;
  targetRps: number;
  startedAt: string;
};

export type SmokeActiveState = {
  runId: string;
  startedAt: string;
  selectedScenarios: string[];
  elapsedMs: number;
  config: SmokeRunConfig;
  current: SmokeActiveCurrent | null;
  state: 'running' | 'done' | 'stopped' | 'error';
  scenarios: SmokeScenarioResult[];
};

export type SmokeState = { active: SmokeActiveState | null; history: SmokeTestRecord[] };

type ChildProgress = {
  runId: string;
  state: 'running' | 'done' | 'stopped' | 'error';
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  current: SmokeActiveCurrent | null;
  scenarios: Array<Omit<SmokeScenarioResult, 'analysis' | 'summary'>>;
  error: string | null;
};

type ActiveRun = {
  runId: string;
  token: string;
  pid: number;
  startedAt: string;
  configFile: string;
  progressFile: string;
  logFile: string;
  selected: string[];
  config: SmokeRunConfig;
  child: Bun.Subprocess | null;
  samples: SmokeMonitorSample[];
  monitorTimer: ReturnType<typeof setInterval> | null;
  monitorLastTick: number;
  finalizing: boolean;
  stopRequested: boolean;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function envNumber(key: string, fallback: number): number {
  const raw = Number(process.env[key]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function buildLevels(): number[] {
  const levels = [10, 100, 500, 1000, 2000, 5000, 10000, 50000, 100000, 500000, 1000000, 2000000];
  const max = Math.max(2_000_000, envNumber('SMOKE_MAX_TARGET_RPS', 100_000_000));
  let last = levels[levels.length - 1]!;
  while (last * 2 <= max) {
    last *= 2;
    levels.push(last);
  }
  return levels;
}

export const SMOKE_LEVELS = buildLevels();

function runConfig(): SmokeRunConfig {
  return {
    durationMs: clamp(envNumber('SMOKE_LEVEL_DURATION_MS', 4000), 1000, 15000),
    timeoutMs: clamp(envNumber('SMOKE_REQUEST_TIMEOUT_MS', 5000), 500, 30000),
    drainMs: 2000,
    maxInFlight: clamp(envNumber('SMOKE_MAX_IN_FLIGHT', 512), 8, 4096),
    errorRateThreshold: 0.05,
    minAchievedRatio: 0.5,
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fmtRps(value: number): string {
  return `${Math.round(value).toLocaleString('en-US')} req/s`;
}

function fmtMs(value: number): string {
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
  return `${Math.round(value)} ms`;
}

function fmtPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function writeJsonAtomic(file: string, data: unknown): void {
  mkdirSync(LOGS_DIR, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, file);
}

function readHistory(): SmokeTestRecord[] {
  try {
    const parsed = JSON.parse(readFileSync(HISTORY_FILE, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as SmokeTestRecord[]) : [];
  } catch {
    return [];
  }
}

function readProgress(file: string): ChildProgress | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as ChildProgress;
  } catch {
    return null;
  }
}

function persistActive(run: ActiveRun): void {
  writeJsonAtomic(ACTIVE_FILE, {
    runId: run.runId,
    token: run.token,
    pid: run.pid,
    startedAt: run.startedAt,
    configFile: run.configFile,
    progressFile: run.progressFile,
    logFile: run.logFile,
    selected: run.selected,
    config: run.config,
  });
}

function removeActiveFile(): void {
  try {
    rmSync(ACTIVE_FILE, { force: true });
  } catch {
    // Best effort.
  }
}

function loadActive(): ActiveRun | null {
  try {
    const data = JSON.parse(readFileSync(ACTIVE_FILE, 'utf8')) as {
      runId?: string;
      token?: string;
      pid?: number;
      startedAt?: string;
      configFile?: string;
      progressFile?: string;
      logFile?: string;
      selected?: string[];
      config?: SmokeRunConfig;
    };
    if (!data.runId || !data.token || !data.pid || !data.startedAt) return null;
    return {
      runId: data.runId,
      token: data.token,
      pid: data.pid,
      startedAt: data.startedAt,
      configFile: data.configFile ?? '',
      progressFile: data.progressFile ?? '',
      logFile: data.logFile ?? '',
      selected: Array.isArray(data.selected) ? data.selected : [],
      config: data.config ?? runConfig(),
      child: null,
      samples: [],
      monitorTimer: null,
      monitorLastTick: 0,
      finalizing: false,
      stopRequested: false,
    };
  } catch {
    return null;
  }
}

let active: ActiveRun | null = loadActive();
let activeToken: string | null = active?.token ?? null;

/** True when a request carries the token of the smoke test that is running now. */
export function isSmokeTestToken(token: string | undefined | null): boolean {
  return Boolean(token && activeToken && token === activeToken);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function startMonitor(run: ActiveRun): void {
  run.monitorLastTick = performance.now();
  run.monitorTimer = setInterval(() => {
    const now = performance.now();
    const lag = Math.max(0, now - run.monitorLastTick - MONITOR_INTERVAL_MS);
    run.monitorLastTick = now;
    const mem = process.memoryUsage();
    run.samples.push({
      t: Date.now(),
      rssMb: round1(mem.rss / 1048576),
      heapMb: round1(mem.heapUsed / 1048576),
      lagMs: round1(lag),
    });
    if (run.samples.length > MAX_MONITOR_SAMPLES) run.samples.shift();
  }, MONITOR_INTERVAL_MS);
  (run.monitorTimer as { unref?: () => void }).unref?.();
}

function stopMonitor(run: ActiveRun): void {
  if (run.monitorTimer) clearInterval(run.monitorTimer);
  run.monitorTimer = null;
}

function summarizeSamples(samples: SmokeMonitorSample[]): SmokeTestRecord['resources'] {
  if (samples.length === 0) return null;
  const startRssMb = samples[0]!.rssMb;
  const peakRssMb = Math.max(...samples.map((sample) => sample.rssMb));
  const peakHeapMb = Math.max(...samples.map((sample) => sample.heapMb));
  const maxLoopLagMs = Math.max(...samples.map((sample) => sample.lagMs));
  const avgLoopLagMs = round1(samples.reduce((sum, sample) => sum + sample.lagMs, 0) / samples.length);
  return {
    startRssMb,
    peakRssMb,
    growthMb: round1(peakRssMb - startRssMb),
    peakHeapMb,
    avgLoopLagMs,
    maxLoopLagMs,
    samples: samples.slice(-400),
  };
}

function topEntries(record: Record<string, number>, limit = 4): Array<[string, number]> {
  return Object.entries(record)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
}

function errorCodeText(level: SmokeLevelResult): string {
  const codes = Object.entries(level.statusCounts)
    .filter(([key]) => {
      const numeric = Number(key);
      return Number.isFinite(numeric) && numeric >= 400;
    })
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([code, count]) => `${code}×${count}`);
  return codes.join(', ');
}

function scenarioSummaryText(scenario: SmokeScenarioResult): string {
  if (scenario.failedAt !== null) {
    const failedLevel = scenario.levels.find((level) => level.failed);
    const reason = failedLevel?.stopReason ?? scenario.stopReason ?? 'errors';
    const healthy =
      scenario.maxHealthyTargetRps !== null
        ? `max healthy ${fmtRps(scenario.maxHealthyTargetRps)}`
        : 'no healthy level';
    return `${healthy} · failed at ${fmtRps(scenario.failedAt)} (${reason})`;
  }
  if (scenario.reachedMaxLevel) {
    return `reached the top target ${fmtRps(scenario.maxHealthyTargetRps ?? 0)} without failing`;
  }
  if (scenario.stopReason === 'stopped') return 'stopped before the ramp finished';
  return 'no levels completed';
}

function analyzeScenario(
  scenario: SmokeScenarioResult,
  config: SmokeRunConfig,
  samples: SmokeMonitorSample[],
): { analysis: string[]; summary: string } {
  const analysis: string[] = [];
  const preflightBad = Object.entries(scenario.preflight).filter(([, status]) => {
    if (status.startsWith('ERR')) return true;
    const code = Number(status);
    return !Number.isFinite(code) || code >= 400;
  });
  const preflightAuth = preflightBad.filter(([, status]) => status === '401' || status === '403');
  if (preflightAuth.length > 0) {
    analysis.push(
      `Authentication failed before the ramp: ${preflightAuth.map(([endpoint, status]) => `GET ${endpoint} → ${status}`).join(', ')}. The admin session cookie was rejected, so authenticated levels are not meaningful.`,
    );
  }
  const preflightOther = preflightBad.filter(([, status]) => status !== '401' && status !== '403');
  if (preflightOther.length > 0) {
    analysis.push(
      `Preflight problems: ${preflightOther.map(([endpoint, status]) => `GET ${endpoint} → ${status}`).join(', ')}.`,
    );
  }

  const baseLevel = scenario.levels[0];
  const failedLevel = scenario.levels.find((level) => level.failed);
  if (scenario.levels.length === 0) {
    analysis.push('No levels were completed (the test stopped before this scenario ran).');
    return { analysis, summary: scenarioSummaryText(scenario) };
  }

  if (failedLevel) {
    analysis.push(
      `Failed at target ${fmtRps(failedLevel.targetRps)}: completed ${fmtRps(failedLevel.achievedRps)} with ${fmtRps(failedLevel.completed)} requests, error rate ${fmtPct(failedLevel.errorRate)} (${failedLevel.errors} errors, ${failedLevel.sampleErrors.length > 0 ? 'samples below' : 'no error samples'}).`,
    );
    if (failedLevel.missed > 0) {
      analysis.push(
        `${failedLevel.missed.toLocaleString('en-US')} scheduled requests were never sent because all ${config.maxInFlight} in-flight slots were busy — the test client could not reach the target pace.`,
      );
    }
    const kindText = topEntries(failedLevel.errorKinds)
      .map(([kind, count]) => `${kind}: ${count}`)
      .join(', ');
    const codeText = errorCodeText(failedLevel);
    if (kindText || codeText) {
      analysis.push(`Failure breakdown — kinds: ${kindText || 'none'}; status codes: ${codeText || 'none'}.`);
    }
    for (const reason of failedLevel.failureReasons) analysis.push(`Level failure rule: ${reason}.`);

    analysis.push(
      `Latency at failure: p50 ${fmtMs(failedLevel.latency.p50)}, p95 ${fmtMs(failedLevel.latency.p95)}, p99 ${fmtMs(failedLevel.latency.p99)}, max ${fmtMs(failedLevel.latency.max)} (avg ${fmtMs(failedLevel.latency.avg)}).`,
    );
    if (baseLevel && failedLevel !== baseLevel && baseLevel.latency.p99 > 0) {
      const growth = failedLevel.latency.p99 / baseLevel.latency.p99;
      if (growth >= 1.5) {
        analysis.push(
          `p99 latency grew ${growth.toFixed(1)}× from ${fmtMs(baseLevel.latency.p99)} at ${fmtRps(baseLevel.targetRps)} to ${fmtMs(failedLevel.latency.p99)} at ${fmtRps(failedLevel.targetRps)}.`,
        );
      }
    }

    const sortedByP99 = [...failedLevel.endpoints].sort((a, b) => b.latency.p99 - a.latency.p99);
    const slowest = sortedByP99[0];
    if (slowest) {
      analysis.push(
        `Slowest endpoint at failure: GET ${slowest.path} (p99 ${fmtMs(slowest.latency.p99)}, ${fmtRps(slowest.achievedRps)}, ${slowest.errors} errors).`,
      );
    }
    const mostErrors = [...failedLevel.endpoints].sort((a, b) => b.errors - a.errors)[0];
    if (mostErrors && mostErrors.errors > 0) {
      analysis.push(
        `Most errors: GET ${mostErrors.path} (${mostErrors.errors} of ${mostErrors.completed} requests failed; kinds ${topEntries(mostErrors.errorKinds).map(([k, n]) => `${k}:${n}`).join(', ') || 'n/a'}).`,
      );
    }

    const kinds = failedLevel.errorKinds;
    if (kinds.timeout) {
      analysis.push(
        `Timeouts (${kinds.timeout}): requests did not finish within ${config.timeoutMs} ms. A slow handler or a downstream call (for example a node daemon check) blocks the API under load.`,
      );
    }
    if (kinds.server_5xx) {
      analysis.push(
        `Server errors (${kinds.server_5xx}): the API returned 5xx responses, so a handler threw or a dependency failed. Check logs/api.log for the matching stack trace.`,
      );
    }
    if (kinds.rate_limit_429) {
      analysis.push(
        `Rate limit responses (${kinds.rate_limit_429}): 429 was returned. Smoke traffic bypasses the global 1000 req/min per-IP limiter, so a route-level limiter (for example the auth limiter) or a proxy rejected the requests.`,
      );
    }
    if (kinds.client_4xx) {
      analysis.push(
        `Client errors (${kinds.client_4xx}): 4xx responses appeared under load (${codeText}). This can be an expired session cookie (401/403) or an endpoint path that does not exist (404).`,
      );
    }
    if (kinds.network) {
      analysis.push(
        `Network failures (${kinds.network}): connections failed or reset (fetch failed / ECONNRESET / ECONNREFUSED). This points to socket or file-descriptor exhaustion, OS backlog limits, or the API restarting under load.`,
      );
    }
    if (
      failedLevel.stopReason === 'capacity' &&
      (kinds.timeout ?? 0) === 0 &&
      (kinds.server_5xx ?? 0) === 0
    ) {
      analysis.push(
        `The API did not return errors, but the level could not reach its target pace (${fmtRps(failedLevel.achievedRps)} of ${fmtRps(failedLevel.targetRps)}). This is a throughput ceiling from CPU saturation or from the smoke-test client itself; the slowest endpoint and p99 latency show where the time went.`,
      );
    }
    if (failedLevel.sampleErrors.length > 0) {
      analysis.push(`Sample failures: ${failedLevel.sampleErrors.slice(0, 3).join(' | ')}`);
    }

    if (scenario.maxHealthyTargetRps !== null) {
      analysis.push(
        `Highest healthy level: target ${fmtRps(scenario.maxHealthyTargetRps)}, achieved ${fmtRps(scenario.maxHealthyAchievedRps ?? 0)}.`,
      );
    } else {
      analysis.push('No level passed the health thresholds.');
    }
  } else if (scenario.reachedMaxLevel) {
    const last = scenario.levels[scenario.levels.length - 1]!;
    analysis.push(
      `Reached the highest configured target (${fmtRps(last.targetRps)}) without crossing the failure thresholds; achieved ${fmtRps(last.achievedRps)} with ${fmtPct(last.errorRate)} errors and p99 ${fmtMs(last.latency.p99)}.`,
    );
  } else {
    analysis.push('The ramp stopped before any failure threshold was crossed.');
  }

  // API event-loop lag during this scenario (if monitor samples are available).
  if (samples.length > 0) {
    const startMs = Date.parse(scenario.startedAt);
    const endMs = Date.parse(scenario.endedAt || new Date().toISOString());
    const inScenario = samples.filter((sample) => sample.t >= startMs && sample.t <= endMs);
    if (inScenario.length > 0) {
      const peakLag = Math.max(...inScenario.map((sample) => sample.lagMs));
      if (peakLag > 50) {
        analysis.push(`API event-loop lag peaked at ${fmtMs(peakLag)} during this scenario.`);
      }
    }
  }

  return { analysis, summary: scenarioSummaryText(scenario) };
}

function analyzeRun(args: {
  runId: string;
  startedAt: string;
  finishedAt: string;
  state: SmokeTestRecord['state'];
  stateMessage: string | null;
  selected: string[];
  levels: number[];
  config: SmokeRunConfig;
  progress: ChildProgress | null;
  resources: SmokeTestRecord['resources'];
}): SmokeTestRecord {
  const { runId, startedAt, finishedAt, state, stateMessage, selected, levels, config, progress, resources } = args;
  const rawScenarios = progress?.scenarios ?? [];
  const scenarios: SmokeScenarioResult[] = rawScenarios.map((scenario) => {
    const base: SmokeScenarioResult = { ...scenario, analysis: [], summary: '' };
    const analyzed = analyzeScenario(base, config, resources?.samples ?? []);
    return { ...base, ...analyzed };
  });

  const finishedMs = Date.parse(finishedAt);
  const startedMs = Date.parse(startedAt);
  const durationMs = Number.isFinite(finishedMs) && Number.isFinite(startedMs) ? Math.max(0, finishedMs - startedMs) : 0;

  let maxHealthyRps: number | null = null;
  let maxHealthyTargetRps: number | null = null;
  let firstFailure: SmokeTestRecord['firstFailure'] = null;
  for (const scenario of scenarios) {
    if (scenario.maxHealthyAchievedRps !== null && (maxHealthyRps === null || scenario.maxHealthyAchievedRps > maxHealthyRps)) {
      maxHealthyRps = scenario.maxHealthyAchievedRps;
    }
    if (scenario.maxHealthyTargetRps !== null && (maxHealthyTargetRps === null || scenario.maxHealthyTargetRps > maxHealthyTargetRps)) {
      maxHealthyTargetRps = scenario.maxHealthyTargetRps;
    }
    if (!firstFailure && scenario.failedAt !== null) {
      const failedLevel = scenario.levels.find((level) => level.failed);
      firstFailure = {
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        targetRps: scenario.failedAt,
        achievedRps: failedLevel?.achievedRps ?? 0,
        errorRate: failedLevel?.errorRate ?? 0,
        reasons: failedLevel?.failureReasons ?? [],
      };
    }
  }

  const insights: string[] = [];
  insights.push(
    'Smoke requests carry an internal token that bypasses the global per-IP rate limiter (1000 req/min) so the ramp measures handler capacity; route-level limiters (for example auth) and reverse proxies still apply.',
  );
  insights.push(
    `Ramp levels: ${levels.map((level) => (level >= 1_000_000 ? `${level / 1_000_000}M` : level >= 1000 ? `${level / 1000}k` : String(level))).join(' → ')} req/s target, ${config.durationMs / 1000}s per level, until a level fails (5% errors, under 50% of target, or p99 over ${config.timeoutMs} ms).`,
  );
  if (state === 'stopped') insights.push(stateMessage ?? 'The smoke test was stopped before it finished.');
  if (state === 'error') insights.push(stateMessage ?? 'The smoke test process failed before it finished.');
  if (progress?.error) insights.push(`Load generator error: ${progress.error.split('\n')[0]}`);

  if (scenarios.length === 0) {
    insights.push('No scenario results were recorded.');
  } else {
    const failedScenarios = scenarios.filter((scenario) => scenario.failedAt !== null);
    if (failedScenarios.length > 0) {
      const lines = failedScenarios.map((scenario) => {
        const failedLevel = scenario.levels.find((level) => level.failed);
        const kind = failedLevel ? topEntries(failedLevel.errorKinds, 2).map(([k, n]) => `${k} ${n}`).join(', ') : '';
        return `${scenario.name}: failed at ${fmtRps(scenario.failedAt!)} (achieved ${fmtRps(failedLevel?.achievedRps ?? 0)}, ${fmtPct(failedLevel?.errorRate ?? 0)} errors${kind ? `, ${kind}` : ''})`;
      });
      insights.push(`First failure per scenario — ${lines.join('; ')}.`);
    }
    const healthyScenarios = scenarios.filter((scenario) => scenario.maxHealthyAchievedRps !== null);
    if (healthyScenarios.length > 0) {
      const best = [...healthyScenarios].sort((a, b) => (b.maxHealthyAchievedRps ?? 0) - (a.maxHealthyAchievedRps ?? 0))[0]!;
      insights.push(
        `Highest healthy throughput: ${best.name} at ${fmtRps(best.maxHealthyAchievedRps ?? 0)} (target ${fmtRps(best.maxHealthyTargetRps ?? 0)}).`,
      );
      const weakest = [...healthyScenarios].sort((a, b) => (a.maxHealthyTargetRps ?? 0) - (b.maxHealthyTargetRps ?? 0))[0]!;
      if (weakest.id !== best.id) {
        insights.push(
          `Weakest healthy level: ${weakest.name} at target ${fmtRps(weakest.maxHealthyTargetRps ?? 0)} (achieved ${fmtRps(weakest.maxHealthyAchievedRps ?? 0)}).`,
        );
      }
    }
    const reachedTop = scenarios.filter((scenario) => scenario.reachedMaxLevel);
    if (reachedTop.length > 0) {
      insights.push(
        `Reached the top configured target without failing: ${reachedTop.map((scenario) => scenario.name).join(', ')}.`,
      );
    }
    // Slowest endpoint across the last measured level of each scenario.
    const lastLevels = scenarios
      .map((scenario) => scenario.levels[scenario.levels.length - 1])
      .filter((level): level is SmokeLevelResult => Boolean(level));
    const slowestEndpoints = lastLevels
      .flatMap((level) => level.endpoints)
      .sort((a, b) => b.latency.p99 - a.latency.p99)[0];
    if (slowestEndpoints) {
      insights.push(
        `Slowest endpoint overall: GET ${slowestEndpoints.path} (p99 ${fmtMs(slowestEndpoints.latency.p99)} at its busiest level).`,
      );
    }
  }

  if (resources) {
    insights.push(
      `API resources: RSS ${resources.startRssMb} MB → peak ${resources.peakRssMb} MB (growth ${resources.growthMb} MB), heap peak ${resources.peakHeapMb} MB. Event-loop lag avg ${fmtMs(resources.avgLoopLagMs)}, max ${fmtMs(resources.maxLoopLagMs)} over ${resources.samples.length} samples.`,
    );
    if (resources.maxLoopLagMs >= 100) {
      insights.push(
        'The API event loop lagged heavily, so requests queued in the process itself; this is the main saturation signal behind the failures.',
      );
    }
    if (resources.growthMb >= 150) {
      insights.push(
        `API memory grew by ${Math.round(resources.growthMb)} MB during the run — check for request queues, buffered bodies or slow handlers holding memory.`,
      );
    }
    // Correlate peak lag with the scenario/level running at that moment.
    const peakSample = [...resources.samples].sort((a, b) => b.lagMs - a.lagMs)[0];
    if (peakSample && peakSample.lagMs > 20) {
      outer: for (const scenario of scenarios) {
        for (const level of scenario.levels) {
          if (peakSample.t >= Date.parse(level.startedAt) && peakSample.t <= Date.parse(level.endedAt)) {
            insights.push(
              `Peak event-loop lag (${fmtMs(peakSample.lagMs)}) happened during ${scenario.name} at target ${fmtRps(level.targetRps)}.`,
            );
            break outer;
          }
        }
      }
    }
  } else {
    insights.push('API resource samples were not available for this run.');
  }

  return {
    id: runId,
    startedAt,
    finishedAt,
    durationMs,
    state,
    stateMessage,
    selectedScenarios: selected,
    levels,
    config,
    maxHealthyRps,
    maxHealthyTargetRps,
    firstFailure,
    insights,
    resources,
    scenarios,
  };
}

function appendHistory(record: SmokeTestRecord): void {
  const history = [record, ...readHistory().filter((entry) => entry.id !== record.id)].slice(0, MAX_HISTORY);
  writeJsonAtomic(HISTORY_FILE, history);
}

async function settleActive(): Promise<void> {
  const run = active;
  if (!run || run.finalizing) return;
  let exitCode: number | undefined;
  if (run.child) {
    if (run.child.exitCode === null) return;
    exitCode = run.child.exitCode;
  } else {
    const progress = run.progressFile ? readProgress(run.progressFile) : null;
    const finished = progress && progress.state !== 'running';
    if (!finished && isAlive(run.pid)) return;
  }
  await finalizeRun(run, exitCode);
}

async function finalizeRun(run: ActiveRun, exitCode?: number): Promise<void> {
  if (run.finalizing) return;
  run.finalizing = true;
  try {
    stopMonitor(run);
    const progress = run.progressFile ? readProgress(run.progressFile) : null;
    const finishedAt = new Date().toISOString();
    let state: SmokeTestRecord['state'] = 'done';
    let stateMessage: string | null = null;

    if (!progress) {
      state = 'error';
      stateMessage = `The load generator exited with code ${exitCode ?? 'unknown'} before writing results.`;
    } else if (progress.state === 'stopped') {
      state = 'stopped';
      stateMessage = 'The smoke test was stopped before all levels finished.';
    } else if (progress.state === 'error') {
      state = 'error';
      stateMessage = progress.error ? progress.error.split('\n')[0]! : 'The load generator failed.';
    } else if (progress.state === 'running' || run.stopRequested) {
      state = 'stopped';
      stateMessage = run.stopRequested
        ? 'Stopped by an admin.'
        : exitCode !== undefined && exitCode !== 0
          ? `The load generator exited with code ${exitCode}.`
          : 'The smoke test stopped before it finished.';
    } else if (exitCode !== undefined && exitCode !== 0) {
      state = 'error';
      stateMessage = `The load generator exited with code ${exitCode}.`;
    }

    const resources = summarizeSamples(run.samples);
    const record = analyzeRun({
      runId: run.runId,
      startedAt: run.startedAt,
      finishedAt,
      state,
      stateMessage,
      selected: run.selected,
      levels: SMOKE_LEVELS,
      config: run.config,
      progress,
      resources,
    });
    appendHistory(record);
    for (const file of [run.progressFile, run.configFile]) {
      if (!file) continue;
      try {
        rmSync(file, { force: true });
      } catch {
        // Best effort.
      }
    }
  } catch (error) {
    logger.warn('Could not finalize smoke test record', error);
  } finally {
    if (active === run) {
      active = null;
      activeToken = null;
    }
    removeActiveFile();
    run.finalizing = false;
  }
}

/** Starts a smoke test run. Returns at once; progress is visible through getSmokeState. */
export async function startSmokeTest(options: {
  scenarioIds?: string[];
  cookie?: string | null;
}): Promise<{ started: boolean; runId: string; selected: string[] }> {
  await settleActive();
  if (active) {
    throw new AppError(409, 'SMOKE_TEST_RUNNING', 'A smoke test is already running. Stop it or wait for it to finish.');
  }
  if (!existsSync(SCRIPT_FILE)) {
    throw new AppError(500, 'SMOKE_SCRIPT_MISSING', 'The smoke test script (scripts/smoke-test.ts) is missing on this panel.');
  }
  const requested = new Set(options.scenarioIds ?? []);
  const selected = requested.size > 0 ? SMOKE_SCENARIOS.filter((scenario) => requested.has(scenario.id)) : SMOKE_SCENARIOS;
  if (selected.length === 0) {
    throw new AppError(400, 'SMOKE_SCENARIO_UNKNOWN', 'Pick at least one valid smoke test scenario.');
  }

  const config = runConfig();
  const runId = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}`;
  const token = crypto.randomUUID().replace(/-/g, '');
  const progressFile = path.join(LOGS_DIR, `smoke-${runId}.progress.json`);
  const configFile = path.join(LOGS_DIR, `smoke-${runId}.config.json`);
  const logFile = path.join(LOGS_DIR, `smoke-${runId}.log`);
  mkdirSync(LOGS_DIR, { recursive: true });

  const childConfig = {
    runId,
    baseUrl: `http://127.0.0.1:${env.port}`,
    cookie: options.cookie ?? null,
    token,
    progressFile,
    scenarios: selected,
    levels: SMOKE_LEVELS,
    ...config,
  };
  writeFileSync(configFile, JSON.stringify(childConfig, null, 2));

  const logFd = openSync(logFile, 'a');
  let child: Bun.Subprocess;
  try {
    child = Bun.spawn([process.execPath, SCRIPT_FILE, configFile], {
      cwd: ROOT,
      stdin: 'ignore',
      stdout: logFd,
      stderr: logFd,
      env: { ...process.env },
    });
  } finally {
    closeSync(logFd);
  }

  const startedAt = new Date().toISOString();
  const run: ActiveRun = {
    runId,
    token,
    pid: child.pid,
    startedAt,
    configFile,
    progressFile,
    logFile,
    selected: selected.map((scenario) => scenario.id),
    config,
    child,
    samples: [],
    monitorTimer: null,
    monitorLastTick: 0,
    finalizing: false,
    stopRequested: false,
  };
  active = run;
  activeToken = token;
  persistActive(run);
  startMonitor(run);

  void child.exited
    .then((code) => finalizeRun(run, code))
    .catch((error) => logger.warn('Smoke test process ended with an error', error));

  logger.info(`Smoke test started: run ${runId} (${selected.map((scenario) => scenario.id).join(', ')})`);
  return { started: true, runId, selected: run.selected };
}

/** Stops the running smoke test and saves its partial results as a record. */
export async function stopSmokeTest(): Promise<{ stopped: boolean; runId: string }> {
  await settleActive();
  const run = active;
  if (!run) throw new AppError(400, 'NO_SMOKE_TEST', 'No smoke test is running.');
  run.stopRequested = true;
  try {
    if (run.child) run.child.kill('SIGTERM');
    else process.kill(run.pid, 'SIGTERM');
  } catch {
    // Already stopped.
  }
  const deadline = Date.now() + 1200;
  while (Date.now() < deadline) {
    if (run.child) {
      if (run.child.exitCode !== null) break;
    } else if (!isAlive(run.pid)) {
      break;
    }
    await sleep(50);
  }
  if (run.child && run.child.exitCode === null) {
    try {
      run.child.kill('SIGKILL');
    } catch {
      // Already stopped.
    }
  } else if (!run.child && isAlive(run.pid)) {
    try {
      process.kill(run.pid, 'SIGKILL');
    } catch {
      // Already stopped.
    }
  }
  // Wait briefly for the process-exit handler to finalize, then finalize here.
  await sleep(50);
  if (active === run) await finalizeRun(run);
  return { stopped: true, runId: run.runId };
}

/** Current active run progress plus saved smoke test records. */
export async function getSmokeState(): Promise<SmokeState> {
  await settleActive();
  const history = readHistory();
  if (!active) return { active: null, history };
  const progress = active.progressFile ? readProgress(active.progressFile) : null;
  const scenarios: SmokeScenarioResult[] = (progress?.scenarios ?? []).map((scenario) => ({
    ...scenario,
    analysis: [],
    summary: scenarioSummaryText({ ...scenario, analysis: [], summary: '' }),
  }));
  return {
    active: {
      runId: active.runId,
      startedAt: active.startedAt,
      selectedScenarios: active.selected,
      elapsedMs: Math.max(0, Date.now() - Date.parse(active.startedAt)),
      config: active.config,
      current: progress?.current ?? null,
      state: progress?.state ?? 'running',
      scenarios,
    },
    history,
  };
}
