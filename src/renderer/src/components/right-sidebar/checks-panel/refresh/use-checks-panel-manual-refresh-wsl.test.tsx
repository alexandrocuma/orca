// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getGitHubPRCacheKey } from '../../../../../../shared/github/cache/github-cache-key'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import { useChecksPanelManualRefresh } from './use-checks-panel-manual-refresh'
import type { ChecksPanelManualRefreshInput } from './manual-refresh-dependencies'

const ENV_ID = 'wsl-env'
const REPO = {
  id: 'repo-wsl',
  path: '/home/user/repo',
  kind: 'git',
  connectionId: null,
  executionHostId: `runtime:${ENV_ID}`
}
const BRANCH = 'feature'
const PR: PRInfo = {
  number: 7,
  title: 'Fixture PR',
  state: 'open',
  url: 'https://github.com/o/r/pull/7',
  checksStatus: 'success',
  updatedAt: '2026-12-17T00:00:00Z',
  mergeable: 'UNKNOWN',
  headSha: 'abc'
}

const FIXED_CHECKED_AT_MS = 1_700_000_000_000
let runtimeSequence = 0

afterEach(() => {
  runtimeSequence = 0
  vi.unstubAllGlobals()
  clearRuntimeCompatibilityCache(ENV_ID)
  useAppStore.getState().clearRuntimeEnvironmentStatus(ENV_ID)
  useAppStore.setState({
    repos: [],
    runtimeEnvironments: [],
    wslHostStatuses: {},
    prCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })
})

function recordRuntime(runtimeId: string) {
  runtimeSequence += 1
  const checkedAt = FIXED_CHECKED_AT_MS + runtimeSequence
  const status = {
    runtimeId,
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    rendererGraphEpoch: 1,
    graphStatus: 'ready' as const,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0
  }
  useAppStore.getState().setRuntimeEnvironmentStatus(ENV_ID, {
    status,
    checkedAt,
    snapshot: {
      environmentId: ENV_ID,
      pairingRevision: 1,
      sequence: runtimeSequence,
      checkedAt,
      status,
      verification: 'verified',
      transport: 'ready'
    }
  })
}

// The distro ran as runtime-old, was stopped, and the store still says distro-stopped.
// stored: the runtime the window records before the click; recordsOnWake: whether the wake's
// status snapshot lands before the PR reply (orders A, B and C); movesTo: a runtime the host moves
// to while the PR read is in flight.
function seedStoppedWslHost(host: {
  restarted: boolean
  stored?: string | null
  recordsOnWake?: boolean
  movesTo?: string
}) {
  const calls: { method: string; wake?: boolean }[] = []
  let hostedReviewCalls = 0
  vi.stubGlobal('api', {
    gh: {},
    hostedReview: {
      forBranch: async () => {
        hostedReviewCalls += 1
        return { review: null, readOutcome: 'provider' }
      }
    },
    runtimeEnvironments: {
      call: async (args: { method: string; wake?: boolean }) => {
        calls.push({ method: args.method, wake: args.wake })
        if (!host.restarted) {
          throw new Error('WSL distro Ubuntu is stopped')
        }
        // The click's own wake reaches a distro started again: a new runtime answers.
        if (host.recordsOnWake !== false) {
          recordRuntime('runtime-new')
        }
        return {
          id: 'status-1',
          ok: true,
          result: { runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION, runtimeId: 'runtime-new' },
          _meta: { runtimeId: 'runtime-new' }
        }
      },
      subscribe: async (
        args: { method: string; wake?: boolean; expectedEnvironmentRuntimeId?: string },
        callbacks: { onResponse: (response: unknown) => void }
      ) => {
        calls.push({ method: args.method, wake: args.wake })
        if (host.movesTo) {
          recordRuntime(host.movesTo)
        }
        // Main refuses a call pinned to a runtime that is no longer the host's.
        if (
          args.expectedEnvironmentRuntimeId !== undefined &&
          args.expectedEnvironmentRuntimeId !== 'runtime-new'
        ) {
          callbacks.onResponse({
            id: 'rpc-1',
            ok: false,
            error: { code: 'runtime_environment_changed', message: 'runtime changed' },
            _meta: { runtimeId: 'runtime-new' }
          })
        } else {
          callbacks.onResponse({
            id: 'rpc-1',
            ok: true,
            result: { kind: 'found', pr: { ...PR, title: 'Woken WSL PR' }, fetchedAt: 42 },
            _meta: { runtimeId: 'runtime-new' }
          })
        }
        return { unsubscribe: () => {} }
      },
      cancelSubscription: async () => {}
    }
  })
  const stored = host.stored === undefined ? 'runtime-old' : host.stored
  if (stored !== null) {
    recordRuntime(stored)
  }
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal WSL runtime repo for Refresh routing.
    repos: [REPO as never],
    runtimeEnvironments: [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only the WSL deployment kind read by isWslHostOffForForge.
      { id: ENV_ID, orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } } as never
    ],
    wslHostStatuses: {
      [ENV_ID]: { environmentId: ENV_ID, distro: 'Ubuntu', state: 'distro-stopped', detail: null }
    },
    prCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })
  const { settings } = useAppStore.getState()
  const prCacheKey = getGitHubPRCacheKey(
    REPO.path,
    REPO.id,
    BRANCH,
    settings,
    null,
    REPO.executionHostId,
    true
  )
  const hostedReviewCacheKey = getHostedReviewCacheKey(
    REPO.path,
    BRANCH,
    settings,
    REPO.id,
    null,
    REPO.executionHostId,
    true
  )
  const store = useAppStore.getState()
  const model = {
    repo: REPO,
    branch: BRANCH,
    activeWorktreeId: null,
    activeReview: { provider: 'github', number: PR.number },
    hostedReviewCacheKey,
    prCacheKey,
    prNumber: PR.number,
    linkedPR: null,
    fallbackGitHubPRNumber: PR.number,
    panelContextKey: 'ctx-wsl',
    panelContextKeyRef: { current: 'ctx-wsl' },
    refreshInFlightRef: { current: false },
    refreshRequestKeyRef: { current: null },
    asyncResultKeyRef: { current: '' },
    pollIntervalRef: { current: 30_000 },
    prevChecksRef: { current: '' },
    fetchPRForBranch: store.fetchPRForBranch,
    fetchHostedReviewForBranch: store.fetchHostedReviewForBranch,
    expireGitHubPRRefreshState: store.expireGitHubPRRefreshState,
    fetchPRChecks: async () => [],
    fetchPRComments: async () => [],
    isCurrentAsyncResult: () => true,
    setIsRefreshing: () => {},
    setChecks: () => {},
    setChecksError: () => {},
    setChecksLoading: () => {},
    setComments: () => {},
    setCommentsLoading: () => {},
    setEligibilityRefreshNonce: () => {}
  }
  const hook = renderHook(() =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every field a GitHub click without a worktree reads.
    useChecksPanelManualRefresh(model as unknown as ChecksPanelManualRefreshInput)
  )
  const poll = () =>
    store.fetchPRForBranch(REPO.path, BRANCH, {
      repoId: REPO.id,
      repoOwnerExecutionHostId: REPO.executionHostId,
      reason: 'swr'
    })
  return {
    calls,
    hostedReviewCalls: () => hostedReviewCalls,
    prCacheKey,
    hostedReviewCacheKey,
    hook,
    poll
  }
}

