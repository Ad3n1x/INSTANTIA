export interface RuntimeHealth {
  ok?: boolean
  cpuDaemonSupported?: boolean
}

/** Fail closed unless the current deployment explicitly supports its Daemon. */
export function canUseVercelCpu(health: RuntimeHealth | null): boolean {
  return health?.ok === true && health.cpuDaemonSupported === true
}
