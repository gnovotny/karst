/**
 * Tracks only cleanup/release responsibilities created and owned by Karst.
 * Authored timers, listeners, and ordinary Solid owner cleanup are outside this
 * registry and retain their native/Solid lifetimes.
 */
export type ManagedResourceKind = "cleanup" | "release";

export interface ManagedResourceLeak {
  owner: string;
  kind: ManagedResourceKind;
}

export interface ManagedReleaseFailure {
  owner: string;
  kind: ManagedResourceKind;
  error: unknown;
}

interface ManagedResource {
  kind: ManagedResourceKind;
  release: () => void;
}

export class ManagedResourceRegistry {
  private sequence = 0;
  private readonly byOwner = new Map<string, Map<number, ManagedResource>>();

  register(owner: string, kind: ManagedResourceKind, release: () => void): number {
    const token = ++this.sequence;
    let bucket = this.byOwner.get(owner);
    if (!bucket) {
      bucket = new Map();
      this.byOwner.set(owner, bucket);
    }
    bucket.set(token, { kind, release });
    return token;
  }

  release(owner: string, token: number): void {
    const bucket = this.byOwner.get(owner);
    const resource = bucket?.get(token);
    if (!bucket || !resource) return;
    bucket.delete(token);
    if (bucket.size === 0) this.byOwner.delete(owner);
    resource.release();
  }

  consume(owner: string, token: number): void {
    const bucket = this.byOwner.get(owner);
    if (!bucket) return;
    bucket.delete(token);
    if (bucket.size === 0) this.byOwner.delete(owner);
  }

  releaseOwner(owner: string): ManagedReleaseFailure[] {
    const bucket = this.byOwner.get(owner);
    if (!bucket) return [];
    this.byOwner.delete(owner);
    const failures: ManagedReleaseFailure[] = [];
    const resources = [...bucket.values()];
    for (let index = resources.length - 1; index >= 0; index--) {
      const resource = resources[index]!;
      try {
        resource.release();
      } catch (error) {
        failures.push({ owner, kind: resource.kind, error });
      }
    }
    return failures;
  }

  ownerTokens(owner: string): number[] {
    const bucket = this.byOwner.get(owner);
    return bucket ? [...bucket.keys()] : [];
  }

  live(): ManagedResourceLeak[] {
    const resources: ManagedResourceLeak[] = [];
    for (const [owner, bucket] of this.byOwner) {
      for (const resource of bucket.values()) {
        resources.push({ owner, kind: resource.kind });
      }
    }
    return resources;
  }

  report(liveOwners: ReadonlySet<string>): ManagedResourceLeak[] {
    return this.live().filter((resource) => !liveOwners.has(resource.owner));
  }
}
