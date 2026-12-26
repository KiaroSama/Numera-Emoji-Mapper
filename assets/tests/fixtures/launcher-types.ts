// Shared synthetic launcher harness types extracted from launcher-process.ts.
export interface LauncherParameters {
    Check?: boolean;
    CommandArguments?: string[];
}

export interface SetupOptions {
    console?: boolean;
    redirected?: 'Input' | 'Output' | 'Error';
    missingBinary?: boolean;
    failedLogDirectory?: boolean;
    nativePreference?: boolean;
    parent?: string | null;
}

export interface CaseData {
    Script: string;
    Directory: string;
    Parameters: LauncherParameters;
    NativePreference: boolean;
    Parent?: string | null;
}

export interface CaseContext {
    dir: string;
    data: CaseData;
    env: Record<string, string>;
}

export interface InvokeResult {
    status: number | null;
    signal: NodeJS.Signals | null;
    stdout: string;
    stderr: string;
    output: string;
}
