// Kept apart from the PDF code so that the interface can use them without loading it.

export class EncryptedPdfError extends Error {
  constructor() {
    super('encrypted');
  }
}

export class InvalidPdfError extends Error {
  constructor(cause?: unknown) {
    super('invalid');
    this.cause = cause;
  }
}
