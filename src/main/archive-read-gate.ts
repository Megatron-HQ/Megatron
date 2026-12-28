export interface ArchiveReadGate {
  // Runs once no hold is waiting or lasting.
  read: <Result>(job: () => Promise<Result>) => Promise<Result>
  // Resolves once no read is running; reads wait until the returned function is called.
  hold: () => Promise<() => void>
}

// Windows can't rename a file another worker has open, so a restore or a fresh start keeps the
// archive's readers out until it is done.
export function createArchiveReadGate(): ArchiveReadGate {
  const reads = new Set<Promise<unknown>>()
  let held: Promise<void> | null = null
  return {
    async read(job) {
      while (held) await held
      const running = job()
      reads.add(running)
      try {
        return await running
      } finally {
        reads.delete(running)
      }
    },
    async hold() {
      while (held) await held
      let open!: () => void
      held = new Promise<void>((resolve) => (open = resolve))
      await Promise.allSettled(reads)
      return () => {
        held = null
        open()
      }
    }
  }
}
