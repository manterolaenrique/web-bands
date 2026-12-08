export declare const PRODUCTION_HOSTNAMES: string[]
export declare const REQUIRED_KEYS: string[]
export declare class E2EGuardError extends Error {}
export declare const E2E_DISABLED_VALUE: string
export type ProductionReference = {
  supabaseRef: string | null
  sanity: {projectId: string | null; dataset: string | null}
  values?: Record<string, string>
}
export declare function parseEnvText(text: string): Record<string, string>
export declare function findE2EEnvironmentProblems(
  env: Record<string, string | undefined>,
  production: ProductionReference
): string[]
export declare function readProductionReference(options?: {
  envLocalPath?: string
  processEnv?: Record<string, string | undefined>
}): ProductionReference
export declare function prepareE2EEnvironment(options?: {
  processEnv?: Record<string, string | undefined>
  envLocalPath?: string
}): {envFile: string; target: string; neutralizedKeys: string[]}
