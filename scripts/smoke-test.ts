/**
 * Smoke test load generator (child process).
 *
 * Started by api/src/modules/analytics/smoke.service.ts with a JSON config
 * file. It ramps target request rates per scenario and stops a scenario at
 * the first failing level. Progress is written to the configured progress
 * file after every level so the API can show live status and save a record.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

type ScenarioDef = { id: string; name: string; description: string; auth: boolean; endpoints: string[] };

type Config = {
  runId: string;
  baseUrl: string;
  cookie: string | null;
  token: string;
  progressFile: string;
  scenarios: ScenarioDef[];
  levels: number[];
  durationMs: number;
  timeoutMs: number;
  drainMs: number;
  maxInFlight: number;
  errorRateThreshold: number;
  minAchievedRatio: number;
};

type LatencySummary = { avg: number; p50: number; p95: number; p99: number; max: number; count: number };

type EndpointResult = {
  path: string;
  requests: number;
  completed: number;
  success: number;
  errors: number;
  achievedRps: number;
  statusCounts: Record<string, number>;
  errorKinds: Record<string, number>;
  latency: LatencySummary;
};

type LevelResult = {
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
  latency: LatencySummary;
  endpoints: EndpointResult[];
  sampleErrors: string[];
  failed: boolean;
  stopReason: 'errors' | 'capacity' | 'latency' | null;
  failureReasons: string[];
};

type ScenarioResult = {
  id: string;
  name: string;
  description: string;
  auth: boolean;
  endpoints: string[];
  preflight: Record<string, string>;
  levels: LevelResult[];
  maxHealthyTargetRps: number | null;
  maxHealthyAchievedRps: number | null;
  failedAt: number | null;
  stopReason: 'errors' | 'capacity' | 'latency' | 'max-level' | 'stopped' | null;
  reachedMaxLevel: boolean;
  startedAt: string;
  endedAt: string;
};

type Progress = {
  runId: string;
  state: 'running' | 'done' | 'stopped' | 'error';
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  current: {
    scenarioId: string;
    scenarioName: string;
    scenarioIndex: number;
    scenarioCount: number;
    levelIndex: number;
    targetRps: number;
    startedAt: string;
  } | null;
  scenarios: ScenarioResult[];
  error: string | null;
};

const config = JSON.parse(readFileSync(process.argv[2] ?? '', 'utf8')) as Config;

const BOUNDS = [
  0.5, 1, 2, 3, 4, 5, 7, 10, 15, 20, 30, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 3000,
  5000, 7500, 10000, 15000, 30000, 60000,
];

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class Histogram {
  private counts: number[] = new Array(BOUNDS.length + 1).fill(0);
  private count = 0;
  private sum = 0;
  private max = 0;

  record(ms: number): void {
    const value = Math.max(0, ms);
    let index = 0;
    while (index < BOUNDS.length && value > BOUNDS[index]!) index += 1;
    this.counts[index] = (this.counts[index] ?? 0) + 1;
    this.count += 1;
    this.sum += value;
    if (value > this.max) this.max = value;
  }

  summary(): LatencySummary {
    const percentile = (p: number): number => {
      if (this.count === 0) return 0;
      const target = Math.ceil(this.count * p);
      let acc = 0;
      for (let i = 0; i < this.counts.length; i += 1) {
        acc += this.counts[i] ?? 0;
        if (acc >= target) return i < BOUNDS.length ? BOUNDS[i]! : round2(this.max);
      }
      return round2(this.max);
    };
    return {
      avg: this.count ? round2(this.sum / this.count) : 0,
      p50: percentile(0.5),
      p95: percentile(0.95),
      p99: percentile(0.99),
      max: round2(this.max),
      count: this.count,
    };
  }
}

type EndpointStats = {
  requests: number;
  completed: number;
  success: number;
  errors: number;
  statusCounts: Record<string, number>;
  errorKinds: Record<string, number>;
  hist: Histogram;
};

function newEndpointStats(): EndpointStats {
  return { requests: 0, completed: 0, success: 0, errors: 0, statusCounts: {}, errorKinds: {}, hist: new Histogram() };
}

function bump(record: Record<string, number>, key: string, by = 1): void {
  record[key] = (record[key] ?? 0) + by;
}

let stopRequested = false;
process.on('SIGTERM', () => {
  stopRequested = true;
});
process.on('SIGINT', () => {
  stopRequested = true;
});

const progress: Progress = {
  runId: config.runId,
  state: 'running',
  startedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  finishedAt: null,
  current: null,
  scenarios: [],
  error: null,
};

function writeProgress(): void {
  progress.updatedAt = new Date().toISOString();
  const tmp = `${config.progressFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(progress));
  renameSync(tmp, config.progressFile);
}

function headersFor(auth: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    'x-airlink-smoke': config.token,
    accept: 'application/json, text/plain, */*',
  };
  if (auth && config.cookie) headers.cookie = config.cookie;
  return headers;
}