it('a still-stopped WSL distro: polls send nothing, a click probes without booting and keeps host-off', async () => {
  const { calls, prCacheKey, hook, poll } = seedStoppedWslHost({ restarted: false })
  try {
    await poll()
    expect(calls).toEqual([])
    await act(async () => hook.result.current.handleRefresh())
    expect(calls).toEqual([{ method: 'status.get', wake: true }])
    expect(useAppStore.getState().prRefreshStates[prCacheKey]).toMatchObject({
      status: 'skipped',
      skippedReason: 'host-off'
    })
  } finally {
    hook.unmount()
  }
})

it.each([
  ['the wake status lands first', { stored: 'runtime-old', recordsOnWake: true }],
  ['the store still holds the old runtime', { stored: 'runtime-old', recordsOnWake: false }],
  ['the store holds no runtime yet', { stored: null, recordsOnWake: false }]
])(
  'the first click on a WSL distro restarted as a new runtime updates the PR and review card when %s',
  async (_order, order) => {
    const { calls, hostedReviewCalls, prCacheKey, hostedReviewCacheKey, hook, poll } =
      seedStoppedWslHost({ restarted: true, ...order })
    try {
      await poll()
      expect(calls).toEqual([])
      await act(async () => hook.result.current.handleRefresh())
      expect(calls).toEqual([
        { method: 'status.get', wake: true },
        { method: 'github.prForBranch', wake: true }
      ])
      expect(hostedReviewCalls()).toBe(0)
      expect(useAppStore.getState().prCache[prCacheKey]?.data).toMatchObject({
        title: 'Woken WSL PR'
      })
      expect(useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]?.data).toMatchObject({
        provider: 'github',
        number: PR.number,
        title: 'Woken WSL PR'
      })
      expect(useAppStore.getState().prRefreshStates[prCacheKey]).toBeUndefined()
    } finally {
      hook.unmount()
    }
  }
)

it('a click whose reply proves a runtime the host has since left keeps the PR unchanged', async () => {
  const { prCacheKey, hook } = seedStoppedWslHost({ restarted: true, movesTo: 'runtime-other' })
  try {
    await act(async () => hook.result.current.handleRefresh())
    expect(useAppStore.getState().prCache[prCacheKey]?.data).toBeUndefined()
  } finally {
    hook.unmount()
  }
})
