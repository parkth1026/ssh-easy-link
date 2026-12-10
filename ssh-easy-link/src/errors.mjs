/**
 * A refusal the caller can act on. `code` is the stable machine-readable reason (the web layer maps it to 4xx;
 * the CLI puts it into `Meta.code`): INVALID_FIELD, NO_SUCH_HOST, NOT_MANAGED, BUSY, NEEDS_ADMIN …
 */
export class UsageError extends Error {
  constructor(message, { code = 'INVALID_FIELD', remedy = null, field = null } = {}) {
    super(message);
    this.code = code;
    this.remedy = remedy;
    this.field = field;
  }
}

export const needAdminMessage = '需要管理员权限：请在这台电脑的管理员终端执行相同命令；不会自动跨账号提权。';