async function preflight(scenario: ScenarioDef): Promise<Record<string, string>> {
  const results: Record<string, string> = {};
  for (const endpointPath of scenario.endpoints) {
    try {
      const res = await fetch(config.baseUrl + endpointPath, {
        method: 'GET',
        headers: headersFor(scenario.auth),
        signal: AbortSignal.timeout(10_000),
      });
      await res.text();
      results[endpointPath] = String(res.status);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results[endpointPath] = `ERR: ${message.slice(0, 100)}`;
    }
  }
  return results;
}

async function runLevel(scenario: ScenarioDef, targetRps: number): Promise<LevelResult> {
  const endpoints = scenario.endpoints;
  const stats = endpoints.map(() => newEndpointStats());
  const overallHist = new Histogram();
  const statusCounts: Record<string, number> = {};
  const errorKinds: Record<string, number> = {};
  const sampleErrors = new Set<string>();
  const controllers = new Set<AbortController>();

  let launched = 0;
  let completed = 0;
  let success = 0;
  let errors = 0;
  let missed = 0;
  let inFlight = 0;
  let drainAborted = false;

  const startedAt = new Date();
  const startPerf = performance.now();
  const windowEnd = startPerf + config.durationMs;

  const launch = (index: number): void => {
    const endpointPath = endpoints[index]!;
    const stat = stats[index]!;
    const controller = new AbortController();
    controllers.add(controller);
    inFlight += 1;
    launched += 1;
    stat.requests += 1;
    const reqStart = performance.now();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort();
      } catch {
        // Already finished.
      }
    }, config.timeoutMs);

    void (async () => {
      let kind: string | null = null;
      let status = 0;
      let sample: string | null = null;
      try {
        const res = await fetch(config.baseUrl + endpointPath, {
          method: 'GET',
          headers: headersFor(scenario.auth),
          signal: controller.signal,
        });
        status = res.status;
        const bodyText = await res.text();
        if (status >= 200 && status < 400) {
          success += 1;
        } else {
          errors += 1;
          kind = status === 429 ? 'rate_limit_429' : status >= 500 ? 'server_5xx' : 'client_4xx';
          if (sampleErrors.size < 8) {
            sample = `HTTP ${status} ${endpointPath}: ${bodyText.replace(/\s+/g, ' ').slice(0, 180)}`;
          }
        }
      } catch (error) {
        errors += 1;
        kind = timedOut || drainAborted ? 'timeout' : 'network';
        const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        if (sampleErrors.size < 8) sample = `${kind} ${endpointPath}: ${message.slice(0, 180)}`;
      } finally {
        clearTimeout(timer);
        controllers.delete(controller);
        inFlight -= 1;
        completed += 1;
        const latency = performance.now() - reqStart;
        overallHist.record(latency);
        stat.hist.record(latency);
        stat.completed += 1;
        if (kind) {
          stat.errors += 1;
          bump(stat.errorKinds, kind);
          bump(errorKinds, kind);
        } else {
          stat.success += 1;
        }
        const label = status > 0 ? String(status) : kind === 'timeout' ? 'timeout' : 'network_error';
        bump(stat.statusCounts, label);
        bump(statusCounts, label);
        if (sample) sampleErrors.add(sample);
      }
    })();
  };

  let seq = 0;
  let scheduled = 0;
  while (performance.now() < windowEnd && !stopRequested) {
    const now = performance.now();
    const due = Math.floor((targetRps * (now - startPerf)) / 1000) - scheduled;
    if (due > 0) {
      const canSend = Math.min(due, config.maxInFlight - inFlight);
      scheduled += due;
      if (canSend > 0) {
        missed += due - canSend;
        for (let i = 0; i < canSend; i += 1) {
          launch(seq % endpoints.length);
          seq += 1;
        }
      } else {
        missed += due;
      }
    }
    await sleep(1);
  }

  // Let requests already in flight finish, then abort the rest as timeouts.
  const drainUntil = performance.now() + config.drainMs;
  while (inFlight > 0 && performance.now() < drainUntil) await sleep(10);
  if (inFlight > 0) {
    drainAborted = true;
    for (const controller of controllers) {
      try {
        controller.abort();
      } catch {
        // Already finished.
      }
    }
    const abortDeadline = performance.now() + 600;
    while (inFlight > 0 && performance.now() < abortDeadline) await sleep(5);
    if (inFlight > 0) {
      const stuck = inFlight;
      inFlight = 0;
      completed += stuck;
      errors += stuck;
      bump(errorKinds, 'timeout', stuck);
    }
  }

  const endedAt = new Date();
  const elapsedSec = Math.max(0.001, (performance.now() - startPerf) / 1000);
  const achievedRps = round1(completed / elapsedSec);
  const errorRate = completed > 0 ? errors / completed : 1;
  const latency = overallHist.summary();
  const endpointResults: EndpointResult[] = endpoints.map((endpointPath, index) => {
    const stat = stats[index]!;
    return {
      path: endpointPath,
      requests: stat.requests,
      completed: stat.completed,
      success: stat.success,
      errors: stat.errors,
      achievedRps: round1(stat.completed / elapsedSec),
      statusCounts: stat.statusCounts,
      errorKinds: stat.errorKinds,
      latency: stat.hist.summary(),
    };
  });

  const failureReasons: string[] = [];
  let stopReason: LevelResult['stopReason'] = null;
  if (completed === 0) {
    failureReasons.push('no requests completed');
    stopReason = 'capacity';
  }
  if (completed > 0 && errorRate >= config.errorRateThreshold) {
    failureReasons.push(
      `error rate ${(errorRate * 100).toFixed(1)}% is at or above ${(config.errorRateThreshold * 100).toFixed(0)}%`,
    );
    stopReason = 'errors';
  }
  if (targetRps > 0 && achievedRps < targetRps * config.minAchievedRatio) {
    failureReasons.push(
      `achieved ${achievedRps} req/s is below ${Math.round(config.minAchievedRatio * 100)}% of the target ${targetRps} req/s`,
    );
    if (!stopReason) stopReason = 'capacity';
  }
  if (latency.p99 > config.timeoutMs) {
    failureReasons.push(`p99 latency ${latency.p99} ms exceeded the ${config.timeoutMs} ms timeout`);
    if (!stopReason) stopReason = 'latency';
  }

  return {
    targetRps,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationMs: config.durationMs,
    launched,
    completed,
    success,
    errors,
    missed,
    errorRate: round2(errorRate * 1000) / 1000,
    achievedRps,
    statusCounts,
    errorKinds,
    latency,
    endpoints: endpointResults,
    sampleErrors: [...sampleErrors],
    failed: failureReasons.length > 0,
    stopReason,
    failureReasons,
  };
}

