export class EfyError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 500) {
    super(message);
    this.name = 'EfyError';
    this.code = code;
    this.status = status;
  }
}

export class PathEscapeError extends EfyError {
  constructor(message = 'Path escapes workspace root') {
    super('PATH_ESCAPE', message, 400);
  }
}

export class PiNotConnectedError extends EfyError {
  constructor(message = 'Pi runtime is not connected') {
    super('PI_NOT_CONNECTED', message, 503);
  }
}

export class SessionFileInvalidError extends EfyError {
  constructor(message = 'Pi session file is invalid or outside sessionDir') {
    super('SESSION_FILE_INVALID', message, 400);
  }
}

export class ToolForbiddenError extends EfyError {
  constructor(toolName: string) {
    super('TOOL_FORBIDDEN', `Tool "${toolName}" is not allowed`, 403);
  }
}
