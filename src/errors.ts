// ─────────────────────────────────────────────────────────────────────────────
// Jito BAM TypeScript Client — Custom error hierarchy
// ─────────────────────────────────────────────────────────────────────────────

export class JitoBamError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = "JitoBamError";
  }
}

export class TipFetchError extends JitoBamError {
  constructor(message: string, cause?: unknown) {
    super(message, cause);
    this.name = "TipFetchError";
  }
}

export class TipCalculationError extends JitoBamError {
  constructor(message: string, cause?: unknown) {
    super(message, cause);
    this.name = "TipCalculationError";
  }
}

export class PrivateSubmissionError extends JitoBamError {
  constructor(
    message: string,
    public readonly httpStatus?: number,
    cause?: unknown,
  ) {
    super(message, cause);
    this.name = "PrivateSubmissionError";
  }
}

export class CongestionFetchError extends JitoBamError {
  constructor(message: string, cause?: unknown) {
    super(message, cause);
    this.name = "CongestionFetchError";
  }
}