async function main(): Promise<void> {
  writeProgress();
  for (let scenarioIndex = 0; scenarioIndex < config.scenarios.length; scenarioIndex += 1) {
    if (stopRequested) break;
    const scenario = config.scenarios[scenarioIndex]!;
    const scenarioResult: ScenarioResult = {
      id: scenario.id,
      name: scenario.name,
      description: scenario.description,
      auth: scenario.auth,
      endpoints: [...scenario.endpoints],
      preflight: {},
      levels: [],
      maxHealthyTargetRps: null,
      maxHealthyAchievedRps: null,
      failedAt: null,
      stopReason: null,
      reachedMaxLevel: false,
      startedAt: new Date().toISOString(),
      endedAt: '',
    };
    progress.scenarios.push(scenarioResult);
    progress.current = {
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      scenarioIndex,
      scenarioCount: config.scenarios.length,
      levelIndex: 0,
      targetRps: config.levels[0] ?? 0,
      startedAt: new Date().toISOString(),
    };
    writeProgress();

    scenarioResult.preflight = await preflight(scenario);
    writeProgress();

    for (let levelIndex = 0; levelIndex < config.levels.length; levelIndex += 1) {
      if (stopRequested) break;
      const targetRps = config.levels[levelIndex]!;
      progress.current = {
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        scenarioIndex,
        scenarioCount: config.scenarios.length,
        levelIndex,
        targetRps,
        startedAt: new Date().toISOString(),
      };
      writeProgress();

      const level = await runLevel(scenario, targetRps);
      scenarioResult.levels.push(level);
      if (level.failed) {
        scenarioResult.failedAt = targetRps;
        scenarioResult.stopReason = level.stopReason ?? 'errors';
        scenarioResult.endedAt = new Date().toISOString();
        progress.current = null;
        writeProgress();
        break;
      }
      scenarioResult.maxHealthyTargetRps = targetRps;
      scenarioResult.maxHealthyAchievedRps = Math.max(scenarioResult.maxHealthyAchievedRps ?? 0, level.achievedRps);
      if (levelIndex === config.levels.length - 1) {
        scenarioResult.reachedMaxLevel = true;
        scenarioResult.stopReason = 'max-level';
      }
      writeProgress();
    }

    if (stopRequested && scenarioResult.stopReason === null) scenarioResult.stopReason = 'stopped';
    if (!scenarioResult.endedAt) scenarioResult.endedAt = new Date().toISOString();
    progress.current = null;
    writeProgress();
    if (stopRequested) break;
  }

  progress.state = stopRequested ? 'stopped' : 'done';
  progress.finishedAt = new Date().toISOString();
  progress.current = null;
  writeProgress();
}

main().catch((error: unknown) => {
  progress.state = 'error';
  progress.error = error instanceof Error ? error.stack ?? error.message : String(error);
  progress.finishedAt = new Date().toISOString();
  progress.current = null;
  try {
    writeProgress();
  } catch {
    // Nothing else to do.
  }
  process.exit(1);
});
