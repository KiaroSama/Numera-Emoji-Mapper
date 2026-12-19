export function installDenyStorage(): void {
    const boom = (): never => {
        throw new DOMException("site data is blocked", "SecurityError");
    };
    Object.defineProperty(window, "localStorage", { configurable: true, get: boom });
}
