import type { DIDResolutionOptions, DIDResolutionResult } from "did-resolver";

export const DRIVER_PROTOCOL_VERSION = 1 as const;

export interface DriverRequestV1 {
  protocol: typeof DRIVER_PROTOCOL_VERSION;
  did: string;
  /**
   * Resolution options, as the gateway validated them from the request's
   * query string (Phase 1, decision D20): string values, method-specific
   * names included (versionNumber, versionSequence). Additive to protocol 1.
   */
  options?: Pick<DIDResolutionOptions, "accept"> & Record<string, string>;
}

export interface DriverResponseV1 {
  protocol: typeof DRIVER_PROTOCOL_VERSION;
  result: DIDResolutionResult;
  driver: {
    method: string;
    packageName: string;
    packageVersion: string;
    durationMs: number;
  };
}

export interface DriverServiceBinding {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}
